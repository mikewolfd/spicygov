import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: { contents: "export * from './lib/home-tools'; export * from './lib/home-data';", resolveDir: process.cwd() },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { registerHomeTools, runHomeTool } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
globalThis.location = new URL('https://spicygov.ai/');
const bills = {
  id: 'congress_bills', label: 'Congressional bills', rows: 12, metadataState: 'current',
  summary: 'Introduced bills', coverage: 'Test scope', sources: [{ name: 'Congress.gov' }], inputs: [],
  columns: [{ name: 'congress', type: 'INTEGER' }, { name: 'title', type: 'VARCHAR' }],
  members: Array.from({ length: 12 }, (_, i) => ({ url: 'https://data.spicygov.ai/part-' + i })),
};
const download = { ...bills, id: 'download', label: 'Download', summary: 'congress bills' };
const load = async () => ({
  entries: [{ table: download, explorer: false }, { table: bills, explorer: true }],
  joins: [], warnings: ['Partial release'], metadata: 'partial',
});
const invoke = (name, input, read) => runHomeTool(name, input, new AbortController().signal, load, read);

test('homepage WebMCP registers only read tools and cleans up partial failures', async () => {
  const controller = new AbortController();
  const tools = [];
  assert.equal(await registerHomeTools({ registerTool(tool, { signal }) {
    assert.equal(signal, controller.signal);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.untrustedContentHint, true);
    tools.push(tool.name);
  } }, controller), true);
  assert.deepEqual(tools.sort(), ['get_dataset', 'preview_records', 'search_datasets']);
  assert.equal(await registerHomeTools({ async registerTool() { throw Error('blocked'); } }, controller), false);
  assert.equal(controller.signal.aborted, true);
});

test('dataset search prioritizes exact IDs and includes download-only records and warnings', async () => {
  const result = await invoke('search_datasets', { query: 'congress_bills' });
  assert.deepEqual(result.datasets.map(item => item.id), ['congress_bills', 'download']);
  assert.equal(result.datasets[1].explorer, null);
  assert.equal(result.datasets[0].source, 'https://spicygov.ai/sources/?table=congress_bills');
  assert.deepEqual(result.warnings, ['Partial release']);
  const next = await invoke('get_dataset', { table: 'download', page: 2 });
  assert.deepEqual(next.files, bills.members.slice(10));
  assert.equal(next.totalFiles, 12);
  assert.equal(next.nextPage, null);
  await assert.rejects(invoke('preview_records', { table: 'download' }), /Download only/);
});

test('preview uses bounded reads, preserves large integers and gives a filtered explorer link', async () => {
  const filters = [{ column: 'congress', value: '119' }];
  const result = await invoke('preview_records', { table: bills.id, filters }, async request => {
    assert.deepEqual(request.filters, filters);
    assert.equal(request.limit, 5);
    assert.ok(request.maxScanRows > 0);
    return { rows: [{ number: 9007199254740993n }], done: false };
  });
  assert.equal(result.complete, false);
  assert.equal(result.records[0].number, '9007199254740993');
  assert.deepEqual(JSON.parse(new URL(result.explorer).searchParams.get('where')), filters);
});

test('malformed requests never reach the reader or accept arbitrary URLs', async () => {
  await assert.rejects(invoke('search_datasets', { page: 0 }), /Invalid page/);
  await assert.rejects(invoke('get_dataset', { table: 'unknown' }), /unavailable/);
  await assert.rejects(invoke('get_dataset', { table: bills.id, url: 'https://example.com' }), /Unexpected/);
  for (const filters of [[{ column: 'unknown', value: '119' }], [{ column: 'congress', value: 'text' }], [{}]]) {
    await assert.rejects(invoke('preview_records', { table: bills.id, filters }), /Unknown field|valid INTEGER|Supply a column/);
  }
});

test('dataset details expose all keys for usable connections in both directions only', async () => {
  const join = {
    child: 'committee_referrals', parent: 'congress_bills',
    child_columns: ['session', 'number'], parent_columns: ['congress', 'bill_number'],
  };
  const catalog = await load();
  catalog.entries.push({ table: { ...bills, id: join.child }, explorer: true });
  catalog.joins = [
    join, { ...join, child: 'download' }, { ...join, child: 'missing' },
    { ...join, child_filter: { chamber: 'House' } },
    { ...join, normalization: { child_transforms: ['lower'] } },
    { ...join, directions: { forward: { available: false }, reverse: { available: false } } },
  ];
  const details = table => runHomeTool('get_dataset', { table }, new AbortController().signal, async () => catalog);
  const parent = await details(join.parent);
  assert.equal(parent.connections.length, 1);
  assert.equal(parent.connections[0].table, join.child);
  assert.deepEqual(parent.connections[0].fields, [
    { field: 'congress', targetField: 'session' }, { field: 'bill_number', targetField: 'number' },
  ]);
  const child = await details(join.child);
  assert.equal(child.connections.length, 1);
  assert.equal(child.connections[0].table, join.parent);
  assert.deepEqual(child.connections[0].fields[0], { field: 'session', targetField: 'congress' });
  assert.equal((await details('download')).connections.length, 0);
});
