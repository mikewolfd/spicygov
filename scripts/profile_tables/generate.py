# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1"]
# ///
"""Build immutable table and paged relationship indexes from a pinned local selection."""
import argparse
import hashlib
from itertools import groupby
import json
from pathlib import Path
import re
import runpy
import tempfile
from urllib.parse import quote_plus

import duckdb

ROOT = Path(__file__).resolve().parents[2]
POLICY = json.loads((ROOT / "lib/profile-table-policy.json").read_bytes())
TABLES = POLICY["tables"]
PAGE_SIZE = POLICY["pageSize"]
# Mirror supportingSection in lib/catalog.ts. These tables have no public profile route.
SUPPORTING_CATEGORIES = ("processing_evidence", "diagnostics", "source_evidence", "reference_data")
blocks = runpy.run_path(str(ROOT / "scripts/profile_blocks.py"))
canonical_key = blocks["canonical_key"]
rules = blocks["KEY_RULES"]
if POLICY["keyEncoding"] != rules["version"]:
    raise ValueError("Unsupported profile table key encoding")
# Only the registrations key has an optional component in this policy.
sam = rules["tables"]["sam_entities"]
if TABLES["sam_entities"]["key"] != sam["key"]:
    raise ValueError("Unexpected registration key")
NULLABLE = {"sam_entities": {sam["key"].index(field) for field in sam["null"]}}


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError("Duplicate selection field")
    return dict(pairs)


def selection(snapshot):
    catalog = json.loads(snapshot.read_bytes(), object_pairs_hook=unique)
    tables = {t["id"]: t for t in catalog["tables"]}
    if tables.keys() != TABLES.keys() or len(tables) != len(catalog["tables"]):
        raise ValueError("Expected exactly one selection per profile table")
    for rel in POLICY["relations"]:
        child, parent = rel["child"], rel["parent"]
        matches = [j for j in catalog["joins"]
                   if j["child"] == child and j["parent"] == parent
                   and j["child_columns"] == [rel["field"]] and j["parent_columns"] == TABLES[parent]["key"]]
        if (len(matches) != 1 or "child_filter" in matches[0] or "normalization" in matches[0]
                or matches[0]["completeKey"]["parent"] is not True
                or not all(matches[0]["directions"][d]["available"] is True for d in ("forward", "reverse"))
                or tables[child]["artifactDigest"] != tables[parent]["artifactDigest"]):
            raise ValueError(f"Unverified relationship for {child}.{rel['field']}")
    return tables


def load(db, table, path):
    name = table["id"]
    policy = TABLES[name]
    family, artifact = policy["family"], table["artifactDigest"]
    member_count = table.get("memberCount", 1)
    if (table["family"] != family or table.get("recordsAvailable", True) is not True
            or table.get("category") in SUPPORTING_CATEGORIES
            or table["metadataState"] not in ("current", "older-publication", "undocumented")
            or table["recordIdentity"]["basis"] != "declared_main_key"
            or table["recordIdentity"]["columns"] != policy["key"]
            or "memberManifest" in table or type(member_count) is not int or member_count != 1
            or len(table["members"]) != 1):
        raise ValueError(f"{name} requires its declared key and one readable file")
    member = table["members"][0]
    prefix = f"generations/{family}/{artifact[7:]}"
    if (not re.fullmatch(r"sha256:[a-f0-9]{64}", artifact)
            or table.get("prefix") != prefix
            or member["url"] != f"https://data.spicygov.ai/{prefix}/{name}.parquet"
            or not re.fullmatch(r'"[!#-~]+"', member.get("etag", ""))):
        raise ValueError(f"Unpinned source for {name}")
    if any(c in str(path) for c in "*?["):
        raise ValueError("Parquet input paths must be literal")
    if (type(table["bytes"]) is not int or type(member["byteSize"]) is not int
            or not table["bytes"] == member["byteSize"] == path.stat().st_size):
        raise ValueError(f"Invalid byte size for {name}")
    with path.open("rb") as f:
        if member["sha256"] != "sha256:" + hashlib.file_digest(f, "sha256").hexdigest():
            raise ValueError(f"Checksum mismatch for {name}")
    source = db.read_parquet(str(path), file_row_number=True, hive_partitioning=False)
    declared = {c["name"]: c["type"] for c in table["columns"]}
    physical = dict(zip(source.columns, map(str, source.types), strict=True))
    if (len(declared) != len(table["columns"]) or any(
            physical.get(k) != v or declared.get(k) != v for k, v in policy["fields"].items())):
        raise ValueError(f"Invalid public columns in {name}")
    source.create_view(name)
    if (type(table["rows"]) is not int or type(member["rows"]) is not int
            or not table["rows"] == member["rows"] == db.sql(f"SELECT count(*) FROM {name}").fetchall()[0][0]):
        raise ValueError(f"Wrong row count in {name}")
    return {"artifactDigest": artifact, **{k: member[k] for k in ("url", "sha256", "etag", "byteSize", "rows")}}


