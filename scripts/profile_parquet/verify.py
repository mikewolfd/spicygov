"""Offline comparison against an already verified, immutable JSON profile selection."""

import argparse
import hashlib
import json
import re
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

LIMIT = 256 * 1024
SCHEMA = pa.schema([pa.field(name, pa.string(), nullable=False) for name in ("key", "payload")])


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def compact(obj, *, sort_keys=False):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False, sort_keys=sort_keys)


def same(actual, expected):
    # JSON booleans and integer-valued floats must not compare equal to integers.
    return compact(actual, sort_keys=True) == compact(expected, sort_keys=True)


class Objects:
    def __init__(self, folder):
        self.folder = folder
        self.names = set()
        self.bytes = 0
        self.max_json = 0

    def read(self, digest, suffix, limit):
        require(isinstance(digest, str) and re.fullmatch("[0-9a-f]{64}", digest), "invalid object digest")
        path = self.folder / (digest + suffix)
        require(not path.is_symlink() and path.is_file() and path.stat().st_size <= limit,
                f"missing, unsafe or oversized object {path}")
        data = path.read_bytes()
        require(sha(data) == digest, f"object hash mismatch {path}")
        if path.name not in self.names:
            self.names.add(path.name)
            self.bytes += len(data)
        return data

    def node(self, digest):
        raw = self.read(digest, ".json", LIMIT)
        self.max_json = max(self.max_json, len(raw))
        text = raw.decode("utf-8")
        obj = json.loads(text)
        # Both formats use compact UTF-8. A round trip also exposes duplicate names
        # and guarantees that re-encoding any original payload reproduces its bytes.
        require(isinstance(obj, dict) and compact(obj) == text, f"noncanonical JSON {digest}")
        return obj

    def check_inventory(self):
        extra = {path.name for path in self.folder.iterdir()} - self.names
        require(not extra, f"unreferenced objects in {self.folder}: {sorted(extra)[:3]}")


def originals(store, table, digest, prefix=""):
    node = store.node(digest)
    kind = "records" if "records" in node else "children"
    require(list(node) == ["version", "table", "prefix", kind] and type(node["version"]) is int
            and node["version"] == 2 and node["table"] == table and node["prefix"] == prefix,
            f"invalid source block {digest}")
    if kind == "children":
        children = node[kind]
        require(isinstance(children, dict) and children and list(children) == sorted(children)
                and len(prefix) in (0, 2), f"invalid directory {digest}")
        width = 1 if len(prefix) == 2 and len(next(iter(children))) == 1 else 2
        for label, child in children.items():
            require(len(label) == width and re.fullmatch("[0-9a-f]+", label), f"invalid label {digest}")
            yield from originals(store, table, child, prefix + label)
        return

    records = node[kind]
    require(isinstance(records, list) and (records or not prefix), f"invalid leaf {digest}")
    previous = b""
    for pair in records:
        require(isinstance(pair, list) and len(pair) == 2 and isinstance(pair[0], str)
                and isinstance(pair[1], dict), f"invalid source record {digest}")
        key = pair[0].encode()
        require(previous < key and sha(key).startswith(prefix), f"unordered or misrouted source key {digest}")
        previous = key
        yield key, hashlib.sha256(compact(pair[1]).encode()).digest()


def descriptors(store, table, digest):
    node = store.node(digest)
    if "children" not in node:
        yield None, node
        return
    children = node["children"]
    require(isinstance(children, list) and len(children) != 1 and
            same(node, {"version": 1, "table": table, "children": children}), f"invalid directory {table}")
    for child in children:
        require(isinstance(child, list) and len(child) == 2 and isinstance(child[0], str),
                f"invalid child {table}")
        yield child[0], store.node(child[1])


