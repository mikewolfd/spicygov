import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export * from './lib/organization-profiles';
      export * from './lib/organization-search';
      export * from './lib/profile-keys';
      export * from './lib/profile-sections';
      export * from './lib/duckdb-query';
      export { ProfileView } from './components/profiles/profile-view';
      export { OrganizationSummary } from './components/profiles/organization-summary';
      export { IdSearch } from './components/profiles/id-search';
    `,
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  define: { 'import.meta.env': '{}' },
  external: ['react', 'react/jsx-runtime', 'react-dom'],
  write: false,
});

const mod = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  createRequire(import.meta.url),
  mod,
  mod.exports,
);

const {
  withOrganizationTables,
  searchEntitiesTable,
  ORGANIZATION_LOOKUP_DATE,
  ORGANIZATION_RELEASE_ID,
  buildOrganizationProfileHref,
  isCorrectedHearingListing,
  optionalCollectionStates,
  sectionSourceState,
  validateOrganizationReturn,
  isValidIsoDate,
  organizationSections,
  detectOrganizationQuery,
  searchOrganizationRecords,
  searchOrganizationsWithReader,
  resolveAwardAttribution,
  buildAwardOrganizationResolution,
  lookupOrganizationForAward,
  shouldHideHearingPath,
  pinnedDuckdbSql,
  pinnedOrganizationAwardDuckdbSql,
  resolveProfileInput,
  ProfileView,
  OrganizationSummary,
  IdSearch,
} = mod.exports;

const tables = withOrganizationTables([]);
const [orgTable, relTable, idTable, labelTable, redirectTable] = tables;
const tableMap = new Map(tables.map(t => [t.id, t]));

const txHash = 'cecab437c10bbd632aea2c85cf47218bb979961efb6252261621285895fd77f5';
const txPrefix = 'generations/usaspending-awards/750886ca69ccd5c0eef7c63c2af92522d2b0e7d67346eaf5eaf943a519dc3f47';
const txTable = {
  id: 'usaspending_transactions',
  label: 'Award transactions',
  family: 'usaspending-awards',
  group: 'Spending',
  kind: 'published',
  rows: 242,
  bytes: 91113,
  prefix: txPrefix,
  artifactDigest: 'sha256:750886ca69ccd5c0eef7c63c2af92522d2b0e7d67346eaf5eaf943a519dc3f47',
  metadataState: 'current',
  published: '2026-11-25T17:06:27Z',
  summary: 'USAspending transaction records.',
  coverage: 'FY2025 agency 513',
  sources: [],
  inputs: [],
  modelGenerated: false,
  connectionNotes: [],
  recordIdentity: { basis: 'declared_main_key', columns: ['archive_sha256', 'transaction_key'], uniqueness: 'unknown' },
  members: [{
    url: `https://data.spicygov.ai/${txPrefix}/usaspending_transactions.parquet`,
    rows: 242,
    byteSize: 91113,
    sha256: `sha256:${txHash}`,
    etag: '"f8e4f27d302d86a8d5d188d19fa2587e"',
  }],
  columns: [
    'archive_sha256', 'archive_url', 'archive_version', 'award_family', 'awarding_agency_code',
    'transaction_key', 'award_key', 'action_date', 'federal_action_obligation', 'recipient_uei',
    'recipient_name', 'correction_delete_indicator_code', 'source_member', 'source_member_sha256',
  ].map(name => ({ name, type: name === 'action_date' ? 'DATE' : name === 'federal_action_obligation' ? 'DECIMAL(38,2)' : 'VARCHAR', description: '' }))
    .concat([
      { name: 'fiscal_year', type: 'INTEGER', description: '' },
      { name: 'record_number', type: 'BIGINT', description: '' },
      { name: 'line_start', type: 'BIGINT', description: '' },
      { name: 'line_end', type: 'BIGINT', description: '' },
    ]),
};

const fixtureOrgs = [
  { org_id: 'org:05b74a01798309ac', canonical_name: 'BCI SOLUTIONS, INC', org_kind: 'sam_registrant', status: 'active', audience: 'publishable', uei: 'KAJUT9DFFJK2', ein: null, sec_cik: null, fec_committee_id: null, state: 'IN', country: null, as_of: '2026-11-22' },
  { org_id: 'org:0d61803a6f9d9655', canonical_name: 'Nuveen Fund Advisors, LLC', org_kind: 'sec_registrant', status: 'active', audience: 'publishable', uei: null, ein: null, sec_cik: '0001311016', fec_committee_id: null, state: null, country: null, as_of: '2026-11-22' },
  { org_id: 'org:3f35a448778e0cd8', canonical_name: 'Native Village of Port Heiden', org_kind: 'sam_registrant', status: 'active', audience: 'publishable', uei: 'LLTVM1N2SJN5', ein: null, sec_cik: null, fec_committee_id: null, state: 'AK', country: null, as_of: '2026-11-22' },
  { org_id: 'org:001dffef2d3033c8', canonical_name: 'Utah Tech University', org_kind: 'postsecondary_institution', status: 'active', audience: 'publishable', uei: null, ein: '876000488', sec_cik: null, fec_committee_id: null, state: 'UT', country: 'US', as_of: '2026-11-22' },
  { org_id: 'org:1f35ae659276601c', canonical_name: 'Cortiva Institute-Miami', org_kind: 'postsecondary_institution', status: 'inactive', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'FL', country: 'US', as_of: '2026-11-22' },
  { org_id: 'org:00ab9f04e705fba7', canonical_name: 'University of Phoenix-Southern California Campus', org_kind: 'postsecondary_institution', status: 'merged', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'CA', country: 'US', as_of: '2026-11-22' },
  { org_id: 'org:acd0877c70a6c19f', canonical_name: 'University of Phoenix-California', org_kind: 'postsecondary_institution', status: 'active', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'CA', country: 'US', as_of: '2026-11-22' },
  { org_id: 'org:7aeb343bf3d40783', canonical_name: 'Westminster College', org_kind: 'postsecondary_institution', status: 'active', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'MO', country: 'US', as_of: '2026-11-22' },
  { org_id: 'org:a476220df7814e01', canonical_name: 'WESTMINSTER COLLEGE', org_kind: 'sam_registrant', status: 'active', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'MO', country: null, as_of: '2026-11-22' },
  { org_id: 'org:a758230892d75c94', canonical_name: 'WESTMINSTER COLLEGE', org_kind: 'sam_registrant', status: 'active', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'PA', country: null, as_of: '2026-11-22' },
  { org_id: 'org:fd001efcbae3fe2e', canonical_name: 'Westminster University', org_kind: 'postsecondary_institution', status: 'active', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'UT', country: 'US', as_of: '2026-11-22' },
  { org_id: 'org:fdaac67c0afc8392', canonical_name: 'Westminster College', org_kind: 'postsecondary_institution', status: 'active', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'PA', country: 'US', as_of: '2026-11-22' },
  { org_id: 'org:1d2e7812527fbc65', canonical_name: 'ELITE REPORTING COMPANY, INC.', org_kind: 'sam_registrant', status: 'active', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'MO', country: null, as_of: '2026-11-22' },
  { org_id: 'org:ad8ffdb9694aea3d', canonical_name: 'ELITE REPORTING SERVICES INC', org_kind: 'sam_registrant', status: 'active', audience: 'publishable', uei: null, ein: null, sec_cik: null, fec_committee_id: null, state: 'IL', country: null, as_of: '2026-11-22' },
  // Private row that must NEVER leak
  { org_id: 'org:deadbeefdeadbeef', canonical_name: 'Secret Review Lead LLC', org_kind: 'sam_registrant', status: 'active', audience: 'private', uei: 'ZZZ999SECRET', ein: null, sec_cik: '0009999999', fec_committee_id: null, state: 'DC', country: 'US', as_of: '2026-11-22' },
];

