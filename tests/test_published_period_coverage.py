"""Reviewed public fields are measured from the published files alone."""
import hashlib
import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import duckdb

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts'))
import coverage_scan

spec = importlib.util.spec_from_file_location('published_period_build', ROOT/'scripts/build-coverage-maps.py')
builder = importlib.util.module_from_spec(spec); spec.loader.exec_module(builder)

SAMPLES = {
    'law_code_sections': dict(congress='119', session='1', prepared_date='January 23, 2026'),
    'table3_records': dict(congress='119', release_point='119-73', act_date='2025-01-29'),
    'budget_volumes': dict(fiscal_year='2027', date_issued='2026-09-04'),
    'treaties': dict(congress_received='119', congress_considered='119',
                     transmitted_date='2026-09-14T00:00:00Z', in_force_date='2027-01-01'),
}


class PublishedPeriods(unittest.TestCase):
    def test_scorecard_geo_extension_keeps_exact_public_schema_and_recorded_parent_keys(self):
        policy = builder.definitions()['scorecard_member_links']
        columns = policy.get('publishedSchema', policy['schema'])
        self.assertLessEqual({'normalized_state', 'state_status', 'normalized_district',
                              'district_status', 'correction_evidence_json'}, set(dict(columns)))
        self.assertTrue(all(dict(columns)[field] == 'VARCHAR'
                            for field in ('scorecard_id', 'publisher_member_key')))
        self.assertTrue(all(d['kind'] == 'inherited' and d['parent']['mode'] == 'recorded-parent'
                            for d in policy['dimensions']))
        table = dict(kind='generation', family=policy['family'], columns=columns)
        selected = {'scorecard_member_links': policy}
        builder.validate_plan({'scorecard_member_links': table}, selected)
        self.assertEqual(selected['scorecard_member_links']['schema'], columns)
        self.assertNotIn('_nativeProcessing', selected['scorecard_member_links'])
        for changed in (columns + [['unreviewed', 'VARCHAR']],
                        [['scorecard_id', 'INTEGER']] + columns[1:]):
            with self.assertRaisesRegex(ValueError, 'schema needs coverage review'):
                builder.validate_plan({'scorecard_member_links': {**table, 'columns': changed}},
                                      {'scorecard_member_links': policy})

    def test_all_four_measure_unchanged_public_fields_without_readers_or_receipts(self):
        for name, sample in SAMPLES.items():
            with self.subTest(table=name), tempfile.TemporaryDirectory() as folder:
                policy = builder.definitions()[name]
                columns = policy.get('publishedSchema', policy['schema'])
                # Names, types, and reviewed meanings stay unchanged.
                for dimension in policy['dimensions']:
                    for field in dimension['fields']:
                        self.assertEqual(dict(columns)[field], dict(policy['schema'])[field])
                path = Path(folder)/f'{name}.parquet'
                con = duckdb.connect()
                con.execute('CREATE TABLE fixture ('+','.join('"'+field+'" '+kind for field,kind in columns)+')')
                fields = ','.join('"'+field+'"' for field in sample)
                placeholders = ','.join('?' for _ in sample)
                con.execute(f'INSERT INTO fixture ({fields}) VALUES ({placeholders})', list(sample.values()))
                con.execute('INSERT INTO fixture DEFAULT VALUES')
                con.execute('COPY fixture TO ? (FORMAT PARQUET)', [str(path)])
                con.close()
                digest = 'sha256:'+hashlib.sha256(path.read_bytes()).hexdigest()
                table = dict(kind='generation', family=policy['family'], rows=2, columns=columns,
                             artifactDigest='sha256:'+'a'*64, publishedAt='2026-10-29T20:00:00Z',
                             members=[dict(key=name+'.parquet', sha256=digest, rows=2,
                                           byteSize=path.stat().st_size, url=str(path))])
                selected = {name:policy}
                builder.validate_plan({name:table},selected)
                self.assertNotIn('_nativeProcessing',selected[name])
                self.assertNotIn('_additionalNativeProcessing',selected[name])
                with patch.object(coverage_scan, '_connect', side_effect=duckdb.connect):
                    result = coverage_scan.scan_table(name,table,selected[name])
                self.assertEqual(result['rows'],2)
                self.assertNotIn('processingEvidence',result)
                self.assertEqual(result['fingerprint'],builder.binding(table,selected[name])['fingerprint'])
                for dimension in result['dimensions']:
                    self.assertEqual((dimension['placedRows'],dimension['unplacedRows']),(1,1))
                expected_month = {'table3_records':'2025-01','budget_volumes':'2026-09','treaties':'2026-09'}.get(name)
                if expected_month:
                    self.assertTrue(any(d['buckets'].get(expected_month)==1 for d in result['dimensions']))



