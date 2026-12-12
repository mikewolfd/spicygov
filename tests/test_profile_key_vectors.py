"""Replay the browser's key examples through the two offline profile writers."""
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from urllib.parse import quote_plus

import duckdb
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
vectors = json.loads((ROOT / "tests/profile-key-vectors.json").read_bytes())
tables = runpy.run_path(str(ROOT / "scripts/profile_tables/generate.py"))
index = runpy.run_path(str(ROOT / "scripts/profile_index/build.py"))
verify = runpy.run_path(str(ROOT / "scripts/profile_index/verify.py"))


class ProfileKeyVectors(unittest.TestCase):
    def test_registration_and_revenue(self):
        for case in vectors:
            name = case["id"]
            if name in tables["TABLES"]:
                with self.subTest(example=case):
                    row = dict(zip(tables["TABLES"][name]["key"], case["values"], strict=True))
                    self.assertEqual(tables["identity"](name, row), case["key"])
        check = tables["blocks"]["_check_key"]
        for table, key in [
            ("sam_entities", '["null:v1","string:U"]'),
            ("sam_entities", '["string:U","null:v2"]'),
            ("sam_entities.uei", '["string:U","null:v1"]'),
            ("other", '["string:U","null:v1"]'),
        ]:
            with self.subTest(key=key, table=table), self.assertRaises(ValueError):
                check(key, table)

    def test_offline_round_trip(self):
        by_name = defaultdict(list)
        for case in vectors:
            if case["id"] in index["POLICY"]:
                by_name[case["id"]].append(case)
        self.assertEqual(set(by_name), verify["ENCODED"] | {"cbo_data_snapshots"})
        for name, examples in by_name.items():
            with self.subTest(table=name), tempfile.TemporaryDirectory() as folder:
                self.round_trip(name, examples, Path(folder))

    def round_trip(self, name, cases, folder):
        spec = index["POLICY"][name]
        columns = spec["key"] + spec["fields"]
        source = folder / "source.parquet"
        output = folder / "objects"
        rows = [case["values"] + ["regulations_dot_gov_info" if col == "link_source" else None
                                  for col, _ in spec["fields"]] for case in cases]
        keys = [case["key"] for case in cases if case["key"] is not None]
        if name == "comments_index":
            # Match the URLSearchParams boundary including optional fields and
            # characters that DuckDB's url_encode handles differently.
            raw = "漢"*1780 + ' *~%"\\'
            filters = [dict(column="agency_code", value="A"), dict(column="docket_id", value=raw),
                       dict(column="year", value="", isNull=True), dict(column="month", value="", isNull=True)]
            query = quote_plus(json.dumps(filters, ensure_ascii=False, separators=(",", ":")), safe="*")
            margin = 16384 - len(f"/?table={name}&where={query.replace('~','%7E')}&view=profile")
            self.assertGreater(margin, 0)
            boundary = raw + "x"*margin
            rows.extend([["A", docket, None, None, 1] for docket in (boundary, boundary+"x", "漢"*2048)])
            keys.append(json.dumps(["string:A", "string:"+boundary, "null:v1", "null:v1"],
                                   ensure_ascii=False, separators=(",", ":")))
        if name == "fr_docket_links":
            rows.append(["printed", "2013-08-15", None, "A", *rows[0][4:-1], "printed"])
        if name == "public_activity_events":
            subject = "a\\u001F\x1f\\\x1fb"
            rows.append(["1", "version_added", subject, "d"] + [None] * len(spec["fields"]))
            keys.append(json.dumps(["string:" + v for v in rows[-1][:4]], separators=(",", ":")))
            for bad in ["a\x1f \x1fb", "a\x1f\x1fb", "\x1fb", "a\x1fb\x7f", "x"*2047 + "\x1fb"]:
                rows.append(["1", "version_added", bad, "d"] + [None] * len(spec["fields"]))
        # A required component may never be null, even on a table with an optional one.
        rows.append([None, *rows[0][1:]])
        with duckdb.connect() as db:
            fields = ", ".join(f'"{col}" {kind}' for col, kind in columns)
            db.execute(f"CREATE TABLE data ({fields})")
            db.executemany(f"INSERT INTO data VALUES ({','.join('?' * len(columns))})", rows)
            db.execute("COPY data TO ? (FORMAT PARQUET)", [str(source)])
        data = source.read_bytes()
        part = dict(byteSize=len(data), rows=len(rows), sha256="sha256:" + sha256(data).hexdigest(),
                    etag='"test"', url=f"https://data.spicygov.ai/generations/test/{'a'*64}/{name}.parquet")
        manifest = dict(version=6, id=name, family="test", artifactDigest="sha256:" + "a"*64,
                        rows=len(rows), bytes=len(data), members=[part], **spec)
        paths = [str(source)]
        if "keyEncoding" in manifest:
            for change in ({"keyEncoding": True}, {"keyEncoding": 2}, {"key": spec["key"][::-1]}):
                with self.assertRaises(ValueError):
                    index["build"](manifest | change, paths, output)
        built = index["build"](manifest, paths, output)
        checked = verify["verify"](manifest, paths, output, built["manifest"])
        self.assertEqual(checked["unique"], len(keys))
        self.assertEqual(checked["invalidRows"], len(rows) - len(keys))
        actual = [key for file in output.glob("*.parquet") for key in pq.read_table(file)["key"].to_pylist()]
        self.assertCountEqual(actual, keys)
