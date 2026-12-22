import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
const { DATA_BASE, applyMetadata, defaultColumns, loadCollection } = await load('lib/catalog.ts');
const { bindFecCompatibility } = await load('lib/fec-compatibility.ts');
const { readPage } = await load('lib/reader.ts');
const { physicalPublicationIdentity, subjectBinding, versionBound } = await load('lib/reader-binding.ts');
const { bindExtraTables, descriptorIdentity, publicationDescriptor } = await load('lib/separate-publications.ts');
const { parseComments } = await load('lib/source-directory.ts');
const { mergePendingCatalog } = await load('lib/use-collection.ts');
const { makeHref, readLocation } = await load('lib/explorer-location.ts');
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
    summary: '',
    metadataState: 'current',
    columns: [{ name: 'filing_uuid' }],
    artifactDigest: rows[0].source_table_generation,
    members: [{ sha256: rows[0].source_table_sha256.replace(/^sha256:/, '') }],
  },
];
const render = (row, extra = {}) =>
  renderToStaticMarkup(createElement(LobbyingQuarterlyProfile, { table, row, catalog, onOpen() {}, ...extra }));

function elements(node, matches) {
  if (!node || typeof node !== 'object') return [];
  if (Array.isArray(node)) return node.flatMap(child => elements(child, matches));
  return [...(matches(node) ? [node] : []), ...elements(node.props?.children, matches)];
}
const anchors = node => elements(node, item => item.type === 'a');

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
  assert.match(html, /Retained filing — not selected/);
  assert.match(html, /Expense reporting method as filed: Not stated \(null\)/);
  assert.match(html, /Expense method: Not stated \(null\)/);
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

test('an amendment that leaves income unstated still shows the original estimate', () => {
  const row = rows[0];
  const witnesses = JSON.parse(row.witnesses_json).map(witness => ({
    ...witness,
    income: witness.filing_uuid === row.selected_filing_uuid ? null : '20000.000000',
  }));
  const html = render({
    ...row,
    income: null,
    income_status: 'source_null',
    original_income: '20000.000000',
    income_amendment_change: null,
    witnesses_json: JSON.stringify(witnesses),
  });
  assert.match(html, /<h3>Registrant income<\/h3><p>No qualified amount<\/p>/);
  assert.match(html, /Not stated by the source/);
  assert.match(html, /Original estimate: \$20,000\.00 USD\. No comparable amendment change is available\./);
  assert.doesNotMatch(html, /Amendment change in the reported estimate|\$0\.00 USD/);
});

test('a change in expense accounting method shows both estimates without a dollar change', () => {
  const row = rows[1];
  const witnesses = JSON.parse(row.witnesses_json).map(witness =>
    witness.filing_uuid === row.selected_filing_uuid ? { ...witness, expenses_method: 'B' } : witness);
  const html = render({
    ...row,
    expenses_method: 'B',
    expenses_amendment_change: null,
    witnesses_json: JSON.stringify(witnesses),
  });
  assert.match(html, /\$1,500,000\.00 USD \(reported estimate\)/);
  assert.match(html, /Original estimate: \$1,000,000\.00 USD\. No comparable amendment change is available\./);
  assert.match(html, /Expense reporting method as filed: B/);
  assert.match(html, /Expenses as reported: 1000000\.000000 USD · Expense method: C/);
  assert.doesNotMatch(html, /Amendment change in the reported estimate/);
});

test('unresolved competitors never produce a chosen amount and every witness stays accessible', () => {
  const html = render(rows[2]);
  assert.match(html, /Selection unresolved/);
  assert.match(html, /Several amendments compete/);
  assert.doesNotMatch(html, /USD \(reported estimate\)/);
  assert.doesNotMatch(html, /Amendment change in the reported estimate|No comparable amendment change/);
  for (const witness of JSON.parse(rows[2].witnesses_json)) {
    assert.ok(html.includes(witness.filing_uuid));
  }
  assert.match(
    render({ ...rows[0], income: null, income_status: 'below_threshold_or_zero_unresolved' }),
    /Missing, below-threshold, and zero entries yield no qualified estimate/,
  );
  // Corrupted unresolved or mismatched status rows never surface amendment change or "(reported estimate)".
  const badSelected = render({ ...rows[2], income_amendment_change: '100.00', income_status: 'reported_estimate' });
  assert.doesNotMatch(badSelected, /\(reported estimate\)|Amendment change in the reported estimate|No comparable amendment change/);
  const missingAmount = render({ ...rows[0], income: null });
  assert.match(missingAmount, /<h3>Registrant income<\/h3><p>No qualified amount<\/p>/);
  assert.match(missingAmount, /Original estimate: \$9,000\.00 USD\. No comparable amendment change is available\./);
  assert.doesNotMatch(missingAmount, /No qualified amount \(reported estimate\)/);
  assert.doesNotMatch(missingAmount, /Amendment change in the reported estimate/);
  const missingOriginal = render({ ...rows[0], original_income: null });
  assert.match(missingOriginal, /Original estimate: No qualified amount\. No comparable amendment change is available\./);
  assert.doesNotMatch(missingOriginal, /Amendment change in the reported estimate/);
  const invalidChange = render({ ...rows[0], income_amendment_change: 'unknown' });
  assert.match(invalidChange, /Original estimate: \$9,000\.00 USD\. No comparable amendment change is available\./);
  assert.doesNotMatch(invalidChange, /Amendment change in the reported estimate/);
});

test('an unresolved profile leaves the reported expense methods on their filing witnesses', () => {
  const row = rows[2];
  const witnesses = JSON.parse(row.witnesses_json).map(witness => ({ ...witness, expenses_method: 'A' }));
  const html = render({ ...row, expenses_method: null, witnesses_json: JSON.stringify(witnesses) });
  assert.match(html, /Selection unresolved/);
  assert.match(html, /Expense reporting method as filed: No filing selected/);
  assert.doesNotMatch(html, /Expense reporting method as filed: Not stated \(null\)/);
  assert.equal((html.match(/Expense method: A<\/p>/g) ?? []).length, 3);
});

test('an unresolved profile shows conflicting names on their individual filings', () => {
  const row = rows[2];
  const witnesses = JSON.parse(row.witnesses_json);
  witnesses[1] = { ...witnesses[1], client_name: 'Street Grace Inc.', registrant_name: 'Ascend Consulting LLC' };
  const html = render({ ...row, client_name: null, registrant_name: null, witnesses_json: JSON.stringify(witnesses) });
  assert.match(html, /Selection unresolved/);
  assert.match(html, /<strong>Client name unavailable for this selection<\/strong> · Registrant name unavailable for this selection<\/p>/);
  const items = html.match(/<li>.*?<\/li>/g);
  assert.equal(items?.length, witnesses.length);
  for (const [index, witness] of witnesses.entries()) {
    assert.ok(items[index].includes(`Filing ${witness.filing_uuid}`));
    assert.ok(items[index].includes(`<p>Client: ${witness.client_name} · Registrant: ${witness.registrant_name}</p>`));
  }
  const emptyNames = render({ ...row, client_name: '', registrant_name: '' });
  assert.match(emptyNames, /<strong>Empty source text<\/strong> · Registrant: Empty source text<\/p>/);
});

test('readable filing evidence shows any witnesses and warns when the count disagrees', () => {
  const row = rows[0];
  const missing = render({ ...row, witnesses_json: '[]' });
  assert.match(missing, /role="status">Filing evidence list is incomplete \(0 of 2 retained filings shown\)\. See witnesses_json in the raw fields\./);
  assert.doesNotMatch(missing, /No retained filing witnesses/);

  const empty = render({ ...row, filing_count: 0, witnesses_json: '[]' });
  assert.match(empty, /No retained filing witnesses\./);
  assert.doesNotMatch(empty, /Filing evidence list is incomplete/);

  const partial = render({ ...row, filing_count: 3 });
  assert.match(partial, /role="status">Filing evidence list is incomplete \(2 of 3 retained filings shown\)/);
  const list = partial.match(/<ol>(.*?)<\/ol>/)?.[1];
  assert.ok(list);
  assert.equal((list.match(/<li>/g) ?? []).length, 2);
  for (const witness of JSON.parse(row.witnesses_json)) {
    assert.ok(list.includes(witness.filing_uuid));
  }
  assert.doesNotMatch(partial, /No retained filing witnesses/);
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
    filing_count: witnesses.length + 1,
    witnesses_json: JSON.stringify([...witnesses, {
      filing_uuid: lateId, filing_type: '1A', dt_posted: '2026-11-14T00:00:00Z', income: '11000.000000',
    }]),
    excluded_filing_uuids_json: JSON.stringify([lateId]),
  };
  const html = render(withLateWitness);
  assert.match(html, /Filings excluded after cutoff: 1/);
  assert.match(html, /<li><p><strong>Excluded after cutoff<\/strong>[^<]*test-only-late-amendment.*?Income as reported: 11000\.000000 USD/);
  assert.match(html, /<li><p><strong>Selected filing<\/strong>/);
  assert.match(html, /<li><p><strong>Retained filing — not selected<\/strong>/);

  const unresolved = render({ ...withLateWitness, selection_status: 'unresolved' });
  assert.doesNotMatch(unresolved, /<strong>Selected filing<\/strong>/);

  for (const field of [
    null, [lateId], 'broken', '{"id":"a","id":"b"}', '['.repeat(130) + ']'.repeat(130),
    '"id"', '["id", 1]', '[{"id":"id"}]',
  ]) {
    const unreadable = render({ ...withLateWitness, excluded_filing_uuids_json: field });
    assert.match(unreadable, /role="status">Cutoff exclusions could not be read/);
    assert.match(unreadable, /Cutoff role unavailable/);
    assert.match(unreadable, /11000\.000000 USD/);
    assert.doesNotMatch(unreadable, /Filings excluded after cutoff:|<strong>(Selected filing|Excluded after cutoff|Retained filing)/);
  }
});

