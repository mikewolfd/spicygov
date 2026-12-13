# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1"]
# ///
"""Build scorecard dashboard files from current.json and verified local Parquet.

Run with --output <new-stage>/scorecard-results current.json <input-dir> [...]
and save stdout as the release pin only after reviewing the stderr accounting.
Each input is named <table>.parquet or <sha256>.parquet. No network access.
"""
import argparse
from collections import defaultdict
import hashlib
from itertools import groupby
import json
from pathlib import Path
import sys

import duckdb

KEYS = {
    "scorecards": ["scorecard_id"],
    "scorecard_members": ["scorecard_id", "publisher_member_key"],
    "scorecard_metrics": ["scorecard_id", "metric_id"],
    "scorecard_items": ["scorecard_id", "item_id"],
    "scorecard_member_ratings": ["scorecard_id", "metric_id", "publisher_member_key"],
    "scorecard_member_links": ["scorecard_id", "publisher_member_key"],
    "scorecard_item_links": ["scorecard_id", "item_id", "reference_id"],
}
MAX_BYTES = 2 * 1024 * 1024


def bind(db, catalog, directories):
    tables = json.loads(catalog.read_bytes())["tables"]
    sources, stamps = {}, {}
    for name, key in KEYS.items():
        table, = (t for t in tables if t["id"] == name)
        member, = table["members"]
        sha = member["sha256"]
        if table.get("memberCount", 1) != 1 or table["recordIdentity"]["columns"] != key:
            raise ValueError(f"Unsupported file count or key for {name}")
        for path in (p / (stem + ".parquet") for p in directories for stem in (name, sha.removeprefix("sha256:"))):
            if path.is_file() and path.stat().st_size == member["byteSize"]:
                stamp = path.stat()
                with path.open("rb") as f:
                    if "sha256:" + hashlib.file_digest(f, "sha256").hexdigest() == sha:
                        break
        else:
            raise ValueError(f"Missing verified local file for {name}")
        sources[name], stamps[path] = sha, stamp
        db.read_parquet(str(path)).create_view(name)
        valid = " AND ".join(f"trim({k}) <> ''" for k in key)
        (rows, unique), = db.execute(f"""
            SELECT count(*), count(DISTINCT ({','.join(key)})) FILTER (WHERE {valid}) FROM {name}
        """).fetchall()
        if not rows == unique == member["rows"] == table["rows"]:
            raise ValueError(f"Incorrect count, missing or duplicate key in {name}")
    return sources, stamps


def verify(db):
    # Published ratings and definitions must refer to the same edition, even
    # when a publisher recycles a key. Older crosswalks are handled separately.
    for name in KEYS:
        link = name.endswith("_links")
        snapshot = "source_snapshot_id" if link else "snapshot_id"
        if db.execute(f"""SELECT 1 FROM {name}
                           WHERE NOT regexp_matches(coalesce({snapshot}, ''), '[^[:space:]]') LIMIT 1""").fetchall():
            raise ValueError(f"Missing snapshot in {name}")
        if link or name == "scorecards":
            continue
        if db.execute(f"""SELECT 1 FROM {name} ANTI JOIN scorecards
                           USING (scorecard_id, snapshot_id) LIMIT 1""").fetchall():
            raise ValueError(f"Missing or stale edition in {name}")
    for child, parent in (("scorecard_member_ratings", "scorecard_metrics"),
                          ("scorecard_member_ratings", "scorecard_members"),
                          ("scorecard_member_links", "scorecard_members"),
                          ("scorecard_item_links", "scorecard_items")):
        if db.execute(f"""SELECT 1 FROM {child} ANTI JOIN {parent}
                           USING ({','.join(KEYS[parent])}) LIMIT 1""").fetchall():
            raise ValueError(f"Missing {parent} for {child}")


def rows(db, query):
    cur = db.execute(query)
    while batch := cur.fetchmany(4096):
        yield from batch


def store(output, value):
    body = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    if len(body) > MAX_BYTES:
        raise ValueError(f"Scorecard file too large for {value.get('id', 'manifest')} ({len(body)} bytes)")
    digest = hashlib.sha256(body).hexdigest()
    (output / (digest + ".json")).write_bytes(body)
    return digest


def primary_first(metric):
    return metric["primary"] is not True, metric["metric_id"]


