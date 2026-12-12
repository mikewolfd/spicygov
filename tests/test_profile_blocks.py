import hashlib
import json
import runpy
import unittest
from pathlib import Path

blocks = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_blocks.py"))
canonical_key = blocks["canonical_key"]
build_blocks = blocks["build_blocks"]


def integer(value):
    return canonical_key(["INTEGER"], [str(value)])


def build(entries, target=65536):
    objects = {}
    root = build_blocks("members", entries, objects.__setitem__, target_bytes=target)
    return root, objects


class ProfileKeys(unittest.TestCase):
    def test_filter_equality(self):
        self.assertEqual(canonical_key(["VARCHAR", "BIGINT"], ["E000295", "0"]), '["string:E000295","bigint:0"]')
        self.assertEqual(canonical_key(["VARCHAR"], ["30-hr-260½"]), '["string:30-hr-260½"]')
        self.assertEqual(canonical_key(["VARCHAR"], [" 001 "]), '["string: 001 "]')
        self.assertEqual(canonical_key(["BIGINT"], ["9007199254740993"]), '["bigint:9007199254740993"]')
        self.assertEqual(integer("-000"), integer(0))
        self.assertEqual(canonical_key(
            ["INTEGER", "DATE", "TIMESTAMP WITH TIME ZONE"],
            ["-002", "2024-02-29", "2026-12-12T12:34:56.123456Z"]),
            '["number:-2","string:2024-02-29","bigint:1797078896123456000"]')

    def test_timestamp_boundaries(self):
        for value, ns in [
            ("1969-12-31T23:59:59.999999999Z", -1),
            ("1970-01-01 00:00:00.01", 10000000),
            ("1970-01-01T05:30:00+05:30", 0),
            ("1969-12-31T20:00:00-04:00", 0),
            ("0000-02-29T00:00:00Z", -62162121600000000000),
            ("9999-12-31T23:59:59.999999999-23:59", 253402387139999999999),
        ]:
            key = canonical_key(["TIMESTAMP WITH TIME ZONE"], [value])
            self.assertEqual(key, f'["bigint:{ns}"]')
            build([(key, {})])

    def test_literal_refusals(self):
        canonical_key(["VARCHAR"], ["😀" * 1024])
        bad = {
            "VARCHAR": [None, "", " \ufeff", "x\n", "x\x7f", "😀" * 1025, "\ud800"],
            "INTEGER": ["+1", "١", " 0", "1.0", str(2**31), str(-2**31 - 1)],
            "BIGINT": [0, str(2**63), str(-2**63 - 1)],
            "DOUBLE": ["1"],
            "DATE": ["2023-02-29", "2024-2-01", "20240101", "2000-00-01"],
            "TIMESTAMP WITH TIME ZONE": ["2024-03-01T" + t for t in (
                "24:00:00Z", "00:01:60Z", "00:00:00+24:00", "00:00:00.1234567890Z")],
        }
        for kind, values in bad.items():
            for value in values:
                with self.subTest(kind=kind, value=value), self.assertRaises(ValueError):
                    canonical_key([kind], [value])
        for types, values in [([], []), (["VARCHAR"], "x"), (["BIGINT"], ["0", "1"])]:
            with self.assertRaises(ValueError):
                canonical_key(types, values)