test('an undated amendment counts toward the decision without establishing cutoff presence', () => {
  const filingId = '00000000-0000-4000-8000-000000000001';
  const html = render({
    ...rows[2],
    client_name: undefined,
    registrant_name: undefined,
    expenses_method: undefined,
    termination_date: undefined,
    selection_status: 'unresolved',
    selection_reason: 'unresolved_posting_time',
    selected_filing_uuid: null,
    excluded_filing_uuids_json: '[]',
    filing_count: 1,
    amendment_count: 1,
    original_income: null,
    witnesses_json: JSON.stringify([{
      filing_uuid: filingId,
      filing_type: '1A',
      dt_posted: null,
    }]),
  });
  assert.match(html, /Selection unresolved\. A missing or anomalous posting date prevents selection\./);
  assert.match(html, /Amendments considered in this decision: 1/);
  assert.ok(html.includes(`<li><p><strong>Retained filing — not selected</strong> · Filing ${filingId}`));
  assert.match(html, /Posted: Not stated \(null\)/);
  assert.doesNotMatch(html, /Amendments at cutoff|Retained at cutoff|<strong>Selected filing<\/strong>/);
  assert.match(html, /Client name unavailable for this selection/);
  assert.match(html, /Registrant name unavailable for this selection/);
  assert.match(html, /Expense reporting method as filed: No filing selected/);
  assert.doesNotMatch(html, /Reported termination date/);
});

test('an original posted after the cutoff stays in the evidence when no original is eligible', () => {
  const html = render({
    ...rows[2],
    selection_reason: 'missing_original',
    filing_count: 2,
    amendment_count: 1,
    original_income: null,
    excluded_filing_uuids_json: '["late-orig-uuid"]',
    witnesses_json: JSON.stringify([
      { filing_uuid: 'late-orig-uuid', filing_type: 'Q1', dt_posted: '2026-11-14T00:00:00Z' },
      { filing_uuid: 'amendment-uuid', filing_type: '1A', dt_posted: '2026-06-20T00:00:00Z' },
    ]),
  });
  assert.match(html, /Selection unresolved\. No eligible original was available by this cutoff\./);
  assert.match(html, /<strong>Excluded after cutoff<\/strong> · Filing late-orig-uuid/);
  assert.match(html, /<strong>Retained filing — not selected<\/strong> · Filing amendment-uuid/);
  assert.doesNotMatch(html, /retained without its original report/);
});

