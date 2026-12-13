# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1", "pyarrow==23.0.0", "numpy==2.4.1"]
# ///
"""Compare a v6 table against every row of its externally pinned local Parquet inputs.

The caller verifies source hashes before passing full members or matching
column subsets in member order. This checker never imports the producer.
"""
import argparse
import json
import os
from pathlib import Path
import re
import runpy
import tempfile
from urllib.parse import quote_plus

import duckdb
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

# Share the v4/v5 checker's bounded object reads and strict JSON checks.
base = runpy.run_path(str(Path(__file__).resolve().parents[1] / "profile_parquet/verify.py"))
Objects, require, same, sha = (base[name] for name in ("Objects", "require", "same", "sha"))
LIMIT, SCHEMA = base["LIMIT"], base["SCHEMA"]
KEY_TYPES = {"VARCHAR", "INTEGER", "BIGINT", "DATE", "TIMESTAMP WITH TIME ZONE"}
FIELD_TYPES = {"VARCHAR", "INTEGER", "BIGINT", "DATE", "SMALLINT", "BOOLEAN"}
BATCH = 32768
POLICY = json.loads((Path(__file__).resolve().parents[2] / "lib/profile-index-fields.json").read_bytes())
ENCODED = {"bill_committee_activities", "comments_index", "fr_docket_links", "public_activity_events",
           "sec_issuer_sources", "treaties"}


def check_inputs(db, manifest, paths):
    name = manifest["id"]
    extra = {"keyEncoding"} if name in ENCODED else set()
    if name in ENCODED:
        require(same(manifest.get("keyEncoding"), 1), "wrong key encoding")
    if name in POLICY:
        require(all(same(manifest.get(k), v) for k, v in POLICY[name].items()), "wrong selected fields")

    def fits_route(parts):
        filters = []
        for (column, kind), part in zip(manifest["key"], parts, strict=True):
            if part is None:
                return False
            if part == "null:v1":
                filters.append(dict(column=column, value="", isNull=True))
            else:
                # Timestamp keys store nanoseconds. Their UTC route has fixed microsecond width.
                value = "2000-01-01T00:00:00.000000Z" if kind == "TIMESTAMP WITH TIME ZONE" else part.split(":", 1)[1]
                filters.append(dict(column=column, value=value))
        where = quote_plus(base["compact"](filters), safe="*").replace("~", "%7E")
        return len(f"/?table={name}&where={where}&view=profile") <= 16384

    db.create_function("fits_profile_route", fits_route, ["VARCHAR[]"], "BOOLEAN")
    if name == "public_activity_events":
        # json.dumps and JSON.stringify both use lowercase control escapes.
        db.create_function("encode_event_key", lambda parts: base["compact"](parts), ["VARCHAR[]"], "VARCHAR")
    require(set(manifest) == extra | {"version", "id", "family", "artifactDigest", "members",
                              "rows", "bytes", "key", "fields"} and manifest["version"] == 6,
            "invalid source manifest")
    members = manifest["members"]
    require(paths and len(paths) == len(members) and sum(m["rows"] for m in members) == manifest["rows"]
            and sum(m["byteSize"] for m in members) == manifest["bytes"], "source member mismatch")
    require(manifest["key"] and all(t in KEY_TYPES for _, t in manifest["key"])
            and all(t in FIELD_TYPES for _, t in manifest["fields"]), "unsupported column type")
    columns = manifest["key"] + manifest["fields"]
    require(len({name.lower() for name, _ in columns}) == len(columns), "repeated column")
    for path, member in zip(paths, members, strict=True):
        require(Path(path).is_file() and not re.search(r"[?*\[]", path), "expected a local member path")
        require(pq.read_metadata(path).num_rows == member["rows"], f"member row count mismatch {path}")
        schema = db.sql("DESCRIBE SELECT * FROM read_parquet(?, hive_partitioning=false)", params=[path])
        types = {row[0]: row[1] for row in schema.fetchall()}
        require(all(types.get(name) == t for name, t in columns), f"source schema mismatch {path}")


def ident(name):
    return '"' + name.replace('"', '""') + '"'


def fits(col, units):
    # JS counts two UTF-16 units per supplementary character. Most values
    # already fit by byte length, so only inspect borderline strings.
    return rf"""CASE WHEN strlen({col}) <= {units} THEN true
        WHEN length({col}) <= {units} THEN
        length({col}) + length(regexp_extract_all({col}, '[\x{{10000}}-\x{{10ffff}}]')) <= {units}
        ELSE false END"""