# Column and table identifiers in SQL come only from the checked-in policy.
def projection(name):
    fields = []
    for field, kind in TABLES[name]["fields"].items():
        if kind == "DATE":
            fields.append(f"CASE WHEN {field} IS NULL OR year({field}) BETWEEN 0 AND 9999 "
                          f"THEN strftime({field}, '%Y-%m-%d') ELSE error('Invalid {field}') END AS {field}")
        else:
            fields.append(field)
    return ", ".join(fields)


def identity(name, row):
    spec = TABLES[name]
    values = [row[k] for k in spec["key"]]
    literals = [None if v is None else str(v) for v in values]
    try:
        key = canonical_key([spec["fields"][k] for k in spec["key"]], literals,
                            nullable=NULLABLE.get(name, ()))
    except ValueError:
        return None
    if len(key) > 1000 and not fits_route(name, spec["key"], literals, "profile"):
        return None
    return key


def fits_route(name, columns, values, view):
    # Match profileRoute's encoded URL limit for both records and groups.
    filters = [{"column": k, "value": "", "isNull": True} if v is None else {"column": k, "value": v}
               for k, v in zip(columns, values, strict=True)]
    where = quote_plus(compact(filters), safe="*").replace("~", "%7E")
    return len(f"/?table={name}&where={where}&view={view}") <= 16384


def batches(cursor):
    while rows := cursor.fetchmany(512):
        yield from rows


def records(db, name, stats):
    spec = TABLES[name]
    key = spec["key"]
    tags = {"VARCHAR": "string", "INTEGER": "number", "BIGINT": "bigint"}
    parts = [f"'{tags[spec['fields'][k]]}:' || {k}::VARCHAR" for k in key]
    for i in NULLABLE.get(name, ()):
        parts[i] = f"coalesce({parts[i]}, '{blocks['NULL_COMPONENT']}')"
    counts = {r["child"] + "." + r["field"]:
              f"(SELECT count(*) FROM {r['child']} c WHERE c.{r['field']} = t.{key[0]})"
              for r in POLICY["relations"] if r["parent"] == name}
    cursor = db.execute(f"""
        SELECT left(sha256(to_json([{','.join(parts)}])::VARCHAR), 2) AS bucket,
               count(*) OVER by_key, row_number() OVER by_key,
               {', '.join([*counts.values(), projection(name)])}
        FROM {name} t WINDOW by_key AS (PARTITION BY {','.join(key)}) ORDER BY bucket
    """)
    for prefix, multiplicity, position, *values in batches(cursor):
        row = dict(zip(spec["fields"], values[len(counts):], strict=True))
        encoded = identity(name, row)
        if encoded is None:
            stats["incomplete"] += 1
        elif multiplicity != 1:
            stats["duplicateRows"] += 1
            stats["duplicateGroups"] += int(position == 1)
        else:
            if not hashlib.sha256(encoded.encode()).hexdigest().startswith(prefix):
                raise ValueError("Inconsistent record routing")
            stats["prepared"] += 1
            yield encoded, {"row": row, "counts": dict(zip(counts, values[:len(counts)], strict=True))}