test('witness fields distinguish omission, null, and empty text', () => {
  const html = render({
    ...rows[2],
    filing_count: 1,
    witnesses_json: JSON.stringify([{
      filing_uuid: 'test-only-partial-witness',
      income: null,
      expenses_method: '',
      registrant_name: null,
    }]),
  });
  assert.match(html, /Type: Field unavailable · Posted: Field unavailable<\/p>/);
  assert.match(html, /<p>Client: Field unavailable · Registrant: Not stated \(null\)<\/p>/);
  assert.match(html, /<p>Income as reported: Not stated \(null\) · Expenses as reported: Field unavailable · Expense method: Empty source text<\/p>/);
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
  const reducedTable = names => ({ ...table, columns: names.map(name => schemaColumns.find(column => column.name === name)) });
  assert.deepEqual(defaultColumns(reducedTable(['profile_id', 'scope_id', 'cutoff'])), ['profile_id', 'scope_id', 'cutoff']);
  assert.deepEqual(defaultColumns(reducedTable(['profile_id', 'income', 'cutoff'])), ['income']);
  assert.deepEqual(defaultColumns({ ...table, id: 'constructor' }), schemaColumns.slice(0, 6).map(column => column.name));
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

const pageUrl = new URL('../app/page.tsx', import.meta.url);
const { outputFiles: [explorerBundle] } = await build({
  stdin: { contents: readFileSync(pageUrl, 'utf8'), resolveDir: fileURLToPath(new URL('../app/', import.meta.url)), loader: 'tsx' },
  bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', write: false, keepNames: true,
  loader: { '.css': 'empty' },
  define: { 'import.meta.url': JSON.stringify(pageUrl.href) },
  external: ['react', 'react/jsx-runtime', '@/lib/use-collection', '@/lib/webmcp'],
});
const { outputFiles: [workerBundle] } = await build({
  entryPoints: ['lib/parquet.worker.ts'], bundle: true, platform: 'node', format: 'cjs', write: false,
  define: { 'import.meta.url': JSON.stringify(new URL('../lib/parquet.worker.ts', import.meta.url).href) },
});

// Run Explorer's full JSX and handlers with controlled workers and catalog snapshots.
// Commit layout work immediately and let tests advance passive effects separately.
function mountExplorer(location, collection, historyState = null, readProfile, { renderProfilePage, ...tableOptions } = {}) {
  const require = createRequire(import.meta.url);
  const react = require('react');
  const requests = [], workers = [], history = [], hooks = [], layout = [], passive = [];
  let cursor, dirty, rendering, tree, toolState, catalogRetry, renderedProfile;
  const enqueue = queue => (effect, deps) => {
    const index = cursor++;
    const prior = hooks[index];
    if (deps.every((dep, i) => Object.is(dep, prior?.deps[i])) && deps.length === prior?.deps.length) return;
    const slot = { deps };
    hooks[index] = slot;
    queue.push(() => {
      prior?.cleanup?.();
      slot.cleanup = effect();
    });
  };
  const mockedReact = {
    ...react,
    useLayoutEffect: (effect, deps) => rendering ? enqueue(layout)(effect, deps) : react.useLayoutEffect(effect, deps),
    useEffect: (effect, deps) => rendering ? enqueue(passive)(effect, deps) : react.useEffect(effect, deps),
    useRef: value => rendering ? (hooks[cursor++] ??= { current: value }) : react.useRef(value),
    useMemo(factory, deps) {
      if (!rendering) return react.useMemo(factory, deps);
      const i = cursor++, prior = hooks[i];
      if (deps.length !== prior?.deps.length || deps.some((dep,j) => !Object.is(dep,prior.deps[j])))
        hooks[i] = {deps, value:factory()};
      return hooks[i].value;
    },
    useState(value) {
      if (!rendering) return react.useState(value);
      const slot = hooks[cursor++] ??= { value: typeof value === 'function' ? value() : value };
      return [slot.value, update => {
        const next = typeof update === 'function' ? update(slot.value) : update;
        dirty ||= !Object.is(next, slot.value);
        slot.value = next;
      }];
    },
  };
  const modules = {
    react: mockedReact,
    '@/lib/use-collection': { useCollection(retry) { catalogRetry = retry; return collection; } },
    '@/lib/webmcp': {
      createExplorerOpenHandler() {},
      useExplorerTools(_catalog, snapshot) { toolState = snapshot; },
    },
  };
  const module = { exports: {} };
  const entries = [{ state: historyState, href: makeHref(location) }];
  let historyIndex = 0;
  const events = new Map();
  const urlFor = href => new URL(href, 'https://spicygov.ai');
  const window = {
    get location() { return urlFor(entries[historyIndex].href); },
    history: {
      get state() { return entries[historyIndex].state; },
      get length() { return entries.length; },
      pushState(state, _title, href) {
        entries.splice(++historyIndex, entries.length, { state, href });
        history.push(href);
      },
      replaceState(state, _title, href) {
        entries[historyIndex] = { state, href: href ?? entries[historyIndex].href };
        if (href !== undefined) history.push(href);
      },
      back() {
        if (!historyIndex) return;
        historyIndex--;
        events.get('popstate')?.();
      },
    },
    addEventListener(name, fn) { events.set(name, fn); },
    removeEventListener(name) { events.delete(name); },
  };
  class Worker {
    terminated = false;
    replies = [];
    constructor() { workers.push(this); }
    postMessage(request) { requests.push({ worker: this, request }); }
    terminate() { this.terminated = true; }
    async respond(request) {
      assert.equal(this.terminated, false);
      if (!this.scope) {
        this.scope = { postMessage: data => {
          this.replies.push(data);
          this.onmessage?.({ data });
        } };
        // Give each worker its own reader and lookup caches.
        new Function('require', 'self', workerBundle.text)(require, this.scope);
      }
      const start = this.replies.length;
      await this.scope.onmessage({ data: request });
      return this.replies.slice(start);
    }
  }
  new Function('require', 'module', 'exports', 'window', 'Worker', explorerBundle.text)(
    id => modules[id] ?? require(id), module, module.exports, window, Worker,
  );
  const Explorer = module.exports.default;
  function commit() {
    cursor = 0;
    dirty = false;
    rendering = true;
    tree = Explorer({readProfile, ...tableOptions});
    if (renderProfilePage) {
      const [profile] = elements(tree, item => item.type?.name === 'ProfilePage');
      renderedProfile = profile.type(profile.props).props;
    }
    rendering = false;
    for (const effect of layout.splice(0)) effect();
  }
  function settle() {
    do {
      for (const effect of passive.splice(0)) effect();
      if (dirty) commit();
    } while (passive.length);
  }
  commit();
  settle();
  return {
    requests, workers, history, window, commit, settle,
    get renderedProfile() { return renderedProfile; },
    get catalogRetry() { return catalogRetry; },
    setCollection(value) { collection = value; commit(); },
    get view() {
      const [sheet] = elements(tree, item => item.props?.open !== undefined &&
        elements(item.props.children, child => child.props?.className === 'record-sheet').length);
      assert.ok(sheet, 'Explorer renders the record Sheet');
      const [fullProfile] = elements(tree, item => item.type?.name === 'ProfilePage');
      const [profile] = elements(sheet, item => item.type?.name === 'LobbyingQuarterlyProfile');
      const [fields] = elements(sheet, item => item.type === 'dl' && item.props.className === 'record-fields');
      const [list] = elements(tree, item => item.type === 'table' && item.props.className === 'data-table');
      const [reload] = elements(tree, item => item.type === 'button' && item.props.children === 'Reload catalog');
      const [browse] = elements(tree, item => item.type?.name === 'SharedBrowse');
      const [chips] = elements(tree, item => item.props?.className === 'filter-chips');
      const [scroll] = elements(tree, item => item.props?.className === 'data-scroll');
      const [next] = elements(tree, item => item.props?.onClick?.name === 'nextPage');
      const visibleFields = new Map(elements(tree, item => item.props?.className === 'field-option').map(item => {
        const [checkbox, label] = item.props.children;
        return [label.props.children, checkbox.props];
      }));
      return {
        sheet, profile, fullProfile: fullProfile?.props, raw: fields ? renderToStaticMarkup(fields) : '',
        list: elements(list, item => item.type === 'tr' && item.props.onClick),
        filterChips: elements(chips, item => item.type === 'button'),
        listBusy: scroll?.props['aria-busy'],
        next, visibleFields,
        reload, browse: browse?.props.onOpen, toolState,
      };
    },
  };
}

test('Explorer opens the full sorted quarterly row in its drawer and browses to the selected filing', async () => {
  const bytes = readFileSync(new URL('./fixtures/lobbying-quarterly-profiles.parquet', import.meta.url));
  const dataset = {
    ...table,
    label: 'Quarterly lobbying profiles',
    summary: '',
    rows: 8,
    members: [{ url: `data:application/octet-stream;base64,${bytes.toString('base64')}`, rows: 8, byteSize: bytes.length }],
  };
  const request = {
    table: dataset, columns: defaultColumns(dataset), filters: [], cursor: 0, limit: 3,
    sort: { column: 'expenses', direction: 'asc' },
  };
  const first = await readPage(request);
  const listing = await readPage({ ...request, cursor: first.cursor });
  const location = { id: dataset.id, filters: [], cursor: first.cursor, view: 'records', sort: request.sort };
  const restatement = rows[1];
  const index = listing.rows.findIndex(row => row.client_name === restatement.client_name);
  assert.ok(index >= 0);
  const position = listing.positions[index];
  assert.ok(position > 0 && position !== index && position !== location.cursor);
  const summary = listing.rows[index];
  assert.equal(summary.witnesses_json, undefined);

  const availableTables = [dataset, catalog[1]];
  const explorer = mountExplorer(location, { tables: availableTables, joins: [] });
  const scan = explorer.requests.at(-1);
  assert.deepEqual(scan.request.sort, request.sort);
  assert.equal(scan.request.cursor, first.cursor);
  scan.worker.onmessage({ data: { type: 'result', ...listing } });
  explorer.settle();
  explorer.view.list[index].props.onClick();
  explorer.settle();
  assert.equal(explorer.view.sheet.props.open, true);
  assert.ok(explorer.view.raw.includes(summary.client_name));
  assert.equal(explorer.view.profile, undefined);

  const { worker, request: detail } = explorer.requests.at(-1);
  assert.deepEqual(detail, {
    table: dataset, columns: dataset.columns.map(column => column.name), filters: [], cursor: position, limit: 1,
  });
  worker.onmessage({ data: { type: 'result', ...await readPage(detail) } });
  explorer.settle();
  assert.equal(worker.terminated, true);
  const profile = explorer.view.profile;
  assert.equal(profile.props.table, dataset);
  assert.equal(profile.props.catalog, availableTables);
  assert.deepEqual(profile.props.row, restatement);
  assert.match(renderToStaticMarkup(profile), /Amendment change in the reported estimate: \$500,000\.00 USD/);

  const link = anchors(profile.type(profile.props)).find(node =>
    node.props['aria-label']?.endsWith(`for filing ${restatement.selected_filing_uuid}`));
  assert.ok(link);
  let prevented = false;
  link.props.onClick({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  explorer.settle();
  const filters = [{ column: 'filing_uuid', value: restatement.selected_filing_uuid }];
  assert.deepEqual(explorer.view.toolState.filters, filters);
  assert.equal(explorer.view.toolState.activeScanId, 2);
  assert.deepEqual(explorer.history, [makeHref({ id: 'lobbying_filings', filters, cursor: 0, view: 'records', from: dataset.label })]);
  assert.equal(explorer.view.sheet.props.open, false);
});

const sha256 = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const profileParts = [5, 3].map((rows, i) => ({
  rows, bytes: readFileSync(new URL(`./fixtures/lobbying-quarterly-profiles-part${i}.parquet`, import.meta.url)),
}));
const dataUrl = bytes => `data:application/octet-stream;base64,${bytes.toString('base64')}`;
const profileMembers = profileParts.map(({ rows, bytes }) => ({
  rows, byteSize: bytes.length, url: dataUrl(bytes),
}));
function profileRelease(name, members) {
  return {
    ...table, label: 'Quarterly lobbying profiles', summary: '',
    artifactDigest: sha256(name), rows: members.reduce((total, member) => total + member.rows, 0),
    members, recordIdentity: { columns: ['profile_id'] },
  };
}
const collectionFor = dataset => ({ tables: [dataset, catalog[1]], joins: [] });
const latestRead = explorer => explorer.requests.at(-1);
async function respondToLatest(explorer) {
  const { worker, request } = latestRead(explorer);
  const replies = await worker.respond(request);
  explorer.settle();
  return replies;
}

test('Explorer restarts sorted pagination at page 1 when a publication is replaced', async t => {
  const members = profileMembers;
  const a = profileRelease('A', members);
  const filters = [{ column: 'filing_year', value: '2025' }];
  const sort = { column: 'expenses', direction: 'asc' };
  const firstLocation = { id: a.id, view: 'records', filters, sort, cursor: 0 };
  const firstPage = await readPage({ table: a, columns: defaultColumns(a), filters, sort, cursor: 0, limit: 3 });
  assert.equal(firstPage.cursor, 4);
  assert.equal(firstPage.done, false);
  const secondLocation = { ...firstLocation, cursor: firstPage.cursor, trail: [0] };

  for (const { name, parts, positions, pending } of [
    { name: 'reordered', parts: [members[1], members[0]], positions: [0, 4, 6, 5, 2, 1, 3, 7], pending: false },
    { name: 'shrunk', parts: [members[1]], positions: [0, 2, 1], pending: true },
  ]) {
    await t.test(name, async () => {
      const b = profileRelease(name, parts);
      if (pending) assert.ok(b.rows < secondLocation.cursor);
      const explorer = mountExplorer(secondLocation, collectionFor(a));
      assert.equal(latestRead(explorer).request.cursor, secondLocation.cursor, 'initial page 2 link retains its cursor');
      const aPage = (await respondToLatest(explorer)).at(-1);
      assert.deepEqual(aPage.positions, [2, 7, 0, 4, 6]);
      assert.equal(explorer.view.toolState.complete, true);

      const readCount = explorer.requests.length;
      explorer.setCollection(collectionFor({ ...a }));
      explorer.settle();
      assert.equal(explorer.requests.length, readCount, 'unchanged binding retains page 2');
      assert.equal(explorer.window.location.searchParams.get('at'), '4');
      assert.equal(explorer.window.location.searchParams.get('prev'), '0');
      if (pending) {
        explorer.setCollection({ tables: [catalog[1]], joins: [], publicationsPending: true });
        explorer.settle();
        assert.equal(explorer.requests.length, readCount);
        assert.deepEqual(explorer.view.toolState.rows, []);
        assert.equal(explorer.view.toolState.complete, false);
        assert.equal(explorer.view.toolState.busy, true);
        assert.equal(explorer.view.toolState.error, '');
      }

      explorer.setCollection(collectionFor(b));
      assert.equal(explorer.view.toolState.complete, false);
      explorer.settle();
      const requests = explorer.requests.slice(readCount).map(({ request }) => request);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].table, b);
      assert.equal(requests[0].cursor, 0);
      assert.deepEqual(requests[0].filters, filters);
      assert.deepEqual(requests[0].sort, sort);
      assert.equal(explorer.window.history.length, 1);
      assert.deepEqual(explorer.history, [makeHref(firstLocation)]);
      assert.equal(explorer.window.location.search, new URL(makeHref(firstLocation), DATA_BASE).search);

      const page = (await respondToLatest(explorer)).at(-1);
      assert.equal(page.type, 'result');
      assert.deepEqual(page.positions, positions);
      const physical = await readPage({ table: b, columns: defaultColumns(b), filters, cursor: 0 });
      assert.deepEqual(explorer.view.toolState.rows, positions.map(position => physical.rows[position]));
      assert.deepEqual(explorer.view.list.map(row => Number(row.key)), positions);
      assert.equal(explorer.view.toolState.error, '');
      assert.equal(explorer.view.toolState.complete, true);
    });
  }

  await t.test('clears a trail at cursor zero', async () => {
    const explorer = mountExplorer({ ...firstLocation, trail: [0] }, collectionFor(a));
    await respondToLatest(explorer);
    const readCount = explorer.requests.length;
    explorer.setCollection(collectionFor(profileRelease('trail', members)));
    explorer.settle();
    assert.equal(explorer.requests.length, readCount + 1);
    assert.deepEqual(latestRead(explorer).request.filters, filters);
    assert.deepEqual(latestRead(explorer).request.sort, sort);
    assert.deepEqual(explorer.history, [makeHref(firstLocation)]);
    assert.equal((await respondToLatest(explorer)).at(-1).type, 'result');
  });

  await t.test('preserves an unavailable filter and waits for the user to remove it', async () => {
    const scopedFilters = [...filters, { column: 'filing_period', value: 'first_quarter' }];
    const explorer = mountExplorer({ ...firstLocation, filters: scopedFilters }, collectionFor(a));
    const original = (await respondToLatest(explorer)).at(-1);
    assert.ok(original.rows.length);
    assert.ok(original.rows.every(row => row.filing_period === 'first_quarter'));
    const readCount = explorer.requests.length;
    const b = {
      ...profileRelease('schema change', members),
      columns: a.columns.filter(column => !['expenses', 'filing_period'].includes(column.name)),
    };
    explorer.setCollection(collectionFor(b));
    explorer.settle();
    assert.equal(explorer.requests.length, readCount);
    const { toolState, listBusy, filterChips } = explorer.view;
    assert.deepEqual(toolState.rows, []);
    assert.deepEqual(toolState.filters, scopedFilters);
    assert.equal(toolState.complete, false);
    assert.equal(toolState.busy, false);
    assert.equal(listBusy, false);
    assert.equal(toolState.scanId, toolState.activeScanId);
    assert.match(toolState.error, /filing_period/);
    assert.equal(toolState.sort, undefined);
    assert.deepEqual(explorer.history, [makeHref({ ...firstLocation, filters: scopedFilters, sort: undefined })]);

    const periodChip = filterChips.find(chip => chip.key === 'filing_period');
    assert.ok(periodChip);
    periodChip.props.onClick();
    explorer.settle();
    assert.equal(explorer.requests.length, readCount + 1);
    assert.equal(latestRead(explorer).request.table, b);
    assert.deepEqual(latestRead(explorer).request.filters, filters);
    assert.equal(latestRead(explorer).request.sort, undefined);
    const recovered = (await respondToLatest(explorer)).at(-1);
    assert.equal(recovered.type, 'result');
    assert.ok(recovered.rows.length > original.rows.length);
    assert.deepEqual(explorer.view.toolState.rows, recovered.rows);
    assert.equal(explorer.view.toolState.complete, true);
    assert.equal(explorer.view.toolState.error, '');
    assert.deepEqual(explorer.view.filterChips.map(chip => chip.key), ['filing_year']);
  });
});

test('Explorer keeps a shared FEC page 2 through compatibility and metadata loading', async () => {
  const bytes = readFileSync(new URL('./fixtures/fec-main.parquet', import.meta.url));
  const { cases, program } = JSON.parse(readFileSync(new URL('./fixtures/fec-semantic-fixtures.json', import.meta.url)));
  const names = [...new Set([0, 2, 15, 16, 17].flatMap(i => Object.keys(cases[i].row)).concat('filing_key'))].sort();
  const raw = {
    id: 'fec_receipts', label: 'Receipts', summary: '', family: 'fec-query', rows: 6,
    artifactDigest: sha256(bytes), logicalId: 'urn:test:fec-query', metadataState: 'loading',
    columns: names.map(name => ({ name, type: 'VARCHAR', description: '' })),
    members: [{ url: dataUrl(bytes), rows: 6, byteSize: bytes.length, sha256: sha256(bytes) }],
  };
  const compatibility = {
    queryPin: { artifactDigest: raw.artifactDigest, logicalId: raw.logicalId },
    tableModes: { [raw.id]: ['header', 'native-file-number'] },
    logicalColumns: Object.keys(program.outputs).map(name => [
      name, name === 'filing_association_target_count' ? 'BIGINT' : name === 'filing_association_target_record_ids' ? 'VARCHAR[]' : 'VARCHAR',
    ]),
    decisionProgram: program, sha256: sha256(JSON.stringify(program)),
  };
  const enriched = applyMetadata(bindFecCompatibility([raw], compatibility), {
    generatedAt: '2026-10-16T00:00:00Z',
    publication: { families: { [raw.family]: raw.artifactDigest } },
    joins: [],
    tables: {
      [raw.id]: {
        family: raw.family, publicationSchema: raw.columns.map(c => [c.name, c.type]),
        metadataStatus: 'documented', sourceStatus: 'documented', sources: [], inputs: [],
        columns: [{ column_name: 'record_id', description: 'Receipt record identifier' }],
      },
    },
  }, compatibility);
  const [bound] = enriched.tables;
  assert.equal(bound.metadataState, 'current');
  assert.equal(bound.fecCompatibility, compatibility);
  assert.equal(physicalPublicationIdentity(bound), physicalPublicationIdentity(raw));
  assert.notEqual(subjectBinding(bound), subjectBinding(raw));

  const sort = { column: 'record_id', direction: 'asc' };
  const firstPage = await readPage({ table: raw, columns: defaultColumns(raw), filters: [], sort, cursor: 0, limit: 2 });
  assert.ok(firstPage.cursor > 0);
  const shared = { id: raw.id, view: 'records', filters: [], sort, cursor: firstPage.cursor, trail: [0] };
  const explorer = mountExplorer(shared, { tables: [], joins: [] });
  assert.equal(explorer.requests.length, 0);
  explorer.setCollection({ tables: [raw], joins: [], publicationsPending: true });
  explorer.settle();
  const rawRead = latestRead(explorer).request;
  assert.equal(rawRead.table, raw);
  assert.equal(rawRead.cursor, shared.cursor);
  const rawPage = (await respondToLatest(explorer)).at(-1);
  assert.equal(rawPage.type, 'result');
  assert.ok(rawPage.rows.length);
  const readCount = explorer.requests.length;

  explorer.setCollection({ ...enriched, publicationsPending: false });
  assert.deepEqual(explorer.view.toolState.rows, []);
  explorer.settle();
  assert.equal(explorer.requests.length, readCount + 1);
  const upgradedRead = latestRead(explorer).request;
  assert.equal(upgradedRead.table, bound);
  assert.equal(upgradedRead.cursor, shared.cursor);
  assert.deepEqual(upgradedRead.sort, sort);
  assert.deepEqual(readLocation(explorer.window.location.search), { ...shared, from: undefined });
  assert.deepEqual(explorer.history, []);
  assert.equal(explorer.window.history.state.publicationId, physicalPublicationIdentity(raw));
  const boundPage = (await respondToLatest(explorer)).at(-1);
  assert.equal(boundPage.type, 'result');
  assert.deepEqual(boundPage.positions, rawPage.positions);
  assert.equal(explorer.view.toolState.complete, true);
  assert.equal(explorer.view.toolState.error, '');
});

test('Explorer Back keeps pagination within a publication and resets stale history before reading a replacement', async () => {
  const a = profileRelease('A', profileMembers);
  const b = profileRelease('B', [...profileMembers].reverse());
  const publicationA = physicalPublicationIdentity(a);
  const publicationB = physicalPublicationIdentity(b);
  const start = { id: a.id, view: 'records', filters: [], sort: { column: 'expenses', direction: 'asc' }, cursor: 0, trail: [] };
  const explorer = mountExplorer(start, collectionFor(a));
  const currentLocation = () => readLocation(explorer.window.location.search);
  async function nextPage() {
    // Use two records per page so the small Parquet fixture spans three pages.
    const { worker, request } = latestRead(explorer);
    const page = await readPage({ ...request, limit: 2 });
    assert.equal(page.done, false);
    worker.onmessage({ data: { type: 'result', ...page } });
    explorer.settle();
    assert.equal(explorer.view.next.props.disabled, false);
    explorer.view.next.props.onClick();
    explorer.settle();
    assert.equal(explorer.window.history.state.publicationId, publicationA);
    assert.equal(latestRead(explorer).request.cursor, page.cursor);
    return currentLocation();
  }
  const second = await nextPage();
  assert.ok(second.cursor > 0);
  assert.deepEqual(second.trail, [0]);
  const third = await nextPage();
  assert.ok(third.cursor > 0 && third.cursor !== second.cursor);
  assert.deepEqual(third.trail, [0, second.cursor]);
  assert.equal(explorer.window.history.length, 3);

  explorer.window.history.back();
  explorer.settle();
  assert.deepEqual(currentLocation(), second);
  assert.equal(explorer.window.history.state.publicationId, publicationA);
  assert.equal(latestRead(explorer).request.cursor, second.cursor);
  assert.deepEqual(await nextPage(), third);

  const beforeReplacement = explorer.requests.length;
  explorer.setCollection(collectionFor(b));
  explorer.settle();
  const resetLocation = { ...third, cursor: 0, trail: [] };
  assert.deepEqual(currentLocation(), resetLocation);
  assert.equal(explorer.window.history.state.publicationId, publicationB);
  assert.equal((await respondToLatest(explorer)).at(-1).type, 'result');
  const beforeBack = explorer.requests.length;
  explorer.window.history.back();
  assert.deepEqual(currentLocation(), resetLocation);
  assert.equal(explorer.window.history.state.publicationId, publicationB);
  assert.equal(explorer.window.history.length, 3);
  assert.equal(explorer.requests.length, beforeBack);
  explorer.settle();
  const replacementReads = explorer.requests.slice(beforeReplacement).map(({ request }) => request);
  assert.equal(replacementReads.length, 2);
  for (const request of replacementReads) {
    assert.equal(request.table, b);
    assert.equal(request.cursor, 0);
    assert.deepEqual(request.sort, start.sort);
  }
  assert.equal((await respondToLatest(explorer)).at(-1).type, 'result');
  assert.equal(explorer.view.toolState.error, '');
});

test('Explorer reload resets a saved cursor before reading a replacement publication', async () => {
  const a = profileRelease('A', profileMembers);
  const filters = [{ column: 'filing_year', value: '2025' }];
  const sort = { column: 'expenses', direction: 'asc' };
  const start = { id: a.id, view: 'records', filters, sort, cursor: 0 };
  const first = await readPage({ table: a, columns: defaultColumns(a), filters, sort, cursor: 0, limit: 3 });
  const saved = { ...start, cursor: first.cursor, trail: [0] };
  assert.ok(saved.cursor > profileMembers[1].rows);

  for (const [name, members] of [
    ['reordered', [...profileMembers].reverse()],
    ['shorter', [profileMembers[1]]],
  ]) {
    const b = profileRelease(name, members);
    const explorer = mountExplorer(saved, collectionFor(b), { publicationId: physicalPublicationIdentity(a) });
    assert.equal(explorer.window.location.search, makeHref(start).slice(1), name);
    assert.equal(explorer.window.history.state.publicationId, physicalPublicationIdentity(b));
    assert.equal(explorer.requests.length, 1);
    const { request } = explorer.requests[0];
    assert.equal(request.table, b);
    assert.equal(request.cursor, 0);
    assert.deepEqual(request.sort, sort);
    assert.deepEqual(request.filters, filters);
    assert.equal((await respondToLatest(explorer)).at(-1).type, 'result');
  }
});

test('Explorer Back drops a retired sort from a saved page-one URL before reading', async () => {
  const a = profileRelease('A', profileMembers);
  const b = { ...profileRelease('B', profileMembers), columns: a.columns.filter(column => column.name !== 'expenses') };
  const start = { id: a.id, view: 'records', filters: [], sort: { column: 'expenses', direction: 'asc' }, cursor: 0 };
  const explorer = mountExplorer(start, collectionFor(a), { publicationId: physicalPublicationIdentity(a) });
  const { worker, request } = latestRead(explorer);
  const first = await readPage({ ...request, limit: 2 });
  worker.onmessage({ data: { type: 'result', ...first } });
  explorer.settle();
  explorer.view.next.props.onClick();
  explorer.settle();

  explorer.setCollection(collectionFor(b));
  explorer.settle();
  const beforeBack = explorer.requests.length;
  explorer.window.history.back();
  explorer.settle();

  assert.equal(explorer.window.location.search, makeHref({ ...start, sort: undefined }).slice(1));
  assert.equal(explorer.window.history.state.publicationId, physicalPublicationIdentity(b));
  assert.equal(explorer.requests.length, beforeBack + 1);
  const { request: back } = explorer.requests[beforeBack];
  assert.equal(back.table, b);
  assert.equal(back.cursor, 0);
  assert.equal(back.sort, undefined);
  assert.equal((await respondToLatest(explorer)).at(-1).type, 'result');
  assert.equal(explorer.view.toolState.error, '');
});

test('Explorer resumes page two after metadata recovers for the same separate publication', async () => {
  const [raw] = parseComments({ format_version: 1, source: {}, files: {
    'comments.parquet': { rows: 75, bytes: 1200, sha256: sha256('comments fixture'), etag: '"comments-v1"' },
  } });
  const descriptor = publicationDescriptor(raw);
  const publicationIdentity = await descriptorIdentity(descriptor);
  const publicationSchema = [['comment_id', 'VARCHAR']];
  const details = { family: raw.family, publicationIdentity, publicationSchema };
  const metadata = { tables: { [raw.id]: details }, extra_tables: { [raw.id]: { ...details, descriptor } } };
  const [readable] = await bindExtraTables([raw], metadata);
  const [paused] = await bindExtraTables([raw], null);
  assert.equal(readable.recordsAvailable, true);
  assert.equal(paused.recordsAvailable, false);
  assert.deepEqual(paused.columns, []);

  const sort = { column: 'comment_id', direction: 'asc' };
  const saved = { id: raw.id, view: 'records', filters: [], cursor: 25, trail: [0], sort };
  const href = makeHref(saved).slice(1);
  const explorer = mountExplorer(saved, collectionFor(readable));
  assert.equal(explorer.window.location.search, href);
  assert.equal(explorer.requests.length, 1);
  assert.equal(explorer.requests[0].request.cursor, saved.cursor);

  explorer.setCollection(collectionFor(paused));
  explorer.settle();
  assert.equal(explorer.window.location.search, href);
  assert.equal(explorer.requests.length, 1);
  assert.match(explorer.view.toolState.error, /Records are paused/);

  explorer.setCollection(collectionFor(readable));
  explorer.settle();
  assert.equal(explorer.window.location.search, href);
  assert.equal(explorer.window.history.state.publicationId, physicalPublicationIdentity(readable));
  assert.equal(explorer.requests.length, 2);
  const { request } = explorer.requests[1];
  assert.equal(request.table, readable);
  assert.equal(request.cursor, saved.cursor);
  assert.deepEqual(request.sort, sort);
});

test('Explorer reconciles selected fields with the replacement publication', async t => {
  const a = profileRelease('A', profileMembers);
  const removed = ['expenses', 'filing_period'];
  const b = { ...profileRelease('B', profileMembers), columns: a.columns.filter(column => !removed.includes(column.name)) };
  for (const { label, selected, expected } of [
    { label: 'retains surviving fields', selected: ['income', 'expenses'], expected: ['income'] },
    { label: 'uses defaults when every selected field is removed', selected: removed, expected: defaultColumns(b) },
  ]) {
    await t.test(label, async () => {
      const explorer = mountExplorer({ id: a.id, view: 'records', filters: [], cursor: 0 }, collectionFor(a));
      for (const name of defaultColumns(a).filter(name => !selected.includes(name))) {
        const field = explorer.view.visibleFields.get(name);
        assert.equal(field.checked, true);
        assert.equal(field.disabled, false);
        field.onCheckedChange(false);
        explorer.settle();
      }
      assert.deepEqual(latestRead(explorer).request.columns, defaultColumns(a).filter(name => selected.includes(name)));
      assert.equal((await respondToLatest(explorer)).at(-1).type, 'result');
      const readCount = explorer.requests.length;
      explorer.setCollection(collectionFor(b));
      explorer.settle();
      assert.equal(explorer.requests.length, readCount + 1);
      assert.equal(latestRead(explorer).request.table, b);
      assert.deepEqual(latestRead(explorer).request.columns, expected);
      assert.deepEqual(explorer.view.toolState.columns, expected);
      assert.deepEqual([...explorer.view.visibleFields].filter(([, field]) => field.checked).map(([name]) => name).sort(), [...expected].sort());
      const page = (await respondToLatest(explorer)).at(-1);
      assert.equal(page.type, 'result');
      assert.equal(page.rows.length, b.rows);
      assert.deepEqual(Object.keys(page.rows[0]).sort(), [...expected].sort());
      assert.equal(explorer.view.toolState.complete, true);
      assert.equal(explorer.view.toolState.error, '');
    });
  }
});

test('Explorer cancels active exact lookups and reuses idle lookup caches until publication replacement', async t => {
  const files = new Map();
  const members = profileParts.map(({ rows, bytes }, i) => {
    const url = `${DATA_BASE}/test/quarterly-part${i}.parquet`;
    const etag = `test-quarterly-part${i}`;
    files.set(url, { bytes, etag });
    return { url, etag, rows, byteSize: bytes.length };
  });
  const fetch = t.mock.method(globalThis, 'fetch', async (input, init) => {
    const { bytes, etag } = files.get(String(input));
    const headers = new Headers(init.headers);
    assert.equal(headers.get('If-Match'), `"${etag}"`);
    const [, first, last] = /^bytes=(\d+)-(\d*)$/.exec(headers.get('Range'));
    const start = Number(first), end = last ? Number(last) : bytes.length - 1;
    return new Response(bytes.subarray(start, end + 1), { status: 206, headers: {
      ETag: `"${etag}"`, 'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
    } });
  });
  const a = profileRelease('lookup A', members);
  const b = profileRelease('lookup B', [members[1]]);
  const location = { id: a.id, cursor: 0, filters: [], view: 'records' };
  const explorer = mountExplorer(location, collectionFor(a));
  const open = (row = rows[0]) => {
    explorer.view.browse(a.id, [{ column: 'profile_id', value: row.profile_id }], undefined, true);
    explorer.settle();
    assert.equal(explorer.window.history.state.explorerReturn, true);
    assert.equal(latestRead(explorer).request.type, 'lookup');
    return latestRead(explorer);
  };
  const close = () => {
    explorer.view.sheet.props.onOpenChange(false);
    explorer.settle();
    assert.equal(explorer.window.location.searchParams.get('detail'), null);
    assert.equal(explorer.view.sheet.props.open, false);
  };

  await respondToLatest(explorer);
  const active = open();
  const { onmessage, onerror } = active.worker;
  const late = active.worker.respond(active.request);
  close();
  assert.equal(active.worker.terminated, true);
  assert.equal(active.worker.onmessage, null);
  assert.equal(active.worker.onerror, null);
  const lateResult = (await late).at(-1);
  assert.equal(lateResult.status, 'found');
  onmessage({ data: lateResult });
  onerror();
  explorer.settle();
  assert.equal(explorer.view.sheet.props.open, false);
  assert.equal(explorer.view.profile, undefined);

  await respondToLatest(explorer);
  const cold = open();
  assert.notEqual(cold.worker, active.worker);
  const beforeCold = fetch.mock.callCount();
  const coldReplies = await respondToLatest(explorer);
  const coldFetches = fetch.mock.callCount() - beforeCold;
  assert.equal(coldReplies.filter(reply => reply.type === 'progress').at(-1)?.scanned, a.rows);
  assert.deepEqual(explorer.view.profile.props.row, rows[0]);

  close();
  assert.equal(cold.worker.terminated, false);
  assert.equal(cold.worker.onmessage, null);
  assert.equal(cold.worker.onerror, null);
  await respondToLatest(explorer);
  const workerCount = explorer.workers.length;
  assert.equal(open().worker, cold.worker);
  assert.equal(explorer.workers.length, workerCount);
  const beforeWarm = fetch.mock.callCount();
  const warmReplies = await respondToLatest(explorer);
  assert.deepEqual(warmReplies, [coldReplies.at(-1)], 'the cached key map avoids a second population scan');
  assert.ok(fetch.mock.callCount() - beforeWarm < coldFetches);
  assert.deepEqual(explorer.view.profile.props.row, rows[0]);

  close();
  await respondToLatest(explorer);
  explorer.setCollection(collectionFor(b));
  explorer.settle();
  assert.equal(cold.worker.terminated, true, 'replacement disposes the completed lookup worker');
  await respondToLatest(explorer);
  const replacement = open();
  assert.notEqual(replacement.worker, cold.worker);
  assert.equal(replacement.request.table, b);
  const replacementReplies = await respondToLatest(explorer);
  assert.equal(replacementReplies.filter(reply => reply.type === 'progress').at(-1)?.scanned, b.rows);
  assert.equal(replacementReplies.at(-1).status, 'missing');
  assert.equal(explorer.view.profile, undefined);
  assert.ok(!explorer.view.raw.includes(rows[0].profile_id));

  close();
  await respondToLatest(explorer);
  assert.equal(open(rows[2]).worker, replacement.worker);
  const changed = (await respondToLatest(explorer)).at(-1);
  assert.equal(changed.status, 'found');
  assert.deepEqual(changed.positions, [1]);
  assert.deepEqual(explorer.view.profile.props.row, rows[2]);
});

test('Explorer keeps list positions, record details and exact lookups in their publication generation', async t => {
  function generation(name, row, position, amount) {
    const digest = sha256(name);
    const prefix = `${DATA_BASE}/generations/lobbying-quarterly-profiles/${digest.slice(7)}`;
    const dataset = {
      ...table, label: `Quarterly lobbying profiles ${name}`, summary: '',
      artifactDigest: digest, publicationIdentity: digest, rows: 8,
      members: [{ url: `${prefix}/${table.id}.parquet`, rows: 8, byteSize: 1024, sha256: sha256(JSON.stringify(row)) }],
      publication: { recordUrl: `${prefix}/artifact.json` },
      recordIdentity: { columns: ['profile_id'] },
    };
    const summary = Object.fromEntries(defaultColumns(dataset).map(column => [column, row[column]]));
    return {
      dataset, row, position, amount,
      collection: { tables: [dataset, catalog[1]], joins: [], warnings: ['Reload to check for a newer publication.'] },
      listResult: { type: 'result', rows: [summary], positions: [position], cursor: position + 1, done: true },
      detailResult: { type: 'result', rows: [row], positions: [position], cursor: position + 1, done: true },
      lookupResult: { type: 'lookup', status: 'found', row, positions: [position], cursor: dataset.rows },
    };
  }
  const a = generation('A', rows[0], 4, '$10,000.00');
  const b = generation('B', { ...rows[1], profile_id: rows[0].profile_id }, 1, '$1,500,000.00');
  assert.notEqual(subjectBinding(a.dataset), subjectBinding(b.dataset));
  assert.notEqual(a.row.selected_filing_uuid, b.row.selected_filing_uuid);

  const sort = { column: 'expenses', direction: 'asc' };
  const location = { id: table.id, filters: [], cursor: 0, view: 'records', sort };
  const latest = explorer => explorer.requests.at(-1);
  function reply(explorer, data) {
    latest(explorer).worker.onmessage({ data });
    explorer.settle();
  }
  function startReload(explorer) {
    explorer.view.reload.props.onClick();
    // The intermediate catalog omits the separately published quarterly table.
    explorer.setCollection(mergePendingCatalog(a.collection, { tables: [catalog[1]], publicationsPending: true }));
    explorer.settle();
    assert.equal(explorer.catalogRetry, 1);
    assert.equal(latest(explorer).request.table, a.dataset);
  }
  function checkDrawer({ sheet, profile, raw }, generation) {
    assert.equal(sheet.props.open, true);
    assert.equal(profile.props.table, generation.dataset);
    assert.equal(profile.props.row, generation.row);
    const html = renderToStaticMarkup(profile);
    assert.ok(html.includes(generation.amount), 'drawer displays the generation’s amount');
    assert.ok(html.includes(`href="${generation.dataset.publication.recordUrl}"`));
    assert.ok(html.includes(`href="${generation.row.selected_source_url}"`));
    assert.ok(raw.includes(generation.row.selected_filing_uuid), 'raw fields show the generation’s filing ID');
    const link = anchors(profile.type(profile.props)).find(node =>
      node.props['aria-label']?.endsWith(`for filing ${generation.row.selected_filing_uuid}`));
    assert.ok(link, 'drawer links to the selected filing');
    const target = readLocation(new URL(link.props.href, 'https://spicygov.ai').search);
    assert.equal(target.id, 'lobbying_filings');
    assert.deepEqual(target.filters, [{ column: 'filing_uuid', value: generation.row.selected_filing_uuid }]);
  }
  function checkTransition({ sheet, profile, raw }, detail = false) {
    assert.ok(!profile || profile.props.row !== a.row,
      'a committed generation B drawer must not cite B for a row read from A');
    assert.equal(profile, undefined);
    assert.ok(!raw.includes(a.row.client_name) && !raw.includes(a.row.selected_filing_uuid),
      'a committed generation B drawer must not show raw fields read from A');
    assert.doesNotMatch(raw, /obsolete generation A/);
    assert.equal(sheet.props.open, detail);
    assert.equal(elements(sheet, node => node.props?.className === 'error-state').length, 0);
  }
  function obsoleteReplies(message, error, result) {
    message({ data: result });
    message({ data: { type: 'error', message: 'obsolete generation A' } });
    error();
  }

  for (const beforeCommit of [true, false]) {
    await t.test(`sorted list detail replies ${beforeCommit ? 'before' : 'after'} generation B commits`, () => {
      const explorer = mountExplorer(location, a.collection);
      startReload(explorer);
      assert.deepEqual(latest(explorer).request.sort, sort);
      reply(explorer, a.listResult);
      assert.equal(explorer.view.toolState.complete, true);
      const clickA = explorer.view.list[0].props.onClick;
      clickA();
      explorer.settle();
      const { request, worker } = latest(explorer);
      assert.equal(request.table, a.dataset);
      assert.equal(request.cursor, a.position);
      const { onmessage, onerror } = worker;
      if (beforeCommit) {
        reply(explorer, a.detailResult);
        checkDrawer(explorer.view, a);
      }

      explorer.setCollection(b.collection);
      const atCommit = explorer.view;
      if (!beforeCommit) {
        onmessage({ data: a.detailResult });
        explorer.commit();
        checkTransition(explorer.view);
        obsoleteReplies(onmessage, onerror, a.detailResult);
        explorer.commit();
      }
      checkTransition(explorer.view);
      checkTransition(atCommit);
      assert.deepEqual(explorer.view.list, []);
      assert.deepEqual(explorer.view.toolState.rows, []);
      assert.equal(atCommit.toolState.complete, false);
      assert.equal(explorer.view.toolState.complete, false);
      const readCount = explorer.requests.length;
      clickA();
      assert.equal(explorer.requests.length, readCount, 'a queued click cannot use an A position after B commits');
      explorer.settle();
      assert.equal(worker.terminated, true);
      checkTransition(explorer.view);
      assert.deepEqual(explorer.view.toolState.rows, []);
      assert.equal(explorer.view.toolState.complete, false);

      assert.equal(latest(explorer).request.table, b.dataset);
      reply(explorer, b.listResult);
      assert.equal(explorer.view.toolState.complete, true);
      explorer.view.list[0].props.onClick();
      explorer.settle();
      assert.equal(latest(explorer).request.table, b.dataset);
      assert.equal(latest(explorer).request.cursor, b.position);
      if (!beforeCommit) obsoleteReplies(onmessage, onerror, a.detailResult);
      explorer.settle();
      assert.equal(explorer.view.profile, undefined, 'obsolete replies cannot finish the B detail read');
      assert.doesNotMatch(explorer.view.raw, new RegExp(a.row.selected_filing_uuid));
      reply(explorer, b.detailResult);
      checkDrawer(explorer.view, b);
    });
  }

  await t.test('exact record link starts a new lookup and ignores the obsolete lookup', () => {
    const filters = [{ column: 'profile_id', value: a.row.profile_id }];
    const explorer = mountExplorer({ ...location, filters, detail: true, sort: undefined, cursor: 5, trail: [0] }, a.collection);
    startReload(explorer);
    const { worker, request } = latest(explorer);
    assert.deepEqual(request, { type: 'lookup', table: a.dataset, filters, cursor: 0, positions: [] });
    const { onmessage, onerror } = worker;
    explorer.setCollection(b.collection);
    checkTransition(explorer.view, true);
    onmessage({ data: a.lookupResult });
    explorer.commit();
    checkTransition(explorer.view, true);
    obsoleteReplies(onmessage, onerror, a.lookupResult);
    explorer.commit();
    checkTransition(explorer.view, true);
    explorer.settle();
    assert.equal(worker.terminated, true);
    assert.equal(worker.onmessage, null);
    assert.equal(worker.onerror, null);
    assert.deepEqual(latest(explorer).request, { ...request, table: b.dataset });
    assert.equal(explorer.window.location.search, new URL(makeHref({ ...location, filters, detail: true, sort: undefined }), DATA_BASE).search);
    obsoleteReplies(onmessage, onerror, a.lookupResult);
    explorer.settle();
    checkTransition(explorer.view, true);
    reply(explorer, b.lookupResult);
    checkDrawer(explorer.view, b);
  });
});

test('Explorer loads, pages and renders a single-file quarterly publication offline', async t => {
  const { family, schema, note } = definition;
  const { id } = table;
  const filingsId = 'lobbying_filings';
  const filingsFamily = regDefs.tables[filingsId].family;
  const filingsSchema = [['filing_uuid', 'VARCHAR']];
  const files = new Map();
  function singleFile(family, id, logicalId, fixture, rows, columns) {
    const bytes = readFileSync(new URL(`./fixtures/${fixture}.parquet`, import.meta.url));
    const key = `${id}.parquet`;
    const artifactDigest = sha256(logicalId);
    const prefix = `generations/${family}/${artifactDigest.slice(7)}`;
    files.set(`/${prefix}/${key}`, bytes);
    return {
      prefix, logicalId, artifactDigest,
      tables: { [key]: { rows, byteSize: bytes.length, sha256: sha256(bytes), columns } },
    };
  }
  const profiles = singleFile(family, id, 'urn:test:lobbying-quarterly-profiles', 'lobbying-quarterly-profiles', 8, schema);
  const filings = singleFile(filingsFamily, filingsId, 'urn:test:lobbying-filings:cutoff', 'lobbying-filings-cutoff', 2, filingsSchema);
  const publishedTable = profiles.tables[`${id}.parquet`];
  const publication = {
    format: 'spicy-regs-publication',
    version: 2,
    families: { [family]: profiles, [filingsFamily]: filings },
  };
  const matchingMetadata = {
    format: 'spicy-regs-explorer-metadata',
    version: 1,
    generatedAt: '2026-11-25T17:00:00Z',
    publication: { families: { [family]: profiles.artifactDigest, [filingsFamily]: filings.artifactDigest } },
    tables: {
      [id]: {
        family, publicationSchema: schema, coverage: note,
        sourceStatus: 'documented', metadataStatus: 'documented',
        columns: [{ column_name: 'income', description: 'Source-reported income estimate in USD.' }],
      },
      [filingsId]: {
        family: filingsFamily, publicationSchema: filingsSchema,
        sourceStatus: 'documented', metadataStatus: 'documented',
      },
    },
    joins: [],
  };
  let metadata = matchingMetadata;
  const server = createServer((req, res) => {
    if (req.url === '/publication.v2.json') return res.end(JSON.stringify(publication));
    if (req.url === '/explorer-metadata.v1.json' && metadata) return res.end(JSON.stringify(metadata));
    const bytes = files.get(req.url);
    if (!bytes) return res.writeHead(404).end();
    if (req.headers['if-match'] !== undefined) return res.writeHead(412).end();
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (!range) return res.writeHead(416).end();
    const start = Number(range[1]);
    const end = range[2] ? Number(range[2]) : bytes.length - 1;
    if (start > end || end >= bytes.length) return res.writeHead(416).end();
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
      'Content-Length': end - start + 1,
    }).end(bytes.subarray(start, end + 1));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const loopback = `http://127.0.0.1:${server.address().port}`;
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, DATA_BASE);
    return fetch(loopback + url.pathname, options);
  });

  let initialCatalog;
  const current = await loadCollection(undefined, value => { initialCatalog = value; });
  assert.equal(initialCatalog.tables.find(item => item.id === id).metadataState, 'loading');
  assert.equal(current.metadata.state, 'current');
  assert.equal(current.tables.length, 2);
  const discovered = current.tables.find(item => item.id === id);
  const archive = current.tables.find(item => item.id === filingsId);
  assert.equal(discovered.metadataState, 'current');
  assert.equal(discovered.artifactDigest, profiles.artifactDigest);
  assert.deepEqual(discovered.members, [{
    url: `${DATA_BASE}/${profiles.prefix}/${id}.parquet`,
    rows: 8, byteSize: publishedTable.byteSize, sha256: publishedTable.sha256, etag: undefined,
  }]);
  assert.equal(versionBound(discovered), false);
  assert.equal(versionBound(archive), false);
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
  assert.match(restatementHtml, />Find in current archive<\/a>/);
  assert.doesNotMatch(restatementHtml, /source pins match/);
  const unresolvedHtml = renderCurrent(unresolved);
  assert.match(unresolvedHtml, /Several amendments compete/);
  assert.doesNotMatch(unresolvedHtml, /USD \(reported estimate\)/);
  const cutoffHtml = renderCurrent(cutoff);
  assert.match(cutoffHtml, /Filings excluded after cutoff: 1/);
  assert.match(cutoffHtml, /<strong>Excluded after cutoff<\/strong> · Filing test-only-late-amendment/);
  assert.match(cutoffHtml, /<strong>Selected filing<\/strong> · Filing test-only-original/);
  assert.match(cutoffHtml, /Expenses as reported: Field unavailable · Expense method: Field unavailable/);
  assert.match(cutoffHtml, /aria-label="Find in current archive \(source pins match\) for filing test-only-original"/);
  assert.match(cutoffHtml, /<h3>Registrant income<\/h3><p>\$9,000\.00 USD<\/p>/);
  assert.doesNotMatch(cutoffHtml, /\(reported estimate\)|Amendment change in the reported estimate|No comparable amendment change/);
  const archivePage = await readPage({
    table: archive, columns: ['filing_uuid'], cursor: 0,
    filters: [{ column: 'filing_uuid', value: cutoff.selected_filing_uuid }],
  });
  assert.deepEqual(archivePage.rows, [{ filing_uuid: 'test-only-original' }]);

  for (const state of ['older-publication', 'incompatible', 'unavailable']) {
    metadata = structuredClone(matchingMetadata);
    if (state === 'older-publication') metadata.publication.families[family] = sha256('earlier test-only release');
    else if (state === 'incompatible') metadata.tables[id].publicationSchema.pop();
    else metadata = null;
    const fallback = await loadCollection();
    assert.equal(fallback.metadata.state, state === 'unavailable' ? state : 'partial');
    const fallbackTable = fallback.tables.find(item => item.id === id);
    assert.equal(fallbackTable.metadataState, state);
    assert.deepEqual(fallbackTable.members, discovered.members);
    const raw = Object.freeze(await fullRow(fallbackTable, 0));
    const html = render(raw, { table: fallbackTable, catalog: fallback.tables });
    assert.match(html, /quarterly interpretation is unavailable.*See the raw fields below/);
    assert.doesNotMatch(html, /reported estimate|\$10,000|Selected filing/);
    assert.deepEqual(raw, restatement);
  }
});

