import {
  childConditions, connectionFilters, connectionLabel, defaultColumns, ensureTableMembers,
  isIncomingJoin, pretty, related, supportingSection, uniqueTables,
  type Collection, type Dataset, type Join, type Row,
} from './catalog';
import {forwardLinks, validConnection, type Connection, type Navigation} from './navigation';
import {matchesFilters, validateFilterValue} from './filter-values';
import {organizationSections, organizations} from './organization-profiles';
import {profileRoute, type ProfileRoute} from './profile-keys';
import type {ProfileSection} from './profile-types';
import {bindLookupMembers} from './record-lookup';
import {subjectBinding, versionBound} from './reader-binding';
import {renewTableVersion, type ReadRequest} from './reader';

export type Section = ProfileSection & {connection?: Connection; navigation?: Navigation};

const labels: Record<string,string> = {
  member_terms: 'Service history', congress_bills: 'Sponsored bills', bill_cosponsors: 'Cosponsors',
  committee_assignments: 'Committee assignments', member_votes: 'Votes', amendments: 'Amendments',
  bill_actions: 'Actions', bill_versions: 'Versions',
  roll_call_votes: 'Roll call votes', bill_committees: 'Committees', bill_sections: 'Sections',
  bill_publisher_summaries: 'Publisher summaries', bill_subjects: 'Subjects',
  scorecard_member_ratings: 'Scores and grades', scorecard_member_item_results: 'Scored actions',
  scorecard_items: 'What was scored', scorecard_members: 'Members scored',
  scorecard_metrics: 'Scoring categories', scorecard_methodologies: 'How scores were calculated',
  scorecard_action_comparisons: 'Published credit and official votes',
  scorecard_metric_items: 'Scoring rules for each action', scorecard_metric_components: 'Score components',
};
const reverseLabels: Record<string,string> = {
  resolved_scorecard_member_links_members: 'Scorecards',
  resolved_scorecard_item_links_congress_bills: 'Scorecard items',
  resolved_scorecard_item_links_roll_call_votes: 'Scorecard items',
  meeting_bills: 'Committee meetings', bill_related_bills: 'Bills referencing this bill',
  vote_documents: 'Vote documents', citation_recorded_targets: 'Recorded citations',
  meeting_committees: 'Meetings listing this committee',
  fec_relationship_subject: 'Relationships as subject', fec_relationship_object: 'Relationships as object',
  register_supporting_documents: 'Federal Register notices listing this supporting document',
  law_section_parent: 'Sections under this section',
};
const previewFields: Record<string,string[]> = {
  spicyentities_relationships: ['relationship_type','subject_system','subject_identifier','object_entity_id','role_detail','valid_from','valid_through'],
  spicyentities_labels: ['entity_kind','label_kind','label','valid_from','valid_through','tenure'],
  spicyentities_redirects: ['superseded_id','entity_kind','current_id','reason','since'],
  spicyentities_identifiers: ['entity_kind','source_system','source_identifier','is_primary','valid_from','valid_through'],
  usaspending_transactions: ['award_key','recipient_name','recipient_uei','action_date','federal_action_obligation'],
  irs990_filings: ['organization_name','tax_period','return_type'],
  irs990_grants: ['ein','recipient_ein','recipient_name','purpose'],
  agenda_item_proceedings: ['rin','evidence_date','evidence_id'],
  lifecycle_events: ['stage','event_date','document_id'],
  rule_targets: ['docket_id','cfr_ref','cfr_title','cfr_part','rin','evidence_id'],
  rulemaking_lifecycles: ['agency_code','kind','outcome'],
  comment_periods: ['docket_ids','open_date','close_date'],
  member_terms: ['term_start','term_end','term_state','term_party','term_type','term_district'],
  congress_bills: ['title','introduced_date','sponsor_bioguide_id'],
  committee_assignments: ['committee_name','name_first','name_last','position','position_basis','entry_label','chamber','congress'],
  member_votes: ['vote_date','position','chamber','roll_number','member_name','bioguide_id'],
  committee_meetings: ['title','meeting_date','meeting_type'],
  house_activity_reports: ['title','date_issued'],
  bill_committees: ['name','chamber'],
  bill_actions: ['action_text','action_date'],
  amendments: ['purpose','submitted_date','sponsor_bioguide_id','amended_bill_id','amended_amendment_id'],
  bill_cosponsors: ['full_name','bioguide_id','sponsorship_date','sponsorship_withdrawn_date'],
  bill_versions: ['label','version_date'], bill_sections: ['heading','section_number'],
  bill_publisher_summaries: ['action_date','action_desc','summary_version_code'],
  bill_summaries: ['version_code','audience'], bill_subjects: ['policy_area','subject_count'],
  roll_call_votes: ['vote_date','question','result','bill_id','vote_title','vote_desc',
    'vote_question_text','vote_day','conflict_count','chamber','roll_number'],
  fec_candidate_history: ['name','cycle','party','office','office_state'],
  sam_entities: ['legal_business_name','state','registration_status','registration_date','registration_expiration_date'],
  lobbying_activities: ['general_issue_code','general_issue_code_display'],
  scorecard_items: ['title','item_kind_text','item_date_text','chamber_text','publisher_position_text','roll_number_text'],
  scorecard_member_ratings: ['value_text','value_number','value_status_text','rank_text'],
  scorecard_member_item_results: ['metric_id','action_text','result_text','contribution_text','eligibility_text','counts_toward_metric'],
  scorecard_action_comparisons: ['publisher_action_text','publisher_credit_text','official_position_text','comparison_status'],
  scorecard_metric_items: ['publisher_position_text','weight_text','counts_toward_metric'],
  scorecard_members: ['member_name','chamber_text','state','party'],
  scorecard_metrics: ['name','chamber_text'],
  scorecard_member_links: ['resolution_status','source_snapshot_id','bioguide_id'],
  scorecard_item_links: ['resolution_status','source_snapshot_id','bill_id','vote_id','amendment_id'],
};

