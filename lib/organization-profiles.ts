import type { Dataset, Row } from './catalog';
import type { ProfileSection, SectionPage } from './profile-types';
import { DATA_BASE } from './publication-evidence';
import release from './organization-release.json' with {type:'json'};

export const organizations = 'spicyentities_organizations';
export const organizationId = /^org:[a-f0-9]{16}$/;
export const relationships = 'spicyentities_relationships';
export const identifiers = 'spicyentities_identifiers';
export const entityLabels = 'spicyentities_labels';
export const entityRedirects = 'spicyentities_redirects';
export const searchEntitiesId = 'spicyentities_search';

export const ORGANIZATION_RELEASE_ID = release.releaseId;
export const ORGANIZATION_MANIFEST_SHA256 = release.manifestSha256;
export const ORGANIZATION_LOCK_SHA256 = release.lockSha256;
export const ORGANIZATION_LOOKUP_DATE = release.lookupDate;

export type SourceState = 'current' | 'historical' | 'verified-empty' | 'unavailable';

export const ORGANIZATION_ISSUER_LABELS: Record<string, string> = {
  sam: 'UEI (SAM.gov)',
  ein: 'EIN (tax ID)',
  sec: 'SEC CIK',
  fec_committee: 'FEC committee ID',
  lei: 'LEI',
  ipeds_unitid: 'IPEDS Unit ID',
  ipeds_unitid_previous: 'Previous IPEDS Unit ID',
  ipeds_system: 'IPEDS System ID',
  opeid: 'OPEID',
  fdic_cert: 'FDIC Cert',
  ror: 'ROR ID',
  wikidata_org: 'Wikidata ID',
  lcnaf: 'LCNAF',
  house_committee: 'House committee code',
  thomas_committee: 'THOMAS committee code',
  federal_agencies: 'Federal agency slug',
  federal_register_agency: 'Federal Register agency',
  regulations_gov_agency: 'Regulations.gov agency',
  courtlistener_court: 'CourtListener court ID',
  pacer_pcl_court: 'PACER court ID',
  fjc_court_label: 'FJC court label',
  federal_hierarchy_org: 'Federal hierarchy org ID',
  fpds_agency: 'FPDS agency code',
  ecfr_agency: 'eCFR agency code',
  opm_subelement: 'OPM subelement code',
};

export const OPTIONAL_COLLECTIONS = [
  { id: 'parents', label: 'Parent claims', tableIds: ['organization_parents', 'entity_parents'] },
  { id: 'comments', label: 'Rulemaking comments', tableIds: ['rulemaking_comments', 'comment_entities'] },
  { id: 'lobbying', label: 'Lobbying filings', tableIds: ['lobbying_entity_links', 'lobbying_client_links'] },
  { id: 'graph', label: 'Relationship graph', tableIds: ['entity_graph_edges'] },
] as const;

export type OptionalCollectionKey = typeof OPTIONAL_COLLECTIONS[number]['id'];

export function optionalCollectionStates(tables: Map<string, Dataset | undefined>): Record<OptionalCollectionKey, SourceState> {
  const result = {} as Record<OptionalCollectionKey, SourceState>;
  for (const item of OPTIONAL_COLLECTIONS) {
    const present = item.tableIds.map(id => tables.get(id)).find((t): t is Dataset => !!t && t.recordsAvailable !== false);
    if (!present) {
      result[item.id] = 'unavailable';
    } else if (present.metadataState === 'older-publication') {
      result[item.id] = 'historical';
    } else if (present.metadataState === 'current' || present.metadataState === 'undocumented') {
      result[item.id] = 'current';
    } else {
      result[item.id] = 'unavailable';
    }
  }
  return result;
}

type ReleaseEntry = {
  rows: number;
  bytes: number;
  sha256: string;
  etag: string;
  path: string;
  columns: Record<string, string>;
};

