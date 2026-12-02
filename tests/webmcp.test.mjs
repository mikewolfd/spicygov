import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';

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
const filterValues = await loadCjs('lib/filter-values.ts');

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
      { name: 'subjects', type: 'VARCHAR[]', description: '' },
      { name: 'target_candidates', type: 'STRUCT(cite_kind VARCHAR)[]', description: '' },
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

const EPHEMERAL_UI_SETTERS = new Set([
  'setSearch',
  'setFilterOpen',
  'setFilterColumn',
  'setFilterValue',
  'setMobile',
]);

const INTERACTIVE_JSX_PROPS = new Set([
  'onClick',
  'onSubmit',
  'onValueChange',
  'onCheckedChange',
  'onOpenChange',
  'onOpen',
  'onChange',
]);

const DIRECT_INLINE_MUTATION_NAMES = new Set([
  'navigate',
  'setLocation',
  'setColumns',
  'setRetry',
  'setRecord',
  'setRows',
  'setBusy',
  'setError',
  'setDone',
  'setLookup',
  'setRecordBusy',
  'setRecordError',
  'setSettledScanId',
  'stopLookup',
  'clearMarkLocation',
]);

/**
 * Inspect `app/page.tsx` using the TypeScript Compiler AST to verify that:
 * 1. Every interactive JSX event binding (direct function ref, arrow wrapper,
 *    or component action prop) only invokes inventoried Explorer commands or
 *    explicitly ephemeral local-input setters — never uninventoried arrow
 *    handlers or direct inline state/history/worker mutations.
 * 2. Every `app/page.tsx` command in `commands` corresponds to a real wired
 *    AST node (function/arrow declaration, tool hook call, or JSX icon element).
 */
function auditExplorerAstSurface(source, commands) {
  const ast = ts.createSourceFile('app/page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let explorerNode = null;
  function findExplorer(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'Explorer') {
      explorerNode = node;
      return;
    }
    ts.forEachChild(node, findExplorer);
  }
  findExplorer(ast);
  assert.ok(explorerNode?.body, 'Explorer component declaration must exist in app/page.tsx');

  // Collect all top-level callable declarations inside Explorer (both `function` and `const fn = () => ...`).
  const declaredHandlers = new Set();
  for (const stmt of explorerNode.body.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      declaredHandlers.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
        ) {
          declaredHandlers.add(decl.name.text);
        }
      }
    }
  }

  const wiredHandlers = new Set();
  const calledHooks = new Set();
  const jsxTags = new Set();
  const inlineMutations = [];

  function inspectEventExpr(expr) {
    if (ts.isIdentifier(expr)) {
      const name = expr.text;
      if (DIRECT_INLINE_MUTATION_NAMES.has(name)) {
        inlineMutations.push(name);
      } else if (!EPHEMERAL_UI_SETTERS.has(name) && declaredHandlers.has(name)) {
        wiredHandlers.add(name);
      }
      return;
    }
    function visitHandlerBody(node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee)) {
          const name = callee.text;
          if (DIRECT_INLINE_MUTATION_NAMES.has(name)) {
            inlineMutations.push(`${name}()`);
          } else if (!EPHEMERAL_UI_SETTERS.has(name) && declaredHandlers.has(name)) {
            wiredHandlers.add(name);
          }
        } else if (ts.isPropertyAccessExpression(callee)) {
          const full = callee.getText(ast);
          if (
            full.startsWith('window.history.') ||
            full.includes('worker.current') ||
            full.includes('recordWorker.current') ||
            full.includes('lookupWorker.current')
          ) {
            inlineMutations.push(`${full}()`);
          }
        }
      }
      ts.forEachChild(node, visitHandlerBody);
    }
    visitHandlerBody(expr);
  }

  function walkExplorer(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      calledHooks.add(node.expression.text);
    }
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) {
      jsxTags.add(node.tagName.text);
    }
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && INTERACTIVE_JSX_PROPS.has(node.name.text)) {
      if (node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) {
        inspectEventExpr(node.initializer.expression);
      }
    }
    ts.forEachChild(node, walkExplorer);
  }
  walkExplorer(explorerNode.body);

  const inventoriedNames = new Set();
  const unwiredInAst = [];
  for (const [id, entry] of Object.entries(commands)) {
    if (entry.source !== 'app/page.tsx') continue;
    const fnMatch = /^function\s+([A-Za-z0-9_]+)\($/.exec(entry.symbol);
    if (fnMatch) {
      const fnName = fnMatch[1];
      inventoriedNames.add(fnName);
      if (!declaredHandlers.has(fnName) || !wiredHandlers.has(fnName)) {
        unwiredInAst.push(`${id} (${fnName})`);
      }
    } else if (entry.symbol === 'useExplorerTools') {
      if (!calledHooks.has('useExplorerTools')) unwiredInAst.push(id);
    } else {
      if (!jsxTags.has(entry.symbol)) unwiredInAst.push(id);
    }
  }

  const missingFromInventory = [...wiredHandlers]
    .filter((name) => !inventoriedNames.has(name))
    .sort();

  return {
    wiredHandlers,
    missingFromInventory,
    unwiredInAst: unwiredInAst.sort(),
    inlineMutations: [...new Set(inlineMutations)].sort(),
  };
}

