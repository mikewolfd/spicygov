import copy
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
from publication_census import census, census_digest, inputs_fingerprint, load

DIGEST = 'sha256:' + 'a' * 64
PREFIX = 'generations/test/' + 'a' * 64
RULE_PREFIX = 'materialized/rulemaking/snapshots/snapshot_abc'


def documents():
    core = {'format': 'spicy-regs-publication', 'version': 2, 'families': {'test': {
        'artifactDigest': DIGEST, 'prefix': PREFIX, 'tables': {'records.parquet': {
            'rows': 2, 'byteSize': 20, 'sha256': DIGEST, 'columns': [['day', 'DATE']],
        }}}}}
    pointer = {'format_version': 2, 'dataset': 'rulemaking', 'snapshot_id': 'snapshot_abc',
               'manifest_key': RULE_PREFIX + '/manifest.json'}
    manifest = {'format_version': 2, 'dataset': 'rulemaking', 'snapshot_id': 'snapshot_abc', 'artifacts': {
        'records.parquet': {'rows': 9, 'bytes': 99, 'sha256': 'b' * 64,
                            'remote_key': RULE_PREFIX + '/records.parquet', 'visibility': 'public'},
        'derived.parquet': {'rows': 3, 'bytes': 30, 'sha256': 'b' * 64,
                            'remote_key': RULE_PREFIX + '/derived.parquet', 'visibility': 'public'},
        'private.parquet': {'visibility': 'private'},
    }}
    comments = {'format_version': 1, 'source': {}, 'files': {
        'comments.parquet': {'rows': 100, 'bytes': 1000, 'sha256': 'c' * 64, 'etag': 'comments'},
        'comments_index.parquet': {'rows': 3, 'bytes': 100, 'sha256': 'd' * 64, 'etag': 'index'},
        'comments_agency.parquet': {'rows': 100, 'bytes': 1000},
    }}
    return core, pointer, manifest, comments


