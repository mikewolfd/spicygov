"""Exercise the local Parquet repacker with the original profile block producer."""
import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest

import pyarrow.parquet as pq

writer = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_parquet/build.py"))
blocks = writer["blocks"]
build = writer["build"]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def source(table, family, rows):
    generation = "a" * 64
    return dict(artifactDigest="sha256:" + generation, sha256="sha256:" + "b" * 64,
                url=f"https://data.spicygov.ai/generations/{family}/{generation}/{table}.parquet",
                etag='"pinned"', byteSize=1200, rows=rows)


class ProfileParquet(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.objects = Path(tmp.name) / "input"
        self.objects.mkdir()
        self.output = Path(tmp.name) / "candidate"

    def put(self, digest, data):
        (self.objects / (digest + ".json")).write_bytes(data)
        return digest

    def store(self, obj):
        data = writer["compact"](obj)
        return self.put(sha(data), data)

    def load(self, digest):
        data = (self.output / (digest + ".json")).read_bytes()
        self.assertEqual(sha(data), digest)
        self.assertLessEqual(len(data), 262144)
        return json.loads(data)

    def profiles(self, rows):
        sources = {t: source(t, "members" if t in ("members", "member_terms") else "bill-family",
                             len(rows) if t == "members" else 0)
                   for t in ("members", "member_terms", "congress_bills", "bill_actions")}
        roots = {t: blocks["build_blocks"](t, records, self.put)
                 for t, records in (("members", rows), ("congress_bills", []))}
        return dict(version=2, policy="member-bill-1", sources=sources, roots=roots)

    def descriptor_rows(self, descriptor):
        data = (self.output / (descriptor["file"] + ".parquet")).read_bytes()
        self.assertEqual(sha(data), descriptor["file"])
        self.assertEqual(len(data), descriptor["bytes"])
        self.assertLessEqual(len(data), 16 * 1024**2)
        footer = len(data) - 8 - int.from_bytes(data[-8:-4], "little")
        self.assertEqual(descriptor["footer"], footer)
        self.assertEqual(sha(data[footer:]), descriptor["footerSha"])
        self.assertLessEqual(len(data) - footer, 262144)
        reader = pq.ParquetFile(writer["pa"].BufferReader(data))
        self.assertEqual(reader.schema_arrow.names, ["key", "payload"])
        for field in reader.schema_arrow:
            self.assertFalse(field.nullable)
            self.assertEqual(str(field.type), "string")
        groups = descriptor["groups"]
        self.assertEqual(len(groups), reader.num_row_groups)
        self.assertLessEqual(len(groups), 64)
        self.assertEqual(groups[0][1], 4)
        for i, (first, offset, digest, count) in enumerate(groups):
            end = groups[i + 1][1] if i + 1 < len(groups) else footer
            self.assertLessEqual(end - offset, 262144)
            self.assertEqual(sha(data[offset:end]), digest)
            rg = reader.metadata.row_group(i)
            self.assertLessEqual(rg.total_byte_size, 262144)
            self.assertEqual(rg.column(0).data_page_offset, offset)
            for j in range(2):
                col = rg.column(j)
                self.assertEqual(col.compression, "ZSTD")
                self.assertIsNone(col.statistics)
                self.assertFalse(col.has_dictionary_page)
            rows = reader.read_row_group(i, use_threads=False).to_pylist()
            self.assertEqual(count, len(rows))
            self.assertLessEqual(count, 512)
            self.assertEqual(first, rows[0]["key"])
            for row in rows:
                yield row["key"], json.loads(row["payload"])

    def test_multi_file_round_trip_and_determinism(self):
        rows = [(f'["string:{i}"]', {"i": i}) for i in range(24 * 512)]
        rows += [(blocks["canonical_key"](["VARCHAR"], [v]), {"x": [None, True, v, 2**53 - 1]})
                 for v in ('"½', "\ue000", "𐀀")]
        root = self.profiles(rows)
        manifest = self.store(root)
        report = build(manifest, self.objects, self.output)
        candidate = self.load(report["manifest"])
        self.assertEqual(candidate, {**root, "version": 4, "roots": candidate["roots"]})
        self.assertEqual(self.load(candidate["roots"]["congress_bills"]),
                         {"table": "congress_bills", "version": 1, "children": []})
        index = self.load(candidate["roots"]["members"])
        self.assertEqual(len(index["children"]), 2)
        actual = []
        for first, ref in index["children"]:
            descriptor = self.load(ref)
            self.assertEqual(first, descriptor["groups"][0][0])
            actual.extend(self.descriptor_rows(descriptor))
        self.assertEqual(actual, sorted(rows))
        self.assertEqual(report["stats"]["members"], {"rows": len(rows), "groups": 25, "files": 2})
        self.assertEqual(report["objects"], len(list(self.output.iterdir())))
        self.assertEqual(report["bytes"], sum(p.stat().st_size for p in self.output.iterdir()))
        self.assertEqual(build(manifest, self.objects, self.output.with_name("repeat")), report)
        with self.assertRaises(FileExistsError):
            build(manifest, self.objects, self.output)

    def test_all_table_roots_and_page_keys(self):
        policy = writer["POLICY"]
        sources = {t: source(t, s["family"], 30) for t, s in policy["tables"].items()}
        indexes = list(sources) + [k + "." + v for k, v in policy["groups"].items()]
        indexes.extend(r["child"] + "." + r["field"] for r in policy["relations"])
        page = "fec_candidate_history.candidate_id"
        rows = [(f'["string:C","number:{i}"]', {"rows": [{"text": "λ" * 18000}], "count": 30})
                for i in (2, 0, 1)]
        roots = {t: blocks["build_blocks"](t, rows if t == page else [], self.put) for t in indexes}
        root = dict(version=3, policy=sha(writer["compact"](policy)), sources=sources, roots=roots)
        report = build(self.store(root), self.objects, self.output)
        candidate = self.load(report["manifest"])
        self.assertEqual(candidate["version"], 5)
        self.assertEqual(candidate["roots"].keys(), roots.keys())
        self.assertEqual(candidate["sources"], sources)
        descriptor = self.load(candidate["roots"][page])
        self.assertEqual(len(descriptor["groups"]), 3)
        self.assertEqual(list(self.descriptor_rows(descriptor)), sorted(rows))

    def test_invalid_or_stale_objects_leave_no_candidate(self):
        key = '["string:A"]'
        root = self.profiles([(key, {})])
        leaf = dict(version=2, table="members", prefix="", records=[[key, {}]])
        wrong = "aa" if not sha(key.encode()).startswith("aa") else "bb"
        child = self.store({**leaf, "prefix": wrong})
        for invalid in (
            {**leaf, "records": [[key, {}], [key, {}]]},
            {**leaf, "records": [['["number:01"]', {}]]},
            {**leaf, "records": [[key, {"i": 2**53}]]},
            {**leaf, "records": [[key, {"i": 2.0}]]},
            {**leaf, "table": "other"},
            dict(version=2, table="members", prefix="", children={wrong: child}),
        ):
            ref = self.store({**root, "roots": {**root["roots"], "members": self.store(invalid)}})
            with self.subTest(ref=ref), self.assertRaises(ValueError):
                build(ref, self.objects, self.output)
        for invalid in ({**root, "policy": "stale"}, {**root, "roots": {}}, {**root, "sources": {}}):
            with self.assertRaises(ValueError):
                build(self.store(invalid), self.objects, self.output)
        data = b'{"version":1,"version":2}'
        with self.assertRaisesRegex(ValueError, "Noncanonical"):
            build(self.put(sha(data), data), self.objects, self.output)
        self.put(root["roots"]["congress_bills"], b"corrupted after pinning")
        with self.assertRaisesRegex(ValueError, "corrupt"):
            build(self.store(root), self.objects, self.output)
        self.assertEqual(list(self.output.parent.iterdir()), [self.objects])


if __name__ == "__main__":
    unittest.main()