// This public release is independent of the SpicyGov data generations. The
// existing reader sends If-Match on every range using the reviewed object ETag.
function buildPublishedDataset(
  name: string,
  entry: ReleaseEntry,
  id: string,
  key: string[],
  label: string,
  summary: string,
): Dataset {
  const {rows, bytes, columns, etag, sha256, path} = entry;
  const url = DATA_BASE + '/spicyentities/' + release.prefix + '/' + path;
  return {
    id, label, group:'Organizations', family:'spicyentities', kind:'published', rows, bytes,
    summary, published:release.publishedAt, publicationIdentity:'sha256:' + release.manifestSha256,
    coverage:'SpicyEntities public data only (lookup date ' + release.lookupDate + '). Coverage varies by source and reporting period.',
    recordIdentity:{basis:'declared_main_key', columns:key, uniqueness:'unknown'},
    members:[{url, rows, byteSize:bytes, etag, sha256:'sha256:' + sha256}],
    columns:Object.entries(columns).map(([col,type]) => ({name:col, type, description:''})),
    metadataState:'current', inputs:[], modelGenerated:false, connectionNotes:[],
    sources:[{id:name, name:'SpicyEntities ' + release.prefix.split('/')[1] + ' · ' + name + ' (Parquet)',
      kind:'published', note:release.releaseId, url}],
  };
}

function published(name: keyof typeof release.tables, id: string, key: string[], label: string, summary: string): Dataset {
  return buildPublishedDataset(name, release.tables[name], id, key, label, summary);
}

const pinned = [
  published('organization_crosswalk', organizations, ['org_id'], 'Organization profiles',
    'Open an organization by ID, name, former name, or issuer ID to explore its public identifiers, possible hearing links and records from other sources.'),
  published('projected_relationships', relationships, ['relationship_key'], 'Public relationships',
    'Links between people and organizations in public records, including past relationships.'),
  published('entity_identifiers', identifiers, ['entity_kind','source_system','source_identifier'], 'Public identifiers',
    'Identifiers reported by each source for people and organizations, with dates where available.'),
  published('entity_labels', entityLabels, ['entity_id','label_kind','label','tenure'], 'Public names & aliases',
    'Approved canonical, former, DBA, and alias names for public entities, with validity dates where available.'),
  published('entity_redirects', entityRedirects, ['superseded_id'], 'ID redirects',
    'Redirects from retired, merged, or duplicate public entity IDs to their successor IDs.'),
];

export const searchEntitiesTable: Dataset = buildPublishedDataset(
  'search_entities',
  release.searchTable,
  searchEntitiesId,
  ['source_id', 'member_key'],
  'Unified entity search index',
  'Sorted public search index over publishable organizations, people, labels, identifiers, and redirects.',
);

const allPinned = [...pinned, searchEntitiesTable];

export function withOrganizationTables(tables: Dataset[]) {
  // A conflicting catalog entry cannot stand in for one of the pinned files.
  const others = tables.filter(table => !pinned.some(t => t.id === table.id) && table.id !== searchEntitiesId);
  return others.length === tables.length ? [...others, ...pinned] : others;
}

export function pinnedEntityFile(table: Dataset) {
  const selected = allPinned.find(t => t.id === table.id);
  return !!selected && selected.publicationIdentity === table.publicationIdentity &&
    table.rows === selected.rows && table.bytes === selected.bytes &&
    table.members.length === 1 && table.members[0].url === selected.members[0].url &&
    table.members[0].sha256 === selected.members[0].sha256 && table.members[0].etag === selected.members[0].etag;
}

// See docs/organization-profiles.md. Keep disputed attributions out of the
// profile without changing the published relationships or redirecting any IDs.
const disputed = new Map([
  ['org:2ad17000e376c3b4', 'The Georgia registration and the Washington policy institute share a similar name.'],
  ['org:5fb75628fc28fe74', 'The New Jersey company and the Washington policy group share a similar name.'],
  ['org:1984c6bedf139c9c', 'This Minnesota registration does not establish a link to the national office.'],
]);

