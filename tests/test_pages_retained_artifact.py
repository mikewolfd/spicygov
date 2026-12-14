"""Tiny inert control fixtures only; no live/native/dist sources or network."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('pages', ROOT / 'scripts/pages-retained-artifact.py')
pages = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pages)

class Response(io.BytesIO):
    def __init__(self, status=200, headers=None, body=b'ok'):
        super().__init__(body)
        self.status = status
        self.headers = {'Content-Length': '2'} if headers is None else headers


class Compatibility(unittest.TestCase):
    def attempt(self, status=200, headers=None, body=b'ok'):
        sha = hashlib.sha256(b'ok').hexdigest()
        item = {
            'filename': 'members.json',
            'bytes': 2,
            'sha256': sha,
            'url': pages.BASE + sha + '/members.json',
        }

        def build(*handlers):
            self.assertEqual(handlers[0].proxies, {})
            self.assertIsInstance(handlers[1], pages.NoRedirect)

            class Opener:
                def open(opener, request, timeout):
                    self.assertEqual(request.get_header('User-agent'), 'SpicyGov-RetainedArtifact/1.0')
                    self.assertEqual(request.get_header('Accept-encoding'), 'identity')
                    self.assertEqual(request.full_url, item['url'])
                    self.assertEqual(timeout, 30)
                    return Response(status, headers, body)

            return Opener()

        with tempfile.TemporaryDirectory() as directory:
            with patch.object(pages.urllib.request, 'build_opener', side_effect=build):
                pages.download(item, Path(directory) / 'members.json')

    def test_compatible_headers_preserve_verified_fetch(self):
        self.attempt()

    def test_non200_refused(self):
        with self.assertRaisesRegex(ValueError, 'framing'):
            self.attempt(status=403)

    def test_encoding_refused(self):
        with self.assertRaisesRegex(ValueError, 'framing'):
            self.attempt(headers={'Content-Length': '2', 'Content-Encoding': 'gzip'})

    def test_length_refused(self):
        with self.assertRaisesRegex(ValueError, 'framing'):
            self.attempt(headers={'Content-Length': '3'})

    def test_hash_refused(self):
        with self.assertRaises(ValueError):
            self.attempt(body=b'no')


class Controls(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name).resolve()
        self.members = {'index.html': {'bytes': 2, 'sha256': hashlib.sha256(b'ok').hexdigest()}}
    def tearDown(self):
        self.temp.cleanup()
    def tar(self, kind='regular', extra=False):
        path = self.path / 'artifact.tar'
        with tarfile.open(path, 'w') as archive:
            item = tarfile.TarInfo('index.html')
            item.size = 2
            if kind == 'link':
                item.type = tarfile.SYMTYPE
                item.linkname = '/secret'
                archive.addfile(item)
            else:
                archive.addfile(item, io.BytesIO(b'ok' if kind == 'regular' else b'no'))
            if extra:
                item = tarfile.TarInfo('private.txt')
                item.size = 1
                archive.addfile(item, io.BytesIO(b'x'))
        return path
    def test_exact_tar(self):
        pages.verify_tar(self.tar(), self.members)
    def test_link_refused(self):
        with self.assertRaises(ValueError):
            pages.verify_tar(self.tar('link'), self.members)
    def test_extra_refused(self):
        with self.assertRaises(ValueError):
            pages.verify_tar(self.tar(extra=True), self.members)
    def test_wrong_bytes_refused(self):
        with self.assertRaises(ValueError):
            pages.verify_tar(self.tar('bad'), self.members)
    def test_missing_refused(self):
        with self.assertRaises(ValueError):
            pages.verify_tar(self.tar(), {**self.members, 'missing': {'bytes': 0, 'sha256': hashlib.sha256(b'').hexdigest()}})
    def test_path_traversal_refused(self):
        for value in ['../secret', '/secret', 'a//b', './a', 'a/../b', 'a\\b']:
            with self.assertRaises(ValueError):
                pages.name(value)
    def test_duplicate_map_refused(self):
        path = self.path / 'map.json'
        raw = json.dumps([dict(path='index.html', **self.members['index.html'])] * 2).encode()
        path.write_bytes(raw)
        with self.assertRaises(ValueError):
            pages.read_map(path, hashlib.sha256(raw).hexdigest())
    def test_private_stat_fields_do_not_escape_logical_map(self):
        path = self.path / 'map.json'
        raw = json.dumps([dict(path='index.html', stat=[1,2,3], **self.members['index.html'])]).encode()
        path.write_bytes(raw)
        logical = pages.read_map(path, hashlib.sha256(raw).hexdigest())
        self.assertEqual(logical, self.members)
        self.assertEqual(set(logical['index.html']), {'bytes', 'sha256'})
    def test_tiny_package_then_full_tar_verification(self):
        root = self.path / 'site'
        root.mkdir()
        (root / 'index.html').write_bytes(b'ok')
        out = self.path / 'out.tar.gz'
        result = pages.package(root, self.members, out)
        self.assertEqual(result['sha256'], hashlib.sha256(out.read_bytes()).hexdigest())
        pages.verify_tar(out, self.members, compressed=True)
    def test_extra_dist_refused_before_container(self):
        root = self.path / 'site'
        root.mkdir()
        (root / 'index.html').write_bytes(b'ok')
        (root / 'secret').write_bytes(b'x')
        out = self.path / 'out.tar.gz'
        with self.assertRaises(ValueError):
            pages.package(root, self.members, out)
        self.assertFalse(out.exists())
    def test_held_binding_refuses_network(self):
        path = self.path / 'held.json'
        path.write_text(json.dumps({'upload_authorized': False, 'expires_at': '2030-01-01T00:00:00+00:00'}))
        with patch.object(pages, 'api', side_effect=AssertionError('network called')):
            with self.assertRaises(ValueError):
                pages.preflight(path, 'forward', 7, 'a'*64, self.path, self.path / 'map', self.path / 'receipt')
    def test_redirect_refused(self):
        with self.assertRaises(ValueError):
            pages.NoRedirect().redirect_request(None, None, None, None, None, None)
    def test_expansion_limit(self):
        with patch.object(pages, 'MAX_TAR', 1):
            with self.assertRaises(ValueError):
                pages.copy_bounded(io.BytesIO(b'ok'), io.BytesIO())
    def test_nonzero_tar_trailer_refused(self):
        path = self.tar()
        with path.open('ab') as stream:
            stream.write(b'hidden')
        with self.assertRaises(ValueError):
            pages.verify_tar(path, self.members)
    def test_nonzero_gzip_tar_trailer_refused(self):
        import gzip
        raw = self.tar().read_bytes() + b'hidden'
        path = self.path / 'container.gz'
        path.write_bytes(gzip.compress(raw))
        with self.assertRaises(ValueError):
            pages.verify_tar(path, self.members, compressed=True)
    def test_exact_single_html_addition_only(self):
        self.assertTrue(pages.live_body(io.BytesIO(b'okKNOWN'), 'index.html', self.members['index.html'], b'KNOWN'))
        for raw in (b'okUNKNOWN', b'okKNOWNKNOWN', b'noKNOWN'):
            with self.assertRaises(ValueError):
                pages.live_body(io.BytesIO(raw), 'index.html', self.members['index.html'], b'KNOWN')
        with self.assertRaises(ValueError):
            pages.live_body(io.BytesIO(b'okKNOWN'), 'other.json', self.members['index.html'], b'KNOWN')
    def test_live_routes_include_named_atlas_html_files(self):
        from unittest.mock import MagicMock
        routes = {
            'atlas/index.html': '/atlas/',
            'atlas/agencies.html': '/atlas/agencies.html',
            'atlas/release.html': '/atlas/release.html',
            'search/index.html': '/search/',
            'topics/index.html': '/topics/',
        }
        connection = MagicMock()
        connection.getresponse.side_effect = [Response() for _ in routes]
        members = dict.fromkeys(routes, self.members['index.html'])
        with patch.object(pages.http.client, 'HTTPSConnection', return_value=connection):
            self.assertEqual(pages.live_members(members, None), [])
        self.assertEqual([call.args[1] for call in connection.request.call_args_list], list(routes.values()))
    def test_live_reads_reuse_connection_and_retry_transport_only(self):
        from unittest.mock import MagicMock
        first, second = MagicMock(), MagicMock()
        first.getresponse.side_effect = TimeoutError('transient handshake failure')
        second.getresponse.side_effect = [Response(), Response()]
        members = {**self.members, 'file.json': self.members['index.html']}
        with patch.object(pages.http.client, 'HTTPSConnection', side_effect=[first, second]) as connect, patch.object(pages.time, 'sleep'):
            self.assertEqual(pages.live_members(members, None), [])
            self.assertEqual(connect.call_count, 2)
            self.assertEqual(second.request.call_count, 2)
        first.close.assert_called_once()
        second.close.assert_called_once()
        bad = MagicMock()
        bad.getresponse.return_value = Response(body=b'no')
        with patch.object(pages.http.client, 'HTTPSConnection', return_value=bad) as connect:
            with self.assertRaisesRegex(ValueError, 'index.html: Body identity'):
                pages.live_members(self.members, None)
            self.assertEqual(connect.call_count, 1)
            self.assertEqual(bad.request.call_count, 1)
    def test_live_retries_temporary_http_and_respects_access_refusal(self):
        from unittest.mock import MagicMock
        first, second = MagicMock(), MagicMock()
        first.getresponse.return_value = Response(status=429, headers={'Retry-After':'2'})
        second.getresponse.return_value = Response()
        with patch.object(pages.http.client, 'HTTPSConnection', side_effect=[first, second]), patch.object(pages.time, 'sleep') as sleep:
            self.assertEqual(pages.live_members(self.members, None), [])
            sleep.assert_called_once_with(2)
        denied = MagicMock()
        denied.getresponse.return_value = Response(status=403)
        with patch.object(pages.http.client, 'HTTPSConnection', return_value=denied), patch.object(pages.time, 'sleep') as sleep:
            with self.assertRaisesRegex(ValueError, 'HTTP 403'):
                pages.live_members(self.members, None)
            sleep.assert_not_called()
    def test_whole_operation_deadline_is_not_retried(self):
        from unittest.mock import MagicMock
        connection = MagicMock()
        connection.request.side_effect = pages.OperationDeadline('Whole operation deadline')
        with patch.object(pages.http.client, 'HTTPSConnection', return_value=connection), patch.object(pages.time, 'sleep') as sleep:
            with self.assertRaises(pages.OperationDeadline):
                pages.live_members(self.members, None)
            self.assertEqual(connection.request.call_count, 1)
            sleep.assert_not_called()
        connection.close.assert_called_once()
    def same_run_fixture(self):
        directory = self.path / 'download'
        directory.mkdir()
        self.tar().rename(directory / 'artifact.tar')
        map_path = self.path / 'members.json'
        raw = json.dumps(self.members).encode()
        map_path.write_bytes(raw)
        expected = {'generic_id': 1, 'sha': 'failed-control', 'state': 'failure',
                    'pages_id': 'prior-success-id', 'pages_status': 'succeed'}
        binding = {'upload_authorized': True, 'deployment_authorized': True,
                   'exclusive_writers_confirmed': True, 'deployment_role': 'forward',
                   'expires_at': '2030-01-01T00:00:00+00:00', 'expected_current': expected,
                   'roles': {'forward': {'map': {'sha256': pages.sha(raw)}}}}
        path = self.path / 'binding.json'
        path.write_text(json.dumps(binding))
        artifact = {'id': 7, 'name': 'github-pages-forward-2', 'digest': 'sha256:'+'a'*64,
                    'size_in_bytes': 9, 'expired': False, 'expires_at': '2030-01-01T00:00:00Z',
                    'workflow_run': {'id': 99, 'head_sha': 'this-control'}}
        return path, directory, map_path, artifact

    def run_preflight(self, fixture, responses):
        path, directory, map_path, _ = fixture
        with patch.dict('os.environ', GITHUB_RUN_ID='99', GITHUB_RUN_ATTEMPT='2', GITHUB_SHA='this-control'):
            with patch.object(pages, 'api', side_effect=responses) as api:
                pages.preflight(path, 'forward', 7, 'a'*64, directory, map_path, self.path / 'receipt.json')
                return api.call_args_list

    def test_same_run_full_tar_and_distinct_failed_generic_prior_pages(self):
        fixture = self.same_run_fixture()
        calls = self.run_preflight(fixture, [fixture[3],
            [{'id': 2, 'sha': 'this-control'}, {'id': 1, 'sha': 'failed-control'}],
            [{'state': 'in_progress', 'log_url': 'https://github.com/mikewolfd/spicygov/actions/runs/99/job/1'}],
            [{'state': 'failure', 'log_url': 'https://github.com/mikewolfd/spicygov/actions/runs/98/job/2'}],
            {'status': 'succeed'}])
        receipt = json.loads((self.path / 'receipt.json').read_text())
        self.assertEqual(receipt['artifact']['id'], 7)
        self.assertEqual(receipt['verified_members'], 1)
        self.assertEqual(receipt['expected_current']['state'], 'failure')
        self.assertEqual(receipt['state'], 'same-run-artifact-and-current-state-verified')
        self.assertTrue(all(call.args[0] == 'GET' for call in calls))
        self.assertEqual(calls[-1].args[1], 'pages/deployments/prior-success-id')

    def test_old_run_or_wrong_head_digest_role_expiry_refused(self):
        fixture = self.same_run_fixture()
        for key, bad in [('workflow_run', {'id': 98, 'head_sha': 'this-control'}),
                         ('workflow_run', {'id': 99, 'head_sha': 'other'}),
                         ('digest', 'sha256:'+'b'*64), ('name', 'github-pages-prior-2'),
                         ('name', 'github-pages-forward-1'),
                         ('expired', True), ('expired', 0),
                         ('expires_at', '2020-01-01T00:00:00Z')]:
            artifact = {**fixture[3], key: bad}
            with self.subTest(key=key, bad=bad), self.assertRaises(ValueError):
                self.run_preflight(fixture, [artifact])
            self.assertFalse((self.path / 'receipt.json').exists())

    def test_wrong_downloaded_tar_bytes_refused_before_writer_query(self):
        fixture = self.same_run_fixture()
        raw = (fixture[1] / 'artifact.tar').read_bytes().replace(b'ok', b'no')
        (fixture[1] / 'artifact.tar').write_bytes(raw)
        with self.assertRaises(ValueError):
            self.run_preflight(fixture, [fixture[3]])
        self.assertFalse((self.path / 'receipt.json').exists())

    def test_unexpected_downloaded_file_refused(self):
        fixture = self.same_run_fixture()
        (fixture[1] / 'extra').write_bytes(b'x')
        with self.assertRaisesRegex(ValueError, 'inventory'):
            self.run_preflight(fixture, [fixture[3]])

    def test_intervening_generic_refuses_despite_same_pages_success(self):
        fixture = self.same_run_fixture()
        with self.assertRaisesRegex(ValueError, 'Intervening'):
            self.run_preflight(fixture, [fixture[3], [{'id': 3, 'sha': 'new'}],
                [{'state': 'failure', 'log_url': 'https://example.com/unknown'}]])
        self.assertFalse((self.path / 'receipt.json').exists())

    def test_prior_role_requires_its_own_authority(self):
        fixture = self.same_run_fixture()
        with patch.object(pages, 'api', side_effect=AssertionError('network called')):
            with self.assertRaisesRegex(ValueError, 'Deployment held'):
                pages.preflight(fixture[0], 'prior', 7, 'a'*64, fixture[1], fixture[2], self.path / 'receipt.json')

    def test_explicit_prior_role_same_run_admission(self):
        fixture = self.same_run_fixture()
        binding = json.loads(fixture[0].read_text())
        binding['deployment_role'] = 'prior'
        binding['roles']['prior'] = binding['roles'].pop('forward')
        fixture[0].write_text(json.dumps(binding))
        artifact = {**fixture[3], 'name': 'github-pages-prior-2'}
        with patch.dict('os.environ', GITHUB_RUN_ID='99', GITHUB_RUN_ATTEMPT='2', GITHUB_SHA='this-control'):
            with patch.object(pages, 'api', side_effect=[artifact,
                    [{'id': 1, 'sha': 'failed-control'}],
                    [{'state': 'failure', 'log_url': 'https://example.com/foreign'}],
                    {'status': 'succeed'}]):
                pages.preflight(fixture[0], 'prior', 7, 'a'*64, fixture[1], fixture[2], self.path / 'receipt.json')
        self.assertEqual(json.loads((self.path / 'receipt.json').read_text())['role'], 'prior')

    def test_fetch_prior_role_refused_before_any_download_or_directory(self):
        fixture = self.same_run_fixture()
        with patch('sys.argv', ['pages', 'fetch', '--binding', str(fixture[0]),
                '--role', 'prior', '--require-deployment-role', '--output', str(self.path / 'must-not-exist')]):
            with patch.object(pages, 'download', side_effect=AssertionError('download called')):
                with self.assertRaisesRegex(ValueError, 'Deployment held'):
                    pages.main()
        pages.signal.alarm(0)
        self.assertFalse((self.path / 'must-not-exist').exists())

    def test_strict_old_and_current_fragment_pins(self):
        path = self.path / 'fragment'
        path.write_bytes(b'x'*367)
        for pin in pages.HTML_FRAGMENT_SHAS:
            with patch.object(pages, 'sha', return_value=pin):
                self.assertEqual(pages.read_fragment(path), b'x'*367)
        with self.assertRaisesRegex(ValueError, 'identity'):
            pages.read_fragment(path)
        path.write_bytes(b'x'*368)
        with self.assertRaisesRegex(ValueError, 'size'):
            pages.read_fragment(path)

    def test_package_emits_gnu_tar_once_with_streaming_sha256(self):
        import gzip
        root = self.path / 'site-gnu'
        root.mkdir()
        (root / 'index.html').write_bytes(b'ok')
        out = self.path / 'out-gnu.tar.gz'
        result = pages.package(root, self.members, out)
        self.assertEqual(result['bytes'], out.stat().st_size)
        self.assertEqual(result['sha256'], pages.sha_file(out))
        with gzip.open(out, 'rb') as stream:
            header = stream.read(512)
        self.assertEqual(header[257:265], b'ustar  \x00')
        pages.verify_tar(out, self.members, compressed=True)

    def test_unpack_and_verify_gnu_handles_pax_gzip_and_zip_single_pass(self):
        import gzip
        import zipfile
        # Source PAX tar inside gzip container
        pax_gz = self.path / 'pax.tar.gz'
        with tarfile.open(pax_gz, 'w:gz', format=tarfile.PAX_FORMAT) as archive:
            item = tarfile.TarInfo('index.html')
            item.size = 2
            archive.addfile(item, io.BytesIO(b'ok'))
        gnu_from_gz = self.path / 'from-gz.tar'
        info = pages.unpack_and_verify_gnu(pax_gz, 'artifact.tar.gz', self.members, gnu_from_gz)
        self.assertEqual(info['sha256'], pages.sha_file(gnu_from_gz))
        self.assertEqual(gnu_from_gz.read_bytes()[257:265], b'ustar  \x00')
        pages.verify_tar(gnu_from_gz, self.members)
        # Source PAX tar inside prior.zip container
        pax_zip = self.path / 'prior.zip'
        with gzip.open(pax_gz, 'rb') as stream:
            pax_bytes = stream.read()
        with zipfile.ZipFile(pax_zip, 'w') as zf:
            zf.writestr('artifact.tar', pax_bytes)
        gnu_from_zip = self.path / 'from-zip.tar'
        zip_info = pages.unpack_and_verify_gnu(pax_zip, 'prior.zip', self.members, gnu_from_zip)
        self.assertEqual(zip_info['sha256'], info['sha256'])
        # Corrupt container fails without creating target or leaving partial file
        bad_gz = self.path / 'bad.tar.gz'
        with tarfile.open(bad_gz, 'w:gz') as archive:
            item = tarfile.TarInfo('index.html')
            item.size = 2
            archive.addfile(item, io.BytesIO(b'no'))
        bad_target = self.path / 'must-not-appear.tar'
        with self.assertRaises(ValueError):
            pages.unpack_and_verify_gnu(bad_gz, 'artifact.tar.gz', self.members, bad_target)
        self.assertFalse(bad_target.exists())
        self.assertFalse((self.path / 'must-not-appear.tar.partial').exists())

    def test_preflight_verifies_artifact_digest_and_local_tar_without_download(self):
        fixture = self.same_run_fixture()
        path, directory, map_path, artifact = fixture
        local_tar = directory / 'artifact.tar'
        tar_sha = pages.sha_file(local_tar)
        with patch.dict('os.environ', GITHUB_RUN_ID='99', GITHUB_RUN_ATTEMPT='2', GITHUB_SHA='this-control'):
            with patch.object(pages, 'api', side_effect=[
                artifact,
                [{'id': 1, 'sha': 'failed-control'}],
                [{'state': 'failure', 'log_url': 'https://github.com/mikewolfd/spicygov/actions/runs/98/job/2'}],
                {'status': 'succeed'},
            ]):
                pages.preflight(path, 'forward', 7, 'a'*64, None, map_path, self.path / 'receipt-fast.json',
                                tar_path=local_tar, tar_sha256='sha256:' + tar_sha)
        receipt = json.loads((self.path / 'receipt-fast.json').read_text())
        self.assertEqual(receipt['artifact']['id'], 7)
        self.assertEqual(receipt['verified_members'], 1)
        # Tampered local tar is refused before querying deployment writer
        local_tar.write_bytes(local_tar.read_bytes().replace(b'ok', b'no'))
        with patch.dict('os.environ', GITHUB_RUN_ID='99', GITHUB_RUN_ATTEMPT='2', GITHUB_SHA='this-control'):
            with patch.object(pages, 'api', side_effect=[artifact]):
                with self.assertRaisesRegex(ValueError, 'Local uploaded tar identity differs'):
                    pages.preflight(path, 'forward', 7, 'a'*64, None, map_path, self.path / 'receipt-bad.json',
                                    tar_path=local_tar, tar_sha256='sha256:' + tar_sha)
        self.assertFalse((self.path / 'receipt-bad.json').exists())

    def test_live_checks_use_parallel_head_for_static_assets_and_get_for_html(self):
        from unittest.mock import MagicMock
        members = {
            'index.html': {'bytes': 2, 'sha256': hashlib.sha256(b'ok').hexdigest()},
            'sources/index.html': {'bytes': 2, 'sha256': hashlib.sha256(b'ok').hexdigest()},
            'assets/a.js': {'bytes': 12, 'sha256': hashlib.sha256(b'0'*12).hexdigest()},
            'assets/b.css': {'bytes': 34, 'sha256': hashlib.sha256(b'1'*34).hexdigest()},
            'data/c.json': {'bytes': 56, 'sha256': hashlib.sha256(b'2'*56).hexdigest()},
            'data/d.json': {'bytes': 78, 'sha256': hashlib.sha256(b'3'*78).hexdigest()},
        }
        seen = []
        lengths = {'/': '2', '/sources/': '2', '/assets/a.js': '12', '/assets/b.css': '34', '/data/c.json': '56', '/data/d.json': '78'}
        def make_conn(*args, **kwargs):
            conn = MagicMock()
            last_req = []
            def req(method, target, headers=None):
                seen.append((method, target))
                last_req.append((method, target))
            def resp():
                method, target = last_req.pop(0)
                body = b'okKNOWN' if method == 'GET' else b''
                return Response(status=200, headers={'Content-Length': lengths[target]}, body=body)
            conn.request.side_effect = req
            conn.getresponse.side_effect = resp
            return conn
        with patch.object(pages.http.client, 'HTTPSConnection', side_effect=make_conn) as connect:
            normalized = pages.live_members(members, b'KNOWN', max_workers=3)
        self.assertEqual(connect.call_count, 3)
        self.assertEqual(normalized, ['index.html', 'sources/index.html'])
        methods = {target: method for method, target in seen}
        self.assertEqual(methods['/'], 'GET')
        self.assertEqual(methods['/sources/'], 'GET')
        for static_target in ('/assets/a.js', '/assets/b.css', '/data/c.json', '/data/d.json'):
            self.assertEqual(methods[static_target], 'HEAD')
        # Static HEAD Content-Length mismatch is refused
        bad = MagicMock()
        bad.getresponse.return_value = Response(status=200, headers={'Content-Length': '999'}, body=b'')
        with patch.object(pages.http.client, 'HTTPSConnection', return_value=bad):
            with self.assertRaisesRegex(ValueError, 'Content-Length differs'):
                pages.live_members({'assets/a.js': members['assets/a.js']}, None)
        # Explicit full_body=True uses GET and verifies full static asset hash
        full = MagicMock()
        full.getresponse.return_value = Response(status=200, headers={'Content-Length': '12'}, body=b'0'*12)
        with patch.object(pages.http.client, 'HTTPSConnection', return_value=full):
            self.assertEqual(pages.live_members({'assets/a.js': members['assets/a.js']}, None, full_body=True), [])
        self.assertEqual(full.request.call_args.args[0], 'GET')

    def test_package_preserves_preexisting_output_on_file_exists_error(self):
        root = self.path / 'site-exists'
        root.mkdir()
        (root / 'index.html').write_bytes(b'ok')
        existing = self.path / 'existing.tar.gz'
        existing.write_bytes(b'precious-existing-archive')
        with self.assertRaises(FileExistsError):
            pages.package(root, self.members, existing)
        self.assertEqual(existing.read_bytes(), b'precious-existing-archive')

    def test_unpack_and_verify_gnu_preserves_preexisting_target_and_partial_on_file_exists_error(self):
        src = self.path / 'valid.tar.gz'
        with tarfile.open(src, 'w:gz', format=tarfile.GNU_FORMAT) as archive:
            item = tarfile.TarInfo('index.html')
            item.size = 2
            archive.addfile(item, io.BytesIO(b'ok'))
        existing_target = self.path / 'existing-target.tar'
        existing_target.write_bytes(b'precious-target')
        with self.assertRaises(FileExistsError):
            pages.unpack_and_verify_gnu(src, 'artifact.tar.gz', self.members, existing_target)
        self.assertEqual(existing_target.read_bytes(), b'precious-target')
        target_with_partial = self.path / 'target-with-partial.tar'
        existing_partial = self.path / 'target-with-partial.tar.partial'
        existing_partial.write_bytes(b'precious-partial')
        with self.assertRaises(FileExistsError):
            pages.unpack_and_verify_gnu(src, 'artifact.tar.gz', self.members, target_with_partial)
        self.assertFalse(target_with_partial.exists())
        self.assertEqual(existing_partial.read_bytes(), b'precious-partial')

    def test_multi_worker_operation_deadline_cancels_remaining_work(self):
        import threading
        from unittest.mock import MagicMock
        members = {f'assets/f{i}.js': {'bytes': 4, 'sha256': hashlib.sha256(b'abcd').hexdigest()} for i in range(12)}
        seen = []
        started = threading.Event()
        def make_conn(*args, **kwargs):
            conn = MagicMock()
            def req(method, target, headers=None):
                seen.append(target)
                started.set()
            def resp():
                # Return transient 503 with long Retry-After so workers enter cancel.wait(delay).
                return Response(status=503, headers={'Retry-After': '10'}, body=b'')
            conn.request.side_effect = req
            conn.getresponse.side_effect = resp
            return conn
        old_handler = pages.signal.getsignal(pages.signal.SIGALRM)
        try:
            pages.signal.signal(pages.signal.SIGALRM, lambda *unused: (_ for _ in ()).throw(pages.OperationDeadline('Whole operation deadline')))
            def trigger_alarm():
                started.wait(timeout=2.0)
                pages.time.sleep(0.05)
                pages.os.kill(pages.os.getpid(), pages.signal.SIGALRM)
            alarm_thread = threading.Thread(target=trigger_alarm, daemon=True)
            alarm_thread.start()
            t0 = pages.time.monotonic()
            with patch.object(pages.http.client, 'HTTPSConnection', side_effect=make_conn):
                with self.assertRaises(pages.OperationDeadline):
                    pages.live_members(members, None, max_workers=3)
            elapsed = pages.time.monotonic() - t0
            alarm_thread.join(timeout=2.0)
        finally:
            pages.signal.signal(pages.signal.SIGALRM, old_handler)
        # Must cancel retry backoff promptly instead of waiting 10s+ or running all 12 items.
        self.assertLess(elapsed, 2.0)
        self.assertLess(len(seen), len(members))

    def test_live_head_refuses_duplicate_content_length_and_caps_workers(self):
        from email.message import Message
        from unittest.mock import MagicMock
        dup_headers = Message()
        dup_headers['Content-Length'] = '12'
        dup_headers['Content-Length'] = '12'
        dup_conn = MagicMock()
        dup_conn.getresponse.return_value = Response(status=200, headers=dup_headers, body=b'')
        one = {'assets/a.js': {'bytes': 12, 'sha256': hashlib.sha256(b'0'*12).hexdigest()}}
        with patch.object(pages.http.client, 'HTTPSConnection', return_value=dup_conn):
            with self.assertRaisesRegex(ValueError, 'Content-Length'):
                pages.live_members(one, None)
        many = {f'assets/f{i}.js': {'bytes': 4, 'sha256': hashlib.sha256(b'abcd').hexdigest()} for i in range(40)}
        def make_ok(*args, **kwargs):
            conn = MagicMock()
            conn.getresponse.side_effect = lambda: Response(status=200, headers={'Content-Length': '4'}, body=b'')
            return conn
        with patch.object(pages.http.client, 'HTTPSConnection', side_effect=make_ok) as connect:
            self.assertEqual(pages.live_members(many, None, max_workers=100), [])
        self.assertEqual(connect.call_count, 32)

if __name__ == '__main__':
    unittest.main()
