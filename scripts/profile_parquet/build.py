# /// script
# requires-python = ">=3.11"
# dependencies = ["pyarrow==23.0.0"]
# ///
"""Repack a pinned local v2 or v3 prepared profile tree as range-readable Parquet."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import runpy
import tempfile

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[2]
blocks = runpy.run_path(str(ROOT / "scripts/profile_blocks.py"))
LIMIT = blocks["MAX_BYTES"]
# Keep the group and the per-file footer small for single-key HTTP reads.
# An individual wide profile may exceed this target up to the hard limit.
GROUP_TARGET = 64 * 1024
GROUPS_PER_FILE = 24
SCHEMA = pa.schema([pa.field(name, pa.string(), nullable=False) for name in ("key", "payload")])
POLICY = json.loads((ROOT / "lib/profile-table-policy.json").read_bytes())


def digest(data):
    return hashlib.sha256(data).hexdigest()


def compact(value):
    return blocks["_compact"](value).encode()


def invalid_number(token):
    # Both prepared readers require integer reference tokens.
    raise ValueError(f"Unexpected JSON number {token[:32]}")


def read(objects, sha):
    if not isinstance(sha, str) or not re.fullmatch("[0-9a-f]{64}", sha):
        raise ValueError("Invalid prepared object digest")
    path = objects / (sha + ".json")
    with path.open("rb") as f:
        data = f.read(LIMIT + 1)
    if len(data) > LIMIT or digest(data) != sha:
        raise ValueError(f"Oversized or corrupt object {sha}")
    value = json.loads(data.decode(), parse_constant=invalid_number, parse_float=invalid_number)
    # Both original builders emit compact UTF-8. Round-trip equality also rejects
    # duplicate keys, negative zero and any other lossy token conversion.
    if not isinstance(value, dict) or compact(value) != data:
        raise ValueError(f"Noncanonical prepared object {sha}")
    return value


def validate_manifest(root):
    if root.keys() != {"version", "policy", "sources", "roots"}:
        raise ValueError("Invalid manifest")
    if root["version"] == 2:
        policy = "member-bill-1"
        families = {"members": "members", "member_terms": "members",
                    "congress_bills": "bill-family", "bill_actions": "bill-family"}
        indexes = {"members", "congress_bills"}
    elif root["version"] == 3:
        policy = digest(compact(POLICY))
        families = {name: spec["family"] for name, spec in POLICY["tables"].items()}
        indexes = set(families)
        indexes.update(k + "." + v for k, v in POLICY["groups"].items())
        indexes.update(r["child"] + "." + r["field"] for r in POLICY["relations"])
    else:
        raise ValueError("Expected a v2 or v3 profile manifest")
    if (root["policy"] != policy or not isinstance(root["roots"], dict)
            or root["roots"].keys() != indexes or not isinstance(root["sources"], dict)
            or root["sources"].keys() != families.keys()):
        raise ValueError("Unexpected profile policy, sources or indexes")
    for name, family in families.items():
        s = root["sources"][name]
        if (not isinstance(s, dict)
                or s.keys() != {"artifactDigest", "sha256", "url", "etag", "rows", "byteSize"}
                or not all(re.fullmatch("sha256:[a-f0-9]{64}", s[k]) for k in ("artifactDigest", "sha256"))
                or not re.fullmatch(r'"[!#-~]+"', s["etag"])
                or s["url"] != f"https://data.spicygov.ai/generations/{family}/{s['artifactDigest'][7:]}/{name}.parquet"
                or any(type(s[k]) is not int or not 0 <= s[k] < 2**53 for k in ("rows", "byteSize"))):
            raise ValueError(f"Invalid source for {name}")


def entries(objects, table, sha, prefix=""):
    block = read(objects, sha)
    if (list(block)[:3] != ["version", "table", "prefix"] or len(block) != 4
            or block["version"] != 2 or block["table"] != table or block["prefix"] != prefix):
        raise ValueError(f"Wrong block header for {table} at {prefix}")
    if "children" in block:
        children = block["children"]
        if len(prefix) not in (0, 2) or not isinstance(children, dict) or not children:
            raise ValueError("Invalid directory")
        width = 1 if prefix and len(next(iter(children))) == 1 else 2
        if list(children) != sorted(children) or any(
                len(k) != width or not re.fullmatch("[0-9a-f]+", k) for k in children):
            raise ValueError("Invalid directory labels")
        for label, child in children.items():
            yield from entries(objects, table, child, prefix + label)
        return
    if not isinstance(block.get("records"), list):
        raise ValueError("Expected profile leaf")
    previous = b""
    for pair in block["records"]:
        if not isinstance(pair, list) or len(pair) != 2 or not isinstance(pair[1], dict):
            raise ValueError("Invalid profile entry")
        key, payload = pair
        blocks["_check_key"](key, table)
        blocks["_check_payload"](payload)
        encoded = key.encode()
        if encoded <= previous or not digest(encoded).startswith(prefix):
            raise ValueError(f"Misrouted, duplicate or unordered key in {table}")
        previous = encoded
        yield encoded, compact(payload)


def sorted_groups(records):
    # Keep one index in memory as UTF-8 bytes. Budget for the tuple, both bytes
    # headers and list/sort pointers as well as the encoded data.
    rows = []
    budget = 512 * 1024**2
    for key, payload in records:
        budget -= len(key) + len(payload) + 192
        if budget < 0:
            raise ValueError("Index exceeds in-memory sort budget")
        rows.append((key, payload))
    rows.sort()
    start = used = 0
    for i, (key, payload) in enumerate(rows):
        if i and key <= rows[i - 1][0]:
            raise ValueError("Duplicate key across leaves")
        width = len(key) + len(payload) + 8  # PLAIN byte-array length prefixes
        if i > start and (i - start == 512 or used + width > GROUP_TARGET):
            yield rows[start:i]
            start, used = i, 0
        used += width
    if rows:
        yield rows[start:]


def write_file(table, groups, put):
    stream = io.BytesIO()
    with pq.ParquetWriter(stream, SCHEMA, compression="zstd", compression_level=6,
                          use_dictionary=False, write_statistics=False) as writer:
        for group in groups:
            writer.write_table(pa.Table.from_arrays(list(zip(*group)), schema=SCHEMA))
    data = stream.getvalue()
    footer = len(data) - 8 - int.from_bytes(data[-8:-4], "little")
    if len(data) > 16 * 1024**2 or not 4 < footer < len(data) or len(data) - footer > LIMIT:
        raise ValueError("Invalid file or footer size")
    metadata = pq.read_metadata(pa.BufferReader(data))
    if metadata.num_row_groups != len(groups):
        raise ValueError("Unexpected Parquet group count")
    ranges = []
    offset = 4
    for i, group in enumerate(groups):
        rg = metadata.row_group(i)
        length = sum(rg.column(j).total_compressed_size for j in range(2))
        if (rg.num_rows != len(group) or rg.column(0).data_page_offset != offset
                or not 0 < length <= LIMIT or rg.total_byte_size > LIMIT):
            raise ValueError(f"Invalid or oversized Parquet group in {table}")
        ranges.append([group[0][0].decode(), offset, digest(data[offset:offset + length]), len(group)])
        offset += length
    if offset != footer:
        raise ValueError("Parquet ranges must cover all data")
    return put({"version": 1, "table": table, "file": put(data), "bytes": len(data),
                "footer": footer, "footerSha": digest(data[footer:]), "groups": ranges})


def write_index(table, records, put):
    children, groups = [], []
    stats = {"rows": 0, "groups": 0, "files": 0}

    def flush():
        children.append([groups[0][0][0].decode(), write_file(table, groups, put)])
        stats["files"] += 1
        groups.clear()

    for group in sorted_groups(records):
        groups.append(group)
        stats["rows"] += len(group)
        stats["groups"] += 1
        if len(groups) == GROUPS_PER_FILE:
            flush()
    if groups:
        flush()
    if len(children) == 1:
        return children[0][1], stats
    return put({"version": 1, "table": table, "children": children}), stats


def build(manifest, objects, output):
    if output.exists() or output.is_symlink():
        raise FileExistsError(output)
    pa.set_cpu_count(2)
    pa.set_io_thread_count(2)
    root = read(objects, manifest)
    validate_manifest(root)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp) / "objects"
        stage.mkdir()
        size = count = 0

        def put(value):
            nonlocal size, count
            parquet = isinstance(value, bytes)
            data = value if parquet else compact(value)
            if not parquet and len(data) > LIMIT:
                raise ValueError("Oversized routing object")
            sha = digest(data)
            path = stage / (sha + (".parquet" if parquet else ".json"))
            if not path.exists():
                size += len(data)
                if size > 1024**3:
                    raise ValueError("Candidate exceeds scratch budget")
                with path.open("xb") as f:
                    f.write(data)
                count += 1
            return sha

        roots, stats = {}, {}
        for table, sha in root["roots"].items():
            roots[table], stats[table] = write_index(table, entries(objects, table, sha), put)
            rows = root["sources"][table.partition(".")[0]]["rows"]
            actual = stats[table]["rows"]
            if actual > rows or (root["version"] == 2 and actual != rows):
                raise ValueError(f"Inconsistent index size for {table}")
        candidate = put({**root, "version": root["version"] + 2, "roots": roots})
        if output.exists() or output.is_symlink():
            raise FileExistsError(output)
        stage.rename(output)
        return {"manifest": candidate, "objects": count, "bytes": size, "stats": stats}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--objects", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(build(args.manifest, args.objects, args.output)))
    except (ValueError, TypeError, OSError, RecursionError, pa.ArrowException) as exc:
        parser.error(str(exc))