class ProfileBlocks(unittest.TestCase):
    def test_frozen_wire_hash_and_empty_root(self):
        root, objects = build([('["string:E000295"]', {"name": "Joni Ernst"})])
        self.assertEqual(root, "b900f50523c5f1c47d7f8a65d043a3499ba663ffa80ecc7f2c8c6d9188732c21")
        self.assertEqual(len(objects), 1)
        root, objects = build([], 1)
        self.assertEqual(json.loads(objects[root])["records"], [])

    def test_order_and_exact_byte_budget(self):
        rows = [(canonical_key(["VARCHAR"], [v]), {"list": [{"z": 1, "a": 2}]}) for v in ("𐀀", "\ue000", "½")]
        root, objects = build(rows)
        data = objects[root]
        reordered = [(k, {"list": [{"a": 2, "z": 1}]}) for k, _ in reversed(rows)]
        self.assertEqual(build(iter(reordered), len(data)), (root, objects))
        self.assertEqual([k for k, _ in json.loads(data)["records"]], [row[0] for row in reversed(rows)])
        self.assertGreater(len(build(rows, len(data) - 1)[1]), 1)

    def test_full_size_split(self):
        rows = [(integer(i), {"summary": "a" * 65}) for i in range(3600)]
        # Recreate the unsplit pilot directory size using a synthetic collection.
        flat = {"version": 2, "table": "members", "prefix": "", "records": rows}
        size = len(json.dumps(flat, separators=(",", ":")).encode())
        rows[-1][1]["summary"] += "a" * (370863 - size)
        self.assertEqual(len(json.dumps(flat, separators=(",", ":")).encode()), 370863)
        root, objects = build(rows)
        self.assertEqual(build(reversed(rows)), (root, objects))
        seen = {}

        def check(digest, prefix):
            raw = objects[digest]
            self.assertEqual(hashlib.sha256(raw).hexdigest(), digest)
            self.assertLessEqual(len(raw), 65536)
            obj = json.loads(raw)
            self.assertEqual(obj["prefix"], prefix)
            if "children" in obj:
                self.assertLess(len(prefix), 6)
                for suffix, child in obj["children"].items():
                    check(child, prefix + suffix)
            else:
                for key, record in obj["records"]:
                    self.assertTrue(hashlib.sha256(key.encode()).hexdigest().startswith(prefix))
                    self.assertNotIn(key, seen)
                    seen[key] = record

        check(root, "")
        self.assertEqual(seen, dict(rows))

    def test_partitioned_depth_and_width(self):
        # SHA prefixes 54e5, 5470, 5458, 5454, 5448, 5448, respectively.
        def emit(ids, size):
            objects = {}
            rows = [(integer(i), {"value": "a" * size}) for i in ids]
            root = blocks["build_partitioned"]("test", rows, objects.__setitem__)
            index = json.loads(objects[root])
            first = json.loads(objects[index["children"]["54"]])
            if "children" in first:
                for suffix, child in first["children"].items():
                    leaf = json.loads(objects[child])
                    self.assertEqual(leaf["prefix"], "54" + suffix)
                    self.assertIn("records", leaf)
                    self.assertLessEqual(len(objects[child]), 262144)
            return first

        self.assertIn("records", emit([143, 608], 60000))
        self.assertEqual(list(emit([143, 608], 70000)["children"]), ["7", "e"])
        self.assertEqual(list(emit([143, 1122, 1924], 132000)["children"]), ["54", "58", "e5"])
        with self.assertRaisesRegex(ValueError, "Oversized"):
            emit([5190, 8819], 132000)

    def test_partitioned_empty_and_order(self):
        partitioned = blocks["build_partitioned"]
        root, objects = build([])
        emitted = {}
        self.assertEqual(partitioned("members", [], emitted.__setitem__), root)
        self.assertEqual(emitted, objects)
        with self.assertRaisesRegex(ValueError, "out of order"):
            partitioned("members", [(integer(i), {}) for i in (1, 2, 1)], emitted.__setitem__)
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            partitioned("members", [(integer(1), {}), (integer(1), {})], emitted.__setitem__)

    def test_max_depth_and_oversize(self):
        # Both key hashes start with 544867, so the fourth block must be a leaf.
        keys = [integer(5190), integer(8819)]
        self.assertEqual(len(build([(k, {}) for k in keys], 1)[1]), 4)
        with self.assertRaises(ValueError):
            build([(k, {"text": "a" * 135000}) for k in keys])
        with self.assertRaises(ValueError):
            build([(keys[0], {"text": "a" * 262144})])

    def test_duplicate_noncanonical_and_invalid_payload(self):
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            build((integer(i), {}) for i in (1, 2, "01"))
        for key in ["", "[]", '["bad:1"]', '["number:01"]', '["number:-0"]', '["number:2147483648"]',
                    '["string: "]', '["string:k", "string:b"]', '["bigint:253402387140000000000"]']:
            with self.subTest(key=key), self.assertRaises(ValueError):
                build([(key, {})])
        for data in [[], {1: "x"}, {"x": [2**53]}, {"x": float("inf")}, {"x": float("nan")}, {"x": "\udfff"}]:
            with self.subTest(data=data), self.assertRaises(ValueError):
                build([(integer(1), data)])


if __name__ == "__main__":
    unittest.main()
