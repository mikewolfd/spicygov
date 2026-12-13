# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1", "pyarrow==23.0.0"]
# ///
"""Build verified optional dashboard facts from current.json and a table → local paths map."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import runpy
import tempfile

import duckdb
import pyarrow.parquet as pq

HERE = Path(__file__).resolve().parent
index = runpy.run_path(str(HERE.parent / "profile_index/build.py"))
rules = runpy.run_path(str(HERE / "facts.py"))["rules"]
digest, compact = index["digest"], index["compact"]


def bind(db, table, files):
    hashes = []
    for path, member in zip(files, table["members"], strict=True):
        if any(c in path for c in "*?[") or not Path(path).is_file():
            raise ValueError("Expected local Parquet files")
        with open(path, "rb") as stream:
            sha = "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()
        if (sha != member["sha256"] or member["byteSize"] != Path(path).stat().st_size
                or pq.read_metadata(path).num_rows != member["rows"]):
            raise ValueError("Wrong publication for " + table["id"])
        hashes.append(sha)
    if not hashes or table["rows"] != sum(m["rows"] for m in table["members"]):
        raise ValueError("Unexpected source row count")
    db.read_parquet(files, hive_partitioning=False).create_view(table["id"])
    return digest("".join(hashes).encode())


def prepare(db, rule, table, *, same_record=False):
    keys = table["recordIdentity"]["columns"]
    source = table["id"]
    if not keys or any(not re.fullmatch("[a-z0-9_]+", k) for k in keys):
        raise ValueError("Invalid record key")
    cols = {c["name"]: c["type"] for c in table["columns"]}
    actual = db.table(source)
    kinds = dict(zip(actual.columns, map(str, actual.types), strict=True))
    if any(cols[k] not in index["KEY_TYPES"] or kinds[k] != cols[k] for k in keys):
        raise ValueError("Unexpected key type")
    key, _, _, valid = index["expressions"]({
        "id": source, "key": [(k, cols[k]) for k in keys], "fields": [],
    })
    # Field order is editorial. Omit absent facts without conflating them with zero.
    facts = ",".join(f"struct_pack(label:='{label}',value:=nullif(trim(({value})::varchar),''))"
                     for label, value in rule.fields.items())
    alias = rule.joins.split()[1]
    selected_keys = ",".join(alias + "." + k for k in keys)
    db.execute(f"""CREATE OR REPLACE TEMP TABLE matched AS
        WITH details AS (SELECT {selected_keys}, list_filter([{facts}],lambda f:f.value IS NOT NULL) AS facts
                         FROM {rule.joins})
        SELECT CASE WHEN ({valid}) AND len(facts) BETWEEN {0 if same_record else 1} AND 16 AND
                 (len(facts)=0 OR list_bool_and(list_transform(facts,lambda f:strlen(f.value)<=4096)))
                 THEN {key} ELSE error('Invalid dashboard facts or key') END AS key,
               json_object('facts',facts)::varchar AS payload
        FROM details""")
    return keys


def build(catalog, paths, output, selected=None):
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    if duckdb.__version__ != "2.0.1":
        raise ValueError("Use DuckDB 2.0.1")
    tables = {t["id"]: t for t in catalog["tables"]}
    if len(tables) != len(catalog["tables"]):
        raise ValueError("Duplicate source table")
    dependencies, entries, report, stamps = {}, {}, {}, {}
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp) / "objects"
        stage.mkdir()

        def put(value):
            binary = isinstance(value, bytes)
            data = value if binary else compact(value)
            if not binary and len(data) > index["LIMIT"]:
                raise ValueError("Oversized directory")
            sha = digest(data)
            (stage / (sha + (".parquet" if binary else ".json"))).write_bytes(data)
            return sha

        with duckdb.connect(config={"memory_limit": "1400MiB", "threads": 2, "temp_directory": tmp,
                                    "max_temp_directory_size": "5GiB", "preserve_insertion_order": False}) as db:
            db.execute("SET TimeZone='UTC'")
            for rule in rules() if selected is None else selected:
                source = rule.source
                # Only the checked-in SQL policy supplies identifiers and expressions.
                names = set(re.findall(r"(?<!DISTINCT )\b(?:FROM|JOIN)\s+([a-z_]+)", "FROM " + rule.joins))
                for name in sorted(names):
                    if name not in dependencies:
                        stamps.update({Path(p): Path(p).stat() for p in paths[name]})
                        dependencies[name] = bind(db, tables[name], paths[name])
                deps = {name: dependencies[name] for name in sorted(names)}
                keys = prepare(db, rule, tables[source], same_record=names == {source})
                targets = [source]
                if source == "scorecard_action_comparisons":
                    # Reuse the exact comparison key on item results. Absent comparisons
                    # have no supplemental facts, even when a similar result exists.
                    other = "scorecard_member_item_results"
                    if tables[other]["recordIdentity"]["columns"] != keys:
                        raise ValueError("Comparison identity changed")
                    targets.append(other)
                for name in targets:
                    stats = dict(unique=0, duplicateRows=0, invalidRows=0, invalidSamples=[],
                                 duplicateSamples=[], files=0, groups=0)
                    rows = db.sql("SELECT key,payload FROM matched ORDER BY key").to_arrow_reader(4096)
                    batches = index["unique_batches"](rows, stats)
                    root = index["write_index"](name, batches, put, stats)
                    if stats["duplicateRows"] or stats["invalidRows"] or stats["unique"] != tables[source]["rows"]:
                        raise ValueError(f"Ambiguous or missing facts for {source}: {stats['unique']} unique")
                    entries[name] = dict(keys=keys, root=root, deps=deps)
                    report[name] = stats["unique"]
                    print(name, stats["unique"], flush=True)
                db.execute("DROP TABLE matched")
        if any(path.stat() != stamp for path, stamp in stamps.items()):
            raise ValueError("Inputs changed during build")
        pin = put(dict(version=1, policy="dashboard-facts-1", tables=entries))
        stage.rename(output)
    return dict(sha256=pin, rows=report)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("catalog", "paths", "output"):
        parser.add_argument(arg, type=Path)
    parser.add_argument('--with-fields', action='store_true', help='Include the additional same-record fields')
    args = parser.parse_args()
    selected = None
    if args.with_fields:
        fields = runpy.run_path(str(HERE / 'fields.py'))
        selected = [*rules(), *fields['additional_fields'](), *fields['linked_fields']()]
    print(json.dumps(build(json.loads(args.catalog.read_bytes()), json.loads(args.paths.read_bytes()), args.output, selected)))
