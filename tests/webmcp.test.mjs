import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';

async function loadCjs(path) {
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

const webmcp = await loadCjs('lib/webmcp.ts');
const explorerActions = await loadCjs('lib/explorer-actions.ts');

const sampleCatalog = [
  {
    id: 'congress_bills',
    label: 'Congress Bills',
    rows: 12000,
    columns: [
      { name: 'bill_id', type: 'VARCHAR', description: '' },
      { name: 'title', type: 'VARCHAR', description: '' },
      { name: 'congress', type: 'INTEGER', description: '' },
      { name: 'introduced_date', type: 'DATE', description: '' },
      { name: 'is_active', type: 'BOOLEAN', description: '' },
      { name: 'appropriation_amount', type: 'DECIMAL(18,2)', description: '' },
      { name: 'sponsor_bioguide_id', type: 'VARCHAR', description: '' },
      { name: 'sponsor_full_name', type: 'VARCHAR', description: '' },
      { name: 'origin_chamber', type: 'VARCHAR', description: '' },
    ],
  },
  {
    id: 'federal_register',
    label: 'Federal Register',
    rows: 85000,
    columns: [
      { name: 'document_number', type: 'VARCHAR', description: '' },
      { name: 'title', type: 'VARCHAR', description: '' },
      { name: 'publication_date', type: 'DATE', description: '' },
      { name: 'agency_slugs', type: 'VARCHAR', description: '' },
    ],
  },
  {
    id: 'gao_recommendations',
    label: 'GAO Recommendations',
    rows: 4200,
    columns: [
      { name: 'report_id', type: 'VARCHAR', description: '' },
      { name: 'status', type: 'VARCHAR', description: '' },
    ],
  },
  {
    id: 'paused_comments',
    label: 'Paused Comments',
    recordsAvailable: false,
    rows: 100,
    columns: [],
  },
  {
    id: 'etl_runs',
    label: 'ETL Runs',
    category: 'processing_evidence',
    rows: 50,
    columns: [{ name: 'run_id', type: 'VARCHAR', description: '' }],
  },
];

function sampleArgs(contract) {
  return Object.fromEntries(
    Object.keys(contract.args).map((key) => [key, `sample_${key}`]),
  );
}

test('F9: closed-world WebMCP surface manifest reconciles against independent Explorer command census and app/page.tsx', () => {
  const registered = [];
  const lifecycle = webmcp.registerExplorerTools(
    {
      registerTool(tool, options) {
        assert.ok(options.signal instanceof AbortSignal);
        registered.push(tool);
      },
    },
    {
      catalog: sampleCatalog,
      getState: () => ({
        id: 'congress_bills',
        filters: [],
        busy: false,
        error: '',
        rows: [],
        columns: ['bill_id'],
      }),
      open: () => {},
    },
  );
  assert.equal(lifecycle.signal.aborted, false);
  lifecycle.abort();
  assert.equal(lifecycle.signal.aborted, true);

  const names = registered.map((t) => t.name);
  assert.deepEqual([...names].sort(), ['open_dataset', 'read_explorer']);

  // Compare against the independent EXPLORER_COMMAND_IDS inventory from lib/explorer-actions.ts.
  assert.ok(explorerActions.EXPLORER_COMMAND_IDS.includes('explorer.sort_column'));
  assert.ok(explorerActions.EXPLORER_COMMAND_IDS.includes('explorer.open_record'));
  assert.deepEqual(webmcp.diffWebMcpSurface(names, explorerActions.EXPLORER_COMMAND_IDS), {
    undeclaredTools: [],
    missingTools: [],
    duplicateTools: [],
    unknownActions: [],
    missingActions: [],
  });

  // Verify every declared Explorer command corresponds to a real symbol in its source file,
  // and every interactive command handler in app/page.tsx is covered in EXPLORER_COMMANDS.
  const sourceCache = new Map();
  const readSource = (relPath) => {
    if (!sourceCache.has(relPath)) {
      sourceCache.set(relPath, readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8'));
    }
    return sourceCache.get(relPath);
  };
  for (const [id, entry] of Object.entries(explorerActions.EXPLORER_COMMANDS)) {
    assert.ok(
      readSource(entry.source).includes(entry.symbol),
      `command ${id} symbol ${entry.symbol} must exist in ${entry.source}`,
    );
  }
  const pageSource = readSource('app/page.tsx');
  const expectedHandlers = ['function choose(', 'function sortBy(', 'function openRecord(', 'function follow(', 'function browse(', 'function cancel('];
  for (const fnSig of expectedHandlers) {
    assert.ok(pageSource.includes(fnSig), `${fnSig} expected in app/page.tsx`);
    assert.ok(
      Object.values(explorerActions.EXPLORER_COMMANDS).some((entry) => entry.symbol === fnSig),
      `${fnSig} must be inventoried in lib/explorer-actions.ts`,
    );
  }

  // Every intentionally unexposed action must carry a substantive rationale and stay disjoint from wrapped actions.
  const wrappedKeys = Object.keys(webmcp.WEBMCP_WRAPPED_ACTIONS);
  const unexposedEntries = Object.entries(webmcp.WEBMCP_UNEXPOSED_ACTIONS);
  assert.ok(unexposedEntries.length >= 6);
  for (const [action, reason] of unexposedEntries) {
    assert.ok(reason.trim().length > 20, `${action} needs a clear rationale`);
    assert.ok(!wrappedKeys.includes(action), `${action} cannot be both wrapped and unexposed`);
  }
});

test('surface drift detector catches undeclared, missing, duplicate tools and unaccounted Explorer actions', () => {
  const drift = webmcp.diffWebMcpSurface(
    ['read_explorer', 'read_explorer', 'rogue_tool'],
    [...explorerActions.EXPLORER_COMMAND_IDS.slice(1), 'explorer.new_untracked_action'],
  );
  assert.deepEqual(drift.undeclaredTools, ['rogue_tool']);
  assert.deepEqual(drift.missingTools, ['open_dataset']);
  assert.deepEqual(drift.duplicateTools, ['read_explorer']);
  assert.deepEqual(drift.unknownActions, ['explorer.new_untracked_action']);
  assert.deepEqual(drift.missingActions, [explorerActions.EXPLORER_COMMAND_IDS[0]]);
});

test('F10: compiled PromptContracts validate registered tool names at compile time and JSON-serialize example args', () => {
  const names = webmcp.WEBMCP_PROMPT_CONTRACTS.map((c) => c.name);
  assert.equal(new Set(names).size, names.length, 'prompt names must be unique');
  assert.ok(names.length >= 3);

  for (const contract of webmcp.WEBMCP_PROMPT_CONTRACTS) {
    const args = sampleArgs(contract);
    const drift = webmcp.diffPromptContract(contract, args);
    assert.deepEqual(drift, {
      unknownTools: [],
      unusedTools: [],
      uninterpolatedArgs: [],
    }, `${contract.name} must have zero drift`);

    const rendered = webmcp.renderPrompt(contract, args);
    for (const value of Object.values(args)) {
      assert.ok(
        rendered.includes(value) || rendered.includes(JSON.stringify(value)),
        `${contract.name} must interpolate ${value}`,
      );
    }
  }

  // Values with quotes and newlines stay valid JSON inside compiled filter prompt text.
  const filterContract = webmcp.WEBMCP_PROMPT_CONTRACTS.find((c) => c.name === 'filter_dataset_records');
  const tricky = { table: 'congress_bills', column: 'title', value: 'Act "A"\nLine 2' };
  const renderedTricky = webmcp.renderPrompt(filterContract, tricky);
  const expectedJson = JSON.stringify({ table: tricky.table, filters: [{ column: tricky.column, value: tricky.value }] });
  assert.ok(renderedTricky.includes(expectedJson), 'prompt must JSON-serialize example filter arguments');
  assert.deepEqual(JSON.parse(expectedJson), {
    table: 'congress_bills',
    filters: [{ column: 'title', value: 'Act "A"\nLine 2' }],
  });

  // toolRef refuses undeclared tool names.
  const ref = webmcp.toolRef(['read_explorer']);
  assert.equal(ref('read_explorer'), 'read_explorer');
  assert.throws(() => ref('open_dataset'), /does not declare/);

  // Negative drift & compile tests: renderPrompt MUST reject declared tools absent from the registered surface even with valid args.
  const stale = {
    name: 'stale_prompt',
    title: 'Stale',
    description: 'Points at renamed tool and drops arg.',
    args: { table: { description: 'Table', minLength: 1 } },
    tools: ['open_dataset_renamed', 'read_explorer'],
    text: (_args, tool) => `Call ${tool('open_dataset_renamed')} now.`,
  };
  assert.throws(
    () => webmcp.renderPrompt(stale, { table: 'congress_bills' }),
    /unregistered tool\(s\): open_dataset_renamed/,
  );
  const drift = webmcp.diffPromptContract(stale, { table: 'congress_bills' });
  assert.deepEqual(drift.unknownTools, ['open_dataset_renamed']);
  assert.deepEqual(drift.unusedTools, ['read_explorer']);
  assert.deepEqual(drift.uninterpolatedArgs, ['table']);
  assert.throws(
    () => webmcp.renderPrompt(filterContract, { table: '   ', column: 'title', value: 'x' }),
    /requires argument "table"/,
  );
});

test('F11: open_dataset collects all per-filter issues, validates typed values and alternatives, and surfaces reader errors', async () => {
  const opened = [];
  let state = {
    id: 'congress_bills',
    filters: [],
    busy: false,
    error: '',
    rows: [{ bill_id: '119-hr-1', count: 9007199254740993n }],
    columns: ['bill_id'],
  };

  const tools = webmcp.buildExplorerTools({
    catalog: sampleCatalog,
    getState: () => state,
    open: (id, filters) => {
      opened.push({ id, filters });
      state = { ...state, id, filters, busy: false };
    },
    pollIntervalMs: 1,
    maxPollAttempts: 3,
  });
  const readTool = tools.find((t) => t.name === 'read_explorer');
  const openTool = tools.find((t) => t.name === 'open_dataset');

  // 1. Unknown table typo & label match -> structured nearest-match suggestions, no navigation.
  const typoTable = await openTool.execute({ table: 'congrses_bills' });
  assert.equal(typoTable.kind, 'unknown_table');
  assert.equal(typoTable.suggestions[0], 'congress_bills');
  assert.ok(typoTable.known_tables.includes('congress_bills'));
  assert.equal((await openTool.execute({ table: 'Federal Register' })).suggestions[0], 'federal_register');
  assert.equal(opened.length, 0);

  // Unavailable records table fails before navigation.
  const paused = await openTool.execute({ table: 'paused_comments' });
  assert.equal(paused.kind, 'records_unavailable');
  assert.equal(opened.length, 0);

  // 2. Single-category unknown column & typo column suggestions.
  const badCol = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'sponsor_id', value: 'S000148' }],
  });
  assert.equal(badCol.kind, 'invalid_filter_column');
  assert.equal(badCol.invalid_columns[0].suggestions[0], 'sponsor_bioguide_id');
  const typoCol = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'tital', value: 'Budget' }],
  });
  assert.equal(typoCol.kind, 'invalid_filter_column');
  assert.equal(typoCol.invalid_columns[0].suggestions[0], 'title');

  // 3. Typed value validation (INTEGER, DATE, BOOLEAN, DECIMAL, and `values[]` alternatives) before navigation.
  const badInt = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: 'one-nineteen' }],
  });
  assert.equal(badInt.kind, 'invalid_filter_value');
  assert.equal(badInt.invalid_values[0].column, 'congress');
  assert.equal(badInt.invalid_values[0].type, 'INTEGER');
  assert.deepEqual(badInt.invalid_values[0].invalid_values, ['one-nineteen']);

  const badDateAlt = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'introduced_date', value: '2026-01-15', values: ['2026-01-15', '2026-02-30'] }],
  });
  assert.equal(badDateAlt.kind, 'invalid_filter_value');
  assert.deepEqual(badDateAlt.invalid_values[0].invalid_values, ['2026-02-30']);

  const badBool = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'is_active', value: 'yes' }],
  });
  assert.equal(badBool.kind, 'invalid_filter_value');

  const decimalCol = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'appropriation_amount', value: '100.50' }],
  });
  assert.equal(decimalCol.kind, 'invalid_filter_value');
  assert.match(decimalCol.invalid_values[0].reason, /Exact decimal filtering is unavailable/);

  // 4. Mixed errors across multiple filter entries return ALL actionable issues in ONE response.
  const mixed = await openTool.execute({
    table: 'congress_bills',
    filters: [
      { column: 'sponsor_id', value: 123 },
      { column: 'tital', value: 'Budget' },
      { column: 'congress', value: 'not-an-int' },
    ],
  });
  assert.equal(mixed.kind, 'invalid_filters');
  assert.equal(mixed.invalid_filters.length, 1);
  assert.equal(mixed.invalid_filters[0].index, 0);
  assert.ok(mixed.invalid_filters[0].suggestions.includes('sponsor_bioguide_id'));
  assert.equal(mixed.invalid_columns.length, 1);
  assert.equal(mixed.invalid_columns[0].index, 1);
  assert.equal(mixed.invalid_columns[0].suggestions[0], 'title');
  assert.equal(mixed.invalid_values.length, 1);
  assert.equal(mixed.invalid_values[0].index, 2);
  assert.equal(mixed.invalid_values[0].column, 'congress');
  assert.equal(opened.length, 0);

  // 5. Unexpected top-level parameter & extra filter key fail cleanly.
  assert.equal((await openTool.execute(null)).kind, 'invalid_input');
  assert.equal((await openTool.execute({ table: '' })).kind, 'invalid_input');
  const typoParam = await openTool.execute({ table: 'congress_bills', filter: [{ column: 'bill_id', value: '119-hr-1' }] });
  assert.equal(typoParam.kind, 'invalid_input');
  assert.deepEqual(typoParam.unexpected_keys, ['filter']);
  assert.deepEqual(typoParam.suggestions, ['filters']);
  assert.equal((await openTool.execute({ table: 'congress_bills', filters: 'bad' })).kind, 'invalid_filters');
  const extraFilterProp = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'sponsor_bioguide_id', value: 'S000148', extra: 'rejected' }],
  });
  assert.equal(extraFilterProp.kind, 'invalid_filter');
  assert.match(extraFilterProp.invalid_filters[0].reason, /Unexpected filter field/);

  // 6. Valid typed filter call succeeds and serializes BigInt safely.
  const okResult = await openTool.execute({
    table: 'congress_bills',
    filters: [
      { column: 'congress', value: '119' },
      { column: 'sponsor_bioguide_id', value: 'S000148' },
    ],
  });
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0], {
    id: 'congress_bills',
    filters: [
      { column: 'congress', value: '119' },
      { column: 'sponsor_bioguide_id', value: 'S000148' },
    ],
  });
  assert.equal(okResult.id, 'congress_bills');
  assert.equal(okResult.rows[0].count, '9007199254740993');
  assert.deepEqual(
    readTool.execute().datasets.map((d) => d.id),
    ['congress_bills', 'federal_register', 'gao_recommendations', 'paused_comments'],
  );

  // 7. Settled state carrying a reader error returns explicit `reader_error` kind (not ambiguous empty state).
  let errState = {
    id: 'federal_register',
    filters: [],
    busy: true,
    error: '',
    rows: [],
    columns: ['document_number'],
  };
  const errTools = webmcp.buildExplorerTools({
    catalog: sampleCatalog,
    getState: () => errState,
    open: (id, filters) => {
      errState = {
        ...errState,
        id,
        filters,
        busy: false,
        error: 'We couldn’t read this file. Network timeout.',
      };
    },
    pollIntervalMs: 1,
    maxPollAttempts: 3,
  });
  const errOpen = errTools.find((t) => t.name === 'open_dataset');
  const readerFailure = await errOpen.execute({ table: 'federal_register' });
  assert.equal(readerFailure.kind, 'reader_error');
  assert.match(readerFailure.error, /Network timeout/);
  assert.equal(readerFailure.state.id, 'federal_register');

  // 8. Slow load returns bounded loading status rather than hanging.
  const slowTools = webmcp.buildExplorerTools({
    catalog: sampleCatalog,
    getState: () => ({ ...state, busy: true }),
    open: () => {},
    pollIntervalMs: 1,
    maxPollAttempts: 2,
  });
  const slowOpen = slowTools.find((t) => t.name === 'open_dataset');
  assert.deepEqual(await slowOpen.execute({ table: 'federal_register' }), {
    status: 'loading',
    table: 'federal_register',
  });
});
