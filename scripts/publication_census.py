"""The coverage builder's inventory of the same logical tables shown by Sources.

Publication files determine membership. A failed publication lookup must fail the
build rather than silently produce a smaller, apparently complete inventory.
"""
import hashlib
import json
import re
import subprocess

BASE = 'https://data.spicygov.ai'
MAX_MANIFEST_BYTES = 64 * 1024 * 1024
MANIFEST_KEY_RE = re.compile(r'[a-z][a-z0-9_.-]*\.json')
PART_NAME_RE = re.compile(r'part-\d{6}\.parquet')
PARTITION_COL_RE = re.compile(r'[a-z][a-z0-9_-]*')
PARTITION_VAL_RE = re.compile(r'[A-Za-z0-9_.-]+')


def fetch_bytes(key, *, limit=MAX_MANIFEST_BYTES):
    path(key)
    cmd = [
        'curl', '-fsSL', '--retry', '2', '--max-time', '60',
        '--max-filesize', str(limit),
        '-A', 'spicygov-publication-census/1.0', BASE + '/' + key,
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE)
    assert proc.stdout is not None
    chunks = []
    total = 0
    try:
        while True:
            chunk = proc.stdout.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                proc.kill()
                proc.wait()
                raise ValueError('Publication metadata exceeds byte limit')
            chunks.append(chunk)
    finally:
        proc.stdout.close()
    rc = proc.wait()
    if rc != 0:
        raise subprocess.CalledProcessError(rc, cmd)
    return b''.join(chunks)


def fetch(key):
    return json.loads(fetch_bytes(key))


def path(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-zA-Z0-9_./=-]+', value) or any(
            part in ('', '.', '..') for part in value.split('/')):
        raise ValueError('Invalid publication path')
    return value


def size(value):
    return type(value) is int and 0 <= value <= 2**53 - 1


def digest(value):
    return isinstance(value, str) and bool(re.fullmatch(r'(sha256:)?[a-f0-9]{64}', value))


def table_id(file):
    if not isinstance(file, str) or not re.fullmatch(r'[a-z0-9_]+\.parquet', file):
        raise ValueError('Invalid logical table name')
    return file.removesuffix('.parquet')


def schema(columns):
    if (not isinstance(columns, list) or not columns
            or any(not isinstance(pair, (list, tuple)) or len(pair) != 2
                   or not all(isinstance(v, str) and v for v in pair) for pair in columns)
            or len({pair[0] for pair in columns}) != len(columns)):
        raise ValueError('Invalid publication schema')
    return [list(pair) for pair in columns]


def fingerprint(members):
    # Match the site's timeFingerprint, including member order.
    return json.dumps([[m.get('sha256') or m['url'], m['rows'], m['byteSize']]
                       for m in members], separators=(',', ':'))


def inputs_fingerprint(table):
    """Bind every paired mutable export read to measure a logical table."""
    paired = [[entry['id'], entry['url'], entry['rows'], entry['byteSize'],
                        entry['sha256'], entry['etag']]
                       for entry in sorted(table.get('coverageInputs', []), key=lambda entry: entry['id'])]
    if table.get('rulemakingSnapshot'):
        return json.dumps({'members': paired, 'snapshot': table['rulemakingSnapshot']},
                          sort_keys=True, separators=(',', ':'))
    return json.dumps(paired, separators=(',', ':'))


