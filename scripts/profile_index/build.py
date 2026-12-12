# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb==2.0.1", "pyarrow==23.0.0"]
# ///
"""Build one v6 profile index from ordered, externally verified Parquet members.

The caller pins source hashes and ETags before staging local paths. Each path
may also be a verified, row-preserving subset of the original columns. No
private paths or diagnostic samples are included in the served objects.
"""
import argparse
from bisect import bisect_right
import io
import json
import os
from pathlib import Path
import re
import runpy
import tempfile

import duckdb
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

parquet = runpy.run_path(str(Path(__file__).resolve().parents[1] / "profile_parquet/build.py"))
compact, digest, LIMIT, SCHEMA = (parquet[k] for k in ("compact", "digest", "LIMIT", "SCHEMA"))
blocks = parquet["blocks"]
RULES = blocks["KEY_RULES"]["tables"]
POLICY = json.loads((parquet["ROOT"] / "lib/profile-index-fields.json").read_bytes())
GROUP_TARGET = 192 * 1024
BATCH_ROWS = 16384
KEY_TYPES = {"VARCHAR", "DATE", "INTEGER", "BIGINT", "TIMESTAMP WITH TIME ZONE"}
FIELD_TYPES = {"VARCHAR", "DATE", "INTEGER", "BIGINT", "SMALLINT", "BOOLEAN"}


def validate(db, manifest, paths):
    extra = set()
    if manifest["id"] in RULES:
        rule = RULES[manifest["id"]]
        extra.add("keyEncoding")
        if ([name for name, _ in manifest["key"]] != rule["key"] or
                manifest["id"] not in POLICY or type(manifest.get("keyEncoding")) is not int or
                manifest["keyEncoding"] != blocks["KEY_RULES"]["version"]):
            raise ValueError("Unsupported key encoding or column order")
    if manifest["id"] in POLICY and any(manifest.get(k) != v for k, v in POLICY[manifest["id"]].items()):
        raise ValueError("Profile fields do not match the selected policy")
    if (manifest.keys() != extra | {"version", "id", "family", "artifactDigest", "rows", "bytes",
                            "members", "key", "fields"} or manifest["version"] != 6
            or not re.fullmatch(r"[a-zA-Z0-9_]+", manifest["id"])
            or not re.fullmatch(r"[a-zA-Z0-9_-]+", manifest["family"])
            or not re.fullmatch("sha256:[a-f0-9]{64}", manifest["artifactDigest"])
            or not manifest["key"] or not isinstance(paths, list) or not paths
            or len(paths) != len(manifest["members"])):
        raise ValueError("Invalid selected table or missing input members")
    columns = {}
    for kind, allowed in (("key", KEY_TYPES), ("fields", FIELD_TYPES)):
        for name, typ in manifest[kind]:
            if not isinstance(name, str) or not name or name in columns or typ not in allowed:
                raise ValueError(f"Invalid {kind} column {name}")
            columns[name] = typ
    prefix = (f"https://data.spicygov.ai/generations/{manifest['family']}/"
              f"{manifest['artifactDigest'][7:]}/{manifest['id']}")
    urls = set()
    for path, member in zip(paths, manifest["members"], strict=True):
        url = member["url"]
        if (member.keys() != {"url", "rows", "byteSize", "sha256", "etag"} or url in urls
                or not (url == prefix + ".parquet" or url.startswith(prefix + "/") and url.endswith(".parquet"))
                or not re.fullmatch(r'"[!#-~]+"', member["etag"])
                or not re.fullmatch("sha256:[a-f0-9]{64}", member["sha256"])
                or any(type(member[k]) is not int or not 0 <= member[k] < 2**53 for k in ("rows", "byteSize"))):
            raise ValueError(f"Invalid source pin for {url}")
        urls.add(url)
        if any(c in path for c in "*?[") or not Path(path).is_file():
            raise ValueError("Expected literal local Parquet paths")
        source = db.read_parquet(path, hive_partitioning=False)
        types = dict(zip(source.columns, map(str, source.types), strict=True))
        if any(types.get(k) != v for k, v in columns.items()):
            raise ValueError(f"Wrong selected schema for {url}")
        if pq.read_metadata(path).num_rows != member["rows"]:
            raise ValueError(f"Wrong selected row count for {url}")
    for total, part in (("rows", "rows"), ("bytes", "byteSize")):
        if type(manifest[total]) is not int or manifest[total] != sum(m[part] for m in manifest["members"]):
            raise ValueError(f"Wrong table {total}")


def quoted(name):
    return '"' + name.replace('"', '""') + '"'


def fits(value, limit):
    # UTF-8 byte length is a cheap upper bound. Supplementary characters
    # contribute two UTF-16 code units to JavaScript String.length.
    return (f"CASE WHEN strlen({value}) <= {limit} THEN true "
            f"WHEN length({value}) <= {limit} THEN "
            f"length(regexp_replace({value}, '[\\x{{10000}}-\\x{{10ffff}}]', 'xx', 'g')) <= {limit} "
            "ELSE false END")


