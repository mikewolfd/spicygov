import {
  connectionFilters, defaultColumns, ensureTableMembers, supportingSection,
  type Collection, type Dataset, type Row,
} from './catalog';
import {forwardLinks, validConnection, type Connection, type Navigation} from './navigation';
import {profileRoute, type ProfileRoute} from './profile-keys';
import type {ProfileSection} from './profile-types';
import {bindLookupMembers} from './record-lookup';
import {subjectBinding, versionBound} from './reader-binding';
import {renewTableVersion, type ReadRequest} from './reader';

export type Section = ProfileSection & {connection?: Connection; navigation?: Navigation};

const labels: Record<string,string> = {
  member_terms: 'Service history', congress_bills: 'Sponsored bills', bill_cosponsors: 'Cosponsors',
  committee_assignments: 'Committee assignments', member_votes: 'Votes', amendments: 'Amendments',
  house_activity_reports: 'House activity reports', bill_actions: 'Actions', bill_versions: 'Versions',
  roll_call_votes: 'Roll call votes', bill_committees: 'Committees', bill_sections: 'Sections',
  bill_publisher_summaries: 'Publisher summaries', bill_subjects: 'Subjects',
};
const reverseLabels: Record<string,string> = {
  resolved_scorecard_member_links_members: 'Scorecard links',
  resolved_scorecard_item_links_congress_bills: 'Scorecard references',
  meeting_bills: 'Committee meetings', bill_related_bills: 'Bills referencing this bill',
  vote_documents: 'Vote documents', citation_recorded_targets: 'Recorded citations',
};
const previewFields: Record<string,string[]> = {
  member_terms: ['term_start','term_end','term_state','term_party','term_type','term_district'],
  congress_bills: ['title','introduced_date','sponsor_bioguide_id'],
  committee_assignments: ['committee_name','position','position_basis','entry_label','chamber','congress'],
  member_votes: ['vote_date','position','chamber','roll_number'],
  house_activity_reports: ['title','date_issued'],
  bill_actions: ['action_text','action_date'],
  amendments: ['purpose','submitted_date','sponsor_bioguide_id','amended_bill_id'],
  bill_cosponsors: ['full_name','bioguide_id','sponsorship_date','sponsorship_withdrawn_date'],
  bill_versions: ['label','version_date'], bill_sections: ['heading','section_number'],
  bill_publisher_summaries: ['action_date','action_desc','summary_version_code'],
  bill_summaries: ['version_code','audience'], bill_subjects: ['policy_area','subject_count'],
  roll_call_votes: ['vote_date','question','result'],
  fec_candidate_history: ['name','cycle','party','office','office_state'],
  sam_entities: ['legal_business_name','state','registration_status','registration_date','registration_expiration_date'],
  scorecard_member_links: ['resolution_status','source_snapshot_id'],
  scorecard_item_links: ['resolution_status','source_snapshot_id'],
};

export function profileSections(collection: Collection, route: ProfileRoute, row: Row | null): Section[] {
  if (!('href' in route)) return [];
  const byId = new Map(collection.tables.map(t => [t.id, t]));
  const source = byId.get(route.id);
  if (!source) return [];
  if (route.kind === 'collection') {
    const group = profileRoute(source, route.filters, 'collection');
    return group.kind === 'collection'
      ? [{id: source.id, table: source, filters: group.filters, label: source.label}] : [];
  }
  if (!row || !['members','congress_bills'].includes(source.id)) return [];
  const sections: Section[] = [];
  const key = route.filters[0];
  // The complete native key must be the link. A district match describes geography.
  if (route.filters.length !== 1 || row[key.column] !== key.value) return [];
  for (const join of collection.joins) {
    if (join.parent !== source.id || join.parent_columns.length !== 1 ||
        join.parent_columns[0] !== key.column || join.completeKey?.parent === false) continue;
    const table = byId.get(join.child);
    if (!table || supportingSection(table)) continue;
    const filters = connectionFilters(join, source.id, row);
    if (!filters) continue;
    const secondary = join.child_columns[0];
    const alternate = secondary === 'recital_bill_id' || secondary === 'title_bill_id';
    let label = labels[table.id] ?? table.label;
    if (table.id === 'bill_cosponsors' && source.id === 'members') label = 'Cosponsored bills';
    if (alternate) label += secondary === 'recital_bill_id' ? ' · recital' : ' · title';
    const id = alternate ? table.id + '-' + secondary : table.id;
    const unavailable = join.directions?.reverse?.available !== true || table.recordsAvailable === false
      ? 'This connection is unavailable for the selected publication.' : undefined;
    sections.push({id, label, table, filters, unavailable});
  }
  for (const spec of collection.navigation ?? []) {
    if (spec.id === 'member_fec_ids' && spec.source === source.id && spec.available) {
      for (const {target, filters} of forwardLinks(spec, row)) {
        if (target.table !== 'fec_candidate_history' || !target.available || !target.directions?.forward.available) continue;
        const table = byId.get(target.table);
        if (!table || profileRoute(table, filters, 'collection').kind !== 'collection') continue;
        sections.push({id: spec.id + '-' + filters[0].value, label: 'Candidate history · ' + filters[0].value, table, filters});
      }
    }
    // Reverse array and guarded references must use the reader's declared recipe.
    if (!Object.hasOwn(reverseLabels, spec.id) || spec.candidates) continue;
    const table = byId.get(spec.source);
    if (!table || supportingSection(table)) continue;
    spec.targets.forEach((target, index) => {
      if (target.table !== source.id || !target.completeKey || target.columns.length !== 1 ||
          target.columns[0] !== key.column) return;
      const connection = {id: spec.id, target: index, values: [key.value]};
      const available = spec.available && target.available && target.directions?.reverse.available && validConnection(connection);
      sections.push({id: spec.id + '-' + index, label: reverseLabels[spec.id], table, filters: [],
        connection, navigation: spec, unavailable: available ? undefined :
          target.unavailableReason ?? spec.unavailableReason ?? 'Source connection unavailable.'});
    });
  }
  const priority = Object.keys(labels);
  const rank = (s: Section) => priority.includes(s.id) ? priority.indexOf(s.id) : priority.length;
  return sections.sort((a,b) => rank(a) - rank(b));
}

export function sectionBinding(section: Section): string {
  return JSON.stringify([subjectBinding(section.table), section.table.recordIdentity, section.id,
    section.filters, section.connection, section.navigation, section.unavailable]);
}

/** Bind on the first read. All continuations use those same versions, even after Stop. */
export async function sectionRequest(section: Section, cursor: number, pinned?: Dataset, signal?: AbortSignal): Promise<ReadRequest> {
  if (section.unavailable || (!section.filters.length && !section.connection)) throw Error('No qualified connection.');
  const table = pinned ?? await bindLookupMembers(await ensureTableMembers(section.table, signal), signal);
  signal?.throwIfAborted();
  if (!versionBound(table) || table.id !== section.table.id) throw Error('Reload the catalog to verify this publication.');
  // A continuation can skip an entire earlier file. Validate those files as well.
  if (pinned && table.members.length > 1) await renewTableVersion(table, signal);
  signal?.throwIfAborted();
  const fields = previewFields[table.id] ?? defaultColumns(table);
  const columns = [...new Set([...(table.recordIdentity?.columns ?? []), ...fields])]
    .filter(name => table.columns.some(c => c.name === name));
  return {table, columns, cursor, limit: 10, maxScanRows: 250000,
    filters: section.filters, connection: section.connection, navigation: section.navigation};
}
