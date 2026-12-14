import test from 'node:test';
import assert from 'node:assert/strict';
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
const auto = await loadModule('lib/search-autocomplete.ts');

const specById = id => search.directories.find(d => d.id === id);

function makeTable(id, keyCols, extraCols = []) {
  return {
    id,
    label: id,
    rows: 10,
    published: '2026-12-12',
    columns: [...keyCols, ...extraCols].map(name => ({ name, type: 'VARCHAR' })),
    members: [{ url: `https://data.spicygov.ai/${id}.parquet`, rows: 10, byteSize: 100 }],
    metadataState: 'current',
    recordIdentity: { basis: 'declared_main_key', columns: keyCols },
  };
}

function fixtureContext() {
  const store = loader.emptyStore();
  store.members = {
    status: 'ready',
    count: 2,
    entries: search.buildDirectoryEntries(specById('members'), [
      {
        bioguide_id: 'W000817', name_first: 'Elizabeth', name_last: 'Warren', name_official_full: 'Elizabeth Warren',
        current_term_type: 'sen', current_term_state: 'MA', current_term_party: 'Democrat',
        current_term_district: null, first_term_start: '2013-01-03', last_term_end: '2031-01-03', roster: 'current',
      },
      {
        bioguide_id: 'E000295', name_first: 'Joni', name_last: 'Ernst', name_official_full: 'Joni Ernst',
        current_term_type: 'sen', current_term_state: 'IA', current_term_party: 'Republican',
        current_term_district: null, first_term_start: '2015-01-03', last_term_end: '2027-01-03', roster: 'current',
      },
    ]),
  };
  store.committees = {
    status: 'ready',
    count: 1,
    entries: search.buildDirectoryEntries(specById('committees'), [
      { system_code: 'hsag00', chamber: 'House', name: 'Agriculture Committee', committee_type: 'Standing', parent_name: null, is_subcommittee: false, is_current: true },
    ]),
  };
  store.congress_bills = {
    status: 'ready',
    count: 2,
    entries: search.buildBillEntries([
      { bill_id: '119-hr-1', title: 'One Big Beautiful Bill Act', subjects: [] },
      { bill_id: '118-hr-1', title: 'Lower Energy Costs Act', subjects: [] },
    ]),
  };
  const tableMap = new Map([
    ['members', makeTable('members', ['bioguide_id'])],
    ['committees', makeTable('committees', ['system_code'])],
    ['congress_bills', makeTable('congress_bills', ['bill_id'])],
    ['dockets', makeTable('dockets', ['docket_id'], ['rin'])],
    ['gao_reports', makeTable('gao_reports', ['report_id'])],
    ['federal_register', makeTable('federal_register', ['document_number', 'publication_date'])],
    ['crs_reports', makeTable('crs_reports', ['report_id', 'update_date'])],
  ]);
  return { store, tableMap, latestCongress: 119, committeeCodes: new Set(['hsag00']), now: new Date('2026-12-13T12:00:00Z') };
}

test('detectFormatHint gives helpful format cues for partial citations and IDs', () => {
  assert.equal(auto.detectFormatHint('H.R.')?.label, 'Bill number');
  assert.equal(auto.detectFormatHint('118-hr-')?.label, 'Bill ID');
  assert.equal(auto.detectFormatHint('GAO-24')?.label, 'GAO report ID');
  assert.equal(auto.detectFormatHint('EPA-HQ-')?.label, 'Regulations.gov docket ID');
  assert.equal(auto.detectFormatHint('89 FR')?.label, 'Federal Register citation');
  assert.equal(auto.detectFormatHint('2024-')?.label, 'Federal Register doc or RIN');
  assert.equal(auto.detectFormatHint('LSB10')?.label, 'CRS report ID');
  assert.equal(auto.detectFormatHint('E0002')?.label, 'Member Bioguide ID');
  assert.equal(auto.detectFormatHint('agriculture'), undefined);
});

test('buildSuggestions returns direct citation cards for complete IDs and flags absent member IDs', () => {
  const ctx = fixtureContext();

  const hr1 = auto.buildSuggestions('H.R. 1', ctx);
  assert.equal(hr1.items[0].label, 'One Big Beautiful Bill Act');
  assert.equal(hr1.items[1].label, 'Lower Energy Costs Act');
  assert(hr1.items[0].href.includes('119-hr-1'));
  assert(hr1.items[1].href.includes('118-hr-1'));

  const docket = auto.buildSuggestions('EPA-HQ-OW-2017-0300', ctx);
  assert.equal(docket.items[0].kindLabel, 'Docket');
  assert(docket.items[0].href.includes('table=dockets'));

  const gao = auto.buildSuggestions('GAO-24-106123', ctx);
  assert.equal(gao.items[0].kindLabel, 'GAO report');
  assert(gao.items[0].href.includes('table=gao_reports'));

  const frCite = auto.buildSuggestions('89 FR 31962', ctx);
  assert.equal(frCite.items[0].external, true);
  assert.equal(frCite.items[0].href, 'https://www.govinfo.gov/link/fr/89/31962?link-type=pdf');

  const frDoc = auto.buildSuggestions('2024-08523', ctx);
  assert(frDoc.items[0].href.includes('table=federal_register'));

  const rin = auto.buildSuggestions('2040-AF15', ctx);
  assert(rin.items[0].href.includes('table=dockets'));

  const crs = auto.buildSuggestions('R43895', ctx);
  assert(crs.items[0].href.includes('table=crs_reports'));

  // Confirmed absent Bioguide ID emits a notice rather than a dead link.
  const absent = auto.buildSuggestions('Z999999', ctx);
  assert.equal(absent.items.length, 0);
  assert.match(absent.missingIdNotice, /No member with ID Z999999/);
});

test('buildSuggestions autocompletes names, honorifics, partial Bioguide IDs, and committee codes', () => {
  const ctx = fixtureContext();

  const sen = auto.buildSuggestions('Sen. Warr', ctx);
  assert.equal(sen.items[0].label, 'Elizabeth Warren');
  assert(sen.items[0].href.includes('W000817'));

  const partialId = auto.buildSuggestions('E0002', ctx);
  assert.equal(partialId.hint?.label, 'Member Bioguide ID');
  assert.equal(partialId.items[0].label, 'Joni Ernst');

  const comm = auto.buildSuggestions('hsag', ctx);
  assert.equal(comm.items[0].label, 'House Agriculture Committee');

  // Refused/unavailable table yields undefined href rather than an unverified link.
  const unavailableCtx = {
    ...ctx,
    tableMap: new Map([['members', { ...ctx.tableMap.get('members'), recordsAvailable: false }]]),
  };
  const noLink = auto.buildSuggestions('Warren', unavailableCtx);
  assert.equal(noLink.items[0].label, 'Elizabeth Warren');
  assert.equal(noLink.items[0].href, undefined);
});