// Exercise profile transitions through the same controlled Explorer workers as the drawer tests.
test('profile URLs never start a list scan, and stale same-table lookups cannot fill the next profile', () => {
  const member = {
    id: 'members', label: 'Members', summary: '', metadataState: 'current',
    rows: 2, members: [], columns: [{name:'bioguide_id', type:'VARCHAR'}],
    recordIdentity: {basis:'declared_main_key', uniqueness:'unknown', columns:['bioguide_id']},
  };
  const data = {tables:[member], joins:[]};
  const link = value => '/?' + new URLSearchParams({
    table:'members', view:'profile', where:JSON.stringify([{column:'bioguide_id',value}]),
  });
  const first = readLocation(link('E000295').slice(1));
  const explorer = mountExplorer(first, {...data, publicationsPending:true});
  assert.equal(explorer.requests.length, 0);
  assert.equal(explorer.view.fullProfile.busy, true);
  explorer.setCollection(data);
  explorer.settle();
  assert.equal(explorer.requests.length, 1);
  const a = latestRead(explorer);
  assert.equal(a.request.type, 'lookup');
  assert.equal(a.request.filters[0].value, 'E000295');
  const stale = a.worker.onmessage;
  const firstId = explorer.view.toolState.activeScanId;
  explorer.view.fullProfile.onNavigate(link('A000001'));
  explorer.settle();
  assert.ok(explorer.view.toolState.activeScanId > firstId);
  assert.equal(a.worker.terminated, true);
  assert.equal(explorer.requests.length, 2);
  const b = latestRead(explorer);
  assert.equal(b.request.filters[0].value, 'A000001');
  const result = bioguide_id => ({data:{type:'lookup',status:'found',row:{bioguide_id}}});
  b.worker.onmessage(result('A000001'));
  stale(result('E000295'));
  explorer.settle();
  assert.equal(explorer.view.fullProfile.row.bioguide_id, 'A000001');
  assert.equal(explorer.view.sheet.props.open, false);
  assert.deepEqual(explorer.view.toolState.rows, []);
  assert.equal(explorer.view.toolState.complete, false);
  explorer.view.fullProfile.onNavigate('/?view=profile&detail=1');
  explorer.settle();
  assert.equal(explorer.view.fullProfile.route.kind, 'unavailable');
  assert.equal(explorer.view.sheet.props.open, false);
  assert.equal(explorer.requests.length, 2);
});

