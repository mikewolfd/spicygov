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
const { sourceOccurrences } = await loadCjs('lib/navigation.ts');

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
    { start_offset: c32Start, end_offset: c32End, cite: 'us/statute/26/32/a', href: '/usc/26/32/a' },
    { start_offset: 0, end_offset: body.length + 50, cite: 'oob/past-end' },
    { start_offset: -3, end_offset: 4, cite: 'oob/negative' },
    { start_offset: 4, end_offset: 4, cite: 'oob/zero-width' },
    { start_offset: 10, end_offset: 5, cite: 'oob/reversed' },
    { start_offset: 4.5, end_offset: 10, cite: 'oob/float' },
    { start_offset: 0, end_offset: 3, cite: '   ' },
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

test('F2: Unicode code-point offsets map cleanly over supplementary characters and refuse surrogate bisection', () => {
  const body = 'A😀BC';
  // Code points: 0='A', 1='😀', 2='B', 3='C' (4 code points; 5 UTF-16 code units).
  const segs = inline.spliceInlineCitations(body, [
    { start_offset: 2, end_offset: 3, cite: 'cite/B', href: '/b' },
  ]);
  assert.equal(segs.map((s) => s.text).join(''), body);
  const bCite = segs.find((s) => s.kind === 'cite');
  assert.equal(bCite?.text, 'B');
  assert.equal(bCite?.offset, 3);
  assert.equal(bCite?.end, 4);

  // Code-point range [1, 2) selects the full supplementary character intact.
  const emojiSegs = inline.spliceInlineCitations(body, [
    { start_offset: 1, end_offset: 2, cite: 'cite/emoji' },
  ]);
  assert.equal(emojiSegs.find((s) => s.kind === 'cite')?.text, '😀');

  // Code-point range [0, 5) is out of bounds (only 4 code points).
  assert.equal(
    inline.spliceInlineCitations(body, [{ start_offset: 0, end_offset: 5, cite: 'cite/oob' }]).filter((s) => s.kind === 'cite').length,
    0,
  );

  // Explicit UTF-16 ranges that bisect the surrogate pair (index 2 inside '😀') are rejected.
  assert.equal(
    inline.spliceInlineCitations(body, [{ start_offset: 1, end_offset: 2, offset_unit: 'utf16', cite: 'bad/high' }]).filter((s) => s.kind === 'cite').length,
    0,
  );
  assert.equal(
    inline.spliceInlineCitations(body, [{ start_offset: 2, end_offset: 3, offset_unit: 'utf16', cite: 'bad/low' }]).filter((s) => s.kind === 'cite').length,
    0,
  );

  // `?mark=2-3` on 'A😀BC' marks 'B' (not the trailing surrogate of '😀').
  const markHtml = renderToStaticMarkup(createElement(RecordText, { column: 'text', value: body, mark: '2-3' }));
  assert.match(markHtml, /^A😀<mark class="record-text-mark" data-mark-start="3" data-mark-end="4">B<\/mark>C$/);

  // Surrogate-bisecting UTF-16 mark and lone-surrogate `mt` are rejected.
  assert.equal(inline.resolveMarkRange({ start: 2, end: 3 }, body, null, 'utf16'), null);
  assert.equal(inline.resolveMarkRange({ start: 0, end: 1 }, body, '\uDE00'), null);
});

