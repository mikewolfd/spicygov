import { technicalKey, opaqueIdentifier, registrationSummary } from '../../lib/profile-details';
export { technicalKey, opaqueIdentifier, registrationSummary };
import { serviceCongresses } from '../../lib/profile-calendar';
import { VoteDetails, voteInfo } from './vote';
import { scorecardItemTitle } from '../../lib/scorecard-results';
import { ProfileLink } from './profile-link';
import { ScorecardRow, resultTables } from './scorecard-results';
export { ProfileLink } from './profile-link';
import { display, pretty, type Collection, type Dataset, type Row } from '../../lib/catalog';
import { amendmentLabel, billLabel, isBillId } from '../../lib/measure-label';
import { profileLinks } from '../../lib/profile-links';
import { profileForRow } from '../../lib/profile-keys';
import type { NavigateProfile } from '../../lib/profile-types';

export function relatedHref(collection: Collection, table: Dataset, row: Row, parent: string, field: string) {
  const route = profileLinks(collection, table)?.field(row, field);
  return route?.kind === 'profile' && route.id === parent ? route.href : undefined;
}

export const text = (value: unknown) => value == null ? '' : display(value);
export const joined = (...items: unknown[]) => items.map(text).filter(Boolean).join(' · ');
export function chamber(type: unknown) {
  return type === 'sen' ? 'U.S. Senate' : type === 'rep' ? 'U.S. House' : text(type);
}

export function committeeRole(row: Row) {
  const position = text(row.position);
  const note = row.entry_label === 'after_departure' ? 'Listed after departure'
    : row.entry_label === 'corrected' ? 'Corrected directory entry'
    : row.entry_label === 'no_congress_gov_code' ? 'No Congress.gov code' : text(row.entry_label);
  const basis = row.position_basis === 'inferred' ? 'inferred from directory order' : text(row.position_basis);
  return joined(note, position && basis ? position + ' (' + basis + ')' : position);
}

const firstLabel = (...items: unknown[]) =>
  items.find((v): v is string => typeof v === 'string' && !!v.trim())?.trim() ?? '';

// Register references sometimes carry the same date as the event. Keep any different date.
function datedReference(id:unknown,date:unknown) {
  const value=firstLabel(id);
  const suffix='@'+text(date);
  return date && value.length>suffix.length && value.endsWith(suffix) ? value.slice(0,-suffix.length) : value;
}

function billNumber(value: unknown) {
  const id = text(value);
  return isBillId(id) ? billLabel(id) : id;
}

function amendmentNumber(row: Row) {
  const id = amendmentLabel(text(row.amendment_id));
  // An amendment to another amendment is not necessarily a direct change to the bill.
  const target = amendmentLabel(text(row.amended_amendment_id)) || billNumber(row.amended_bill_id);
  return id && target ? id + ' to ' + target : id;
}