def component(name, kind):
    col = ident(name)
    if kind == "VARCHAR":
        # ECMAScript trim whitespace, excluding controls which fail anywhere.
        blank = r"[ \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]*"
        return rf"""CASE WHEN {fits(col, 2048)} AND NOT regexp_matches({col}, '[\x00-\x1f\x7f]')
            AND NOT regexp_full_match({col}, '{blank}') THEN 'string:' || {col} END"""
    if kind == "DATE":
        return f"""CASE WHEN {col} BETWEEN DATE '0000-01-01' AND DATE '9999-12-31'
            THEN 'string:' || strftime({col}, '%Y-%m-%d') END"""
    if kind == "TIMESTAMP WITH TIME ZONE":
        return f"""CASE WHEN {col} BETWEEN TIMESTAMPTZ '0000-01-01 00:00:00+23:59'
            AND TIMESTAMPTZ '9999-12-31 23:59:59.999999-23:59'
            THEN 'bigint:' || (epoch_us({col})::HUGEINT * 1000)::VARCHAR END"""
    tag = "number" if kind == "INTEGER" else "bigint"
    return f"'{tag}:' || {col}::VARCHAR"


def source_component(table, name, kind):
    """Freeze the reviewed exceptions independently from the producer's field rules."""
    col, ordinary = ident(name), component(name, kind)
    if (table, name) in {("bill_committee_activities", "activity_date"), ("treaties", "suffix")}:
        return f"CASE WHEN {col} = '' THEN 'string:' ELSE {ordinary} END"
    if table == "public_activity_events" and name == "subject_id":
        return rf"""CASE
            WHEN event_type IN ('bill_added', 'stage_changed') AND subject_id = '' THEN 'string:'
            WHEN event_type = 'version_added' AND contains(subject_id, chr(31))
              AND {fits(col, 2048)} AND NOT regexp_matches(subject_id, '[\x00-\x1e\x7f]')
              AND list_bool_and(list_transform(string_split(subject_id, chr(31)), lambda part:
                NOT regexp_full_match(part, '[ \x{{a0}}\x{{1680}}\x{{2000}}-\x{{200a}}\x{{2028}}\x{{2029}}\x{{202f}}\x{{205f}}\x{{3000}}\x{{feff}}]*')))
            THEN 'string:' || subject_id ELSE {ordinary} END"""
    null_for = {
        ("comments_index", "year"): "month IS NULL AND docket_id IS NOT NULL",
        ("comments_index", "month"): "year IS NULL AND docket_id IS NOT NULL",
        ("comments_index", "docket_id"): "year IS NOT NULL AND month IS NOT NULL",
        ("fr_docket_links", "docket_source_ordinal"): "link_source = 'regulations_dot_gov_info'",
        ("sec_issuer_sources", "continuation"): "true",
    }.get((table, name))
    if null_for:
        return f"CASE WHEN {col} IS NULL AND {null_for} THEN 'null:v1' ELSE {ordinary} END"
    return ordinary


def source_batches(db, manifest, paths, lower, upper):
    parts = ", ".join(source_component(manifest["id"], *pair) for pair in manifest["key"])
    encode = "encode_event_key" if manifest["id"] == "public_activity_events" else "to_json"
    values = []
    for name, kind in manifest["fields"]:
        col = ident(name)
        values.append(f"CASE WHEN {fits(col, 220)} THEN {col} END" if kind == "VARCHAR" else f"{col}::VARCHAR")
    # Count invalid rows only in the first range. Never partition equal keys.
    params = [paths]
    bounds = []
    if lower is not None:
        bounds.append("k >= ?")
        params.append(lower)
    if upper is not None:
        bounds.append("k < ?")
        params.append(upper)
    predicate = " AND ".join(bounds) or "true"
    if lower is None:
        predicate = f"k IS NULL OR ({predicate})"
    # Encoded JSON bytes expand at most threefold in a URL. Allow separately
    # for field names, filter syntax, null markers and timestamp formatting.
    overhead = len(manifest["id"]) + 64 + sum(180 + 3*len(base["compact"](k).encode()) for k, _ in manifest["key"])
    query = f"""
        WITH components AS (
            SELECT [{parts}] AS typed_parts, [{', '.join(values)}] AS field_values
            FROM read_parquet(?, hive_partitioning=false)
        ), encoded AS (
            SELECT typed_parts, {encode}(typed_parts)::VARCHAR AS encoded_key,
                   CASE WHEN list_count(typed_parts) = {len(manifest['key'])}
                        THEN to_json({{'v': field_values}})::VARCHAR
                        ELSE left(to_json(typed_parts)::VARCHAR, 220) END AS body
            FROM components
        ), keyed AS (
            SELECT CASE WHEN list_count(typed_parts) <> {len(manifest['key'])} THEN NULL
                        WHEN {overhead} + strlen(encoded_key)*3 <= 16384 THEN encoded_key
                        WHEN fits_profile_route(typed_parts) THEN encoded_key END AS k, body
            FROM encoded
        )
        SELECT k, body FROM keyed WHERE {predicate} ORDER BY k NULLS LAST
    """
    return db.sql(query, params=params).to_arrow_reader(BATCH)


