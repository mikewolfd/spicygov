import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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

const inline = await loadCjs('lib/inline-citations.ts');
const explorerLocation = await loadCjs('lib/explorer-location.ts');
const { RecordText, recordText, handleInlineCitationClick, scheduleMarkScroll, createCitationPreviewController, previewFromElementAttributes } = await loadCjs('components/record-text.tsx');
const { SourceConnections, rankIncomingConnections } = await loadCjs('components/source-connections.tsx');
const { readNavigationSource, sourceOccurrences } = await loadCjs('lib/navigation.ts');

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

test('F4: reanchoring reserves verified spans first and requires globally unique quotes for stale recovery', () => {
  const repeatedBody = 'See § 152(c) first and § 152(c) second.';
  const firstStart = repeatedBody.indexOf('§ 152(c)');
  const firstEnd = firstStart + '§ 152(c)'.length;
  const secondStart = repeatedBody.indexOf('§ 152(c)', firstEnd);
  const secondEnd = secondStart + '§ 152(c)'.length;

  // An unrelated verified span overlapping copy 1 MUST NOT make repeated quote '§ 152(c)' look unique for stale recovery.
  const unrelatedOverlap = inline.reanchorCitationSpans(repeatedBody, [
    { start_offset: 0, end_offset: firstEnd, cite: 'cite/unrelated-outer', citation_text: repeatedBody.slice(0, firstEnd) },
    { start_offset: 999, end_offset: 1007, cite: 'cite/stale-repeat', citation_text: '§ 152(c)' },
  ]);
  assert.deepEqual(
    unrelatedOverlap.map((s) => s.cite),
    ['cite/unrelated-outer'],
    'stale span with repeated quote in body must be dropped even when another span overlaps one copy',
  );

  // Even when a verified span covers copy 2, a stale span quoting a repeated string is dropped rather than guessed.
  const repeatedWithVerified = inline.reanchorCitationSpans(repeatedBody, [
    { start_offset: 999, end_offset: 1007, cite: 'cite/stale-first', citation_text: '§ 152(c)' },
    { start_offset: secondStart, end_offset: secondEnd, cite: 'cite/verified-second', citation_text: '§ 152(c)' },
  ]);
  assert.deepEqual(
    repeatedWithVerified.map((s) => [s.cite, s.start_offset, s.end_offset]),
    [['cite/verified-second', secondStart, secondEnd]],
  );

  // Globally unique quote in body recovers cleanly even when offsets shifted.
  const uniqueBody = 'See § 152(c) once and § 32(a) after.';
  const uStart = uniqueBody.indexOf('§ 152(c)');
  const uEnd = uStart + '§ 152(c)'.length;
  const recovered = inline.reanchorCitationSpans(uniqueBody, [
    { start_offset: 999, end_offset: 1007, cite: 'cite/stale-unique', citation_text: '§ 152(c)' },
  ]);
  assert.deepEqual(
    recovered.map((s) => [s.cite, s.start_offset, s.end_offset]),
    [['cite/stale-unique', uStart, uEnd]],
  );

  // Same-start verified spans obey semantic-role rank before input order.
  const competing = inline.reanchorCitationSpans(repeatedBody, [
    { start_offset: firstStart, end_offset: firstEnd, cite: 'cite/guard', citation_text: '§ 152(c)', citation_role: 'guard' },
    { start_offset: firstStart, end_offset: firstEnd, cite: 'cite/defining', citation_text: '§ 152(c)', citation_role: 'defining' },
  ]);
  assert.deepEqual(competing.map((s) => s.cite), ['cite/defining']);
});

