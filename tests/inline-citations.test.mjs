import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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

const inline = await loadCjs('lib/inline-citations.ts');
const explorerLocation = await loadCjs('lib/explorer-location.ts');
const { RecordText, scheduleMarkScroll, createCitationPreviewController, previewFromElementAttributes } = await loadCjs('components/record-text.tsx');
const { SourceConnections, rankIncomingConnections } = await loadCjs('components/source-connections.tsx');

const table = (id, label = id) => ({
  id,
  label,
  columns: [],
  members: [],
  rows: 1,
  metadataState: 'current',
});

test('inline citation and record-text modules never use dangerouslySetInnerHTML', () => {
  for (const file of [
    'lib/inline-citations.ts',
    'components/record-text.tsx',
    'components/source-connections.tsx',
  ]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /dangerouslySetInnerHTML/, `${file} must remain pure React`);
  }
});

test('single-pass splicing handles unordered, overlapping, and out-of-bounds spans losslessly', () => {
  const body = 'See 26 U.S.C. 152(c) and 26 U.S.C. 32(a) for eligibility.';
  const c152Start = body.indexOf('26 U.S.C. 152(c)');
  const c152End = c152Start + '26 U.S.C. 152(c)'.length;
  const c32Start = body.indexOf('26 U.S.C. 32(a)');
  const c32End = c32Start + '26 U.S.C. 32(a)'.length;

  const input = [
    // Out of order (second citation first)
    { start_offset: c32Start, end_offset: c32End, cite: 'us/statute/26/32/a', href: '/usc/26/32/a' },
    // Out-of-bounds span starting at 0 must NOT block valid later spans
    { start_offset: 0, end_offset: body.length + 50, cite: 'oob/past-end' },
    // Negative, zero-width, reversed, float, and blank-cite invalid spans
    { start_offset: -3, end_offset: 4, cite: 'oob/negative' },
    { start_offset: 4, end_offset: 4, cite: 'oob/zero-width' },
    { start_offset: 10, end_offset: 5, cite: 'oob/reversed' },
    { start_offset: 4.5, end_offset: 10, cite: 'oob/float' },
    { start_offset: 0, end_offset: 3, cite: '   ' },
    // Valid first citation + overlapping shorter and partial spans
    { start_offset: c152Start, end_offset: c152End, cite: 'us/statute/26/152/c', href: '/usc/26/152/c', role: 'defining' },
    { start_offset: c152Start, end_offset: c152Start + 13, cite: 'us/statute/26/152', role: 'mention' },
    { start_offset: c152Start + 5, end_offset: c152End + 4, cite: 'overlap/partial' },
  ];
  const snapshot = structuredClone(input);

  const segments = inline.spliceInlineCitations(body, input);
  assert.deepEqual(input, snapshot, 'spliceInlineCitations must not mutate caller spans');
  assert.equal(segments.map((s) => s.text).join(''), body, 'text concatenation must be lossless');

  const cites = segments.filter((s) => s.kind === 'cite');
  assert.deepEqual(
    cites.map((s) => [s.text, s.citation.cite]),
    [
      ['26 U.S.C. 152(c)', 'us/statute/26/152/c'],
      ['26 U.S.C. 32(a)', 'us/statute/26/32/a'],
    ],
  );
  assert.deepEqual(inline.spliceInlineCitations('', input), []);
});

test('reanchorCitationSpans fixes stale offsets and omits unlocatable text', () => {
  const body = 'Modified text referencing § 152(c) and later § 152(c) again.';
  const spans = [
    { start_offset: 0, end_offset: 8, cite: 'cite/first', citation_text: '§ 152(c)' },
    { start_offset: 999, end_offset: 1007, cite: 'cite/second', citation_text: '§ 152(c)' },
    { start_offset: 10, end_offset: 20, cite: 'cite/missing', citation_text: '§ 999(z)' },
  ];
  const anchored = inline.reanchorCitationSpans(body, spans);
  assert.equal(anchored.length, 2);
  assert.equal(body.slice(anchored[0].start_offset, anchored[0].end_offset), '§ 152(c)');
  assert.equal(body.slice(anchored[1].start_offset, anchored[1].end_offset), '§ 152(c)');
  assert.ok(anchored[1].start_offset > anchored[0].end_offset);
});

