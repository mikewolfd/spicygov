import json
from pathlib import Path
import runpy
import unittest

import duckdb

builder = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/profile_lists/build.py'))


class Lists(unittest.TestCase):
    def test_order_boundary_and_absent_parent(self):
        with duckdb.connect() as db:
            db.execute("CREATE TABLE members AS SELECT unnest(['A','B']) bioguide_id")
            db.execute("""CREATE TABLE bill_cosponsors AS SELECT
                CASE WHEN n=0 THEN NULL ELSE 'A' END bioguide_id, n::bigint cosponsor_index,
                'B' bill_id, CASE WHEN n>1 THEN '2025-09-23' END sponsorship_date,
                CASE WHEN n=2 THEN '2025-10-01' END sponsorship_withdrawn_date FROM range(12) t(n)""")
            db.execute("CREATE TABLE congress_bills AS SELECT 'B' bill_id, 'Full name' title")
            for title in ('Full name', 'Corrected title'):
                db.execute("UPDATE congress_bills SET title=?", [title])
                stats = {}
                batches = builder['pages'](db, 'bill_cosponsors.bioguide_id', stats)
                pages = [json.loads(r['payload']) for batch in batches for r in batch.to_pylist()]
                self.assertEqual([len(p['rows']) for p in pages], [10,1,0])
                self.assertEqual(stats, dict(parents=2, assigned=11, unassigned=1, pages=3))
                self.assertEqual(pages[2], dict(page=0, rows=[], count=0, parent='B'))
                self.assertEqual(pages[0]['rows'][0]['bill_title'], title)
                self.assertEqual(pages[0]['rows'][0]['sponsorship_withdrawn_date'], '2025-10-01')
                self.assertEqual(pages[1]['rows'][0]['cosponsor_index'], 1)

    def test_refuses_incomplete_publication(self):
        with duckdb.connect() as db, self.assertRaisesRegex(ValueError, 'source selection'):
            builder['bind'](db, {}, {})