def allowed(column, choices):
    # Choices come from the checked-in field policy, never from a source row.
    literals = ", ".join("'" + choice.replace("'", "''") + "'" for choice in choices)
    return f"{quoted(column)} IN ({literals})"


def text_check(name, rule):
    col = quoted(name)
    nonblank = f"regexp_matches({col}, '[^{blocks['BLANK']}]')"
    valid = [rf"({nonblank} AND NOT regexp_matches({col}, '[\x00-\x1f\x7f]'))"]
    if name in rule.get("empty", []):
        event = allowed("event_type", rule["emptyEvents"]) if "emptyEvents" in rule else "true"
        valid.append(f"({col} = '' AND {event})")
    if name in rule.get("separator", []):
        event = allowed("event_type", rule["separatorEvents"])
        # Only nonblank parts, no other control characters.
        blank_part = rf"(^|\x1f)[{blocks['BLANK']}]*(\x1f|$)"
        valid.append(rf"""({event} AND NOT regexp_matches({col}, '[\x00-\x1e\x7f]')
                           AND NOT regexp_matches({col}, '{blank_part}'))""")
    return f"({fits(col, 2048)} AND ({' OR '.join(valid)}))"


def route_check(manifest):
    """Match URLSearchParams, paying for serialization only on large keys."""
    prefix = len(f"/?table={manifest['id']}&where=&view=profile")
    filters, lengths = [], []
    for name, kind in manifest["key"]:
        col, label = quoted(name), "'" + name.replace("'", "''") + "'"
        if kind == "VARCHAR":
            lengths.append(f"coalesce(strlen({col}), 0)")
        value = (f"strftime({col}, '%Y-%m-%dT%H:%M:%S.%fZ')" if kind == "TIMESTAMP WITH TIME ZONE"
                 else f"{col}::VARCHAR")
        filters.append(f"""CASE WHEN {col} IS NULL THEN json_object('column',{label},'value','','isNull',true)
                            ELSE json_object('column',{label},'value',{value}) END""")
    # At most eight encoded characters per raw byte (U+001F becomes %5Cu001F).
    # Reserve 32 bytes for non-string values and include the optional null marker.
    template = [{"column": k, "value": "" if t == "VARCHAR" else "0"*32, "isNull": True}
                for k, t in manifest["key"]]
    maximum = (16384 - prefix - 3 * len(compact(template))) // 8
    raw = " + ".join(lengths) or "0"
    encoded = f"url_encode(json_array({','.join(filters)})::VARCHAR)"
    where = f"replace(replace(replace({encoded}, '%20', '+'), '%2A', '*'), '~', '%7E')"
    return f"CASE WHEN {raw} <= {maximum} THEN true ELSE strlen({where}) <= {16384 - prefix} END"


def expressions(manifest):
    rule = RULES.get(manifest["id"], {})
    checks, parts, values, samples = [], [], [], []
    for name, typ in manifest["key"]:
        col = quoted(name)
        check = f"{col} IS NOT NULL"
        samples.append(f"left({col}::VARCHAR, 100)")
        if typ == "VARCHAR":
            check = text_check(name, rule)
            parts.append(f"'string:' || {col}")
        elif typ == "DATE":
            checks.append(f"year({col}) BETWEEN 0 AND 9999")
            parts.append(f"'string:' || strftime({col}, '%Y-%m-%d')")
        elif typ == "TIMESTAMP WITH TIME ZONE":
            ns = f"(epoch_us({col})::HUGEINT * 1000)"
            checks.append(f"{ns} BETWEEN {blocks['MIN_NS']}::HUGEINT AND {blocks['MAX_NS']}::HUGEINT")
            parts.append(f"'bigint:' || {ns}::VARCHAR")
        else:
            tag = "number" if typ == "INTEGER" else "bigint"
            parts.append(f"'{tag}:' || {col}::VARCHAR")
        if name in rule.get("null", []):
            parts[-1] = f"coalesce({parts[-1]}, '{blocks['NULL_COMPONENT']}')"
            context = [allowed(k, choices) for k, choices in rule.get("when", {}).items()]
            null_case = " AND ".join([f"{col} IS NULL", *context])
            check = f"({check} OR ({null_case}))"
        checks.append(check)
    if "nullGroups" in rule:
        # Permit a complete key or exactly one declared group of absent fields.
        cases = [" AND ".join(f"{quoted(k)} IS {'NOT ' if k not in group else ''}NULL" for k in rule["null"])
                 for group in [[], *rule["nullGroups"]]]
        checks.append("(" + " OR ".join(cases) + ")")
    for name, typ in manifest["fields"]:
        col = quoted(name)
        values.append(f"CASE WHEN {fits(col, 220)} THEN {col} END" if typ == "VARCHAR" else f"{col}::VARCHAR")
    key = f"json_array({','.join(parts)})::VARCHAR"
    if "separator" in rule:
        # DuckDB emits uppercase U+001F escapes. Protect literal backslashes
        # with a byte absent from JSON before matching the browser's spelling.
        key = rf"replace(replace(replace({key}, '\\', chr(1)), '\u001F', '\u001f'), chr(1), '\\')"
    payload = f"json_object('v', json_array({','.join(values)}))::VARCHAR"
    sample = f"json_array({','.join(samples)})::VARCHAR"
    checks.append(route_check(manifest))
    return key, payload, sample, " AND ".join(checks)


