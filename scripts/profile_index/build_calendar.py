# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1"]
# ///
"""Build the dashboard calendar from a retained explorer catalog and original Parquet.

python scripts/profile_index/build_calendar.py current.json congress_sessions.parquet > lib/profile-calendar.v1.json
"""
import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path

import duckdb


def intervals(row, published):
    """Preserve printed chamber bounds except for documented calendar corrections."""
    kind = row["disagreement_kind"]
    corrected = kind in {"senate-mistyped-year", "senate-off-by-one-day", "pre-1935-march-boundary"}
    if not corrected and kind not in {None, "chamber-session-labeling", "chamber-adjournment-difference"}:
        raise ValueError(f"Unreviewed calendar disagreement: {kind}")
    if kind and not row["correction_reason"]:
        raise ValueError("Missing chamber reconciliation evidence")
    bounds = {}
    for chamber in ("house", "senate"):
        if not row[chamber + "_session"]:
            continue
        # Pre-1935 March 3 legislative days ended at noon on March 4.
        prefix = "" if corrected else chamber + "_"
        start, end = row[prefix + "begins"], row[prefix + "adjourned"]
        status = row["adjournment_status"]
        if not start or status not in {"open", "adjourned", "unstated"}:
            raise ValueError("Unsupported chamber dates")
        if (status == "adjourned") != bool(end):
            raise ValueError("Inconsistent adjournment status")
        if status == "open":
            end = published + timedelta(days=1)
        if end and start >= end:
            raise ValueError("Ambiguous session bounds")
        bounds[chamber] = (start, end)
    if not bounds:
        raise ValueError("Missing chamber")
    if len(set(bounds.values())) > 1 and kind != "chamber-adjournment-difference":
        raise ValueError("Unexpected difference between chambers")
    if "house" in bounds and bounds["house"] == bounds.get("senate"):
        bounds = {"both": bounds["house"]}
    for chamber, (start, end) in bounds.items():
        item = dict(congress=row["congress"], session=row["session"], chamber=chamber,
                    start=start.isoformat(), end=end.isoformat() if end else None)
        if kind:
            item["disagreement"] = kind
        if status == "open":
            item["open"] = True
        yield item


def build(catalog, path):
    table, = (t for t in catalog["tables"] if t["id"] == "congress_sessions")
    member, = table["members"]
    if (table["metadataState"] != "current" or table.get("memberCount", 1) != 1
            or table["recordIdentity"]["columns"] != ["congress", "session"]):
        raise ValueError("Unsupported session catalog")
    stamp = path.stat()
    with path.open("rb") as file:
        if (stamp.st_size != member["byteSize"] or
                "sha256:" + hashlib.file_digest(file, "sha256").hexdigest() != member["sha256"]):
            raise ValueError("Wrong session file")
    date = datetime.fromisoformat(table["published"])
    if date.tzinfo is None:
        raise ValueError("Missing publication time zone")
    published = date.astimezone(timezone.utc).date()
    seen, sessions = set(), []
    with duckdb.connect() as db:
        source = db.read_parquet(str(path)).order("congress, begins, session")
        for values in source.fetchall():
            row = dict(zip(source.columns, values, strict=True))
            key = row["congress"], row["session"]
            if not row["session"] or not row["congress"] or row["congress"] < 1 or key in seen:
                raise ValueError(f"Invalid or duplicate session {key}")
            seen.add(key)
            sessions.extend(intervals(row, published))
    if path.stat() != stamp or len(seen) != table["rows"] or len(seen) != member["rows"] or not seen:
        raise ValueError("Incomplete or changed session input")
    return dict(version=1, published=table["published"], artifactDigest=table["artifactDigest"],
                file=member, sessions=sessions)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("parquet", type=Path)
    args = parser.parse_args()
    data = build(json.loads(args.catalog.read_bytes()), args.parquet)
    # Keep one interval per line for review.
    entries = data.pop("sessions")
    print(json.dumps(data, separators=(",", ":"))[:-1] + ',"sessions":[')
    print(",\n".join(json.dumps(row, separators=(",", ":")) for row in entries))
    print("]}")
