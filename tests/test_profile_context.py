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

    def matched_facts(self, db, source, key, values):
        self.add(source, [{key: value} for value in values], [key])
        producer["prepare"](db, rules[source], self.tables[source])
        rows = db.sql("SELECT payload FROM matched ORDER BY key").fetchall()
        return [{f["label"]: f["value"] for f in json.loads(row)["facts"]} for row, in rows]

    def test_election_worksheet_id_does_not_establish_candidate_identity(self):
        with duckdb.connect() as db:
            db.execute("""CREATE VIEW fec_election_results AS SELECT * FROM (VALUES
                ('a',3349,'TN','04','Reynolds, Steven','D','89141','H6TN05314','source_id'),
                ('b',1077,'IL','05','Kolber, Vince','R','86222','H6IL05168','source_id'),
                ('c',42,'TX','01','Write-in',NULL,'0','n/a','not_resolved'))
                e(record_id,source_row,state,district,candidate_name,party,votes_raw,candidate_id,candidate_id_status)
                CROSS JOIN (SELECT 'h' source_sha256,'2016 US House Results by State' source_sheet,
                2016 source_cycle,'P' source_column,'house' office,'exact' votes_status,
                'general' stage,'reported' round,'ballot_line' vote_basis,'candidate' row_kind,
                NULL primary_winner_raw,NULL general_winner_raw,NULL footnotes)""")
            db.execute("""CREATE VIEW fec_election_workbook_rows AS SELECT
                source_sha256,source_sheet,source_row,source_cycle FROM fec_election_results""")
            db.execute("""CREATE VIEW fec_candidate_history AS SELECT * FROM (VALUES
                ('H6TN05314',2016,2016,'BALL, JODY','TN','05'),
                ('H6IL05168',2016,2016,'GRIMSLEY, WARREN GRIZZ','IL','05'))
                h(candidate_id,cycle,election_year,name,office_state,office_district)""")
            a, b, c = self.matched_facts(db, "fec_election_results", "record_id", ["a", "b", "c"])
            self.assertNotIn("BALL, JODY", str(a))
            self.assertNotIn("GRIMSLEY, WARREN GRIZZ", str(b))
            self.assertNotIn("fec_candidate_history", rules["fec_election_results"].joins)
            self.assertEqual(a["Ballot entry"], "Reynolds, Steven · D")
            self.assertEqual(a["Votes"], "89141 · exact")
            self.assertEqual(a["Worksheet"], "2016 US House Results by State · row 3349 · column P")
            self.assertEqual(a["Candidate ID in worksheet"], "H6TN05314")
            self.assertEqual(b["Ballot entry"], "Kolber, Vince · R")
            self.assertEqual(b["Candidate ID in worksheet"], "H6IL05168")
            self.assertNotIn("Candidate ID in worksheet", c)
            self.assertEqual(c["Votes"], "0 · exact")

    def test_recess_appointment_and_reappointment_are_distinct(self):
        with duckdb.connect() as db:
            db.execute("""CREATE VIEW fjc_appointments AS SELECT 's' snapshot_id, '1391276' nid,
                1 service_ordinal,'fjc:1391276:service:1' appointment_id,'c' court_label_id,
                'William J. Clinton' appointing_president_raw, DATE '2000-12-27' recess_appointment_date,
                'George W. Bush' reappointing_president_raw, DATE '2001-05-09' nomination_date,
                DATE '2001-07-20' confirmation_date,'93/1' ayes_nays_raw,DATE '2001-07-25' commission_date""")
            db.execute("""CREATE VIEW fjc_service_terms AS SELECT snapshot_id,nid,service_ordinal,
                appointment_id,court_label_id,NULL senior_status_date,NULL termination_date,
                NULL termination_reason_raw FROM fjc_appointments""")
            db.execute("""CREATE VIEW fjc_judges AS SELECT 's' snapshot_id,'1391276' nid,
                'Roger' first_name,'L.' middle_name_raw,'Gregory' last_name,NULL suffix_raw""")
            db.execute("""CREATE VIEW fjc_courts AS SELECT 's' snapshot_id,'c' court_label_id,
                'Fourth Circuit' court_name_raw,'U.S. Court of Appeals' court_type_raw""")
            db.execute("CREATE VIEW fjc_snapshots AS SELECT 's' snapshot_id,'2026-11-13' observed_at")
            for source in ("fjc_appointments", "fjc_service_terms"):
                with self.subTest(source=source):
                    facts, = self.matched_facts(db, source, "appointment_id", ["fjc:1391276:service:1"])
                    self.assertEqual(facts["Appointing president"], "William J. Clinton")
                    self.assertEqual(facts["Recess appointment"], "2000-12-27")
                    self.assertEqual(facts["Reappointing president"], "George W. Bush")
                    self.assertEqual(facts["Nominated"], "2001-05-09")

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