test('bounded lists and drawer selection survive a profile visit and Back', () => {
  const bills = {
    id: 'congress_bills', label: 'Bills', summary: '', metadataState: 'current',
    rows: 1000000, members: [], columns: [{name:'bill_id',type:'VARCHAR'}],
    recordIdentity: {basis:'declared_main_key', uniqueness:'unknown', columns:['bill_id']},
  };
  const explorer = mountExplorer({id:bills.id,view:'records',bounded:true,cursor:0,filters:[]}, {tables:[bills], joins:[]});
  const row = {bill_id:'119-s-4952'};
  const respond = (rows, positions, cursor = 250000) => {
    assert.equal(latestRead(explorer).request.maxScanRows, 250000);
    latestRead(explorer).worker.onmessage({data:{type:'result',rows,positions,cursor,done:false}});
    explorer.settle();
  };
  respond([], []);
  assert.equal(explorer.view.toolState.complete, false);
  explorer.view.next.props.onClick();
  explorer.settle();
  assert.equal(latestRead(explorer).request.cursor, 250000);
  respond([row], [250005], 250006);
  const [entry] = explorer.view.list;
  const [link] = elements(entry, item => item.type?.name === 'ProfileLink');
  assert.match(link.props.href, /view=profile/);
  entry.props.onClick();
  explorer.settle();
  latestRead(explorer).worker.onmessage({data:{type:'result',rows:[row]}});
  explorer.settle();
  const [full] = elements(explorer.view.sheet, item => item.type?.name === 'ProfileLink');
  assert.equal(full.props.href, link.props.href);
  full.props.onNavigate(full.props.href);
  explorer.settle();
  assert.equal(latestRead(explorer).request.type, 'lookup');
  assert.equal(explorer.view.sheet.props.open, false);
  explorer.window.history.back();
  explorer.settle();
  assert.equal(latestRead(explorer).request.cursor, 250000);
  respond([row], [250005], 250006);
  assert.equal(latestRead(explorer).request.cursor, 250005);
  latestRead(explorer).worker.onmessage({data:{type:'result',rows:[row]}});
  explorer.settle();
  assert.equal(explorer.view.sheet.props.open, true);
});