/** Keep source field order, opaque keys and title length out of the choice of heading. */
export function recordTitle(table: Dataset, row: Row) {
  let title = '';
  switch (table.id) {
    case 'spicyentities_organizations': title = firstLabel(row.canonical_name); break;
    case 'spicyentities_identifiers': title = joined(pretty(text(row.source_system)), row.source_identifier); break;
    case 'spicyentities_labels': title = joined(row.label, pretty(text(row.label_kind))); break;
    case 'spicyentities_redirects': title = joined(row.superseded_id, row.current_id ? '→ ' + text(row.current_id) : '', row.reason); break;
    case 'spicyentities_relationships':
      title = row.relationship_type === 'testified_representing'
        ? joined('Hearing listing', row.role_detail, text(row.valid_from).slice(0,4), row.subject_identifier)
        : joined(pretty(text(row.relationship_type)), row.subject_identifier, row.object_entity_id, text(row.valid_from).slice(0,4));
      break;
    case 'usaspending_transactions': title = joined(row.recipient_name, row.action_date, row.award_key); break;
    case 'irs990_filings': title = joined(row.organization_name, row.return_type, row.tax_period); break;
    case 'irs990_grants': title = joined(row.recipient_name, row.purpose, row.recipient_ein); break;
    case 'comment_periods': {
      const docket = Array.isArray(row.docket_ids) && row.docket_ids.length===1 && firstLabel(row.docket_ids[0]);
      const dates = row.open_date && row.close_date && row.open_date!==row.close_date
        ? text(row.open_date)+' to '+text(row.close_date) : row.close_date ?? row.open_date;
      title=joined('Derived comment window',docket ? 'Docket '+docket : '',dates);
      break;
    }
    case 'rule_targets': {
      const provision = row.cfr_title && row.cfr_part ? text(row.cfr_title)+' CFR part '+text(row.cfr_part) : row.cfr_ref;
      title=joined(row.docket_id && 'Docket '+text(row.docket_id),provision,row.rin && 'RIN '+text(row.rin),
        !provision && !row.rin ? row.evidence_id : '');
      break;
    }
    case 'agency_lifecycle_stats':
      title=joined(row.agency_code===null ? 'All agencies' : row.agency_code,
        row.stratum==='all' ? 'All eligible proceedings' : pretty(firstLabel(row.stratum)), 'Time to final rule'); break;
    case 'regulatory_agenda_items':
    case 'agenda_item_proceedings':
      title=joined(row.rin && 'RIN '+text(row.rin),table.id==='regulatory_agenda_items' ? 'Regulatory agenda' :
        'Linked proceeding',row.evidence_date,datedReference(row.evidence_id,row.evidence_date)); break;
    case 'proceedings':
      title=firstLabel(row.title) || joined(row.agency_code,pretty(firstLabel(row.current_stage)),row.rin) || table.label;
      break;
    case 'lifecycle_events':
      title=joined(pretty(firstLabel(row.stage)) || 'Rulemaking event',row.event_date,datedReference(row.document_id,row.event_date)); break;
    case 'rulemaking_lifecycles': {
      const kind = row.kind==='final_without_observed_proposal' ? 'Final rule without an observed proposal' :
        row.kind==='open' ? 'No outcome observed by cutoff' :
        row.kind==='no_anchor' ? 'No observed proposal or final rule' :
        row.kind==='companion' ? 'Same-day companion documents' :
        row.kind==='upload_pair' ? 'Proposal uploaded on final event date' :
        pretty(firstLabel(row.kind,row.outcome));
      title=joined(row.agency_code,kind || table.label);
      break;
    }
    case 'house_disclosure_filings':
      title = [row.prefix,row.first,row.last].filter(Boolean).join(' '); break;
    case 'administration_policy_bill_links':
      title = billNumber(row.bill_id) || firstLabel(row.bill); break;
    case 'fec_election_results':
      // The same worksheet ID can describe different ballot entries.
      title=joined(firstLabel(row.candidate_name) || table.label,row.source_cycle,row.office,row.state,row.stage);
      break;
    case 'fec_audit_findings': title=firstLabel(row.category_name,row.primary_category_name); break;
    case 'fec_legal_events': title=joined(pretty(firstLabel(row.event_type)),row.event_date_raw); break;
    case 'uscode_edition_sections': title=firstLabel(row.native_identifier) ? 'Section '+text(row.native_identifier) : ''; break;
    case 'gao_recommendations':
      title = joined(row.publication_title,row.status); break;
    case 'fjc_judges': title = [row.first_name, row.last_name].filter(Boolean).join(' '); break;
    case 'scorecard_items':
      title = scorecardItemTitle(row);
      break;
    case 'court_opinion_clusters': title=firstLabel(row.case_name,row.case_name_short,row.case_name_full); break;
    case 'member_terms': title = joined(chamber(row.term_type), row.term_state, row.term_start); break;
    case 'amendments': title = firstLabel(row.purpose, row.description, amendmentNumber(row)); break;
    case 'bill_publisher_summaries': title = firstLabel(row.action_desc); break;
    case 'bill_subjects': title = firstLabel(row.policy_area); break;
    case 'lobbying_filings':
    case 'lobbying_quarterly_profiles': {
      // Prepared filings can have the reporting period and type without either party name.
      const client = firstLabel(row.client_name);
      const registrant = firstLabel(row.registrant_name);
      const period = firstLabel(row.filing_type_display, row.filing_period_display,
        pretty(firstLabel(row.filing_period)), row.filing_type);
      title = joined(client && 'Client ' + client, registrant && 'Registrant ' + registrant, row.filing_year, period);
      break;
    }
    case 'lobbying_activities': title = firstLabel(row.general_issue_code_display, row.general_issue_code); break;

    case 'roll_call_votes': title = firstLabel(row.vote_title, row.vote_question_text, row.question, row.vote_desc); break;
    case 'member_votes': title = joined(row.member_name || row.bioguide_id, row.position); break;
    default:
      title = firstLabel(row.title, row.name, row.legal_business_name, row.committee_name, row.entity_name,
        row.case_name, row.case_name_full, row.short_title, row.member_name, row.candidate_name, row.full_name,
        row.heading, row.purpose, row.action_text, row.full_action_name, row.activity_name, row.document_title,
        row.publisher_name_text, row.label, row.court_name_raw, row.appointment_title_raw, row.brand_name,
        row.generic_name, row.drug_description, row.hcpcs_description, row.series_description, row.principal_name,
        row.registrant_name, row.last_or_organization_name, row.sector_label, row.publication_title, row.title_raw);
      if (!title && table.id.startsWith('fec_')) {
        const period=firstLabel(row.transaction_date,row.report_period_start) || text(row.source_cycle??row.report_year);
        const amount=row.amount_raw!=null ? [row.amount_raw,row.currency].filter(v=>v!=null).join(' ') : '';
        const party=firstLabel(row.reporting_committee_id,row.candidate_id);
        if (period || amount || party) title=joined(table.label,period,amount,party);
      }
  }
  if (title) return title;
  const keys = table.recordIdentity?.columns ?? [];
  const identifiers = keys.filter(key => !technicalKey(key) && !/(?:^|_)(?:source_path|capture_id|snapshot_id|reference_id|source_record_id)$/.test(key) &&
    row[key] != null && !opaqueIdentifier(String(row[key])) && typeof row[key] !== 'object')
    .map(key => pretty(key) + ' ' + text(row[key]));
  if (identifiers.length) return joined(table.label,...identifiers);
  // Label the time or subject explicitly when the native identity is only a storage key.
  const context = ['document_type','form_type','relationship_type','object_name','issue_code','measure',
    'page_number','year','snapshot_date','data_as_of_raw','publisher_release_date','publication_date',
    'transmission_date','stamped_date','filing_date','observed_at','fiscal_year','observed_date','meeting_type',
    'classification_status','link_status','decision','role','text_kind','section','current_record_status']
    .filter(k=>row[k]!=null && typeof row[k]!=='object' && text(row[k]).trim() &&
      text(row[k]).length<=100 && !opaqueIdentifier(text(row[k]))).slice(0,2)
    .map(k=>pretty(k)+' '+text(row[k]));
  return joined(table.label,...context);
}