DEFERRED_SAMPLES = {
    'bill_actions': dict(bill_id='hr1-119', action_date='2026-10-03'),
    'bill_committee_activities': dict(bill_id='hr1-119', activity_date='2026-10-03'),
    'bill_committees': dict(bill_id='hr1-119', chamber='House'),
    'bill_publisher_summaries': dict(bill_id='hr1-119', action_date='2026-10-03'),
    'bill_vote_references': dict(congress='119', chamber='House', session='1', date='2026-10-03'),
    'cbo_feed_items': dict(congress=119, pub_date='2026-10-03'),
    'roll_call_votes': dict(congress='119', chamber='House', session='1', vote_day='2026-10-03'),
    'section_diffs': dict(bill_id='hr1-119', from_version_date='2026-09-03', to_version_date='2026-10-03'),
}


class DeferredPublishedPeriods(unittest.TestCase):
    def test_public_values_and_exact_parent_keys_supply_all_reviewed_dimensions(self):
        from types import SimpleNamespace
        for name, sample in DEFERRED_SAMPLES.items():
            with self.subTest(table=name), tempfile.TemporaryDirectory() as folder:
                policy = builder.definitions()[name]
                columns = policy.get('publishedSchema', policy['schema'])
                path, parent_path = Path(folder)/'child.parquet', Path(folder)/'parent.parquet'
                with duckdb.connect() as con:
                    con.execute('CREATE TABLE fixture ('+','.join('"'+field+'" '+kind for field,kind in columns)+')')
                    con.execute('INSERT INTO fixture ('+','.join('"'+field+'"' for field in sample)+') VALUES ('+
                                ','.join('?' for _ in sample)+')', list(sample.values()))
                    con.execute('INSERT INTO fixture DEFAULT VALUES')
                    con.execute('COPY fixture TO ? (FORMAT PARQUET)', [str(path)])
                    con.execute("COPY (SELECT 'hr1-119' AS bill_id,'119' AS congress) TO ? (FORMAT PARQUET)", [str(parent_path)])
                digest = 'sha256:'+hashlib.sha256(path.read_bytes()).hexdigest()
                table = dict(kind='generation', family=policy['family'], rows=2, columns=columns,
                             artifactDigest='sha256:'+'a'*64, publishedAt='2026-10-31T00:00:00Z',
                             members=[dict(key=name+'.parquet', sha256=digest, rows=2,
                                           byteSize=path.stat().st_size, url=str(path))])
                parent = dict(family=policy['family'], artifactDigest=table['artifactDigest'],
                              tableId='congress_bills', recordUrl='https://example.test/exact/artifact.json',
                              members=[], rows=1, urls=[str(parent_path)])
                def selected_parent(child_id, child, relation):
                    self.assertEqual((child_id, relation['mode'], relation['table'], relation['keys']),
                                     (name, 'same-generation', 'congress_bills', [['bill_id','bill_id']]))
                    self.assertEqual(child['artifactDigest'], parent['artifactDigest'])
                    return parent
                with (patch.object(coverage_scan, 'CoverageInputs', return_value=SimpleNamespace(parent=selected_parent)),
                      patch.object(coverage_scan, '_connect', side_effect=duckdb.connect)):
                    selected = {name:policy}
                    builder.validate_plan({name:table}, selected)
                    result = coverage_scan.scan_table(name, table, selected[name])
                self.assertNotIn('processingEvidence', result)
                for definition, dimension in zip(policy['dimensions'], result['dimensions']):
                    self.assertEqual((dimension['placedRows'], dimension['unplacedRows']), (1,1))
                    if definition['kind'] == 'inherited':
                        self.assertEqual(dimension['buckets'], {'["119"]':1})
                        self.assertEqual((dimension['matchedRows'], dimension['unmatchedRows']), (1,1))
                        self.assertEqual(dimension['parent']['artifactDigest'], table['artifactDigest'])
                    elif definition['kind'] == 'date':
                        expected = '2026-09' if definition['fields'] == ['from_version_date'] else '2026-10'
                        self.assertEqual(dimension['buckets'], {expected:1})
                changed = {**table, 'columns': columns + [['unreviewed','VARCHAR']]}
                with self.assertRaisesRegex(ValueError, 'schema needs coverage review'):
                    builder.validate_plan({name:changed}, {name:policy})


