"""Build exact dashboard facts from local Parquet and inspect the actual served payload."""
import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq

producer = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/profile_context/build.py"))
rules = {rule.source: rule for rule in producer["rules"]()}


class DashboardContext(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.tables, self.paths = {}, {}
        self.transactions = [
            dict(archive_sha256="a", transaction_key="1", award_key="x", fiscal_year=2024, recipient_name="Clinic",
                 action_date="2024-03-01", federal_action_obligation=0),
            dict(archive_sha256="b", transaction_key="1", award_key="x", fiscal_year=2024, recipient_name="Team",
                 action_date="2024-04-01", federal_action_obligation=-100),
        ]
        self.awards = [
            dict(archive_sha256="a", award_key="x", fiscal_year=2024, selected_fy_obligations=12,
                 publisher_overall_award_obligated_amount=15, publisher_overall_award_outlayed_amount=10),
            dict(archive_sha256="b", award_key="x", fiscal_year=2024, selected_fy_obligations=500,
                 publisher_overall_award_obligated_amount=600, publisher_overall_award_outlayed_amount=None),
        ]
        self.add("usaspending_transactions", self.transactions, ["archive_sha256", "transaction_key"])
        self.add("usaspending_awards", self.awards)

    def add(self, name, rows, keys=None):
        path = self.root / (name + ".parquet")
        pq.write_table(pa.Table.from_pylist(rows), path)
        self.paths[name] = [str(path)]
        sha = hashlib.sha256(path.read_bytes()).hexdigest()
        self.tables[name] = dict(id=name, recordIdentity=dict(columns=keys),
            columns=[dict(name=k, type="VARCHAR") for k in (keys or [])],
            rows=len(rows), members=[dict(sha256="sha256:" + sha, rows=len(rows), byteSize=path.stat().st_size)])

    def build(self):
        return producer["build"](dict(tables=list(self.tables.values())), self.paths, self.root / "out",
                                 [rules["usaspending_transactions"]])

    def test_archive_key_and_amount_scope(self):
        def load(sha):
            raw = (self.root / "out" / (sha + ".json")).read_bytes()
            self.assertEqual(hashlib.sha256(raw).hexdigest(), sha)
            return json.loads(raw)
        table = load(self.build()["sha256"])["tables"]["usaspending_transactions"]
        self.assertEqual(set(table["deps"]), set(self.tables))
        for name, sha in table["deps"].items():
            self.assertEqual(sha, hashlib.sha256(self.tables[name]["members"][0]["sha256"].encode()).hexdigest())
        file = load(table["root"])["file"]
        rows = pq.read_table(self.root / "out" / (file + ".parquet")).to_pylist()
        self.assertEqual(rows[0]["key"], '["string:a","string:1"]')
        a, b = [{f["label"]: f["value"] for f in json.loads(r["payload"])["facts"]} for r in rows]
        self.assertEqual(a["Transaction obligation"], "0 USD")
        self.assertEqual(a["Overall award obligations"], "15 USD")
        self.assertEqual(b["Transaction obligation"], "-100 USD")
        self.assertEqual(b["Overall award obligations"], "600 USD")
        self.assertNotIn("Overall award outlays", b)

    def test_incomplete_or_duplicated_archive_fails_even_if_count_is_same(self):
        for rows in (self.awards[:1], [self.awards[0]] * 2):
            self.add("usaspending_awards", rows)
            with self.assertRaisesRegex(ValueError, "Ambiguous or missing"):
                self.build()
            self.assertFalse((self.root / "out").exists())

    def test_changed_input_refused(self):
        self.tables["usaspending_awards"]["members"][0]["sha256"] = "sha256:" + "0" * 64
        with self.assertRaisesRegex(ValueError, "Wrong publication"):
            self.build()

    def test_election_requires_source_status_and_cycle(self):
        with duckdb.connect() as db:
            db.execute("""CREATE VIEW fec_election_results AS SELECT * FROM
                (VALUES ('a','source_id'), ('b','not_resolved')) e(record_id,candidate_id_status)
                CROSS JOIN (SELECT 'h' source_sha256,'sheet' source_sheet,3 source_row,2020 source_cycle,
                'A' source_column,'ID' candidate_id,'Candidate' candidate_name,'party' party,
                'general' stage,'reported' round,'ballot_line' vote_basis,'candidate' row_kind,
                'house' office,'TX' state,'1' district,'0' votes_raw,'exact' votes_status,
                NULL primary_winner_raw,NULL general_winner_raw,NULL footnotes)""")
            db.execute("""CREATE VIEW fec_election_workbook_rows AS SELECT 'h' source_sha256,
                'sheet' source_sheet,3 source_row,2020 source_cycle""")
            db.execute("""CREATE VIEW fec_candidate_history AS SELECT * FROM
                (VALUES ('ID',2020,2020,'In cycle','TX','1'),('ID',2022,2022,'Other','TX','1'))
                h(candidate_id,cycle,election_year,name,office_state,office_district)""")
            rule = rules["fec_election_results"]
            self.add(rule.source, [dict(record_id="a"), dict(record_id="b")], ["record_id"])
            producer["prepare"](db, rule, self.tables[rule.source])
            a, b = db.sql("SELECT payload FROM matched ORDER BY key").fetchall()
            self.assertIn("In cycle", a[0])
            self.assertNotIn("Other", a[0])
            self.assertNotIn("In cycle", b[0])
            self.assertIn("0 · exact", b[0])

    def test_no_directory_inference(self):
        self.assertNotIn("committee_assignments", rules)
        self.assertFalse(any("committee_directory_entries" in r.joins for r in rules.values()))

    def test_publisher_credit_and_official_position_have_independent_evidence(self):
        with duckdb.connect() as db:
            db.execute("""CREATE VIEW scorecard_action_comparisons AS SELECT * FROM
              (VALUES ('a','roll'), ('b',NULL)) c(result_id,vote_id)
              CROSS JOIN (SELECT 'card' scorecard_id,'item' item_id,'member' publisher_member_key,
                'capture' capture_id,'snapshot' source_snapshot_id, NULL metric_id, 'bio' bioguide_id,
                'native' official_member_key,'✓' publisher_credit_text,'No' publisher_target_text,
                NULL publisher_action_text,NULL publisher_eligibility_text,'Nay' official_position_text,
                'nay' official_position_normalized,'same' comparison_status,'example' reason)""")
            db.execute("""CREATE VIEW scorecard_member_item_results AS SELECT
              scorecard_id,item_id,publisher_member_key,result_id,capture_id,source_snapshot_id snapshot_id,
              metric_id,publisher_action_text action_text,publisher_credit_text result_text,
              publisher_eligibility_text eligibility_text,false counts_toward_metric
              FROM scorecard_action_comparisons""")
            db.execute("""CREATE VIEW scorecards AS SELECT 'card' scorecard_id,'snapshot' snapshot_id,
                'Organization' publisher_name_text,'Edition' title""")
            db.execute("""CREATE VIEW scorecard_items AS SELECT 'card' scorecard_id,'snapshot' snapshot_id,
                'item' item_id,'A motion' title""")
            db.execute("""CREATE VIEW scorecard_members AS SELECT 'card' scorecard_id,'snapshot' snapshot_id,
                'member' publisher_member_key,'A Member' member_name""")
            db.execute("""CREATE VIEW roll_call_votes AS SELECT 'roll' vote_id, '2020-01-03' vote_date,
                'On the Motion' question,'A motion' vote_title,NULL vote_desc,NULL vote_question_text""")
            db.execute("""CREATE TABLE member_votes AS SELECT 'roll' vote_id,'native' member_key,
                'bio' bioguide_id,'Nay' AS position""")
            rule = rules["scorecard_action_comparisons"]
            self.add(rule.source, [dict(result_id="a"), dict(result_id="b")], ["result_id"])
            producer["prepare"](db, rule, self.tables[rule.source])
            a, b = db.sql("SELECT payload FROM matched ORDER BY key").fetchall()
            self.assertIn("✓", a[0])
            self.assertIn("Nay", a[0])
            self.assertIn("✓", b[0])
            self.assertNotIn("Nay", b[0])
            db.execute("UPDATE member_votes SET bioguide_id='other'")
            producer["prepare"](db, rule, self.tables[rule.source])
            self.assertEqual(db.sql("SELECT count(*) FROM matched").fetchall(), [(1,)])