// Reviewed House oath correction (event 118599, listing 0b2f7030a643fa32):
// "No, but took Oath" is an explicit negative and must never produce a
// recipient/organization path even if an older relationship table is supplied.
const CORRECTED_HEARING_EVENTS = new Set(['118599']);
const CORRECTED_WITNESS_LISTINGS = new Set(['0b2f7030a643fa32']);

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return false;
  const parsed = new Date(trimmed + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === trimmed;
}

export function isCorrectedHearingListing(row: Row): boolean {
  const subject = typeof row.subject_identifier === 'string' ? row.subject_identifier.trim() : '';
  const key = typeof row.relationship_key === 'string' ? row.relationship_key : '';
  const eventId = typeof row.house_event_id === 'string' || typeof row.house_event_id === 'number' || typeof row.house_event_id === 'bigint'
    ? String(row.house_event_id).trim() : '';
  const witnessKey = typeof row.witness_key === 'string' ? row.witness_key.trim() : '';
  if (CORRECTED_WITNESS_LISTINGS.has(subject) || CORRECTED_WITNESS_LISTINGS.has(witnessKey)) return true;
  if (CORRECTED_HEARING_EVENTS.has(eventId)) return true;
  for (const listing of CORRECTED_WITNESS_LISTINGS) {
    if (key.includes(listing)) return true;
  }
  return false;
}

export function isHistoricalDateWindow(row: Row, lookupDate = ORGANIZATION_LOOKUP_DATE): boolean {
  const validThrough = typeof row.valid_through === 'string' ? row.valid_through.slice(0, 10) : '';
  return isValidIsoDate(validThrough) && validThrough < lookupDate;
}

export function sectionSourceState(section: ProfileSection, page?: SectionPage, lookupDate = ORGANIZATION_LOOKUP_DATE): SourceState {
  if (section.unavailable) return 'unavailable';
  if (section.table.recordsAvailable === false || ['missing', 'incompatible', 'unavailable'].includes(section.table.metadataState)) {
    return 'unavailable';
  }
  if (section.table.metadataState === 'older-publication') return 'historical';
  if (page?.status === 'ready' && page.done && page.rows.length === 0 && !page.hasPrevious) {
    return 'verified-empty';
  }
  if (page?.status === 'ready' && page.rows.length > 0 && page.rows.every(r => isHistoricalDateWindow(r, lookupDate))) {
    return 'historical';
  }
  return 'current';
}

