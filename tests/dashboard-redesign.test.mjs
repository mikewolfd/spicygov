import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export * from './lib/dashboard-summaries';
      export { readSearchLocation, searchUrl } from './lib/entity-search';
      export { ProfileView } from './components/profiles/profile-view';
      export { Scores } from './components/profiles/scorecard-results';
    `,
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  external: ['react', 'react/jsx-runtime'],
  write: false,
});

const mod = { exports: {} };
new Function('require', 'module', 'exports', outputFiles[0].text)(
  createRequire(import.meta.url),
  mod,
  mod.exports,
);

const {
  congressGovBillUrl,
  daysBetween,
  formatShortDate,
  computeTenureYears,
  congressYears,
  partyAbbr,
  partyTone,
  readSearchLocation,
  searchUrl,
  ProfileView,
  Scores,
} = mod.exports;

function dataset(id, ...keys) {
  return {
    id,
    label: id,
    published: '2026-12-14',
    metadataState: 'current',
    members: [],
    sources: [],
    connectionNotes: [],
    recordIdentity: { columns: keys, basis: 'declared_main_key', uniqueness: 'unique' },
    columns: keys.map(name => ({ name, type: 'VARCHAR' })),
  };
}

test('dashboard summary date, tenure, party, and Congress.gov helpers work accurately', () => {
  assert.equal(congressGovBillUrl('116-s-693'), 'https://www.congress.gov/bill/116th-congress/senate-bill/693');
  assert.equal(congressGovBillUrl('121-hr-42'), 'https://www.congress.gov/bill/121st-congress/house-bill/42');
  assert.equal(congressGovBillUrl('invalid'), undefined);

  assert.equal(formatShortDate('2019-11-07'), 'Nov 7, 2019');
  assert.equal(daysBetween('2019-03-07', '2019-05-02'), 56);
  assert.equal(daysBetween('2019-05-02', '2019-03-07'), undefined);
  assert.equal(congressYears(119), '2025–2027');

  assert.equal(
    computeTenureYears('2013-01-03', '2031-01-03', true, new Date('2026-12-14T00:00:00Z')),
    13,
  );
  assert.equal(
    computeTenureYears('1995-01-04', '2019-01-03', false, new Date('2026-12-14T00:00:00Z')),
    23,
  );

  assert.equal(partyAbbr('Democrat'), 'D');
  assert.equal(partyAbbr('Republican'), 'R');
  assert.equal(partyAbbr('Independent'), 'I');
  assert.equal(partyTone('Democrat'), 'dem');
  assert.equal(partyTone('Republican'), 'rep');
});

test('searchUrl and readSearchLocation preserve tab and congress only when a dashboard is open', () => {
  const open = '/?table=members&view=profile&bioguide_id=W000817';
  const url = searchUrl('Elizabeth Warren', 'members', open, { tab: 'member_votes', congress: 116 });
  assert.match(url, /tab=member_votes/);
  assert.match(url, /congress=116/);

  const parsed = readSearchLocation(url.slice(url.indexOf('?')));
  assert.deepEqual(parsed, {
    query: 'Elizabeth Warren',
    kind: 'members',
    open,
    tab: 'member_votes',
    congress: 116,
  });

  // Invalid congress or missing open is stripped cleanly
  const noOpen = readSearchLocation('?q=Warren&tab=member_votes&congress=116');
  assert.deepEqual(noOpen, { query: 'Warren', kind: 'all' });
  const badCong = readSearchLocation(`?q=Warren&open=${encodeURIComponent(open)}&congress=999`);
  assert.equal(badCong.congress, undefined);
});

test('MemberDashboard renders accessible Congress ruler, factual attendance note, and non-comparative scorecards', () => {
  const members = dataset('members', 'bioguide_id');
  const bills = dataset('congress_bills', 'bill_id');
  const votes = dataset('roll_call_votes', 'vote_id');
  const comms = dataset('committees', 'system_code');
  const scoreLinks = dataset('scorecard_member_links', 'scorecard_id', 'publisher_member_key');
  const collection = { tables: [members, bills, votes, comms, scoreLinks], joins: [] };

  const row = {
    bioguide_id: 'W000817',
    name_official_full: 'Elizabeth Warren',
    roster: 'current',
    current_term_type: 'sen',
    current_term_state: 'MA',
    current_term_party: 'Democrat',
    first_term_start: '2013-01-03',
    last_term_end: '2031-01-03',
  };

  const dashboardSummary = {
    kind: 'members',
    data: {
      counts: { bills: 484, enacted: 5, cosponsored: 1200, amendments: 42, votes: 4043, scorecards: 1 },
      congresses: [
        { n: 116, b: 89, en: 1, y: 162, na: 206, nv: 352, o: 0 },
        { n: 119, b: 25, en: 0, y: 200, na: 220, nv: 10, o: 0 },
      ],
      terms: [],
      areas: [['Finance and Financial Sector', 94]],
      bills: [
        { id: '116-s-693', c: 116, t: 'National POW/MIA Flag Act', d: '2019-03-07', l: 'Became Public Law No: 116-69.', law: true },
      ],
      votes: [
        { id: '119-senate-1-600', c: 119, ch: 'Senate', s: '1', rn: '600', d: '2025-12-10', t: 'On the Nomination', res: 'Confirmed', p: 'Nay', pn: 'nay', y: 53, n: 45 },
      ],
      committees: {
        '119': [{ id: 'ssbk00', n: 'Committee on Banking, Housing, and Urban Affairs', r: 'Ranking Member' }],
      },
    },
    publishers: {
      'afl-cio': { id: 'afl_cio', name: 'AFL-CIO', url: 'https://aflcio.org/scorecard' },
    },
  };

  const scoreData = {
    kind: 'members',
    id: 'W000817',
    stale: [],
    rows: [
      {
        scorecard_id: 'afl:118',
        publisher_member_key: 'W000817',
        publisher: 'AFL-CIO',
        edition: '2024 Legislative Scorecard',
        congress: 118,
        basis: 'Congress stated by publisher',
        ratings: [
          { metric_id: 'annual', name: '2024 Score', primary: true, period: '2024', unit: '%', value: '100', status: null, rank: null },
          { metric_id: 'life', name: 'Lifetime Score', primary: false, period: 'lifetime', unit: '%', value: '98', status: null, rank: null },
        ],
      },
    ],
  };

  const sections = [
    { id: 'congress_bills', label: 'Sponsored bills', table: bills, filters: [] },
    { id: 'member_votes', label: 'Votes', table: dataset('member_votes', 'vote_id'), filters: [] },
    { id: 'scorecard_member_links', label: 'Scorecards', table: scoreLinks, filters: [] },
  ];

  const html = renderToStaticMarkup(
    createElement(
      Scores.Provider,
      { value: scoreData },
      createElement(ProfileView, {
        collection,
        table: members,
        row,
        lookup: { status: 'found' },
        route: { kind: 'profile', id: 'members', filters: [{ column: 'bioguide_id', value: 'W000817' }], href: '/?table=members&view=profile&bioguide_id=W000817' },
        sections,
        dashboardSummary,
        hideToolbar: true,
        progress: 0,
        busy: false,
        error: '',
        onRetry: () => {},
        onContinue: () => {},
        onStop: () => {},
        onNavigate: () => {},
        onSelect: () => {},
        onNext: () => {},
        onPrevious: () => {},
        onStopSection: () => {},
        onRetrySection: () => {},
      }),
    ),
  );

  assert.match(html, /Elizabeth Warren/);
  assert.match(html, /Recorded votes/);
  assert.doesNotMatch(html, /Votes cast/);
  assert.match(html, /Attendance note:.*116th Congress \(352 of 720 recorded votes, 49%\)/);
  assert.match(html, /National POW\/MIA Flag Act/);
  assert.match(html, /Became law/);
  assert.match(html, /Finance and Financial Sector/);
  assert.match(html, /AFL-CIO/);
  assert.match(html, /https:\/\/aflcio\.org\/scorecard/);
  assert.match(html, /should not be compared across groups/);
});

test('BillDashboard renders CRS summary, Congress.gov link, elapsed-day progress track, and party split', () => {
  const bills = dataset('congress_bills', 'bill_id');
  const members = dataset('members', 'bioguide_id');
  const comms = dataset('committees', 'system_code');
  const collection = { tables: [bills, members, comms], joins: [] };

  const row = {
    bill_id: '116-s-693',
    title: 'National POW/MIA Flag Act',
    origin_chamber: 'Senate',
    policy_area: 'Armed Forces and National Security',
    introduced_date: '2019-03-07',
    sponsor_full_name: 'Elizabeth Warren',
    sponsor_bioguide_id: 'W000817',
  };

  const dashboardSummary = {
    kind: 'congress_bills',
    data: {
      counts: { actions: 22, distinctActions: 19, cosponsors: 48, withdrawn: 0, committees: 2, versions: 4, votes: 0, amendments: 0 },
      law: '116-69',
      stages: [
        ['Introduced', '2019-03-07'],
        ['Passed Senate', '2019-05-02'],
        ['Passed House', '2019-10-22'],
        ['Became law', '2019-11-07'],
      ],
      summary: { t: 'Requires the POW/MIA flag to be displayed whenever the U.S. flag is displayed.', d: '2019-11-07', desc: 'Public Law' },
      actions: [['2019-11-07', 'Became Public Law No: 116-69.']],
      parties: [['D', 27], ['R', 20], ['I', 1]],
      cosponsors: [['C001095', 'Tom Cotton', 'R', 'AR', '2019-03-07']],
      committees: [['ssju00', 'Senate Judiciary Committee', 'Senate', false]],
      versions: [['Enrolled Bill', '2019-10-22', 'enr']],
    },
  };

  const html = renderToStaticMarkup(
    createElement(ProfileView, {
      collection,
      table: bills,
      row,
      lookup: { status: 'found' },
      route: { kind: 'profile', id: 'congress_bills', filters: [{ column: 'bill_id', value: '116-s-693' }], href: '/?table=congress_bills&view=profile&bill_id=116-s-693' },
      sections: [],
      dashboardSummary,
      hideToolbar: true,
      progress: 0,
      busy: false,
      error: '',
      onRetry: () => {},
      onContinue: () => {},
      onStop: () => {},
      onNavigate: () => {},
      onSelect: () => {},
      onNext: () => {},
      onPrevious: () => {},
      onStopSection: () => {},
      onRetrySection: () => {},
    }),
  );

  assert.match(html, /Public Law 116-69/);
  assert.match(html, /https:\/\/www\.congress\.gov\/bill\/116th-congress\/senate-bill\/693/);
  assert.match(html, /Official CRS summary/);
  assert.match(html, /Requires the POW\/MIA flag/);
  assert.match(html, /56d/);
  assert.match(html, /19 distinct actions across 22 published records/);
  assert.match(html, /Tom Cotton/);
  assert.match(html, /R-AR/);
});

test('CommitteeDashboard renders leadership cards, party-state roster badges, and separates historical subcommittees', () => {
  const comms = dataset('committees', 'system_code');
  const members = dataset('members', 'bioguide_id');
  const bills = dataset('congress_bills', 'bill_id');
  const collection = { tables: [comms, members, bills], joins: [] };

  const row = {
    system_code: 'ssbk00',
    chamber: 'Senate',
    name: 'Committee on Banking, Housing, and Urban Affairs',
    committee_type: 'Standing',
    is_current: true,
    is_subcommittee: false,
  };

  const dashboardSummary = {
    kind: 'committees',
    data: {
      counts: { members: 2, subcommittees: 2, referrals: 13522 },
      rosterCongress: 119,
      updated: '2025-01-03',
      leaders: [
        { id: 'S001184', n: 'Tim Scott', p: 'Republican', st: 'SC', r: 'Chair' },
        { id: 'W000817', n: 'Elizabeth Warren', p: 'Democrat', st: 'MA', r: 'Ranking Member' },
      ],
      members: [
        { id: 'S001184', n: 'Tim Scott', p: 'Republican', st: 'SC', r: 'Chair' },
        { id: 'W000817', n: 'Elizabeth Warren', p: 'Democrat', st: 'MA', r: 'Ranking Member' },
      ],
      parties: [['Republican', 1], ['Democrat', 1]],
      subcommittees: [
        { id: 'ssbk09', n: 'Housing, Transportation, and Community Development', cur: true },
        { id: 'ssbk02', n: 'Legacy Subcommittee', cur: false },
      ],
      referrals: [
        { id: '119-s-100', c: 119, t: 'Housing Supply Act', d: '2025-02-01', sp: 'Tim Scott' },
      ],
    },
  };

  const html = renderToStaticMarkup(
    createElement(ProfileView, {
      collection,
      table: comms,
      row,
      lookup: { status: 'found' },
      route: { kind: 'profile', id: 'committees', filters: [{ column: 'system_code', value: 'ssbk00' }], href: '/?table=committees&view=profile&system_code=ssbk00' },
      sections: [],
      dashboardSummary,
      hideToolbar: true,
      progress: 0,
      busy: false,
      error: '',
      onRetry: () => {},
      onContinue: () => {},
      onStop: () => {},
      onNavigate: () => {},
      onSelect: () => {},
      onNext: () => {},
      onPrevious: () => {},
      onStopSection: () => {},
      onRetrySection: () => {},
    }),
  );

  assert.match(html, /Tim Scott/);
  assert.match(html, /R-SC/);
  assert.match(html, /D-MA/);
  assert.match(html, /Roster updated Jan 3, 2025/);
  assert.match(html, /Historical subcommittees \(1\)/);
  assert.match(html, /Housing Supply Act/);
});