def file_rows(store, table, first, node, stats):
    """Reconstruct the descriptor from physical offsets and decoded keys."""
    digest = node.get("file")
    raw = store.read(digest, ".parquet", 16 * 1024**2)
    require(raw[:4] == raw[-4:] == b"PAR1", f"bad Parquet magic {digest}")
    footer = len(raw) - 8 - int.from_bytes(raw[-8:-4], "little")
    require(4 < footer and len(raw) - footer <= LIMIT, f"invalid footer {digest}")
    stats["files"] += 1
    stats["maxFooterBytes"] = max(stats["maxFooterBytes"], len(raw) - footer)

    groups = []
    offset = 4
    with pq.ParquetFile(pa.BufferReader(raw)) as file:
        require(file.schema_arrow == SCHEMA and file.metadata.num_columns == 2
                and 1 <= file.num_row_groups <= 64, f"invalid schema or group count {digest}")
        for i in range(file.num_row_groups):
            group = file.metadata.row_group(i)
            start = offset
            uncompressed = 0
            require(group.num_columns == 2 and 1 <= group.num_rows <= 1024, f"invalid group {digest}/{i}")
            for j in range(2):
                col = group.column(j)
                require(not col.file_path and col.path_in_schema == SCHEMA.names[j]
                        and col.data_page_offset == offset and col.num_values == group.num_rows
                        and col.compression == "ZSTD" and not col.is_stats_set and not col.has_dictionary_page
                        and col.total_compressed_size > 0 and col.total_uncompressed_size > 0,
                        f"invalid column {digest}/{i}/{j}")
                offset += col.total_compressed_size
                uncompressed += col.total_uncompressed_size
            require(offset <= footer and offset - start <= LIMIT and uncompressed == group.total_byte_size <= LIMIT,
                    f"invalid group range {digest}/{i}")
            rows = file.read_row_group(i, use_threads=False)
            require(rows.num_rows == group.num_rows, f"row count mismatch {digest}/{i}")
            keys, bodies = (column.to_pylist() for column in rows.columns)
            require(i or first is None or keys[0] == first, f"wrong file boundary {digest}")
            groups.append([keys[0], start, sha(raw[start:offset]), group.num_rows])
            stats["groups"] += 1
            stats["maxGroupBytes"] = max(stats["maxGroupBytes"], offset - start)
            stats["maxUncompressedBytes"] = max(stats["maxUncompressedBytes"], uncompressed)
            yield from zip(keys, bodies, strict=True)
        require(offset == footer and sum(g[3] for g in groups) == file.metadata.num_rows,
                f"incomplete file coverage {digest}")

    expected = {"version": 1, "table": table, "file": digest, "bytes": len(raw),
                "footer": footer, "footerSha": sha(raw[footer:]), "groups": groups}
    require(same(node, expected), f"file descriptor mismatch {digest}")


def check_index(source, candidate, table, old, new):
    # The original hash partitions are disjoint. Strict ordering within each
    # partition and the prefix check make the source keys globally unique.
    expected = dict(originals(source, table, old))
    stats = dict(rows=len(expected), files=0, groups=0, maxGroupBytes=0, maxUncompressedBytes=0, maxFooterBytes=0)
    previous = b""
    for first, node in descriptors(candidate, table, new):
        for key, payload in file_rows(candidate, table, first, node, stats):
            encoded = key.encode()
            require(previous < encoded, f"duplicate or out of order key {table} {key}")
            require(expected.pop(encoded, None) == hashlib.sha256(payload.encode()).digest(),
                    f"unexpected key or changed payload {table} {key}")
            previous = encoded
    require(not expected, f"missing {len(expected)} keys in {table}")
    return stats


def verify(manifest, objects, candidate, output):
    source, target = Objects(objects), Objects(output)
    original, replacement = source.node(manifest), target.node(candidate)
    require(set(original) == {"version", "policy", "sources", "roots"}
            and type(original["version"]) is int and original["version"] in (2, 3)
            and isinstance(original["roots"], dict) and original["roots"], "invalid original manifest")
    roots = replacement.get("roots")
    require(isinstance(roots, dict) and roots.keys() == original["roots"].keys()
            and same(replacement, {**original, "version": original["version"] + 2, "roots": roots}),
            "manifest or index set mismatch")
    stats = {name: check_index(source, target, name, digest, roots[name])
             for name, digest in original["roots"].items()}
    source.check_inventory()
    target.check_inventory()
    return dict(manifest=manifest, candidate=candidate, objects=len(target.names), bytes=target.bytes,
                maxJsonBytes=target.max_json, rows=sum(s["rows"] for s in stats.values()), stats=stats)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--objects", type=Path, required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--output", type=Path, required=True)
    pa.set_cpu_count(2)
    pa.set_io_thread_count(2)
    print(json.dumps(verify(**vars(parser.parse_args()))))