const fixtureIds = [
  { entity_kind: 'organization', source_system: 'sam', source_identifier: 'KAJUT9DFFJK2', org_id: 'org:05b74a01798309ac', is_primary: true, valid_from: null, valid_through: null },
  { entity_kind: 'organization', source_system: 'sec', source_identifier: '0001311016', org_id: 'org:0d61803a6f9d9655', is_primary: true, valid_from: null, valid_through: null },
  { entity_kind: 'organization', source_system: 'sam', source_identifier: 'LLTVM1N2SJN5', org_id: 'org:3f35a448778e0cd8', is_primary: true, valid_from: null, valid_through: null },
  { entity_kind: 'organization', source_system: 'ein', source_identifier: '876000488', org_id: 'org:001dffef2d3033c8', is_primary: false, valid_from: '2002-01-01', valid_through: null },
  // Expired EIN-only entry
  { entity_kind: 'organization', source_system: 'ein', source_identifier: '123456789', org_id: 'org:1f35ae659276601c', is_primary: false, valid_from: '2005-01-01', valid_through: '2017-12-31' },
  // Private/non-org rows that must NEVER leak
  { entity_kind: 'organization', source_system: 'private_queue', source_identifier: 'PRIV01', org_id: 'org:05b74a01798309ac', is_primary: false, valid_from: null, valid_through: null },
  { entity_kind: 'organization', source_system: 'sam', source_identifier: 'ZZZ999SECRET', org_id: 'org:deadbeefdeadbeef', audience: 'internal', is_primary: true, valid_from: null, valid_through: null },
  { entity_kind: 'person', source_system: 'sam', source_identifier: 'KAJUT9DFFJK2', org_id: 'org:0d61803a6f9d9655', is_primary: false, valid_from: null, valid_through: null },
];

const fixtureLabels = [
  { entity_id: 'org:05b74a01798309ac', entity_kind: 'organization', label_kind: 'canonical', label: 'BCI SOLUTIONS, INC', tenure: 0, valid_from: null, valid_through: null },
  { entity_id: 'org:0d61803a6f9d9655', entity_kind: 'organization', label_kind: 'canonical', label: 'Nuveen Fund Advisors, LLC', tenure: 0, valid_from: null, valid_through: null },
  { entity_id: 'org:3f35a448778e0cd8', entity_kind: 'organization', label_kind: 'canonical', label: 'Native Village of Port Heiden', tenure: 0, valid_from: null, valid_through: null },
  { entity_id: 'org:001dffef2d3033c8', entity_kind: 'organization', label_kind: 'alias', label: 'Dixie State College of Utah', tenure: 0, valid_from: null, valid_through: null },
  { entity_id: 'org:001dffef2d3033c8', entity_kind: 'organization', label_kind: 'former', label: 'Dixie State College of Utah', tenure: 0, valid_from: '2005-01-01', valid_through: '2011-12-31' },
  { entity_id: 'org:1f35ae659276601c', entity_kind: 'organization', label_kind: 'former', label: 'Florida College of Natural Health-Miami', tenure: 0, valid_from: '2010-01-01', valid_through: '2017-12-31' },
  { entity_id: 'org:fd001efcbae3fe2e', entity_kind: 'organization', label_kind: 'alias', label: 'Westminster College', tenure: 0, valid_from: null, valid_through: null },
  { entity_id: 'org:1d2e7812527fbc65', entity_kind: 'organization', label_kind: 'dba', label: 'ELITE REPORTING', tenure: 0, valid_from: null, valid_through: null },
  // Unapproved / speculative / private aliases that must NEVER leak
  { entity_id: 'org:05b74a01798309ac', entity_kind: 'organization', label_kind: 'candidate', label: 'BCI Secret Alias', tenure: 0, valid_from: null, valid_through: null },
  { entity_id: 'org:05b74a01798309ac', entity_kind: 'organization', label_kind: 'review_queue', label: 'BCI Unapproved', tenure: 0, valid_from: null, valid_through: null },
  { entity_id: 'org:deadbeefdeadbeef', entity_kind: 'organization', label_kind: 'canonical', label: 'Secret Review Lead LLC', tenure: 0, valid_from: null, valid_through: null },
];

const fixtureRedirects = [
  { superseded_id: 'org:00ab9f04e705fba7', entity_kind: 'organization', current_id: 'org:acd0877c70a6c19f', reason: 'merged', since: '2014-01-01' },
  { superseded_id: 'org:deadbeefdeadbeef', entity_kind: 'organization', current_id: 'org:05b74a01798309ac', reason: 'merged', audience: 'internal', since: '2026-01-01' },
];

const fixtureData = {
  organizations: fixtureOrgs,
  identifiers: fixtureIds,
  labels: fixtureLabels,
  redirects: fixtureRedirects,
  tables: tableMap,
};