def ordered_batches(db, manifest, paths):
    key, payload, sample, valid = expressions(manifest)
    source = "read_parquet(?, hive_partitioning=false)"
    count = int(os.getenv("PROFILE_INDEX_PARTITIONS", "1"))
    if not 1 <= count <= 256:
        raise ValueError("Expected 1 to 256 sort partitions")
    cuts = []
    if count > 1:
        # Select split points from a deterministic sample of keys. Use disjoint
        # half-open intervals over the same bytes used for sorting, keeping all
        # copies of a duplicate together. Additional scans trade I/O for space.
        columns = ",".join(quoted(k) for k, _ in manifest["key"])
        fraction = max(1, manifest["rows"] // 32768)
        quantiles = [i / count for i in range(1, count)]
        result = db.sql(f"""
            SELECT quantile_disc({key}, ?) FROM {source}
            WHERE hash({columns}) % {fraction} = 0
        """, params=[quantiles, paths]).fetchall()[0][0]
        cuts = sorted(set(result or []))
    for lo, hi in zip([None, *cuts], [*cuts, None], strict=True):
        where, params = [], [paths]
        for bound, op in ((lo, ">="), (hi, "<")):
            if bound is not None:
                where.append(f"{key} {op} ?")
                params.append(bound)
        query = f"""
            SELECT CASE WHEN {valid} THEN {key} END AS key,
                   CASE WHEN {valid} THEN {payload} ELSE {sample} END AS payload
            FROM {source}
            WHERE {" AND ".join(where) or "true"}
            ORDER BY 1 NULLS LAST
        """
        yield from db.sql(query, params=params).to_arrow_reader(BATCH_ROWS)


def unique_batches(reader, report):
    # Check both neighbours, including those outside the current Arrow batch.
    # This discards every row in a duplicate run, even across input files.
    prior = None
    batch = next(reader, None)
    while batch is not None:
        following = next(reader, None)
        keys = batch.column(0)
        n = len(keys) - keys.null_count
        if keys.null_count:
            report["invalidRows"] += keys.null_count
            samples = report["invalidSamples"]
            samples.extend(json.loads(s.as_py()) for s in batch.column(1).slice(n, 4 - len(samples)))
        if n:
            keys = keys.slice(0, n)
            first, last = keys[0].as_py(), keys[-1].as_py()
            after = following.column(0)[0].as_py() if following else None
            left, right = keys.slice(0, n - 1), keys.slice(1)
            if (prior is not None and first < prior) or pc.any(pc.greater(left, right)).as_py():
                raise ValueError("Out of order source keys")
            same = pc.equal(left, right)
            batch = batch.slice(0, n)
            if prior == first or last == after or pc.any(same).as_py():
                rejected = pc.or_(pa.concat_arrays([pa.array([prior == first]), same]),
                                  pa.concat_arrays([same, pa.array([last == after])]))
                samples = report["duplicateSamples"]
                if len(samples) < 4:
                    for key in pc.unique(pc.filter(keys, rejected)).slice(0, 4 - len(samples)).to_pylist():
                        if key not in samples:
                            samples.append(key)
                batch = batch.filter(pc.invert(rejected))
                report["duplicateRows"] += n - len(batch)
            if len(batch):
                report["unique"] += len(batch)
                yield batch
            prior = last
        batch = following


def groups(batches):
    for batch in batches:
        # PLAIN required byte arrays cost two 4-byte lengths plus the UTF-8 bytes.
        widths = pc.add(pc.add(*map(pc.binary_length, batch.columns)), 8)
        ends = pc.cumulative_sum(widths).buffers()[1]
        offsets = memoryview(ends).cast("q")[:len(batch)]
        start = used = 0
        while start < len(batch):
            end = bisect_right(offsets, used + GROUP_TARGET, start, min(start + 1024, len(batch)))
            end = max(start + 1, end)
            yield pa.Table.from_arrays(batch.slice(start, end - start).columns, schema=SCHEMA)
            start, used = end, offsets[end - 1]


def write_file(table, chunks, put):
    stream = io.BytesIO()
    with pq.ParquetWriter(stream, SCHEMA, compression="zstd", compression_level=6,
                          use_dictionary=False, write_statistics=False) as writer:
        for chunk in chunks:
            writer.write_table(chunk)
    data = stream.getvalue()
    footer = len(data) - 8 - int.from_bytes(data[-8:-4], "little")
    if len(data) > 16 * 1024**2 or not 4 < footer < len(data) or len(data) - footer > LIMIT:
        raise ValueError("Invalid file or footer size")
    metadata = pq.read_metadata(pa.BufferReader(data))
    ranges, offset = [], 4
    for i, chunk in enumerate(chunks):
        rg = metadata.row_group(i)
        length = sum(rg.column(j).total_compressed_size for j in range(2))
        if (rg.num_rows != len(chunk) or rg.column(0).data_page_offset != offset
                or not 0 < length <= LIMIT or rg.total_byte_size > LIMIT):
            raise ValueError(f"Invalid or oversized Parquet group in {table}")
        ranges.append([chunk[0][0].as_py(), offset, digest(data[offset:offset + length]), len(chunk)])
        offset += length
    if offset != footer or metadata.num_row_groups != len(chunks):
        raise ValueError("Parquet ranges must cover all data")
    return put({"version": 1, "table": table, "file": put(data), "bytes": len(data),
                "footer": footer, "footerSha": digest(data[footer:]), "groups": ranges})


def write_index(table, batches, put, report):
    children, chunks = [], []
    budget = 0

    def flush():
        children.append([chunks[0][0][0].as_py(), write_file(table, chunks, put)])
        chunks.clear()
        report["files"] += 1

    for chunk in groups(batches):
        cost = len(compact(chunk[0][0].as_py())) + 96
        if chunks and (len(chunks) == 64 or budget + cost > LIMIT - 1024):
            flush()
            budget = 0
        budget += cost
        chunks.append(chunk)
        report["groups"] += 1
    if chunks:
        flush()
    node = {"version": 1, "table": table, "children": []}
    if not children:
        return put(node)
    for _ in range(3):
        if len(children) == 1:
            break
        parents, page = [], []
        used = len(compact(node))
        for child in children:
            cost = len(compact(child)) + 1
            if page and (len(page) == 768 or used + cost > LIMIT):
                parents.append([page[0][0], put({**node, "children": page})])
                used, page = len(compact(node)), []
            page.append(child)
            used += cost
        parents.append([page[0][0], put({**node, "children": page})])
        children = parents
    if len(children) != 1:
        raise ValueError("Too many directory levels")
    return children[0][1]


def build(manifest: dict, paths: list[str], output: Path) -> dict:
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    report = dict(rows=manifest["rows"], unique=0, duplicateRows=0, invalidRows=0,
                  duplicateSamples=[], invalidSamples=[], files=0, groups=0, objects=0, bytes=0)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp) / "objects"
        stage.mkdir()

        def put(value):
            binary = isinstance(value, bytes)
            data = value if binary else compact(value)
            if not binary and len(data) > LIMIT:
                raise ValueError("Oversized routing object")
            sha = digest(data)
            path = stage / (sha + (".parquet" if binary else ".json"))
            with path.open("xb") as f:
                f.write(data)
            report["objects"] += 1
            report["bytes"] += len(data)
            return sha

        with tempfile.TemporaryDirectory(dir=os.getenv("PROFILE_INDEX_TEMP_DIRECTORY", tmp)) as spill:
            config = dict(threads=os.getenv("PROFILE_INDEX_THREADS", "1"),
                          memory_limit=os.getenv("PROFILE_INDEX_MEMORY_LIMIT", "512MiB"),
                          max_temp_directory_size=os.getenv("PROFILE_INDEX_TEMP_LIMIT", "2GiB"),
                          temp_directory=spill, preserve_insertion_order="false", TimeZone="UTC")
            with duckdb.connect(config=config) as db:
                db.execute("SET enable_progress_bar = false")
                validate(db, manifest, paths)
                reader = ordered_batches(db, manifest, paths)
                root = write_index(manifest["id"], unique_batches(reader, report), put, report)
        if report["unique"] + report["invalidRows"] + report["duplicateRows"] != manifest["rows"]:
            raise ValueError("Incomplete table")
        report["manifest"] = put({**manifest, "root": root})
        if output.exists() or output.is_symlink():
            raise FileExistsError(output)
        stage.rename(output)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("--manifest", "--paths", "--output"):
        parser.add_argument(option, required=True, type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(build(json.loads(args.manifest.read_bytes()),
                               json.loads(args.paths.read_bytes()), args.output)))
    except (ValueError, TypeError, KeyError, OSError, pa.ArrowException, duckdb.Error) as exc:
        parser.error(str(exc))