def unique_batches(reader, stats):
    """Suppress both sides of every collision, including across Arrow batches."""
    previous = pa.array([""])
    batch = next(reader, None)
    while batch is not None:
        following = next(reader, None)
        keys = batch.column(0)
        if keys.null_count:
            valid = len(keys) - keys.null_count
            stats["invalidRows"] += keys.null_count
            samples = stats["invalidSamples"]
            samples.extend(batch.column(1).slice(valid, 3 - len(samples)).to_pylist())
            batch = batch.slice(0, valid)
            keys = batch.column(0)
        if len(keys):
            after = following.column(0).slice(0, 1) if following is not None else pa.array([""])
            left = pa.chunked_array([previous, keys.slice(0, len(keys)-1)])
            right = pa.chunked_array([keys.slice(1), after])
            repeated = pc.or_(pc.equal(keys, left), pc.fill_null(pc.equal(keys, right), False))
            previous = keys.slice(len(keys)-1)
            count = pc.sum(repeated).as_py()
            if count:
                stats["duplicateRows"] += count
                stats["duplicateGroups"] += pc.sum(pc.and_(repeated, pc.not_equal(keys, left))).as_py()
                samples = stats["duplicateSamples"]
                samples.extend(pc.filter(keys, repeated).slice(0, 3 - len(samples)).to_pylist())
                batch = batch.filter(pc.invert(repeated))
            if len(batch):
                yield batch
        batch = following


def descriptors(store, table, digest, first=None, depth=0):
    node = store.node(digest)
    if "children" not in node:
        yield first, node
        return
    children = node["children"]
    require(depth < 3 and isinstance(children, list) and len(children) <= 768 and (children or not depth)
            and same(node, dict(version=1, table=table, children=children)), "invalid directory")
    previous = ""
    for child in children:
        require(isinstance(child, list) and len(child) == 2 and isinstance(child[0], str)
                and child[0] > previous and (previous or first is None or child[0] == first),
                "misrouted directory")
        previous = child[0]
        yield from descriptors(store, table, child[1], previous, depth+1)


def read_file(store, table, first, node, stats):
    """Rebuild the authenticated ranges from the physical Parquet metadata."""
    digest = node.get("file")
    raw = store.read(digest, ".parquet", 16 * 1024**2)
    require(raw[:4] == raw[-4:] == b"PAR1", "bad Parquet magic")
    footer = len(raw) - int.from_bytes(raw[-8:-4], "little") - 8
    require(footer > 4 and len(raw)-footer <= LIMIT, "invalid footer")
    stats["maxFooterBytes"] = max(stats["maxFooterBytes"], len(raw)-footer)
    offset, count, groups = 4, 0, []
    with pq.ParquetFile(pa.BufferReader(raw)) as parquet:
        require(parquet.schema_arrow == SCHEMA and parquet.metadata.num_columns == 2
                and 1 <= parquet.num_row_groups <= 64, "invalid schema or group count")
        for i in range(parquet.num_row_groups):
            group = parquet.metadata.row_group(i)
            require(group.num_columns == 2 and 1 <= group.num_rows <= 1024, "invalid group")
            start, expanded = offset, 0
            for j, name in enumerate(SCHEMA.names):
                col = group.column(j)
                require(not col.file_path and col.path_in_schema == name and col.data_page_offset == offset
                        and col.num_values == group.num_rows and col.compression == "ZSTD"
                        and not col.is_stats_set and not col.has_dictionary_page
                        and col.total_compressed_size > 0 and col.total_uncompressed_size > 0, "invalid column")
                offset += col.total_compressed_size
                expanded += col.total_uncompressed_size
            require(offset <= footer and offset-start <= LIMIT and expanded == group.total_byte_size <= LIMIT,
                    "invalid group range")
            stats["maxGroupBytes"] = max(stats["maxGroupBytes"], offset-start)
            stats["maxUncompressedBytes"] = max(stats["maxUncompressedBytes"], expanded)
            groups.append([count, start, sha(raw[start:offset]), group.num_rows])
            count += group.num_rows
        require(offset == footer and count == parquet.metadata.num_rows, "incomplete file coverage")
        rows = parquet.read(use_threads=False).combine_chunks()
    require(rows.num_rows == count and (first is None or first == rows.column(0)[0].as_py()), "wrong file boundary")
    for group in groups:
        group[0] = rows.column(0)[group[0]].as_py()
    expected = dict(version=1, table=table, file=digest, bytes=len(raw), footer=footer,
                    footerSha=sha(raw[footer:]), groups=groups)
    require(same(node, expected), f"descriptor mismatch {digest}")
    stats["groups"] += len(groups)
    return rows.to_batches()[0]


