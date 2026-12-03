import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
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
const { defaultColumns } = await load('lib/catalog.ts');
const { readLocation } = await load('lib/explorer-location.ts');
const { rows } = JSON.parse(readFileSync(new URL('./fixtures/lobbying-quarterly-profiles.json', import.meta.url), 'utf8'));
const regDefs = JSON.parse(readFileSync(new URL('../content/coverage-definitions/regulation.json', import.meta.url), 'utf8'));
const schemaColumns = regDefs.tables.lobbying_quarterly_profiles.schema.map(([name, type]) => ({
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
  { id: 'lobbying_filings', metadataState: 'current', columns: [{ name: 'filing_uuid' }] },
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
    Array.isArray(node.props.children) && node.props.children.join('') === `Filing ${rows[0].selected_filing_uuid}`,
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