test('RecordText splices citations in pure React, blocks unsafe hrefs, and stays XSS-free', () => {
  const body = 'Compare <script>alert(1)</script> and 26 U.S.C. 152(c) with <img src=x onerror=alert(1)>.';
  const start = body.indexOf('26 U.S.C. 152(c)');
  const end = start + '26 U.S.C. 152(c)'.length;
  const xssStart = body.indexOf('<script>');
  const xssEnd = xssStart + '<script>alert(1)</script>'.length;

  const html = renderToStaticMarkup(
    createElement(RecordText, {
      column: 'record_entry_text',
      value: body,
      citations: [
        {
          start_offset: xssStart,
          end_offset: xssEnd,
          cite: 'bad/<script>',
          href: 'javascript:alert(1)',
          preview: { heading: '<img src=x onerror=alert(1)>' },
        },
        {
          start_offset: start,
          end_offset: end,
          cite: 'us/statute/26/152/c',
          href: '/?table=us_code&section=152',
          role: 'defining',
          preview: {
            heading: 'Dependent defined',
            snippet: 'For purposes of this subtitle, the term dependent means...',
            effective: '2026-01-01',
          },
        },
      ],
    }),
  );

  assert.doesNotMatch(html, /<(?:script|img)\b/i);
  assert.doesNotMatch(html, /javascript:/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<a class="inline-citation" href="\/\?table=us_code&amp;section=152"/);
  assert.match(html, /data-cite="us\/statute\/26\/152\/c"/);
  assert.match(html, /data-cite-role="defining"/);
  assert.match(html, /data-cite-heading="Dependent defined"/);
  assert.match(html, /<span class="inline-citation" tabindex="0" data-cite="bad\/&lt;script&gt;"/);

  // safeCitationHref rejects protocol-relative and data/javascript schemes.
  assert.equal(inline.safeCitationHref('/usc/26/32'), '/usc/26/32');
  assert.equal(inline.safeCitationHref('https://www.govinfo.gov/app/details/BILLS-119hr1'), 'https://www.govinfo.gov/app/details/BILLS-119hr1');
  for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', '//evil.test/x', 'vbscript:msgbox(1)', '/bad\npath', '']) {
    assert.equal(inline.safeCitationHref(bad), undefined, `must reject ${bad}`);
  }
});

