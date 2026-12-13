import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest

import duckdb

builder = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/profile_lists/build.py'))


class Lists(unittest.TestCase):
    def test_order_boundary_and_absent_parent(self):
        with duckdb.connect() as db:
            db.execute("CREATE TABLE members AS SELECT unnest(['A','B']) bioguide_id")
            db.execute("""CREATE TABLE bill_cosponsors AS SELECT
                CASE WHEN n=0 THEN NULL WHEN n=12 THEN ' ' WHEN n=13 THEN 'C' ELSE 'A' END bioguide_id, n::bigint cosponsor_index,
                'B' bill_id, CASE WHEN n>1 THEN '2025-09-23' END sponsorship_date,
                CASE WHEN n=2 THEN '2025-10-01' END sponsorship_withdrawn_date FROM range(14) t(n)""")
            db.execute("CREATE TABLE congress_bills AS SELECT 'B' bill_id, 'Full name' title")
            for title in ('Full name', 'Corrected title'):
                db.execute("UPDATE congress_bills SET title=?", [title])
                stats = {}
                batches = builder['pages'](db, 'bill_cosponsors.bioguide_id', stats)
                pages = [json.loads(r['payload']) for batch in batches for r in batch.to_pylist()]
                self.assertEqual([len(p['rows']) for p in pages], [10,1,0])
                self.assertEqual(stats, dict(parents=2, assigned=11, unassigned=3, pages=3,
                                             blank_keys=2, missing_parents=1, missing_bills=0))
                self.assertEqual(pages[2], dict(page=0, rows=[], count=0, parent='B'))
                self.assertEqual(pages[0]['rows'][0]['bill_title'], title)
                self.assertEqual(pages[0]['rows'][0]['sponsorship_withdrawn_date'], '2025-10-01')
                self.assertEqual(pages[1]['rows'][0]['cosponsor_index'], 1)

    def test_deleted_bill_preserves_source_evidence(self):
        queries = {
            'members': "SELECT 'A' bioguide_id",
            'committees': "SELECT 'ssfi00' system_code",
            'congress_bills': "SELECT '119-hr-1' bill_id, 'Title' title, '2025-01-01' introduced_date WHERE false",
            'bill_cosponsors': """SELECT 'A' bioguide_id, '119-hr-1' bill_id, 1 cosponsor_index,
                '2025-01-02' sponsorship_date, '2025-01-03' sponsorship_withdrawn_date""",
            'bill_committees': "SELECT 'ssfi00' system_code, '119-hr-1' bill_id, 'Senate' chamber",
            'member_votes': """SELECT '119-senate-1-337' vote_id, 'senate' chamber, '337' roll_number,
                'A' bioguide_id, 'lis:S376' member_key, 'Yea' AS position, 'July 1, 2025' vote_date""",
            'roll_call_votes': """SELECT '119-senate-1-337' vote_id, 'senate' chamber, '337' roll_number,
                'July 1, 2025' vote_date, '2025-07-01' vote_day, '119-hr-1' bill_id, 0 conflict_count,
                'On Passage' question, 'Passed' result, NULL vote_title, NULL vote_question_text,
                NULL vote_desc, 51 yea, 49 nay, 0 AS present, 0 not_voting,
                [{'name':'Bill','short_title':'Short','title':'Chamber wording'}] documents,
                NULL::STRUCT(number VARCHAR, purpose VARCHAR)[] amendments""",
        }
        with tempfile.TemporaryDirectory() as directory, duckdb.connect() as db:
            paths, sources = {}, {}
            for table, query in queries.items():
                path = paths[table] = Path(directory) / (table+'.parquet')
                db.sql(query).write_parquet(str(path))
                data = path.read_bytes()
                sources[table] = dict(rows=int(table!='congress_bills'), byteSize=len(data),
                                      sha256='sha256:'+hashlib.sha256(data).hexdigest())
            builder['bind'](db, sources, paths)
            builder['snapshots'](db)
            rows, report = {}, {}
            for name in builder['LISTS']:
                report[name] = {}
                batches = builder['pages'](db, name, report[name])
                rows[name] = [row for batch in batches for page in batch.to_pylist()
                              for row in json.loads(page['payload'])['rows']]
            self.assertEqual(rows['roll_call_votes.bill_id'], [])
            self.assertEqual(report['roll_call_votes.bill_id']['missing_parents'], 1)
            position, = rows['member_votes.bioguide_id']
            roll, = rows['roll_call_votes.vote_id']
            self.assertEqual(position['position'], 'Yea')
            self.assertEqual(position['roll'], roll)
            self.assertEqual(roll['document_titles'], ['Chamber wording'])
            sponsor, = rows['bill_cosponsors.bioguide_id']
            referral, = rows['bill_committees.system_code']
            self.assertEqual(sponsor['sponsorship_withdrawn_date'], '2025-01-03')
            self.assertEqual(referral['chamber'], 'Senate')
            self.assertIsNone(referral['introduced_date'])
            for row in (roll, sponsor, referral):
                self.assertEqual(row['bill_id'], '119-hr-1')
                self.assertIsNone(row['bill_title'])
            for name in ('bill_cosponsors.bioguide_id','bill_committees.system_code'):
                self.assertEqual(report[name]['missing_bills'], 1)
                self.assertEqual(report[name]['assigned'], 1)

    def test_refuses_incomplete_publication(self):
        with duckdb.connect() as db, self.assertRaisesRegex(ValueError, 'source selection'):
            builder['bind'](db, {}, {})