class PublishedOnlyRoute(unittest.TestCase):
    def test_policy_is_the_published_schema_or_its_reviewed_alias_and_nothing_else(self):
        policy = {'schema': [['old', 'VARCHAR']], 'dimensions': []}
        self.assertIs(builder.published_policy('t', {'columns': policy['schema']}, policy), policy)
        # Rulemaking snapshots carry no census schema; the scan checks every member footer.
        self.assertIs(builder.published_policy('t', {'columns': None}, policy), policy)
        aliased = {**policy, 'publishedSchema': [['new', 'BIGINT']]}
        self.assertEqual(builder.published_policy('t', {'columns': [['new', 'BIGINT']]}, aliased)['schema'], [['new', 'BIGINT']])
        for changed, chosen in (([['new', 'VARCHAR']], policy), ([['new', 'VARCHAR']], aliased)):
            with self.assertRaisesRegex(ValueError, 'Published schema needs coverage review'):
                builder.published_policy('t', {'columns': changed}, chosen)

    def test_every_reviewed_definition_validates_against_its_own_schema(self):
        # A re-pointed schema must still carry every field its unchanged rules read.
        from coverage_dimensions import validate_definition
        for id, policy in builder.definitions().items():
            with self.subTest(table=id):
                validate_definition(policy, policy.get('publishedSchema', policy['schema']))

    def test_receipt_based_dimensions_refuse_instead_of_reading_receipts(self):
        import regulation_coverage
        policy = builder.definitions()['usaspending_recipients']
        dim = next(d for d in policy['dimensions'] if d.get('special') == 'government-receipt-observation-dates')
        with self.assertRaisesRegex(ValueError, 'Receipt-based coverage dimension retired'):
            regulation_coverage.scan_special(None, 'usaspending_recipients', {}, dim, None)
        with self.assertRaisesRegex(ValueError, 'Receipt-based coverage dimension retired'):
            regulation_coverage.scan_special(
                None, 'gao_reports', {}, {'id': 'retained-origins', 'special': 'government-receipt-origins'}, None
            )

    def test_gao_origins_and_new_published_definitions_measure_public_columns(self):
        import duckdb, json, pathlib, tempfile
        import coverage_scan
        root = pathlib.Path(__file__).resolve().parents[1]
        defs = builder.definitions()
        expected_new = {
            'committee_directory_entries', 'committee_report_cbo_letters',
            'house_disbursements', 'house_disbursements_summary',
            'lobbying_affiliated_organizations', 'lobbying_clients',
            'lobbying_conviction_disclosures', 'lobbying_foreign_entities',
            'lobbying_registrants', 'treasury_statement_classification_cells',
        }
        self.assertTrue(expected_new <= set(defs))
        legacy_raw_probe = {'scorecard_item_links', 'scorecard_member_links'}
        for review_name in ('congress.json', 'regulation.json', 'fec.json'):
            review_doc = json.loads((root / 'content/coverage-reviews' / review_name).read_text())
            if review_name == 'regulation.json':
                self.assertNotIn('assignedFamilies', review_doc)
            for entry in review_doc['tables']:
                tid = entry['tableId']
                self.assertEqual(defs[tid]['schema'], entry['schema'], tid)
                if tid in legacy_raw_probe:
                    continue
                for member in (entry.get('publication') or {}).get('members') or []:
                    if 'columns' in member:
                        self.assertEqual(defs[tid]['schema'], member['columns'], tid)

        for table_id in ('gao_reports', 'gao_decisions'):
            policy = defs[table_id]
            dim = next(d for d in policy['dimensions'] if d['id'] == 'retained-origins')
            self.assertEqual(dim['fields'], ['source'])
            self.assertNotIn('special', dim)
            with tempfile.TemporaryDirectory() as folder:
                path = pathlib.Path(folder) / f'{table_id}.parquet'
                cols = ', '.join(f'"{name}" {dtype}' for name, dtype in policy['schema'])
                with duckdb.connect() as conn:
                    conn.execute(f'CREATE TABLE t ({cols})')
                    conn.execute("INSERT INTO t (source) VALUES ('search'), ('search'), ('archive'), (NULL)")
                    conn.execute('COPY t TO ? (FORMAT PARQUET)', [str(path)])
                raw = path.read_bytes()
                table = {
                    'family': 'gao-reports',
                    'kind': 'generation',
                    'columns': policy['schema'],
                    'rows': 4,
                    'publishedAt': '2026-11-11T00:00:00Z',
                    'members': [{'key': path.name, 'url': str(path), 'rows': 4, 'byteSize': len(raw)}],
                    '_coverageAsOfMonth': '2026-11',
                }
                result = coverage_scan.scan_table(table_id, table, policy)
                origins = next(d for d in result['dimensions'] if d['id'] == 'retained-origins')
                self.assertEqual(origins['buckets'], {'["archive"]': 1, '["search"]': 2})
                self.assertEqual((origins['placedRows'], origins['unplacedRows']), (3, 1))

        with tempfile.TemporaryDirectory() as folder:
            folder_path = pathlib.Path(folder)
            # Verify lobbying_clients flags pre-1900 zero-date sentinels via source-date-literals
            lc_policy = defs['lobbying_clients']
            lc_path = folder_path / 'lobbying_clients.parquet'
            lc_cols = ', '.join(f'"{name}" {dtype}' for name, dtype in lc_policy['schema'])
            with duckdb.connect() as conn:
                conn.execute(f'CREATE TABLE lc ({lc_cols})')
                conn.execute("INSERT INTO lc (effective_date, url) VALUES (DATE '1899-12-30', 'https://x'), (DATE '2025-03-15', 'https://y'), (NULL, NULL)")
                conn.execute('COPY lc TO ? (FORMAT PARQUET)', [str(lc_path)])
            lc_res = coverage_scan.scan_table('lobbying_clients', {
                'family': 'lobbying-filings', 'kind': 'generation', 'columns': lc_policy['schema'], 'rows': 3,
                'publishedAt': '2026-11-11T00:00:00Z', '_coverageAsOfMonth': '2026-11',
                'members': [{'key': lc_path.name, 'url': str(lc_path), 'rows': 3, 'byteSize': lc_path.stat().st_size}],
            }, lc_policy)
            lc_dim = lc_res['dimensions'][0]
            self.assertEqual(lc_dim['anomalies']['sourceLiteralReviewBuckets'], {'1899-12': 1})
            self.assertEqual((lc_dim['placedRows'], lc_dim['unplacedRows']), (2, 1))

            # Verify committee_report_cbo_letters inherits congress & date_issued from committee_reports
            cbo_policy = defs['committee_report_cbo_letters']
            cr_policy = defs['committee_reports']
            cbo_path = folder_path / 'committee_report_cbo_letters.parquet'
            cr_path = folder_path / 'committee_reports.parquet'
            with duckdb.connect() as conn:
                conn.execute('CREATE TABLE cbo (' + ', '.join(f'"{n}" {t}' for n, t in cbo_policy['schema']) + ')')
                conn.execute("INSERT INTO cbo (package_id, part_id, last_modified, letter_date) VALUES ('CRPT-119hrpt1', '1', '2026-10-29T12:00:00Z', NULL), ('CRPT-108hrpt2', '1', '2003-06-01T12:00:00Z', '2003-05-22')")
                conn.execute('COPY cbo TO ? (FORMAT PARQUET)', [str(cbo_path)])
                conn.execute('CREATE TABLE cr (' + ', '.join(f'"{n}" {t}' for n, t in cr_policy['schema']) + ')')
                conn.execute("INSERT INTO cr (package_id, part_id, last_modified, congress, date_issued) VALUES ('CRPT-119hrpt1', '1', '2026-10-29T12:00:00Z', 119, '2026-10-29'), ('CRPT-119hrpt1', '1', '2026-11-01T12:00:00Z', 119, '2026-10-29'), ('CRPT-108hrpt2', '1', '2003-06-01T12:00:00Z', 108, '2003-06-01')")
                conn.execute('COPY cr TO ? (FORMAT PARQUET)', [str(cr_path)])

            class LocalParentInputs:
                def parent(self, child_id, child, relation):
                    return {
                        'family': 'committee-reports', 'artifactDigest': 'sha256:' + 'a' * 64,
                        'tableId': relation['table'], 'recordUrl': 'local://artifact.json',
                        'members': [{'key': cr_path.name, 'rows': 3, 'byteSize': cr_path.stat().st_size}],
                        'urls': [str(cr_path)], 'rows': 3,
                    }

            with duckdb.connect() as conn:
                measured = coverage_scan._measure(
                    conn, 'committee_report_cbo_letters',
                    {'family': 'committee-reports', 'rows': 2, 'members': [{'url': str(cbo_path), 'rows': 2}], '_coverageAsOfMonth': '2026-11'},
                    [str(cbo_path)], cbo_policy, LocalParentInputs(),
                )
                cbo_dims = {d['id']: d for d in measured}
            self.assertEqual(cbo_dims['inherited-committee-reports-congress']['buckets'], {'["108"]': 1, '["119"]': 1})
            self.assertEqual(cbo_dims['inherited-committee-reports-date-issued']['placedRows'], 2)
            self.assertEqual((cbo_dims['letter-dates']['placedRows'], cbo_dims['letter-dates']['unplacedRows']), (1, 1))

    def test_house_disbursement_pages_definitions_measure_pdf_pages_and_rows(self):
        import duckdb, pathlib, tempfile
        import coverage_scan
        defs = builder.definitions()
        for tid in ('house_disbursement_pdf_pages', 'house_disbursement_pdf_rows'):
            self.assertIn(tid, defs)
            self.assertEqual(defs[tid]['family'], 'house-disbursement-pages')
            self.assertIn('sha256:f14a07f4c922043e47532d70a5a79378c2f36e4412a4eeb1e387fc3ba312a5da', defs[tid]['note'])
            self.assertIn('house_disbursements', defs[tid]['note'])
            self.assertIn('72,525', defs[tid]['note'])
            self.assertIn('2,491', defs[tid]['note'])
            self.assertIn('52', defs[tid]['note'])

        with tempfile.TemporaryDirectory() as folder:
            folder_path = pathlib.Path(folder)
            pages_policy = defs['house_disbursement_pdf_pages']
            pages_path = folder_path / 'house_disbursement_pdf_pages.parquet'
            pages_cols = ', '.join(f'"{n}" {t}' for n, t in pages_policy['schema'])
            with duckdb.connect() as conn:
                conn.execute(f'CREATE TABLE p ({pages_cols})')
                conn.execute(
                    "INSERT INTO p (report_period_start, report_period_end, page_status, reading_method) VALUES "
                    "(DATE '2009-07-01', DATE '2009-09-30', 'ledger_read', 'native_pdf'), "
                    "(DATE '2012-01-01', DATE '2012-03-31', 'non_ledger_content_pending', 'native_pdf'), "
                    "(DATE '2015-10-01', DATE '2015-12-31', 'image_content_pending', 'native_pdf')"
                )
                conn.execute('COPY p TO ? (FORMAT PARQUET)', [str(pages_path)])
            pages_table = {
                'family': 'house-disbursement-pages', 'kind': 'generation',
                'columns': pages_policy['schema'], 'rows': 3,
                'publishedAt': '2026-11-25T13:04:42Z', '_coverageAsOfMonth': '2026-11',
                'members': [{'key': pages_path.name, 'url': str(pages_path), 'rows': 3, 'byteSize': pages_path.stat().st_size}],
            }
            builder.validate_plan({'house_disbursement_pdf_pages': pages_table}, {'house_disbursement_pdf_pages': dict(pages_policy)})
            pages_res = coverage_scan.scan_table('house_disbursement_pdf_pages', pages_table, pages_policy)
            pages_dims = {d['id']: d for d in pages_res['dimensions']}
            self.assertEqual((pages_dims['report-periods']['placedRows'], pages_dims['report-periods']['unplacedRows']), (3, 0))
            self.assertEqual(pages_dims['page-status']['buckets'], {
                '["image_content_pending"]': 1, '["ledger_read"]': 1, '["non_ledger_content_pending"]': 1,
            })
            self.assertEqual(pages_dims['reading-method']['buckets'], {'["native_pdf"]': 3})

            rows_policy = defs['house_disbursement_pdf_rows']
            rows_path = folder_path / 'house_disbursement_pdf_rows.parquet'
            rows_cols = ', '.join(f'"{n}" {t}' for n, t in rows_policy['schema'])
            with duckdb.connect() as conn:
                conn.execute(f'CREATE TABLE r ({rows_cols})')
                conn.execute(
                    "INSERT INTO r (report_period_start, report_period_end, transaction_date, row_kind) VALUES "
                    "(DATE '2009-07-01', DATE '2009-09-30', DATE '2009-08-15', 'transaction'), "
                    "(DATE '2015-10-01', DATE '2015-12-31', NULL, 'subtotal')"
                )
                conn.execute('COPY r TO ? (FORMAT PARQUET)', [str(rows_path)])
            rows_table = {
                'family': 'house-disbursement-pages', 'kind': 'generation',
                'columns': rows_policy['schema'], 'rows': 2,
                'publishedAt': '2026-11-25T13:04:42Z', '_coverageAsOfMonth': '2026-11',
                'members': [{'key': rows_path.name, 'url': str(rows_path), 'rows': 2, 'byteSize': rows_path.stat().st_size}],
            }
            builder.validate_plan({'house_disbursement_pdf_rows': rows_table}, {'house_disbursement_pdf_rows': dict(rows_policy)})
            rows_res = coverage_scan.scan_table('house_disbursement_pdf_rows', rows_table, rows_policy)
            rows_dims = {d['id']: d for d in rows_res['dimensions']}
            self.assertEqual((rows_dims['report-periods']['placedRows'], rows_dims['report-periods']['unplacedRows']), (2, 0))
            self.assertEqual(rows_dims['transaction-dates']['buckets'], {'2009-08': 1})
            self.assertEqual((rows_dims['transaction-dates']['placedRows'], rows_dims['transaction-dates']['unplacedRows']), (1, 1))
            self.assertEqual(rows_dims['row-kind']['buckets'], {'["subtotal"]': 1, '["transaction"]': 1})

    def test_courtlistener_bankruptcy_dockets_definition_and_source_date_literals(self):
        import duckdb, pathlib, tempfile
        import coverage_scan
        defs = builder.definitions()
        self.assertIn('courtlistener_bankruptcy_dockets', defs)
        policy = defs['courtlistener_bankruptcy_dockets']
        self.assertEqual(policy['family'], 'courtlistener-bankruptcy-dockets')
        self.assertEqual(len(policy['schema']), 20)
        self.assertIn("court_id LIKE '%b'", policy['note'])
        self.assertIn('65,365', policy['note'])

        with tempfile.TemporaryDirectory() as folder:
            path = pathlib.Path(folder) / 'courtlistener_bankruptcy_dockets.parquet'
            cols = ', '.join(f'"{n}" {t}' for n, t in policy['schema'])
            with duckdb.connect() as conn:
                conn.execute(f'CREATE TABLE b ({cols})')
                conn.execute(
                    "INSERT INTO b (cl_docket_id, court_id, docket_number, docket_number_core, pacer_case_id, "
                    "case_name, case_name_short, case_name_full, date_filed, date_terminated, "
                    "assigned_to_id, assigned_to_str, referred_to_id, referred_to_str, blocked, date_blocked, "
                    "date_created, date_modified, dump_date, source_sha256) VALUES "
                    "('1', 'flmb', '18-001', '18001', '101', 'A', '', '', DATE '2018-04-12', DATE '2019-06-01', "
                    "'5016', 'Judge A', NULL, '', TRUE, DATE '2018-05-01', "
                    "TIMESTAMPTZ '2018-04-13 00:00:00+00', TIMESTAMPTZ '2019-06-02 00:00:00+00', '2022-09-19', 'sha256:abc'), "
                    "('2', 'mspb', NULL, '', 'null', 'B', '', '', DATE '2079-11-23', DATE '0205-02-25', "
                    "NULL, '', NULL, '', FALSE, NULL, "
                    "TIMESTAMPTZ '2019-01-01 00:00:00+00', TIMESTAMPTZ '2019-01-02 00:00:00+00', '2022-09-19', 'sha256:abc'), "
                    "('3', 'neb', '', '', 'undefined', 'C', '', '', NULL, NULL, "
                    "NULL, '', NULL, '', TRUE, DATE '2022-09-19', "
                    "TIMESTAMPTZ '2022-09-19 00:00:00+00', TIMESTAMPTZ '2022-09-19 00:00:00+00', '2022-09-19', 'sha256:abc')"
                )
                conn.execute('COPY b TO ? (FORMAT PARQUET)', [str(path)])
            table = {
                'family': 'courtlistener-bankruptcy-dockets', 'kind': 'generation',
                'columns': policy['schema'], 'rows': 3,
                'publishedAt': '2026-11-28T09:33:28Z', '_coverageAsOfMonth': '2026-11',
                'members': [{'key': path.name, 'url': str(path), 'rows': 3, 'byteSize': path.stat().st_size}],
            }
            builder.validate_plan({'courtlistener_bankruptcy_dockets': table}, {'courtlistener_bankruptcy_dockets': dict(policy)})
            res = coverage_scan.scan_table('courtlistener_bankruptcy_dockets', table, policy)
            dims = {d['id']: d for d in res['dimensions']}
            self.assertEqual((dims['docket-filing-dates']['placedRows'], dims['docket-filing-dates']['unplacedRows']), (2, 1))
            self.assertEqual(dims['docket-filing-dates']['anomalies']['sourceLiteralReviewBuckets'], {'2079-11': 1})
            self.assertEqual(dims['docket-filing-dates']['anomalies']['reviewYearBounds'], [1900, 2022])
            self.assertEqual((dims['docket-termination-dates']['placedRows'], dims['docket-termination-dates']['unplacedRows']), (2, 1))
            self.assertEqual(dims['docket-termination-dates']['anomalies']['sourceLiteralReviewBuckets'], {'0205-02': 1})
            self.assertEqual(dims['docket-blocked-dates']['buckets'], {'2018-05': 1, '2022-09': 1})
            self.assertEqual(dims['courtlistener-bulk-editions']['buckets'], {'["2022-09-19"]': 3})
            # Schema drift refusal
            drifted = {**table, 'columns': policy['schema'][:-1]}
            with self.assertRaises(ValueError):
                builder.validate_plan({'courtlistener_bankruptcy_dockets': drifted}, {'courtlistener_bankruptcy_dockets': dict(policy)})

    def test_pending_opinion_text_and_disclosure_transaction_policies_do_not_create_publications(self):
        import json
        from pathlib import Path

        root = Path(__file__).resolve().parents[1]
        definitions = builder.definitions()
        review = json.loads((root / 'content/coverage-reviews/regulation.json').read_text())
        self.assertEqual(review['tableCount'], len(review['tables']))
        reviews = {value['tableId']: value for value in review['tables']}
        published = json.loads((root / 'public/coverage-maps.v1.json').read_text())['tables']

        court = definitions['court_opinion_texts']
        self.assertEqual(court['family'], 'court-opinion-texts')
        self.assertEqual({tuple(d['fields']) for d in court['dimensions']}, {('dump_date',), ('text_source',)})
        self.assertEqual(len(court['schema']), 11)
        self.assertNotIn('date_filed', {name for name, _ in court['schema']})

        tx = definitions['executive_disclosure_transactions']
        self.assertEqual(len(tx['schema']), 27)
        self.assertEqual(dict(tx['schema'])['transaction_date'], 'DATE')
        inherit = next(d for d in tx['dimensions'] if d['kind'] == 'inherited')
        self.assertEqual(inherit['parent'], {
            'table': 'executive_disclosure_filings',
            'mode': 'same-generation',
            'keys': [['filing_id', 'filing_id']],
        })
        for name in ('court_opinion_texts', 'executive_disclosure_transactions'):
            self.assertEqual(reviews[name]['schema'], definitions[name]['schema'])
            self.assertNotIn('publishedAt', reviews[name]['evidence'])
            self.assertNotIn(name, published)
        for name in ('executive_disclosure_filings', 'executive_disclosure_facts', 'executive_disclosure_pages'):
            policy = definitions[name]
            self.assertEqual(builder.published_policy(name, {'columns': policy['schema']}, policy)['schema'],
                             policy['schema'])
            self.assertEqual(builder.published_policy(name, {'columns': policy['publishedSchema']}, policy)['schema'],
                             policy['publishedSchema'])


if __name__ == '__main__':
    unittest.main()