test('?mark=start-end highlights passages, preserves nested citation links, and handles stale offsets', () => {
  assert.deepEqual(inline.parseMarkParam('4-18'), { start: 4, end: 18 });
  for (const bad of [null, '', 'abc', '10-10', '18-4', '-1-5', '1.5-5', '4-']) {
    assert.equal(inline.parseMarkParam(bad), null);
  }

  const body = 'Pursuant to 26 U.S.C. 152(c), the qualifying child credit applies.';
  const citeStart = body.indexOf('26 U.S.C. 152(c)');
  const citeEnd = citeStart + '26 U.S.C. 152(c)'.length;
  const markStart = body.indexOf('to 26 U.S.C. 152(c), the');
  const markEnd = markStart + 'to 26 U.S.C. 152(c), the'.length;

  const html = renderToStaticMarkup(
    createElement(RecordText, {
      column: 'record_entry_text',
      value: body,
      mark: `${markStart}-${markEnd}`,
      citations: [
        {
          start_offset: citeStart,
          end_offset: citeEnd,
          cite: 'us/statute/26/152/c',
          href: '/usc/26/152/c',
        },
      ],
    }),
  );

  // Marked region wraps plain prefix, keeps inline citation link intact, and wraps plain suffix.
  assert.match(html, /<mark class="record-text-mark" data-mark-start="\d+" data-mark-end="\d+">to <\/mark>/);
  assert.match(html, /<mark class="record-text-mark" data-mark-start="\d+" data-mark-end="\d+"><a class="inline-citation" href="\/usc\/26\/152\/c" data-cite="us\/statute\/26\/152\/c" data-cite-href="\/usc\/26\/152\/c">26 U\.S\.C\. 152\(c\)<\/a><\/mark>/);

  // Out-of-bounds mark without mt is dropped cleanly.
  assert.doesNotMatch(
    renderToStaticMarkup(createElement(RecordText, { column: 'summary', value: body, mark: '0-9999' })),
    /<mark/,
  );

  // Stale mark with &mt= re-anchors onto exact text; missing &mt= drops highlight.
  const reanchored = inline.resolveMarkRange({ start: 0, end: 16 }, body, '26 U.S.C. 152(c)');
  assert.deepEqual(reanchored, { start: citeStart, end: citeEnd });
  assert.equal(inline.resolveMarkRange({ start: 0, end: 16 }, body, 'not present anywhere'), null);

  // Explorer location round-trips ?mark=start-end and strips invalid mark params.
  const loc = explorerLocation.readLocation('?table=congress_bills&mark=4-18&mt=hello&markField=summary');
  assert.equal(loc.mark, '4-18');
  assert.equal(loc.markText, 'hello');
  assert.equal(loc.markField, 'summary');
  assert.match(explorerLocation.makeHref(loc), /mark=4-18&mt=hello&markField=summary/);
  assert.equal(explorerLocation.readLocation('?table=congress_bills&mark=bad-range').mark, undefined);

  // scheduleMarkScroll scrolls smoothly on rAF, flashes highlight class, and cancels cleanly.
  let scrolledWith = null;
  const classes = new Set();
  const rafQueue = [];
  const timers = [];
  const cancelledRafs = [];
  const cancelledTimers = [];
  const env = {
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame: (id) => { cancelledRafs.push(id); },
    setTimeout: (cb, ms) => { timers.push({ cb, ms }); return timers.length; },
    clearTimeout: (id) => { cancelledTimers.push(id); },
  };
  const cleanup = scheduleMarkScroll(
    {
      scrollIntoView: (opts) => { scrolledWith = opts; },
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
    },
    env,
    1600,
  );
  assert.equal(rafQueue.length, 1);
  rafQueue[0]();
  assert.deepEqual(scrolledWith, { block: 'center', behavior: 'smooth' });
  assert.ok(classes.has('record-text-mark-flash'));
  assert.equal(timers[0].ms, 1600);
  timers[0].cb();
  assert.ok(!classes.has('record-text-mark-flash'));
  cleanup();
  assert.deepEqual(cancelledRafs, [1]);
  assert.deepEqual(cancelledTimers, [1]);

  // Occurrence extraction preserves valid offsets and scrubs unsafe hrefs.
  const extracted = inline.extractInlineCitationsFromOccurrences([
    {
      start_offset: 12,
      end_offset: 28,
      other_citation_path: 'us/statute/26/152/c',
      href: 'javascript:alert(1)',
      semantic_role: 'defining',
      other_heading: 'Dependent defined',
    },
    { start_offset: -1, end_offset: 5, cite: 'invalid/neg' },
  ]);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].cite, 'us/statute/26/152/c');
  assert.equal(extracted[0].href, undefined);
  assert.equal(extracted[0].role, 'defining');
  assert.equal(extracted[0].preview.heading, 'Dependent defined');
});