const unavailableConnection = 'This connection is unavailable for the selected publication.';
function readable(table: Dataset) {
  return table.recordsAvailable !== false &&
    ['current', 'older-publication', 'undocumented'].includes(table.metadataState);
}

// The reader compares literal values. A reverse lookup cannot apply trim or case
// folding to stored child values, even when the parent ID looks normalized.
function literalJoin(join: Join, parent: Dataset, child: Dataset) {
  if (!childConditions(join, child)) return false;
  if (join.normalization !== undefined) {
    for (const ops of [join.normalization?.child_transforms, join.normalization?.parent_transforms]) {
      if (!Array.isArray(ops) || ops.length !== join.child_columns.length ||
          !ops.every(op => op === 'identity' || op === 'cast_varchar')) return false;
    }
  }
  return join.child_columns.every((column,i) => {
    const from = parent.columns.find(c => c.name === join.parent_columns[i])?.type;
    const to = child.columns.find(c => c.name === column)?.type;
    return from === to || (from === 'VARCHAR' && to === 'DATE') ||
      (to === 'VARCHAR' && !!from && /^U?(?:TINYINT|SMALLINT|INTEGER|BIGINT)$/.test(from));
  });
}

export function profileSections(collection: Collection, route: ProfileRoute, row: Row | null): Section[] {
  if (!('href' in route)) return [];
  const byId = uniqueTables(collection.tables);
  const source = byId.get(route.id);
  if (!source) return [];
  if (route.kind === 'collection') {
    const group = profileRoute(source, route.filters, 'collection');
    return group.kind === 'collection'
      ? [{id: source.id, table: source, filters: group.filters, label: source.label,
        preparedIndex: source.id + '.' + group.filters[0].column}] : [];
  }
  if (!row || profileRoute(source, route.filters).kind !== 'profile' ||
      !matchesFilters(row, route.filters, source.columns)) return [];
  if (source.id === organizations) return organizationSections(byId, row);
  const sections: Section[] = [];
  // Join order determines field pairing. The entire declared key must participate.
  const key = new Set(route.filters.map(f => f.column));
  const complete = (columns: string[]) => columns.length === key.size &&
    new Set(columns).size === key.size && columns.every(c => key.has(c) && Object.hasOwn(row,c));
  const direct = new Set<string>();
  const incoming = related(source.id, collection.joins).filter(join =>
    isIncomingJoin(join,source.id) && join.completeKey?.parent === true && complete(join.parent_columns) &&
    join.child_columns.length === key.size && new Set(join.child_columns).size === key.size);
  for (const join of incoming) {
    // A workbook ID and cycle can point at a different person.
    if (source.id==='fec_candidate_history' && join.child==='fec_election_results') continue;
    const table = byId.get(join.child);
    if (!table || supportingSection(table)) continue;
    const filters = connectionFilters(join, source.id, row);
    const valid = filters && literalJoin(join, source, table) && filters.every(f => {
      const column = table.columns.find(c => c.name === f.column);
      return column && validateFilterValue(f.value, column.type).ok;
    });
    const unavailable = !readable(table) || join.directions?.reverse?.available !== true ? unavailableConnection
      : !valid ? 'This relationship requires a comparison the record reader cannot verify.' : undefined;
    let label = connectionLabel(join, labels[table.id] ?? table.label);
    if (table.id === 'bill_cosponsors' && source.id === 'members') label = 'Cosponsored bills';
    if (source.id === 'committees' && table.id === 'bill_committees') label = 'Bill referrals';
    const peers = incoming.filter(j => j.child === join.child && j !== join);
    let id = table.id;
    if (peers.length) {
      const role = join.child_columns.filter((c,i) => peers.some(j => j.child_columns[i] !== c));
      const qualifiers = Object.entries(join.child_filter ?? {}).map(([column,value]) => pretty(column) + ' ' + value);
      if (source.id === 'committees' && table.id === 'committee_assignments') {
        label = role.includes('parent_system_code') ? 'Subcommittee assignments' : 'Committee assignments';
      } else if (role.length) label += ' · ' + role.map(pretty).join(', ');
      if (qualifiers.length) label += ' · ' + qualifiers.join(', ');
      id += ':' + JSON.stringify([join.child_columns,join.parent_columns,join.child_filter]);
    }
    if (!unavailable && !join.child_filter)
      direct.add(JSON.stringify([table.id, join.child_columns, join.parent_columns]));
    const preparedIndex = !unavailable && !join.child_filter && !join.normalization &&
      join.directions?.forward?.available && filters?.length === 1 ? table.id + '.' + filters[0].column : undefined;
    sections.push({id, label, table, filters:filters ?? [], unavailable, preparedIndex});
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
    if (spec.candidates) continue;
    const table = byId.get(spec.source);
    if (!table || supportingSection(table)) continue;
    spec.targets.forEach((target, index) => {
      if (target.table !== source.id || target.completeKey !== true || !complete(target.columns)) return;
      // A direct row recipe can repeat a scalar join. Keep distinct roles, array
      // references and guarded recipes, even when they share a destination.
      if (spec.mode === 'row' && !target.guards.length) {
        const columns = target.keys.map(({parts}) => {
          const [field] = parts;
          if (parts.length === 1 && field.from === 'row' && field.path.length === 1 &&
              !field.transform && !field.literal) return field.path[0];
        });
        if (direct.has(JSON.stringify([table.id, columns, target.columns]))) return;
      }
      const connection = {id: spec.id, target: index, values: target.columns.map(c => String(row[c]))};
      const available = readable(table) && spec.available && target.available &&
        target.directions?.reverse.available && validConnection(connection);
      let label = reverseLabels[spec.id] ?? table.label;
      if (sections.some(s => s.label === label)) label += ' · ' + pretty(spec.id);
      sections.push({id: spec.id + '-' + index, label, table, filters: [],
        connection, navigation: spec, unavailable: available ? undefined :
          target.unavailableReason ?? spec.unavailableReason ?? 'Source connection unavailable.'});
    });
  }
  const priority = Object.keys(labels);
  if (source.id === 'members') priority.splice(priority.indexOf('amendments')+1,0,'scorecard_member_links');
  const rank = (s: Section) => {
    const i=priority.indexOf(s.table.id==='scorecard_member_links' ? s.table.id : s.id);
    return i<0 ? priority.length : i;
  };
  const ids = new Set<string>(), conflicts = new Set<string>();
  for (const {id} of sections) {
    if (ids.has(id)) conflicts.add(id);
    ids.add(id);
  }
  return sections.filter(s=>!conflicts.has(s.id)).sort((a,b) => rank(a) - rank(b));
}

