import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
const { mergePendingCatalog } = await loadCjs('lib/use-collection.ts');
const { subjectBinding } = await loadCjs('lib/reader-binding.ts');
const { readPage, FILE_IDENTITY_CHANGED_MESSAGE, requiresCatalogReload } = await loadCjs('lib/reader.ts');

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
  'onNavigate',
  'onContinue',
  'onStop',
  'onRetry',
  'onClick',
  'onSubmit',
  'onValueChange',
  'onCheckedChange',
  'onOpenChange',
  'onOpen',
  'onCiteClick',
  'onChange',
]);

const DIRECT_INLINE_MUTATION_NAMES = new Set([
  'navigate',
  'setLocation',
  'setColumns',
  'setRetry',
  'setScanRetry',
  'setRecord',
  'setList',
  'setBusy',
  'setError',
  'setDone',
  'setSettledScanId',
  'stopRecordRead',
  'stopLookup',
  'disposeLookup',
  'clearMarkLocation',
  'restartListScan',
]);

function auditTableProvenancePublisherAnchor(provenanceSource) {
  const provAst = ts.createSourceFile(
    'components/table-provenance.tsx',
    provenanceSource,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let hasSourceUrlAnchor = false;
  function walkProv(node) {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      node.tagName.text === 'a'
    ) {
      const attrs = new Map();
      for (const prop of node.attributes.properties) {
        if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name)) {
          attrs.set(prop.name.text, prop.initializer);
        }
      }
      const hrefInit = attrs.get('href');
      const targetInit = attrs.get('target');
      const isBlankTarget =
        targetInit && ts.isStringLiteral(targetInit) && targetInit.text === '_blank';
      if (
        isBlankTarget &&
        hrefInit &&
        ts.isJsxExpression(hrefInit) &&
        hrefInit.expression &&
        ts.isPropertyAccessExpression(hrefInit.expression) &&
        ts.isIdentifier(hrefInit.expression.expression) &&
        hrefInit.expression.expression.text === 'source' &&
        hrefInit.expression.name.text === 'url'
      ) {
        hasSourceUrlAnchor = true;
      }
    }
    ts.forEachChild(node, walkProv);
  }
  walkProv(provAst);
  return hasSourceUrlAnchor;
}

/**
 * Inspect `app/page.tsx` and `components/table-provenance.tsx` using the
 * TypeScript Compiler AST to verify that:
 * 1. Every interactive JSX event binding (including `onCiteClick`, conditional
 *    references like `cond ? fnA : fnB`, and local variable aliases resolved
 *    strictly in lexical scope) only invokes top-level inventoried Explorer
 *    commands or explicitly ephemeral local-input setters — never uninventoried
 *    handlers, shadowed nested handlers, or inline state/history mutations.
 * 2. Every `app/page.tsx` command in `commands` corresponds to its specific
 *    wired AST node (function/arrow declaration, tool hook call, Parquet
 *    `<a href={m.url} target="_blank">` anchor, or third-party publisher
 *    navigation via `<a href={display(record...)} target="_blank">` AND
 *    `<TableProvenance>` backed by `<a href={source.url} target="_blank">`).
 */