test('delegated hover and keyboard focus preview controller caches, positions, sets aria-describedby, and cancels stale loads', async () => {
  assert.equal(inline.snippetOf('  Line one\n\n   line two  '), 'Line one line two');
  assert.equal(inline.snippetOf('alpha beta gamma delta', 12), 'alpha beta…');
  assert.equal(inline.snippetOf('   '), null);

  // Positioning clamps to viewport edges and flips above in bottom third.
  const below = inline.computePreviewCardPosition({ left: 20, top: 100, bottom: 120 }, { width: 1024, height: 768 });
  assert.equal(below.placement, 'below');
  assert.equal(below.top, 128);
  const above = inline.computePreviewCardPosition({ left: 950, top: 650, bottom: 670 }, { width: 1024, height: 768 });
  assert.equal(above.placement, 'above');
  assert.equal(above.left, 1024 - 380 - 8);
  assert.equal(above.top, 642);

  // Lightweight EventTarget + trigger element mocks for controller behavior.
  const listeners = new Map();
  const target = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
    emit(type, event) { listeners.get(type)?.(event); },
  };
  function makeTrigger(attrs) {
    const map = new Map(Object.entries(attrs));
    const el = {
      getAttribute: (k) => map.get(k) ?? null,
      setAttribute: (k, v) => { map.set(k, v); },
      removeAttribute: (k) => { map.delete(k); },
      closest: (sel) => (sel === '[data-cite]' && map.has('data-cite') ? el : null),
      getBoundingClientRect: () => ({ left: 40, top: 100, bottom: 118 }),
    };
    return el;
  }

  let currentCard = null;
  let resolveCount = 0;
  let resolveSlow;
  const slowPromise = new Promise((r) => { resolveSlow = r; });

  const controller = createCitationPreviewController({
    target,
    tooltipId: 'cite-tip-1',
    showDelayMs: 0,
    hideGraceMs: 10,
    getViewport: () => ({ width: 1024, height: 768 }),
    resolvePreview: async (cite) => {
      resolveCount++;
      if (cite === 'slow/cite') return slowPromise;
      if (cite === 'cached/cite') {
        return { heading: 'Cached heading', snippet: 'Cached body', href: 'javascript:alert(1)' };
      }
      return null;
    },
    onCardChange: (card) => { currentCard = card; },
  });

  // 1. Embedded data-cite-* attribute fallback works without async resolver data.
  const embedded = makeTrigger({
    'data-cite': 'embedded/cite',
    'data-cite-heading': 'Embedded heading',
    'data-cite-snippet': 'Embedded snippet text',
    'data-cite-role': 'defining',
    'data-cite-href': '/usc/26/152',
  });
  assert.equal(previewFromElementAttributes(embedded).heading, 'Embedded heading');
  target.emit('focusin', { target: embedded });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.cite, 'embedded/cite');
  assert.equal(currentCard?.heading, 'Embedded heading');
  assert.equal(currentCard?.href, '/usc/26/152');
  assert.equal(embedded.getAttribute('aria-describedby'), 'cite-tip-1');

  // Escape dismisses immediately and cleans up aria-describedby.
  target.emit('keydown', { key: 'Escape' });
  assert.equal(currentCard, null);
  assert.equal(embedded.getAttribute('aria-describedby'), null);

  // 2. Resolver caching + unsafe href scrubbing.
  const cached = makeTrigger({ 'data-cite': 'cached/cite' });
  target.emit('mouseover', { target: cached });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Cached heading');
  assert.equal(currentCard?.href, null, 'unsafe href from resolver must be stripped');
  const callsAfterFirst = resolveCount;
  target.emit('focusout', { target: cached });
  assert.equal(currentCard, null);
  target.emit('focusin', { target: cached });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(resolveCount, callsAfterFirst, 'second activation must hit cache');

  // 3. Stale async response cancellation: hover slow -> focus fast -> resolve slow.
  const slow = makeTrigger({ 'data-cite': 'slow/cite' });
  target.emit('mouseover', { target: slow });
  target.emit('focusin', { target: embedded });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.cite, 'embedded/cite');
  resolveSlow({ heading: 'Stale slow heading', snippet: 'Should not flash' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.cite, 'embedded/cite');

  controller.destroy();
  assert.equal(listeners.size, 0, 'destroy must detach all delegated listeners');
});