class PublicationCensusTest(unittest.TestCase):
    def test_main_publication_wins_and_comments_partitions_are_not_counted_twice(self):
        result = census(*documents())
        self.assertEqual(set(result), {'records', 'derived', 'comments', 'comments_index'})
        self.assertEqual(result['records']['family'], 'test')
        self.assertEqual(result['records']['rows'], 2)
        self.assertEqual(result['comments']['dateIndexETag'], 'index')

    def test_unavailable_publication_cannot_silently_drop_its_tables(self):
        core, pointer, manifest, comments = documents()
        files = {'publication.v2.json': core, 'materialized/rulemaking/latest.json': pointer,
                 pointer['manifest_key']: manifest, 'comments-publication.json': comments}
        for key in files:
            def fetcher(path):
                if path == key:
                    raise OSError('unavailable')
                return files[path]
            with self.subTest(publication=key), self.assertRaises(OSError):
                load(fetcher)

    def test_invalid_members_and_mismatched_receipts_fail_before_scanning(self):
        for defect in ('rows', 'bytes', 'duplicate', 'escape', 'snapshot', 'schema'):
            docs = documents()
            table = docs[0]['families']['test']['tables']['records.parquet']
            member = {'key': 'records/part-0.parquet', 'rows': 2, 'byteSize': 20, 'sha256': DIGEST}
            table['members'] = [member]
            if defect == 'rows': member['rows'] = 1
            if defect == 'bytes': member['byteSize'] = 19
            if defect == 'duplicate': table['members'].append(copy.deepcopy(member))
            if defect == 'escape': member['key'] = 'records/../other.parquet'
            if defect == 'snapshot': docs[2]['snapshot_id'] = 'snapshot_other'
            if defect == 'schema': table['columns'].append(['day', 'VARCHAR'])
            with self.subTest(defect=defect), self.assertRaises(ValueError):
                census(*docs)

    def test_census_binding_tracks_schema_parent_generation_and_mutable_export_checksum(self):
        base = census(*documents())
        for table_id, field, value in (
                ('records', 'columns', [['day', 'TIMESTAMP']]),
                ('records', 'artifactDigest', 'sha256:' + 'e' * 64),
                ('records', 'publishedAt', '2026-10-05T12:00:00Z'),
                ('comments', 'checksum', 'f' * 64)):
            changed = copy.deepcopy(base)
            changed[table_id][field] = value
            self.assertNotEqual(census_digest(base), census_digest(changed))

    def test_either_mutable_export_changes_both_paired_input_bindings(self):
        base = census(*documents())
        for key, other in [('comments.parquet', 'comments_index'), ('comments_index.parquet', 'comments')]:
            docs = documents()
            docs[3]['files'][key]['sha256'] = 'e' * 64
            docs[3]['files'][key]['etag'] = 'changed'
            changed = census(*docs)
            self.assertEqual(base[other]['checksum'], changed[other]['checksum'])
            self.assertNotEqual(inputs_fingerprint(base[other]), inputs_fingerprint(changed[other]))
            self.assertNotEqual(census_digest(base), census_digest(changed))

    def test_externalized_member_manifest_resolves_identically_to_legacy_inline_and_deduplicates_fetch(self):
        import hashlib
        import json

        manifest_doc = {
            'format': 'spicy-artifact-members',
            'formatVersion': '1.0',
            'members': [
                {
                    'objectKey': 'records/day=2024/part-000000.parquet',
                    'role': 'table',
                    'sha256': 'sha256:' + '1' * 64,
                    'byteSize': 12,
                    'recordCount': 1,
                },
                {
                    'objectKey': 'records/day=2025/part-000000.parquet',
                    'role': 'table',
                    'sha256': 'sha256:' + '2' * 64,
                    'byteSize': 8,
                    'recordCount': 1,
                },
                {
                    'objectKey': 'second/day=2024/part-000000.parquet',
                    'role': 'table',
                    'sha256': 'sha256:' + '3' * 64,
                    'byteSize': 15,
                    'recordCount': 4,
                },
                {
                    'objectKey': 'etl_receipts.parquet',
                    'role': 'table',
                    'sha256': 'sha256:' + '4' * 64,
                    'byteSize': 99,
                    'recordCount': 2,
                },
            ],
        }
        raw_manifest = json.dumps(manifest_doc, sort_keys=True, separators=(',', ':')).encode('utf-8')
        manifest_ref = {
            'key': 'members.json',
            'sha256': 'sha256:' + hashlib.sha256(raw_manifest).hexdigest(),
            'byteSize': len(raw_manifest),
        }

        inline_docs = documents()
        inline_docs[0]['families']['test']['tables'] = {
            'records.parquet': {
                'rows': 2, 'byteSize': 20, 'columns': [['day', 'DATE']], 'partitionColumns': ['day'],
                'members': [
                    {'key': 'records/day=2024/part-000000.parquet', 'rows': 1, 'byteSize': 12,
                     'sha256': 'sha256:' + '1' * 64, 'partition': {'day': '2024'}},
                    {'key': 'records/day=2025/part-000000.parquet', 'rows': 1, 'byteSize': 8,
                     'sha256': 'sha256:' + '2' * 64, 'partition': {'day': '2025'}},
                ],
            },
            'second.parquet': {
                'rows': 4, 'byteSize': 15, 'columns': [['day', 'DATE']], 'partitionColumns': ['day'],
                'members': [
                    {'key': 'second/day=2024/part-000000.parquet', 'rows': 4, 'byteSize': 15,
                     'sha256': 'sha256:' + '3' * 64, 'partition': {'day': '2024'}},
                ],
            },
        }
        ext_docs = documents()
        ext_docs[0]['families']['test']['tables'] = {
            'records.parquet': {
                'rows': 2, 'byteSize': 20, 'columns': [['day', 'DATE']], 'partitionColumns': ['day'],
                'memberCount': 2, 'memberManifest': manifest_ref,
            },
            'second.parquet': {
                'rows': 4, 'byteSize': 15, 'columns': [['day', 'DATE']], 'partitionColumns': ['day'],
                'memberCount': 1, 'memberManifest': manifest_ref,
            },
        }

        fetches = []
        manifest_remote = PREFIX + '/members.json'

        def fetcher(key):
            fetches.append(key)
            if key == manifest_remote:
                return raw_manifest
            raise KeyError(key)

        inline_res = census(*inline_docs)
        ext_res = census(*ext_docs, fetcher=fetcher)
        self.assertEqual(fetches, [manifest_remote])
        self.assertEqual(census_digest(inline_res), census_digest(ext_res))
        self.assertEqual(len(ext_res['records']['members']), 2)
        self.assertEqual(len(ext_res['second']['members']), 1)

        # Fail closed on tampered digest, size, count, or ambiguous dual declaration.
        for defect in ('sha256', 'byteSize', 'memberCount', 'ambiguous', 'members_plus_sha', 'missing_sha_prefix', 'stray_single_file'):
            bad = copy.deepcopy(ext_docs)
            tbl = bad[0]['families']['test']['tables']['records.parquet']
            bad_fetcher = fetcher
            if defect == 'sha256':
                tbl['memberManifest']['sha256'] = 'sha256:' + '0' * 64
            elif defect == 'byteSize':
                tbl['memberManifest']['byteSize'] += 1
            elif defect == 'memberCount':
                tbl['memberCount'] = 3
            elif defect == 'ambiguous':
                tbl['members'] = inline_docs[0]['families']['test']['tables']['records.parquet']['members']
            elif defect == 'members_plus_sha':
                bad = copy.deepcopy(inline_docs)
                bad[0]['families']['test']['tables']['records.parquet']['sha256'] = DIGEST
            elif defect == 'missing_sha_prefix':
                bad_doc = copy.deepcopy(manifest_doc)
                bad_doc['members'][0]['sha256'] = '1' * 64
                bad_raw = json.dumps(bad_doc, sort_keys=True, separators=(',', ':')).encode('utf-8')
                tbl['memberManifest'] = {
                    'key': 'members.json',
                    'sha256': 'sha256:' + hashlib.sha256(bad_raw).hexdigest(),
                    'byteSize': len(bad_raw),
                }
                bad_fetcher = lambda key, raw=bad_raw: raw if key == manifest_remote else (_ for _ in ()).throw(KeyError(key))
            elif defect == 'stray_single_file':
                bad_doc = copy.deepcopy(manifest_doc)
                bad_doc['members'].append({
                    'objectKey': 'records.parquet',
                    'role': 'table',
                    'sha256': 'sha256:' + '9' * 64,
                    'byteSize': 10,
                    'recordCount': 1,
                })
                bad_raw = json.dumps(bad_doc, sort_keys=True, separators=(',', ':')).encode('utf-8')
                tbl['memberManifest'] = {
                    'key': 'members.json',
                    'sha256': 'sha256:' + hashlib.sha256(bad_raw).hexdigest(),
                    'byteSize': len(bad_raw),
                }
                bad_fetcher = lambda key, raw=bad_raw: raw if key == manifest_remote else (_ for _ in ()).throw(KeyError(key))
            with self.subTest(defect=defect), self.assertRaises(ValueError):
                census(*bad, fetcher=bad_fetcher)

    def test_fetch_bytes_streams_and_aborts_on_overflow(self):
        from unittest import mock
        import io
        from publication_census import fetch_bytes

        class FakeProc:
            def __init__(self, data):
                self.stdout = io.BytesIO(data)
                self.killed = False
                self.args = ['curl']

            def kill(self):
                self.killed = True

            def wait(self):
                return -9 if self.killed else 0

        proc = FakeProc(b'x' * 128)
        with mock.patch('publication_census.subprocess.Popen', return_value=proc):
            with self.assertRaisesRegex(ValueError, 'exceeds byte limit'):
                fetch_bytes('generations/test/' + 'a' * 64 + '/members.json', limit=64)
        self.assertTrue(proc.killed)


if __name__ == '__main__': unittest.main()