def compare_range(store, table, files, source, stats):
    batch = next(source, None)
    for first, node in files:
        rows = read_file(store, table, first, node, stats)
        while len(rows):
            require(batch is not None, "unexpected indexed row")
            length = min(len(rows), len(batch))
            for i, label in enumerate(("key", "payload")):
                require(rows.column(i).slice(0, length).equals(batch.column(i).slice(0, length)),
                        f"{label} mismatch in {table} at or after row {stats['unique']}")
            stats["unique"] += length
            rows = rows.slice(length)
            batch = batch.slice(length) if length < len(batch) else next(source, None)
    require(batch is None, "missing indexed row")


def verify(manifest: dict, paths: list[str], objects: Path, digest: str) -> dict:
    store = Objects(objects)
    candidate = store.node(digest)
    root = candidate.get("root")
    require(same(candidate, dict(manifest, root=root)), "candidate manifest mismatch")
    files = list(descriptors(store, manifest["id"], root))
    stats = dict(manifest=digest, rows=manifest["rows"], unique=0, duplicateRows=0, duplicateGroups=0, invalidRows=0,
                 duplicateSamples=[], invalidSamples=[], files=len(files), groups=0,
                 maxGroupBytes=0, maxUncompressedBytes=0, maxFooterBytes=0)
    # A bounded job can trade repeated column scans for smaller external sorts.
    partitions = min(max(1, len(files)), int(os.getenv("PROFILE_INDEX_PARTITIONS", "1")))
    require(partitions >= 1, "invalid partition count")
    with tempfile.TemporaryDirectory(dir=os.getenv("PROFILE_INDEX_TEMP_DIRECTORY")) as tmp, duckdb.connect(config={
        "threads": int(os.getenv("PROFILE_INDEX_THREADS", "1")),
        "memory_limit": os.getenv("PROFILE_INDEX_MEMORY_LIMIT", "512MiB"),
        "max_temp_directory_size": os.getenv("PROFILE_INDEX_TEMP_LIMIT", "2GiB"),
        "temp_directory": tmp, "TimeZone": "UTC",
    }) as db:
        db.execute("SET enable_progress_bar_print = false")  # stdout carries a single JSON report.
        check_inputs(db, manifest, paths)
        for i in range(partitions):
            start, end = i * len(files) // partitions, (i+1) * len(files) // partitions
            lower = files[start][0] if start else None
            upper = files[end][0] if end < len(files) else None
            with source_batches(db, manifest, paths, lower, upper) as reader:
                compare_range(store, manifest["id"], files[start:end], unique_batches(reader, stats), stats)
    require(stats["unique"] + stats["duplicateRows"] + stats["invalidRows"] == stats["rows"],
            "incomplete source accounting")
    store.check_inventory()
    return dict(stats, objects=len(store.names), bytes=store.bytes, maxJsonBytes=store.max_json,
                partitions=partitions)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--paths", type=Path, required=True)
    parser.add_argument("--objects", type=Path, required=True)
    parser.add_argument("--digest", required=True)
    args = parser.parse_args()
    print(json.dumps(verify(json.loads(args.manifest.read_bytes()), json.loads(args.paths.read_bytes()),
                            args.objects, args.digest)))