function backToBillDrawer() {
  const bills = {
    id:'congress_bills', label:'Bills', summary:'', metadataState:'current', artifactDigest:sha256('before'),
    rows:1, members:[], columns:[{name:'bill_id',type:'VARCHAR'}],
    recordIdentity:{basis:'declared_main_key', uniqueness:'unknown', columns:['bill_id']},
  };
  const explorer = mountExplorer({id:bills.id,view:'records',cursor:0,filters:[]}, {tables:[bills], joins:[]});
  const respond = (bill_id = '119-s-4952') => {
    latestRead(explorer).worker.onmessage({data:{type:'result',rows:[{bill_id}],positions:[0],cursor:1,done:true}});
    explorer.settle();
  };
  respond();
  explorer.view.list[0].props.onClick();
  explorer.settle();
  respond();
  const [scroll] = elements(explorer.view.sheet, item => item.props?.className === 'record-scroll');
  scroll.props.ref.current = {scrollTop:90};
  const [full] = elements(explorer.view.sheet, item => item.type?.name === 'ProfileLink');
  full.props.onNavigate(full.props.href);
  explorer.settle();
  explorer.window.history.back();
  explorer.settle();
  assert.equal(explorer.window.history.state.returnState.drawerTop, 90);
  return {explorer, bills, respond};
}