test('F3: RecordText stays XSS-free and rejects backslash/dot-segment network-path URL tricks in citations and previews', () => {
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
          href: '/a/..//evil.com/phish',
          preview: { heading: '<img src=x onerror=alert(1)>', href: '/a/..//evil.com/preview' },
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

  // safeCitationHref accepts same-origin root-relative paths and http(s), rejects backslash/dot-segment/protocol-relative/unsafe schemes.
  const acceptedRelative = inline.safeCitationHref('/usc/26/32?mark=0-5#top');
  assert.equal(acceptedRelative, '/usc/26/32?mark=0-5#top');
  assert.equal(new URL(acceptedRelative, 'https://spicygov.invalid').origin, 'https://spicygov.invalid');
  assert.equal(inline.safeCitationHref('https://www.govinfo.gov/app/details/BILLS-119hr1'), 'https://www.govinfo.gov/app/details/BILLS-119hr1');
  for (const bad of [
    '/a/..//evil.com',
    '/a/..//evil.com/phish',
    '/a/b/../..//evil.com/x',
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

test('F1, F3, F4 & F7: producer shapes enforce verified digest/slice bounds, Engine origin resolution, single-destination click parity, and single-hash-per-field indexing', () => {
  // 1. Retained SpicyEngine occurrence shape (decoded array AND prepared JSON string) with real SHA-256 verification
  //    and real producer `/passage?...` & `/page?...#match` URLs.
  const passage = 'See § 152(c) 😀 and 26 U.S.C. 32(a).';
  const passageSha = inline.sha256Hex(passage);
  const wrongSha = 'b'.repeat(64);
  // Verify pure synchronous sha256Hex against FIPS 180-4 test vector for 'abc'.
  assert.equal(inline.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

  const enginePassageUrl = `/passage?id=crec%3A1&field=record_entry_text&start=4&end=12&configVersion=rev1&edition=2026&sha256=${passageSha}`;
  const enginePageUrl = `/page?id=crec%3A1&field=record_entry_text&page=3&configVersion=rev1&edition=2026&sha256=${passageSha}&at=19&match=26+U.S.C.+32%28a%29#match`;

  const engineOccurrences = [
    {
      cited_reference: 'us:usc:26:152(c)',
      source_field: 'record_entry_text',
      text_sha256: passageSha,
      matched_text: '§ 152(c)',
      span_start: 4,
      span_end: 12,
      url: enginePassageUrl,
      citation_rank: 0,
      citation_tier: 'defining',
      citation_role: 'defining',
      edition: '2026',
    },
    {
      // Wrong source_field -> MUST be ignored for record_entry_text!
      cited_reference: 'us:usc:wrong-field',
      source_field: 'summary',
      text_sha256: passageSha,
      matched_text: '26 U.S.C. 32(a)',
      span_start: 19,
      span_end: 34,
      url: '/passage?id=crec%3A1&field=summary&start=19&end=34',
    },
    {
      // Mismatched text_sha256 -> MUST fail closed!
      cited_reference: 'us:usc:stale-digest',
      source_field: 'record_entry_text',
      text_sha256: wrongSha,
      matched_text: '26 U.S.C. 32(a)',
      span_start: 19,
      span_end: 34,
      url: enginePageUrl,
    },
    {
      // Malformed text_sha256 -> MUST fail closed!
      cited_reference: 'us:usc:malformed-digest',
      source_field: 'record_entry_text',
      text_sha256: 'not-a-sha256',
      matched_text: '26 U.S.C. 32(a)',
      span_start: 19,
      span_end: 34,
      url: enginePageUrl,
    },
    {
      // Missing text_sha256 -> MUST fail closed!
      cited_reference: 'us:usc:missing-digest',
      source_field: 'record_entry_text',
      matched_text: '26 U.S.C. 32(a)',
      span_start: 19,
      span_end: 34,
      url: enginePageUrl,
    },
    {
      // Valid code-point span AFTER supplementary character '😀' with Engine `/page` URL!
      cited_reference: 'us:usc:26:32(a)',
      source_field: 'record_entry_text',
      text_sha256: passageSha,
      matched_text: '26 U.S.C. 32(a)',
      span_start: 19,
      span_end: 34,
      url: enginePageUrl,
      citation_role: 'guard',
      atom_kinds: ['parameter'],
    },
  ];
  const srcTable = table('record_passages', 'Congressional Record passages');

  // 1a. F3: Without a configured Engine origin, Engine-relative `/passage` and `/page` links stay descriptive
  //     (never emitted as broken same-origin routes on SpicyGov's static Pages site!).
  const arrayHtml = renderToStaticMarkup(
    createElement(SourceConnections, {
      table: srcTable,
      catalog: [srcTable],
      row: {
        record_granule_id: 'CREC-2026-01-01',
        record_entry_text: passage,
        citation_occurrences: engineOccurrences,
      },
      joins: [],
      navigation: [],
      onOpen: () => {},
    }),
  );
  assert.match(arrayHtml, /<span class="inline-citation" tabindex="0" data-cite="us:usc:26:152\(c\)"[^>]*data-cite-tier="defining"/);
  assert.match(arrayHtml, /<span class="inline-citation" tabindex="0" data-cite="us:usc:26:32\(a\)"[^>]*data-cite-tier="value"/);
  assert.doesNotMatch(arrayHtml, /href="\/(?:passage|page)/, 'Engine-relative routes must not emit on SpicyGov static origin');
  assert.doesNotMatch(arrayHtml, /wrong-field|stale-digest|malformed-digest|missing-digest/);

  // 1b. F3: With a configured Engine origin, `/passage` and `/page` resolve cleanly onto that origin
  //     and reject traversal/credentialed origin abuse.
  const engineResolved = inline.indexRecordInlineCitations(
    {
      record_entry_text: passage,
      citation_occurrences: JSON.stringify(engineOccurrences),
    },
    [{ name: 'record_entry_text' }],
    [],
    recordText,
    { engineOrigin: 'https://search.spicygov.example/' },
  ).get('record_entry_text') ?? [];
  assert.deepEqual(
    engineResolved.map((s) => [s.cite, s.href]),
    [
      ['us:usc:26:152(c)', `https://search.spicygov.example${enginePassageUrl}`],
      ['us:usc:26:32(a)', `https://search.spicygov.example${enginePageUrl}`],
    ],
  );
  assert.equal(inline.resolveOccurrenceHref('/passage/..//evil.com', { engineOrigin: 'https://search.spicygov.example' }), undefined);
  assert.equal(inline.resolveOccurrenceHref(enginePassageUrl, { engineOrigin: 'https://user:pass@search.spicygov.example' }), undefined);
  assert.equal(inline.resolveOccurrenceHref(enginePageUrl), undefined);

  // 1c. Prepared JSON-string `citation_occurrences` (DuckDB/Parquet format) parses strictly via parseExact.
  const jsonIndexed = inline.indexRecordInlineCitations(
    {
      record_entry_text: passage,
      citation_occurrences: JSON.stringify(engineOccurrences),
    },
    [{ name: 'record_entry_text' }],
    [],
    recordText,
  );
  assert.deepEqual(
    (jsonIndexed.get('record_entry_text') ?? []).map((s) => s.cite),
    ['us:usc:26:152(c)', 'us:usc:26:32(a)'],
  );
  // Duplicate-key JSON string in citation_occurrences is rejected strictly by parseExact!
  assert.deepEqual(
    inline.parseRowCitationOccurrences('[{"cited_reference":"a","cited_reference":"b"}]'),
    [],
  );
  // Entity-decoded title whose length changed MUST NOT receive raw-offset citations or unquoted marks.
  const encodedTitle = 'Section 152&#x2019;s rule for 26 U.S.C. 152(c)';
  const encodedTitleSha = inline.sha256Hex(encodedTitle);
  const titleIndexed = inline.indexRecordInlineCitations(
    {
      title: encodedTitle,
      citation_occurrences: [
        {
          cited_reference: 'us:usc:26:152(c)',
          source_field: 'title',
          text_sha256: encodedTitleSha,
          matched_text: '26 U.S.C. 152(c)',
          span_start: 30,
          span_end: 46,
        },
      ],
    },
    [{ name: 'title' }],
    [],
    recordText,
  );
  assert.equal(titleIndexed.has('title'), false, 'decoded title must skip raw-offset citations');
  const decodedTitleHtml = renderToStaticMarkup(
    createElement(RecordText, {
      column: 'title',
      value: encodedTitle,
      mark: '0-12',
      citations: [{ start_offset: 30, end_offset: 46, cite: 'us:usc:26:152(c)' }],
    }),
  );
  assert.doesNotMatch(decodedTitleHtml, /inline-citation|record-text-mark/);

  // 2. Retained SpicyRegs `native_legal_references` rows (text note + ambiguity + single-destination F4 click parity).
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

  const noteText = 'Authority: 26 U.S.C. 152(c) and 26 U.S.C. 32.';
  const noteSha = 'sha256:' + inline.sha256Hex(noteText);
  const fullRendition = 'Preamble. ' + noteText;
  const renditionSha = 'sha256:' + inline.sha256Hex(fullRendition);
  const nlrNoteRow = {
    observation_kind: 'source_credit',
    source_family: 'uscode',
    source_path: '/*[1]/*[4]',
    text: noteText,
    text_rendition: 'uslm-block-boundaries/1',
    text_offset_unit: 'unicode_code_points',
    text_rendition_sha256: renditionSha,
    text_span_start: 10n,
    text_span_end: BigInt(10 + noteText.length),
    span_text: noteText,
    target_candidates: [
      {
        candidate_ordinal: 0n,
        cite_kind: 'usc',
        normalized_key: '26 USC 152(c)',
        matched_text: '26 U.S.C. 152(c)',
        span_start: 11n,
        span_end: 27n,
        rendition_span_start: 21n,
        rendition_span_end: 37n,
        text_sha256: noteSha,
        // F4: Even if a supplied `url` is also present, the qualified Explorer route MUST own BOTH href and click!
        url: 'https://conflicting.example/must-not-diverge',
        target_table_selected: 'usc_release_point_sections',
        target_status: 'found',
        candidate_keys: [{ usc_title: '26', usc_section_key: '152' }],
        reason: 'Matched exact OLRC release point section.',
      },
      {
        // F2 & F4: Ambiguous target MUST NOT pick candidate 0 and MUST stay a descriptive <span> (never a dead button!).
        candidate_ordinal: 1n,
        cite_kind: 'usc',
        normalized_key: '26 USC 32',
        matched_text: '26 U.S.C. 32',
        span_start: 32n,
        span_end: 44n,
        rendition_span_start: 42n,
        rendition_span_end: 54n,
        text_sha256: noteSha,
        target_table_selected: 'usc_release_point_sections',
        target_status: 'ambiguous',
        candidate_keys: [
          { usc_title: '26', usc_section_key: '32' },
          { usc_title: '26', usc_section_key: '32A' },
        ],
      },
    ],
  };
  const parsedOutgoing = [{ spec: nlrSpec, ...readNavigationSource(nlrSpec, nlrNoteRow) }];
  const fromLabel = 'Native legal references';
  const textSpans = inline.indexRecordInlineCitations(
    nlrNoteRow,
    [{ name: 'text' }, { name: 'source_path' }],
    parsedOutgoing,
    recordText,
    { fromLabel },
  ).get('text') ?? [];
  assert.equal(textSpans.length, 2);

  // F4 & F5: Single destination owns BOTH href and click behavior (including `from` context so
  // plain clicks and modified/direct opens reach identical URL & LocationState!).
  const singleSpan = textSpans[0];
  assert.equal(singleSpan.start_offset, 11);
  assert.equal(singleSpan.end_offset, 27);
  assert.equal(singleSpan.cite, '26 USC 152(c)');
  assert.equal(singleSpan.completeKey, true);
  assert.doesNotMatch(singleSpan.href ?? '', /conflicting\.example/);
  const expectedLocation = {
    id: singleSpan.targetTable,
    filters: singleSpan.filters,
    cursor: 0,
    view: 'records',
    detail: singleSpan.completeKey,
    from: fromLabel,
  };
  const expectedHref = explorerLocation.makeHref(expectedLocation);
  assert.equal(singleSpan.href, expectedHref, 'inline anchor href must match Explorer browse location including detail=1 and from');

  // F4 & F5: Exercise the REAL Explorer `navigate`, `browse`, `showRelatedRecords`, and `closeRecordDrawer`
  // bodies extracted from `app/page.tsx` alongside `createCitationClickHandler` + modifier clicks!
  const pageSource = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
  const pageAst = ts.createSourceFile('app/page.tsx', pageSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const pageFns = new Map();
  function collectPageFns(node) {
    if (ts.isFunctionDeclaration(node) && node.name && ['navigate', 'browse', 'showRelatedRecords', 'closeRecordDrawer'].includes(node.name.text)) {
      pageFns.set(node.name.text, node.getText(pageAst));
    }
    ts.forEachChild(node, collectPageFns);
  }
  collectPageFns(pageAst);
  assert.equal(pageFns.size, 4, 'app/page.tsx must define navigate, browse, showRelatedRecords, and closeRecordDrawer');

  function makeExplorerNavHarness(initialLocation, initialHistoryStack) {
    let location = initialLocation;
    const locationRef = { current: initialLocation };
    const historyStack = initialHistoryStack.map((entry) => ({ ...entry }));
    let historyIndex = historyStack.length - 1;
    let backCalls = 0;
    let clearMarkCalls = 0;
    const windowMock = {
      history: {
        get length() { return historyStack.length; },
        get state() { return historyStack[historyIndex]?.state ?? null; },
        pushState(state, _title, url) {
          historyStack.splice(historyIndex + 1);
          historyStack.push({ state, url });
          historyIndex = historyStack.length - 1;
        },
        back() {
          backCalls++;
          if (historyIndex > 0) historyIndex--;
        },
      },
    };
    const noop = () => {};
    const transpiled = ts.transpileModule(
      [
        pageFns.get('navigate'),
        pageFns.get('browse'),
        pageFns.get('showRelatedRecords'),
        pageFns.get('closeRecordDrawer'),
        'return { navigate, browse, showRelatedRecords, closeRecordDrawer };',
      ].join('\n'),
      { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
    ).outputText;
    const env = {
      locationRef,
      window: windowMock,
      makeHref: explorerLocation.makeHref,
      canReturnInHistory: explorerLocation.canReturnInHistory,
      setLocation: (next) => { location = next; },
      activeScanSeq: { current: 1 },
      setScanIntent: noop,
      setColumns: noop,
      setSearch: noop,
      listRef: { current: null },
      setRecord: noop,
      stopRecordRead: noop,
      stopLookup: noop,
      setMobile: noop,
      setError: noop,
      table: { label: fromLabel },
      physicalPublication: undefined,
      clearMarkLocation: () => { clearMarkCalls++; },
    };
    // Bind `location` dynamically via getter inside an enclosing scope so `showRelatedRecords`/`closeRecordDrawer` read latest committed state.
    const fns = new Function(
      'getLocation',
      ...Object.keys(env),
      `let location; const sync = () => { location = getLocation(); };\n${transpiled.replace('return {', 'return { __sync: sync,')}`,
    )(() => location, ...Object.values(env));
    return {
      browse: (...args) => { fns.__sync(); return fns.browse(...args); },
      closeRecordDrawer: () => { fns.__sync(); return fns.closeRecordDrawer(); },
      get location() { return location; },
      get historyStack() { return historyStack; },
      get historyIndex() { return historyIndex; },
      get backCalls() { return backCalls; },
      get clearMarkCalls() { return clearMarkCalls; },
    };
  }

  // Case A (Intercepted plain click): pushes `{ explorerReturn: true }` and exact anchor URL; Close calls `history.back()`.
  const interceptedHarness = makeExplorerNavHarness(
    { id: 'native_legal_references', filters: [], cursor: 0, view: 'records' },
    [{ url: '/?table=native_legal_references', state: {} }],
  );
  const citeClickHandler = inline.createCitationClickHandler(interceptedHarness.browse);
  let prevented = false;
  assert.equal(
    handleInlineCitationClick({ button: 0, preventDefault: () => { prevented = true; } }, singleSpan, citeClickHandler),
    true,
  );
  assert.equal(prevented, true);
  assert.equal(interceptedHarness.historyStack.length, 2);
  assert.equal(
    interceptedHarness.historyStack[1].url,
    singleSpan.href,
    'plain left-click via real Explorer browse/navigate must push the exact same URL as anchor href',
  );
  assert.deepEqual(interceptedHarness.historyStack[1].state, { explorerReturn: true });
  interceptedHarness.closeRecordDrawer();
  assert.equal(interceptedHarness.backCalls, 1, 'closing an Explorer-pushed citation drawer returns via history.back()');
  assert.equal(interceptedHarness.historyIndex, 0);

  // Case B (Direct / copied citation URL opened in a tab with unrelated prior browser history):
  // URL preserves `from` for breadcrumb, but `history.state` lacks `explorerReturn: true`,
  // so Close MUST fall back to `showRelatedRecords()` instead of calling `history.back()` to an unrelated site!
  const parsedFromAnchor = explorerLocation.readLocation(singleSpan.href.slice(1));
  assert.equal(parsedFromAnchor.detail, true);
  assert.equal(parsedFromAnchor.from, fromLabel);
  const directOpenHarness = makeExplorerNavHarness(
    parsedFromAnchor,
    [
      { url: 'https://unrelated-site.example/article', state: null },
      { url: singleSpan.href, state: null },
    ],
  );
  directOpenHarness.closeRecordDrawer();
  assert.equal(directOpenHarness.backCalls, 0, 'closing a pasted/shared citation URL must NEVER navigate back to unrelated prior history');
  assert.equal(directOpenHarness.location.detail, undefined, 'direct-open Close falls back to related records inside Explorer');
  assert.equal(directOpenHarness.location.id, singleSpan.targetTable);

  // Case C (Duplicated tab where history.state carried `explorerReturn: true` but `history.length === 1`):
  assert.equal(explorerLocation.canReturnInHistory(parsedFromAnchor, { explorerReturn: true }, 1), false);
  assert.equal(explorerLocation.canReturnInHistory(parsedFromAnchor, { explorerReturn: true }, 2), true);

  for (const modEvent of [
    { button: 0, metaKey: true },
    { button: 0, ctrlKey: true },
    { button: 0, shiftKey: true },
    { button: 0, altKey: true },
    { button: 1 },
  ]) {
    let modPrevented = false;
    assert.equal(
      handleInlineCitationClick({ ...modEvent, preventDefault: () => { modPrevented = true; } }, singleSpan, citeClickHandler),
      false,
      `modifier/non-primary click ${JSON.stringify(modEvent)} must preserve native anchor navigation`,
    );
    assert.equal(modPrevented, false);
  }
  assert.equal(interceptedHarness.historyStack.length, 2, 'modifier clicks must not invoke SPA browse handler');

  // F4: When RecordText receives onCiteClick for a field with BOTH a routed citation and an ambiguous sibling,
  //     the routed citation renders <a> and the ambiguous sibling renders descriptive <span tabindex="0"> (NEVER <button>!).
  const ambiguousSpan = textSpans[1];
  assert.equal(ambiguousSpan.cite, '26 USC 32');
  assert.equal(ambiguousSpan.href, undefined);
  assert.equal(ambiguousSpan.targetTable, undefined);
  assert.match(ambiguousSpan.preview?.snippet ?? '', /Ambiguous target \(2 candidates\)/);

  const nlrHtml = renderToStaticMarkup(
    createElement(RecordText, {
      column: 'text',
      value: nlrNoteRow.text,
      citations: textSpans,
      onCiteClick: citeClickHandler,
    }),
  );
  assert.match(nlrHtml, /<a class="inline-citation" href="\/\?table=usc_release_point_sections&amp;detail=1/);
  assert.match(nlrHtml, /<span class="inline-citation" tabindex="0" data-cite="26 USC 32"/);
  assert.doesNotMatch(nlrHtml, /<button\b/, 'ambiguous sibling must never render as a dead button');

  // Native legal candidate spans MUST NOT attach to unrelated fields like `source_path`.
  assert.deepEqual(inline.extractFieldInlineCitations(nlrNoteRow, 'source_path', parsedOutgoing), []);

  // 2b. F1 (BLOCKER): `observation_kind: 'native_reference'` where `text` is NULL and Explorer only has `span_text`
  //     + full-document `text_rendition_sha256` MUST NOT auto-link `span_text` on metadata+length alone
  //     (including same-length substitution!), leaving verified candidates directly navigable in SourceConnections!
  const nativeRefRow = {
    observation_kind: 'native_reference',
    source_family: 'uscode',
    source_path: '/*[1]/*[5]',
    href: '/us/usc/t26/s152',
    text: null,
    text_rendition: 'uslm-block-boundaries/1',
    text_offset_unit: 'unicode_code_points',
    text_rendition_sha256: renditionSha,
    text_span_start: 21n,
    text_span_end: 37n,
    span_text: '26 U.S.C. 152(c)',
    target_candidates: [
      {
        candidate_ordinal: 0n,
        cite_kind: 'usc_section',
        normalized_key: '26-152',
        matched_text: '/us/usc/t26/s152',
        rendition_span_start: 21n,
        rendition_span_end: 37n,
        target_table_selected: 'usc_release_point_sections',
        target_status: 'found',
        candidate_keys: [{ usc_title: '26', usc_section_key: '152' }],
      },
    ],
  };
  const substitutedNativeRefRow = {
    ...nativeRefRow,
    // Exact same 16-code-point length as '26 U.S.C. 152(c)'!
    span_text: '99 U.S.C. 999(z)',
  };
  for (const rowVariant of [nativeRefRow, substitutedNativeRefRow]) {
    const out = [{ spec: nlrSpec, ...readNavigationSource(nlrSpec, rowVariant) }];
    const indexed = inline.indexRecordInlineCitations(
      rowVariant,
      [{ name: 'text' }, { name: 'span_text' }],
      out,
      recordText,
    );
    assert.equal(
      indexed.has('span_text'),
      false,
      'unverified span_text without full rendition bytes must not attach inline citation spans',
    );
  }
  // SourceConnections STILL exposes the verified target candidate list for native_reference rows.
  const nlrTable = table('native_legal_references', 'Native legal references');
  const uscTable = table('usc_release_point_sections', 'U.S. Code sections');
  const nativeRefConnectionsHtml = renderToStaticMarkup(
    createElement(SourceConnections, {
      table: nlrTable,
      catalog: [nlrTable, uscTable],
      row: nativeRefRow,
      joins: [],
      navigation: [nlrSpec],
      onOpen: () => {},
    }),
  );
  assert.match(nativeRefConnectionsHtml, /U\.S\. Code sections/);
  assert.match(nativeRefConnectionsHtml, /usc_title: 26 · usc_section_key: 152/);

  // Rendition-scoped helpers require verified full `targetText` bytes matching `text_rendition_sha256`
  // AND reject same-length `span_text` substitutions!
  const renditionSpans = inline.extractInlineCitationsFromOccurrences(nlrNoteRow.target_candidates, {
    targetRendition: 'uslm-block-boundaries/1',
    expectedTextSha256: renditionSha,
    targetText: fullRendition,
    row: nlrNoteRow,
  });
  assert.equal(renditionSpans.length, 2);
  assert.equal(renditionSpans[0].start_offset, 21);
  assert.equal(renditionSpans[0].end_offset, 37);
  assert.deepEqual(
    inline.extractInlineCitationsFromOccurrences(nlrNoteRow.target_candidates, {
      targetRendition: 'uslm-block-boundaries/1',
      expectedTextSha256: renditionSha,
      row: nlrNoteRow,
    }),
    [],
    'rendition extraction without full targetText bytes must fail closed',
  );
  // F6: Even if caller passes a matching digest override without targetText OR with wrong non-empty targetText,
  // rendition extraction MUST hash targetText directly and fail closed!
  assert.deepEqual(
    inline.extractInlineCitationsFromOccurrences(nlrNoteRow.target_candidates, {
      targetRendition: 'uslm-block-boundaries/1',
      expectedTextSha256: renditionSha,
      bodySha256: renditionSha,
      getBodySha256: () => renditionSha,
      row: nlrNoteRow,
    }),
    [],
    'rendition extraction must reject caller-supplied digest override when targetText is omitted',
  );
  assert.deepEqual(
    inline.extractInlineCitationsFromOccurrences(nlrNoteRow.target_candidates, {
      targetRendition: 'uslm-block-boundaries/1',
      expectedTextSha256: renditionSha,
      targetText: 'Tampered rendition text',
      bodySha256: renditionSha,
      getBodySha256: () => renditionSha,
      row: nlrNoteRow,
    }),
    [],
    'rendition extraction must reject caller-supplied digest override paired with wrong non-empty targetText',
  );
  assert.deepEqual(
    inline.extractInlineCitationsFromOccurrences(nlrNoteRow.target_candidates, {
      targetRendition: 'uslm-block-boundaries/1',
      targetText: 'Tampered rendition text',
      row: nlrNoteRow,
    }),
    [],
  );
  const verifiedRowSpan = inline.extractRowRenditionCitation(nativeRefRow, {
    targetRendition: 'uslm-block-boundaries/1',
    targetText: fullRendition,
  });
  assert.equal(verifiedRowSpan?.start_offset, 21);
  assert.equal(verifiedRowSpan?.href, undefined, 'raw XML href stays in cite only');
  assert.equal(
    inline.extractRowRenditionCitation(substitutedNativeRefRow, {
      targetRendition: 'uslm-block-boundaries/1',
      targetText: fullRendition,
    }),
    null,
    'same-length substituted span_text must be rejected even with valid fullRendition',
  );
  assert.equal(
    inline.extractRowRenditionCitation(nativeRefRow, {
      targetRendition: 'uslm-block-boundaries/1',
      targetText: 'Tampered rendition text',
    }),
    null,
  );

  // 3. F7: indexRecordInlineCitations lazily hashes a displayed field at most ONCE even when
  //    BOTH outgoing navigation occurrences AND direct citation_occurrences target the same field.
  const multiGroupRow = {
    ...nlrNoteRow,
    citation_occurrences: [
      {
        cited_reference: 'us:usc:26:32',
        source_field: 'text',
        text_sha256: inline.sha256Hex(noteText),
        matched_text: '26 U.S.C. 32',
        span_start: 32,
        span_end: 44,
      },
    ],
  };
  const origEncode = TextEncoder.prototype.encode;
  let noteEncodeCount = 0;
  try {
    TextEncoder.prototype.encode = function (str) {
      if (str === noteText) noteEncodeCount++;
      return origEncode.call(this, str);
    };
    const multiIndexed = inline.indexRecordInlineCitations(
      multiGroupRow,
      [{ name: 'text' }],
      parsedOutgoing,
      recordText,
    );
    assert.ok((multiIndexed.get('text') ?? []).length >= 3);
  } finally {
    TextEncoder.prototype.encode = origEncode;
  }
  assert.equal(noteEncodeCount, 1, 'displayed body must be UTF-8 hashed at most once per indexed field');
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

  // selectMarkedField picks strictly ONE visible target (passage vs single field),
  // skips bare http(s):// URL fields (rendered as <a> rather than RecordText), and
  // skips entity-decoded titles unless markText verifies the quote.
  const rec = {
    source_url: 'https://www.govinfo.gov/content/pkg/BILLS-119hr1',
    title: 'Short title with enough text here',
    summary: 'Summary field containing qualifying child text',
    record_entry_text: body,
  };
  const cols = [{ name: 'source_url' }, { name: 'title' }, { name: 'summary' }, { name: 'record_entry_text' }];
  assert.deepEqual(inline.selectMarkedField(rec, cols, '0-10', null, null, recordText), {
    target: 'passage',
    field: 'record_entry_text',
  });
  assert.deepEqual(inline.selectMarkedField(rec, cols, '0-10', null, 'summary', recordText), {
    target: 'field',
    field: 'summary',
  });
  assert.equal(
    inline.selectMarkedField(rec, cols, '0-10', null, 'source_url', recordText),
    null,
    'explicit bare URL field must not be chosen as a marked RecordText target',
  );
  assert.deepEqual(
    inline.selectMarkedField(
      { source_url: 'https://www.govinfo.gov/content/pkg/BILLS-119hr1', note: 'Plain note text here' },
      [{ name: 'source_url' }, { name: 'note' }],
      '0-10',
      null,
      null,
      recordText,
    ),
    { target: 'field', field: 'note' },
    'selectMarkedField must skip bare URL fields and fall through to next RecordText field',
  );
  assert.equal(
    inline.selectMarkedField(
      { title: 'Section 152&#x2019;s rule' },
      [{ name: 'title' }],
      '0-10',
      null,
      null,
      recordText,
    ),
    null,
    'unquoted raw mark must skip entity-decoded title whose length changed',
  );
  assert.deepEqual(inline.selectMarkedField(rec, cols, '0-10', 'qualifying child text', null, recordText), {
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
  let slowCalls = 0;
  let flakyCalls = 0;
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
      if (cite === 'shared/cite') {
        // Non-null shared resolver result: trigger-local data-cite-* attributes must take precedence and stay uncached!
        return {
          heading: 'Shared fallback heading',
          snippet: 'Shared fallback snippet',
          effective: '2026-01-01',
          tier: 'reference',
        };
      }
      if (cite === 'slow/cite') {
        slowCalls++;
        if (slowCalls === 1) return slowPromise;
        return { heading: 'Fresh slow heading', snippet: 'Loaded on reactivation' };
      }
      if (cite === 'flaky/cite') {
        flakyCalls++;
        if (flakyCalls === 1) throw new Error('Transient fetch failure');
        return { heading: 'Recovered heading', snippet: 'Retry succeeded' };
      }
      if (cite === 'resolver/cite') {
        return { heading: 'Resolved heading', snippet: 'Resolved body', href: '/a/..//evil.com/bad' };
      }
      return null;
    },
    onCardChange: (card) => { currentCard = card; },
  });

  // 1. Same-ID transition with non-null shared resolver + DIFFERENT trigger-specific metadata never leaks across triggers.
  const triggerA = makeTrigger({
    'data-cite': 'shared/cite',
    'data-cite-heading': 'Heading A',
    'data-cite-snippet': 'Snippet A',
    'data-cite-href': '/a',
    'data-cite-tier': 'reference',
    'data-cite-role': 'reference',
  });
  const triggerB = makeTrigger({
    'data-cite': 'shared/cite',
    'data-cite-heading': 'Heading B',
    'data-cite-snippet': 'Snippet B',
    'data-cite-href': '/b',
  });
  const parsedTriggerA = previewFromElementAttributes(triggerA);
  assert.equal(parsedTriggerA.heading, 'Heading A');
  // F10: Canonical tier 'reference' must resolve to 'reference' ('Reference'), NEVER 'guard' ('Guard')!
  assert.equal(parsedTriggerA.tier, 'reference');
  assert.equal(inline.semanticRoleLabel(parsedTriggerA.tier), 'Reference');

  target.emit('focusin', { target: triggerA });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Heading A');
  assert.equal(currentCard?.effective, '2026-01-01', 'shared resolver fields still fill missing trigger fields');
  assert.equal(currentCard?.tier, 'reference');
  assert.equal(currentCard?.href, '/a');
  assert.equal(triggerA.getAttribute('aria-describedby'), 'cite-tip-1');

  target.emit('focusin', { target: triggerB });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Heading B');
  assert.equal(currentCard?.snippet, 'Snippet B');
  assert.equal(currentCard?.effective, '2026-01-01');
  assert.equal(currentCard?.tier, 'reference');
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

  // 4. Superseded async response does not flash OR enter cache; reactivating fetches fresh.
  const slowTrigger = makeTrigger({ 'data-cite': 'slow/cite' });
  target.emit('mouseover', { target: slowTrigger });
  target.emit('focusin', { target: triggerB });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Heading B');
  resolveSlow({ heading: 'Stale slow heading', snippet: 'Should not flash or cache' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Heading B');
  target.emit('focusin', { target: slowTrigger });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(slowCalls, 2, 'superseded slow response must not have been cached');
  assert.equal(currentCard?.heading, 'Fresh slow heading');

  // 5. Transient resolver errors are NOT cached, so retrying recovers.
  const flakyTrigger = makeTrigger({ 'data-cite': 'flaky/cite' });
  target.emit('focusin', { target: flakyTrigger });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard, null);
  target.emit('focusout', { target: flakyTrigger });
  target.emit('focusin', { target: flakyTrigger });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(flakyCalls, 2, 'error must not poison resolverCache');
  assert.equal(currentCard?.heading, 'Recovered heading');

  // 6. Resolver dot-segment/network-path href is scrubbed and settled results cache cleanly.
  const resolverTrigger = makeTrigger({ 'data-cite': 'resolver/cite' });
  target.emit('focusin', { target: resolverTrigger });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(currentCard?.heading, 'Resolved heading');
  assert.equal(currentCard?.href, null, 'normalized network-path href from resolver must be stripped');
  const callsAfterResolver = resolveCount;
  target.emit('focusout', { target: resolverTrigger });
  target.emit('focusin', { target: resolverTrigger });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(resolveCount, callsAfterResolver, 'resolver result should be cached');

  controller.destroy();
  assert.equal(listeners.size, 0);

  // F10: Rank-4 import span renders data-cite-tier="reference" so its tooltip shows "Reference" (not "Guard").
  const importHtml = renderToStaticMarkup(
    createElement(RecordText, {
      column: 'text',
      value: 'Import 26 U.S.C. 152.',
      citations: [{ start_offset: 7, end_offset: 20, cite: 'us:usc:26:152', atom_kinds: ['import'] }],
    }),
  );
  assert.match(importHtml, /data-cite-tier="reference"/);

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

  // F11: Shared readNavigationSource parses once end-to-end (1 parse standalone, 0 additional parses inside SourceConnections).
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
  let parseCountStandalone = 0;
  let parseCountEndToEndWithSharedSource = 0;
  const rowNoPassage = { section_id: '26-152', refs_json: '[{"id":"a"}]' };
  try {
    JSON.parse = (...args) => { parseCountStandalone++; return origParse(...args); };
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
    JSON.parse = (...args) => { parseCountEndToEndWithSharedSource++; return origParse(...args); };
    const shared = [{ spec: outSpec, ...readNavigationSource(outSpec, rowNoPassage) }];
    inline.indexRecordInlineCitations(rowNoPassage, [{ name: 'section_id' }, { name: 'refs_json' }], shared, recordText);
    renderToStaticMarkup(
      createElement(SourceConnections, {
        table: target,
        catalog: [target],
        row: rowNoPassage,
        joins: [],
        navigation: [outSpec],
        parsedOutgoingOccurrences: shared,
        inlineCitations: [],
        onOpen: () => {},
      }),
    );
  } finally {
    JSON.parse = origParse;
  }
  assert.equal(parseCountStandalone, 1, 'SourceConnections must parse outgoing JSON at most once standalone');
  assert.equal(parseCountEndToEndWithSharedSource, 1, 'Explorer + indexRecordInlineCitations + SourceConnections must parse outgoing JSON exactly once total');
});