function auditExplorerAstSurface(source, commands, provenanceSource) {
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

  function createsScope(node) {
    return (
      ts.isBlock(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isCatchClause(node) ||
      ts.isCaseBlock(node)
    );
  }

  // Build a proper lexical scope tree so nested declarations cannot clobber
  // outer aliases and every identifier resolves in its enclosing lexical scope.
  const nodeScope = new Map();
  const explorerBodyScope = { parent: null, bindings: new Map(), isExplorerBody: true };
  const topLevelDeclaredHandlers = new Set();

  function addBindingNames(bindingName, scope, kind, declNode, init) {
    if (ts.isIdentifier(bindingName)) {
      scope.bindings.set(bindingName.text, { kind, node: declNode, init, scope });
    } else if (ts.isObjectBindingPattern(bindingName) || ts.isArrayBindingPattern(bindingName)) {
      for (const el of bindingName.elements) {
        if (ts.isBindingElement(el)) {
          addBindingNames(el.name, scope, kind, declNode, undefined);
        }
      }
    }
  }

  function buildScopes(node, currentScope) {
    let scope = currentScope;
    if (node === explorerNode.body) {
      scope = explorerBodyScope;
    } else if (createsScope(node)) {
      scope = { parent: currentScope, bindings: new Map(), isExplorerBody: false };
    }
    nodeScope.set(node, scope);

    if (ts.isFunctionDeclaration(node) && node.name && node !== explorerNode) {
      currentScope.bindings.set(node.name.text, { kind: 'handler', node, scope: currentScope });
      if (currentScope.isExplorerBody) topLevelDeclaredHandlers.add(node.name.text);
      for (const param of node.parameters) {
        addBindingNames(param.name, scope, 'param', param, undefined);
      }
    } else if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
      if (ts.isFunctionExpression(node) && node.name) {
        scope.bindings.set(node.name.text, { kind: 'handler', node, scope });
      }
      for (const param of node.parameters) {
        addBindingNames(param.name, scope, 'param', param, undefined);
      }
    } else if (ts.isVariableDeclaration(node)) {
      const init = node.initializer;
      if (ts.isIdentifier(node.name) && init) {
        const isFn = ts.isArrowFunction(init) || ts.isFunctionExpression(init);
        scope.bindings.set(node.name.text, {
          kind: isFn ? 'handler' : 'alias',
          node,
          init,
          scope,
        });
        if (isFn && scope.isExplorerBody) topLevelDeclaredHandlers.add(node.name.text);
      } else {
        addBindingNames(node.name, scope, 'other', node, undefined);
      }
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      addBindingNames(node.variableDeclaration.name, scope, 'param', node.variableDeclaration, undefined);
    }

    ts.forEachChild(node, (child) => buildScopes(child, scope));
  }
  buildScopes(explorerNode.body, explorerBodyScope);

  function resolveLexical(name, startScope) {
    let cur = startScope;
    while (cur) {
      if (cur.bindings.has(name)) return cur.bindings.get(name);
      cur = cur.parent;
    }
    return null;
  }

  const wiredHandlers = new Set();
  const nestedWiredHandlers = new Set();
  const calledHooks = new Set();
  let hasParquetDownloadAnchor = false;
  let hasRecordFieldExternalAnchor = false;
  let hasTableProvenanceElement = false;
  const inlineMutations = [];

  function inspectEventExpr(expr, seenAliasNodes = new Set()) {
    function visit(node) {
      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        // Skip property names (`obj.foo`), object literal keys (`{ foo: 1 }`), parameter names, declaration names, and type refs.
        if (
          (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          (ts.isPropertyAssignment(parent) && parent.name === node) ||
          (ts.isParameter(parent) && parent.name === node) ||
          (ts.isVariableDeclaration(parent) && parent.name === node) ||
          (ts.isFunctionDeclaration(parent) && parent.name === node) ||
          (ts.isFunctionExpression(parent) && parent.name === node) ||
          ts.isTypeReferenceNode(parent)
        ) {
          return;
        }
        const name = node.text;
        const binding = resolveLexical(name, nodeScope.get(node));
        if (DIRECT_INLINE_MUTATION_NAMES.has(name) && (!binding || binding.scope.isExplorerBody)) {
          inlineMutations.push(name);
          return;
        }
        if (EPHEMERAL_UI_SETTERS.has(name) && (!binding || (binding.scope.isExplorerBody && binding.kind !== 'handler'))) {
          return;
        }
        if (!binding || binding.kind === 'param' || binding.kind === 'other') {
          return;
        }
        if (binding.kind === 'handler') {
          if (binding.scope.isExplorerBody) {
            wiredHandlers.add(name);
          } else {
            nestedWiredHandlers.add(name);
          }
          return;
        }
        if (binding.kind === 'alias' && binding.init && !seenAliasNodes.has(binding.node)) {
          const nextSeen = new Set(seenAliasNodes);
          nextSeen.add(binding.node);
          inspectEventExpr(binding.init, nextSeen);
        }
        return;
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const full = node.expression.getText(ast);
        if (
          full.startsWith('window.history.') ||
          full.includes('worker.current') ||
          full.includes('recordWorker.current') ||
          full.includes('lookupWorker.current')
        ) {
          inlineMutations.push(`${full}()`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(expr);
  }

  function inspectAnchorElement(node) {
    const attrs = new Map();
    for (const prop of node.attributes.properties) {
      if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name)) {
        attrs.set(prop.name.text, prop.initializer);
      }
    }
    const hrefInit = attrs.get('href');
    const targetInit = attrs.get('target');
    const isBlankTarget = targetInit && ts.isStringLiteral(targetInit) && targetInit.text === '_blank';
    if (!isBlankTarget || !hrefInit || !ts.isJsxExpression(hrefInit) || !hrefInit.expression) {
      return;
    }
    const expr = hrefInit.expression;
    if (
      ts.isPropertyAccessExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === 'm' &&
      expr.name.text === 'url'
    ) {
      hasParquetDownloadAnchor = true;
    }
    if (
      ts.isCallExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === 'display' &&
      expr.arguments.length === 1 &&
      /\brecord\b/.test(expr.arguments[0].getText(ast))
    ) {
      hasRecordFieldExternalAnchor = true;
    }
  }

  function walkExplorer(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      calledHooks.add(node.expression.text);
    }
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) {
      if (node.tagName.text === 'a') {
        inspectAnchorElement(node);
      } else if (node.tagName.text === 'TableProvenance') {
        hasTableProvenanceElement = true;
      }
    }
    if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && INTERACTIVE_JSX_PROPS.has(node.name.text)) {
      if (node.initializer && ts.isJsxExpression(node.initializer) && node.initializer.expression) {
        inspectEventExpr(node.initializer.expression);
      }
    }
    ts.forEachChild(node, walkExplorer);
  }
  walkExplorer(explorerNode.body);

  const hasExternalSourceAnchor =
    hasRecordFieldExternalAnchor &&
    hasTableProvenanceElement &&
    auditTableProvenancePublisherAnchor(provenanceSource);

  const inventoriedNames = new Set();
  const unwiredInAst = [];
  for (const [id, entry] of Object.entries(commands)) {
    if (entry.source !== 'app/page.tsx') continue;
    const fnMatch = /^function\s+([A-Za-z0-9_]+)\($/.exec(entry.symbol);
    if (fnMatch) {
      const fnName = fnMatch[1];
      inventoriedNames.add(fnName);
      if (!topLevelDeclaredHandlers.has(fnName) || !wiredHandlers.has(fnName)) {
        unwiredInAst.push(`${id} (${fnName})`);
      }
    } else if (entry.symbol === 'useExplorerTools') {
      if (!calledHooks.has('useExplorerTools')) unwiredInAst.push(id);
    } else if (id === 'explorer.download_parquet') {
      if (!hasParquetDownloadAnchor) unwiredInAst.push(id);
    } else if (id === 'explorer.open_external_source') {
      if (!hasExternalSourceAnchor) unwiredInAst.push(id);
    }
  }

  const missingFromInventory = [
    ...[...wiredHandlers].filter((name) => !inventoriedNames.has(name)),
    ...nestedWiredHandlers,
  ].sort();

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
  const provenanceSource = readSource('components/table-provenance.tsx');
  const audit = auditExplorerAstSurface(pageSource, explorerActions.EXPLORER_COMMANDS, provenanceSource);
  assert.ok(audit.wiredHandlers.size >= 17, `expected all wired Explorer commands, got ${audit.wiredHandlers.size}`);
  assert.deepEqual(audit.missingFromInventory, [], 'every JSX-wired Explorer handler must be inventoried');
  assert.deepEqual(audit.unwiredInAst, [], 'every inventoried app/page.tsx command must be wired in AST');
  assert.deepEqual(audit.inlineMutations, [], 'JSX event bindings must not perform uninventoried inline state/history mutations');

  // Real negative assertions:
  // 1. Removing a real bound command entry from the inventory causes AST audit to fail naming that command!
  const withoutCloseDrawer = { ...explorerActions.EXPLORER_COMMANDS };
  delete withoutCloseDrawer['explorer.close_record_drawer'];
  assert.deepEqual(
    auditExplorerAstSurface(pageSource, withoutCloseDrawer, provenanceSource).missingFromInventory,
    ['closeRecordDrawer'],
  );
  const withoutApplyFilter = { ...explorerActions.EXPLORER_COMMANDS };
  delete withoutApplyFilter['explorer.apply_filter'];
  assert.deepEqual(
    auditExplorerAstSurface(pageSource, withoutApplyFilter, provenanceSource).missingFromInventory,
    ['applyFilter'],
  );

  // 2. Wiring an uninventoried arrow handler in JSX is caught by AST inspection!
  const withArrowCommand = pageSource
    .replace('  function choose(', '  const exportCsv = () => setRetry(1);\n  function choose(')
    .replace('<ChevronRight />', '<button onClick={exportCsv} /><ChevronRight />');
  assert.deepEqual(
    auditExplorerAstSurface(withArrowCommand, explorerActions.EXPLORER_COMMANDS, provenanceSource).missingFromInventory,
    ['exportCsv'],
  );

  // 3. F3: Uninventoried handler referenced inside a conditional expression (`busy ? fnA : fnB`) is caught!
  const withConditionalRef = pageSource
    .replace('  function choose(', '  function sneakyConditional() {}\n  function choose(')
    .replace('<ChevronRight />', '<button onClick={busy ? sneakyConditional : retryRead} /><ChevronRight />');
  assert.deepEqual(
    auditExplorerAstSurface(withConditionalRef, explorerActions.EXPLORER_COMMANDS, provenanceSource).missingFromInventory,
    ['sneakyConditional'],
  );

  // 4. F3: Uninventoried handler wired via `onCiteClick` through a local variable declaration is caught!
  const withSneakyCiteClick = pageSource.replace(
    'const handleCiteClick = fieldCitations.some((item) => item.targetTable && item.filters)',
    'const sneakyCiteHandler = () => false;\n                      const handleCiteClick = fieldCitations.some((item) => item.targetTable && item.filters) ? sneakyCiteHandler : undefined;\n                      const _orig = fieldCitations.some((item) => item.targetTable && item.filters)',
  ).replace(
    '? onInlineCiteClick\n                        : undefined;',
    '? onInlineCiteClick : undefined; void _orig;',
  );
  assert.deepEqual(
    auditExplorerAstSurface(withSneakyCiteClick, explorerActions.EXPLORER_COMMANDS, provenanceSource).missingFromInventory,
    ['sneakyCiteHandler'],
  );

  // 5. F4: Lexical scoping — an unrelated nested block declaring `const handleCiteClick = () => false;`
  //    MUST NOT clobber the sibling RecordText's lexical `handleCiteClick`, while a nested handler
  //    shadowing an inventoried command name (`retryRead`) in JSX scope IS caught!
  const withUnrelatedInnerShadow = pageSource.replace(
    '  function choose(',
    '  { const handleCiteClick = () => false; void handleCiteClick; }\n  function choose(',
  );
  assert.deepEqual(
    auditExplorerAstSurface(withUnrelatedInnerShadow, explorerActions.EXPLORER_COMMANDS, provenanceSource).missingFromInventory,
    [],
    'unrelated inner block shadowing a local alias must not corrupt outer lexical resolution',
  );
  const withShadowedNestedHandler = pageSource.replace(
    '<ChevronRight />',
    '{(() => { const retryRead = () => {}; return <button onClick={retryRead} />; })()}<ChevronRight />',
  );
  assert.deepEqual(
    auditExplorerAstSurface(withShadowedNestedHandler, explorerActions.EXPLORER_COMMANDS, provenanceSource).missingFromInventory,
    ['retryRead'],
    'nested arrow handler shadowing an inventoried command name must be flagged as uninventoried',
  );

  // 6. F3: Removing the Parquet download `<a href={m.url}>` anchor while leaving `<Download />` icon fails AST audit!
  const withoutDownloadAnchor = pageSource.replace(
    '<a href={m.url} target="_blank" rel="noreferrer">',
    '<span>',
  ).replace(
    '<ExternalLink size={13} />\n                      </a>',
    '<ExternalLink size={13} />\n                      </span>',
  );
  assert.deepEqual(
    auditExplorerAstSurface(withoutDownloadAnchor, explorerActions.EXPLORER_COMMANDS, provenanceSource).unwiredInAst,
    ['explorer.download_parquet'],
  );

  // 7. F4: Removing publisher links (`display(record...)` and/or `<TableProvenance>` or `source.url` in TableProvenance)
  //    MUST fail AST audit with `explorer.open_external_source` even while the shared header Data docs link (`https://docs.spicygov.ai`) stays intact!
  const siteHeaderSource = readSource('components/site-header.tsx');
  assert.ok(
    pageSource.includes('<SiteHeader') && siteHeaderSource.includes('https://docs.spicygov.ai'),
    'shared header Data docs link remains present in negative cases',
  );
  const withoutRecordPublisherAnchor = pageSource.replace(
    'href={display(record![c.name])}',
    'data-href={display(record![c.name])}',
  );
  assert.deepEqual(
    auditExplorerAstSurface(withoutRecordPublisherAnchor, explorerActions.EXPLORER_COMMANDS, provenanceSource).unwiredInAst,
    ['explorer.open_external_source'],
  );
  const withoutTableProvenanceUsage = pageSource.replace(
    '<TableProvenance table={table} catalog={catalog} />',
    '<div />',
  );
  assert.deepEqual(
    auditExplorerAstSurface(withoutTableProvenanceUsage, explorerActions.EXPLORER_COMMANDS, provenanceSource).unwiredInAst,
    ['explorer.open_external_source'],
  );
  const withoutBothPublisherControls = withoutRecordPublisherAnchor.replace(
    '<TableProvenance table={table} catalog={catalog} />',
    '<div />',
  );
  assert.deepEqual(
    auditExplorerAstSurface(withoutBothPublisherControls, explorerActions.EXPLORER_COMMANDS, provenanceSource).unwiredInAst,
    ['explorer.open_external_source'],
    'header Data docs https:// link must never stand in for third-party publisher controls',
  );
  const withoutProvenanceSourceUrl = provenanceSource.replace(
    '<a href={source.url} target="_blank" rel="noreferrer">{source.name} ↗</a>',
    '<span>{source.name}</span>',
  );
  assert.deepEqual(
    auditExplorerAstSurface(pageSource, explorerActions.EXPLORER_COMMANDS, withoutProvenanceSourceUrl).unwiredInAst,
    ['explorer.open_external_source'],
  );

  // 8. Direct inline state/history mutations in JSX (e.g. window.history.back() or setDone()) are caught!
  const withInlineHistory = pageSource.replace(
    '<ChevronRight />',
    '<button onClick={() => { window.history.back(); setDone(true); }} /><ChevronRight />',
  );
  assert.deepEqual(
    auditExplorerAstSurface(withInlineHistory, explorerActions.EXPLORER_COMMANDS, provenanceSource).inlineMutations,
    ['setDone', 'window.history.back()'],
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

  // F6 & F4: Known column with non-string primary `value` AND readable string `values[]` (<= 8 entries)
  // validates and deduplicates effective literals in ONE response; >8-entry arrays fail shape check in O(1) without scanning every entry.
  const badShapeAndBadAlt = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: 119, values: ['119', 'not-an-int', 'not-an-int'] }],
  });
  assert.equal(badShapeAndBadAlt.kind, 'invalid_filters');
  assert.equal(badShapeAndBadAlt.invalid_filters.length, 1);
  assert.equal(badShapeAndBadAlt.invalid_values.length, 1);
  assert.equal(badShapeAndBadAlt.invalid_values[0].column, 'congress');
  assert.deepEqual(badShapeAndBadAlt.invalid_values[0].invalid_values, ['not-an-int']);

  const oversizedValues = Array.from({ length: 500 }, (_, i) => `bad-int-${i}`);
  const overlongResult = await openTool.execute({
    table: 'congress_bills',
    filters: [{ column: 'congress', value: '119', values: oversizedValues }],
  });
  assert.equal(overlongResult.kind, 'invalid_filter');
  assert.equal(overlongResult.invalid_filters.length, 1);
  assert.equal(overlongResult.invalid_values, undefined, 'overlong >8 values array must fail closed on shape without scanning all entries');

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

