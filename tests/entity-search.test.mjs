import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

async function loadModule(entryPoint) {
  const { outputFiles } = await build({
    entryPoints: [entryPoint],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
}

const search = await loadModule('lib/entity-search.ts');
const loader = await loadModule('lib/search-loader.ts');
const { readCongressTable } = await loadModule('lib/congress-topics.ts');

const specById = id => search.directories.find(d => d.id === id);

test('members directory formats places, omits Scorecards for 1800s members, and strips honorifics', () => {
  const entries = search.buildDirectoryEntries(specById('members'), [
    {
      bioguide_id: 'W000167', name_first: 'Lott', name_last: 'Warren', name_official_full: null,
      current_term_type: 'rep', current_term_state: 'GA', current_term_party: 'Whig',
      current_term_district: '-1', first_term_start: '1839-12-02', last_term_end: '1843-03-03', roster: 'historical',
    },
    {
      bioguide_id: 'W000817', name_first: 'Elizabeth', name_last: 'Warren', name_official_full: 'Elizabeth Warren',
      current_term_type: 'sen', current_term_state: 'MA', current_term_party: 'Democrat',
      current_term_district: null, first_term_start: '2013-01-03', last_term_end: '2031-01-03', roster: 'current',
    },
    {
      bioguide_id: 'T000467', name_first: 'Glenn', name_last: 'Thompson', name_official_full: 'Glenn Thompson',
      name_nickname: 'GT', current_term_type: 'rep', current_term_state: 'PA', current_term_party: 'Republican',
      current_term_district: '15', first_term_start: '2009-01-06', last_term_end: '2027-01-03', roster: 'current',
    },
    {
      bioguide_id: 'D000001', name_first: 'Moses', name_last: 'Armstrong',
      current_term_type: 'rep', current_term_state: 'DK', current_term_party: 'Democrat',
      current_term_district: null, first_term_start: '1871-03-04', last_term_end: null, roster: 'historical',
    },
    {
      bioguide_id: 'A000001', name_first: 'Test', name_last: 'Atlarge',
      current_term_type: 'rep', current_term_state: 'WY', current_term_party: 'Republican',
      current_term_district: '0', first_term_start: '2023-01-03', last_term_end: '2027-01-03', roster: 'current',
    },
  ]);

  const warren = search.searchKindEntries('members', entries, 'Sen. Elizabeth Warren');
  assert.equal(warren.total, 1);
  assert.equal(warren.matches[0].id, 'W000817');
  assert.equal(warren.matches[0].badge, 'Serving now');
  assert.equal(warren.matches[0].byline, 'Senator · Massachusetts · Democrat · 2013–present');
  assert(warren.matches[0].sections.includes('Scorecards'));

  const allWarrens = search.searchKindEntries('members', entries, 'warren');
  assert.equal(allWarrens.matches[1].id, 'W000167');
  assert.equal(allWarrens.matches[1].byline, 'Former representative · Georgia · Whig · 1839–1843');
  assert(!allWarrens.matches[1].sections.includes('Scorecards'));

  // Historical territory and missing end date never render raw code or dangling en-dash.
  const dakota = entries.find(e => e.id === 'D000001');
  assert.equal(dakota.byline, 'Former representative · Dakota Territory · Democrat · 1871');

  // Honorific + nickname works.
  assert.equal(search.searchKindEntries('members', entries, 'Rep. GT Thompson').matches[0].id, 'T000467');
  assert.equal(entries.find(e => e.id === 'A000001').byline, 'Representative · Wyoming, at-large · Republican · 2023–present');
});

test('committees, scorecards, multi-snapshot judges, and lobbying directories keep unique keys', () => {
  const committees = search.buildDirectoryEntries(specById('committees'), [
    { system_code: 'hsag00', chamber: 'House', name: 'Agriculture Committee', committee_type: 'Standing', parent_name: null, is_subcommittee: false, is_current: true },
  ]);
  assert.equal(search.searchKindEntries('committees', committees, 'House Agriculture').matches[0].id, 'hsag00');

  const publishers = search.buildDirectoryEntries(specById('scorecard_publishers'), [
    { publisher_id: 'afl_cio', name: 'AFL-CIO', abbreviation: null, aliases: ['American Federation of Labor'] },
  ]);
  assert.deepEqual(publishers[0].sections, ['Scorecards by Congress']);

  // Two snapshots containing the same judge NID must produce distinct Entry keys.
  const judges = search.buildDirectoryEntries(specById('fjc_judges'), [
    { snapshot_id: 'sha256:snap1', nid: '1391841', first_name: 'John', middle_name_raw: 'Glover', last_name: 'Roberts', suffix_raw: '', birth_year_raw: '1955', death_year_raw: '' },
    { snapshot_id: 'sha256:snap2', nid: '1391841', first_name: 'John', middle_name_raw: 'Glover', last_name: 'Roberts', suffix_raw: '', birth_year_raw: '1955', death_year_raw: '' },
  ]);
  assert.notEqual(judges[0].key, judges[1].key);
  assert.equal(judges[0].key, 'fjc_judges:sha256:snap1:1391841');
  assert.equal(judges[1].key, 'fjc_judges:sha256:snap2:1391841');

  const lobbying = search.buildDirectoryEntries(specById('lobbying_registrants'), [
    { registrant_id: '12744', name: 'DUKE ENERGY CORPORATION', city: 'Washington', state: 'DC' },
  ]);
  assert.equal(lobbying[0].id, 'Registrant 12744');
  assert.deepEqual(lobbying[0].sections, ['Clients', 'Filings', 'Quarterly profiles']);
});

test('parseIdentifier handles bills with/without parentheses, spelled resolutions, noon rollover, and spicy_docs_citations IDs', () => {
  // Noon EST = 17:00 UTC on Jan 3 of an odd year.
  assert.equal(search.congressOn(new Date('2025-01-03T16:59:00Z')), 118);
  assert.equal(search.congressOn(new Date('2025-01-03T17:00:00Z')), 119);
  assert.equal(search.congressOn(new Date('2027-01-03T16:59:00Z')), 119);
  assert.equal(search.congressOn(new Date('2027-01-03T17:00:00Z')), 120);

  const opts = { now: new Date('2026-12-13T12:00:00Z'), latestCongress: 119 };

  // Previously broken space-separated bill + Congress regressions.
  assert.equal(search.parseIdentifier('S. 5 118th', opts)?.billId, '118-s-5');
  assert.equal(search.parseIdentifier('H.R. 1 119th Congress', opts)?.billId, '119-hr-1');
  assert.equal(search.parseIdentifier('hr 8467 118', opts)?.billId, '118-hr-8467');
  assert.equal(search.parseIdentifier('hr 1 118', opts)?.billId, '118-hr-1');
  assert.equal(search.parseIdentifier('118th Congress, H.R. 1', opts)?.billId, '118-hr-1');
  assert.equal(search.parseIdentifier('S. 5 (118th Congress)', opts)?.billId, '118-s-5');
  assert.equal(search.parseIdentifier('118-hr-8467', opts)?.billId, '118-hr-8467');
  assert.equal(search.parseIdentifier('House Resolution 509', opts)?.billId, '119-hres-509');
  assert.equal(search.parseIdentifier('Senate Joint Resolution 12 (118th)', opts)?.billId, '118-sjres-12');

  // latestCongress prevents clock rollover past published data.
  assert.equal(
    search.parseIdentifier('H.R. 1', { now: new Date('2027-01-04T00:00:00Z'), latestCongress: 119 })?.billId,
    '119-hr-1',
  );

  // Reject invalid / zero / 6-digit / non-bill lookalikes.
  for (const bad of ['H.R. 123456', 'hr 0', '118-hr-0', 'bills 1', 'resolutions 12', 's3', 'H.R. 1 (999th)', 'drinking water']) {
    assert.equal(search.parseIdentifier(bad, opts), undefined, `expected undefined for ${bad}`);
  }

  // Bioguide & live committee codes (including non-prefix codes via committeeCodes set).
  assert.deepEqual(search.parseIdentifier('e000295', opts), { kind: 'member', bioguideId: 'E000295' });
  assert.deepEqual(search.parseIdentifier('jcse00', opts), { kind: 'committee', systemCode: 'jcse00' });
  assert.deepEqual(
    search.parseIdentifier('n79043125', { ...opts, committeeCodes: new Set(['n79043125']) }),
    { kind: 'committee', systemCode: 'n79043125' },
  );

  // spicy_docs_citations identifiers.
  assert.deepEqual(search.parseIdentifier('EPA-HQ-OW-2017-0300', opts), { kind: 'docket', docketId: 'EPA-HQ-OW-2017-0300' });
  assert.deepEqual(search.parseIdentifier('GAO-24-106123', opts), { kind: 'gao_report', reportId: 'GAO-24-106123' });
  assert.deepEqual(search.parseIdentifier('RCED-98-123', opts), { kind: 'gao_report', reportId: 'RCED-98-123' });
  assert.deepEqual(search.parseIdentifier('2040-AF15', opts), { kind: 'rin', rin: '2040-AF15' });
  assert.deepEqual(search.parseIdentifier('2024-08523', opts), { kind: 'fr_document', documentNumber: '2024-08523' });
  assert.deepEqual(search.parseIdentifier('R43895', opts), { kind: 'crs_report', reportId: 'R43895' });
  assert.deepEqual(search.parseIdentifier('LSB10123', opts), { kind: 'crs_report', reportId: 'LSB10123' });
  const fr = search.parseIdentifier('89 FR 31962', opts);
  assert.equal(fr?.kind, 'fr_citation');
  assert.equal(fr?.citation, '89 FR 31962');
  assert.equal(fr?.url, 'https://www.govinfo.gov/link/fr/89/31962?link-type=pdf');
});

test('dashboardHref and keyHref refuse unavailable or incompatible tables instead of fabricating URLs', () => {
  const validTable = {
    id: 'members', label: 'Legislators', rows: 1, published: '2026-12-12',
    columns: [{ name: 'bioguide_id', type: 'VARCHAR' }],
    members: [{ url: 'https://data.spicygov.ai/m.parquet', rows: 1, byteSize: 100 }],
    metadataState: 'current',
    recordIdentity: { basis: 'declared_main_key', columns: ['bioguide_id'] },
  };
  assert.equal(
    search.keyHref(validTable, 'bioguide_id', 'W000817'),
    '/?table=members&where=%5B%7B%22column%22%3A%22bioguide_id%22%2C%22value%22%3A%22W000817%22%7D%5D&view=profile',
  );
  assert.equal(search.dashboardHref(validTable, { bioguide_id: 'W000817' }), search.keyHref(validTable, 'bioguide_id', 'W000817'));
  assert.equal(search.keyHref({ ...validTable, recordsAvailable: false }, 'bioguide_id', 'W000817'), undefined);
  assert.equal(search.keyHref({ ...validTable, metadataState: 'incompatible' }, 'bioguide_id', 'W000817'), undefined);
  assert.equal(search.dashboardHref(undefined, { bioguide_id: 'W000817' }), undefined);
});

test('readSearchLocation and searchUrl round-trip and sanitize invalid kinds', () => {
  assert.deepEqual(search.readSearchLocation('?q=warren&kind=members'), { query: 'warren', kind: 'members' });
  assert.deepEqual(search.readSearchLocation('?q=warren&kind=bogus'), { query: 'warren', kind: 'all' });
  assert.equal(search.searchUrl('warren', 'members'), '/search/?q=warren&kind=members');
  assert.equal(search.searchUrl('warren', 'all'), '/search/?q=warren');
  assert.equal(search.searchUrl('   ', 'members'), '/search/');
});

test('highlightParts prefers longer matches, keeps combining marks, and treats HTML as plain text', () => {
  // Longer token ("agriculture") must not be shadowed by shorter prefix ("ag").
  assert.deepEqual(search.highlightParts('House Agriculture Committee', 'ag agriculture'), [
    { text: 'House ', match: false },
    { text: 'Agriculture', match: true },
    { text: ' Committee', match: false },
  ]);
  // NFD combining accent stays inside the matched segment.
  assert.deepEqual(search.highlightParts('Jose\u0301 Serrano', 'jose'), [
    { text: 'Jose\u0301', match: true },
    { text: ' Serrano', match: false },
  ]);
  // Markup characters remain literal text segments.
  const htmlParts = search.highlightParts('<script>Warren</script>', 'warren');
  assert.equal(htmlParts.map(p => p.text).join(''), '<script>Warren</script>');
  assert.deepEqual(htmlParts.filter(p => p.match), [{ text: 'Warren', match: true }]);
});

test('search-loader enforces row cap before reading, checks required columns, reuses bindings, and evicts failures', async () => {
  loader.clearSearchCache();
  const spec = specById('scorecard_publishers');
  const baseTable = {
    id: 'scorecard_publishers', label: 'Scorecard publishers', rows: 1, published: '2026-12-12',
    artifactDigest: 'sha256:aaa',
    columns: [{ name: 'publisher_id', type: 'VARCHAR' }, { name: 'name', type: 'VARCHAR' }],
    members: [{ url: 'https://data.spicygov.ai/p.parquet', rows: 1, byteSize: 100, sha256: 'sha256:111' }],
    metadataState: 'current',
  };

  // Row cap fails BEFORE readBatches is ever invoked.
  let readCalls = 0;
  const fakeRead = async (_t, _cols, _max, onBatch) => {
    readCalls++;
    await onBatch([{ publisher_id: 'afl_cio', name: 'AFL-CIO' }]);
    return { rows: 1, complete: true };
  };
  await assert.rejects(
    loader.fetchDirectory(spec, { ...baseTable, rows: loader.MAX_DIRECTORY_ROWS + 1 }, fakeRead),
    /exceeds the browser search limit/,
  );
  assert.equal(readCalls, 0);

  // Unavailable table or missing required column rejects before reading.
  await assert.rejects(loader.fetchDirectory(spec, { ...baseTable, recordsAvailable: false }, fakeRead), /unavailable/);
  await assert.rejects(loader.fetchDirectory(spec, { ...baseTable, columns: [{ name: 'publisher_id', type: 'VARCHAR' }] }, fakeRead), /missing required fields/);
  assert.equal(readCalls, 0);

  // Cache reuses identical subjectBinding + metadataState, and invalidates when metadataState changes.
  const first = await loader.loadDirectoryEntries(spec, baseTable, fakeRead);
  const second = await loader.loadDirectoryEntries(spec, baseTable, fakeRead);
  assert.equal(first, second);
  assert.equal(readCalls, 1);

  await loader.loadDirectoryEntries(spec, { ...baseTable, metadataState: 'older-publication' }, fakeRead);
  assert.equal(readCalls, 2);

  // Failed promise is evicted so a subsequent retry can succeed.
  loader.clearSearchCache();
  let failOnce = true;
  const flakyRead = async (_t, _cols, _max, onBatch) => {
    if (failOnce) {
      failOnce = false;
      throw new Error('transient network error');
    }
    await onBatch([{ publisher_id: 'afp', name: 'Americans for Prosperity' }]);
    return { rows: 1, complete: true };
  };
  await assert.rejects(loader.loadDirectoryEntries(spec, baseTable, flakyRead), /transient network error/);
  const recovered = await loader.loadDirectoryEntries(spec, baseTable, flakyRead);
  assert.equal(recovered[0].id, 'afp');
});

test('bill title entries load from the verified shipped Congress topic asset and rank matching titles', async () => {
  const localAsset = async url => new Response(await readFile(new URL('../public' + url, import.meta.url)));
  const bills = await readCongressTable('legislative_subjects', localAsset);
  const entries = search.buildBillEntries(bills);
  assert.equal(entries.length, bills.length);
  const hits = search.searchKindEntries('congress_bills', entries, 'Lower Energy Costs');
  assert.equal(hits.matches[0].id, '118-hr-1');
  assert.equal(hits.matches[0].byline, 'H.R. 1 · 118th Congress');
});

test('inline dashboard URLs validate open profile/collection links and advanceTrail unwinds cycles', () => {
  const warrenHref = '/?table=members&where=%5B%7B%22column%22%3A%22bioguide_id%22%2C%22value%22%3A%22W000817%22%7D%5D&view=profile';
  const billHref = '/?table=congress_bills&where=%5B%7B%22column%22%3A%22bill_id%22%2C%22value%22%3A%22119-s-1234%22%7D%5D&view=profile';
  const collectionHref = '/?table=fec_candidate_history&where=%5B%7B%22column%22%3A%22candidate_id%22%2C%22value%22%3A%22S2MA00170%22%7D%5D&view=collection';
  const explorerHref = '/?table=members&view=records&detail=1';

  assert.equal(search.isProfileOrCollectionHref(warrenHref), true);
  assert.equal(search.isProfileOrCollectionHref(collectionHref), true);
  assert.equal(search.isProfileOrCollectionHref(explorerHref), false);
  assert.equal(search.isProfileOrCollectionHref('https://evil.example/?view=profile'), false);
  assert.equal(search.isProfileOrCollectionHref('javascript:alert(1)'), false);

  // Round-trip split view URL with query, kind, and open profile.
  const splitUrl = search.searchUrl('warren', 'members', warrenHref);
  assert(splitUrl.startsWith('/search/?'));
  const parsedSplit = search.readSearchLocation(splitUrl.slice('/search/'.length));
  assert.deepEqual(parsedSplit, { query: 'warren', kind: 'members', open: warrenHref });

  // Direct dashboard URL without query preserves open and omits kind.
  const soloUrl = search.searchUrl('', 'members', collectionHref);
  const parsedSolo = search.readSearchLocation(soloUrl.slice('/search/'.length));
  assert.deepEqual(parsedSolo, { query: '', kind: 'all', open: collectionHref });

  // Non-profile open parameters are rejected safely.
  assert.equal(search.searchUrl('warren', 'all', explorerHref), '/search/?q=warren');
  assert.deepEqual(
    search.readSearchLocation(`?q=warren&open=${encodeURIComponent(explorerHref)}`),
    { query: 'warren', kind: 'all' },
  );

  // Breadcrumb drilldown appends and unwinds cycles back to earlier crumbs.
  const t1 = search.advanceTrail([], { href: warrenHref, label: 'Elizabeth Warren' }, billHref);
  assert.deepEqual(t1, [{ href: warrenHref, label: 'Elizabeth Warren' }]);
  const t2 = search.advanceTrail(t1, { href: billHref, label: 'Ultra-Millionaire Tax Act' }, collectionHref);
  assert.deepEqual(t2, [
    { href: warrenHref, label: 'Elizabeth Warren' },
    { href: billHref, label: 'Ultra-Millionaire Tax Act' },
  ]);
  // Navigating back to Warren unwinds the trail to empty instead of looping.
  assert.deepEqual(search.advanceTrail(t2, { href: collectionHref, label: 'S2MA00170' }, warrenHref), []);
  // Clicking the current dashboard does not mutate the trail.
  assert.deepEqual(search.advanceTrail(t1, { href: billHref, label: 'Ultra-Millionaire Tax Act' }, billHref), t1);
});

test('a surname query ranks sitting members above historical first-name matches', () => {
  const member = (bioguide_id, name_first, name_last, roster, first_term_start, last_term_end) => ({
    bioguide_id, name_first, name_last, name_official_full: null, roster,
    current_term_type: roster === 'current' ? 'sen' : 'rep', current_term_state: 'MA', current_term_party: 'Democrat',
    current_term_district: null, first_term_start, last_term_end,
  });
  const entries = search.buildDirectoryEntries(search.directories.find(d => d.id === 'members'), [
    member('A000287', 'Warren', 'Arnold', 'historical', '1887-03-04', '1891-03-03'),
    member('W000165', 'Lindsay', 'Warren', 'historical', '1925-03-04', '1940-10-31'),
    member('D000626', 'Warren', 'Davidson', 'current', '2016-06-09', '2027-01-03'),
    member('W000817', 'Elizabeth', 'Warren', 'current', '2013-01-03', '2031-01-03'),
  ]);
  const names = search.searchKindEntries('members', entries, 'warren').matches.map(entry => entry.name);
  assert.deepEqual(names, ['Elizabeth Warren', 'Warren Davidson', 'Lindsay Warren', 'Warren Arnold']);
});

test('directory display cleans registrant cities and tells twin subcommittees apart', () => {
  const [firm, mixed] = search.buildDirectoryEntries(search.directories.find(d => d.id === 'lobbying_registrants'), [
    { registrant_id: '1', name: 'A FIRM', city: 'CAMP SPRINGS,', state: 'MD' },
    { registrant_id: '2', name: 'B FIRM', city: 'McLean', state: 'VA' },
  ]);
  assert.equal(firm.byline, 'Lobbying registrant · Camp Springs, MD');
  assert.equal(mixed.byline, 'Lobbying registrant · McLean, VA');
  const sub = chamber => ({
    system_code: chamber === 'House' ? 'hsap01' : 'ssap01', chamber, name: 'Defense Subcommittee',
    committee_type: 'Standing', parent_name: 'Appropriations Committee', is_subcommittee: true, is_current: true,
  });
  const twins = search.buildDirectoryEntries(search.directories.find(d => d.id === 'committees'), [sub('House'), sub('Senate')]);
  assert.deepEqual(twins.map(entry => entry.name), ['House Defense Subcommittee', 'Senate Defense Subcommittee']);
});