export function RecordLink({table, row, collection, onNavigate, origin, dashboard = false, linkable = true}: {
  table: Dataset; row: Row; collection: Collection; onNavigate: NavigateProfile; origin?: string; dashboard?: boolean; linkable?: boolean;
}) {
  const local = linkable && profileForRow(table, row);
  const evidence = local && local.kind === 'profile' ? local.href : undefined;
  if (resultTables.has(table.id)) return <ScorecardRow origin={origin} table={table} row={row} collection={collection} evidence={evidence} onNavigate={onNavigate}/>;
  const service=evidence && table.id==='member_terms' ? serviceCongresses(collection,row) : undefined;
  const isVote=table.id==='roll_call_votes' || (table.id==='member_votes' && origin!=='roll_call_votes');
  const roll=dashboard && evidence && isVote ? (table.id==='member_votes' ? row.roll as Row : row) : undefined;
  const billTitle=dashboard && evidence ? firstLabel(row.bill_title) : '';
  let title = '', subtitle = '', action = '';
  let subject: string | undefined;
  let measure: string | undefined;
  function reference(parent: string, field: string) {
    if (dashboard && parent==='congress_bills' && !billTitle) return;
    return evidence && relatedHref(collection, table, row, parent, field);
  }
  switch (table.id) {
    case 'member_terms':
      title = (text(row.term_start) || 'Start unknown') + ' – ' + (text(row.term_end) || 'End unknown');
      subtitle = joined(chamber(row.term_type), row.term_state, row.term_party, row.term_district != null ? 'District code ' + row.term_district : '');
      break;
    case 'congress_bills':
      title = firstLabel(row.title) || billNumber(row.bill_id);
      subtitle = joined(firstLabel(row.title) && billNumber(row.bill_id), row.introduced_date);
      break;
    case 'bill_cosponsors': {
      const fromBill = origin === 'congress_bills';
      title = fromBill ? firstLabel(row.full_name,row.bioguide_id) : joined(billNumber(row.bill_id),billTitle);
      subject = fromBill ? reference('members','bioguide_id') : reference('congress_bills','bill_id');
      action = 'View cosponsorship';
      subtitle = joined(row.sponsorship_date, row.sponsorship_withdrawn_date ? 'Withdrawn ' + row.sponsorship_withdrawn_date : '');
      break;
    }
    case 'bill_actions': subtitle = text(row.action_date); break;
    case 'bill_sections': subtitle = joined(row.section_number, row.version_code); break;
    case 'bill_versions': subtitle = joined(row.version_code, row.version_date); break;
    case 'bill_publisher_summaries':
      subtitle = joined(row.action_date, row.summary_version_code != null ? 'Version ' + row.summary_version_code : '');
      break;
    case 'bill_subjects':
      if (row.subject_count != null) subtitle = text(row.subject_count) + (text(row.subject_count) === '1' ? ' subject' : ' subjects');
      break;
    case 'amendments':
      subtitle = joined(firstLabel(row.purpose,row.description) && amendmentNumber(row), row.submitted_date || row.update_date);
      measure = reference('congress_bills','amended_bill_id');
      break;
    case 'bill_committees': {
      const fromCommittee = origin === 'committees';
      title = fromCommittee ? joined(billNumber(row.bill_id),billTitle) : firstLabel(row.name,row.system_code);
      subject = fromCommittee ? reference('congress_bills','bill_id') : reference('committees','system_code');
      action = 'View referral';
      subtitle = joined(row.chamber, fromCommittee && row.introduced_date ? 'Introduced '+row.introduced_date : '');
      break;
    }
    case 'committees':
      title = firstLabel(row.name,row.system_code);
      subtitle = joined(row.system_code,row.chamber,row.committee_type);
      break;
    case 'committee_meetings': subtitle = joined(row.meeting_date,row.meeting_type,row.chamber); break;
    case 'committee_assignments': {
      const fromCommittee = origin === 'committees';
      title = fromCommittee ? firstLabel([row.name_first,row.name_last].filter(Boolean).join(' '),row.bioguide_id)
        : firstLabel(row.committee_name,row.system_code);
      subject = fromCommittee ? reference('members','bioguide_id') : reference('committees','system_code');
      action = 'View assignment';
      subtitle = joined(fromCommittee ? row.committee_name : '',committeeRole(row),row.chamber,
        row.congress != null ? 'Congress ' + row.congress : '');
      break;
    }
    case 'member_votes': {
      const fromRoll = origin === 'roll_call_votes';
      title = fromRoll ? firstLabel(row.member_name,row.bioguide_id,row.member_key) : joined(row.position,voteInfo(row,roll).action);
      subject = fromRoll ? reference('members','bioguide_id') : reference('roll_call_votes','vote_id');
      action = 'View member vote';
      subtitle = fromRoll ? joined(row.position,row.vote_date) : '';
      break;
    }
    case 'roll_call_votes': title = voteInfo(row,roll).action; break;
    case 'scorecard_members': subtitle = joined(row.chamber_text,row.state,row.party); break;
    case 'scorecard_items': subtitle = joined(row.item_kind_text,row.chamber_text,row.item_date_text,
      row.publisher_position_text ? 'Publisher position ' + row.publisher_position_text : ''); break;
    case 'scorecard_metrics': subtitle = text(row.chamber_text); break;

    case 'lobbying_activities': subtitle = firstLabel(row.general_issue_code_display) && text(row.general_issue_code); break;
    case 'house_activity_reports': subtitle = text(row.date_issued); break;
    case 'lobbying_filings':
      subtitle = joined(!firstLabel(row.filing_type_display) && row.filing_period ? row.filing_type : '', row.dt_posted);
      break;
    case 'fec_committee_history':
      title = joined(firstLabel(row.name, row.committee_id), row.cycle != null ? text(row.cycle) + ' election cycle' : '');
      break;
    case 'fec_candidate_history': subtitle = joined(row.cycle, row.party, row.office_state); break;
    case 'sam_entities':
      title = joined(row.legal_business_name, row.entity_eft_indicator ? 'EFT indicator ' + row.entity_eft_indicator : 'No EFT indicator');
      subtitle = joined(row.state, registrationSummary(row));
      break;
    case 'usaspending_transactions':
      subtitle = joined(
        row.federal_action_obligation != null ? 'Obligation $' + text(row.federal_action_obligation) : '',
        row.recipient_uei ? 'UEI ' + text(row.recipient_uei) : '',
      );
      break;
    case 'spicyentities_labels':
      subtitle = joined(
        row.valid_from || row.valid_through ? `${text(row.valid_from) || '…'} – ${text(row.valid_through) || '…'}` : 'Undated',
      );
      break;
    case 'spicyentities_redirects':
      subtitle = joined(row.since ? 'Since ' + text(row.since) : '', row.reason);
      break;
  }
  title ||= recordTitle(table,row);
  const href = subject || evidence;
  return <li>
    {href ? <ProfileLink href={href} onNavigate={onNavigate}>{title}</ProfileLink> : title}
    {isVote && <VoteDetails collection={collection} row={row} roll={roll} onNavigate={onNavigate}/>}
    {service && service.links.length>0 && <p>{service.links.map(({href,label},i)=>
      <span key={href}>{i>0 && ' · '}<ProfileLink href={href} onNavigate={onNavigate}>{label}</ProfileLink></span>)}</p>}
    {service?.note && <p className="profile-muted">{service.note}</p>}
    {subtitle && <p>{subtitle}</p>}
    {subject && evidence && <p><ProfileLink href={evidence} onNavigate={onNavigate}>{action}</ProfileLink></p>}
    {measure && <p><ProfileLink href={measure} onNavigate={onNavigate}>View {billNumber(row.amended_bill_id)}</ProfileLink></p>}
  </li>;
}
