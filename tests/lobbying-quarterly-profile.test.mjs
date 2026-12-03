import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';

async function load(path) {
  const { outputFiles } = await build({
    entryPoints: [path],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['react', 'react/jsx-runtime'],
    logLevel: 'silent',
  });
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', outputFiles[0].text)(
    createRequire(import.meta.url),
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

const { LobbyingQuarterlyProfile } = await load('components/lobbying-quarterly-profile.tsx');
const { DATA_BASE, defaultColumns, loadCollection } = await load('lib/catalog.ts');
const { readPage } = await load('lib/reader.ts');
const { readLocation } = await load('lib/explorer-location.ts');
const { rows } = JSON.parse(readFileSync(new URL('./fixtures/lobbying-quarterly-profiles.json', import.meta.url), 'utf8'));
const regDefs = JSON.parse(readFileSync(new URL('../content/coverage-definitions/regulation.json', import.meta.url), 'utf8'));
const definition = regDefs.tables.lobbying_quarterly_profiles;
const schemaColumns = definition.schema.map(([name, type]) => ({
  name,
  type,
  description: '',
}));
const table = {
  id: 'lobbying_quarterly_profiles',
  metadataState: 'current',
  columns: schemaColumns,
  publication: { recordUrl: 'https://data.spicygov.ai/generations/lobbying-quarterly-profiles/example/artifact.json' },
};
const catalog = [
  table,
  {
    id: 'lobbying_filings',
    metadataState: 'current',
    columns: [{ name: 'filing_uuid' }],
    artifactDigest: rows[0].source_table_generation,
    members: [{ sha256: rows[0].source_table_sha256.replace(/^sha256:/, '') }],
  },
];
const render = (row, extra = {}) =>
  renderToStaticMarkup(createElement(LobbyingQuarterlyProfile, { table, row, catalog, onOpen() {}, ...extra }));

function anchors(node) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(anchors);
  return [...(node.type === 'a' ? [node] : []), ...anchors(node.props?.children)];
}

