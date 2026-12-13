# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1"]
# ///
"""Run with current.json and local directories of <table>.parquet or <sha256>.parquet.
Redirect stdout to lib/profile-missing-targets.json after checking the selected release.
"""
import argparse
import hashlib
import json
from pathlib import Path

import duckdb


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("catalog", type=Path)
    parser.add_argument("directories", nargs="+", type=Path)
    args = parser.parse_args()
    tables = json.loads(args.catalog.read_bytes())["tables"]
    targets = [
        ("members", "bioguide_id", ["committee_assignments", "member_votes", "bill_cosponsors"]),
        ("committees", "system_code", ["committee_assignments", "bill_committees"]),
    ]
    pins, stamps = {}, {}
    results = []
    with duckdb.connect(config={"threads": 2, "memory_limit": "500MB", "max_temp_directory_size": "0B"}) as db:
        for parent, column, children in targets:
            for name in [parent, *children]:
                if name in pins:
                    continue
                table, = (t for t in tables if t["id"] == name)
                member, = table["members"]
                if table.get("memberCount", 1) != 1:
                    raise ValueError(f"Expected one file for {name}")
                sha = member["sha256"]
                paths = (d / (stem + ".parquet") for d in args.directories for stem in (name, sha.removeprefix("sha256:")))
                for path in paths:
                    if path.is_file() and path.stat().st_size == member["byteSize"]:
                        stamp = path.stat()
                        with path.open("rb") as f:
                            if "sha256:" + hashlib.file_digest(f, "sha256").hexdigest() == sha:
                                break
                else:
                    raise ValueError(f"Missing verified local file for {name}")
                stamps[path] = stamp
                pins[name] = sha
                db.read_parquet(str(path)).create_view(name)
            sources = " UNION ALL ".join(f"SELECT {column} FROM {name}" for name in children)
            rows = db.sql(f"""
                SELECT DISTINCT {column} FROM ({sources}) AS refs
                ANTI JOIN {parent} USING ({column})
                WHERE trim({column}) <> '' ORDER BY 1
            """).fetchall()
            results.append(dict(table=parent, column=column, sha256=pins[parent], keys=[key for key, in rows]))
    if any(path.stat() != stamp for path, stamp in stamps.items()):
        raise ValueError("Source changed during the query")
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