const portHeidenTx = {
  transaction_key: '9572_01948_-NONE-_90.100_00',
  award_key: 'ASST_NON_01948_513',
  action_date: '2025-04-10',
  recipient_uei: 'LLTVM1N2SJN5',
  recipient_name: 'NATIVE VILLAGE OF PORT HEIDEN',
  federal_action_obligation: '155000.00',
  fiscal_year: 2025,
  awarding_agency_code: '513',
  award_family: 'assistance',
  archive_sha256: 'sha256:965ab053fdde807c11011b7916f2c0a260f840dc63aaaa1ffc618c170632b285',
  archive_version: '2026-11-06',
  source_member: 'FY2025_513_Assistance_Full_20261107_1.csv',
  record_number: 73,
  line_start: 74,
  line_end: 74,
};

test('detectOrganizationQuery handles org_id, UEI, EIN, SEC CIK, FEC, LEI, prefixed schemes, and plain names', () => {
  assert.deepEqual(detectOrganizationQuery('org:05b74a01798309ac'), { scheme: 'org_id', value: 'org:05b74a01798309ac' });
  assert.deepEqual(detectOrganizationQuery('KAJUT9DFFJK2'), { scheme: 'sam', value: 'KAJUT9DFFJK2' });
  assert.deepEqual(detectOrganizationQuery('COMMONWEALTH'), { scheme: 'name', value: 'COMMONWEALTH' });
  assert.deepEqual(detectOrganizationQuery('0001311016'), { scheme: 'sec', value: '0001311016' });
  assert.deepEqual(detectOrganizationQuery('CIK 0001311016'), { scheme: 'sec', value: '0001311016' });
  assert.deepEqual(detectOrganizationQuery('CIK 1311016'), { scheme: 'sec', value: '0001311016' });
  assert.deepEqual(detectOrganizationQuery('sec:1311016'), { scheme: 'sec', value: '0001311016' });
  assert.deepEqual(detectOrganizationQuery('87-6000488'), { scheme: 'ein', value: '876000488' });
  assert.deepEqual(detectOrganizationQuery('C70000112'), { scheme: 'fec_committee', value: 'C70000112' });
  assert.deepEqual(detectOrganizationQuery('uei:lltvm1n2sjn5'), { scheme: 'sam', value: 'LLTVM1N2SJN5' });
  assert.deepEqual(detectOrganizationQuery('ipeds:230171'), { scheme: 'ipeds_unitid', value: '230171' });
  assert.deepEqual(detectOrganizationQuery('Westminster College'), { scheme: 'name', value: 'Westminster College' });
});

test('recovers BCI Solutions, SEC-only Nuveen, and Port Heiden across ID and name lookups', () => {
  const bciByUei = searchOrganizationRecords(fixtureData, 'KAJUT9DFFJK2');
  assert.equal(bciByUei.status, 'found');
  assert.equal(bciByUei.matches[0].orgId, 'org:05b74a01798309ac');
  assert.equal(bciByUei.matches[0].method, 'sam');

  const bciById = searchOrganizationRecords(fixtureData, 'org:05b74a01798309ac');
  assert.equal(bciById.status, 'found');
  assert.equal(bciById.matches[0].canonicalName, 'BCI SOLUTIONS, INC');

  const nuveenByCik = searchOrganizationRecords(fixtureData, 'CIK 0001311016');
  assert.equal(nuveenByCik.status, 'found');
  assert.equal(nuveenByCik.matches[0].orgId, 'org:0d61803a6f9d9655');
  assert.equal(nuveenByCik.matches[0].method, 'sec');

  const nuveenByOrgId = searchOrganizationRecords(fixtureData, 'org:0d61803a6f9d9655');
  assert.equal(nuveenByOrgId.status, 'found');
  assert.equal(nuveenByOrgId.matches[0].canonicalName, 'Nuveen Fund Advisors, LLC');

  const nuveenSections = organizationSections(
    new Map([...tableMap, ['sec_filings', { id: 'sec_filings', metadataState: 'current', columns: [{ name: 'cik', type: 'VARCHAR' }], members: [] }]]),
    fixtureOrgs[1],
  );
  assert.ok(nuveenSections.some(s => s.table.id === 'sec_filings' && !s.unavailable && s.filters[0].value === '0001311016'));

  const port = searchOrganizationRecords(fixtureData, 'LLTVM1N2SJN5');
  assert.equal(port.status, 'found');
  assert.equal(port.matches[0].orgId, 'org:3f35a448778e0cd8');
});

test('handles ambiguous names, exact vs prefix flags, former names, retired redirects, and empty queries', () => {
  const west = searchOrganizationRecords(fixtureData, 'Westminster College');
  assert.equal(west.status, 'ambiguous');
  assert.equal(west.profileCount, 5);
  assert.ok(west.matches.some(m => m.orgId === 'org:fd001efcbae3fe2e' && m.method === 'alias'));

  const elite = searchOrganizationRecords(fixtureData, 'ELITE REPORTING');
  assert.equal(elite.status, 'ambiguous');
  assert.equal(elite.profileCount, 2);
  const exactRow = elite.matches.find(m => m.matched === 'ELITE REPORTING');
  const prefixA = elite.matches.find(m => m.matched === 'ELITE REPORTING COMPANY, INC.');
  const prefixB = elite.matches.find(m => m.matched === 'ELITE REPORTING SERVICES INC');
  assert.equal(exactRow.exactMatch, true);
  assert.equal(prefixA.exactMatch, false);
  assert.equal(prefixB.exactMatch, false);

  const dixie2009 = searchOrganizationRecords(fixtureData, 'Dixie State College of Utah', { asOfDate: '2009-01-01' });
  assert.equal(dixie2009.status, 'found');
  assert.deepEqual(dixie2009.matches.map(m => m.method).sort(), ['alias', 'former']);

  const dixie2026 = searchOrganizationRecords(fixtureData, 'Dixie State College of Utah', { asOfDate: '2026-11-22' });
  assert.equal(dixie2026.status, 'found');
  assert.deepEqual(dixie2026.matches.map(m => m.method), ['alias']);
  assert.equal(dixie2026.historicalMatches.length, 1);
  assert.equal(dixie2026.historicalMatches[0].validity, 'historical');

  const florida2016 = searchOrganizationRecords(fixtureData, 'Florida College of Natural Health-Miami', { asOfDate: '2016-01-01' });
  assert.equal(florida2016.status, 'found');
  assert.equal(florida2016.matches[0].orgId, 'org:1f35ae659276601c');
  assert.equal(florida2016.matches[0].method, 'former');

  const florida2026 = searchOrganizationRecords(fixtureData, 'Florida College of Natural Health-Miami', { asOfDate: '2026-11-22' });
  assert.equal(florida2026.status, 'empty');
  assert.equal(florida2026.historicalCount, 1);
  assert.match(florida2026.message, /1 historical match exists/);

  const floridaWithHist = searchOrganizationRecords(fixtureData, 'Florida College of Natural Health-Miami', { asOfDate: '2026-11-22', includeHistorical: true });
  assert.equal(floridaWithHist.status, 'found');
  assert.equal(floridaWithHist.matches[0].validity, 'historical');

  // Expired EIN-only identifier behaves as historical on lookupDate, eligible inside its date window
  const expEinNow = searchOrganizationRecords(fixtureData, '123456789', { asOfDate: '2026-11-22' });
  assert.equal(expEinNow.status, 'empty');
  assert.equal(expEinNow.historicalCount, 1);
  const expEinPast = searchOrganizationRecords(fixtureData, '123456789', { asOfDate: '2015-01-01' });
  assert.equal(expEinPast.status, 'found');
  assert.equal(expEinPast.matches[0].orgId, 'org:1f35ae659276601c');

  // Retired org keeps its own ID and separately exposes its redirect successor
  const retired = searchOrganizationRecords(fixtureData, 'org:00ab9f04e705fba7');
  assert.equal(retired.status, 'found');
  assert.equal(retired.matches[0].orgId, 'org:00ab9f04e705fba7');
  assert.equal(retired.matches[0].status, 'merged');
  assert.deepEqual(retired.matches[0].redirect, {
    currentId: 'org:acd0877c70a6c19f',
    since: '2014-01-01',
    reason: 'merged',
  });
  const retiredSections = organizationSections(tableMap, fixtureOrgs[5]);
  assert.ok(retiredSections.some(s => s.table.id === redirectTable.id && !s.unavailable));
  assert.equal(retiredSections.some(s => s.table.id === 'usaspending_transactions'), false);

  const zero = searchOrganizationRecords(fixtureData, 'Absolutely Nonexistent Corp XYZ');
  assert.equal(zero.status, 'empty');
  assert.equal(zero.profileCount, 0);
  assert.match(zero.message, /does not rule out private or unlinked records/);
});

