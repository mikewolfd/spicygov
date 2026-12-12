"""Independent on-disk Parquet fixtures for v6 source-to-index parity."""
from datetime import date
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

import pyarrow as pa
import pyarrow.parquet as pq

verify = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_index/verify.py"))["verify"]
KEY = [["id", "VARCHAR"], ["n", "BIGINT"], ["seq", "INTEGER"], ["day", "DATE"],
       ["updated", "TIMESTAMP WITH TIME ZONE"]]
FIELDS = [["value", "VARCHAR"], ["active", "BOOLEAN"], ["count", "SMALLINT"]]
SOURCE = pa.schema([("id", pa.string()), ("n", pa.int64()), ("seq", pa.int32()), ("day", pa.date32()),
                    ("updated", pa.timestamp("us", tz="UTC")), ("value", pa.string()),
                    ("active", pa.bool_()), ("count", pa.int16())])
INDEX = pa.schema([("key", pa.string(), False), ("payload", pa.string(), False)])


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def source_row(key):
    return dict(id=key, n=-2**63, seq=2**31-1, day=date(2024, 2, 29), updated=-1,
                value="🦊"*110, active=False, count=-32768)


def record(key, value="🦊"*110):
    return dict(key=encode(["string:"+key, "bigint:-9223372036854775808", "number:2147483647",
                            "string:2024-02-29", "bigint:-1000"]),
                payload=encode({"v": [value, "false", "-32768"]}))


def digest(data):
    return sha256(data).hexdigest()


class Verify(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / "objects"
        self.folder.mkdir()
        self.paths = []
        self.manifest = dict(version=6, id="table", family="test", artifactDigest="sha256:"+"1"*64,
                             rows=0, bytes=0, key=KEY, fields=FIELDS, members=[])
        # Force runs of duplicate keys to cross Arrow batch boundaries.
        self.enterContext(patch.dict(verify.__globals__, BATCH=2))

    def member(self, rows):
        path = self.folder.parent / f"{len(self.paths)}.parquet"
        pq.write_table(pa.Table.from_pylist(rows, schema=SOURCE), path)
        data = path.read_bytes()
        self.paths.append(str(path))
        self.manifest["rows"] += len(rows)
        self.manifest["bytes"] += len(data)
        self.manifest["members"].append(dict(
            rows=len(rows), byteSize=len(data), etag='"strong"', sha256="sha256:"+digest(data),
            url=f"https://data.spicygov.ai/generations/test/{'1'*64}/table/{path.name}"))

    def put(self, value):
        raw, suffix = (value, ".parquet") if isinstance(value, bytes) else (encode(value).encode(), ".json")
        name = digest(raw)
        (self.folder / (name + suffix)).write_bytes(raw)
        return name

    def descriptor(self, rows, *, stats=False):
        stream = pa.BufferOutputStream()
        pq.write_table(pa.Table.from_pylist(rows, schema=INDEX), stream, compression="zstd",
                       compression_level=6, use_dictionary=False, row_group_size=1, write_statistics=stats)
        raw = stream.getvalue().to_pybytes()
        metadata = pq.read_metadata(pa.BufferReader(raw))
        footer = len(raw)-8-metadata.serialized_size
        offsets = [metadata.row_group(i).column(0).data_page_offset for i in range(len(rows))] + [footer]
        groups = [[row["key"], offsets[i], digest(raw[offsets[i]:offsets[i+1]]), 1]
                  for i, row in enumerate(rows)]
        return dict(version=1, table="table", file=self.put(raw), groups=groups,
                    bytes=len(raw), footer=footer, footerSha=digest(raw[footer:]))

    def check(self, node, **header):
        candidate = dict(self.manifest, root=self.put(node))
        candidate.update(header)
        return verify(self.manifest, self.paths, self.folder, self.put(candidate))

    @patch.dict(os.environ, PROFILE_INDEX_PARTITIONS="2")
    def test_partitions_multipart_all_duplicates_and_invalid_keys(self):
        key = '🦊'*1024
        self.member([source_row(key+"x"), source_row("a"), source_row("collision"),
                     source_row("collision"), source_row("\ufeff\u00a0"), source_row(None)])
        self.member([source_row("collision"), source_row('bad\x7f'), source_row("bad\n"),
                     dict(source_row(key), value="🦊"*110+"x"), dict(source_row("\ue000"), value=None)])
        children = []
        for rows in ([record("a"), record("\ue000", None)], [record(key, None)]):
            first, child = rows[0]["key"], self.put(self.descriptor(rows))
            for _ in range(2):
                child = self.put(dict(version=1, table="table", children=[[first, child]]))
            children.append([first, child])
        result = self.check(dict(version=1, table="table", children=children))
        self.assertEqual([result[k] for k in ("rows", "unique", "duplicateRows", "invalidRows")], [11, 3, 3, 5])
        self.assertEqual(result["duplicateGroups"], 1)
        self.assertEqual(result["partitions"], 2)
        self.assertEqual(result["bytes"], sum(p.stat().st_size for p in self.folder.iterdir()))

    def test_empty(self):
        self.member([])
        result = self.check(dict(version=1, table="table", children=[]))
        self.assertEqual(result["unique"], 0)

    def test_only_invalid_or_repeated_keys(self):
        self.member([dict(source_row("a"), n=None), source_row("b"), source_row("b")])
        result = self.check(dict(version=1, table="table", children=[]))
        self.assertEqual(result["invalidRows"], 1)
        self.assertEqual(result["duplicateRows"], 2)

    def test_key_only_and_escaped(self):
        self.manifest["fields"] = []
        self.member([source_row('a"\\')])
        result = self.check(self.descriptor([dict(record('a"\\'), payload='{"v":[]}')]))
        self.assertEqual(result["unique"], 1)

    def test_not_unique(self):
        self.member([source_row("a")])
        self.member([source_row("a")])
        with self.assertRaisesRegex(ValueError, "unexpected indexed row"):
            self.check(self.descriptor([record("a")]))

    def test_rehashed_wrong_value(self):
        self.member([source_row("a")])
        with self.assertRaisesRegex(ValueError, "payload mismatch"):
            self.check(self.descriptor([record("a", "truncated")]))

    def test_order_and_completeness(self):
        self.member([source_row("b"), source_row("a")])
        with self.assertRaisesRegex(ValueError, "key mismatch"):
            self.check(self.descriptor([record("b"), record("a")]))
        with self.assertRaisesRegex(ValueError, "missing indexed row"):
            self.check(self.descriptor([record("a")]))

    def test_rehashed_route(self):
        self.member([source_row("a")])
        node = self.descriptor([record("a")])
        with self.assertRaisesRegex(ValueError, "wrong file boundary"):
            self.check(dict(version=1, table="table", children=[[record("b")["key"], self.put(node)]]))

    def test_rehashed_group(self):
        self.member([source_row("a")])
        node = self.descriptor([record("a")])
        node["groups"][0][3] = True
        with self.assertRaisesRegex(ValueError, "descriptor mismatch"):
            self.check(node)

    def test_wrong_metadata(self):
        self.member([source_row("a")])
        with self.assertRaisesRegex(ValueError, "invalid column"):
            self.check(self.descriptor([record("a")], stats=True))

    def test_manifest_replaced(self):
        self.member([source_row("a")])
        with self.assertRaisesRegex(ValueError, "manifest mismatch"):
            self.check(self.descriptor([record("a")]), members=[])


if __name__ == "__main__":
    unittest.main()