def pages(db, name, field, parent, stats):
    spec = TABLES[name]
    # Calculate key multiplicity across the entire file before restricting to matching parents.
    # Order equal values by their actual Parquet positions, even across row groups.
    scope = ""
    if parent:
        pk, = TABLES[parent]["key"]
        scope = f"WHERE {field} IN (SELECT {pk} FROM {parent} GROUP BY {pk} HAVING count(*) = 1)"
    cursor = db.execute(f"""
        WITH identified AS (
          SELECT file_row_number, {projection(name)},
                 count(*) OVER (PARTITION BY {','.join(spec['key'])}) AS multiplicity FROM {name}
        ), numbered AS (
          SELECT *, count(*) OVER (PARTITION BY {field}) AS total,
                 (row_number() OVER (PARTITION BY {field} ORDER BY file_row_number) - 1) // {PAGE_SIZE} AS page
          FROM identified {scope}
        )
        SELECT left(sha256(to_json(['string:' || {field}, 'number:' || page::VARCHAR])::VARCHAR), 2),
               {field}, page, total, multiplicity, {','.join(spec['fields'])}
        FROM numbered WHERE {field} IS NOT NULL
        ORDER BY 1, 2, 3, file_row_number
    """)
    for (prefix, value, page, total), group in groupby(batches(cursor), lambda item: item[:4]):
        if not parent and len(value) > 1000 and not fits_route(name, [field], [value], "collection"):
            continue
        if parent and identity(parent, {pk: value}) is None:
            continue
        try:
            key = canonical_key(["VARCHAR", "INTEGER"], [value, str(page)])
        except ValueError:
            continue
        if not hashlib.sha256(key.encode()).hexdigest().startswith(prefix):
            raise ValueError("Inconsistent page routing")
        items = []
        for _, _, _, _, multiplicity, *values in group:
            row = dict(zip(spec["fields"], values, strict=True))
            items.append({"row": row, "linkable": multiplicity == 1 and identity(name, row) is not None})
        if len(items) != min(PAGE_SIZE, total - page * PAGE_SIZE):
            raise ValueError("Incomplete profile page")
        stats["pages"] += 1
        stats["rows"] += len(items)
        yield key, {"count": total, "rows": items}


def stamp(path):
    s = path.stat()
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns


def build(snapshot, folder, output, *, strict=False):
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    tables = selection(snapshot)
    paths = {n: (folder / f"{n}.parquet").absolute() for n in TABLES}
    before = {n: stamp(p) for n, p in paths.items()}
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp) / "objects"
        stage.mkdir()
        size = count = 0

        def put(digest, data):
            nonlocal size, count
            with (stage / f"{digest}.json").open("xb") as f:
                f.write(data)
            size += len(data)
            count += 1

        config = {"threads": 2, "memory_limit": "1GiB",
                  "temp_directory": str(Path(tmp) / "spill")}
        roots, stats = {}, {}
        with duckdb.connect(config=config) as db:
            # DuckDB 1.5.5 reports the connect-time spill limit but only enforces it after SET.
            db.execute("SET max_temp_directory_size = ?", [f"{blocks['MAX_SPILL_BYTES']}B"])
            sources = {n: load(db, tables[n], path) for n, path in paths.items()}
            for name in TABLES:
                stats[name] = {"prepared": 0, "incomplete": 0, "duplicateRows": 0, "duplicateGroups": 0}
                roots[name] = blocks["build_partitioned"](name, records(db, name, stats[name]), put)
                if sum(stats[name][k] for k in ("prepared", "incomplete", "duplicateRows")) != sources[name]["rows"]:
                    raise ValueError(f"Unaccounted rows in {name}")
                if strict and (stats[name]["incomplete"] or stats[name]["duplicateRows"]):
                    raise ValueError(f"{name} lost coverage: {stats[name]}")
            lists = [dict(child=c, field=f) for c, f in POLICY["groups"].items()] + POLICY["relations"]
            for rel in lists:
                index = rel["child"] + "." + rel["field"]
                stats[index] = {"pages": 0, "rows": 0}
                entries = pages(db, rel["child"], rel["field"], rel.get("parent"), stats[index])
                roots[index] = blocks["build_partitioned"](index, entries, put)
        if any(stamp(p) != before[n] for n, p in paths.items()):
            raise ValueError("Source changed during profile build")
        descriptor = compact({"version": 3, "policy": hashlib.sha256(compact(POLICY)).hexdigest(),
                              "sources": sources, "roots": roots})
        manifest = hashlib.sha256(descriptor).hexdigest()
        put(manifest, descriptor)
        if output.exists() or output.is_symlink():
            raise FileExistsError(output)
        stage.rename(output)
        return {"manifest": manifest, "objects": count, "bytes": size, "stats": stats}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("snapshot", "input", "output"):
        parser.add_argument("--" + option, type=Path, required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(build(args.snapshot, args.input, args.output, strict=True)))
    except (ValueError, KeyError, IndexError, TypeError, AttributeError, OSError, duckdb.Error) as exc:
        parser.error(str(exc))