test('prevents leakage of private candidates, unapproved aliases, non-publishable orgs, and person records', () => {
  for (const q of ['Secret Review Lead LLC', 'org:deadbeefdeadbeef', 'ZZZ999SECRET', 'BCI Secret Alias', 'BCI Unapproved', 'private_queue:PRIV01']) {
    const res = searchOrganizationRecords(fixtureData, q, { includeHistorical: true });
    assert.equal(res.status, 'empty', `Expected zero leak for query: ${q}`);
    assert.equal(res.matches.length, 0);
    assert.equal(res.historicalMatches.length, 0);
  }
  // Private redirect entry must never overwrite or expose anything
  assert.equal(searchOrganizationRecords(fixtureData, 'org:deadbeefdeadbeef').matches.length, 0);
  // Private org must never open sections
  assert.deepEqual(organizationSections(tableMap, fixtureOrgs[fixtureOrgs.length - 1]), []);
});

test('award attribution matches published SQL rules and keeps corrected hearing 118599 closed', () => {
  // Port Heiden real unbounded snapshot match
  const portAttr = resolveAwardAttribution(portHeidenTx, fixtureIds, '2026-11-22');
  assert.equal(portAttr.assignment, 'snapshot_match');
  assert.equal(portAttr.orgId, 'org:3f35a448778e0cd8');
  assert.equal(portAttr.actionTimeEvidence, 'unconfirmed');

  // Reassigned identifier with exclusive bounded event assignment
  const reassignedIds = [
    { entity_kind: 'organization', source_system: 'sam', source_identifier: 'REASSIGN0001', org_id: 'org:1111111111111111', valid_from: '2020-01-01', valid_through: '2024-12-31' },
    { entity_kind: 'organization', source_system: 'sam', source_identifier: 'REASSIGN0001', org_id: 'org:2222222222222222', valid_from: '2025-01-01', valid_through: null },
  ];
  const boundedAttr = resolveAwardAttribution({ transaction_key: 'tx-bounded', recipient_uei: 'REASSIGN0001', action_date: '2024-06-01' }, reassignedIds, '2026-11-22');
  assert.equal(boundedAttr.assignment, 'event_match');
  assert.equal(boundedAttr.orgId, 'org:1111111111111111');
  assert.equal(boundedAttr.actionTimeEvidence, 'bounded_match');

  // Incompatible snapshot owner without bounded event assignment leaves transaction unresolved
  const conflictIds = [
    { entity_kind: 'organization', source_system: 'sam', source_identifier: 'REASSIGN0002', org_id: 'org:2222222222222222', valid_from: '2025-01-01', valid_through: null },
  ];
  const conflictAttr = resolveAwardAttribution({ transaction_key: 'tx-conflict', recipient_uei: 'REASSIGN0002', action_date: '2024-06-01' }, conflictIds, '2026-11-22');
  assert.equal(conflictAttr.assignment, 'date_conflict');
  assert.equal(conflictAttr.orgId, null);
  assert.equal(conflictAttr.actionTimeEvidence, 'unconfirmed');

  // Ambiguous dual owners
  const dualIds = [
    { entity_kind: 'organization', source_system: 'sam', source_identifier: 'DUALOWNER001', org_id: 'org:1111111111111111', valid_from: null, valid_through: null },
    { entity_kind: 'organization', source_system: 'sam', source_identifier: 'DUALOWNER001', org_id: 'org:2222222222222222', valid_from: null, valid_through: null },
  ];
  const ambigAttr = resolveAwardAttribution({ transaction_key: 'tx-ambig', recipient_uei: 'DUALOWNER001', action_date: '2025-04-10' }, dualIds, '2026-11-22');
  assert.equal(ambigAttr.assignment, 'ambiguous');
  assert.equal(ambigAttr.orgId, null);

  // Unassigned
  const noneAttr = resolveAwardAttribution({ transaction_key: 'tx-none', recipient_uei: 'NOOWNER00001', action_date: '2025-04-10' }, fixtureIds, '2026-11-22');
  assert.equal(noneAttr.assignment, 'unassigned');
  assert.equal(noneAttr.orgId, null);

  // Corrected House hearing 118599 / listing 0b2f7030a643fa32 stays closed
  assert.equal(isCorrectedHearingListing({ subject_identifier: '0b2f7030a643fa32' }), true);
  assert.equal(isCorrectedHearingListing({ house_event_id: '118599' }), true);
  assert.equal(isCorrectedHearingListing({ house_event_id: 118599 }), true);
  assert.equal(isCorrectedHearingListing({ house_event_id: 118599n }), true);
  assert.equal(isCorrectedHearingListing({ relationship_key: 'ct_witness_appearance:0b2f7030a643fa32|testified_representing|sam:LLTVM1N2SJN5' }), true);
  assert.equal(shouldHideHearingPath({ relationship_type: 'testified_representing', subject_identifier: '0b2f7030a643fa32' }), true);
  assert.equal(shouldHideHearingPath({ relationship_type: 'testified_representing', subject_identifier: 'other' }), false);

  // buildAwardOrganizationResolution distinguishes date_conflict, historical unassigned, multi-row single-org, and ambiguous
  const singleOrgMultiRows = [
    { entity_kind: 'organization', source_system: 'sam', source_identifier: 'MULTIDATE001', org_id: 'org:3f35a448778e0cd8', valid_from: '2020-01-01', valid_through: '2024-12-31' },
    { entity_kind: 'organization', source_system: 'sam', source_identifier: 'MULTIDATE001', org_id: 'org:3f35a448778e0cd8', valid_from: '2025-01-01', valid_through: null },
  ];
  const multiRowRes = buildAwardOrganizationResolution(
    { transaction_key: 'tx-multi', recipient_uei: 'MULTIDATE001', action_date: '2025-04-10' },
    [fixtureOrgs[2]], singleOrgMultiRows, [], tableMap, '2026-11-22',
  );
  assert.equal(multiRowRes.status, 'found');
  assert.equal(multiRowRes.profiles.length, 1);

  const conflictRes = buildAwardOrganizationResolution(
    { transaction_key: 'tx-conflict', recipient_uei: 'REASSIGN0002', action_date: '2024-06-01' },
    [{ ...fixtureOrgs[2], org_id: 'org:2222222222222222', uei: 'REASSIGN0002' }],
    conflictIds, [], tableMap, '2026-11-22',
  );
  assert.equal(conflictRes.status, 'empty');
  assert.equal(conflictRes.attribution.assignment, 'date_conflict');
  assert.match(conflictRes.message, /conflicts with action date 2024-06-01/);

  const histOnlyIds = [
    { entity_kind: 'organization', source_system: 'sam', source_identifier: 'OLDONLY00001', org_id: 'org:3f35a448778e0cd8', valid_from: '2010-01-01', valid_through: '2015-12-31' },
  ];
  const histRes = buildAwardOrganizationResolution(
    { transaction_key: 'tx-hist', recipient_uei: 'OLDONLY00001', action_date: '2025-04-10' },
    [fixtureOrgs[2]], histOnlyIds, [], tableMap, '2026-11-22',
  );
  assert.equal(histRes.status, 'empty');
  assert.equal(histRes.attribution.assignment, 'unassigned');
  assert.match(histRes.message, /historical or expired/);

  const ambigRes = buildAwardOrganizationResolution(
    { transaction_key: 'tx-ambig', recipient_uei: 'DUALOWNER001', action_date: '2025-04-10' },
    [{ ...fixtureOrgs[2], org_id: 'org:1111111111111111', uei: 'DUALOWNER001' }, { ...fixtureOrgs[1], org_id: 'org:2222222222222222', uei: 'DUALOWNER001' }],
    dualIds, [], tableMap, '2026-11-22',
  );
  assert.equal(ambigRes.status, 'ambiguous');
  assert.match(ambigRes.message, /Multiple organizations match/);
});

