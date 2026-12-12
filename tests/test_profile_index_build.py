"""Round-trip pinned Parquet inputs through the v6 profile producer."""
from datetime import date, datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

import pyarrow as pa
import pyarrow.parquet as pq

producer = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_index/build.py"))
build = producer["build"]
canonical = producer["blocks"]["canonical_key"]


def sha(data):
    return hashlib.sha256(data).hexdigest()


class ProfileIndexBuild(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.output = self.directory / "out"
        self.paths = []
        self.manifest = dict(version=6, id="events", family="example", artifactDigest="sha256:" + "a" * 64,
                             rows=0, bytes=0, members=[], key=[["id", "VARCHAR"]], fields=[])
        env = patch.dict(os.environ, PROFILE_INDEX_PARTITIONS="1")
        env.start()
        self.addCleanup(env.stop)

    def add(self, table):
        i = len(self.paths)
        path = self.directory / f"input-{i}.parquet"
        pq.write_table(table, path)
        self.paths.append(str(path))
        data = path.read_bytes()
        self.manifest["rows"] += len(table)
        self.manifest["bytes"] += len(data)
        self.manifest["members"].append({
            "url": f"https://data.spicygov.ai/generations/example/{'a' * 64}/events/part-{i}.parquet",
            "rows": len(table), "byteSize": len(data), "sha256": "sha256:" + sha(data), "etag": '"pinned"'})

    def load(self, digest):
        data = (self.output / (digest + ".json")).read_bytes()
        self.assertEqual(sha(data), digest)
        self.assertLessEqual(len(data), 262144)
        return json.loads(data)

    def rows(self, report):
        manifest = self.load(report["manifest"])
        self.assertEqual(manifest, {**self.manifest, "root": manifest["root"]})
        self.assertEqual(report["bytes"], sum(f.stat().st_size for f in self.output.iterdir()))
        self.assertEqual(report["objects"], len(list(self.output.iterdir())))
        result = []

        def visit(ref, level=0):
            node = self.load(ref)
            self.assertEqual(node["table"], "events")
            if "children" in node:
                self.assertLess(level, 3)
                self.assertLessEqual(len(node["children"]), 768)
                for first, child in node["children"]:
                    index = len(result)
                    visit(child, level + 1)
                    self.assertEqual(first, result[index][0])
                return
            data = (self.output / (node["file"] + ".parquet")).read_bytes()
            self.assertEqual(sha(data), node["file"])
            self.assertEqual(len(data), node["bytes"])
            self.assertEqual(sha(data[node["footer"]:]), node["footerSha"])
            file = pq.ParquetFile(pa.BufferReader(data))
            self.assertEqual(file.schema_arrow, producer["SCHEMA"])
            groups = node["groups"]
            self.assertEqual(file.num_row_groups, len(groups))
            self.assertLessEqual(len(groups), 64)
            self.assertEqual(groups[0][1], 4)
            for i, (first, start, digest, count) in enumerate(groups):
                end = groups[i + 1][1] if i + 1 < len(groups) else node["footer"]
                self.assertEqual(sha(data[start:end]), digest)
                self.assertLessEqual(end - start, 262144)
                metadata = file.metadata.row_group(i)
                self.assertLessEqual(metadata.total_byte_size, 262144)
                for j in range(2):
                    self.assertFalse(metadata.column(j).has_dictionary_page)
                    self.assertIsNone(metadata.column(j).statistics)
                    self.assertEqual(metadata.column(j).compression, "ZSTD")
                chunk = file.read_row_group(i, use_threads=False)
                self.assertEqual(chunk[0][0].as_py(), first)
                self.assertEqual(len(chunk), count)
                self.assertLessEqual(count, 1024)
                result.extend((k, json.loads(v)) for k, v in zip(*[c.to_pylist() for c in chunk.columns]))

        visit(manifest["root"])
        self.assertEqual(len(result), report["unique"])
        self.assertEqual([k for k, _ in result], sorted(set(k for k, _ in result)))
        return result

    def test_exact_keys_typed_values_and_projection(self):
        self.manifest["key"] += [["day", "DATE"], ["number", "INTEGER"], ["counter", "BIGINT"],
                                 ["instant", "TIMESTAMP WITH TIME ZONE"]]
        self.manifest["fields"] = [["short", "VARCHAR"], ["long", "VARCHAR"], ["s", "SMALLINT"],
                                   ["n", "BIGINT"], ["flag", "BOOLEAN"], ["published", "DATE"], ["x", "INTEGER"]]
        text = 'é\\/"😃\u2028'
        self.add(pa.table({
            "id": [text], "day": [date(2024, 2, 29)], "number": pa.array([-2**31], pa.int32()),
            "counter": [2**63 - 1], "instant": [datetime(1234, 2, 5, 0, 0, 0, 123456, tzinfo=timezone.utc)],
            "short": ["😃" * 110], "long": ["😃" * 110 + "x"], "s": pa.array([-2**15], pa.int16()),
            "n": [-2**63], "flag": [False], "published": [date(2026, 1, 1)], "x": pa.array([None], pa.int32()),
            "unselected": [b"secret"],
        }))
        report = build(self.manifest, self.paths, self.output)
        key = canonical([t for k, t in self.manifest["key"]],
                        [text, "2024-02-29", str(-2**31), str(2**63 - 1), "1234-02-05T00:00:00.123456Z"])
        self.assertEqual(self.rows(report), [(key, {"v": ["😃" * 110, None, "-32768", str(-2**63),
                                                         "false", "2026-01-01", None]})])
        projected = self.directory / "selected.parquet"
        pq.write_table(pq.ParquetFile(self.paths[0]).read().drop(["unselected"]), projected)
        self.assertEqual(report, build(self.manifest, [str(projected)], self.directory / "repeat"))

    def test_partitioned_multipart_omissions(self):
        good = ["a", "z", "😃" * 1024, "\ue000", "  x ", "\u0085"]
        invalid = [None, "", "\u00a0\ufeff", "a\x00", "b\x7f", "line\n", "😃" * 1024 + "X"]
        self.add(pa.table({"id": good[:2] + invalid + ["repeated", "repeated"]}))
        self.add(pa.table({"id": good[2:] + ["repeated"]}))
        with patch.dict(os.environ, PROFILE_INDEX_PARTITIONS="4", PROFILE_INDEX_THREADS="2"):
            report = build(self.manifest, self.paths, self.output)
        self.assertEqual(report["duplicateRows"], 3)
        self.assertEqual(report["duplicateSamples"], ['["string:repeated"]'])
        self.assertEqual(report["invalidRows"], len(invalid))
        self.assertEqual(len(report["invalidSamples"]), 4)
        self.assertEqual(self.rows(report), sorted((canonical(["VARCHAR"], [k]), {"v": []}) for k in good))

    def test_multi_file_bounds_and_duplicate_run_across_batches(self):
        self.manifest["fields"] = [["value", "VARCHAR"]]
        count = 65537
        keys = [f"a{i:06}" for i in range(count)] + ["zz"] * (producer["BATCH_ROWS"] * 2)
        self.add(pa.table({"id": keys, "value": ["x" * 220] * len(keys)}))
        report = build(self.manifest, self.paths, self.output)
        self.assertEqual(report["unique"], count)
        self.assertEqual(report["duplicateRows"], len(keys) - count)
        self.assertGreater(report["files"], 1)
        self.assertGreater(report["groups"], count / 1024)
        self.assertEqual(self.rows(report)[-1][0], '["string:a065536"]')

    def test_checked_batch_and_assembly(self):
        scripts = Path(__file__).resolve().parents[1] / "scripts/profile_index"
        batch = runpy.run_path(str(scripts / "batch.py"))
        assemble = runpy.run_path(str(scripts / "assemble.py"))["assemble"]
        self.add(pa.table({"id": ["unique", "duplicate", "duplicate", None]}))
        work = self.directory / "private"
        for folder in ("manifests", "paths", "out", "verified"):
            (work / folder).mkdir(parents=True)
        (work / "paths/events.json").write_text(json.dumps(self.paths))
        policy = {"events": {"key": self.manifest["key"], "fields": []}}
        selection = work / "manifests/events.json"
        with patch.dict(batch["policy"], policy):
            selection.write_text(json.dumps(self.manifest).replace(self.manifest["members"][0]["sha256"], "bad"))
            with self.assertRaisesRegex(ValueError, "Wrong input"):
                batch["process"](work, "events")
            selection.write_text(json.dumps(self.manifest))
            _, pin = batch["process"](work, "events")
        with self.assertRaisesRegex(ValueError, "events lost coverage: 1 invalid rows, 2 ambiguous rows in 1 groups"):
            assemble(work, self.output, policy, strict=True)
        self.assertFalse(self.output.exists())
        report = assemble(work, self.output, policy)
        self.assertEqual((report["unique"], report["duplicateRows"], report["invalidRows"]), (1, 2, 1))
        self.assertEqual(self.load(report["manifest"]), {"version": 6, "tables": {"events": pin}})
        with self.assertRaises(FileExistsError):
            assemble(work, self.output, policy)
        candidate = work / "out/events"
        next(candidate.glob("*.parquet")).unlink()
        with self.assertRaises(ValueError):
            assemble(work, self.directory / "bad", policy)
        self.assertFalse((self.directory / "bad").exists())

    def test_empty_and_refusals(self):
        self.add(pa.table({"id": pa.array([], pa.string())}))
        for changes in (dict(rows=1), dict(key=[]), dict(key=[["id", "INTEGER"]]),
                        dict(fields=[["id", "VARCHAR"]]), dict(fields=[["x", "BLOB"]]),
                        dict(members=[{**self.manifest["members"][0], "etag": 'W/"weak"'}])):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                build({**self.manifest, **changes}, self.paths, self.output)
            self.assertFalse(self.output.exists())
        self.assertEqual(self.rows(build(self.manifest, self.paths, self.output)), [])
        with self.assertRaises(FileExistsError):
            build(self.manifest, self.paths, self.output)


if __name__ == "__main__":
    unittest.main()