test('F4: reanchoring reserves verified spans first, honors overlap rules, and only recovers unambiguous stale spans', () => {
  const body = 'See § 152(c) first and § 152(c) second.';
  const firstStart = body.indexOf('§ 152(c)');
  const firstEnd = firstStart + '§ 152(c)'.length;
  const secondStart = body.indexOf('§ 152(c)', firstEnd);
  const secondEnd = secondStart + '§ 152(c)'.length;

  // Stale span listed FIRST must NOT steal the second occurrence from the verified span;
  // after verified span claims [secondStart, secondEnd), stale span recovers unambiguously to [firstStart, firstEnd).
  const spans = [
    { start_offset: 999, end_offset: 1007, cite: 'cite/stale-first', citation_text: '§ 152(c)' },
    { start_offset: secondStart, end_offset: secondEnd, cite: 'cite/verified-second', citation_text: '§ 152(c)' },
  ];
  const anchored = inline.reanchorCitationSpans(body, spans);
  assert.deepEqual(
    anchored.map((s) => [s.cite, s.start_offset, s.end_offset]),
    [
      ['cite/stale-first', firstStart, firstEnd],
      ['cite/verified-second', secondStart, secondEnd],
    ],
  );

  // Ambiguous stale span (2 unclaimed occurrences) is dropped instead of guessing.
  const ambiguous = inline.reanchorCitationSpans(body, [
    { start_offset: 999, end_offset: 1007, cite: 'cite/ambiguous', citation_text: '§ 152(c)' },
  ]);
  assert.deepEqual(ambiguous, []);

  // Same-start verified spans obey semantic-role rank before input order.
  const competing = inline.reanchorCitationSpans(body, [
    { start_offset: firstStart, end_offset: firstEnd, cite: 'cite/guard', citation_text: '§ 152(c)', citation_role: 'guard' },
    { start_offset: firstStart, end_offset: firstEnd, cite: 'cite/defining', citation_text: '§ 152(c)', citation_role: 'defining' },
  ]);
  assert.deepEqual(competing.map((s) => s.cite), ['cite/defining']);
});

test('F3: RecordText stays XSS-free and rejects backslash/cross-origin URL tricks in citations and previews', () => {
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
          href: '/\\evil.com/phish',
          preview: { heading: '<img src=x onerror=alert(1)>', href: '/\\evil.com/preview' },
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
  assert.doesNotMatch(html, /evil\.com/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<a class="inline-citation" href="\/\?table=us_code&amp;section=152"/);
  assert.match(html, /<span class="inline-citation" tabindex="0" data-cite="bad\/&lt;script&gt;"/);

  // safeCitationHref accepts same-origin root-relative paths and http(s), rejects backslash/protocol-relative/unsafe schemes.
  assert.equal(inline.safeCitationHref('/usc/26/32?mark=0-5#top'), '/usc/26/32?mark=0-5#top');
  assert.equal(inline.safeCitationHref('https://www.govinfo.gov/app/details/BILLS-119hr1'), 'https://www.govinfo.gov/app/details/BILLS-119hr1');
  for (const bad of [
    '/\\evil.com/phish',
    '/\\/evil.com',
    '///evil.com/x',
    '//evil.test/x',
    '/ok\\..\\evil',
    'javascript:alert(1)',
    'data:text/html,<script>',
    'vbscript:msgbox(1)',
    '/bad\npath',
    '',
  ]) {
    assert.equal(inline.safeCitationHref(bad), undefined, `must reject ${bad}`);
  }
});

