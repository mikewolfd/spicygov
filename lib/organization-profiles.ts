import type { Dataset, Row } from './catalog';
import type { ProfileSection } from './profile-types';
import { DATA_BASE } from './publication-evidence';
import release from './organization-release.json' with {type:'json'};

export const organizations = 'spicyentities_organizations';
export const organizationId = /^org:[a-f0-9]{16}$/;
const relationships = 'spicyentities_relationships';
const identifiers = 'spicyentities_identifiers';

// This public release is independent of the SpicyGov data generations. The
// existing reader sends If-Match on every range using the reviewed object ETag.
function published(name: keyof typeof release.tables, id: string, key: string[], label: string, summary: string): Dataset {
  const {rows, bytes, columns, etag, sha256} = release.tables[name];
  const url = DATA_BASE + '/spicyentities/' + release.prefix + '/' + name + '.parquet';
  return {
    id, label, group:'Organizations', family:'spicyentities', kind:'published', rows, bytes,
    summary, published:release.publishedAt, publicationIdentity:'sha256:' + release.manifestSha256,
    coverage:'SpicyEntities public data only. Coverage varies by source and reporting period.',
    recordIdentity:{basis:'declared_main_key', columns:key, uniqueness:'unknown'},
    members:[{url, rows, byteSize:bytes, etag, sha256:'sha256:' + sha256}],
    columns:Object.entries(columns).map(([name,type]) => ({name, type, description:''})),
    metadataState:'current', inputs:[], modelGenerated:false, connectionNotes:[],
    sources:[{id:name, name:'SpicyEntities ' + release.prefix.split('/')[1] + ' · ' + name + ' (Parquet)',
      kind:'published', note:release.releaseId, url}],
  };
}

const pinned = [
  published('organization_crosswalk', organizations, ['org_id'], 'Organization profiles',
    'Open an organization by ID to explore its public identifiers, possible hearing links and records from other sources.'),
  published('projected_relationships', relationships, ['relationship_key'], 'Public relationships',
    'Links between people and organizations in public records, including past relationships.'),
  published('entity_identifiers', identifiers, ['entity_kind','source_system','source_identifier'], 'Public identifiers',
    'Identifiers reported by each source for people and organizations, with dates where available.'),
];

export function withOrganizationTables(tables: Dataset[]) {
  // A conflicting catalog entry cannot stand in for one of the pinned files.
  const others = tables.filter(table => !pinned.some(t => t.id === table.id));
  return others.length === tables.length ? [...others, ...pinned] : others;
}

export function pinnedEntityFile(table: Dataset) {
  const selected = pinned.find(t => t.id === table.id);
  return selected && selected.publicationIdentity === table.publicationIdentity &&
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

export function organizationSections(tables: Map<string, Dataset | undefined>, row: Row): ProfileSection[] {
  const source = tables.get(organizations);
  const id = row.org_id;
  if (!source || !pinnedEntityFile(source) || typeof id !== 'string' || !organizationId.test(id) ||
      row.audience !== 'publishable' || row.status !== 'active') return [];

  const sections: ProfileSection[] = [];
  const parent = source;
  function add(target: string, label: string, criteria: Record<string,string>, hold?: string) {
    const table = tables.get(target);
    const filters = Object.entries(criteria).map(([column,value]) => ({column,value}));
    const valid = table && table.recordsAvailable !== false && ['current','undocumented'].includes(table.metadataState) &&
      (target === identifiers || target === relationships ? pinnedEntityFile(table) : true) &&
      filters.every(f => table.columns.filter(c => c.name === f.column).length === 1 &&
        table.columns.some(c => c.name === f.column && c.type === 'VARCHAR'));
    sections.push({id:target + ':' + label, label, filters, table:table ?? parent,
      unavailable:hold ?? (valid ? undefined : 'This source or its matching field is unavailable for this release.')});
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
  add(identifiers, 'Source identifiers', {entity_kind:'organization', org_id:id});
  return sections;
}
