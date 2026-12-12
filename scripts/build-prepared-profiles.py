# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==1.5.5"]
# ///
"""Build an offline pilot from selected public Parquet files and a pinned catalog snapshot.

Example: uv run --script scripts/build-prepared-profiles.py --snapshot snapshot.json
    --input files --output new-pilot --member E000295 --bill 119-s-4952
"""
import argparse
import hashlib
import json
import re
from pathlib import Path

import duckdb

FIELDS = json.loads((Path(__file__).resolve().parents[1] / "lib/prepared-fields.json").read_text())
KEYS = {name: fields[:2 if name in ("bill_actions", "member_terms") else 1]
        for name, fields in FIELDS.items()}
# child table, foreign key, date for the three most recent records
SECTIONS = {
    "members": [("member_terms", "bioguide_id", "term_start"),
                ("congress_bills", "sponsor_bioguide_id", "introduced_date")],
    "congress_bills": [("bill_actions", "bill_id", "action_date")],
}
TYPES = {"term_index": "BIGINT", "action_index": "BIGINT", "fec_ids": "VARCHAR[]"}
MAX_BYTES = 256 * 1024
TARGET_BYTES = 64 * 1024


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate JSON field in catalog snapshot")
    return obj


def check_joins(joins):
    for parent, sections in SECTIONS.items():
        for child, field, _ in sections:
            matches = [j for j in joins if j["parent"] == parent and j["child"] == child
                       and j["parent_columns"] == KEYS[parent] and j["child_columns"] == [field]]
            if (len(matches) != 1 or "child_filter" in matches[0] or "normalization" in matches[0]
                    or matches[0].get("completeKey", {}).get("parent") is not True
                    or matches[0].get("directions", {}).get("reverse", {}).get("available") is not True):
                raise ValueError(f"Missing or ambiguous reverse join from {parent} to {child}")


def load_source(db, table, path):
    name = table["id"]
    key = KEYS[name]
    identity = table["recordIdentity"]
    if (table.get("recordsAvailable") is False
            or table["metadataState"] not in ("current", "older-publication", "undocumented")
            or identity["basis"] != "declared_main_key" or identity["columns"] != key
            or len(table["members"]) != 1):
        raise ValueError(f"{name} needs a readable single file and its declared key")
    artifact = table["artifactDigest"]
    member = table["members"][0]
    family = "members" if name in ("members", "member_terms") else "bill-family"
    expected_url = f"https://data.spicygov.ai/generations/{family}/{artifact[7:]}/{name}.parquet"
    if (not re.fullmatch(r"sha256:[a-f0-9]{64}", artifact) or member["url"] != expected_url
            or not re.fullmatch(r'"[!#-~]+"', member.get("etag", ""))):
        raise ValueError(f"{name} needs a pinned generation and strong file version")
    path = path.absolute()
    if any(c in str(path) for c in "*?["):
        raise ValueError("Parquet input paths must be literal")
    if (type(member["byteSize"]) is not int or member["byteSize"] != path.stat().st_size
            or table["bytes"] != member["byteSize"]):
        raise ValueError(f"Wrong byte size for {name}")
    with path.open("rb") as f:
        if member["sha256"] != "sha256:" + hashlib.file_digest(f, "sha256").hexdigest():
            raise ValueError(f"SHA-256 mismatch for {name}")
    relation = db.read_parquet(str(path))
    physical = dict(zip(relation.columns, map(str, relation.types)))
    declared = {c["name"]: c["type"] for c in table["columns"]}
    if len(declared) != len(table["columns"]) or any(
            declared.get(col) != TYPES.get(col, "VARCHAR") or physical.get(col) != declared[col]
            for col in FIELDS[name]):
        raise ValueError(f"Wrong preview schema for {name}")
    relation.create_view(name)
    # Only SQL identifiers from the fixed local field lists are interpolated.
    invalid = f"{key[0]} IS NULL OR trim({key[0]}) = ''"
    if len(key) == 2:
        invalid += f" OR {key[1]} IS NULL OR {key[1]} NOT BETWEEN 0 AND 9007199254740991"
    total, distinct, bad = db.execute(f"""
        SELECT count(*), count(DISTINCT ({','.join(key)})), count(*) FILTER (WHERE {invalid})
        FROM {name}
    """).fetchone()
    if (type(member["rows"]) is not int or type(table["rows"]) is not int
            or total != member["rows"] or total != table["rows"]):
        raise ValueError(f"Wrong row count for {name}")
    if bad or distinct != total:
        raise ValueError(f"Invalid or duplicate record key in {name}")
    return {"artifactDigest": artifact, **{k: member[k] for k in ("url", "sha256", "etag", "byteSize", "rows")}}