test('semantic-role ranking surfaces defining/value ahead of amending and guard/mention in SourceConnections', () => {
  // Compatible with Axiom source-citations.ts and Lane 7A spicyengine schemas.
  assert.equal(inline.semanticRoleRank({ is_module_source: true }), 0);
  assert.equal(inline.semanticRoleRank({ semantic_role: 'defining' }), 0);
  assert.equal(inline.semanticRoleRank({ atom_kinds: ['parameter_table'] }), 1);
  assert.equal(inline.semanticRoleRank({ semantic_role: 'value' }), 1);
  assert.equal(inline.semanticRoleRank({ atom_kinds: ['formula'] }), 2);
  assert.equal(inline.semanticRoleRank({ semantic_role: 'amending' }), 2);
  assert.equal(inline.semanticRoleRank({ semantic_role: 'guard' }), 3);
  assert.equal(inline.semanticRoleRank({ citation_role: 'condition' }), 3);
  assert.equal(inline.semanticRoleRank({ semantic_role: 'mention' }), 4);
  assert.equal(inline.semanticRoleRank({ atom_kinds: ['import'] }), 4);

  const target = table('us_code_sections', 'U.S. Code sections');
  const mentionJoinSource = table('mention_reports', 'Mention reports');
  const guardJoinSource = table('guard_rules', 'Guard rules');
  const amendingSource = table('amending_bills', 'Amending bills');
  const valueNavSource = table('value_tables', 'Value tables');
  const definingNavSource = table('defining_rules', 'Defining rules');

  const joins = [
    {
      child: mentionJoinSource.id,
      child_columns: ['section_id'],
      parent: target.id,
      parent_columns: ['section_id'],
      kind: 'declared',
      reason: 'Incidental mention',
      semantic_role: 'mention',
      directions: { forward: { available: true }, reverse: { available: true } },
    },
    {
      child: guardJoinSource.id,
      child_columns: ['section_id'],
      parent: target.id,
      parent_columns: ['section_id'],
      kind: 'declared',
      reason: 'Eligibility guard',
      semantic_role: 'guard',
      directions: { forward: { available: true }, reverse: { available: true } },
    },
  ];
  const navigation = [
    {
      id: 'amending_refs',
      source: amendingSource.id,
      meaning: 'Amending formulas',
      targets: [{ table: target.id, columns: ['section_id'], available: true, atom_kinds: ['formula'], directions: { reverse: { available: true } } }],
    },
    {
      id: 'value_refs',
      source: valueNavSource.id,
      meaning: 'Parameter tables',
      targets: [{ table: target.id, columns: ['section_id'], available: true, atom_kinds: ['parameter_table'], directions: { reverse: { available: true } } }],
    },
    {
      id: 'defining_refs',
      source: definingNavSource.id,
      meaning: 'Primary defining authorities',
      targets: [{ table: target.id, columns: ['section_id'], available: true, is_module_source: true, directions: { reverse: { available: true } } }],
    },
  ];

  const ranked = rankIncomingConnections(
    joins,
    navigation.flatMap((s) => s.targets.map((t, i) => ({ s, t, i }))),
  );
  assert.deepEqual(
    ranked.map((r) => [r.role, r.rank]),
    [
      ['defining', 0],
      ['value', 1],
      ['amending', 2],
      ['guard', 3],
      ['mention', 4],
    ],
  );

  const html = renderToStaticMarkup(
    createElement(SourceConnections, {
      table: target,
      catalog: [target, mentionJoinSource, guardJoinSource, amendingSource, valueNavSource, definingNavSource],
      row: {
        section_id: '26-152',
        record_granule_id: 'CREC-2026-01-01',
        record_entry_text: 'Section 26 U.S.C. 152(c) defines qualifying child.',
      },
      joins,
      navigation,
      onOpen: () => {},
      mark: '8-24',
      inlineCitations: [
        {
          start_offset: 8,
          end_offset: 24,
          cite: 'us/statute/26/152/c',
          href: '/usc/26/152/c',
          role: 'defining',
          preview: { heading: 'Qualifying child' },
        },
      ],
    }),
  );

  const positions = [
    html.indexOf('Defining rules'),
    html.indexOf('Value tables'),
    html.indexOf('Amending bills'),
    html.indexOf('Guard rules'),
    html.indexOf('Mention reports'),
  ];
  assert.ok(positions.every((p) => p >= 0), 'all incoming connections must render');
  for (let i = 1; i < positions.length; i++) {
    assert.ok(positions[i - 1] < positions[i], `expected ascending role order: ${JSON.stringify(positions)}`);
  }
  assert.match(html, /data-semantic-role="defining" data-semantic-rank="0"/);
  assert.match(html, /<span class="connection-role-badge" data-semantic-role="defining">Defining<\/span>/);
  assert.match(html, /<mark class="record-text-mark" data-mark-start="8" data-mark-end="24"><a class="inline-citation" href="\/usc\/26\/152\/c" data-cite="us\/statute\/26\/152\/c"/);
});