def build(db, catalog, directories, output):
    sources, stamps = bind(db, catalog, directories)
    verify(db)
    output.mkdir(parents=True, exist_ok=False)
    manifest = dict(version=1, sources=sources, members={}, bills={}, votes={}, editions={})
    counts = defaultdict(int)

    def save(kind, key, records):
        manifest[kind][key] = store(output, dict(kind=kind, id=key, rows=records))
        counts[kind] += len(records)

    editions = {card: dict(publisher=publisher, edition=title) for card, publisher, title in rows(
        db, "SELECT scorecard_id, publisher_name_text, title FROM scorecards ORDER BY 1")}
    metrics, items = defaultdict(dict), defaultdict(dict)
    for card, mid, name, primary, unit, period in rows(db, """
            SELECT scorecard_id, metric_id, name, is_primary, value_unit_text, period_text
            FROM scorecard_metrics ORDER BY 1,2"""):
        metrics[card][mid] = dict(metric_id=mid, name=name, primary=primary, unit=unit, period=period)
    for card, iid, title, kind, position, date, chamber, roll in rows(db, """
            SELECT scorecard_id, item_id, title, item_kind_text, publisher_position_text, item_date_text,
                   chamber_text, roll_number_text
            FROM scorecard_items ORDER BY 1,2"""):
        items[card][iid] = dict(item_id=iid, title=title, kind=kind, position=position, date=date)

        if not (title or '').strip() and (roll or '').strip():
            items[card][iid]['roll'] = ((chamber or '').strip() + ' roll call ' + roll.strip()).strip()

    # Stream one edition at a time, including those with no published members.
    people = rows(db, """SELECT scorecard_id, publisher_member_key, member_name
                         FROM scorecards LEFT JOIN scorecard_members USING (scorecard_id) ORDER BY 1,2""")
    for card, group in groupby(people, key=lambda row: row[0]):
        members = [dict(publisher_member_key=key, name=name) for _, key, name in group if key is not None]
        save("editions", card, [dict(**editions[card], metrics=sorted(metrics[card].values(), key=primary_first),
                                    items=list(items[card].values()), members=members)])

    for table in ("scorecard_member_links", "scorecard_item_links"):
        counts[table + "_stale"] = db.execute(f"""
            SELECT count(*) FROM {table} l JOIN scorecards c USING (scorecard_id)
            WHERE l.source_snapshot_id IS DISTINCT FROM c.snapshot_id""").fetchall()[0][0]

    # A left join preserves the distinction between an unscored person and a
    # missing member. Group by the publisher's complete identity within each ID.
    ratings = rows(db, """
        SELECT l.bioguide_id, l.scorecard_id, l.publisher_member_key, r.metric_id,
               CASE WHEN nullif(trim(r.value_text), '') IS NULL THEN CAST(r.value_number AS VARCHAR)
                    ELSE r.value_text END, r.value_status_text, r.rank_text
        FROM scorecard_member_links l JOIN scorecards c USING (scorecard_id)
        LEFT JOIN scorecard_member_ratings r USING (scorecard_id, publisher_member_key)
        WHERE l.resolution_status='resolved' AND trim(l.bioguide_id)<>''
          AND l.source_snapshot_id=c.snapshot_id ORDER BY 1,2,3,4""")
    for bio, group in groupby(ratings, key=lambda row: row[0]):
        records = []
        for (card, key), entries in groupby(group, key=lambda row: row[1:3]):
            scores = [dict(**metrics[card][mid], value=value, status=status, rank=rank)
                      for _, _, _, mid, value, status, rank in entries if mid is not None]
            counts["ratings"] += len(scores)
            counts["without_rating"] += not scores
            records.append(dict(scorecard_id=card, publisher_member_key=key, **editions[card],
                                ratings=sorted(scores, key=primary_first)))
        save("members", bio, records)

    for kind, field in (("votes", "vote_id"), ("bills", "bill_id")):
        links = rows(db, f"""
            SELECT l.{field}, l.scorecard_id, l.item_id, l.reference_id
            FROM scorecard_item_links l JOIN scorecards c USING (scorecard_id)
            WHERE l.resolution_status='resolved' AND trim(l.{field})<>''
              AND l.source_snapshot_id=c.snapshot_id ORDER BY 1,2,3,4""")
        for target, group in groupby(links, key=lambda row: row[0]):
            save(kind, target, [dict(scorecard_id=card, reference_id=ref, **editions[card], **items[card][iid])
                                for _, card, iid, ref in group])
    if any(path.stat() != stamp for path, stamp in stamps.items()):
        raise ValueError("Source changed during scorecard build")
    print(json.dumps(counts), file=sys.stderr)
    return store(output, manifest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("directories", nargs="+", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    with duckdb.connect(config={"threads": 2, "memory_limit": "500MB", "max_temp_directory_size": "0B"}) as conn:
        print(json.dumps({"sha256": build(conn, args.catalog, args.directories, args.output)}))