test('F1 & F2: committed scanIntent survives delayed passive effects & batched B-then-A, isolates catalog errors, and preserves separate-table binding across refresh', async () => {
  const filtersA = [{ column: 'congress', value: '119' }];
  // Committed React state vs synchronous locationRef (mirroring React 18/19 batching + passive effects in app/page.tsx!).
  let committedLoc = {
    id: 'congress_bills',
    filters: filtersA,
    cursor: 0,
    view: 'records',
  };
  let locationRef = { current: committedLoc };
  let queuedLoc = committedLoc;
  let committedScanIntent = { id: 1, table: 'congress_bills', filters: filtersA, isTool: false };
  let queuedScanIntent = committedScanIntent;
  let committedScanRetry = 0;
  let queuedScanRetry = 0;
  let catalogState = {
    tables: sampleCatalog.map((t) => ({
      ...t,
      members: [{ url: `https://data.spicygov.ai/${t.id}.parquet`, byteSize: 1024, rows: t.rows, etag: `"${t.id}-v1"` }],
    })),
    joins: [],
    metadata: { state: 'current' },
    publicationsPending: false,
  };
  let committedTableBinding = subjectBinding(catalogState.tables.find((t) => t.id === committedLoc.id));
  let catalogReloadCalls = 0;
  let commitScheduled = false;

  let activeScanSeq = 1;
  let activeTimer = null;
  let retryCalls = 0;
  let navigateCalls = 0;

  let liveState = {
    id: committedLoc.id,
    filters: committedLoc.filters,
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

  // Mirrors app/page.tsx list useEffect: binds strictly to its own render's committed `renderIntent`!
  function runListEffect(renderLoc, renderIntent) {
    if (activeTimer) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    const toolMatchesRender =
      !renderIntent.isTool ||
      (renderIntent.table === renderLoc.id &&
        JSON.stringify(renderIntent.filters) === JSON.stringify(renderLoc.filters) &&
        renderLoc.cursor === 0 &&
        !renderLoc.sort &&
        !renderLoc.connection &&
        !renderLoc.detail);
    const seq = toolMatchesRender ? renderIntent.id : ++activeScanSeq;

    const outcome = nextScanOutcome(renderLoc);
    liveState = {
      ...liveState,
      id: renderLoc.id,
      filters: renderLoc.filters,
      sort: renderLoc.sort,
      busy: true,
      error: '',
      complete: false,
      activeScanId: activeScanSeq,
    };
    activeTimer = setTimeout(() => {
      activeTimer = null;
      liveState = {
        ...liveState,
        id: renderLoc.id,
        filters: renderLoc.filters,
        sort: renderLoc.sort,
        busy: false,
        rows: outcome.rows,
        error: outcome.error,
        complete: outcome.complete,
        activeScanId: activeScanSeq,
        scanId: seq,
      };
    }, outcome.delayMs ?? 5);
  }

  let pendingDelayedEffect = null;

  function applyCatalogSnapshot(nextCollection) {
    catalogState = nextCollection;
    const table = catalogState.tables.find((t) => t.id === committedLoc.id);
    const nextBinding = table ? subjectBinding(table) : undefined;
    const bindingChanged = nextBinding !== committedTableBinding;
    committedTableBinding = nextBinding;
    if (bindingChanged) {
      if (activeTimer) {
        clearTimeout(activeTimer);
        activeTimer = null;
      }
      if (table) {
        runListEffect(committedLoc, committedScanIntent);
      }
    }
  }

  // Simulate React batched render commit + pre-render flush of any pending passive effect + list useEffect deps.
  function scheduleReactCommit() {
    if (commitScheduled) return;
    commitScheduled = true;
    queueMicrotask(() => {
      commitScheduled = false;
      // React flushes pending passive effects from an earlier committed render BEFORE processing newer render work!
      if (pendingDelayedEffect) {
        const delayed = pendingDelayedEffect;
        pendingDelayedEffect = null;
        delayed();
      }
      const table = catalogState.tables.find((t) => t.id === queuedLoc.id);
      const nextBinding = table ? subjectBinding(table) : undefined;
      const depsChanged =
        nextBinding !== committedTableBinding ||
        queuedLoc.id !== committedLoc.id ||
        JSON.stringify(queuedLoc.filters) !== JSON.stringify(committedLoc.filters) ||
        queuedLoc.cursor !== committedLoc.cursor ||
        JSON.stringify(queuedLoc.sort) !== JSON.stringify(committedLoc.sort) ||
        queuedScanRetry !== committedScanRetry ||
        queuedScanIntent.id !== committedScanIntent.id;
      committedLoc = queuedLoc;
      committedScanIntent = queuedScanIntent;
      committedScanRetry = queuedScanRetry;
      committedTableBinding = nextBinding;
      locationRef.current = committedLoc;
      if (depsChanged) {
        runListEffect(committedLoc, committedScanIntent);
      }
    });
  }

  const explorerOpen = webmcp.createExplorerOpenHandler({
    getLocation: () => locationRef.current,
    allocateScanId: (table, filters) => {
      const id = ++activeScanSeq;
      queuedScanIntent = { id, table, filters, isTool: true };
      liveState = { ...liveState, activeScanId: id };
      return id;
    },
    navigate: (next) => {
      navigateCalls++;
      locationRef.current = next;
      queuedLoc = next;
      liveState = { ...liveState, id: next.id, filters: next.filters, sort: undefined, error: '' };
      scheduleReactCommit();
    },
    restartScan: () => {
      // Worker-only restartScan increments scanRetry and NEVER triggers catalog reload!
      retryCalls++;
      queuedScanRetry++;
      liveState = { ...liveState, busy: true, error: '', complete: false };
      scheduleReactCommit();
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

  // 1. Reopening the exact same failed query restarts worker scan only (0 catalog reloads) and reports fresh reader_error.
  const retryFailure = await openTool.execute({
    table: 'congress_bills',
    filters: filtersA,
  });
  assert.equal(retryCalls, 1);
  assert.equal(navigateCalls, 0);
  assert.equal(catalogReloadCalls, 0, 'WebMCP retry must not trigger catalog reload');
  assert.equal(retryFailure.kind, 'reader_error');
  assert.match(retryFailure.error, /Retry failed too/);

  // 2. Retrying the same query on recovery returns rows with complete: true and omits internal scan IDs.
  nextScanOutcome = () => ({
    rows: [{ bill_id: '119-hr-1' }],
    error: '',
    complete: true,
  });
  const retryRecovery = await openTool.execute({
    table: 'congress_bills',
    filters: filtersA,
  });
  assert.equal(retryRecovery.rows[0].bill_id, '119-hr-1');
  assert.equal(retryRecovery.complete, true);
  assert.equal('scanId' in retryRecovery, false);
  assert.equal('activeScanId' in retryRecovery, false);

  // 3. F1 (BLOCKER): Batched B-then-A from one committed A view before React commits!
  const launchedTables = [];
  nextScanOutcome = (renderLoc) => {
    launchedTables.push(renderLoc.id);
    return {
      rows: [{ bill_id: `fresh-${renderLoc.id}` }],
      error: '',
      complete: true,
      delayMs: 5,
    };
  };
  const batchedB = openTool.execute({ table: 'federal_register', filters: [] });
  const batchedA = openTool.execute({ table: 'congress_bills', filters: filtersA });
  const [resB, resA] = await Promise.all([batchedB, batchedA]);
  assert.equal(resB.kind, 'superseded', 'displaced batched call B must settle as superseded');
  assert.deepEqual(launchedTables, ['congress_bills'], 'batched B-then-A must run only final query A');
  assert.equal(resA.id, 'congress_bills');
  assert.equal(resA.rows[0].bill_id, 'fresh-congress_bills');
  assert.equal(resA.complete, true);

  // 4. F1 (BLOCKER): Delayed older passive effect flushing BEFORE a newer tool open's render commits!
  //    An older Render 1 for A (`congress_bills`) committed and its passive effect is still pending.
  //    WebMCP opens B (`federal_register`) in that interval. React flushes A's pending passive effect first,
  //    then commits B. A's effect MUST use Render 1's own committed scanIntent (never discarding or advancing B's ID!),
  //    so B launches with its exact requested scanId and returns B's rows (NOT `superseded`)!
  const delayedEffectTrace = [];
  const staleRender1Loc = { ...committedLoc };
  const staleRender1Intent = { ...committedScanIntent, isTool: false };
  nextScanOutcome = (renderLoc) => {
    delayedEffectTrace.push(renderLoc.id);
    return {
      rows: [{ document_number: `doc-${renderLoc.id}` }],
      error: '',
      complete: true,
      delayMs: 5,
    };
  };
  pendingDelayedEffect = () => {
    runListEffect(staleRender1Loc, staleRender1Intent);
  };
  const delayedRaceResult = await openTool.execute({ table: 'federal_register', filters: [] });
  assert.deepEqual(
    delayedEffectTrace,
    ['congress_bills', 'federal_register'],
    'older delayed passive effect flushes first, then newer tool render runs B cleanly',
  );
  assert.equal(delayedRaceResult.kind, undefined, 'delayed older effect must never supersede newer tool request B');
  assert.equal(delayedRaceResult.id, 'federal_register');
  assert.equal(delayedRaceResult.rows[0].document_number, 'doc-federal_register');
  assert.equal(delayedRaceResult.complete, true);

  // 5. Same scan deps from `view: 'about'` switches view to 'records' AND returns incomplete bounded `complete: false`.
  committedLoc = { id: 'congress_bills', filters: filtersA, cursor: 0, view: 'about' };
  queuedLoc = committedLoc;
  locationRef.current = committedLoc;
  committedTableBinding = subjectBinding(catalogState.tables.find((t) => t.id === 'congress_bills'));
  nextScanOutcome = () => ({ rows: [], error: '', complete: false });
  const incompleteBounded = await openTool.execute({ table: 'congress_bills', filters: filtersA });
  assert.equal(committedLoc.view, 'records');
  assert.deepEqual(incompleteBounded.rows, []);
  assert.equal(incompleteBounded.complete, false);

  // 6. Concurrent UI sort on the SAME table & filters supersedes pending open_dataset call.
  const sortOutcomes = [
    { rows: [{ bill_id: 'unsorted-1' }], error: '', complete: true, delayMs: 25 },
    { rows: [{ bill_id: 'sorted-by-title-99' }], error: '', complete: true, delayMs: 4 },
  ];
  nextScanOutcome = () => sortOutcomes.shift();
  const pendingOpenPromise = openTool.execute({ table: 'congress_bills', filters: filtersA });
  setTimeout(() => {
    queuedLoc = { ...committedLoc, sort: { column: 'title', direction: 'asc' } };
    queuedScanIntent = { id: ++activeScanSeq, table: queuedLoc.id, filters: queuedLoc.filters, isTool: false };
    locationRef.current = queuedLoc;
    liveState = { ...liveState, activeScanId: activeScanSeq };
    scheduleReactCommit();
  }, 3);
  const sortRaceResult = await pendingOpenPromise;
  assert.equal(sortRaceResult.kind, 'superseded');
  await new Promise((r) => setTimeout(r, 15));

  // 7. F2: Catalog reload error preceding worker success NEVER turns a successful worker read into `reader_error`!
  nextScanOutcome = () => ({
    rows: [{ bill_id: '119-hr-77' }],
    error: '',
    complete: true,
    delayMs: 8,
  });
  const catalogRacePromise = openTool.execute({ table: 'congress_bills', filters: filtersA });
  setTimeout(() => {
    liveState = { ...liveState, catalogError: 'Metadata refresh failed.' };
  }, 2);
  const catalogRaceResult = await catalogRacePromise;
  assert.equal(catalogRaceResult.kind, undefined, 'catalog error must not convert worker success into reader_error');
  assert.equal(catalogRaceResult.rows[0].bill_id, '119-hr-77');
  assert.equal(catalogRaceResult.catalogError, 'Metadata refresh failed.');
  assert.equal(catalogRaceResult.complete, true);

  // 8. F2: An in-flight scan on a separately published table (`gao_recommendations`) survives a catalog
  //    refresh whose intermediate main-only snapshot (`publicationsPending: true`) omits separate tables!
  let sepScanStarts = 0;
  nextScanOutcome = () => {
    sepScanStarts++;
    return {
      rows: [{ report_id: 'GAO-26-100' }],
      error: '',
      complete: true,
      delayMs: 14,
    };
  };
  const sepRefreshPromise = openTool.execute({ table: 'gao_recommendations', filters: [] });
  setTimeout(() => {
    // Intermediate main-only snapshot from loadCollection omits `gao_recommendations`.
    const mainOnlyPartial = {
      tables: catalogState.tables.filter((t) => t.id !== 'gao_recommendations'),
      joins: [],
      metadata: { state: 'loading' },
      publicationsPending: true,
    };
    const merged = mergePendingCatalog(catalogState, mainOnlyPartial);
    assert.ok(merged.tables.some((t) => t.id === 'gao_recommendations'));
    applyCatalogSnapshot(merged);
  }, 4);
  setTimeout(() => {
    // Final refreshed catalog resolves with `gao_recommendations` intact.
    applyCatalogSnapshot({
      tables: catalogState.tables.map((t) => ({ ...t })),
      joins: [],
      metadata: { state: 'current' },
      publicationsPending: false,
    });
  }, 9);
  const sepOpen = await sepRefreshPromise;
  assert.equal(sepOpen.kind, undefined, 'catalog refresh intermediate snapshot must not supersede separate-table scan');
  assert.equal(sepOpen.rows[0].report_id, 'GAO-26-100');
  assert.equal(sepScanStarts, 1, 'separate-table worker ran once without interruption across refresh');
  const sepRetry = await openTool.execute({ table: 'gao_recommendations', filters: [] });
  assert.equal(sepRetry.rows[0].report_id, 'GAO-26-100');
  assert.equal(catalogReloadCalls, 0, 'retrying a separately published table must never reload catalog');
});

test('F3: real readPage stale-ETag refusal triggers manual catalog reload recovery and subsequent read succeeds', async () => {
  const fixtureBytes = readFileSync(new URL('./fixtures/part0.parquet', import.meta.url));
  let activeEtag = '"pub-v2"';
  const server = createServer((req, res) => {
    if (req.headers['if-match'] && req.headers['if-match'] !== activeEtag) {
      res.writeHead(412).end();
      return;
    }
    res.setHeader('ETag', activeEtag);
    const match = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? '');
    if (match) {
      const start = Number(match[1]);
      const end = Number(match[2]);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fixtureBytes.length}`,
        'Content-Length': end - start + 1,
      });
      res.end(fixtureBytes.subarray(start, end + 1));
    } else {
      res.writeHead(200, { 'Content-Length': fixtureBytes.length });
      res.end(fixtureBytes);
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const memberUrl = `http://127.0.0.1:${server.address().port}/part0.parquet`;
    const makeTable = (etag) => ({
      id: 'etag_fixture',
      rows: 70,
      columns: [{ name: 'id', type: 'VARCHAR' }],
      members: [{ url: memberUrl, byteSize: fixtureBytes.length, rows: 70, etag }],
    });

    // 1. Catalog still points at stale ETag `"pub-v1"` while publisher rotated to `"pub-v2"`.
    let staleErr = null;
    try {
      await readPage({ table: makeTable('"pub-v1"'), columns: ['id'], filters: [], cursor: 0, limit: 1 });
    } catch (err) {
      staleErr = err;
    }
    assert.ok(staleErr, 'readPage must refuse stale ETag');
    assert.equal(staleErr.message, FILE_IDENTITY_CHANGED_MESSAGE);
    const uiError = `We couldn’t read this file. ${staleErr.message}`;
    assert.equal(requiresCatalogReload(uiError), true, 'manual retry path must recognize stale file-identity error');
    assert.equal(requiresCatalogReload('We couldn’t read this file. Network timeout.'), false);

    // 2. Manual retry reloads catalog, receives updated ETag `"pub-v2"`, and subsequent read succeeds!
    const refreshed = await readPage({
      table: makeTable(activeEtag),
      columns: ['id'],
      filters: [],
      cursor: 0,
      limit: 1,
    });
    assert.equal(refreshed.rows[0].id, '0');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