def _resolve_externalized_members(id, file, prefix, table, *, fetcher, manifest_cache):
    manifest_ref = table.get('memberManifest')
    member_count = table.get('memberCount')
    part_cols = table.get('partitionColumns')
    declared_cols = {pair[0] for pair in table['columns']}
    if (not isinstance(manifest_ref, dict) or set(manifest_ref) != {'key', 'sha256', 'byteSize'}
            or not isinstance(manifest_ref.get('key'), str) or '..' in manifest_ref['key']
            or not MANIFEST_KEY_RE.fullmatch(manifest_ref['key'])
            or not digest(manifest_ref.get('sha256'))
            or not manifest_ref['sha256'].startswith('sha256:')
            or not size(manifest_ref.get('byteSize'))
            or manifest_ref['byteSize'] < 1 or manifest_ref['byteSize'] > MAX_MANIFEST_BYTES
            or not size(member_count) or member_count < 1
            or not isinstance(part_cols, list) or not part_cols
            or len(set(part_cols)) != len(part_cols)
            or not all(isinstance(col, str) and PARTITION_COL_RE.fullmatch(col) and col in declared_cols for col in part_cols)):
        raise ValueError('Invalid externalized publication memberManifest: ' + id)
    remote_key = prefix + '/' + manifest_ref['key']
    cache_key = (remote_key, manifest_ref['sha256'])
    if cache_key in manifest_cache:
        doc = manifest_cache[cache_key]
    else:
        if fetcher is fetch:
            raw = fetch_bytes(remote_key)
        else:
            fetched = fetcher(remote_key)
            if isinstance(fetched, (bytes, bytearray)):
                raw = bytes(fetched)
            elif isinstance(fetched, dict):
                raw = json.dumps(fetched, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
            else:
                raise ValueError('Invalid member manifest payload: ' + id)
        if len(raw) != manifest_ref['byteSize'] or len(raw) > MAX_MANIFEST_BYTES:
            raise ValueError('Member manifest byteSize mismatch: ' + id)
        if 'sha256:' + hashlib.sha256(raw).hexdigest() != manifest_ref['sha256']:
            raise ValueError('Member manifest sha256 mismatch: ' + id)
        doc = json.loads(raw)
        if (not isinstance(doc, dict) or doc.get('format') != 'spicy-artifact-members'
                or doc.get('formatVersion') != '1.0' or not isinstance(doc.get('members'), list)):
            raise ValueError('Unsupported member manifest format: ' + id)
        manifest_cache[cache_key] = doc
    table_prefix = id + '/'
    resolved = []
    for item in doc['members']:
        if not isinstance(item, dict):
            raise ValueError('Invalid manifest member entry: ' + id)
        if item.get('role') != 'table':
            continue
        obj_key = item.get('objectKey')
        if (not isinstance(obj_key, str) or obj_key == 'etl_receipts.parquet'
                or not (obj_key == file or obj_key.startswith(table_prefix))):
            continue
        if (not size(item.get('recordCount')) or not size(item.get('byteSize'))
                or not digest(item.get('sha256')) or not item['sha256'].startswith('sha256:')):
            raise ValueError('Invalid manifest member counts or digest: ' + id)
        segments = obj_key.split('/')
        if len(segments) != len(part_cols) + 2 or segments[0] != id or not PART_NAME_RE.fullmatch(segments[-1]):
            raise ValueError('Manifest member key differs from partition layout: ' + id)
        partition = {}
        for col, seg in zip(part_cols, segments[1:-1]):
            name, sep, val = seg.partition('=')
            if not sep or name != col or not PARTITION_VAL_RE.fullmatch(val) or val in ('.', '..'):
                raise ValueError('Manifest member partition differs from declared columns: ' + id)
            partition[col] = val
        resolved.append({
            'key': obj_key,
            'sha256': item['sha256'],
            'byteSize': item['byteSize'],
            'rows': item['recordCount'],
            'partition': partition,
        })
    resolved.sort(key=lambda m: m['key'])
    if len(resolved) != member_count:
        raise ValueError('Member manifest count differs from publication index: ' + id)
    return resolved


def core_tables(index, *, fetcher=fetch):
    if (not isinstance(index, dict) or index.get('format') != 'spicy-regs-publication'
            or index.get('version') != 2 or not isinstance(index.get('families'), dict)):
        raise ValueError('Unsupported main publication')
    result = {}
    manifest_cache = {}
    for family_id, family in index['families'].items():
        if (not re.fullmatch(r'[a-z0-9-]+', family_id) or not isinstance(family, dict)
                or not isinstance(family.get('artifactDigest'), str)
                or not re.fullmatch(r'sha256:[a-f0-9]{64}', family['artifactDigest'])
                or not isinstance(family.get('tables'), dict)):
            raise ValueError('Invalid publication family')
        prefix = path(family['prefix'])
        if prefix != f"generations/{family_id}/{family['artifactDigest'][7:]}":
            raise ValueError('Family path differs from its generation')
        for file, table in family['tables'].items():
            id = table_id(file)
            if id in result or not isinstance(table, dict) or not size(table.get('rows')) or not size(table.get('byteSize')):
                raise ValueError('Duplicate table or invalid publication counts: ' + id)
            columns = schema(table.get('columns'))
            if (('members' in table and 'memberManifest' in table)
                    or ('members' in table and 'sha256' in table)
                    or ('sha256' in table and 'memberManifest' in table)):
                raise ValueError('Ambiguous publication member declaration: ' + id)
            if 'members' in table:
                members = table['members']
            elif 'memberManifest' in table:
                members = _resolve_externalized_members(
                    id, file, prefix, {**table, 'columns': columns},
                    fetcher=fetcher, manifest_cache=manifest_cache,
                )
            else:
                members = [{'key': file, **table}]
            if not isinstance(members, list) or not members:
                raise ValueError('Missing publication members: ' + id)
            parsed, keys = [], set()
            for member in members:
                if (not isinstance(member, dict) or not size(member.get('rows'))
                        or not size(member.get('byteSize')) or not digest(member.get('sha256'))):
                    raise ValueError('Invalid publication member: ' + id)
                key = path(member['key'])
                if (key in keys or not (key == file or key.startswith(id + '/'))
                        or not key.endswith('.parquet')):
                    raise ValueError('Duplicate or unrelated publication member: ' + id)
                keys.add(key)
                parsed.append({**member, 'url': BASE + '/' + prefix + '/' + key})
            if sum(m['rows'] for m in parsed) != table['rows'] or sum(m['byteSize'] for m in parsed) != table['byteSize']:
                raise ValueError('Publication members do not reconcile: ' + id)
            result[id] = {**table, 'members': parsed, 'columns': columns, 'family': family_id,
                          'artifactDigest': family['artifactDigest'], 'publishedAt': family.get('publishedAt'),
                          'recordUrl': BASE + '/' + prefix + '/artifact.json', 'kind': 'generation'}
    return result


def rulemaking_tables(pointer, manifest):
    if (not isinstance(pointer, dict) or pointer.get('format_version') != 2 or pointer.get('dataset') != 'rulemaking'
            or not re.fullmatch(r'snapshot_[a-zA-Z0-9]+', pointer.get('snapshot_id', ''))):
        raise ValueError('Unsupported rulemaking pointer')
    prefix = 'materialized/rulemaking/snapshots/' + pointer['snapshot_id']
    if (pointer.get('manifest_key') != prefix + '/manifest.json' or not isinstance(manifest, dict)
            or manifest.get('format_version') != 2 or manifest.get('dataset') != 'rulemaking'
            or manifest.get('snapshot_id') != pointer['snapshot_id'] or not isinstance(manifest.get('artifacts'), dict)):
        raise ValueError('Rulemaking manifest differs from pointer')
    result = {}
    native = manifest.get('etlReceipts')
    if native is not None:
        receipt = manifest['artifacts'].get(native.get('key')) if isinstance(native, dict) else None
        if (not isinstance(native, dict) or native.get('key') != 'etl_receipts.parquet'
                or not isinstance(native.get('generationId'), str) or not native['generationId']
                or native['generationId'] != manifest.get('run_id')
                or not isinstance(native.get('policies'), list) or not native['policies']
                or any(not isinstance(policy, dict) for policy in native['policies'])
                or not isinstance(receipt, dict) or receipt.get('visibility') != 'internal'
                or receipt.get('remote_key') != prefix + '/etl_receipts.parquet'
                or not size(receipt.get('rows')) or not size(receipt.get('bytes'))
                or not digest(receipt.get('sha256'))):
            raise ValueError('Invalid selected rulemaking receipts')
        manifest_digest = 'sha256:' + hashlib.sha256(json.dumps(manifest, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    for file, entry in manifest['artifacts'].items():
        if not isinstance(entry, dict) or entry.get('visibility') != 'public':
            continue
        id = table_id(file)
        if (entry.get('remote_key') != prefix + '/' + file or not size(entry.get('rows'))
                or not size(entry.get('bytes')) or not digest(entry.get('sha256'))):
            raise ValueError('Invalid rulemaking artifact: ' + id)
        result[id] = {'family': 'rulemaking', 'kind': 'rulemaking', 'rows': entry['rows'],
                      'checksum': entry['sha256'], 'recordUrl': BASE + '/' + pointer['manifest_key'],
                      'publishedAt': manifest.get('asserted_at'), 'snapshotId': pointer['snapshot_id'],
                      'members': [{'url': BASE + '/' + entry['remote_key'], 'rows': entry['rows'], 'byteSize': entry['bytes']}]}
        if native is not None:
            def selected(name, item):
                return {'key': name, 'rows': item['rows'], 'byteSize': item['bytes'],
                        'sha256': 'sha256:' + item['sha256'].removeprefix('sha256:')}
            result[id]['rulemakingSnapshot'] = {
                'pointer': dict(pointer), 'manifestDefinitionDigest': manifest_digest,
                'generationId': native['generationId'], 'subjects': [selected(file, entry)],
                'receipts': selected(native['key'], receipt),
            }
    return result


def comments_tables(receipt):
    if (not isinstance(receipt, dict) or receipt.get('format_version') != 1
            or not isinstance(receipt.get('files'), dict) or not isinstance(receipt.get('source'), dict)):
        raise ValueError('Unsupported comments publication')
    result = {}
    # Agency partitions duplicate the logical comments table.
    for file in ('comments.parquet', 'comments_index.parquet'):
        if file not in receipt['files']:
            continue
        entry = receipt['files'][file]
        id = table_id(file)
        if (not isinstance(entry, dict) or not size(entry.get('rows')) or not size(entry.get('bytes'))
                or not digest(entry.get('sha256')) or not isinstance(entry.get('etag'), str) or not entry['etag']):
            raise ValueError('Invalid comments file: ' + id)
        result[id] = {'family': 'comments', 'kind': 'comments', 'rows': entry['rows'],
                      'checksum': entry['sha256'], 'etag': entry['etag'], 'recordUrl': BASE + '/comments-publication.json',
                      'members': [{'url': BASE + '/' + file, 'rows': entry['rows'], 'byteSize': entry['bytes']}]}
    if 'comments' in result and 'comments_index' in result:
        result['comments'].update(columns=[['posted_date', 'VARCHAR']], dateIndex=BASE + '/comments_index.parquet',
                                  dateIndexETag=result['comments_index']['etag'])
    paired = [{'id': id, 'url': table['members'][0]['url'], 'rows': table['rows'],
               'byteSize': table['members'][0]['byteSize'], 'sha256': table['checksum'],
               'etag': table['etag']} for id, table in sorted(result.items())]
    for table in result.values(): table['coverageInputs'] = paired
    return result


def census(index, pointer, manifest, comments, *, fetcher=fetch):
    result = core_tables(index, fetcher=fetcher)
    # Sources gives the main publication precedence when a supplementary table migrates.
    for other in (rulemaking_tables(pointer, manifest), comments_tables(comments)):
        for id, table in other.items():
            result.setdefault(id, table)
    return result


def load(fetcher=fetch):
    index = fetcher('publication.v2.json')
    pointer = fetcher('materialized/rulemaking/latest.json')
    # Validate before using an externally supplied path.
    if not isinstance(pointer, dict) or not re.fullmatch(r'snapshot_[a-zA-Z0-9]+', pointer.get('snapshot_id', '')):
        raise ValueError('Invalid rulemaking pointer')
    expected_key = f"materialized/rulemaking/snapshots/{pointer['snapshot_id']}/manifest.json"
    if pointer.get('manifest_key') != expected_key:
        raise ValueError('Invalid rulemaking manifest path')
    manifest = fetcher(expected_key)
    comments = fetcher('comments-publication.json')
    return index, census(index, pointer, manifest, comments, fetcher=fetcher)


def census_digest(tables):
    return 'sha256:' + hashlib.sha256(json.dumps({id: {
        'family': t['family'], 'fingerprint': fingerprint(t['members']), 'rows': t['rows'],
        'schema': t.get('columns'), 'publicationSha256': t.get('checksum'),
        'artifactDigest': t.get('artifactDigest'),
        'publishedAt': t.get('publishedAt'), 'inputsFingerprint': inputs_fingerprint(t),
    } for id, t in sorted(tables.items())}, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