test('real late amendment shows one reported estimate, change, exact filing and incomplete source scope', () => {
  const html = render(rows[0]);
  assert.match(html, /\$10,000\.00 USD \(reported estimate\)/);
  assert.match(html, /Amendment change in the reported estimate: \$1,000\.00 USD/);
  assert.match(html, /Original estimate: \$9,000\.00 USD/);
  assert.match(html, /One amendment restates the original quarter/);
  assert.match(html, /Incomplete retained window/);
  assert.match(html, /Registrant income/);
  assert.match(html, /In-house expenses/);
  assert.match(html, /Client IDs stay within their registrant/);
  assert.match(html, /3f7f004d-a850-4d8f-8e33-c8e89906822c/);
  assert.match(html, /https:\/\/lda\.gov\/filings\/public\/filing\/3f7f004d-a850-4d8f-8e33-c8e89906822c\/print\//);
  assert.equal((html.match(/>View publisher filing<\/a>/g) ?? []).length, 3);
  assert.doesNotMatch(html, /Original publisher filing/);
  assert.match(html, /Selected filing<\/strong> · Filing 3f7f004d/);
  assert.match(html, /Retained at cutoff \(not selected\)/);
  assert.match(html, /Filings excluded after cutoff: 0/);
  assert.match(html, /Source generation: sha256:/);
  assert.match(html, /Selected publication evidence/);
});

test('real expenses remain separate with accounting method and external-fee overlap explained', () => {
  const html = render(rows[1]);
  assert.match(html, /\$1,500,000\.00 USD \(reported estimate\)/);
  assert.match(html, /Amendment change in the reported estimate: \$500,000\.00 USD/);
  assert.match(html, /Original estimate: \$1,000,000\.00 USD/);
  assert.match(html, /Expense reporting method as filed: C/);
  assert.match(html, /expenses may include outside lobbying firm fees/i);
  assert.match(html, /Activity, issue and lobbyist records do not allocate filing amounts/);
});

test('unresolved competitors never produce a chosen amount and every witness stays accessible', () => {
  const html = render(rows[2]);
  assert.match(html, /Selection unresolved/);
  assert.match(html, /Several amendments compete/);
  assert.doesNotMatch(html, /USD \(reported estimate\)/);
  assert.doesNotMatch(html, /Amendment change in the reported estimate/);
  for (const witness of JSON.parse(rows[2].witnesses_json)) {
    assert.ok(html.includes(witness.filing_uuid));
  }
  assert.match(
    render({ ...rows[0], income: null, income_status: 'below_threshold_or_zero_unresolved' }),
    /A missing or below-threshold amount is not zero/,
  );
  // Corrupted unresolved or mismatched status rows never surface amendment change or "(reported estimate)".
  const badSelected = render({ ...rows[2], income_amendment_change: '100.00', income_status: 'reported_estimate' });
  assert.doesNotMatch(badSelected, /USD \(reported estimate\)|Amendment change in the reported estimate/);
  const missingAmount = render({ ...rows[0], income: null, income_amendment_change: null });
  assert.doesNotMatch(missingAmount, /No qualified amount \(reported estimate\)/);
});

test('stale metadata, unknown rules, prototype keys, malformed witnesses and unsafe URLs stay explicit', () => {
  for (const state of [undefined, 'loading', 'older-publication', 'missing', 'incompatible', 'unavailable', 'undocumented']) {
    const frozen = Object.freeze({ ...rows[0] });
    const html = render(frozen, { table: { ...table, metadataState: state } });
    assert.match(html, /quarterly interpretation is unavailable/);
    assert.doesNotMatch(html, /\$10,000/);
  }
  for (const change of [
    { selection_policy: 'unknown' },
    { selection_policy: null },
    { amount_basis: 'exact_spending' },
    { coverage_status: 'complete_population' },
  ]) {
    const html = render({ ...rows[0], ...change });
    assert.match(html, /quarterly interpretation is unavailable/);
    assert.doesNotMatch(html, /\$10,000/);
  }

  // Prototype property names stay unrecognized rather than resolving Object.prototype members.
  const protoHtml = render({
    ...rows[0],
    selection_status: 'constructor',
    selection_reason: 'constructor',
    income_status: 'toString',
    expenses_status: 'valueOf',
    filing_period: '',
  });
  assert.match(protoHtml, /Unrecognized selection status: constructor/);
  assert.match(protoHtml, /Unrecognized decision: constructor/);
  assert.match(protoHtml, /Unrecognized amount status: toString/);
  assert.match(protoHtml, /Unrecognized amount status: valueOf/);
  assert.match(protoHtml, /Empty source text/);

  // Unsafe URLs (non-HTTPS, credentialed, wrong host) and malformed / duplicate-key witnesses fail closed.
  for (const badUrl of [
    'javascript:alert(1)',
    'http://lda.gov/filings/public/filing/x/print/',
    'https://user:pass@lda.gov/filings/public/filing/x/print/',
    'https://evil.example/lda.gov',
  ]) {
    const html = render({ ...rows[0], selected_source_url: badUrl, witnesses_json: 'not-json' });
    assert.doesNotMatch(html, new RegExp(badUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(html, /Filing evidence could not be read/);
  }
  assert.doesNotMatch(
    render(rows[0], { table: { ...table, publication: { recordUrl: 'javascript:alert(1)' } } }),
    /javascript:/,
  );

  // Duplicate JSON keys and over-deep JSON in witnesses_json fail closed via exact-json validation.
  const dupWitnesses = '[{"filing_uuid":"a","filing_uuid":"b"}]';
  assert.match(render({ ...rows[0], witnesses_json: dupWitnesses }), /Filing evidence could not be read/);
  const deepWitnesses = '['.repeat(130) + ']'.repeat(130);
  assert.match(render({ ...rows[0], witnesses_json: deepWitnesses }), /Filing evidence could not be read/);
  assert.match(render({ ...rows[0], witnesses_json: '[]' }), /No retained filing witnesses/);

  // Missing or unavailable target filing table suppresses href links cleanly.
  for (const badCatalog of [
    [],
    [{ id: 'lobbying_filings', metadataState: 'incompatible', columns: [{ name: 'filing_uuid' }] }],
    [{ id: 'lobbying_filings', metadataState: 'current', recordsAvailable: false, columns: [{ name: 'filing_uuid' }] }],
  ]) {
    assert.doesNotMatch(render(rows[0], { catalog: badCatalog }), /\?table=lobbying_filings/);
  }
});

test('filing links route through explorer location and onOpen click handler', () => {
  let opened;
  const tree = LobbyingQuarterlyProfile({
    table,
    row: rows[0],
    catalog,
    onOpen: (...args) => { opened = args; },
  });
  const links = anchors(tree).filter(node =>
    node.props['aria-label'] === `Find in current archive (source pins match) for filing ${rows[0].selected_filing_uuid}`,
  );
  assert.ok(links.length >= 1);
  const loc = readLocation(new URL(links[0].props.href, 'https://spicygov.ai').search);
  assert.equal(loc.id, 'lobbying_filings');
  assert.deepEqual(loc.filters, [{ column: 'filing_uuid', value: rows[0].selected_filing_uuid }]);
  assert.equal(loc.detail, undefined);

  let prevented = false;
  links[0].props.onClick({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(opened, ['lobbying_filings', [{ column: 'filing_uuid', value: rows[0].selected_filing_uuid }]]);
});

test('only an exact generation and whole source file match qualify the archive link', () => {
  const target = catalog[1];
  assert.match(render(rows[0]), />Find in current archive \(source pins match\)<\/a>/);
  const otherDigest = 'sha256:' + '0'.repeat(64);
  for (const [row, candidate] of [
    [rows[0], { ...target, artifactDigest: otherDigest }],
    [rows[0], { ...target, members: [{ sha256: otherDigest }] }],
    [rows[0], { ...target, members: [{}] }],
    [rows[0], { ...target, members: [...target.members, { sha256: otherDigest }] }],
    [{ ...rows[0], source_table_generation: null }, target],
    [{ ...rows[0], source_table_sha256: '' }, target],
  ]) {
    const html = render(row, { catalog: [table, candidate] });
    assert.match(html, />Find in current archive<\/a>/);
    assert.doesNotMatch(html, /source pins match/);
    assert.match(html, />View publisher filing<\/a>/);
    assert.match(html, /Selected filing<\/strong>/);
  }
});

test('witness roles use the published selected and excluded IDs and keep unreadable cutoff evidence explicit', () => {
  const row = rows[0];
  const witnesses = JSON.parse(row.witnesses_json);
  const lateId = 'test-only-late-amendment';
  const withLateWitness = {
    ...row,
    witnesses_json: JSON.stringify([...witnesses, {
      filing_uuid: lateId, filing_type: '1A', dt_posted: '2026-11-14T00:00:00Z', income: '11000.000000',
    }]),
    excluded_filing_uuids_json: JSON.stringify([lateId]),
  };
  const html = render(withLateWitness);
  assert.match(html, /Filings excluded after cutoff: 1/);
  assert.match(html, /<li><p><strong>Excluded after cutoff<\/strong>[^<]*test-only-late-amendment.*?Income as reported: 11000\.000000 USD/);
  assert.match(html, /<li><p><strong>Selected filing<\/strong>/);
  assert.match(html, /<li><p><strong>Retained at cutoff \(not selected\)<\/strong>/);

  for (const field of [
    null, [lateId], 'broken', '{"id":"a","id":"b"}', '['.repeat(130) + ']'.repeat(130),
    '"id"', '["id", 1]', '[{"id":"id"}]',
  ]) {
    const unreadable = render({ ...withLateWitness, excluded_filing_uuids_json: field });
    assert.match(unreadable, /role="status">Cutoff exclusions could not be read/);
    assert.match(unreadable, /Cutoff role unavailable/);
    assert.match(unreadable, /11000\.000000 USD/);
    assert.doesNotMatch(unreadable, /Filings excluded after cutoff:|<strong>(Selected filing|Excluded after cutoff|Retained at cutoff)/);
  }
});

test('decimal text preserves amounts beyond JavaScript integer precision and fractional cents', () => {
  const html = render({ ...rows[0], income: '9007199254740993.1234', income_amendment_change: '-1.000001' });
  assert.match(html, /\$9,007,199,254,740,993\.1234 USD/);
  assert.match(html, /-\$1\.000001 USD/);
});

test('fixture columns, defaultColumns and unrelated tables match regulation schema', () => {
  const schemaNames = new Set(schemaColumns.map(c => c.name));
  for (const row of rows) {
    assert.deepEqual(new Set(Object.keys(row)), schemaNames);
  }
  assert.deepEqual(defaultColumns(table), [
    'client_name',
    'registrant_name',
    'filing_year',
    'filing_period',
    'income',
    'expenses',
    'selection_status',
  ]);
  for (const id of ['lobbying_filings', 'unrelated_table', 'constructor']) {
    assert.equal(
      renderToStaticMarkup(createElement(LobbyingQuarterlyProfile, {
        table: { ...table, id },
        row: rows[0],
        catalog,
        onOpen() {},
      })),
      '',
    );
  }
});

const sha256 = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

test('Explorer discovers, verifies, pages and renders a multipart quarterly publication offline', async t => {
  const { family, schema, note } = definition;
  const { id } = table;
  const prefix = 'generations/test-only-lobbying-quarterly-profiles';
  const files = new Map();
  const members = [
    [5, 'sha256:6e04c987abfa48945d567bbc166a7e823e60c107aece5fe1bd84c2803de5a78c'],
    [3, 'sha256:4d735ccfc47926ea5a7110942f16fcd6d36b017dfe7055c01879302429ebc385'],
  ].map(([rows, digest], index) => {
    const key = `lobbying-quarterly-profiles-part${index}.parquet`;
    const bytes = readFileSync(new URL(`./fixtures/${key}`, import.meta.url));
    assert.equal(sha256(bytes), digest);
    const etag = `"fixture-part${index}"`;
    files.set(`/${prefix}/${key}`, { bytes, etag });
    return { key, rows, byteSize: bytes.length, sha256: digest, etag };
  });
  const publishedTable = {
    rows: 8, byteSize: members.reduce((total, member) => total + member.byteSize, 0),
    columns: schema, members,
  };
  const artifactDigest = sha256(JSON.stringify(publishedTable));
  const publication = {
    version: 2,
    families: {
      [family]: { prefix, artifactDigest, tables: { [`${id}.parquet`]: publishedTable } },
    },
  };
  const matchingMetadata = {
    format: 'spicy-regs-explorer-metadata',
    version: 1,
    generatedAt: '2026-11-25T17:00:00Z',
    publication: { families: { [family]: artifactDigest } },
    tables: {
      [id]: {
        family, publicationSchema: schema, coverage: note,
        sourceStatus: 'documented', metadataStatus: 'documented',
        columns: [{ column_name: 'income', description: 'Source-reported income estimate in USD.' }],
      },
    },
    joins: [],
  };
  let metadata = matchingMetadata;
  const server = createServer((req, res) => {
    const file = files.get(req.url);
    if (!file) return res.writeHead(404).end();
    if (req.headers['if-match'] !== file.etag) return res.writeHead(412).end();
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (!range) return res.writeHead(416).end();
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : file.bytes.length - 1;
    if (start > end || end >= file.bytes.length) return res.writeHead(416).end();
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${file.bytes.length}`,
      'Content-Length': end - start + 1,
      ETag: file.etag,
    }).end(file.bytes.subarray(start, end + 1));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const loopback = `http://127.0.0.1:${server.address().port}`;
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, DATA_BASE);
    if (url.pathname === '/publication.v2.json') return Response.json(publication);
    if (url.pathname === '/explorer-metadata.v1.json') return Response.json(metadata);
    if (files.has(url.pathname)) return fetch(loopback + url.pathname, options);
    return new Response(null, { status: 404 });
  });

  let initialCatalog;
  const current = await loadCollection(undefined, value => { initialCatalog = value; });
  assert.equal(initialCatalog.tables[0].metadataState, 'loading');
  assert.equal(current.metadata.state, 'current');
  assert.equal(current.tables.length, 1);
  const discovered = current.tables[0];
  assert.equal(discovered.id, id);
  assert.equal(discovered.metadataState, 'current');
  assert.equal(discovered.artifactDigest, artifactDigest);
  assert.deepEqual(discovered.members.map(member => member.sha256), members.map(member => member.sha256));
  assert.deepEqual(discovered.columns.map(({ name, type }) => [name, type]), schema);
  assert.equal(discovered.columns.find(column => column.name === 'income').description, matchingMetadata.tables[id].columns[0].description);

  const request = { table: discovered, columns: ['profile_id'], filters: [], cursor: 0, limit: 2 };
  const fullRow = (dataset, position) => readPage({
    ...request, table: dataset, columns: dataset.columns.map(column => column.name), cursor: position, limit: 1,
  }).then(page => {
    assert.deepEqual(page.positions, [position]);
    return page.rows[0];
  });

  for (const [column, asc, desc] of [
    ['income', [3, 4, 5, 0, 7, 1, 2, 6], [1, 7, 0, 4, 5, 3, 2, 6]],
    ['expenses', [5, 1, 3, 2, 7, 0, 4, 6], [7, 2, 3, 1, 5, 0, 4, 6]],
    ['filing_period', [0, 2, 6, 3, 7, 4, 1, 5], [1, 5, 4, 3, 7, 0, 2, 6]],
  ]) {
    for (const [direction, expected] of [['asc', asc], ['desc', desc]]) {
      let cursor = 0;
      for (let offset = 0; offset < expected.length; offset += request.limit) {
        const page = await readPage({ ...request, cursor, sort: { column, direction } });
        assert.deepEqual(page.positions, expected.slice(offset, offset + request.limit), `${column} ${direction} offset ${offset}`);
        assert.equal(page.cursor, page.positions.at(-1) + 1);
        assert.equal(page.done, offset + request.limit === expected.length);
        cursor = page.cursor;
      }
    }
  }

  // A shared cursor can point to a row outside a changed filter. The cached
  // lookup and a fresh scan must compare that physical row using the same keys.
  const values = [rows[0].profile_id, 'test-only-high', 'test-only-tie', 'test-only-adjacent'];
  const filters = [{ column: 'profile_id', value: values[0], values }];
  for (const [column, cursor, expected] of [
    ['income', 5, [5, 0]],
    ['filing_period', 4, [7, 1]],
  ]) {
    const sorted = { ...request, filters, sort: { column, direction: 'asc' } };
    await readPage(sorted);
    const cachedProgress = [];
    const cached = await readPage({ ...sorted, cursor }, count => cachedProgress.push(count));
    assert.deepEqual(cached.positions, expected);
    assert.deepEqual(cachedProgress, [8]);

    await readPage({ ...sorted, sort: { column, direction: 'desc' } });
    const coldProgress = [];
    const cold = await readPage({ ...sorted, cursor }, count => coldProgress.push(count));
    assert.deepEqual(cold, cached);
    assert.deepEqual(coldProgress, [5, 8]);
  }

  const restatement = await fullRow(discovered, 0);
  const unresolved = await fullRow(discovered, 6);
  const cutoff = await fullRow(discovered, 4);
  assert.deepEqual(restatement, rows[0]);
  assert.deepEqual(unresolved, rows[2]);
  const renderCurrent = row => render(row, { table: discovered, catalog: current.tables });
  const restatementHtml = renderCurrent(restatement);
  assert.match(restatementHtml, /One amendment restates/);
  assert.match(restatementHtml, /\$10,000\.00 USD \(reported estimate\)/);
  assert.match(restatementHtml, /<strong>Selected filing<\/strong>/);
  const unresolvedHtml = renderCurrent(unresolved);
  assert.match(unresolvedHtml, /Several amendments compete/);
  assert.doesNotMatch(unresolvedHtml, /USD \(reported estimate\)/);
  const cutoffHtml = renderCurrent(cutoff);
  assert.match(cutoffHtml, /Filings excluded after cutoff: 1/);
  assert.match(cutoffHtml, /<strong>Excluded after cutoff<\/strong> · <span>Filing test-only-late-amendment<\/span>/);
  assert.match(cutoffHtml, /<strong>Selected filing<\/strong> · <span>Filing test-only-original<\/span>/);

  for (const state of ['older-publication', 'incompatible']) {
    metadata = structuredClone(matchingMetadata);
    if (state === 'older-publication') metadata.publication.families[family] = sha256('earlier test-only release');
    else metadata.tables[id].publicationSchema.pop();
    const fallback = await loadCollection();
    assert.equal(fallback.metadata.state, 'partial');
    const fallbackTable = fallback.tables[0];
    assert.equal(fallbackTable.metadataState, state);
    assert.deepEqual(fallbackTable.members, discovered.members);
    const raw = Object.freeze(await fullRow(fallbackTable, 0));
    const html = render(raw, { table: fallbackTable, catalog: fallback.tables });
    assert.match(html, /quarterly interpretation is unavailable.*See the raw fields below/);
    assert.doesNotMatch(html, /reported estimate|\$10,000|Selected filing/);
    assert.deepEqual(raw, restatement);
  }
});