export function organizationSections(tables: Map<string, Dataset | undefined>, row: Row): ProfileSection[] {
  const source = tables.get(organizations);
  const id = row.org_id;
  if (!source || !pinnedEntityFile(source) || typeof id !== 'string' || !organizationId.test(id) ||
      row.audience !== 'publishable') return [];

  const status = typeof row.status === 'string' ? row.status : '';
  const active = status === 'active';
  const sections: ProfileSection[] = [];
  const parent = source;
  function add(target: string, label: string, criteria: Record<string,string>, hold?: string) {
    const table = tables.get(target);
    const filters = Object.entries(criteria).map(([column,value]) => ({column,value}));
    const isPinnedEntity = target === identifiers || target === relationships ||
      target === entityLabels || target === entityRedirects;
    const valid = table && table.recordsAvailable !== false && ['current','undocumented'].includes(table.metadataState) &&
      (isPinnedEntity ? pinnedEntityFile(table) : true) &&
      filters.every(f => table.columns.filter(c => c.name === f.column).length === 1 &&
        table.columns.some(c => c.name === f.column && c.type === 'VARCHAR'));
    sections.push({id:target + ':' + label, label, filters, table:table ?? parent,
      unavailable:hold ?? (valid ? undefined : 'This source or its matching field is unavailable for this release.')});
  }

  // Retired, merged, duplicate, split, or inactive records keep their own ID
  // and link any recorded successor without assigning activity to them.
  if (!active) {
    if (status === 'merged' || status === 'duplicate') {
      add(entityRedirects, 'Redirect to current ID', {superseded_id:id});
    }
    add(entityLabels, 'Known names & former names', {entity_kind:'organization', entity_id:id});
    add(identifiers, 'Source identifiers', {entity_kind:'organization', org_id:id});
    return sections;
  }

  // An organization named in a committee filing is not necessarily a committee.
  const object = {object_kind:'organization', object_entity_id:id, audience:'publishable'};
  const reason = disputed.get(id);
  add(relationships, 'Possible hearing links', {...object, relationship_type:'testified_representing',
    subject_system:'ct_witness_appearance'}, reason && 'Hearing links are withheld for review. ' + reason);
  add(relationships, 'Possible committee links', {...object, relationship_type:'connected_organization',
    subject_system:'fec_committee'});
  if (typeof row.fec_committee_id === 'string' && /^C\d{8}$/.test(row.fec_committee_id)) {
    add('fec_committee_history', 'Committee history', {committee_id:row.fec_committee_id});
    add(relationships, 'Organizations named by this committee', {subject_entity_id:id, subject_kind:'organization',
      subject_system:'fec_committee', relationship_type:'connected_organization', audience:'publishable'});
  }
  if (typeof row.uei === 'string' && /^[A-Z0-9]{12}$/.test(row.uei)) {
    add('usaspending_transactions', 'Award transactions', {recipient_uei:row.uei});
    add('usaspending_recipients', 'Award recipient records', {uei:row.uei});
    add('sam_entities', 'Federal registrations', {uei:row.uei});
  }
  if (typeof row.ein === 'string' && /^\d{9}$/.test(row.ein)) {
    add('irs990_filings', 'Form 990 filings', {ein:row.ein});
    add('irs990_grants', 'Grants reported as filer', {ein:row.ein});
    add('irs990_grants', 'Grants reported as recipient', {recipient_ein:row.ein});
  }
  if (typeof row.sec_cik === 'string' && /^\d{10}$/.test(row.sec_cik)) {
    add('sec_filings', 'SEC filings', {cik:row.sec_cik});
    add('sec_reported_facts', 'SEC reported facts', {cik:row.sec_cik});
  }
  add(entityLabels, 'Known names & former names', {entity_kind:'organization', entity_id:id});
  add(identifiers, 'Source identifiers', {entity_kind:'organization', org_id:id});
  return sections;
}

export type OrganizationReturnContext = {
  href: string;
  orgId: string;
  canonicalName: string;
  lookupDate: string;
  releaseId: string;
  recipientUei?: string;
};

export function validateOrganizationReturn(raw: unknown): OrganizationReturnContext | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.orgId !== 'string' || !organizationId.test(obj.orgId)) return undefined;
  if (typeof obj.href !== 'string' || !obj.href.startsWith('/?table=' + organizations + '&')) return undefined;
  if (typeof obj.canonicalName !== 'string' || !obj.canonicalName.trim() || obj.canonicalName.length > 300) return undefined;
  if (!isValidIsoDate(obj.lookupDate)) return undefined;
  if (typeof obj.releaseId !== 'string' || !obj.releaseId.startsWith('urn:spicyentities:release:')) return undefined;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(obj.href.slice(2));
    if (params.size !== 3 || params.get('table') !== organizations || params.get('view') !== 'profile') return undefined;
    const where = JSON.parse(params.get('where') ?? 'null');
    if (!Array.isArray(where) || where.length !== 1 || where[0]?.column !== 'org_id' || where[0]?.value !== obj.orgId) return undefined;
  } catch {
    return undefined;
  }
  const recipientUei = typeof obj.recipientUei === 'string' && /^[A-Z0-9]{12}$/.test(obj.recipientUei)
    ? obj.recipientUei : undefined;
  return {
    href: obj.href,
    orgId: obj.orgId,
    canonicalName: obj.canonicalName.trim(),
    lookupDate: obj.lookupDate,
    releaseId: obj.releaseId,
    ...(recipientUei ? {recipientUei} : {}),
  };
}

export function buildOrganizationProfileHref(orgId: string): string | undefined {
  if (!organizationId.test(orgId)) return undefined;
  return '/?' + new URLSearchParams({
    table: organizations,
    where: JSON.stringify([{column: 'org_id', value: orgId}]),
    view: 'profile',
  });
}
