"""T01 retained Pages bytes: package, fetch, verify same-run admission and live-check."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import hashlib
import http.client
import json
import os
from pathlib import Path, PurePosixPath
import re
import signal
import stat
import tarfile
import threading
import time
import urllib.request
import zipfile

# The native file inventory makes the reviewed 2026-10-29 site about 685 MiB.
# Keep both transfer and expanded content bounded below the Pages 1 GB limit.
MAX_CONTAINER = 768 * 1024 * 1024
MAX_MAP = 2 * 1024 * 1024
MAX_TAR = 768 * 1024 * 1024
BASE = 'https://data.spicygov.ai/pages-retained/t01/'
HTML_FRAGMENT_SHA = 'f639ffee489b6bf2685ce5675ec83fd22e071ed2de5915bd84e437481c9c3bf6'
HTML_FRAGMENT_SHAS = {HTML_FRAGMENT_SHA, 'cc727afab9ddfc1578fef5fb49c8eea005cf717c6337ca3b9c0a2927c8e8164d',
    # Reviewed 2026-10-29 Cloudflare analytics addition (same exact 367-byte bound).
    '3fdbd197dbce1df03da5f425a59f230541842d9d5455ff001fe52643072ec849'}
HTML_MEMBERS = {
    'index.html', 'search/index.html', 'sources/index.html', 'mcp/index.html', 'topics/index.html',
    'atlas/index.html', 'atlas/agencies.html', 'atlas/release.html',
}

class OperationDeadline(TimeoutError):
    """The whole-operation deadline must never become a retryable socket error."""

def sha(raw):
    return hashlib.sha256(raw).hexdigest()

def sha_file(path):
    """Streaming O(1)-RAM SHA-256 digest of a regular file."""
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

class _HashingWriter:
    """Streaming O(1)-RAM SHA-256 and byte-cap wrapper for writable binary streams."""
    def __init__(self, stream, max_bytes=None, cap_error='Expansion cap'):
        self._stream = stream
        self._max_bytes = max_bytes
        self._cap_error = cap_error
        self._hash = hashlib.sha256()
        self.total = 0

    def write(self, data):
        view = memoryview(data)
        length = len(view)
        if self._max_bytes is not None and self.total + length > self._max_bytes:
            raise ValueError(self._cap_error)
        self._hash.update(view)
        written = self._stream.write(view)
        self.total += length
        return written if written is not None else length

    def tell(self):
        return self.total

    def flush(self):
        self._stream.flush()

    def hexdigest(self):
        return self._hash.hexdigest()

class _VerifyingReader:
    """Single-pass streaming reader that checks exact size and SHA-256 in-flight."""
    def __init__(self, stream, expected_size, expected_sha):
        self._stream = stream
        self._expected_size = expected_size
        self._expected_sha = digest(expected_sha)
        self._hash = hashlib.sha256()
        self.total = 0

    def read(self, size=-1):
        remaining = self._expected_size - self.total
        if remaining <= 0:
            return b''
        want = remaining if size is None or size < 0 else min(size, remaining)
        chunk = self._stream.read(want)
        if not chunk:
            raise ValueError('Truncated body')
        self._hash.update(chunk)
        self.total += len(chunk)
        return chunk

    def finish(self):
        if self.total != self._expected_size:
            raise ValueError('Truncated body')
        if self._stream.read(1) or self._hash.hexdigest() != self._expected_sha:
            raise ValueError('Body identity')

def digest(value):
    value = value.removeprefix('sha256:')
    if not re.fullmatch('[0-9a-f]{64}', value):
        raise ValueError('Missing exact digest')
    return value

def name(value):
    p = PurePosixPath(value)
    if not value or p.is_absolute() or any(x in ('', '.', '..') for x in value.split('/')) or '\\' in value or p.as_posix() != value:
        raise ValueError('Unsafe member name')
    return value

def regular(path):
    if any(x.is_symlink() for x in (path, *path.parents)):
        raise ValueError('Symlink input')
    s = path.stat()
    if not stat.S_ISREG(s.st_mode) or s.st_nlink != 1:
        raise ValueError('Regular single-link input required')
    return s

def identity(s):
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns, s.st_nlink

def read_map(path, expected):
    s = regular(path)
    if s.st_size > MAX_MAP:
        raise ValueError('Map cap')
    raw = path.read_bytes()
    if identity(regular(path)) != identity(s) or sha(raw) != digest(expected):
        raise ValueError('Map identity')
    obj = json.loads(raw)
    rows = obj if isinstance(obj, list) else [dict(path=k, **v) for k, v in obj.items()]
    result = {}
    for row in rows:
        key = name(row['path'])
        if key in result or type(row['bytes']) is not int or row['bytes'] < 0:
            raise ValueError('Duplicate or invalid member')
        result[key] = {'bytes': row['bytes'], 'sha256': digest(row['sha256'])}
    if not result or len(result) > 5000 or sum(x['bytes'] for x in result.values()) > MAX_TAR:
        raise ValueError('Map workload cap')
    return result

def check_stream(stream, size, expected, sink=None):
    h = hashlib.sha256()
    remaining = size
    while remaining:
        block = stream.read(min(65536, remaining))
        if not block:
            raise ValueError('Truncated body')
        h.update(block)
        remaining -= len(block)
        if sink is not None:
            sink.write(block)
    if stream.read(1) or h.hexdigest() != digest(expected):
        raise ValueError('Body identity')

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError('Redirect refused')

def download(item, target):
    cap = MAX_MAP if item['filename'] == 'members.json' else MAX_CONTAINER
    if type(item['bytes']) is not int or not 0 < item['bytes'] <= cap:
        raise ValueError('Transfer cap')
    expected_url = BASE + digest(item['sha256']) + '/' + item['filename']
    if item['filename'] not in ('artifact.tar.gz', 'prior.zip', 'members.json') or item['url'] != expected_url:
        raise ValueError('Destination binding')
    request = urllib.request.Request(item['url'], headers={'Accept-Encoding': 'identity',
        'User-Agent': 'SpicyGov-RetainedArtifact/1.0'})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=30) as response, target.open('xb') as output:
        if response.status != 200 or response.headers.get('Content-Encoding') is not None or response.headers.get('Content-Length') != str(item['bytes']):
            raise ValueError('Transfer framing')
        check_stream(response, item['bytes'], item['sha256'], output)

class BoundedReader:
    def __init__(self, stream):
        self.stream, self.total = stream, 0
    def read(self, size):
        if size < 0 or size > MAX_MAP:
            raise ValueError('Tar parser read cap')
        raw = self.stream.read(size)
        self.total += len(raw)
        if self.total > MAX_TAR:
            raise ValueError('Tar expansion cap')
        return raw

def verify_tar(path, members, compressed=False):
    if regular(path).st_size > MAX_TAR:
        raise ValueError('Tar cap')
    seen = set()
    import gzip
    source = gzip.open if compressed else open
    with source(path, 'rb') as raw, tarfile.open(fileobj=BoundedReader(raw), mode='r|') as archive:
        for entry in archive:
            key = entry.name.removeprefix('./').rstrip('/')
            if entry.isdir():
                if key and key != '.':
                    name(key)
                    if not any(x.startswith(key + '/') for x in members):
                        raise ValueError('Unexpected directory')
                continue
            key = name(key)
            if not entry.isfile() or key in seen or key not in members or entry.size != members[key]['bytes']:
                raise ValueError('Unexpected, linked or duplicate tar member')
            seen.add(key)
            with archive.extractfile(entry) as stream:
                check_stream(stream, entry.size, members[key]['sha256'])
        # tarfile stops at its first end marker. Consume its buffered remainder
        # and the complete underlying stream, allowing only zero tar padding.
        # This also forces gzip EOF/CRC checks on compressed containers.
        while tail := archive.fileobj.read(65536):
            if tail.strip(b'\x00'):
                raise ValueError('Nonzero trailing tar bytes')
    if seen != set(members):
        raise ValueError('Incomplete tar members')

def package(root, members, output):
    if any(x.is_symlink() for x in (root, *root.parents)) or not root.is_dir():
        raise ValueError('Unsafe root')
    if output.exists() or output.is_symlink():
        raise FileExistsError(str(output))
    actual = set()
    for parent, dirs, files in os.walk(root, followlinks=False):
        for child in dirs:
            if (Path(parent) / child).is_symlink():
                raise ValueError('Directory symlink')
        for child in files:
            path = Path(parent) / child
            regular(path)
            actual.add(path.relative_to(root).as_posix())
    if actual != set(members):
        raise ValueError('Dist member set differs')
    before = {key: identity(regular(root / key)) for key in members}
    # Emit standard GNU tar once with streaming O(1)-RAM SHA-256 on both inputs and output.
    created = False
    try:
        raw = output.open('xb')
        created = True
        with raw:
            writer = _HashingWriter(raw, max_bytes=MAX_CONTAINER,
                                    cap_error='Compressed container exceeds maintained transfer bound')
            with tarfile.open(fileobj=writer, mode='w|gz', format=tarfile.GNU_FORMAT) as archive:
                for key in sorted(members):
                    path = root / key
                    with path.open('rb') as stream:
                        if identity(os.fstat(stream.fileno())) != before[key]:
                            raise ValueError('Opened member drift')
                        reader = _VerifyingReader(stream, members[key]['bytes'], members[key]['sha256'])
                        entry = tarfile.TarInfo(key)
                        entry.size = members[key]['bytes']
                        entry.mode = 0o644
                        archive.addfile(entry, reader)
                        reader.finish()
                        if identity(os.fstat(stream.fileno())) != before[key] or identity(regular(path)) != before[key]:
                            raise ValueError('Member drift')
            writer.flush()
    except BaseException:
        if created and output.exists():
            output.unlink()
        raise
    if regular(output).st_size != writer.total or writer.total > MAX_CONTAINER:
        raise ValueError('Compressed container cap')
    return {'bytes': writer.total, 'sha256': writer.hexdigest()}

def _stream_verify_to_gnu_tar(raw_tar_stream, members, target):
    """Verify every member once while emitting a standard GNU Pages tar and O(1)-RAM SHA-256."""
    if target.exists() or target.is_symlink():
        raise FileExistsError(str(target))
    partial = target.with_name(target.name + '.partial')
    if partial.exists() or partial.is_symlink():
        raise FileExistsError(str(partial))
    seen = set()
    partial_created = False
    try:
        out_raw = partial.open('xb')
        partial_created = True
        with tarfile.open(fileobj=BoundedReader(raw_tar_stream), mode='r|') as source_archive, out_raw:
            writer = _HashingWriter(out_raw, max_bytes=MAX_TAR, cap_error='Expansion cap')
            with tarfile.open(fileobj=writer, mode='w|', format=tarfile.GNU_FORMAT) as out_archive:
                for entry in source_archive:
                    key = entry.name.removeprefix('./').rstrip('/')
                    if entry.isdir():
                        if key and key != '.':
                            name(key)
                            if not any(x.startswith(key + '/') for x in members):
                                raise ValueError('Unexpected directory')
                        continue
                    key = name(key)
                    if not entry.isfile() or key in seen or key not in members or entry.size != members[key]['bytes']:
                        raise ValueError('Unexpected, linked or duplicate tar member')
                    seen.add(key)
                    with source_archive.extractfile(entry) as stream:
                        reader = _VerifyingReader(stream, entry.size, members[key]['sha256'])
                        out_entry = tarfile.TarInfo(key)
                        out_entry.size = entry.size
                        out_entry.mode = 0o644
                        out_archive.addfile(out_entry, reader)
                        reader.finish()
                # Consume trailing zero tar padding and force gzip EOF/CRC check.
                while tail := source_archive.fileobj.read(65536):
                    if tail.strip(b'\x00'):
                        raise ValueError('Nonzero trailing tar bytes')
            writer.flush()
        if seen != set(members):
            raise ValueError('Incomplete tar members')
        if target.exists() or target.is_symlink():
            raise FileExistsError(str(target))
        partial.rename(target)
        return {'bytes': writer.total, 'sha256': writer.hexdigest()}
    except BaseException:
        if partial_created and partial.exists():
            partial.unlink()
        raise

def unpack_and_verify_gnu(container, kind, members, target):
    """Verify container members once and emit a standard GNU Pages tar in a single pass."""
    if kind == 'prior.zip':
        with zipfile.ZipFile(container) as archive:
            if archive.namelist() != ['artifact.tar']:
                raise ValueError('Unexpected ZIP inventory')
            item = archive.getinfo('artifact.tar')
            if item.file_size > MAX_TAR:
                raise ValueError('ZIP expansion cap')
            with archive.open(item) as stream:
                return _stream_verify_to_gnu_tar(stream, members, target)
    import gzip
    with gzip.open(container, 'rb') as stream:
        return _stream_verify_to_gnu_tar(stream, members, target)

def unpack(container, kind, target):
    # Only the necessary Pages tar is materialized, never the dist tree.
    with target.open('xb') as output:
        if kind == 'prior.zip':
            with zipfile.ZipFile(container) as archive:
                if archive.namelist() != ['artifact.tar']:
                    raise ValueError('Unexpected ZIP inventory')
                item = archive.getinfo('artifact.tar')
                if item.file_size > MAX_TAR:
                    raise ValueError('ZIP expansion cap')
                with archive.open(item) as stream:
                    copy_bounded(stream, output)
        else:
            import gzip
            with gzip.open(container, 'rb') as stream:
                copy_bounded(stream, output)

def copy_bounded(stream, output):
    total = 0
    while block := stream.read(65536):
        total += len(block)
        if total > MAX_TAR:
            raise ValueError('Expansion cap')
        output.write(block)

def binding(path, role, action):
    if regular(path).st_size > 32768:
        raise ValueError('Binding cap')
    obj = json.loads(path.read_text())
    now = dt.datetime.now(dt.timezone.utc)
    if obj['upload_authorized'] is not True or now >= dt.datetime.fromisoformat(obj['expires_at']):
        raise ValueError('Held or expired binding')
    if action == 'deploy' and (obj['deployment_authorized'] is not True or obj['exclusive_writers_confirmed'] is not True or obj['deployment_role'] != role):
        raise ValueError('Deployment held')
    return obj['roles'][role]

def api(method, path, body=None):
    token = os.environ['GH_TOKEN']
    raw = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request('https://api.github.com/repos/mikewolfd/spicygov/' + path,
        data=raw, method=method, headers={'Authorization': 'Bearer ' + token,
        'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10',
        'Content-Type': 'application/json'})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=30) as response:
        raw = response.read(262145)
        if len(raw) > 262144:
            raise ValueError('API response cap')
        return json.loads(raw)

def preflight(path, role, artifact_id, artifact_digest, directory, map_path, output, *, tar_path=None, tar_sha256=None):
    obj = json.loads(path.read_text())
    item = binding(path, role, 'deploy')
    if type(artifact_id) is not int or artifact_id <= 0:
        raise ValueError('Exact uploaded artifact ID required')
    expected_digest = 'sha256:' + digest(artifact_digest)
    artifact = api('GET', 'actions/artifacts/' + str(artifact_id))
    if artifact['expired'] is not False or (artifact['id'], artifact['name'], artifact['digest']) != (
            artifact_id, f"github-pages-{role}-{os.environ['GITHUB_RUN_ATTEMPT']}", expected_digest):
        raise ValueError('Provider artifact identity differs')
    if (artifact['workflow_run']['id'], artifact['workflow_run']['head_sha']) != (
            int(os.environ['GITHUB_RUN_ID']), os.environ['GITHUB_SHA']):
        raise ValueError('Artifact is not from this control run')
    if type(artifact['size_in_bytes']) is not int or not 0 < artifact['size_in_bytes'] <= MAX_CONTAINER:
        raise ValueError('Uploaded artifact size cap')
    expires = dt.datetime.fromisoformat(artifact['expires_at'].replace('Z', '+00:00'))
    if expires.tzinfo is None or dt.datetime.now(dt.timezone.utc) >= expires:
        raise ValueError('Artifact already expired')
    members = read_map(map_path, item['map']['sha256'])
    if tar_path is not None:
        # Same-run upload already verified by provider artifact['digest'] == expected_digest.
        # Recheck the local verified GNU tar digest in O(1) RAM without re-downloading 685 MiB.
        if regular(tar_path).st_size > MAX_TAR:
            raise ValueError('Tar cap')
        if tar_sha256 is not None:
            if sha_file(tar_path) != digest(tar_sha256):
                raise ValueError('Local uploaded tar identity differs')
        else:
            verify_tar(tar_path, members)
    else:
        # Legacy downloaded-artifact path: verify the entire downloaded TAR against the accepted map.
        if directory is None or directory.is_symlink() or not directory.is_dir() or list(directory.iterdir()) != [directory / 'artifact.tar']:
            raise ValueError('Unexpected downloaded artifact inventory')
        verify_tar(directory / 'artifact.tar', members)
    # Own environment job creates a generic record before this step. Identify
    # it by this run's log URL; unknown records cause refusal, never exclusion
    # merely because they share a SHA or appear queued.
    run_url = 'https://github.com/mikewolfd/spicygov/actions/runs/' + os.environ['GITHUB_RUN_ID']
    deployments = api('GET', 'deployments?environment=github-pages&per_page=5')
    foreign = None
    for record in deployments:
        statuses = api('GET', 'deployments/' + str(record['id']) + '/statuses?per_page=5')
        if not statuses:
            raise ValueError('Unidentified generic deployment')
        log = statuses[0].get('log_url', '')
        if log == run_url or log.startswith(run_url + '/'):
            continue
        foreign = record
        break
    expected = obj['expected_current']
    if foreign is None or foreign['id'] != expected['generic_id'] or foreign['sha'] != expected['sha']:
        raise ValueError('Intervening or unidentified Pages writer')
    if statuses[0]['state'] != expected['state']:
        raise ValueError('Prior status differs')
    pages_status = api('GET', 'pages/deployments/' + expected['pages_id'])
    if pages_status['status'] != expected['pages_status']:
        raise ValueError('Prior Pages-specific status differs')
    binding(path, role, 'deploy')  # Recheck authority after verification.
    if dt.datetime.now(dt.timezone.utc) >= expires:
        raise ValueError('Artifact expired before deployment')
    receipt = {'state': 'same-run-artifact-and-current-state-verified',
               'artifact': artifact, 'expected_current': expected,
               'workflow_sha': os.environ['GITHUB_SHA'], 'run': os.environ['GITHUB_RUN_ID'],
               'role': role, 'verified_members': len(members),
               'content_bytes': sum(x['bytes'] for x in members.values())}
    with output.open('x') as stream:
        stream.write(json.dumps(receipt) + '\n')
    # The maintained deploy-pages action owns OIDC, submission and status.
    # This receipt is admission evidence; it is not a Pages response or success.

def read_fragment(path):
    if regular(path).st_size != 367:
        raise ValueError('Hosting fragment size')
    fragment = path.read_bytes()
    if sha(fragment) not in HTML_FRAGMENT_SHAS:
        raise ValueError('Hosting fragment identity')
    return fragment

def live_body(response, key, expected, fragment):
    if key not in HTML_MEMBERS or fragment is None:
        check_stream(response, expected['bytes'], expected['sha256'])
        return False
    raw = response.read(expected['bytes'] + 368)
    if len(raw) > expected['bytes'] + 367:
        raise ValueError('HTML expansion exceeds exact hosting addition')
    if len(raw) == expected['bytes'] and sha(raw) == expected['sha256']:
        return False
    if raw.count(fragment) != 1:
        raise ValueError('Unknown or repeated hosting fragment')
    normalized = raw.replace(fragment, b'', 1)
    if len(normalized) != expected['bytes'] or sha(normalized) != expected['sha256']:
        raise ValueError('Normalized HTML differs')
    return True

def _live_chunk(items, fragment, *, full_body=False, cancel=None):
    """Check one slice of live members over a reused TLS connection."""
    from urllib.parse import quote
    normalized = []
    connection = None
    try:
        for key, value in items:
            if cancel is not None and cancel.is_set():
                return normalized
            is_html = key in HTML_MEMBERS
            method = 'GET' if (is_html or full_body) else 'HEAD'
            route = key.removesuffix('index.html') if is_html else key
            for attempt in range(3):
                if cancel is not None and cancel.is_set():
                    return normalized
                delay = attempt + 1
                try:
                    if connection is None:
                        connection = http.client.HTTPSConnection('spicygov.ai', timeout=30)
                    connection.request(method, '/' + quote(route, safe='/'),
                        headers={'Accept-Encoding': 'identity', 'User-Agent': 'SpicyGov-RetainedArtifact/1.0'})
                    with connection.getresponse() as response:
                        if response.status in (408, 429, 500, 502, 503, 504):
                            response.read()
                            retry_after = response.headers.get('Retry-After', '')
                            if retry_after.isdigit():
                                delay = max(delay, int(retry_after))
                            if delay > 30:
                                raise ValueError(f'HTTP {response.status}; retry after {delay}s exceeds this check’s wait bound')
                            raise http.client.HTTPException(f'HTTP {response.status}')
                        if response.status != 200 or response.headers.get('Content-Encoding') is not None:
                            response.read()
                            raise ValueError(f'Live response framing: HTTP {response.status}, encoding {response.headers.get("Content-Encoding")}')
                        get_all = getattr(response.headers, 'get_all', None)
                        if get_all is not None:
                            if len(get_all('Content-Encoding') or []) > 1:
                                response.read()
                                raise ValueError('Repeated framing header')
                            if method == 'HEAD' and len(get_all('Content-Length') or []) != 1:
                                response.read()
                                raise ValueError('Repeated or missing Content-Length header')
                        if method == 'HEAD':
                            response.read()
                            if response.headers.get('Content-Length') != str(value['bytes']):
                                raise ValueError(f'Live Content-Length differs: expected {value["bytes"]}, got {response.headers.get("Content-Length")}')
                        elif live_body(response, key, value, fragment):
                            normalized.append(key)
                    break
                except (OSError, http.client.HTTPException) as error:
                    if isinstance(error, OperationDeadline):
                        raise
                    if connection is not None:
                        connection.close()
                    connection = None
                    if cancel is not None and cancel.is_set():
                        return normalized
                    if attempt == 2:
                        raise OSError(f'{key}: transport failed after 3 attempts') from error
                    if cancel is not None:
                        if cancel.wait(delay):
                            return normalized
                    else:
                        time.sleep(delay)
                except ValueError as error:
                    raise ValueError(f'{key}: {error}') from error
    except BaseException:
        if cancel is not None:
            cancel.set()
        raise
    finally:
        if connection is not None:
            connection.close()
    return normalized

def live_members(members, fragment, *, full_body=False, max_workers=8):
    """Verify HTML routes via GET+normalization and static assets via parallel HEAD."""
    items = list(members.items())
    if not items:
        return []
    worker_count = 1 if (max_workers <= 1 or len(items) <= 4) else min(max_workers, 32, len(items))
    if worker_count == 1:
        return _live_chunk(items, fragment, full_body=full_body)
    chunks = [items[i::worker_count] for i in range(worker_count)]
    cancel = threading.Event()
    normalized = []
    with ThreadPoolExecutor(max_workers=worker_count) as pool:
        try:
            futures = [pool.submit(_live_chunk, chunk, fragment, full_body=full_body, cancel=cancel) for chunk in chunks]
            for future in futures:
                normalized.extend(future.result())
        finally:
            cancel.set()
    order = {key: index for index, key in enumerate(members)}
    normalized.sort(key=order.__getitem__)
    return normalized

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['package', 'fetch', 'live', 'preflight'])
    parser.add_argument('--map', type=Path)
    parser.add_argument('--map-sha')
    parser.add_argument('--root', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--binding', type=Path)
    parser.add_argument('--role', choices=['prior', 'forward'])
    parser.add_argument('--html-fragment', type=Path)
    parser.add_argument('--public-map-output', type=Path)
    parser.add_argument('--artifact-id', type=int)
    parser.add_argument('--artifact-digest')
    parser.add_argument('--artifact-directory', type=Path)
    parser.add_argument('--artifact-tar', type=Path)
    parser.add_argument('--artifact-tar-sha256')
    parser.add_argument('--artifact-tar-sha256-file', type=Path)
    parser.add_argument('--full-body', action='store_true')
    parser.add_argument('--workers', type=int, default=8)
    parser.add_argument('--require-deployment-role', action='store_true')
    args = parser.parse_args()
    signal.signal(signal.SIGALRM, lambda *unused: (_ for _ in ()).throw(OperationDeadline('Whole operation deadline')))
    signal.alarm(600)
    if args.command == 'package':
        members = read_map(args.map, args.map_sha)
        result = package(args.root, members, args.output)
        if args.public_map_output is not None:
            # Public transfer needs logical member identity, not local inode,
            # device, timestamps or other private acceptance diagnostics.
            raw = (json.dumps(members, sort_keys=True, separators=(',', ':')) + '\n').encode()
            if len(raw) > MAX_MAP:
                raise ValueError('Public map cap')
            with args.public_map_output.open('xb') as output:
                output.write(raw)
            result['public_map'] = {'bytes': len(raw), 'sha256': sha(raw)}
        print(json.dumps(result, sort_keys=True))
    elif args.command == 'fetch':
        item = binding(args.binding, args.role, 'deploy' if args.require_deployment_role else 'upload')
        args.output.mkdir(exist_ok=False)
        download(item['map'], args.output / 'members.json')
        members = read_map(args.output / 'members.json', item['map']['sha256'])
        download(item['container'], args.output / item['container']['filename'])
        tar_info = unpack_and_verify_gnu(
            args.output / item['container']['filename'],
            item['container']['filename'],
            members,
            args.output / 'artifact.tar',
        )
        with (args.output / 'artifact.tar.sha256').open('x') as digest_file:
            digest_file.write('sha256:' + tar_info['sha256'] + '\n')
        print(json.dumps({
            'verified_members': len(members),
            'content_bytes': sum(x['bytes'] for x in members.values()),
            'tar_bytes': tar_info['bytes'],
            'tar_sha256': 'sha256:' + tar_info['sha256'],
        }))
    elif args.command == 'preflight':
        tar_sha = args.artifact_tar_sha256
        if args.artifact_tar_sha256_file is not None:
            if regular(args.artifact_tar_sha256_file).st_size > 256:
                raise ValueError('Tar digest file cap')
            tar_sha = args.artifact_tar_sha256_file.read_text().strip()
        preflight(args.binding, args.role, args.artifact_id, args.artifact_digest,
                  args.artifact_directory, args.map, args.output,
                  tar_path=args.artifact_tar, tar_sha256=tar_sha)
    else:
        # Root performs live readback using the same verified map on a retained
        # runner. A failed read never dispatches an automatic restoration.
        item = binding(args.binding, args.role, 'deploy')
        members = read_map(args.map, item['map']['sha256'])
        fragment = None
        if args.html_fragment is not None:
            fragment = read_fragment(args.html_fragment)
        normalized = live_members(members, fragment, full_body=args.full_body, max_workers=args.workers)
        with args.output.open('x') as output:
            output.write(json.dumps({
                'status': 'complete-member-live-byte-match' if args.full_body else 'complete-member-live-head-and-html-match',
                'static_method': 'GET' if args.full_body else 'HEAD',
                'members': len(members),
                'exact_hosting_fragment_normalized': normalized,
            }) + '\n')

if __name__ == '__main__':
    main()