export function sectionBinding(section: Section): string {
  return JSON.stringify([subjectBinding(section.table), section.table.recordIdentity, section.id,
    section.filters, section.preparedIndex, section.connection, section.navigation, section.unavailable]);
}

/** Bind on the first read. All continuations use those same versions, even after Stop. */
export async function sectionRequest(section: Section, cursor: number, pinned?: Dataset, signal?: AbortSignal,
  parent?: Dataset): Promise<ReadRequest> {
  if (section.unavailable || (!section.filters.length && !section.connection)) throw Error('No qualified connection.');
  const table = pinned ?? await bindLookupMembers(await ensureTableMembers(section.table, signal), signal);
  signal?.throwIfAborted();
  if (!versionBound(table) || table.id !== section.table.id) throw Error('Reload the catalog to verify this publication.');
  // The worker checks only the child. Renew the prepared parent before a fallback scan.
  if (parent && parent.id !== table.id) await renewTableVersion(parent, signal);
  // A continuation can skip an entire earlier file. Validate those files as well.
  if (pinned && table.members.length > 1) await renewTableVersion(table, signal);
  signal?.throwIfAborted();
  const fields = previewFields[table.id] ?? defaultColumns(table);
  const columns = [...new Set([...(table.recordIdentity?.columns ?? []), ...fields])]
    .filter(name => table.columns.some(c => c.name === name));
  return {table, columns, cursor, limit: 10, maxScanRows: 250000,
    filters: section.filters, connection: section.connection, navigation: section.navigation};
}