test('Back discards a first-page drawer position if the publication changes during the list read', () => {
  const {explorer, bills, respond} = backToBillDrawer();
  explorer.setCollection({tables:[{...bills, artifactDigest:sha256('after')}], joins:[]});
  explorer.settle();
  assert.equal(explorer.window.history.state.returnState, undefined);
  const count = explorer.requests.length;
  respond('119-s-3727');
  assert.equal(explorer.requests.length, count);
  assert.equal(explorer.view.sheet.props.open, false);
});

test('dismissing a restoring drawer cancels its pending read without reopening it', () => {
  const {explorer, respond} = backToBillDrawer();
  respond();
  explorer.settle();
  assert.equal(explorer.view.sheet.props.open, true);
  const {worker} = latestRead(explorer);
  const count = explorer.requests.length;
  explorer.view.sheet.props.onOpenChange(false);
  explorer.settle();
  assert.equal(worker.terminated, true);
  assert.equal(explorer.requests.length, count);
  assert.equal(explorer.view.sheet.props.open, false);
});

test('prepared reads replace only full profiles, cancel on Stop and discard stale child releases', async () => {
  const member = {
    id:'members', label:'Members', summary:'', metadataState:'current',
    rows:2, members:[], columns:[{name:'bioguide_id', type:'VARCHAR'}],
    recordIdentity:{basis:'declared_main_key',uniqueness:'unknown',columns:['bioguide_id']},
  };
  const data = version => ({tables:[member,{...member,id:'member_terms',artifactDigest:version}],joins:[]});
  const start = readLocation('?' + new URLSearchParams({table:member.id,view:'profile',
    where:JSON.stringify([{column:'bioguide_id',value:'E000295'}])}));
  const pending = [];
  const reader = (_c,_t,_f,signal) => new Promise(resolve => pending.push({signal,resolve}));
  const prepared = {row:{bioguide_id:'E000295'},sections:{member_terms:{count:2,rows:[]}}};
  const explorer = mountExplorer(start,data('first'),null,reader);
  const flush = async () => {await new Promise(resolve=>setImmediate(resolve)); explorer.settle();};
  assert.equal(explorer.requests.length,0);
  explorer.setCollection(data('second'));
  explorer.settle();
  assert.equal(pending[0].signal.aborted,true);
  pending[0].resolve(prepared);
  await flush();
  assert.equal(explorer.view.fullProfile.row,null);
  pending[1].resolve(prepared);
  await flush();
  assert.equal(explorer.requests.length,0);
  assert.deepEqual(explorer.view.fullProfile.previews,prepared.sections);
  assert.equal(explorer.view.fullProfile.busy,false);
  explorer.setCollection(data('third'));
  explorer.settle();
  assert.equal(explorer.view.fullProfile.previews,undefined);
  explorer.view.fullProfile.onStop();
  pending[2].resolve(undefined);
  await flush();
  assert.equal(explorer.requests.length,0);
  assert.match(explorer.view.fullProfile.error,/stopped/);
  explorer.view.fullProfile.onRetry();
  explorer.settle();
  pending[3].resolve(undefined);
  await flush();
  assert.equal(explorer.requests.length,1);
  assert.equal(latestRead(explorer).request.type,'lookup');
  const drawer = mountExplorer({id:member.id,view:'records',cursor:0,detail:true,
    filters:[{column:'bioguide_id',value:'E000295'}]},data('first'),null,reader);
  assert.equal(drawer.requests.length,1);
  assert.equal(pending.length,4);
});