def profiles(db, name, ids):
    if not ids:
        return {}
    if len(ids) != len(set(ids)) or any(not re.fullmatch(r"[!-~]{1,2048}", k) for k in ids):
        raise ValueError(f"Duplicate or invalid requested key for {name}")
    fields = FIELDS[name]
    selected = db.execute(f"""
        SELECT {','.join(fields)} FROM {name} WHERE {fields[0]} IN (SELECT unnest(?))
        ORDER BY {fields[0]}
    """, [ids]).fetchall()
    if len(selected) != len(ids):
        raise ValueError(f"Requested key missing from {name}")
    records = {}
    for values in selected:
        row = dict(zip(fields, values, strict=True))
        if any(not isinstance(v, str) for v in row.get("fec_ids") or []):
            raise ValueError("Invalid FEC candidate ID array")
        records[values[0]] = {"row": row, "sections": {}}
    for child, fk, date in SECTIONS[name]:
        for record in records.values():
            record["sections"][child] = {"count": 0, "rows": []}
        # Count before limiting previews. The last key component breaks date ties within each group.
        results = db.execute(f"""
            SELECT count(*) OVER (PARTITION BY {fk}), {','.join(FIELDS[child])}
            FROM {child} WHERE {fk} IN (SELECT unnest(?))
            QUALIFY row_number() OVER (
                PARTITION BY {fk} ORDER BY {date} DESC NULLS LAST, {KEYS[child][-1]}
            ) <= 3
            ORDER BY {fk}, {date} DESC NULLS LAST, {KEYS[child][-1]}
        """, [ids]).fetchall()
        for count, *values in results:
            row = dict(zip(FIELDS[child], values, strict=True))
            section = records[row[fk]]["sections"][child]
            section["count"] = count
            section["rows"].append(row)
    return records


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def pack(objects, obj):
    data = encode(obj)
    if len(data) > MAX_BYTES:
        raise ValueError("Prepared profile object exceeds the decoded size limit")
    digest = hashlib.sha256(data).hexdigest()
    objects[digest] = data
    return digest


def shards(objects, name, records):
    ranges = []
    def flush():
        obj = {"version": 1, "table": name, "records": chunk}
        ranges.append([next(iter(chunk)), pack(objects, obj)])

    chunk = {}
    size = 0
    for key, record in records.items():
        cost = len(encode({key: record}))
        if chunk and size + cost > TARGET_BYTES:
            flush()
            chunk = {}
            size = 0
        chunk[key] = record
        size += cost
    if chunk:
        flush()
    return ranges


def stamp(path):
    info = path.stat()
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def build(snapshot, folder, output, members, bills):
    if not members and not bills:
        raise ValueError("Specify at least one member or bill ID")
    catalog = json.loads(snapshot.read_bytes(), object_pairs_hook=unique_object)
    tables = {t["id"]: t for t in catalog["tables"]}
    if len(tables) != len(catalog["tables"]) or tables.keys() != FIELDS.keys():
        raise ValueError("Snapshot must select each pilot table exactly once")
    check_joins(catalog["joins"])
    for parent, child in (("members", "member_terms"), ("congress_bills", "bill_actions")):
        if tables[parent]["artifactDigest"] != tables[child]["artifactDigest"]:
            raise ValueError(f"{parent} and {child} belong to different generations")
    paths = {name: folder / f"{name}.parquet" for name in FIELDS}
    before = {name: stamp(path) for name, path in paths.items()}
    objects = {}
    with duckdb.connect() as db:
        sources = {name: load_source(db, tables[name], path) for name, path in paths.items()}
        ranges = {name: shards(objects, name, profiles(db, name, ids))
                  for name, ids in (("members", members), ("congress_bills", bills))}
    for name, path in paths.items():
        if stamp(path) != before[name]:
            raise ValueError(f"File changed while preparing {name}")
    digest = pack(objects, {"version": 1, "sources": sources, "ranges": ranges})
    output.mkdir()
    for key, data in objects.items():
        (output / f"{key}.json").write_bytes(data)
    return {"manifest": digest, "objects": len(objects), "bytes": sum(map(len, objects.values()))}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("snapshot", "input", "output"):
        parser.add_argument("--" + option, type=Path, required=True)
    parser.add_argument("--member", action="append", default=[])
    parser.add_argument("--bill", action="append", default=[])
    args = parser.parse_args()
    try:
        print(json.dumps(build(args.snapshot, args.input, args.output, args.member, args.bill)))
    except (ValueError, KeyError, TypeError, OSError, duckdb.Error) as exc:
        parser.error(str(exc))