test('pinnedOrganizationAwardDuckdbSql emits digest-guarded immutable SQL and rejects tampered inputs', () => {
  const sql = pinnedOrganizationAwardDuckdbSql({
    transactionsTable: txTable,
    identifiersTable: idTable,
    orgId: 'org:3f35a448778e0cd8',
    transactionKey: '9572_01948_-NONE-_90.100_00',
  });
  assert.ok(sql.startsWith('INSTALL httpfs;\nLOAD httpfs;'));
  assert.ok(sql.includes(`sha256(content)='${txHash}'`));
  assert.ok(sql.includes(`sha256(content)='${idTable.members[0].sha256.slice(7)}'`));
  assert.ok(sql.includes('seed-v67-37f6048f37d4/entity_identifiers.parquet'));
  assert.ok(sql.includes(`${txPrefix}/usaspending_transactions.parquet`));
  assert.ok(sql.includes("org_id = 'org:3f35a448778e0cd8'"));
  assert.ok(sql.includes("transaction_key = '9572_01948_-NONE-_90.100_00'"));
  assert.ok(sql.includes("'bounded_match'"));
  assert.ok(sql.includes("'date_conflict'"));

  // Reject unpinned, missing digest, glob, bad org_id, or empty filter
  assert.equal(pinnedOrganizationAwardDuckdbSql({ transactionsTable: txTable, identifiersTable: idTable }), undefined);
  assert.equal(pinnedOrganizationAwardDuckdbSql({ transactionsTable: txTable, identifiersTable: idTable, orgId: 'not-an-org' }), undefined);
  assert.equal(pinnedOrganizationAwardDuckdbSql({ transactionsTable: { ...txTable, members: [{ ...txTable.members[0], sha256: undefined }] }, identifiersTable: idTable, orgId: 'org:3f35a448778e0cd8' }), undefined);
  assert.equal(pinnedOrganizationAwardDuckdbSql({ transactionsTable: txTable, identifiersTable: { ...idTable, members: [{ ...idTable.members[0], etag: '"tampered"' }] }, orgId: 'org:3f35a448778e0cd8' }), undefined);
  // Reject invalid calendar dates (P2-2)
  assert.equal(isValidIsoDate('2026-99-99'), false);
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('2026-11-22'), true);
  assert.equal(pinnedOrganizationAwardDuckdbSql({ transactionsTable: txTable, identifiersTable: idTable, orgId: 'org:3f35a448778e0cd8', lookupDate: '2026-99-99' }), undefined);
  assert.equal(pinnedOrganizationAwardDuckdbSql({ transactionsTable: txTable, identifiersTable: idTable, orgId: 'org:3f35a448778e0cd8', lookupDate: '2026-02-30' }), undefined);
});

