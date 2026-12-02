import test from 'node:test';
import assert from 'node:assert/strict';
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

const sampleCatalog = [
  {
    id: 'congress_bills',
    label: 'Congress Bills',
    rows: 12000,
    columns: [
      { name: 'bill_id', type: 'VARCHAR', description: '' },
      { name: 'title', type: 'VARCHAR', description: '' },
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

test('closed-world WebMCP surface manifest matches built and registered tools with zero drift', () => {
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
  assert.deepEqual(webmcp.diffWebMcpSurface(names), {
    undeclaredTools: [],
    missingTools: [],
    duplicateTools: [],
    unknownActions: [],
    missingActions: [],
  });

  // Every intentionally unexposed action must carry a substantive reason and stay disjoint from wrapped actions.
  const wrappedKeys = Object.keys(webmcp.WEBMCP_WRAPPED_ACTIONS);
  const unexposedEntries = Object.entries(webmcp.WEBMCP_UNEXPOSED_ACTIONS);
  assert.ok(unexposedEntries.length > 0);
  for (const [action, reason] of unexposedEntries) {
    assert.ok(reason.trim().length > 20, `${action} needs a clear rationale`);
    assert.ok(!wrappedKeys.includes(action), `${action} cannot be both wrapped and unexposed`);
  }
});

test('surface drift detector catches undeclared, missing, duplicate tools and unaccounted actions', () => {
  const drift = webmcp.diffWebMcpSurface(
    ['read_explorer', 'read_explorer', 'rogue_tool'],
    [...webmcp.WEBMCP_EXPLORER_ACTIONS.slice(1), 'explorer.new_untracked_action'],
  );
  assert.deepEqual(drift.undeclaredTools, ['rogue_tool']);
  assert.deepEqual(drift.missingTools, ['open_dataset']);
  assert.deepEqual(drift.duplicateTools, ['read_explorer']);
  assert.deepEqual(drift.unknownActions, ['explorer.new_untracked_action']);
  assert.deepEqual(drift.missingActions, [webmcp.WEBMCP_EXPLORER_ACTIONS[0]]);
});

test('compiled PromptContracts validate every tool reference and argument with zero drift', () => {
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
      assert.ok(rendered.includes(value), `${contract.name} must interpolate ${value}`);
    }
  }

  // toolRef refuses undeclared tool names.
  const ref = webmcp.toolRef(['read_explorer']);
  assert.equal(ref('read_explorer'), 'read_explorer');
  assert.throws(() => ref('open_dataset'), /does not declare/);

  // Negative drift tests prove the checks fire on stale, unused, or uninterpolated contracts.
  const stale = {
    name: 'stale_prompt',
    title: 'Stale',
    description: 'Points at renamed tool and drops arg.',
    args: { table: { description: 'Table', minLength: 1 } },
    tools: ['open_dataset_renamed', 'read_explorer'],
    text: (_args, tool) => `Call ${tool('open_dataset_renamed')} now.`,
  };
  const drift = webmcp.diffPromptContract(stale, { table: 'congress_bills' });
  assert.deepEqual(drift.unknownTools, ['open_dataset_renamed']);
  assert.deepEqual(drift.unusedTools, ['read_explorer']);
  assert.deepEqual(drift.uninterpolatedArgs, ['table']);

  assert.throws(() => webmcp.renderPrompt(stale, { table: '   ' }), /requires argument "table"/);
});

test('open_dataset returns structured nearest-match suggestions for unknown table and invalid filter.column', async () => {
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

  // 1. Unknown table typo -> structured nearest-match suggestions, no throw, no navigation.
  const typoTable = await openTool.execute({ table: 'congrses_bills' });
  assert.equal(typoTable.kind, 'unknown_table');
  assert.equal(typoTable.table, 'congrses_bills');
  assert.equal(typoTable.suggestions[0], 'congress_bills');
  assert.ok(typoTable.known_tables.includes('congress_bills'));
  assert.match(typoTable.hint, /open_dataset/);
  assert.equal(opened.length, 0);

  // Label-like query also suggests canonical dataset id.
  const byLabel = await openTool.execute({ table: 'Federal Register' });
  assert.equal(byLabel.kind, 'unknown_table');
  assert.equal(byLabel.suggestions[0], 'federal_register');

  // 2. Unknown filter.column -> structured nearest-match column suggestions, no throw, no navigation.
  const badCol = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'sponsor_id', value: 'S000148' }],
  });
  assert.equal(badCol.kind, 'invalid_filter_column');
  assert.equal(badCol.table, 'congress_bills');
  assert.equal(badCol.invalid_columns.length, 1);
  assert.equal(badCol.invalid_columns[0].column, 'sponsor_id');
  assert.equal(badCol.invalid_columns[0].suggestions[0], 'sponsor_bioguide_id');
  assert.ok(badCol.available_columns.includes('sponsor_bioguide_id'));
  assert.match(badCol.hint, /open_dataset/);
  assert.equal(opened.length, 0);

  // Edit-distance typo in single-token column name also suggests exact column.
  const typoCol = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'tital', value: 'Budget' }],
  });
  assert.equal(typoCol.kind, 'invalid_filter_column');
  assert.equal(typoCol.invalid_columns[0].suggestions[0], 'title');

  // 3. Invalid input / unexpected parameter / malformed filter shapes return structured errors (never throw or silently drop filters).
  assert.equal((await openTool.execute(null)).kind, 'invalid_input');
  assert.equal((await openTool.execute({ table: '' })).kind, 'invalid_input');
  const typoParam = await openTool.execute({ table: 'congress_bills', filter: [{ column: 'bill_id', value: '119-hr-1' }] });
  assert.equal(typoParam.kind, 'invalid_input');
  assert.deepEqual(typoParam.unexpected_keys, ['filter']);
  assert.deepEqual(typoParam.suggestions, ['filters']);
  assert.equal((await openTool.execute({ table: 'congress_bills', filters: 'bad' })).kind, 'invalid_filters');
  const badFilterItem = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'sponsor_id', value: 123 }],
  });
  assert.equal(badFilterItem.kind, 'invalid_filter');
  assert.equal(badFilterItem.invalid_filters[0].column, 'sponsor_id');
  assert.ok(badFilterItem.invalid_filters[0].suggestions.includes('sponsor_bioguide_id'));
  const extraFilterProp = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'sponsor_bioguide_id', value: 'S000148', extra: 'rejected' }],
  });
  assert.equal(extraFilterProp.kind, 'invalid_filter');
  assert.match(extraFilterProp.invalid_filters[0].reason, /Unexpected filter field/);

  // 4. Valid open_dataset call succeeds and serializes BigInt safely.
  const okResult = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'sponsor_bioguide_id', value: 'S000148' }],
  });
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0], {
    id: 'congress_bills',
    filters: [{ column: 'sponsor_bioguide_id', value: 'S000148' }],
  });
  assert.equal(okResult.id, 'congress_bills');
  assert.equal(okResult.rows[0].count, '9007199254740993');
  assert.deepEqual(
    readTool.execute().datasets.map((d) => d.id),
    ['congress_bills', 'federal_register', 'gao_recommendations'],
  );

  // 5. Slow load returns bounded loading status rather than hanging.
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
