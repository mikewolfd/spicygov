"""Independent, small on-disk fixtures. No producer code is used."""

import hashlib
import json
import runpy
import tempfile
import unittest
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

verify = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_parquet/verify.py"))["verify"]
INDEX = "child.parent"
ROWS = [('["string:' + name + '","number:1"]', {"rows": [None, True, 1, name]})
        for name in ("a", "\ue000", "𐀀")]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False)


def save(folder, value):
    raw, suffix = (value, ".parquet") if isinstance(value, bytes) else (encode(value).encode(), ".json")
    digest = sha(raw)
    (folder / (digest + suffix)).write_bytes(raw)
    return digest


def descriptor(folder, rows, **options):
    schema = pa.schema([("key", pa.string(), False), ("payload", pa.string(), False)])
    data = pa.Table.from_pylist([dict(key=k, payload=encode(body)) for k, body in rows], schema=schema)
    sink = pa.BufferOutputStream()
    args = dict(compression="zstd", compression_level=6, use_dictionary=False, write_statistics=False)
    pq.write_table(data, sink, row_group_size=1, **(args | options))
    raw = sink.getvalue().to_pybytes()
    metadata = pq.read_metadata(pa.BufferReader(raw))
    footer = len(raw) - metadata.serialized_size - 8
    offsets = [metadata.row_group(i).column(0).data_page_offset for i in range(len(rows))] + [footer]
    groups = [[k, offsets[i], sha(raw[offsets[i]:offsets[i+1]]), 1] for i, (k, _) in enumerate(rows)]
    return dict(version=1, table=INDEX, file=save(folder, raw), bytes=len(raw),
                footer=footer, footerSha=sha(raw[footer:]), groups=groups)


class Verify(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.old, self.new = Path(tmp.name) / "old", Path(tmp.name) / "new"
        self.old.mkdir()
        self.new.mkdir()

    def check(self, route, version=3, *, header=None, bad_prefix=False):
        # Route a source key through a single-hex-digit second split.
        tree = {}
        for k, body in ROWS:
            digest = sha(k.encode())
            prefix = ("00" if digest[:2] != "00" else "ff") + digest[2] if bad_prefix else digest[:3]
            leaf = dict(version=2, table=INDEX, prefix=prefix, records=[[k, body]])
            tree.setdefault(prefix[:2], {})[prefix[2]] = save(self.old, leaf)
        children = {p: save(self.old, dict(version=2, table=INDEX, prefix=p, children=dict(sorted(c.items()))))
                    for p, c in sorted(tree.items())}
        root = save(self.old, dict(version=2, table=INDEX, prefix="", children=children))
        empty = save(self.old, dict(version=2, table="empty", prefix="", records=[]))
        old = dict(version=version, policy="p", sources={"child": {"rows": 1}}, roots={INDEX: root, "empty": empty})
        roots = {INDEX: save(self.new, route), "empty": save(self.new, dict(version=1, table="empty", children=[]))}
        new = dict(old, version=version+2, roots=roots)
        new.update(header or {})
        return verify(save(self.old, old), self.old, save(self.new, new), self.new)

    def multi(self):
        children = [[rows[0][0], save(self.new, descriptor(self.new, rows))] for rows in (ROWS[:2], ROWS[2:])]
        return dict(version=1, table=INDEX, children=children)

    def test_multi_file_and_empty(self):
        report = self.check(self.multi())
        self.assertEqual(report["rows"], 3)
        self.assertEqual(report["stats"][INDEX]["files"], 2)
        self.assertEqual(report["stats"][INDEX]["groups"], 3)
        self.assertEqual(report["stats"]["empty"]["rows"], 0)
        self.assertEqual(report["bytes"], sum(p.stat().st_size for p in self.new.iterdir()))

    def test_single_file_v2(self):
        self.assertEqual(self.check(descriptor(self.new, ROWS), 2)["stats"][INDEX]["files"], 1)

    def test_exact_payload(self):
        changed = (ROWS[0][0], {"rows": [None, 1, True, "a"]})
        with self.assertRaisesRegex(ValueError, "changed payload"):
            self.check(descriptor(self.new, [changed, *ROWS[1:]]))

    def test_key_set_and_order(self):
        for rows, error in [(ROWS[:-1], "missing 1"), (ROWS[::-1], "out of order"),
                            (ROWS + ROWS[-1:], "duplicate"), ([('["number:0"]', {})], "unexpected key")]:
            with self.subTest(error=error), self.assertRaisesRegex(ValueError, error):
                self.check(descriptor(self.new, rows))

    def test_manifest(self):
        for header in ({"sources": {"child": {"rows": True}}}, {"policy": "q"}, {"roots": {}}, {"version": 4}):
            with self.subTest(header=header), self.assertRaisesRegex(ValueError, "manifest"):
                self.check(descriptor(self.new, ROWS), header=header)

    def test_source_route(self):
        with self.assertRaisesRegex(ValueError, "misrouted"):
            self.check(descriptor(self.new, ROWS), bad_prefix=True)

    def test_file_boundary(self):
        route = self.multi()
        route["children"][1][0] = ROWS[1][0]
        with self.assertRaisesRegex(ValueError, "file boundary"):
            self.check(route)

    def test_rehashed_descriptor(self):
        for field, value in (("footer", 4), ("footerSha", "0"*64), ("version", True),
                             ("bytes", 17), ("table", "other"), ("extra", 1),
                             (0, ROWS[1][0]), (1, 5), (2, "0"*64), (3, True)):
            route = descriptor(self.new, ROWS)
            if isinstance(field, int):
                route["groups"][0][field] = value
            else:
                route[field] = value
            with self.subTest(field=field), self.assertRaisesRegex(ValueError, "descriptor mismatch"):
                self.check(route)

    def test_rehashed_column_path_disagrees_with_schema(self):
        route = descriptor(self.new, ROWS)
        path = self.new / (route["file"] + ".parquet")
        raw = path.read_bytes()
        path.unlink()
        # Change only the final group's key path, leaving the file schema intact.
        offset = raw.rindex(b"key", route["footer"])
        raw = raw[:offset] + b"xyz" + raw[offset+3:]
        metadata = pq.read_metadata(pa.BufferReader(raw))
        self.assertEqual(metadata.schema.names, ["key", "payload"])
        self.assertEqual(metadata.row_group(len(ROWS)-1).column(0).path_in_schema, "xyz")
        route.update(file=save(self.new, raw), footerSha=sha(raw[route["footer"]:]))
        with self.assertRaisesRegex(ValueError, "invalid column"):
            self.check(route)

    def test_bad_physical_encoding(self):
        for options in (dict(write_statistics=True), dict(use_dictionary=True), dict(compression="gzip")):
            with self.subTest(options=options), self.assertRaisesRegex(ValueError, "invalid column"):
                self.check(descriptor(self.new, ROWS, **options))

    def test_expansion_limit(self):
        with self.assertRaisesRegex(ValueError, "group range"):
            self.check(descriptor(self.new, [(ROWS[0][0], {"text": "x"*262144})]))

    def test_file_hash(self):
        route = descriptor(self.new, ROWS)
        (self.new / (route["file"] + ".parquet")).write_bytes(b"damaged")
        with self.assertRaisesRegex(ValueError, "object hash"):
            self.check(route)

    def test_inventory(self):
        save(self.new, {})
        with self.assertRaisesRegex(ValueError, "unreferenced"):
            self.check(descriptor(self.new, ROWS))


if __name__ == "__main__":
    unittest.main()