test('distinguishes current, historical, verified-empty, and unavailable source states and renders round-trip UI', () => {
  const optStates = optionalCollectionStates(tableMap);
  assert.deepEqual(optStates, {
    parents: 'unavailable',
    comments: 'unavailable',
    lobbying: 'unavailable',
    graph: 'unavailable',
  });

  const sections = organizationSections(tableMap, fixtureOrgs[2]);
  const idsSec = sections.find(s => s.table.id === idTable.id);
  const awardsMissing = sections.find(s => s.id.startsWith('usaspending_transactions:'));
  assert.equal(sectionSourceState(idsSec, { id: idsSec.id, status: 'ready', rows: [], done: true, hasPrevious: false, progress: 0 }), 'verified-empty');
  assert.equal(sectionSourceState(idsSec, { id: idsSec.id, status: 'ready', rows: [{ valid_through: '2015-01-01' }], done: true, hasPrevious: false, progress: 1 }), 'historical');
  assert.equal(sectionSourceState(idsSec, { id: idsSec.id, status: 'ready', rows: [{ valid_through: null }], done: true, hasPrevious: false, progress: 1 }), 'current');
  assert.equal(sectionSourceState(awardsMissing), 'unavailable');

  // Retired org summary displays redirect banner and optional collection badges
  const retiredHtml = renderToStaticMarkup(createElement(OrganizationSummary, {
    row: fixtureOrgs[5],
    table: orgTable,
    optionalStates: optStates,
    redirect: { currentId: 'org:acd0877c70a6c19f', since: '2014-01-01', reason: 'merged' },
  }));
  assert.match(retiredHtml, /retired \(merged\)/);
  assert.match(retiredHtml, /org:acd0877c70a6c19f/);
  assert.match(retiredHtml, /Parent claims/);
  assert.match(retiredHtml, /Unavailable/);

  // Nuveen summary shows SEC CIK
  const nuveenHtml = renderToStaticMarkup(createElement(OrganizationSummary, {
    row: fixtureOrgs[1],
    table: orgTable,
    optionalStates: optStates,
  }));
  assert.match(nuveenHtml, /SEC issuer filings use CIK 0001311016/);

  // Port Heiden award transaction renders return link, locator, limitation, and round-trip SQL copy control
  const txRoute = resolveProfileInput(
    [...tables, txTable],
    '/?table=usaspending_transactions&where=' + encodeURIComponent(JSON.stringify([
      { column: 'archive_sha256', value: portHeidenTx.archive_sha256 },
      { column: 'transaction_key', value: portHeidenTx.transaction_key },
    ])) + '&view=profile',
  );
  assert.equal(txRoute.kind, 'profile');
  const orgHref = buildOrganizationProfileHref('org:3f35a448778e0cd8');
  const validReturn = validateOrganizationReturn({
    href: orgHref,
    orgId: 'org:3f35a448778e0cd8',
    canonicalName: 'Native Village of Port Heiden',
    lookupDate: ORGANIZATION_LOOKUP_DATE,
    releaseId: ORGANIZATION_RELEASE_ID,
    recipientUei: 'LLTVM1N2SJN5',
  });
  assert.ok(validReturn);
  assert.equal(validateOrganizationReturn({ ...validReturn, href: 'https://evil.example/?x=1' }), undefined);
  assert.equal(validateOrganizationReturn({ ...validReturn, orgId: 'bad' }), undefined);
  assert.equal(validateOrganizationReturn({ ...validReturn, lookupDate: '2026-99-99' }), undefined);
  assert.equal(validateOrganizationReturn({ ...validReturn, lookupDate: '2026-02-30' }), undefined);

  const txHtml = renderToStaticMarkup(createElement(ProfileView, {
    collection: { tables: [...tables, txTable], joins: [] },
    route: txRoute,
    table: txTable,
    row: portHeidenTx,
    busy: false,
    error: '',
    lookup: { status: 'found', cursor: 242, positions: [72] },
    sections: [],
    progress: 242,
    organizationReturn: validReturn,
    awardResolution: {
      status: 'found',
      attribution: resolveAwardAttribution(portHeidenTx, fixtureIds, ORGANIZATION_LOOKUP_DATE),
      profiles: searchOrganizationRecords(fixtureData, 'org:3f35a448778e0cd8').matches,
      limitations: ['Snapshot assignments do not establish who held the identifier on the action date.'],
    },
    onRetry: () => {}, onContinue: () => {}, onStop: () => {}, onNavigate: () => {},
    onSelect: () => {}, onNext: () => {}, onPrevious: () => {}, onStopSection: () => {}, onRetrySection: () => {},
  }));
  assert.match(txHtml, /Back to Native Village of Port Heiden \(org:3f35a448778e0cd8 · as of 2026-11-22\)/);
  assert.match(txHtml, /Snapshot match/);
  assert.match(txHtml, /Record 73 · Line 74/);
  assert.match(txHtml, /Snapshot assignments do not establish who held the identifier on the action date\./);
  assert.match(txHtml, /Copy immutable round-trip DuckDB SQL with SHA-256 guards/);

  // validReturn MUST NOT hide date_conflict, ambiguous, or unassigned warnings (P1-3)
  const conflictTxHtml = renderToStaticMarkup(createElement(ProfileView, {
    collection: { tables: [...tables, txTable], joins: [] },
    route: txRoute,
    table: txTable,
    row: portHeidenTx,
    busy: false, error: '', lookup: { status: 'found', cursor: 242, positions: [72] },
    sections: [], progress: 242,
    organizationReturn: validReturn,
    awardResolution: {
      status: 'empty',
      attribution: { ...resolveAwardAttribution(portHeidenTx, fixtureIds, ORGANIZATION_LOOKUP_DATE), assignment: 'date_conflict', orgId: null, actionTimeEvidence: 'unconfirmed' },
      profiles: [],
      limitations: ['Snapshot assignments do not establish who held the identifier on the action date.'],
      message: 'Identifier owner conflicts with action date 2025-04-10. Snapshot match (org:3f35a448778e0cd8) was withheld.',
    },
    onRetry: () => {}, onContinue: () => {}, onStop: () => {}, onNavigate: () => {},
    onSelect: () => {}, onNext: () => {}, onPrevious: () => {}, onStopSection: () => {}, onRetrySection: () => {},
  }));
  assert.match(conflictTxHtml, /Back to Native Village of Port Heiden \(org:3f35a448778e0cd8 · referring profile · as of 2026-11-22\)/);
  assert.match(conflictTxHtml, /conflicts with action date 2025-04-10/);

  // Hearing 118599 closed banner on direct relationship view suppresses facts & Linked records (P1-2)
  const relRoute = { kind: 'profile', id: relTable.id, filters: [{ column: 'relationship_key', value: 'ct_witness_appearance:0b2f7030a643fa32' }], href: '/?table=spicyentities_relationships&where=[]&view=profile' };
  const relJoin = {
    child: relTable.id,
    child_columns: ['object_entity_id'],
    parent: orgTable.id,
    parent_columns: ['org_id'],
    kind: 'foreign_key',
    reason: 'test',
    completeKey: { child: true, parent: true },
    directions: { forward: { available: true, measurement: { status: 'ok', scope: 'all' }, lookup: { status: 'ok', scope: 'all', requiresExactMatch: true } }, reverse: { available: true, measurement: { status: 'ok', scope: 'all' }, lookup: { status: 'ok', scope: 'all', requiresExactMatch: true } } },
  };
  const hearingHtml = renderToStaticMarkup(createElement(ProfileView, {
    collection: { tables, joins: [relJoin] },
    route: relRoute,
    table: relTable,
    row: {
      relationship_key: 'ct_witness_appearance:0b2f7030a643fa32',
      relationship_type: 'testified_representing',
      subject_identifier: '0b2f7030a643fa32',
      object_entity_id: 'org:3f35a448778e0cd8',
      object_identifier: 'LLTVM1N2SJN5',
    },
    busy: false, error: '', lookup: { status: 'found', cursor: 1, positions: [0] },
    sections: [], progress: 1,
    onRetry: () => {}, onContinue: () => {}, onStop: () => {}, onNavigate: () => {},
    onSelect: () => {}, onNext: () => {}, onPrevious: () => {}, onStopSection: () => {}, onRetrySection: () => {},
  }));
  assert.match(hearingHtml, /118599/);
  assert.match(hearingHtml, /No recipient or organization path is exposed/);
  assert.doesNotMatch(hearingHtml, /org:3f35a448778e0cd8/);
  assert.doesNotMatch(hearingHtml, /LLTVM1N2SJN5/);
  assert.doesNotMatch(hearingHtml, /Linked records/);

  // Overview and Connections filter out corrected 118599 rows and keep linkable aligned (P1-2)
  const portSectionsForFilter = organizationSections(tableMap, fixtureOrgs[2]);
  const hearingSec = portSectionsForFilter[0];
  const orgRouteForFilter = resolveProfileInput(tables, 'org:3f35a448778e0cd8');
  const overviewHtml = renderToStaticMarkup(createElement(ProfileView, {
    collection: { tables, joins: [] },
    route: orgRouteForFilter,
    table: orgTable,
    row: fixtureOrgs[2],
    busy: false, error: '', lookup: { status: 'found', cursor: 1, positions: [0] },
    sections: portSectionsForFilter,
    previews: {
      [hearingSec.id]: {
        count: 2,
        etag: relTable.members[0].etag,
        rows: [
          { relationship_key: 'ct_witness_appearance:0b2f7030a643fa32', relationship_type: 'testified_representing', subject_identifier: '0b2f7030a643fa32', role_detail: 'Withheld Role', valid_from: '2025-01-01' },
          { relationship_key: 'ct_witness_appearance:other1234567890a', relationship_type: 'testified_representing', subject_identifier: 'other1234567890a', role_detail: 'Kept Role', valid_from: '2025-01-01' },
        ],
      },
    },
    progress: 1,
    onRetry: () => {}, onContinue: () => {}, onStop: () => {}, onNavigate: () => {},
    onSelect: () => {}, onNext: () => {}, onPrevious: () => {}, onStopSection: () => {}, onRetrySection: () => {},
  }));
  assert.doesNotMatch(overviewHtml, /Withheld Role/);
  assert.match(overviewHtml, /Kept Role/);
  assert.match(overviewHtml, /1 corrected hearing listing was withheld/);

  const connectionsHtml = renderToStaticMarkup(createElement(ProfileView, {
    collection: { tables, joins: [] },
    route: orgRouteForFilter,
    table: orgTable,
    row: fixtureOrgs[2],
    busy: false, error: '', lookup: { status: 'found', cursor: 1, positions: [0] },
    sections: portSectionsForFilter,
    page: {
      id: hearingSec.id,
      status: 'ready',
      done: true,
      hasPrevious: false,
      progress: 2,
      linkable: [false, true],
      rows: [
        { relationship_key: 'ct_witness_appearance:0b2f7030a643fa32', relationship_type: 'testified_representing', subject_identifier: '0b2f7030a643fa32', role_detail: 'Withheld Role', valid_from: '2025-01-01' },
        { relationship_key: 'ct_witness_appearance:other1234567890a', relationship_type: 'testified_representing', subject_identifier: 'other1234567890a', role_detail: 'Kept Role', valid_from: '2025-01-01' },
      ],
    },
    progress: 2,
    onRetry: () => {}, onContinue: () => {}, onStop: () => {}, onNavigate: () => {},
    onSelect: () => {}, onNext: () => {}, onPrevious: () => {}, onStopSection: () => {}, onRetrySection: () => {},
  }));
  assert.doesNotMatch(connectionsHtml, /Withheld Role/);
  // linkable[1] === true stayed aligned with the kept row, so it renders as an <a> link!
  assert.match(connectionsHtml, /<a [^>]*>Hearing listing · Kept Role/);
  assert.match(connectionsHtml, /without applying the House event 118599 oath correction filter/);

  // Verified empty message on organization profile section
  const portSections = organizationSections(tableMap, fixtureOrgs[2]);
  const emptySec = portSections.find(s => s.table.id === idTable.id);
  const orgRoute = resolveProfileInput(tables, 'org:3f35a448778e0cd8');
  const emptyHtml = renderToStaticMarkup(createElement(ProfileView, {
    collection: { tables, joins: [] },
    route: orgRoute,
    table: orgTable,
    row: fixtureOrgs[2],
    busy: false, error: '', lookup: { status: 'found', cursor: 1, positions: [0] },
    sections: portSections,
    page: { id: emptySec.id, status: 'ready', rows: [], done: true, hasPrevious: false, progress: 1 },
    progress: 1,
    onRetry: () => {}, onContinue: () => {}, onStop: () => {}, onNavigate: () => {},
    onSelect: () => {}, onNext: () => {}, onPrevious: () => {}, onStopSection: () => {}, onRetrySection: () => {},
  }));
  assert.match(emptyHtml, /Verified empty/);
  assert.match(emptyHtml, /No approved evidence in this publication\./);

  // IdSearch trigger accessible label & source invariants (P2-1) + CSS mobile / focus guard
  const triggerHtml = renderToStaticMarkup(createElement(IdSearch, { tables, onNavigate: () => {} }));
  assert.match(triggerHtml, /aria-label="Find by ID or organization"/);
  const idSearchSrc = fs.readFileSync(path.join(process.cwd(), 'components/profiles/id-search.tsx'), 'utf8');
  assert.match(idSearchSrc, /if \(orgResult \|\| searching\) resetOrgSearch\(\)/);
  assert.match(idSearchSrc, /event\.key === 'Escape'[\s\S]*?resetOrgSearch\(\);[\s\S]*?setOpen\(false\);/);
  assert.match(idSearchSrc, /orgResult\?\.status !== 'empty' && orgResult\?\.status !== 'unavailable'/);
  const css = fs.readFileSync(path.join(process.cwd(), 'components/profiles/profiles.css'), 'utf8');
  assert.match(css, /@media \(max-width: 490px\)[\s\S]*min-height: 48px/);
  assert.match(css, /:focus-visible/);
});