test('a prepared committee depends on the exact child release and join, even during reads', async () => {
  const committee = {id:'committees', label:'Committees', summary:'', metadataState:'current',
    rows:1,members:[],columns:[{name:'system_code',type:'VARCHAR'}],
    recordIdentity:{basis:'declared_main_key',columns:['system_code']}};
  const data = (revision, available=true) => ({
    tables:[committee,{...committee,id:'committee_assignments',artifactDigest:revision}],
    joins:[{child:'committee_assignments',parent:'committees',child_columns:['system_code'],
      parent_columns:['system_code'],directions:{reverse:{available}}}],
  });
  const start = readLocation('?' + new URLSearchParams({table:committee.id,view:'profile',
    where:JSON.stringify([{column:'system_code',value:'jslc00'}])}));
  const pending = [];
  const readTable = (_c,_t,_f,signal) => new Promise(resolve => pending.push({signal,resolve}));
  const pin = 'a'.repeat(64);
  const explorer = mountExplorer(start,data('a'),null,undefined,{readTable,tableManifest:pin});
  const flush = async () => {await new Promise(resolve=>setImmediate(resolve));explorer.settle();};
  const hit = {row:{system_code:'jslc00'},counts:{'committee_assignments.system_code':2}};
  assert.equal(explorer.requests.length,0);
  assert.equal(pending.length,1);
  explorer.setCollection(data('b'));explorer.settle();
  assert.ok(pending[0].signal.aborted);
  pending[0].resolve(hit);await flush();
  assert.equal(explorer.view.fullProfile.row,null);
  explorer.setCollection(data('b',false));explorer.settle();
  assert.ok(pending[1].signal.aborted);
  pending[1].resolve(hit);await flush();
  assert.equal(explorer.view.fullProfile.preparedTable,undefined);
  pending[2].resolve(undefined);await flush();
  assert.equal(explorer.requests.length,1);
  assert.equal(latestRead(explorer).request.type,'lookup');
  explorer.setCollection(data('b'));explorer.settle();
  pending[3].resolve(hit);await flush();
  assert.deepEqual(explorer.view.fullProfile.preparedTable,hit);
  assert.equal(explorer.view.fullProfile.tableManifest,pin);
  assert.equal(explorer.view.fullProfile.previews,undefined);
  assert.equal(explorer.view.fullProfile.busy,false);
  explorer.setCollection(data('c'));
  assert.equal(explorer.view.fullProfile.preparedTable,undefined);
});

function committeeProfile() {
  const committee = {id:'committees',label:'Committees',summary:'',metadataState:'current',
    rows:1,members:[{url:'https://example.invalid/parent',byteSize:12,rows:1}],
    columns:[{name:'system_code',type:'VARCHAR'}],recordIdentity:{basis:'declared_main_key',columns:['system_code']}};
  const child = {...committee,id:'committee_assignments',members:[{url:'https://example.invalid/child',byteSize:14,rows:1}]};
  const start = readLocation('?' + new URLSearchParams({table:committee.id,view:'profile',
    where:JSON.stringify([{column:'system_code',value:'A'}])}));
  const collection = {tables:[committee,child],joins:[{child:child.id,parent:committee.id,
    child_columns:['system_code'],parent_columns:['system_code'],completeKey:{parent:true},
    directions:{reverse:{available:true},forward:{available:true}}}]};
  const hit = {row:{system_code:'A'},counts:{'committee_assignments.system_code':0},
    etags:{committees:'"parent"',committee_assignments:'"child"'}};
  return {start,collection,hit};
}

test('a pending prepared response cannot survive changed admission metadata', async () => {
  for (const [field,value] of Object.entries({family:'other',prefix:'other',category:'reference_data',
      memberManifest:'other',memberCount:2})) {
    const {start,collection,hit} = committeeProfile();
    const pending = [];
    const readTable = (_c,_t,_f,signal) => new Promise(resolve => pending.push({signal,resolve}));
    const explorer = mountExplorer(start,collection,null,undefined,{readTable,tableManifest:'a'.repeat(64)});
    const [parent,child] = collection.tables;
    explorer.setCollection({...collection,tables:[parent,{...child,[field]:value}]});
    pending[0].resolve(hit);
    await new Promise(resolve=>setImmediate(resolve));
    explorer.settle();
    assert.ok(pending[0].signal.aborted,field);
    assert.equal(explorer.view.fullProfile.preparedTable,undefined,field);
    assert.equal(pending.length,2,field);
    explorer.view.fullProfile.onStop();
  }
});

test('expanding an empty list rechecks both source versions before confirming zero', async t => {
  const {start,collection,hit} = committeeProfile();
  const [parent,child] = collection.tables.map(table=>table.members[0].url);
  const heads = [], ranges = [];
  let affected, status;
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    const etag = url === parent ? '"parent"' : '"child"';
    if (init.method === 'HEAD') {
      heads.push(url);
      return new Response(null,{status:url === affected ? status : 200,
        headers:{etag:url === affected ? '"changed"' : etag,'content-length':url === parent ? '12' : '14'}});
    }
    ranges.push([url,new Headers(init.headers).get('if-match')]);
    return new Response(new Uint8Array(1),{status:206,headers:{etag,'content-range':'bytes 0-0/12'}});
  });
  for ([affected,status] of [[undefined,200],[parent,200],[child,200],[parent,403],[child,404],[parent,410],[child,503]]) {
    heads.length = 0;
    const explorer = mountExplorer(start,collection,null,undefined,
      {readTable:async()=>hit,tableManifest:'a'.repeat(64),renderProfilePage:true});
    const flush = async () => {await new Promise(resolve=>setImmediate(resolve));explorer.settle();};
    await flush();
    assert.deepEqual(heads,[]);
    explorer.renderedProfile.onSelect('committee_assignments');
    explorer.settle();
    await flush();
    const {page} = explorer.renderedProfile;
    assert.deepEqual(heads.sort(),[child,parent]);
    if (!affected) {
      assert.equal(page.status,'ready');
      assert.equal(page.count,0);
    } else if (status === 503) {
      assert.equal(page.status,'loading');
      assert.deepEqual(ranges,[[parent,'"parent"']]);
      assert.equal(latestRead(explorer).request.table.members[0].etag,'"child"');
      assert.equal(latestRead(explorer).request.cursor,0);
    } else {
      assert.equal(page.status,'error');
      assert.match(page.error,/Reload the catalog/);
    }
    if (status !== 503) assert.equal(explorer.requests.length,0);
  }
});

test('an allowed collection delegates to list paging, never exact lookup or a dataset scan', () => {
  const dataset = {id:'sam_entities',label:'SAM',summary:'',metadataState:'current',
    rows:3,members:[],columns:['uei','entity_eft_indicator'].map(name=>({name,type:'VARCHAR'})),
    recordIdentity:{basis:'declared_main_key',columns:['uei','entity_eft_indicator']}};
  const start = readLocation('?' + new URLSearchParams({table:dataset.id,view:'collection',
    where:JSON.stringify([{column:'uei',value:'C12NSYAH27N4'}])}));
  const pin = 'b'.repeat(64);
  const reader = () => assert.fail('a collection cannot request a single row');
  const data = {tables:[dataset],joins:[]};
  const grouped = mountExplorer(start,data,null,reader,{readTable:reader,tableManifest:pin});
  assert.equal(grouped.view.fullProfile.route.kind,'collection');
  assert.equal(grouped.view.fullProfile.tableManifest,pin);
  assert.equal(grouped.view.fullProfile.busy,false);
  assert.equal(grouped.requests.length,0);
  const ordinary = mountExplorer(start,data);
  assert.equal(ordinary.view.fullProfile.tableManifest,undefined);
  assert.equal(ordinary.requests.length,0);
});

test('a partial amendment row waits for the drawer to load the revision before offering a profile', () => {
  const keys = ['amendment_id','update_date','source_revision_sha256'];
  const table = {
    id:'amendments', label:'Amendments', summary:'', metadataState:'current',
    rows:1, members:[], columns:keys.map(name=>({name,type:'VARCHAR'})),
    recordIdentity:{basis:'declared_main_key',uniqueness:'unknown',columns:keys},
  };
  const explorer = mountExplorer({id:table.id,view:'records',cursor:0,filters:[]},{tables:[table],joins:[]});
  const respond = row => {
    latestRead(explorer).worker.onmessage({data:{type:'result',rows:[row],positions:[0],cursor:1,done:true}});
    explorer.settle();
  };
  const partial = {amendment_id:'119-samdt-12'};
  assert.deepEqual(latestRead(explorer).request.columns,['amendment_id']);
  respond(partial);
  const links = item => elements(item, e=>e.type?.name==='ProfileLink');
  const [entry] = explorer.view.list;
  assert.deepEqual(links(entry),[]);
  entry.props.onClick();
  explorer.settle();
  assert.deepEqual(links(explorer.view.sheet),[]);
  assert.deepEqual(latestRead(explorer).request.columns,keys);
  const full = {...partial,update_date:'2026-11-01',source_revision_sha256:'a'.repeat(64)};
  respond(full);
  const [open] = links(explorer.view.sheet);
  assert.deepEqual(explorer.view.toolState.rows,[partial]);
  open.props.onNavigate(open.props.href);
  explorer.settle();
  assert.equal(latestRead(explorer).request.type,'lookup');
  assert.deepEqual(latestRead(explorer).request.filters,keys.map(column=>({column,value:full[column]})));
});

test('a duplicate parent cannot open a different publication through a drawer fallback',()=>{
  const table = (id,key) => ({id,label:id,summary:'',metadataState:'current',rows:1,members:[],
    columns:[{name:key,type:'VARCHAR'}],recordIdentity:{basis:'declared_main_key',uniqueness:'unknown',columns:[key]}});
  const members=table('members','bioguide_id'),bills=table('congress_bills','bill_id');
  bills.columns.push({name:'sponsor_bioguide_id',type:'VARCHAR'});
  const join={child:bills.id,parent:members.id,child_columns:['sponsor_bioguide_id'],parent_columns:['bioguide_id'],reason:'sponsor'};
  const explorer=mountExplorer({id:bills.id,view:'records',cursor:0,detail:true,filters:[{column:'bill_id',value:'119-s-4952'}]},
    {tables:[bills,members,{...members,artifactDigest:'other'}],joins:[join]});
  latestRead(explorer).worker.onmessage({data:{type:'lookup',status:'found',row:{bill_id:'119-s-4952',sponsor_bioguide_id:'E000295'}}});
  explorer.settle();
  const [button]=elements(explorer.view.sheet,el=>el.type==='button'&&el.props?.title==='sponsor');
  assert.equal(button.props.disabled,true);
  button.props.onClick();
  explorer.settle();
  assert.equal(explorer.requests.length,1);
});
