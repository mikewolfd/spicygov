import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const built = await build({ entryPoints: ['lib/spicyregs-reference.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { readReferencePage, referenceTables, sourceLink } = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64'));
const table = referenceTables.find(t => t.alias === 'agency-stats');
const signal = new AbortController().signal;
const binding = {
  datasetId: 'urn:ddk:dataset:agency-stats', versionId: 'version', representationId: 'parquet', releaseId: 'release',
};
const result = {
  release: { id: binding.releaseId, membership: 'complete', selected: true }, fileVersion: 'd'.repeat(64),
  binding, catalogId: 'spicyregs', catalogSha256: 'a'.repeat(64), sourceMode: 'live_external', transport: 'ddk-exact-json-v1',
  status: 'ok', hasMore: true, nextCursor: 'opaque+/=', outcome: 'more', returned: 1, columns: Object.keys(table.fields),
  rows: [{ agency_code: 'EPA', comment_count: { $number: '9007199254740993' }, document_count: { $number: '16' }, docket_count: null }],
};

test('only reviewed reference tables can request data, and only from the public SpicyRegs route', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json(result));
  assert.deepEqual(referenceTables.map(t => t.alias).sort(), ['agency-monthly-volume', 'agency-stats', 'discovery-signals']);
  await assert.rejects(readReferencePage({ ...table, alias: 'comments' }, signal));
  assert.equal(fetch.mock.callCount(), 0);
  const page = await readReferencePage(table, signal);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://ddk.spicygov.ai/api/catalogs/spicyregs/reference?datasetId=urn%3Addk%3Adataset%3Aagency-stats');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.redirect, 'error');
  assert.deepEqual(page.rows, [['EPA', '—', '16', '9007199254740993']]);
  const link = new URL(sourceLink(table, page.version));
  assert.equal(link.searchParams.get('snapshot'), result.catalogSha256);
  assert.equal(link.searchParams.get('dataset'), binding.datasetId);
});

test('continuations carry the original catalog and stop if the release or file changes', async t => {
  let response = result;
  const fetch = t.mock.method(globalThis, 'fetch', () => Response.json(response));
  const page = await readReferencePage(table, signal);
  response = { ...result, hasMore: false, nextCursor: undefined, outcome: 'complete' };
  const next = () => readReferencePage(table, signal, page.version, page.nextCursor);
  assert.equal((await next()).nextCursor, undefined);
  const params = new URL(fetch.mock.calls[1].arguments[0]).searchParams;
  assert.equal(params.get('cursor'), result.nextCursor);
  assert.equal(params.get('catalogSha256'), result.catalogSha256);
  assert.equal(params.get('fileVersion'), result.fileVersion);
  await readReferencePage(table, signal, page.version);
  const first = new URL(fetch.mock.calls[2].arguments[0]).searchParams;
  assert.equal(first.get('fileVersion'), result.fileVersion);
  assert.equal(first.has('cursor'), false);
  const complete = response;
  for (const key of ['versionId', 'representationId', 'releaseId']) {
    const updated = { ...binding, [key]: 'changed' };
    response = { ...complete, binding: updated, release: { ...result.release, id: updated.releaseId } };
    await assert.rejects(next(), /changed/);
  }
  response = { ...complete, fileVersion: 'c'.repeat(64) };
  await assert.rejects(next(), /changed/);
  response = { ...complete, catalogSha256: 'b'.repeat(64) };
  await assert.rejects(next(), /changed/);
  for (const code of ['catalog_mismatch', 'file_version_mismatch', 'upstream_mutated']) {
    fetch.mock.mockImplementation(() => Response.json({ error: { code } }, { status: 409 }));
    await assert.rejects(next(), /changed/);
  }
  fetch.mock.mockImplementation(() => Response.json({ error: { code: 'read_failed' } }, { status: 409 }));
  await assert.rejects(next(), /could not load/);
});

test('only an explicit empty result means no rows', async t => {
  const empty = { ...result, outcome: 'exhausted_empty', hasMore: false, rows: [], returned: 0, nextCursor: undefined };
  let response = empty;
  t.mock.method(globalThis, 'fetch', () => Response.json(response));
  assert.deepEqual((await readReferencePage(table, signal)).rows, []);
  for (response of [
    { ...empty, status: 'unknown' }, { ...empty, outcome: 'incomplete' }, { ...empty, hasMore: true },
    { ...result, sourceMode: 'local' }, { ...result, binding: { ...binding, datasetId: 'other' } },
    { ...result, catalogId: 'other' }, { ...result, columns: [] }, { ...result, rows: [{}] },
    { ...result, rows: [{ ...result.rows[0], docket_count: 'not a count' }] },
    { ...result, binding: { ...binding, representationId: 123 } }, { ...result, fileVersion: null },
    { ...result, release: { ...result.release, id: 'other' } }, { ...result, release: { ...result.release, selected: false } },
    { ...result, nextCursor: undefined }, { ...result, returned: 2 }, { ...result, rows: Array(11).fill(result.rows[0]), returned: 11 },
  ]) await assert.rejects(readReferencePage(table, signal));
});
