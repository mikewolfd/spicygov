# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==1.5.5"]
# ///
"""Compare the CBO batch with local Parquet. Also run tests/profile-release/verify.mjs
for whole-release inventory, reader compatibility and non-CBO relationships.
"""
import argparse
import hashlib
from itertools import groupby
import json
from pathlib import Path
import re
from urllib.parse import quote_plus

import duckdb


POLICY = Path(__file__).resolve().parents[2] / "lib/profile-table-policy.json"
# Freeze this batch independently. Neither a narrower policy nor extra columns
# in a newly hashed manifest should change which rows and fields we check.
BASE = ("source_record_id", "variable", "date", "vintage", "file_type", "value_raw", "unit",
        "category", "series_description")
DIMENSIONS = {
    "cbo_automatic_stabilizers": (),
    "cbo_economic_projections": ("estimate_type",),
    "cbo_historical_budget": (),
    "cbo_historical_economic": (),
    "cbo_long_term_budget": (),
    "cbo_long_term_economic": ("sex", "age_group"),
    "cbo_potential_gdp": (),
    "cbo_revenue_detail": ("estimate_type", "section", "variable_note"),
    "cbo_tax_parameters": (),
    "cbo_ten_year_budget": (),
    "cbo_trust_fund": (),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def decode(data):
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("Duplicate JSON field")
        return result

    return json.loads(data.decode("utf-8"), object_pairs_hook=unique)


def load(objects, digest):
    if not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("Invalid object digest")
    path = objects / f"{digest}.json"
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 262144:
        raise ValueError(f"Missing or invalid object {digest}")
    data = path.read_bytes()
    if sha(data) != digest:
        raise ValueError(f"Object digest mismatch {digest}")
    return decode(data), len(data)


def records(objects, digest, name, stats, prefix=""):
    node, size = load(objects, digest)
    stats["objects"] += 1
    stats["bytes"] += size
    if (node["version"], node["table"], node["prefix"]) != (2, name, prefix):
        raise ValueError(f"Wrong block for {name}/{prefix}")
    if node.keys() == {"version", "table", "prefix", "children"}:
        children = node["children"]
        labels = list(children)
        widths = {len(label) for label in labels}
        if (len(prefix) not in (0, 2) or not labels or labels != sorted(labels)
                or (widths != {2} and not (prefix and widths == {1}))
                or not all(re.fullmatch("[a-f0-9]+", label) for label in labels)):
            raise ValueError(f"Malformed directory for {name}")
        for label, child in children.items():
            yield from records(objects, child, name, stats, prefix + label)
        return
    if (node.keys() != {"version", "table", "prefix", "records"}
            or not isinstance(node["records"], list) or (prefix and not node["records"])):
        raise ValueError(f"Malformed leaf for {name}")
    last = b""
    for key, body in node["records"]:
        raw = key.encode()
        if raw <= last or not sha(raw).startswith(prefix):
            raise ValueError(f"Duplicate, unordered or misrouted key in {name}")
        last = raw
        yield key, body


# ECMAScript trim excludes U+0085 and includes U+FEFF. Reject ASCII controls
# anywhere in the ID, and preserve the original text when forming the key.
TRIM = (" \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007"
        "\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff")


def usable(name, value):
    if value is None or not value.strip(TRIM) or re.search(r"[\x00-\x1f\x7f]", value):
        return False
    if len(value) <= 1000:
        return True
    filters = compact([{"column": "source_record_id", "value": value}])
    query = quote_plus(filters, safe="*").replace("~", "%7E")
    return len(value.encode("utf-16-le")) <= 4096 and len(f"/?table={name}&where={query}&view=profile") <= 16384


def stamp(path):
    info = path.stat()
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def compare(db, table, spec, root, path, objects):
    name = table["id"]
    fields = BASE + DIMENSIONS[name]
    schema = dict.fromkeys(fields, "VARCHAR")
    declared = {c["name"]: c["type"] for c in table["columns"]}
    if (spec != dict(family="cbo-data", key=["source_record_id"], fields=schema)
            or table["family"] != spec["family"] or table["recordIdentity"]["columns"] != spec["key"]
            or table["recordIdentity"]["basis"] != "declared_main_key"
            or len(declared) != len(table["columns"]) or not schema.items() <= declared.items()):
        raise ValueError(f"Wrong key or public fields for {name}")

    member, = table["members"]
    source = dict(artifactDigest=table["artifactDigest"], **{k: member[k] for k in
                  ("url", "sha256", "etag", "byteSize", "rows")})
    if ("memberManifest" in table or table.get("memberCount", 1) != 1
            or root["sources"][name] != source or table["rows"] != member["rows"]
            or not table["bytes"] == member["byteSize"] == path.stat().st_size
            or any(c in str(path) for c in "*?[")):
        raise ValueError(f"Source selection mismatch for {name}")
    with path.open("rb") as stream:
        if member["sha256"] != "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest():
            raise ValueError(f"Parquet checksum mismatch for {name}")
    data = db.read_parquet(str(path), hive_partitioning=False, file_row_number=True)
    if not schema.items() <= dict(zip(data.columns, map(str, data.types))).items():
        raise ValueError(f"Wrong Parquet field types for {name}")

    # Compare unique rows one table at a time. Sorting actual file rows by
    # native ID makes every duplicate visible before inspecting any output.
    rows = data.select(", ".join((*fields, "file_row_number"))).order("source_record_id, file_row_number")
    stats = dict(rows=0, distinct=0, prepared=0, duplicateRows=0, duplicateGroups=0, incomplete=0,
                 objects=0, bytes=0, sha256=member["sha256"], fields=list(fields))
    expected = {}
    stream = (row for batch in iter(lambda: rows.fetchmany(1024), []) for row in batch)
    for value, group in groupby(stream, lambda row: row[0]):
        first = next(group)
        second = next(group, None)
        count = 1 if second is None else 2 + sum(1 for _ in group)
        stats["rows"] += count
        if not usable(name, value):
            stats["incomplete"] += count
            continue
        stats["distinct"] += 1
        if second is not None:
            stats["duplicateRows"] += count
            stats["duplicateGroups"] += 1
            stats.setdefault("firstDuplicate", dict(value=value, positions=[first[-1], second[-1]], rows=count))
        else:
            expected[compact(["string:" + value])] = first[:-1]
    if stats["rows"] != table["rows"]:
        raise ValueError(f"Parquet row count mismatch for {name}")
    for key, body in records(objects, root["roots"][name], name, stats):
        if key not in expected:
            raise ValueError(f"Unexpected or ambiguous key {name} {key}")
        if body != {"row": dict(zip(fields, expected.pop(key), strict=True)), "counts": {}}:
            raise ValueError(f"Public row mismatch {name} {key}")
        stats["prepared"] += 1
    if expected:
        raise ValueError(f"Missing {len(expected)} records for {name}, including {next(iter(expected))}")
    return stats


def reconcile(snapshot, folder, objects, manifest, policy_path=POLICY):
    policy = decode(policy_path.read_bytes())
    selected = snapshot.read_bytes()
    catalog = decode(selected)
    tables = {t["id"]: t for t in catalog["tables"]}
    root, _ = load(objects, manifest)
    if (root["version"] != 3 or root["policy"] != sha(compact(policy).encode())
            or len(tables) != len(catalog["tables"]) or tables.keys() != policy["tables"].keys()
            or root["sources"].keys() != tables.keys() or not tables.keys() <= root["roots"].keys()
            or {n for n, t in tables.items() if t["family"] == "cbo-data"} != DIMENSIONS.keys()
            or any(j["parent"] in DIMENSIONS or j["child"] in DIMENSIONS for j in catalog["joins"])):
        raise ValueError("Manifest, policy or selected batch mismatch")
    paths = {name: folder / f"{name}.parquet" for name in DIMENSIONS}
    before = {name: stamp(path) for name, path in paths.items()}
    with duckdb.connect(config={"threads": 2, "memory_limit": "512MB", "max_temp_directory_size": "0B"}) as db:
        stats = {name: compare(db, tables[name], policy["tables"][name], root, path, objects)
                 for name, path in paths.items()}
    if snapshot.read_bytes() != selected or any(before[n] != stamp(p) for n, p in paths.items()):
        raise ValueError("Selection changed during reconciliation")
    return dict(manifest=manifest, selectedSha256=sha(selected), stats=stats)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("snapshot", "input", "objects"):
        parser.add_argument("--" + option, type=Path, required=True)
    parser.add_argument("--manifest", required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(reconcile(args.snapshot, args.input, args.objects, args.manifest), indent=2))
    except (ValueError, OSError, AttributeError, KeyError, TypeError, duckdb.Error) as exc:
        parser.error(str(exc))
