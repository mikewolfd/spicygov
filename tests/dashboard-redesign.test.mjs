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
      export { metricName, ratingValue } from './lib/scorecard-results';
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
  metricName,
  ratingValue,
  stripLeadingTitle,
  stripPartyState,
  versionLabel,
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

function baseProps() {
  const noop = () => {};
  return {
    lookup: { status: 'found' }, hideToolbar: true, progress: 0, busy: false, error: '',
    onRetry: noop, onContinue: noop, onStop: noop, onNavigate: noop, onSelect: noop,
    onNext: noop, onPrevious: noop, onStopSection: noop, onRetrySection: noop,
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
      counts: { bills: 484, enacted: 5, cosponsored: 1200, amendments: 42, votes: 4043, scorecards: 3 },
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
      {
        scorecard_id: 'cpac:116',
        publisher_member_key: 'W000817',
        publisher: 'CPAC',
        edition: '2019 Ratings',
        congress: 116,
        basis: 'Congress stated by publisher',
        ratings: [
          { metric_id: 'r', name: 'acuRatings.rating', primary: true, period: null, unit: '%', value: '5.2631578947368425', status: null, rank: null },
          { metric_id: 'l', name: 'acuLifetimeRatings.acuVotes', primary: false, period: 'lifetime', unit: '%', value: '14%', status: null, rank: null },
        ],
      },
    ],
  };

  const sections = [
    { id: 'congress_bills', label: 'Sponsored bills', table: bills, filters: [] },
    { id: 'member_votes', label: 'Votes', table: dataset('member_votes', 'vote_id'), filters: [] },
    { id: 'scorecard_member_links', label: 'Scorecards', table: scoreLinks, filters: [] },
  ];

  const renderMember = extra => renderToStaticMarkup(
    createElement(
      Scores.Provider,
      { value: scoreData },
      createElement(ProfileView, {
        ...extra,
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
  const html = renderMember();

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

  // Raw publisher keys and computed floats read as labels and rounded figures.
  assert.match(html, /ACU Rating/);
  assert.match(html, /ACU Lifetime Votes/);
  assert.match(html, />5\.3%</);
  assert.match(html, />14%</);
  assert.doesNotMatch(html, /acuRatings|acuVotes|5\.26|%\s*%/);

  // The verified rows (2), not the summary's count (3), are the one scorecard figure.
  assert.match(html, /2 verified ratings/);
  assert.match(html, /<span class="dr-fig-val">2<\/span><span class="dr-fig-label">Advocacy scorecards/);
  assert.match(html, /<span>Scorecards<\/span><span class="dr-tab-n">2<\/span>/);
  assert.doesNotMatch(html, /scorecard editions?\b/);

  // Narrow-screen rows list Congresses newest first; unfiltered browse buttons carry no scope suffix.
  const rows = html.slice(html.indexOf('dr-cong-rows'), html.indexOf('dr-ruler-scroll'));
  assert.ok(rows.indexOf('119th') > 0 && rows.indexOf('119th') < rows.indexOf('116th'));
  assert.match(rows, /25–27/);
  assert.match(html, /Browse all 484 sponsored bills</);

  const filtered = renderMember({ selectedCongress: 116, onSelectCongress: () => {} });
  assert.match(filtered, /Browse all 484 sponsored bills \(all Congresses\)/);
  assert.match(filtered, /Browse all 4,043 recorded votes \(all Congresses\)/);
  assert.match(filtered, /Showing 1 verified rating from the 116th Congress/);
});

test('Record by Congress folds a long career to the newest eight rows', () => {
  const congresses = Array.from({ length: 11 }, (_, i) => ({ n: 109 + i, b: i, en: 0, y: 10, na: 5, nv: 1, o: 0 }));
  const html = renderToStaticMarkup(
    createElement(ProfileView, {
      ...baseProps(),
      collection: { tables: [dataset('members', 'bioguide_id')], joins: [] },
      table: dataset('members', 'bioguide_id'),
      row: { bioguide_id: 'X000001', name_official_full: 'Long Career', roster: 'current' },
      route: { kind: 'profile', id: 'members', filters: [{ column: 'bioguide_id', value: 'X000001' }], href: '/?table=members&view=profile&bioguide_id=X000001' },
      sections: [],
      dashboardSummary: {
        kind: 'members',
        data: { counts: { bills: 55, enacted: 0, cosponsored: 0, amendments: 0, votes: 176, scorecards: 0 }, congresses, terms: [], areas: [], bills: [], votes: [], committees: {} },
        publishers: {},
      },
    }),
  );
  const rows = html.slice(html.indexOf('dr-cong-rows'), html.indexOf('dr-ruler-scroll'));
  assert.equal(rows.match(/dr-cong-row[ "]/g).length, 8);
  assert.match(rows, /119th/);
  assert.doesNotMatch(rows, /111th/);
  assert.match(rows, /Show all 11 Congresses/);
  // The desktop chart still carries every Congress.
  assert.equal(html.match(/dr-cong-col[ "]/g).length, 11);
});

test('rating values never double a percent sign and round only computed floats', () => {
  assert.equal(ratingValue('5.2631578947368425', '%'), '5.3%');
  assert.equal(ratingValue('5.2631578947368425', null), '5.3');
  assert.equal(ratingValue('99.96', '%'), '99.96%');
  assert.equal(ratingValue('99.999', '%'), '100%');
  assert.equal(ratingValue('13.33', '%'), '13.33%');
  assert.equal(ratingValue('100', 'percent'), '100%');
  assert.equal(ratingValue('14%', '%'), '14%');
  assert.equal(ratingValue('14 %', '%'), '14%');
  assert.equal(ratingValue('14%', null), '14%');
  assert.equal(ratingValue('-2.5', 'points'), '-2.5 points');
  assert.equal(ratingValue('A+', 'grade'), 'A+');
  assert.equal(ratingValue('N/A', '%'), 'N/A');
});

test('metricName rewrites only raw dotted publisher keys', () => {
  assert.equal(metricName('acuRatings.rating'), 'ACU Rating');
  assert.equal(metricName('acuLifetimeRatings.acuVotes'), 'ACU Lifetime Votes');
  assert.equal(metricName('2024 Score'), '2024 Score');
  assert.equal(metricName('Lifetime Score'), 'Lifetime Score');
  assert.equal(metricName('U.S. Chamber rating'), 'U.S. Chamber rating');
  assert.equal(metricName(null), '');
});

test('bill text helpers strip a glued title and a repeated party-state, and name raw version slugs', () => {
  const title = 'National POW/MIA Flag Act';
  assert.equal(stripLeadingTitle(`${title} The bill changes the days.`, title), 'The bill changes the days.');
  assert.equal(stripLeadingTitle(`${title}: The bill changes the days.`, title), `${title}: The bill changes the days.`);
  assert.equal(stripLeadingTitle(`${title}. The bill changes the days.`, title), `${title}. The bill changes the days.`);
  assert.equal(stripLeadingTitle(`${title}s are amended.`, title), `${title}s are amended.`);
  assert.equal(stripLeadingTitle(title, title), title);
  assert.equal(stripLeadingTitle('The bill changes the days.', ''), 'The bill changes the days.');

  assert.equal(stripPartyState('Sen. Rounds, Mike [R-SD]'), 'Sen. Rounds, Mike');
  assert.equal(stripPartyState('Rep. Ocasio-Cortez, Alexandria [D-NY-14]'), 'Rep. Ocasio-Cortez, Alexandria');
  assert.equal(stripPartyState('Tom Cotton'), 'Tom Cotton');

  assert.equal(versionLabel('Enrolled Bill', 'enr'), 'Enrolled Bill');
  assert.equal(versionLabel('enr', 'enr'), 'Enrolled Bill');
  assert.equal(versionLabel('', 'is'), 'Introduced in Senate');
  assert.equal(versionLabel('reported_in_senate', ''), 'Reported in senate');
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
      summary: { t: 'National POW/MIA Flag Act Requires the POW/MIA flag to be displayed whenever the U.S. flag is displayed.', d: '2019-11-07', desc: 'Public Law' },
      actions: [['2019-11-07', 'Became Public Law No: 116-69.']],
      parties: [['D', 27], ['R', 20], ['I', 1]],
      cosponsors: [['C001095', 'Sen. Cotton, Tom [R-AR]', 'R', 'AR', '2019-03-07']],
      committees: [['ssju00', 'Senate Judiciary Committee', 'Senate', false]],
      versions: [['Enrolled Bill', '2019-10-22', 'enr'], ['is', '', 'is']],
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
  assert.match(html, /Sen\. Cotton, Tom<\/a><\/span><span class="dr-ps-badge is-rep">R-AR</);
  assert.doesNotMatch(html, /\[R-AR\]/);

  // The Actions figure is the tab's number; the distinct count is the sub-label.
  assert.match(html, /<span class="dr-fig-val">22<\/span><span class="dr-fig-label">Actions<\/span><span class="dr-fig-sub">19 distinct</);

  // The summary does not repeat the title it is glued to.
  assert.match(html, /<p class="dr-summary-text">Requires the POW\/MIA flag/);

  assert.match(html, /Introduced in Senate<\/span><span class="dr-date">Date unavailable</);
  assert.match(html, /Enrolled Bill<\/span><span class="dr-date">Oct 22, 2019</);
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