test('reader fails closed as unavailable when pinned files are missing or tampered (including redirects)', async () => {
  const tampered = [{ ...orgTable, members: [{ ...orgTable.members[0], etag: '"wrong"' }] }, relTable, idTable, labelTable, redirectTable];
  const res = await searchOrganizationsWithReader(tampered, 'org:05b74a01798309ac');
  assert.equal(res.status, 'unavailable');
  // Tampered entity_redirects must fail closed (P2-3), not silently return []
  const tamperedRedirects = [orgTable, relTable, idTable, labelTable, { ...redirectTable, members: [{ ...redirectTable.members[0], etag: '"wrong"' }] }];
  const resRedir = await searchOrganizationsWithReader(tamperedRedirects, 'org:00ab9f04e705fba7');
  assert.equal(resRedir.status, 'unavailable');
});

test('real seed-v67 parquet reader round-trip via range requests', {
  skip: !process.env.SPICYENTITIES_PUBLIC67_DIR ? 'Set SPICYENTITIES_PUBLIC67_DIR to run against local seed-v67 parquet files' : false,
}, async () => {
  const dir = process.env.SPICYENTITIES_PUBLIC67_DIR;
  const allPinned = [...tables, searchEntitiesTable];
  const byUrl = new Map(allPinned.map(t => {
    const suffix = t.members[0].url.split('/releases/seed-v67-37f6048f37d4/')[1];
    return [t.members[0].url, { file: path.join(dir, suffix), member: t.members[0] }];
  }));
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const entry = byUrl.get(url);
    if (!entry) return new Response('not found', { status: 404 });
    const headers = new Headers(init?.headers);
    const ifMatch = headers.get('if-match');
    if (ifMatch && ifMatch !== entry.member.etag) return new Response('', { status: 412 });
    const m = /^bytes=(\d+)-(\d*)$/.exec(headers.get('range') ?? '');
    if (!m) return new Response('', { status: 400 });
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), entry.member.byteSize - 1) : entry.member.byteSize - 1;
    const fd = fs.openSync(entry.file, 'r');
    const buf = Buffer.alloc(end - start + 1);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    return new Response(buf, {
      status: 206,
      headers: {
        etag: entry.member.etag,
        'content-range': `bytes ${start}-${end}/${entry.member.byteSize}`,
      },
    });
  };
  try {
    const bci = await searchOrganizationsWithReader(tables, 'KAJUT9DFFJK2');
    assert.equal(bci.status, 'found');
    assert.equal(bci.matches[0].orgId, 'org:05b74a01798309ac');

    const nuveen = await searchOrganizationsWithReader(tables, 'CIK 0001311016');
    assert.equal(nuveen.status, 'found');
    assert.equal(nuveen.matches[0].orgId, 'org:0d61803a6f9d9655');

    const retired = await searchOrganizationsWithReader(tables, 'org:00ab9f04e705fba7');
    assert.equal(retired.status, 'found');
    assert.equal(retired.matches[0].status, 'merged');
    assert.equal(retired.matches[0].redirect.currentId, 'org:acd0877c70a6c19f');
    assert.equal(retired.matches[0].redirect.since, '2014-01-01');

    const portAward = await lookupOrganizationForAward(tables, portHeidenTx);
    assert.equal(portAward.status, 'found');
    assert.equal(portAward.attribution.orgId, 'org:3f35a448778e0cd8');
    assert.equal(portAward.attribution.assignment, 'snapshot_match');

    const west = await searchOrganizationsWithReader(tables, 'Westminster College');
    assert.equal(west.status, 'ambiguous');
    assert.equal(west.profileCount, 5);

    const floridaNow = await searchOrganizationsWithReader(tables, 'Florida College of Natural Health-Miami', { asOfDate: '2026-11-22' });
    assert.equal(floridaNow.status, 'empty');
    assert.equal(floridaNow.historicalCount, 1);

    const florida2016 = await searchOrganizationsWithReader(tables, 'Florida College of Natural Health-Miami', { asOfDate: '2016-01-01' });
    assert.equal(florida2016.status, 'found');
    assert.equal(florida2016.matches[0].orgId, 'org:1f35ae659276601c');

    // P1-1: exact matches past the 500-label prefix cap must still be returned!
    const national = await searchOrganizationsWithReader(tables, 'NATIONAL');
    assert.equal(national.status, 'ambiguous');
    assert.ok(
      national.matches.some(m => m.orgId === 'org:7caf9335e36db67d' && m.exactMatch === true && m.method === 'dba'),
      'Expected exact NATIONAL dba match org:7caf9335e36db67d despite >3,700 prefix hits',
    );
    assert.equal(national.matches[0].exactMatch, true);

    const delta = await searchOrganizationsWithReader(tables, 'DELTA');
    assert.equal(delta.status, 'ambiguous');
    assert.ok(
      delta.matches.some(m => m.orgId === 'org:da24aa20ae52f8c8' && m.exactMatch === true),
      'Expected exact DELTA match org:da24aa20ae52f8c8 despite >600 prefix hits',
    );
    assert.equal(delta.matches[0].exactMatch, true);

    // P2-3: tampered entity_redirects fails closed even on real parquet reads
    const tamperedRedir = [orgTable, relTable, idTable, labelTable, { ...redirectTable, members: [{ ...redirectTable.members[0], etag: '"wrong"' }] }];
    const badRedirRes = await searchOrganizationsWithReader(tamperedRedir, 'org:00ab9f04e705fba7');
    assert.equal(badRedirRes.status, 'unavailable');
  } finally {
    globalThis.fetch = prevFetch;
  }
});
