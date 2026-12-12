import hashlib
import json
import runpy
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import duckdb

pilot = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/build-prepared-profiles.py"))
build = pilot["build"]
fields = pilot["FIELDS"]


class PreparedProfiles(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.output = self.root / "prepared"
        self.tables = {}
        self.joins = [
            {"child": child, "parent": parent, "child_columns": [fk],
             "parent_columns": [fields[parent][0]], "completeKey": {"parent": True},
             "directions": {"reverse": {"available": True}}}
            for parent, sections in pilot["SECTIONS"].items() for child, fk, _ in sections
        ]
        self.source("members", [{"bioguide_id": "M1", "fec_ids": ["0001"], "name_first": "Zoë"},
                                {"bioguide_id": "M2"}])
        self.source("member_terms", [{"bioguide_id": "M1", "term_index": 0, "term_start": "2021-01-01"}])
        self.source("congress_bills", [
            {"bill_id": k, "sponsor_bioguide_id": "M1", "introduced_date": date}
            for k, date in [("B4", None), ("B3", "2022"), ("B2", "2022"), ("B1", "2023")]
        ])
        self.source("bill_actions", [
            {"bill_id": "B2", "action_index": i, "action_date": "2022"} for i in (4, 2, 3, 1)
        ])

    def source(self, name, rows):
        cols = [{"name": f, "type": pilot["TYPES"].get(f, "VARCHAR")} for f in fields[name]]
        path = self.root / f"{name}.parquet"
        with duckdb.connect() as db:
            definitions = ",".join(c["name"] + " " + c["type"] for c in cols)
            db.execute(f"CREATE TABLE t ({definitions}, private_field VARCHAR DEFAULT 'excluded')")
            if rows:
                db.executemany(f"INSERT INTO t ({','.join(fields[name])}) VALUES ({','.join('?' for c in cols)})",
                               [[row.get(c["name"]) for c in cols] for row in rows])
            db.execute("COPY t TO ? (FORMAT PARQUET)", [str(path)])
        data = path.read_bytes()
        family = "members" if name.startswith("member") else "bill-family"
        version = "a" * 64
        url = f"https://data.spicygov.ai/generations/{family}/{version}/{name}.parquet"
        self.tables[name] = {
            "id": name, "columns": cols, "artifactDigest": "sha256:" + version,
            "recordIdentity": {"basis": "declared_main_key", "columns": pilot["KEYS"][name]},
            "metadataState": "current", "rows": len(rows), "bytes": len(data),
            "members": [{"url": url, "sha256": "sha256:" + hashlib.sha256(data).hexdigest(),
                         "byteSize": len(data), "rows": len(rows), "etag": '"file"'}],
        }

    def run_build(self, members=("M2", "M1"), bills=("B2",)):
        path = self.root / "snapshot.json"
        path.write_text(json.dumps({"tables": list(self.tables.values()), "joins": self.joins}))
        result = build(path, self.root, self.output, list(members), list(bills))
        return self.read(result["manifest"])

    def read(self, sha):
        data = (self.output / f"{sha}.json").read_bytes()
        self.assertEqual(hashlib.sha256(data).hexdigest(), sha)
        self.assertLessEqual(len(data), 256 * 1024)
        return json.loads(data)

    def test_exact_sections_empty_results_order_and_hashes(self):
        manifest = self.run_build()
        self.assertEqual(manifest["sources"]["members"]["etag"], '"file"')
        first, digest = manifest["ranges"]["members"][0]
        self.assertEqual(first, "M1")
        members = self.read(digest)["records"]
        row = members["M1"]["row"]
        self.assertEqual(list(row), fields["members"])
        self.assertEqual((row["name_first"], row["fec_ids"]), ("Zoë", ["0001"]))
        self.assertEqual(members["M2"]["sections"]["member_terms"], {"count": 0, "rows": []})
        sponsored = members["M1"]["sections"]["congress_bills"]
        self.assertEqual(sponsored["count"], 4)
        self.assertEqual([row["bill_id"] for row in sponsored["rows"]], ["B1", "B2", "B3"])
        bill = self.read(manifest["ranges"]["congress_bills"][0][1])["records"]["B2"]
        actions = bill["sections"]["bill_actions"]
        self.assertEqual(actions["count"], 4)
        self.assertEqual([row["action_index"] for row in actions["rows"]], [1, 2, 3])
        with self.assertRaises(FileExistsError):
            self.run_build()

    def test_split_ranges_are_sorted_and_only_explicit_keys_are_prepared(self):
        with patch.dict(build.__globals__, TARGET_BYTES=1):
            ranges = self.run_build(bills=())["ranges"]
        self.assertEqual(ranges["congress_bills"], [])
        self.assertEqual([key for key, _ in ranges["members"]], ["M1", "M2"])
        for key, digest in ranges["members"]:
            self.assertEqual(list(self.read(digest)["records"]), [key])

    def test_refuse_unavailable_or_mismatched_sources(self):
        t = self.tables["members"]
        for obj, change in [
            (t, {"recordsAvailable": False}), (t, {"rows": 99}),
            (t["recordIdentity"], {"columns": ["name_first"]}),
            (t["columns"][0], {"type": "BIGINT"}),
            (t["members"][0], {"byteSize": 1}), (t["members"][0], {"etag": 'W/"file"'}),
            (t["members"][0], {"sha256": "sha256:" + "0" * 64}),
            (self.joins[0]["directions"]["reverse"], {"available": False}),
            (self.joins[0], {"child_filter": {"chamber": "house"}}), (self.joins[0], {"normalization": {}}),
        ]:
            with self.subTest(change=change), patch.dict(obj, change), self.assertRaises(ValueError):
                self.run_build()
        self.assertFalse(self.output.exists())

    def test_refuse_absent_duplicate_unsafe_and_oversized_keys(self):
        for ids in [("missing",), ("M1", "M1"), ("m1",)]:
            with self.assertRaises(ValueError):
                self.run_build(ids)
        for bad_index in (0, -1, 2**53, None):
            self.source("member_terms", [{"bioguide_id": "M1", "term_index": i} for i in (0, bad_index)])
            with self.assertRaisesRegex(ValueError, "record key"):
                self.run_build()
        self.source("member_terms", [])
        self.source("members", [{"bioguide_id": "M1", "name_first": "é" * 150_000}])
        with self.assertRaisesRegex(ValueError, "size limit"):
            self.run_build(("M1",))
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
