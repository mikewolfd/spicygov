"""Exercise published values, exact references and refusal paths with local Parquet."""
import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq

producer = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_index/scorecard_results.py"))


class ScorecardResults(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.tables = {}
        card = dict(scorecard_id="fund:118", snapshot_id="final")
        self.add("scorecards", [dict(**card, publisher_name_text="Fund", title="Report")])
        people = ["Senate:A", "Senate:B", "old", "uncertain"]
        self.add("scorecard_members", [dict(**card, publisher_member_key=k, member_name=k) for k in people])
        self.add("scorecard_member_links", [
            dict(scorecard_id="fund:118", source_snapshot_id="past" if k == "old" else "final",
                 publisher_member_key=k, bioguide_id="M000001",
                 resolution_status="conflict" if k == "uncertain" else "resolved")
            for k in people])
        self.add("scorecard_metrics", [
            dict(**card, metric_id=m, name="Score", is_primary=m == "Z", value_unit_text="percent", period_text=m)
            for m in ["A", "B", "Z"]])
        self.ratings = [
            dict(**card, metric_id=m, publisher_member_key="Senate:A", value_text=value,
                 value_number=num, rank_text="1", value_status_text=status)
            for m, value, num, status in [("A", " ", "13", None), ("B", None, None, "N/A"), ("Z", "0%", "0", None)]]
        self.add("scorecard_member_ratings", self.ratings)
        self.add("scorecard_items", [dict(**card, item_id="Senate:A", title=None, item_kind_text="vote",
                                         chamber_text="Senate", roll_number_text="1",
                                         publisher_position_text="No", item_date_text="2025")])
        self.add("scorecard_item_links", [
            dict(scorecard_id="fund:118", item_id="Senate:A", reference_id=ref, vote_id="119-senate-1-1",
                 bill_id="119-hr-1", source_snapshot_id="past" if ref == "stale" else "final",
                 resolution_status="unresolved" if ref == "unknown" else "resolved")
            for ref in ["1", "2", "stale", "unknown"]])

    def add(self, name, rows):
        path = self.root / (name + ".parquet")
        pq.write_table(pa.Table.from_pylist(rows), path)
        sha = hashlib.sha256(path.read_bytes()).hexdigest()
        self.tables[name] = dict(id=name, recordIdentity={"columns": producer["KEYS"][name]}, rows=len(rows),
                                 members=[dict(sha256="sha256:" + sha, rows=len(rows), byteSize=path.stat().st_size)])

    def build(self):
        catalog = self.root / "catalog.json"
        catalog.write_text(json.dumps(dict(tables=list(self.tables.values()))))
        with duckdb.connect() as db:
            return self.read(producer["build"](db, catalog, [self.root], self.root / "out"))

    def read(self, sha):
        data = (self.root / "out" / (sha + ".json")).read_bytes()
        self.assertEqual(hashlib.sha256(data).hexdigest(), sha)
        return json.loads(data)

    def test_same_person_multiple_publisher_keys_and_missing_states(self):
        manifest = self.build()
        self.assertEqual(manifest["sources"], {name: table["members"][0]["sha256"] for name, table in self.tables.items()})
        member = self.read(manifest["members"]["M000001"])
        self.assertEqual(member["id"], "M000001")
        self.assertEqual([r["publisher_member_key"] for r in member["rows"]], ["Senate:A", "Senate:B"])
        grades, missing = member["rows"]
        self.assertEqual(missing["ratings"], [])
        self.assertEqual([(r["metric_id"], r["value"], r["status"]) for r in grades["ratings"]],
                         [("Z", "0%", None), ("A", "13", None), ("B", None, "N/A")])
        self.assertEqual(grades["ratings"][0]["rank"], "1")
        edition, = self.read(manifest["editions"]["fund:118"])["rows"]
        self.assertEqual(len(edition["members"]), 4)
        self.assertEqual(edition["items"][0]["position"], "No")
        self.assertEqual(edition["items"][0]["roll"], "Senate roll call 1")
        self.assertIsNone(edition["items"][0]["title"])
        for kind, key in (("votes", "119-senate-1-1"), ("bills", "119-hr-1")):
            record = self.read(manifest[kind][key])
            self.assertEqual(record["kind"], kind)
            self.assertEqual([r["reference_id"] for r in record["rows"]], ["1", "2"])
            self.assertEqual(record["rows"][0]["position"], "No")

    def test_refuse_blank_edition_or_link_snapshot(self):
        for name, column in (("scorecards", "snapshot_id"), ("scorecard_member_links", "source_snapshot_id")):
            with self.subTest(name=name):
                records = pq.read_table(self.root / (name + ".parquet")).to_pylist()
                self.add(name, [dict(row, **{column: "  "}) for row in records])
                with self.assertRaisesRegex(ValueError, "Missing snapshot in " + name):
                    self.build()
                self.add(name, records)

    def test_refuse_stale_rating(self):
        self.add("scorecard_member_ratings", [dict(self.ratings[0], snapshot_id="old")])
        with self.assertRaisesRegex(ValueError, "stale edition"):
            self.build()

    def test_refuse_ambiguous_or_unmatched_metric(self):
        self.add("scorecard_member_ratings", self.ratings * 2)
        with self.assertRaisesRegex(ValueError, "duplicate key"):
            self.build()
        self.add("scorecard_member_ratings", [dict(self.ratings[0], metric_id="unknown")])
        with self.assertRaisesRegex(ValueError, "Missing scorecard_metrics"):
            self.build()

    def test_refuse_changed_bytes_and_large_output(self):
        self.tables["scorecards"]["members"][0]["sha256"] = "sha256:" + "0" * 64
        with self.assertRaisesRegex(ValueError, "verified local file"):
            self.build()
        with self.assertRaisesRegex(ValueError, "too large"):
            producer["store"](self.root, {"id": "large", "rows": ["é" * 1048576]})
