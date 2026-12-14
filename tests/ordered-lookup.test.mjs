import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { parquetMetadata } from 'hyparquet';

const { outputFiles } = await build({
  stdin: {
    contents: [
      "export * from './lib/identity-order.ts';",
      "export * from './lib/reader.ts';",
      "export * from './lib/record-lookup.ts';",
      "export * from './lib/key-index.ts';",
    ].join('\n'),
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});

const mod = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const { footerOrderedBy, locateRecord, parseKeyIndexManifest, readPage, resetKeyIndexCache, resolveKeyIndex } = mod;

const FIXTURE_NAMES = [
  'ordered-keys',
  'ordered-composite',
  'ordered-claim-no-stats',
  'ordered-long-key',
  'unsorted-multipart-0',
  'unsorted-multipart-1',
  'unsorted-multipart.key_index',
  'empty',
];

const files = Object.fromEntries(
  FIXTURE_NAMES.map(name => {
    const buf = readFileSync(new URL(`./fixtures/lookup/${name}.parquet`, import.meta.url));
    const sha256 = 'sha256:' + createHash('sha256').update(buf).digest('hex');
    const metadata = parquetMetadata(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    return [name, { buf, sha256, metadata, rows: Number(metadata.num_rows) }];
  }),
);

let changed = '';
let reqLog = [];
const server = createServer((req, res) => {
  const name = req.url.slice(1);
  const item = files[name];
  if (!item) { res.writeHead(404).end(); return; }
  const etag = `"${changed === name ? 'changed' : name}"`;
  if (req.method === 'HEAD') {
    reqLog.push({ method: 'HEAD', name });
    res.writeHead(200, { ETag: etag, 'Content-Length': item.buf.length });
    res.end();
    return;
  }
  if (req.headers['if-match'] !== etag) { res.writeHead(412).end(); return; }
  const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
  if (!match) { res.writeHead(400).end(); return; }
  const start = +match[1], end = Math.min(+match[2], item.buf.length - 1);
  reqLog.push({ method: 'GET', name, start, end, bytes: end - start + 1 });
  res.writeHead(206, {
    ETag: etag,
    'Content-Range': `bytes ${start}-${end}/${item.buf.length}`,
    'Content-Length': end - start + 1,
  });
  res.end(item.buf.subarray(start, end + 1));
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const memberFor = (name, extra = {}) => ({
  url: `${base}/${name}`,
  rows: files[name].rows,
  byteSize: files[name].buf.length,
  sha256: files[name].sha256,
  etag: `"${name}"`,
  ...extra,
});

try {
  await test('footerOrderedBy accepts sorted claims with stats, rejects missing stats, deprecated bounds, U+FFFD and single-group tables', () => {
    assert.equal(footerOrderedBy(files['ordered-keys'].metadata, ['id']), true);
    assert.equal(footerOrderedBy(files['ordered-composite'].metadata, ['source_sha', 'line_num']), true);
    assert.equal(footerOrderedBy(files['ordered-claim-no-stats'].metadata, ['id']), false);
    assert.equal(footerOrderedBy(files['ordered-long-key'].metadata, ['id']), false);
    // Single-group table must return false without a sorting claim so it keeps the retained key map.
    const singleGroup = {
      row_groups: [{
        num_rows: 10n,
        columns: [{ meta_data: { path_in_schema: ['id'], num_values: 10n, statistics: { min_value: 'a', max_value: 'z' } } }],
      }],
    };
    assert.equal(footerOrderedBy(singleGroup, ['id']), false);
    // Disjoint unordered groups (like house summary tables) still prune to at most one group.
    const disjointUnordered = {
      row_groups: [
        { num_rows: 10n, columns: [{ meta_data: { path_in_schema: ['id'], num_values: 10n, statistics: { min_value: 'm', max_value: 'z' } } }] },
        { num_rows: 10n, columns: [{ meta_data: { path_in_schema: ['id'], num_values: 10n, statistics: { min_value: 'a', max_value: 'l' } } }] },
      ],
    };
    assert.equal(footerOrderedBy(disjointUnordered, ['id']), true);
    // Deprecated min/max without min_value/max_value is marked unsafe.
    const deprecatedStats = {
      row_groups: [
        { num_rows: 10n, columns: [{ meta_data: { path_in_schema: ['id'], num_values: 10n, statistics: { min: 'a', max: 'f' } } }] },
        { num_rows: 10n, columns: [{ meta_data: { path_in_schema: ['id'], num_values: 10n, statistics: { min: 'g', max: 'z' } } }] },
      ],
    };
    assert.equal(footerOrderedBy(deprecatedStats, ['id']), false);
    // Replacement character U+FFFD from truncated UTF-8 stats is rejected.
    const truncatedUtf8 = {
      row_groups: [
        { num_rows: 10n, columns: [{ meta_data: { path_in_schema: ['id'], num_values: 10n, statistics: { min_value: 'a', max_value: 'b\uFFFD' } } }] },
        { num_rows: 10n, columns: [{ meta_data: { path_in_schema: ['id'], num_values: 10n, statistics: { min_value: 'c', max_value: 'z' } } }] },
      ],
    };
    assert.equal(footerOrderedBy(truncatedUtf8, ['id']), false);
  });

  await test('sorted file skips full key map, resolves UTF-8 / duplicate / missing keys, and caches footers', async () => {
    const table = {
      id: 'ordered-keys',
      rows: files['ordered-keys'].rows,
      publicationIdentity: 'ordered-keys',
      columns: [{ name: 'id', type: 'VARCHAR' }, { name: 'payload', type: 'VARCHAR' }],
      members: [memberFor('ordered-keys')],
      recordIdentity: { columns: ['id'], basis: 'declared_main_key', uniqueness: 'unknown' },
    };
    reqLog = [];
    const found = await locateRecord(table, [{ column: 'id', value: 'k-0700' }]);
    assert.equal(found.status, 'found');
    assert.equal(found.row.payload, 'val-700');
    const firstReqs = reqLog.length;
    assert.ok(firstReqs <= 6, `expected <= 6 range requests on sorted lookup, got ${firstReqs}`);

    // Non-ASCII UTF-8 keys (accented and emoji) resolve cleanly on the warm cached footer.
    for (const [id, payload] of [['é-key', 'accented'], ['😀-key', 'emoji']]) {
      reqLog = [];
      const res = await locateRecord(table, [{ column: 'id', value: id }]);
      assert.equal(res.status, 'found');
      assert.equal(res.row.payload, payload);
    }

    // Duplicate key inside sorted file still reports ambiguous (never silently opens one row).
    const dup = await locateRecord(table, [{ column: 'id', value: 'dup-key' }]);
    assert.equal(dup.status, 'ambiguous');
    assert.equal(dup.row, undefined);
    assert.equal(dup.positions.length, 2);

    // Missing key returns missing with version confirmation.
    const miss = await locateRecord(table, [{ column: 'id', value: 'zzz-absent' }]);
    assert.equal(miss.status, 'missing');
    assert.deepEqual(miss.positions, []);

    // Stale ETag on a pruned/missing lookup is still refused via confirm().
    changed = 'ordered-keys';
    await assert.rejects(locateRecord(table, [{ column: 'id', value: 'zzz-absent-2' }]), /identity could not be checked/);
    changed = '';
  });

  await test('composite sorted identity with constant leading column prunes via sorting_columns claim', async () => {
    const table = {
      id: 'ordered-composite',
      rows: files['ordered-composite'].rows,
      publicationIdentity: 'ordered-composite',
      columns: [
        { name: 'source_sha', type: 'VARCHAR' },
        { name: 'line_num', type: 'INTEGER' },
        { name: 'payload', type: 'VARCHAR' },
      ],
      members: [memberFor('ordered-composite')],
      recordIdentity: { columns: ['source_sha', 'line_num'], basis: 'declared_main_key', uniqueness: 'unknown' },
    };
    const found = await locateRecord(table, [
      { column: 'source_sha', value: 'sha-const' },
      { column: 'line_num', value: '333' },
    ]);
    assert.equal(found.status, 'found');
    assert.equal(found.row.payload, 'line-333');
    const miss = await locateRecord(table, [
      { column: 'source_sha', value: 'sha-const' },
      { column: 'line_num', value: '9999' },
    ]);
    assert.equal(miss.status, 'missing');
  });

  await test('long >4KiB key fixture with dropped stats falls back cleanly and finds keys in that row group', async () => {
    const table = {
      id: 'ordered-long-key',
      rows: files['ordered-long-key'].rows,
      publicationIdentity: 'ordered-long-key',
      columns: [{ name: 'id', type: 'VARCHAR' }, { name: 'payload', type: 'VARCHAR' }],
      members: [memberFor('ordered-long-key')],
      recordIdentity: { columns: ['id'], basis: 'declared_main_key', uniqueness: 'unknown' },
    };
    const found = await locateRecord(table, [{ column: 'id', value: 'm-0100' }]);
    assert.equal(found.status, 'found');
    assert.equal(found.row.id, 'm-0100');
  });

  await test('key-locator index resolves unsorted multi-member tables, cross-member duplicates, missing keys, and stale-sha fallback', async () => {
    resetKeyIndexCache();
    const idx = files['unsorted-multipart.key_index'];
    const baseTable = {
      id: 'multipart-indexed',
      rows: files['unsorted-multipart-0'].rows + files['unsorted-multipart-1'].rows,
      publicationIdentity: 'multipart-indexed',
      columns: [{ name: 'id', type: 'VARCHAR' }, { name: 'payload', type: 'VARCHAR' }],
      members: [memberFor('unsorted-multipart-0'), memberFor('unsorted-multipart-1')],
      recordIdentity: { columns: ['id'], basis: 'declared_main_key', uniqueness: 'unknown' },
      keyIndex: {
        url: `${base}/unsorted-multipart.key_index`,
        byteSize: idx.buf.length,
        rows: idx.rows,
        sha256: idx.sha256,
        etag: '"unsorted-multipart.key_index"',
        columns: ['id'],
      },
    };

    // Hit in member 0: reads index + member 0 detail row (and renews member 1), never scans member 1's keys.
    reqLog = [];
    const hit0 = await locateRecord(baseTable, [{ column: 'id', value: 'rec-0001-hi' }]);
    assert.equal(hit0.status, 'found');
    assert.equal(hit0.row.payload, 'm0-swap-0');
    assert.ok(reqLog.some(r => r.name === 'unsorted-multipart.key_index'));
    assert.ok(reqLog.filter(r => r.name === 'unsorted-multipart-1').every(r => r.bytes === 1), 'untouched sibling member only gets 1-byte version check');

    // Hit in member 1: resolves cross-member global position directly into member 1.
    reqLog = [];
    const hit1 = await locateRecord(baseTable, [{ column: 'id', value: 'rec-9998-hi' }]);
    assert.equal(hit1.status, 'found');
    assert.equal(hit1.row.payload, 'm1-swap-250');
    assert.ok(reqLog.filter(r => r.name === 'unsorted-multipart-0').every(r => r.bytes === 1), 'untouched sibling member only gets 1-byte version check');

    // Cross-member duplicate key ('cross-dup' appears in member 0 and member 1) -> ambiguous!
    const dup = await locateRecord(baseTable, [{ column: 'id', value: 'cross-dup' }]);
    assert.equal(dup.status, 'ambiguous');
    assert.equal(dup.row, undefined);
    assert.equal(dup.positions.length, 2);

    // Missing key -> missing (zero full-member key scan; renews both target members).
    reqLog = [];
    const miss = await locateRecord(baseTable, [{ column: 'id', value: 'no-such-id' }]);
    assert.equal(miss.status, 'missing');
    assert.ok(reqLog.filter(r => r.name !== 'unsorted-multipart.key_index').every(r => r.bytes === 1));

    // Stale member sha256 mismatch causes key-index verification to decline and fall back seamlessly!
    const staleShaTable = {
      ...baseTable,
      publicationIdentity: 'multipart-stale-sha',
      members: [
        { ...baseTable.members[0], sha256: 'sha256:' + '0'.repeat(64) },
        baseTable.members[1],
      ],
    };
    const fallbackHit = await locateRecord(staleShaTable, [{ column: 'id', value: 'rec-9998-hi' }]);
    assert.equal(fallbackHit.status, 'found');
    assert.equal(fallbackHit.row.payload, 'm1-swap-250');
  });

  await test('cached footer still refuses stale empty members via confirm()', async () => {
    const table = {
      id: 'empty-confirm',
      rows: 0,
      publicationIdentity: 'empty-confirm',
      columns: [{ name: 'id', type: 'VARCHAR' }, { name: 'literal', type: 'VARCHAR' }],
      members: [memberFor('empty')],
    };
    const first = await readPage({ table, columns: ['id'], filters: [], cursor: 0, limit: 10 });
    assert.equal(first.done, true);
    changed = 'empty';
    await assert.rejects(readPage({ table, columns: ['id'], filters: [], cursor: 0, limit: 10 }), /identity could not be checked/);
    changed = '';
  });

  await test('key-index security/integrity guards: missing member sha256, digest-path mismatch, HEAD pin, index 412 fallback, and schema mismatch', async () => {
    resetKeyIndexCache();
    const idx = files['unsorted-multipart.key_index'];
    const validSha = idx.sha256;
    const validKey = `key-indexes/v1/${validSha.slice(7)}.parquet`;
    const memberBindings = [
      { sha256: files['unsorted-multipart-0'].sha256, rows: files['unsorted-multipart-0'].rows, byteSize: files['unsorted-multipart-0'].buf.length },
      { sha256: files['unsorted-multipart-1'].sha256, rows: files['unsorted-multipart-1'].rows, byteSize: files['unsorted-multipart-1'].buf.length },
    ];

    // Digest-path mismatch is rejected by parseKeyIndexManifest.
    const badManifest = parseKeyIndexManifest({
      format: 'spicy-regs-key-indexes',
      version: 1,
      tables: {
        bad: { key: `key-indexes/v1/${'a'.repeat(64)}.parquet`, sha256: validSha, byteSize: idx.buf.length, rows: idx.rows, identity: ['id'], members: memberBindings },
        good: { key: validKey, sha256: validSha, byteSize: idx.buf.length, rows: idx.rows, identity: ['id'], members: memberBindings },
      },
    });
    assert.equal(badManifest.tables.bad, undefined);
    assert.ok(badManifest.tables.good);

    // Missing member.sha256 must decline keyIndex and fall back cleanly.
    const noShaTable = {
      id: 'multipart-indexed',
      rows: idx.rows,
      publicationIdentity: 'multipart-no-sha',
      columns: [{ name: 'id', type: 'VARCHAR' }, { name: 'payload', type: 'VARCHAR' }],
      members: [memberFor('unsorted-multipart-0', { sha256: undefined }), memberFor('unsorted-multipart-1')],
      recordIdentity: { columns: ['id'], basis: 'declared_main_key', uniqueness: 'unknown' },
      keyIndex: { url: `${base}/unsorted-multipart.key_index`, byteSize: idx.buf.length, rows: idx.rows, sha256: validSha, columns: ['id'] },
    };
    assert.equal(await resolveKeyIndex(noShaTable), undefined);
    reqLog = [];
    const noShaHit = await locateRecord(noShaTable, [{ column: 'id', value: 'rec-0001-hi' }]);
    assert.equal(noShaHit.status, 'found');
    assert.ok(!reqLog.some(r => r.name === 'unsorted-multipart.key_index'));

    // Unpinned keyIndex (no etag) pins via HEAD, and a 412 on the index falls back seamlessly!
    const headPinnedTable = {
      ...noShaTable,
      publicationIdentity: 'multipart-head-pin',
      members: [memberFor('unsorted-multipart-0'), memberFor('unsorted-multipart-1')],
      keyIndex: { url: `${base}/unsorted-multipart.key_index`, byteSize: idx.buf.length, rows: idx.rows, sha256: validSha, columns: ['id'] },
    };
    reqLog = [];
    const headHit = await locateRecord(headPinnedTable, [{ column: 'id', value: 'rec-0001-hi' }]);
    assert.equal(headHit.status, 'found');
    assert.ok(reqLog.some(r => r.method === 'HEAD' && r.name === 'unsorted-multipart.key_index'));

    // Simulate index ETag changing (412 on index read) -> falls back to target table cleanly.
    changed = 'unsorted-multipart.key_index';
    const fallback412 = await locateRecord(
      { ...headPinnedTable, publicationIdentity: 'multipart-idx-412' },
      [{ column: 'id', value: 'rec-9998-hi' }],
    );
    changed = '';
    assert.equal(fallback412.status, 'found');
    assert.equal(fallback412.row.payload, 'm1-swap-250');

    // Schema type mismatch (table declares INTEGER while index has VARCHAR) declines index cleanly.
    const wrongTypeTable = {
      ...headPinnedTable,
      publicationIdentity: 'multipart-wrong-type',
      columns: [{ name: 'id', type: 'INTEGER' }, { name: 'payload', type: 'VARCHAR' }],
      keyIndex: { ...headPinnedTable.keyIndex, etag: '"unsorted-multipart.key_index"' },
    };
    const { lookupKeyIndex } = mod;
    assert.equal(await lookupKeyIndex(wrongTypeTable, [{ column: 'id', value: '123' }]), undefined);
  });
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