test('F5 & F7: closed-world WebMCP surface manifest reconciles against TypeScript AST JSX event-binding audit', () => {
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
        complete: true,
        scanId: 1,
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
  assert.deepEqual(webmcp.diffWebMcpSurface(names, explorerActions.EXPLORER_COMMAND_IDS), {
    undeclaredTools: [],
    missingTools: [],
    duplicateTools: [],
    unknownActions: [],
    missingActions: [],
  });

  // Verify non-page source entries exist and run full TypeScript AST audit on `app/page.tsx`.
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
  const audit = auditExplorerAstSurface(pageSource, explorerActions.EXPLORER_COMMANDS);
  assert.ok(audit.wiredHandlers.size >= 17, `expected all wired Explorer commands, got ${audit.wiredHandlers.size}`);
  assert.deepEqual(audit.missingFromInventory, [], 'every JSX-wired Explorer handler must be inventoried');
  assert.deepEqual(audit.unwiredInAst, [], 'every inventoried app/page.tsx command must be wired in AST');
  assert.deepEqual(audit.inlineMutations, [], 'JSX event bindings must not perform uninventoried inline state/history mutations');

  // Real negative assertions:
  // 1. Removing a real bound command entry from the inventory causes AST audit to fail naming that command!
  const withoutCloseDrawer = { ...explorerActions.EXPLORER_COMMANDS };
  delete withoutCloseDrawer['explorer.close_record_drawer'];
  assert.deepEqual(
    auditExplorerAstSurface(pageSource, withoutCloseDrawer).missingFromInventory,
    ['closeRecordDrawer'],
  );
  const withoutApplyFilter = { ...explorerActions.EXPLORER_COMMANDS };
  delete withoutApplyFilter['explorer.apply_filter'];
  assert.deepEqual(
    auditExplorerAstSurface(pageSource, withoutApplyFilter).missingFromInventory,
    ['applyFilter'],
  );

  // 2. Wiring an uninventoried arrow handler in JSX is caught by AST inspection!
  const withArrowCommand = pageSource
    .replace('  function choose(', '  const exportCsv = () => setRetry(1);\n  function choose(')
    .replace('<ChevronRight />', '<button onClick={exportCsv} /><ChevronRight />');
  assert.deepEqual(
    auditExplorerAstSurface(withArrowCommand, explorerActions.EXPLORER_COMMANDS).missingFromInventory,
    ['exportCsv'],
  );

  // 3. Direct inline state/history mutations in JSX (e.g. window.history.back() or setDone()) are caught!
  const withInlineHistory = pageSource.replace(
    '<ChevronRight />',
    '<button onClick={() => { window.history.back(); setDone(true); }} /><ChevronRight />',
  );
  assert.deepEqual(
    auditExplorerAstSurface(withInlineHistory, explorerActions.EXPLORER_COMMANDS).inlineMutations,
    ['setDone()', 'window.history.back()'],
  );

  assert.deepEqual(
    webmcp.diffWebMcpSurface(names, [...explorerActions.EXPLORER_COMMAND_IDS, 'explorer.export_csv']).unknownActions,
    ['explorer.export_csv'],
  );

  // Every intentionally unexposed action must carry a substantive rationale and stay disjoint from wrapped actions.
  const wrappedKeys = Object.keys(webmcp.WEBMCP_WRAPPED_ACTIONS);
  const unexposedEntries = Object.entries(webmcp.WEBMCP_UNEXPOSED_ACTIONS);
  assert.ok(unexposedEntries.length >= 17);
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

  // F8: Structured / list columns (`VARCHAR[]`, `STRUCT(...)[]`) fail closed before navigation.
  const listCol = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'subjects', value: 'Taxation' }],
  });
  assert.equal(listCol.kind, 'invalid_filter_value');
  assert.match(listCol.invalid_values[0].reason, /Exact scalar filtering is unavailable/);

  const structCol = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'target_candidates', value: 'usc' }],
  });
  assert.equal(structCol.kind, 'invalid_filter_value');
  assert.match(structCol.invalid_values[0].reason, /Exact scalar filtering is unavailable/);

  // F8: Extra key on an otherwise readable filter STILL validates column & typed value in the SAME response!
  const extraAndBadVal = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: 'not-a-number', extra: true }],
  });
  assert.equal(extraAndBadVal.kind, 'invalid_filters');
  assert.equal(extraAndBadVal.invalid_filters.length, 1);
  assert.equal(extraAndBadVal.invalid_values.length, 1);
  assert.equal(extraAndBadVal.invalid_values[0].column, 'congress');

  const extraAndBadCol = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'tital', value: 'Budget', extra: true }],
  });
  assert.equal(extraAndBadCol.kind, 'invalid_filters');
  assert.equal(extraAndBadCol.invalid_filters.length, 1);
  assert.equal(extraAndBadCol.invalid_columns.length, 1);
  assert.equal(extraAndBadCol.invalid_columns[0].suggestions[0], 'title');

  // F6: Known column with non-string primary `value` AND readable string `values[]` still validates the effective literals in ONE response!
  const badShapeAndBadAlt = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: 119, values: ['119', 'not-an-int'] }],
  });
  assert.equal(badShapeAndBadAlt.kind, 'invalid_filters');
  assert.equal(badShapeAndBadAlt.invalid_filters.length, 1);
  assert.equal(badShapeAndBadAlt.invalid_values.length, 1);
  assert.equal(badShapeAndBadAlt.invalid_values[0].column, 'congress');
  assert.deepEqual(badShapeAndBadAlt.invalid_values[0].invalid_values, ['not-an-int']);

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

  // 6. Valid typed filter call (including F8 `values` overriding unused display `value`) succeeds and matches reader semantics.
  const altFilter = { column: 'congress', value: '119th Congress', values: ['119', '120'] };
  assert.equal(
    filterValues.matchesFilters({ congress: 119 }, [altFilter], sampleCatalog[0].columns),
    true,
    'reader matchesFilters uses values[] when present',
  );
  const okResult = await openTool.execute({
    table: 'congress_bills',
    filters: [
      altFilter,
      { column: 'sponsor_bioguide_id', value: 'S000148' },
    ],
  });
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0], {
    id: 'congress_bills',
    filters: [
      altFilter,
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

test('F2 & F9: createExplorerOpenHandler binds outcomes to requestedScanId, reports supersession on concurrent sort/tool calls, and isolates catalogError', async () => {
  let loc = {
    id: 'congress_bills',
    filters: [{ column: 'congress', value: '119' }],
    cursor: 0,
    view: 'records',
  };
  let activeScanSeq = 1;
  let pendingRequestedScanId = null;
  let activeTimer = null;
  let retryCalls = 0;
  let navigateCalls = 0;
  // Simulate an Explorer state right after scan 1 FAILED on (congress_bills, congress=119).
  let liveState = {
    id: loc.id,
    filters: loc.filters,
    busy: false,
    error: 'We couldn’t read this file. Network timeout.',
    rows: [],
    columns: ['bill_id'],
    complete: false,
    activeScanId: 1,
    scanId: 1,
  };

  let nextScanOutcome = () => ({
    rows: [],
    error: 'We couldn’t read this file. Retry failed too.',
    complete: false,
    delayMs: 5,
  });

  function launchAsyncScan(targetId, targetFilters, sort) {
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    const seq = pendingRequestedScanId !== null ? pendingRequestedScanId : ++activeScanSeq;
    pendingRequestedScanId = null;
    const outcome = nextScanOutcome();
    liveState = {
      ...liveState,
      id: targetId,
      filters: targetFilters,
      sort,
      busy: true,
      error: '',
      complete: false,
      activeScanId: activeScanSeq,
    };
    activeTimer = setTimeout(() => {
      activeTimer = null;
      liveState = {
        ...liveState,
        id: targetId,
        filters: targetFilters,
        sort,
        busy: false,
        rows: outcome.rows,
        error: outcome.error,
        complete: outcome.complete,
        activeScanId: activeScanSeq,
        scanId: seq,
      };
    }, outcome.delayMs ?? 5);
  }

  const explorerOpen = webmcp.createExplorerOpenHandler({
    getLocation: () => loc,
    allocateScanId: () => {
      const id = ++activeScanSeq;
      pendingRequestedScanId = id;
      liveState = { ...liveState, activeScanId: id };
      return id;
    },
    navigate: (next) => {
      navigateCalls++;
      const depsChanged =
        next.id !== loc.id ||
        JSON.stringify(next.filters) !== JSON.stringify(loc.filters) ||
        next.cursor !== loc.cursor ||
        Boolean(loc.sort) ||
        Boolean(loc.connection) ||
        Boolean(loc.detail);
      loc = { ...next };
      liveState = { ...liveState, id: next.id, filters: next.filters, sort: undefined, error: '' };
      if (depsChanged) launchAsyncScan(next.id, next.filters, undefined);
    },
    restartScan: () => {
      retryCalls++;
      launchAsyncScan(loc.id, loc.filters, loc.sort);
    },
  });

  const tools = webmcp.buildExplorerTools({
    catalog: sampleCatalog,
    getState: () => liveState,
    open: explorerOpen,
    pollIntervalMs: 1,
    maxPollAttempts: 40,
  });
  const openTool = tools.find((t) => t.name === 'open_dataset');

  // 1. Reopening the exact same failed query restarts the scan and reports the fresh reader_error (NEVER stale empty rows!).
  const retryFailure = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: '119' }],
  });
  assert.equal(retryCalls, 1, 'same-query retry must invoke restartScan');
  assert.equal(navigateCalls, 0);
  assert.equal(retryFailure.kind, 'reader_error');
  assert.match(retryFailure.error, /Retry failed too/);

  // 2. Retrying the same query when upstream recovers returns fresh rows with complete: true and no leaked internal scan IDs.
  nextScanOutcome = () => ({
    rows: [{ bill_id: '119-hr-1' }],
    error: '',
    complete: true,
  });
  const retryRecovery = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: '119' }],
  });
  assert.equal(retryCalls, 2);
  assert.equal(retryRecovery.rows.length, 1);
  assert.equal(retryRecovery.rows[0].bill_id, '119-hr-1');
  assert.equal(retryRecovery.complete, true);
  assert.equal('scanId' in retryRecovery, false, 'internal scanId stays out of public read payload');
  assert.equal('activeScanId' in retryRecovery, false, 'internal activeScanId stays out of public read payload');

  // 3. Same scan deps from `view: 'about'` switches view to 'records' AND restarts the scan with explicit `complete: false`.
  loc = { ...loc, view: 'about' };
  nextScanOutcome = () => ({
    rows: [],
    error: '',
    complete: false,
  });
  const incompleteBounded = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: '119' }],
  });
  assert.equal(loc.view, 'records');
  assert.equal(retryCalls, 3, 'view-only change with same scan deps must still restart scan');
  assert.deepEqual(incompleteBounded.rows, []);
  assert.equal(incompleteBounded.complete, false, 'incomplete bounded scan must report complete: false');

  // 4. F2: Concurrent UI sort on the SAME table & filters cancels the tool scan and causes open_dataset to report `superseded`
  //    rather than silently returning the sort scan's rows!
  let sortOutcomes = [
    { rows: [{ bill_id: 'unsorted-1' }], error: '', complete: true, delayMs: 25 },
    { rows: [{ bill_id: 'sorted-by-title-99' }], error: '', complete: true, delayMs: 4 },
  ];
  nextScanOutcome = () => sortOutcomes.shift();
  const pendingOpenPromise = openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: '119' }],
  });
  // While the tool's scan is still running, the user sorts the same table & filters!
  setTimeout(() => {
    loc = { ...loc, sort: { column: 'title', direction: 'asc' } };
    launchAsyncScan(loc.id, loc.filters, loc.sort);
  }, 2);
  const sortRaceResult = await pendingOpenPromise;
  assert.equal(sortRaceResult.kind, 'superseded', 'concurrent UI sort must supersede pending open_dataset call');
  // Wait for sort scan to finish before next subcase.
  await new Promise((r) => setTimeout(r, 15));

  // 5. F2: Two simultaneous open_dataset calls on the SAME query: Call 1 reports `superseded`, Call 2 returns its exact scan!
  let concurrentOutcomes = [
    { rows: [{ bill_id: 'call-1-stale' }], error: '', complete: true, delayMs: 20 },
    { rows: [{ bill_id: 'call-2-winner' }], error: '', complete: true, delayMs: 6 },
  ];
  nextScanOutcome = () => concurrentOutcomes.shift();
  const call1Promise = openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: '119' }],
  });
  const call2Promise = openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: '119' }],
  });
  const [call1Result, call2Result] = await Promise.all([call1Promise, call2Promise]);
  assert.equal(call1Result.kind, 'superseded', 'first simultaneous open_dataset call must report superseded');
  assert.equal(call2Result.rows[0].bill_id, 'call-2-winner');
  assert.equal(call2Result.complete, true);

  // 6. F2: Catalog reload error stays separate from worker scan settlement (never hijacks scanId!).
  nextScanOutcome = () => ({
    rows: [{ bill_id: '119-hr-77' }],
    error: '',
    complete: true,
    delayMs: 8,
  });
  const catalogRacePromise = openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: '119' }],
  });
  setTimeout(() => {
    // Catalog warning/error updates `catalogError` without mutating `activeScanId` or `scanId`.
    liveState = { ...liveState, catalogError: 'Metadata refresh delayed.' };
  }, 2);
  const catalogRaceResult = await catalogRacePromise;
  assert.equal(catalogRaceResult.rows[0].bill_id, '119-hr-77');
  assert.equal(catalogRaceResult.catalogError, 'Metadata refresh delayed.');
  assert.equal(catalogRaceResult.complete, true);
});