test('F1: retained SpicyEngine and SpicyRegs native_legal_references producer shapes adapt automatically with field/digest binding', () => {
  // 1. Retained SpicyEngine occurrence shape through SourceConnections automatic path (no inlineCitations prop!).
  const textSha = 'a'.repeat(64);
  const wrongSha = 'b'.repeat(64);
  const passage = 'See § 152(c) 😀 and 26 U.S.C. 32(a).';
  // Code-point indices: 'See ' (4), '§ 152(c)' (4..12), ' 😀 and ' (12..19; 7 code points), '26 U.S.C. 32(a)' (19..34)
  const engineOccurrences = [
    {
      cited_reference: 'us:usc:26:152(c)',
      source_field: 'record_entry_text',
      text_sha256: textSha,
      matched_text: '§ 152(c)',
      span_start: 4,
      span_end: 12,
      url: '/usc/26/152/c',
      citation_rank: 0,
      citation_tier: 'defining',
      citation_role: 'defining',
      edition: '2026',
    },
    {
      // Wrong source_field -> MUST be ignored for record_entry_text!
      cited_reference: 'us:usc:wrong-field',
      source_field: 'summary',
      text_sha256: textSha,
      matched_text: '26 U.S.C. 32(a)',
      span_start: 19,
      span_end: 34,
      url: '/usc/wrong',
    },
    {
      // Mismatched text_sha256 -> MUST be ignored!
      cited_reference: 'us:usc:stale-digest',
      source_field: 'record_entry_text',
      text_sha256: wrongSha,
      matched_text: '26 U.S.C. 32(a)',
      span_start: 19,
      span_end: 34,
      url: '/usc/stale',
    },
    {
      // Valid code-point span AFTER supplementary character '😀'!
      cited_reference: 'us:usc:26:32(a)',
      source_field: 'record_entry_text',
      text_sha256: textSha,
      matched_text: '26 U.S.C. 32(a)',
      span_start: 19,
      span_end: 34,
      url: '/usc/26/32/a',
      citation_role: 'guard',
      atom_kinds: ['parameter'],
    },
  ];
  const srcTable = table('record_passages', 'Congressional Record passages');
  const html = renderToStaticMarkup(
    createElement(SourceConnections, {
      table: srcTable,
      catalog: [srcTable],
      row: {
        record_granule_id: 'CREC-2026-01-01',
        record_entry_text: passage,
        record_entry_text_sha256: textSha,
        citation_occurrences: engineOccurrences,
      },
      joins: [],
      navigation: [],
      onOpen: () => {},
    }),
  );
  assert.match(html, /data-cite="us:usc:26:152\(c\)"[^>]*data-cite-role="defining"/);
  assert.match(html, /data-cite="us:usc:26:32\(a\)"[^>]*data-cite-role="value"/);
  assert.doesNotMatch(html, /wrong-field/);
  assert.doesNotMatch(html, /stale-digest/);

  // 2. Retained SpicyRegs `native_legal_references` row + `target_candidates` with BigInt offsets.
  const nlrSpec = {
    id: 'native_legal_targets',
    source: 'native_legal_references',
    fields: ['target_candidates'],
    field: 'target_candidates',
    mode: 'array',
    candidates: true,
    meaning: 'Recorded candidate identities.',
    elementPath: [],
    ruleVersion: 'source-navigation/1',
    available: true,
    targets: [
      {
        table: 'usc_release_point_sections',
        columns: ['usc_title', 'usc_section_key'],
        keys: [
          { parts: [{ path: ['usc_title'], from: 'element' }], separator: '', pattern: '.+' },
          { parts: [{ path: ['usc_section_key'], from: 'element' }], separator: '', pattern: '.+' },
        ],
        guards: [
          { path: ['target_table_selected'], from: 'element', values: ['usc_release_point_sections'] },
          { path: ['target_status'], from: 'element', values: ['found', 'ambiguous'] },
        ],
        available: true,
        completeKey: true,
        directions: { forward: { available: true }, reverse: { available: true } },
      },
    ],
  };
  const renditionSha = 'sha256:' + 'c'.repeat(64);
  const nlrRow = {
    source_family: 'uscode',
    source_path: '/*[1]/*[4]',
    text: 'Authority: 26 U.S.C. 152(c).',
    text_rendition: 'uslm-block-boundaries/1',
    text_offset_unit: 'unicode_code_points',
    text_rendition_sha256: renditionSha,
    text_span_start: 1000n,
    text_span_end: 1028n,
    span_text: 'Authority: 26 U.S.C. 152(c).',
    target_candidates: [
      {
        candidate_ordinal: 0n,
        cite_kind: 'usc',
        normalized_key: '26 USC 152(c)',
        matched_text: '26 U.S.C. 152(c)',
        span_start: 11n,
        span_end: 27n,
        rendition_span_start: 1011n,
        rendition_span_end: 1027n,
        target_table_selected: 'usc_release_point_sections',
        target_status: 'found',
        candidate_keys: [{ usc_title: '26', usc_section_key: '152' }],
        reason: 'Matched exact OLRC release point section.',
      },
    ],
  };
  const parsedOutgoing = [{ spec: nlrSpec, occurrences: sourceOccurrences(nlrSpec, nlrRow) }];
  const textSpans = inline.extractFieldInlineCitations(nlrRow, 'text', parsedOutgoing);
  assert.equal(textSpans.length, 1);
  assert.equal(textSpans[0].start_offset, 11);
  assert.equal(textSpans[0].end_offset, 27);
  assert.equal(textSpans[0].cite, '26 USC 152(c)');
  assert.equal(textSpans[0].targetTable, 'usc_release_point_sections');
  assert.deepEqual(textSpans[0].filters, [
    { column: 'usc_title', value: '26' },
    { column: 'usc_section_key', value: '152' },
  ]);
  const nlrHtml = renderToStaticMarkup(
    createElement(RecordText, { column: 'text', value: nlrRow.text, citations: textSpans }),
  );
  assert.match(nlrHtml, /<a class="inline-citation" href="\/\?table=usc_release_point_sections/);
  assert.match(nlrHtml, />26 U\.S\.C\. 152\(c\)<\/a>/);

  // Native legal candidate spans MUST NOT attach to unrelated fields like `source_path`.
  assert.deepEqual(inline.extractFieldInlineCitations(nlrRow, 'source_path', parsedOutgoing), []);

  // Rendition-scoped extraction binds strictly to matching rendition & SHA-256 digest.
  const renditionSpans = inline.extractInlineCitationsFromOccurrences(nlrRow.target_candidates, {
    targetRendition: 'uslm-block-boundaries/1',
    expectedTextSha256: renditionSha,
    row: nlrRow,
  });
  assert.equal(renditionSpans.length, 1);
  assert.equal(renditionSpans[0].start_offset, 1011);
  assert.equal(renditionSpans[0].end_offset, 1027);
  assert.deepEqual(
    inline.extractInlineCitationsFromOccurrences(nlrRow.target_candidates, {
      targetRendition: 'ecfr-block-boundaries/1',
      expectedTextSha256: renditionSha,
      row: nlrRow,
    }),
    [],
  );
  assert.equal(
    inline.extractRowRenditionCitation(nlrRow, {
      targetRendition: 'uslm-block-boundaries/1',
      expectedTextSha256: renditionSha,
    })?.start_offset,
    1000,
  );
  assert.equal(
    inline.extractRowRenditionCitation(nlrRow, {
      targetRendition: 'uslm-block-boundaries/1',
      expectedTextSha256: 'sha256:' + 'f'.repeat(64),
    }),
    null,
  );
});

test('F8: partial marks stay inside a single citation anchor, collapse expands on mark, and selectMarkedField chooses one field', () => {
  const body = 'Pursuant to 26 U.S.C. 152(c), the qualifying child credit applies.';
  const citeStart = body.indexOf('26 U.S.C. 152(c)');
  const citeEnd = citeStart + '26 U.S.C. 152(c)'.length;
  // Partial overlap: starts midway through the citation at "152(c)" and extends into ", the".
  const partialStart = body.indexOf('152(c), the');
  const partialEnd = partialStart + '152(c), the'.length;

  const partialHtml = renderToStaticMarkup(
    createElement(RecordText, {
      column: 'record_entry_text',
      value: body,
      mark: `${partialStart}-${partialEnd}`,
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

  // Strictly ONE <a> element (one keyboard tab stop!) with the partial <mark> nested inside it.
  assert.equal((partialHtml.match(/<a class="inline-citation"/g) ?? []).length, 1);
  assert.match(
    partialHtml,
    /<a class="inline-citation" href="\/usc\/26\/152\/c" data-cite="us\/statute\/26\/152\/c" data-cite-href="\/usc\/26\/152\/c">26 U\.S\.C\. <mark class="record-text-mark" data-mark-start="22" data-mark-end="28">152\(c\)<\/mark><\/a><mark class="record-text-mark" data-mark-start="28" data-mark-end="33">, the<\/mark>/,
  );

  // SourceConnections opens Congressional Record <details> when a mark targets record_entry_text,
  // and keeps it collapsed when no mark targets it.
  const srcTable = table('record_passages');
  const openPassage = renderToStaticMarkup(
    createElement(SourceConnections, {
      table: srcTable,
      catalog: [srcTable],
      row: { record_granule_id: 'CREC-1', record_entry_text: body },
      joins: [],
      navigation: [],
      onOpen: () => {},
      mark: `${citeStart}-${citeEnd}`,
    }),
  );
  assert.match(openPassage, /<details open=""><summary>Congressional Record source passage<\/summary>/);
  const closedPassage = renderToStaticMarkup(
    createElement(SourceConnections, {
      table: srcTable,
      catalog: [srcTable],
      row: { record_granule_id: 'CREC-1', record_entry_text: body },
      joins: [],
      navigation: [],
      onOpen: () => {},
    }),
  );
  assert.match(closedPassage, /<details><summary>Congressional Record source passage<\/summary>/);

  // selectMarkedField picks strictly ONE visible target (passage vs single field).
  const rec = {
    title: 'Short title with enough text here',
    summary: 'Summary field containing qualifying child text',
    record_entry_text: body,
  };
  const cols = [{ name: 'title' }, { name: 'summary' }, { name: 'record_entry_text' }];
  assert.deepEqual(inline.selectMarkedField(rec, cols, '0-10'), {
    target: 'passage',
    field: 'record_entry_text',
  });
  assert.deepEqual(inline.selectMarkedField(rec, cols, '0-10', null, 'summary'), {
    target: 'field',
    field: 'summary',
  });
  assert.deepEqual(inline.selectMarkedField(rec, cols, '0-10', 'qualifying child text'), {
    target: 'field',
    field: 'summary',
  });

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
  const cleanup = scheduleMarkScroll(
    {
      scrollIntoView: (opts) => { scrolledWith = opts; },
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
    },
    {
      requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
      cancelAnimationFrame: (id) => { cancelledRafs.push(id); },
      setTimeout: (cb, ms) => { timers.push({ cb, ms }); return timers.length; },
      clearTimeout: (id) => { cancelledTimers.push(id); },
    },
    1600,
  );
  rafQueue[0]();
  assert.deepEqual(scrolledWith, { block: 'center', behavior: 'smooth' });
  assert.ok(classes.has('record-text-mark-flash'));
  timers[0].cb();
  assert.ok(!classes.has('record-text-mark-flash'));
  cleanup();
  assert.deepEqual(cancelledRafs, [1]);
  assert.deepEqual(cancelledTimers, [1]);
});

test('F6 & F7: preview isolates per-trigger metadata, clears on preview-less triggers, and integrates Sheet Escape dismissal', async () => {
  assert.equal(inline.snippetOf('  Line one\n\n   line two  '), 'Line one line two');
  assert.equal(inline.snippetOf('alpha beta gamma delta', 12), 'alpha beta…');
  assert.equal(inline.snippetOf('   '), null);

  const below = inline.computePreviewCardPosition({ left: 20, top: 100, bottom: 120 }, { width: 1024, height: 768 });
  assert.equal(below.placement, 'below');
  const above = inline.computePreviewCardPosition({ left: 950, top: 650, bottom: 670 }, { width: 1024, height: 768 });
  assert.equal(above.placement, 'above');
  assert.equal(above.left, 1024 - 380 - 8);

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
      if (cite === 'resolver/cite') {
        return { heading: 'Resolved heading', snippet: 'Resolved body', href: '/\\evil.com/bad' };
      }
      return null;
    },
    onCardChange: (card) => { currentCard = card; },
  });

  // 1. Same-ID transition with DIFFERENT trigger-specific metadata never leaks across triggers.
  const triggerA = makeTrigger({
    'data-cite': 'shared/cite',
    'data-cite-heading': 'Heading A',
    'data-cite-snippet': 'Snippet A',
    'data-cite-href': '/a',
  });
  const triggerB = makeTrigger({
    'data-cite': 'shared/cite',
    'data-cite-heading': 'Heading B',
    'data-cite-snippet': 'Snippet B',
    'data-cite-href': '/b',
  });
  assert.equal(previewFromElementAttributes(triggerA).heading, 'Heading A');
  target.emit('focusin', { target: triggerA });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Heading A');
  assert.equal(currentCard?.href, '/a');
  assert.equal(triggerA.getAttribute('aria-describedby'), 'cite-tip-1');

  target.emit('focusin', { target: triggerB });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Heading B');
  assert.equal(currentCard?.snippet, 'Snippet B');
  assert.equal(currentCard?.href, '/b');
  assert.equal(triggerA.getAttribute('aria-describedby'), null);
  assert.equal(triggerB.getAttribute('aria-describedby'), 'cite-tip-1');

  // 2. Moving to a citation trigger with NO preview clears the previous card & aria-describedby.
  const emptyTrigger = makeTrigger({ 'data-cite': 'empty/cite' });
  target.emit('mouseover', { target: emptyTrigger });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard, null);
  assert.equal(triggerB.getAttribute('aria-describedby'), null);
  assert.equal(emptyTrigger.getAttribute('aria-describedby'), null);

  // 3. Sheet onEscapeKeyDown integration via dismissIfOpen():
  //    1st Escape closes preview and prevents Sheet close; 2nd Escape lets Sheet close.
  target.emit('focusin', { target: triggerA });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Heading A');
  let sheetPrevented = false;
  if (controller.dismissIfOpen()) sheetPrevented = true;
  assert.equal(sheetPrevented, true);
  assert.equal(currentCard, null);
  assert.equal(controller.dismissIfOpen(), false, 'second Escape must let Sheet close');

  // 4. Resolver backslash href is scrubbed and superseded async responses do not pollute cache.
  const slowTrigger = makeTrigger({ 'data-cite': 'slow/cite' });
  target.emit('mouseover', { target: slowTrigger });
  target.emit('focusin', { target: triggerB });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Heading B');
  resolveSlow({ heading: 'Stale slow heading', snippet: 'Should not flash or cache' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Heading B');

  const resolverTrigger = makeTrigger({ 'data-cite': 'resolver/cite' });
  target.emit('focusin', { target: resolverTrigger });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Resolved heading');
  assert.equal(currentCard?.href, null, 'backslash href from resolver must be stripped');
  const callsAfterResolver = resolveCount;
  target.emit('focusout', { target: resolverTrigger });
  target.emit('focusin', { target: resolverTrigger });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(resolveCount, callsAfterResolver, 'resolver result should be cached');

  controller.destroy();
  assert.equal(listeners.size, 0);

  // WAI-ARIA Tooltip Pattern: CitationPreviewLayer renders descriptive tooltip with no trapped <a> links.
  const recordTextSource = readFileSync(new URL('../components/record-text.tsx', import.meta.url), 'utf8');
  const layerSource = recordTextSource.slice(recordTextSource.indexOf('export function CitationPreviewLayer'));
  assert.doesNotMatch(layerSource, /<a\b/, 'tooltip must stay purely descriptive without trapped links');
});

test('F5 & F12: semantic-role ranking matches SpicyEngine precedence and SourceConnections avoids redundant JSON parsing', () => {
  // Exact SpicyEngine parity (`spicyengine/search/citations.py:44-68,112-151`).
  assert.equal(inline.semanticRoleRank({ is_module_source: true }), 0);
  assert.equal(inline.semanticRoleRank({ citation_role: 'defining' }), 0);
  assert.equal(inline.semanticRoleRank({ citation_role: 'guard', atom_kinds: ['parameter'] }), 1);
  assert.equal(inline.semanticRoleRank({ atom_kinds: ['parameter_table'] }), 1);
  assert.equal(inline.semanticRoleRank({ citation_rank: 2, citation_tier: 'amending' }), 2);
  assert.equal(inline.semanticRoleRank({ atom_kinds: ['formula'] }), 2);
  assert.equal(inline.semanticRoleRank({ citation_role: 'definition' }), 3);
  assert.equal(inline.semanticRoleRank({ citation_role: 'guard' }), 3);
  assert.equal(inline.semanticRoleRank({ citation_role: 'mention' }), 3);
  assert.equal(inline.semanticRoleRank({ atom_kinds: ['import'] }), 4);
  assert.equal(inline.semanticRoleRank({ atom_kinds: ['ordering'] }), 4);

  const target = table('us_code_sections', 'U.S. Code sections');
  const refJoinSource = table('import_links', 'Import links');
  const guardJoinSource = table('guard_rules', 'Guard rules');
  const legacyJoinSource = table('legacy_children', 'Legacy children');
  const amendingSource = table('amending_bills', 'Amending bills');
  const mixedValueSource = table('mixed_guard_param', 'Mixed guard+param');
  const definingSource = table('defining_rules', 'Defining rules');

  const joins = [
    {
      child: refJoinSource.id,
      child_columns: ['section_id'],
      parent: target.id,
      parent_columns: ['section_id'],
      kind: 'declared',
      reason: 'Import reference',
      atom_kinds: ['import'],
      directions: { forward: { available: true }, reverse: { available: true } },
    },
    {
      child: guardJoinSource.id,
      child_columns: ['section_id'],
      parent: target.id,
      parent_columns: ['section_id'],
      kind: 'declared',
      reason: 'Mention/guard',
      citation_role: 'mention',
      directions: { forward: { available: true }, reverse: { available: true } },
    },
    {
      // Untagged legacy scalar join defaults to rank 1 (`value`, non-explicit).
      child: legacyJoinSource.id,
      child_columns: ['section_id'],
      parent: target.id,
      parent_columns: ['section_id'],
      kind: 'declared',
      reason: 'Legacy foreign key',
      directions: { forward: { available: true }, reverse: { available: true } },
    },
  ];
  const navigation = [
    {
      id: 'amending_refs',
      source: amendingSource.id,
      meaning: 'Amending authority',
      targets: [{ table: target.id, columns: ['section_id'], available: true, citation_rank: 2, citation_tier: 'amending', directions: { reverse: { available: true } } }],
    },
    {
      id: 'mixed_refs',
      source: mixedValueSource.id,
      meaning: 'Guard with parameter atom',
      targets: [{ table: target.id, columns: ['section_id'], available: true, citation_role: 'guard', atom_kinds: ['parameter'], directions: { reverse: { available: true } } }],
    },
    {
      id: 'defining_refs',
      source: definingSource.id,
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
      ['value', 1], // untagged legacy join
      ['value', 1], // guard + parameter atom_kinds combined -> value (1)
      ['amending', 2],
      ['guard', 3], // mention -> guard (3)
      ['reference', 4], // import -> reference (4)
    ],
  );

  const html = renderToStaticMarkup(
    createElement(SourceConnections, {
      table: target,
      catalog: [target, refJoinSource, guardJoinSource, legacyJoinSource, amendingSource, mixedValueSource, definingSource],
      row: { section_id: '26-152' },
      joins,
      navigation,
      onOpen: () => {},
    }),
  );
  const positions = [
    html.indexOf('Defining rules'),
    html.indexOf('Legacy children'),
    html.indexOf('Mixed guard+param'),
    html.indexOf('Amending bills'),
    html.indexOf('Guard rules'),
    html.indexOf('Import links'),
  ];
  assert.ok(positions.every((p) => p >= 0));
  for (let i = 1; i < positions.length; i++) {
    assert.ok(positions[i - 1] < positions[i], `expected ascending role order: ${JSON.stringify(positions)}`);
  }

  // F12: When a row has no passage, pre-parsed occurrences prevent redundant sourceOccurrences parsing.
  const outSpec = {
    id: 'test_out',
    source: target.id,
    fields: ['refs_json'],
    field: 'refs_json',
    mode: 'array',
    meaning: 'Refs',
    elementPath: [],
    ruleVersion: 'source-navigation/1',
    available: true,
    targets: [
      {
        table: 'other',
        columns: ['id'],
        keys: [{ parts: [{ path: ['id'], from: 'element' }], separator: '', pattern: '.+' }],
        guards: [],
        available: true,
      },
    ],
  };
  const origParse = JSON.parse;
  let parseCountWithPreParsed = 0;
  let parseCountWithoutPreParsed = 0;
  const rowNoPassage = { section_id: '26-152', refs_json: '[{"id":"a"}]' };
  const preParsed = [{ spec: outSpec, occurrences: [{ id: 'a' }] }];
  try {
    JSON.parse = (...args) => { parseCountWithoutPreParsed++; return origParse(...args); };
    renderToStaticMarkup(
      createElement(SourceConnections, {
        table: target,
        catalog: [target],
        row: rowNoPassage,
        joins: [],
        navigation: [outSpec],
        onOpen: () => {},
      }),
    );
    JSON.parse = (...args) => { parseCountWithPreParsed++; return origParse(...args); };
    renderToStaticMarkup(
      createElement(SourceConnections, {
        table: target,
        catalog: [target],
        row: rowNoPassage,
        joins: [],
        navigation: [outSpec],
        parsedOutgoingOccurrences: preParsed,
        onOpen: () => {},
      }),
    );
  } finally {
    JSON.parse = origParse;
  }
  assert.ok(parseCountWithPreParsed < parseCountWithoutPreParsed, 'pre-parsed occurrences must skip redundant parse');
});
