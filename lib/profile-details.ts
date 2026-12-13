import {pretty, type Dataset, type Row} from './catalog';
import {currency} from './exact-currency';

type Detail = {label:string; value:string};
export function opaqueIdentifier(value:string) {
  return /^(?:comment_period|proceeding|agenda_proceeding_relationship)_[a-f0-9]{24}$|^urn:rkaf:us:rin:|sha256:|%[0-9a-f]{2}|[a-f0-9]{32}|\b[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i.test(value);
}

export function technicalKey(column: string) {
  return /(?:^|_)(?:sha256|hash|digest|checksum|uuid)$/.test(column) || column === 'publisher_member_key';
}

// Census uses negative codes in the raw cells for nonnumeric results.
// Read each cell's own status before formatting an amount or a margin.
export function surveyValue(raw: unknown, status: unknown, income: boolean, margin = false) {
  if (status === 'controlled_estimate') return 'Controlled estimate';
  if (status === 'insufficient_observations') return 'Insufficient observations';
  if (status === 'unavailable') return 'Unavailable';
  // DECIMAL(38,6) admits up to 32 integral digits. Keep the source precision.
  if (status !== 'numeric' || typeof raw !== 'string' || !/^0*\d{1,32}$/.test(raw)) return 'See source record';
  return (margin ? '±' : '') + (income ? '$' : '') + BigInt(raw).toLocaleString('en-US');
}

// Prefer the decision, value, or time period over ingestion order. Only rank
// columns from this row. For example, a panel member is not an opinion author.
const priority = new Map(Object.entries({
  cbo_eval_actuals: 'actual_value_billions gdp_billions actuals_pct_gdp excluded_from_error_analysis',
  cbo_eval_baselines: 'projected_value_billions projected_year_number spring_flag winter_flag',
  cbo_eval_baseline_changes: 'change_value_billions change_category',
  fec_committees: 'committee_type_full designation_full party_full state treasurer_name last_file_date',
  fec_committee_history: 'connected_organization_name state treasurer_name committee_type party filing_frequency',
  fec_legal_events: 'event_type event_date_raw date_precision description respondent_name actor_name',
  fec_legal_matters: 'matter_type status description current_state_status',
  fec_audit_findings: 'finding_status category_name primary_category_name disposition amount_raw currency',
  federal_register_documents: 'action effective_on comments_close_on signing_date significant',
  congress_sessions: 'begins adjourned adjournment_status disagreement_kind correction_reason',
  court_dockets: 'court docket_number date_filed date_terminated nature_of_suit jurisdiction_type',
  court_opinions: 'opinion_type author_str linked_author case_filed approximate_filing_date court_id per_curiam page_count cluster_id',
  lobbying_activities: 'client_name linked_client registrant_name linked_registrant general_issue_code',
  court_opinion_clusters: 'disposition date_filed date_filed_is_approximate precedential_status court_id citation_count',
  court_people_positions: 'job_title position_type organization_name sector court_id person_id',
  court_people_educations: 'degree_detail degree_level degree_year school_id person_id',
  scdb_cases: 'date_decision term case_disposition maj_votes min_votes chief',
  scdb_justice_votes: 'justice_name date_decision vote opinion majority term',
  fec_relationships: 'relationship_type subject_type subject_id_status object_type object_name object_id_status',
  fcc_proceedings: 'description bureau_name filing_status date_nprm date_reporting_and_order date_closed',
  federal_register: 'document_type publication_date comments_close_on effective_on subtype signing_date',
  unified_agenda: 'agency_name rule_stage rin_status agenda_edition priority_category next_action_date',
  rulemaking_lifecycles: 'outcome proposal_date final_date withdrawal_date censor_date agency_code',
  proceedings: 'agency_code current_stage rin',
  gao_reports: 'published_date report_type abstract',
  cbo_spending_detail: 'agency date category budget_authority_raw outlays_raw unit',
  cbo_projection_errors: 'projected_value_billions adjusted_projection_billions actual_value_billions projection_error_billions',
  hospital_cost_report_measures: 'value_status value_raw unit fiscal_begin fiscal_end ccn',
  sector_financial_comparisons: 'measure amount_status known_reported_amount amount_basis period_start period_end',
  treasury_debt_observations: 'record_date total_debt_usd public_debt_usd intragovernmental_debt_usd',
  treasury_statement_classification_cells: 'classification_desc measure measure_fiscal_year amount_literal amount_unit marker_kind',
  treasury_statement_periods: 'period_kind period_start period_end budget_receipts_usd budget_outlays_usd budget_deficit_usd',
  sam_exclusion_observations: 'classification_raw snapshot_date text_interpretation_status uei',
  sam_opportunity_observations: 'snapshot_date text_interpretation_status',
}).map(([id,fields])=>[id,fields.split(' ')]));

const labels = new Map(Object.entries({
  actual_value_billions:'Actual (billion USD)', gdp_billions:'GDP (billion USD)', actuals_pct_gdp:'Share of GDP (%)',
  projected_value_billions:'Forecast (billion USD)',change_value_billions:'Forecast change (billion USD)',
  committee_type_full:'Committee type', party_full:'Party', designation_full:'Designation',
  event_date_raw:'Event date', native_identifier:'Section identifier',
  value_raw:'Reported value', amount_raw:'Reported amount', income_amount:'Reported income',
  office_state:'State', office_district:'District', redacted:'Redacted', date_filed:'Filed',
  rin:'Regulation identifier (RIN)',
  linked_author:'Author from court directory',linked_client:'Client (latest directory name)',
  linked_registrant:'Registrant (latest directory name)',
  date_filed_is_approximate:'Approximate filing date', author_str:'Author as listed',
  author_id:'Author ID', person_id:'Person ID', cl_docket_id:'Docket ID', cluster_id:'Opinion cluster ID',
  disposition:'Disposition', current_record_status:'Record status', date_nprm:'Notice of proposed rulemaking',
  comments_close_on:'Published comment deadline', effective_on:'Effective date',
  censor_date:'Observation cutoff', adjournment_status:'Adjournment status',
  amount_literal:'Amount as printed', classification_desc:'Classification', measure_fiscal_year:'Fiscal year',
  maj_votes:'Majority votes', min_votes:'Minority votes', case_disposition:'Disposition code',
  dt_posted:'Posted', state_display:'State', general_issue_code:'Issue code',
  filing_period_display:'Filing period', general_issue_code_display:'Issue',
}));

function scalar(value:unknown):string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'bigint' || Number.isFinite(value)) return String(value);
  return '';
}
const join = (...values:unknown[]) => values.map(scalar).filter(Boolean).join(' · ');
const status = (s:unknown) => pretty(scalar(s));
const ruleSources = new Map(Object.entries({
  document_fr_doc:'Federal Register document reference', fr_cfr_ref:'Federal Register citation to the Code of Federal Regulations',
  docket_document_cites_action_notice:'Action notice cited by a docket document',
  federal_register_rin:'Regulation identifier in the Federal Register', docket_rin:'Regulation identifier on the docket',
  document_rin:'Regulation identifier on the document', agenda_rin:'Regulation identifier in the Unified Agenda',
  specific_rin:'Specific regulation identifier', fr_copy:'Federal Register copy', fr_docket_link:'Federal Register docket link',
}));
const ruleSource = (v:unknown) => ruleSources.get(scalar(v)) ?? status(v);
const money = (v:unknown) => currency(v) ?? (typeof v === 'bigint' ? currency(String(v)) : undefined);

export function registrationSummary(row:Row) {
  return join(scalar(row.registration_status) && 'Reported status '+row.registration_status,
    scalar(row.registration_date) && 'Registered '+row.registration_date,
    scalar(row.registration_expiration_date) && 'Expiration '+row.registration_expiration_date);
}

function range(start:unknown,end:unknown) {
  if (scalar(start) && scalar(end)) return scalar(start)+' – '+scalar(end);
  if (scalar(start)) return 'From '+scalar(start);
  return scalar(end) && 'Through '+scalar(end);
}

function drugStatus(raw:unknown,field:string) {
  if (typeof raw !== 'string') return '';
  try {
    const values = JSON.parse(raw);
    return typeof values?.[field] === 'string' ? values[field] : '';
  } catch { return ''; }
}

function generalDetails(table:Dataset,row:Row):Detail[] {
  const fields = priority.get(table.id) ?? [];
  function rank(k:string) {
    const i = fields.indexOf(k);
    if (i >= 0) return i;
    if (/^(date_created|date_modified|observed_at|dump_date|parser_version|reader_version)$/.test(k)) return 40;
    if (k.endsWith('_id')) return 30;
    if (/^(result|outcome|status|redacted|reason|measure|unit|value|value_raw|amount_raw|amount_status|value_status|current_record_status|currency|transaction_date)$/.test(k)) return 10;
    return 20;
  }
  return Object.keys(row).filter(k=>!table.recordIdentity?.columns.includes(k) &&
    !technicalKey(k) && !/_(key|index|json|url|uri|path|sha|pointer|commit|generation|digest|version_hash)$/.test(k) &&
    !/^(system_code|committee_system_code|captured_at|processed_at|capture_id|snapshot_id|source_record_id|collection_id|definition_set_id|source_generation|ingest_source)$/.test(k))
    .sort((a,b)=>rank(a)-rank(b)).flatMap(k=>{
      const value = scalar(row[k]);
      const narrative=['action','description','title'].includes(k);
      if (!value || value.length>(narrative ? 4096 : 220) || (k!=='native_identifier' && opaqueIdentifier(value)) || /^https?:\/\//i.test(value)) return [];
      if (k==='state' && scalar(row.state_display)) return [];
      const label = labels.get(k) ?? pretty(k).replace(/ id$/, ' ID').replace(/ usd$/, ' (USD)');
      return [{label,value:['event_type','matter_type','finding_status','finding_kind','amount_status','current_state_status'].includes(k) ? pretty(value) : value}];
    });
}

/** Summarize one publication row. Never derive a winner, total or match from a missing value. */
export function profileDetails(table:Dataset,row:Row):Detail[] {
  const items:Detail[] = [];
  function add(label:string, raw:unknown) {
    const value = scalar(raw);
    if (value) items.push({label,value});
  }
  switch (table.id) {
    case 'agency_lifecycle_stats': {
      // A suppressed estimate and an unobserved median have different meanings.
      const estimate = row.suppressed === true ? 'Estimate suppressed' : row.suppressed !== false ? '' :
        row.median_days === null ? 'Median not reached' : scalar(row.median_days) && scalar(row.median_days)+' days';
      add('Estimated median time to final rule',estimate);
      add('Proceedings',row.rules);
      add('Proceedings reaching a final rule',row.finals);
      add('Withdrawals',row.withdrawals);
      add('No outcome observed by cutoff',row.censored);
      add('Observation cutoff',row.censor_date);
      break;
    }
    case 'comment_periods':
      add('Window start',row.open_date);
      add('Window end',row.close_date);
      add('Federal Register closing date',row.register_close_date);
      add('Regulations.gov closing date',row.regulations_gov_close_date);
      if (row.anchor_kind!=='none') add('Linked to',status(row.anchor_kind));
      break;
    case 'regulatory_agenda_items':
      add('Scope',status(row.scope_status));
      add('Linked proceedings',row.linked_proceeding_count);
      add('Agenda observations',row.observation_count);
      add('Latest agenda edition',row.latest_agenda_edition);
      add('First seen',row.first_seen);
      add('Last seen',row.last_seen);
      break;
    case 'rule_targets':
      add('CFR reference',row.cfr_ref);
      add('Evidence',row.evidence_id);
      add('First seen',row.first_seen);
      add('Last seen',row.last_seen);
      add('Source',ruleSource(row.source));
      break;
    case 'agenda_item_proceedings':
      add('Source',ruleSource(row.source));
      break;
    case 'lifecycle_events':
      add('Date basis',row.dated_by==='federal_register' ? 'Federal Register publication' :
        row.dated_by==='regulations_gov' ? 'Regulations.gov upload' :
        row.dated_by==='unified_agenda' ? 'Unified Agenda' : status(row.dated_by));
      add('Document form',status(row.document_form));
      add('Evidence',row.evidence_id);
      add('Link basis',ruleSource(row.joined_by));
      break;
    case 'rulemaking_lifecycles':
      if (!row.kind) return generalDetails(table,row);
      add('Recorded proposal date',row.proposal_date);
      add('Recorded final date',row.final_date);
      add('Recorded withdrawal date',row.withdrawal_date);
      if (row.kind==='finalized') add('Days between recorded dates',row.duration_days);
      add('Observation cutoff',row.censor_date);
      add('Agenda priority',row.agenda_priority);
      add('Final document',row.final_document_id);
      break;

    case 'census_acs_congressional_district_observations': {
      const income = row.measure==='median_household_income' && row.unit==='USD; inflation-adjusted to vintage';
      const population = row.measure==='population' && row.unit==='persons';
      const year = scalar(row.vintage);
      if (row.dataset==='acs/acs5' && /^[1-9]\d{3}$/.test(year) && (income || population)) {
        add(income ? 'Median household income' : 'Population',surveyValue(row.estimate_raw,row.estimate_status,income));
        add('90% margin of error',surveyValue(row.margin_raw,row.margin_status,income,true));
        add('American Community Survey',(Number(year)-4)+'–'+year+' · Five-year estimates');
        add('Unit',income ? year+' dollars' : 'People');
      } else {
        add('Measure',status(row.measure));
        add('Unit',row.unit);
        add('Survey',row.dataset);
        add('Vintage',row.vintage);
      }
      break;
    }
    case 'cms_medicaid_drug_spending':
    case 'cms_part_b_drug_spending':
    case 'cms_part_d_drug_spending': {
      add('Benefit year',join(row.benefit_year,row.program));
      add('Manufacturer',row.aggregation_level==='all_manufacturers' ? 'All manufacturers' : row.manufacturer_name);
      add('Billing code',row.hcpcs_code);
      for (const field of ['total_spending_usd','claims']) {
        if (!(field in row) && !row.value_statuses_json) continue;
        const flag = drugStatus(row.value_statuses_json,field);
        const raw = scalar(row[field]);
        const value = field==='claims' ? (/^\d+(?:\.0+)?$/.test(raw) ? BigInt(raw.split('.')[0]).toLocaleString('en-US') : '') : money(row[field]);
        add(field==='claims' ? 'Claims' : 'Total spending',(flag==='value' ? value : status(flag)) || 'See source record');
      }
      if (scalar(row.outlier_flag_raw)==='1') add('Publisher flag','Outlier');
      add('Generic name',row.generic_name);
      break;
    }
    case 'sec_reported_facts': {
      if (row.value_status==='reported' && scalar(row.value_text)) {
        add('Reported value',row.unit==='USD' ? money(row.value_text) ?? join(row.value_text,row.unit) : join(row.value_text,row.unit));
      } else {
        add('Value status',status(row.value_status));
        add('Unit',row.unit);
      }
      if (row.period_kind==='instant') add('As of',row.period_end);
      else add('Reporting period',range(row.period_start,row.period_end));
      add('Fiscal period',join(row.fiscal_year,row.fiscal_period));
      add('Filing',join(row.form,row.filed_date));
      add('Amendment',row.is_amendment);
      add('Issuer ID (CIK)',row.cik);
      add('Taxonomy',row.taxonomy);
      break;
    }
    case 'usaspending_awards': {
      add('Fiscal year',row.fiscal_year);
      add('Selected fiscal year obligations',money(row.selected_fy_obligations));
      add('Overall award obligations',money(row.publisher_overall_award_obligated_amount));
      add('Overall award outlays',money(row.publisher_overall_award_outlayed_amount));
      add('Selected transactions',row.selected_transaction_count);
      add('Selected action dates',range(row.first_selected_action_date,row.last_selected_action_date));
      add('Award family',row.award_family);
      add('Awarding agency code',row.awarding_agency_code);
      break;
    }
    case 'fec_candidate_history': {
      const office = row.office==='H' ? 'U.S. House' : row.office==='S' ? 'U.S. Senate' : row.office==='P' ? 'President' : row.office;
      add('Office',join(office,row.office_state,row.office==='H' && scalar(row.office_district) ? 'District '+row.office_district : ''));
      add('Party',row.party);
      add('Election year',row.election_year);
      add('Candidate status code',row.status);
      add('Principal committee ID',row.principal_committee_id);
      break;
    }
    case 'fec_election_results': {
      add('Source cycle',row.source_cycle);
      add('Result type',status(row.row_kind));
      add('Contest',join(row.office,row.state,row.district,row.stage,row.round));
      add('Vote basis',status(row.vote_basis));
      add('Votes',row.votes_status==='exact' ? row.votes : status(row.votes_status));
      if (row.candidate_id_status==='source_id') add('Candidate ID',row.candidate_id);
      else add('Candidate identification',status(row.candidate_id_status));
      break;
    }
    case 'fec_outside_spending_profiles': {
      const side = row.support_oppose==='S' ? 'Support' : row.support_oppose==='O' ? 'Opposition' : '';
      add('Reported spending',join(side || (row.total!=null ? 'Direction unspecified' : ''),money(row.total)));
      add('Selected cycle',join(row.source_cycle,range(row.period_start,row.period_end)));
      add('Basis',row.amount_basis==='publisher_schedule_e_aggregate_reconciled_to_publisher_total'
        ? 'Schedule E total' : status(row.amount_basis));
      add('Election scope',status(row.election_basis));
      add('Spenders',join(row.reported_spender_count,scalar(row.unknown_spender_rows) ? 'Rows with unknown spender '+row.unknown_spender_rows : ''));
      add('Coverage',row.coverage_note);
      add('Candidate ID',row.candidate_id);
      break;
    }
    case 'lobbying_filings':
    case 'lobbying_quarterly_profiles': {
      const quarterly = table.id==='lobbying_quarterly_profiles';
      if (row.linked_client) add('Client (latest directory name)',row.linked_client);
      else if (!scalar(row.client_name)) add('Client ID',row.client_id);
      if (row.linked_registrant) add('Registrant (latest directory name)',row.linked_registrant);
      else if (!scalar(row.registrant_name)) add('Registrant ID',row.registrant_id);
      add('Period',range(row.period_start,row.period_end));
      add('Filing selection',join(status(row.selection_status),status(row.selection_reason)));
      for (const field of ['income','expenses']) {
        const flag = row[field+'_status'];
        const label = field==='income' ? 'Reported income' : 'Reported expenses';
        if (!quarterly) add(label,row[field]);
        else if (row.selection_status==='selected' && flag==='reported_estimate' && row.amount_basis==='reported_estimate_usd')
          add(label, money(row[field]) ? money(row[field])+' · Estimate' : 'See source record');
        else add(label,flag==='source_null' ? 'Not reported' : flag==='reported_estimate' ? 'See source record' : status(flag));
      }
      add('Coverage',row.coverage_status==='incomplete_retained_population' ? 'Partial collection' : status(row.coverage_status));
      add('Amendments',row.amendment_count);
      add('Posted',row.dt_posted);
      break;
    }
    case 'lobbying_issue_financial_observations':
      add('Issue code',row.issue_code);
      if (row.period_start && !row.period_end) add('Period start',row.period_start);
      else add('Period',range(row.period_start,row.period_end));
      add('Scope','Amounts cover the whole filing. Issues can overlap, so totals cannot be added across issues.');
      add('Estimated filing income',money(row.income));
      add('Estimated filing expenses',money(row.expenses));
      break;
    case 'gao_recommendations':
      add('Recommendation',row.recommendation);
      add('Agency',row.agency);
      add('Status as of',row.status_as_of);
      add('Priority',row.priority);
      add('Published',row.publication_date);
      add('Publication',row.publication_number);
      break;
    case 'sam_entities':
      add('Name',row.legal_business_name);
      add('State',row.state);
      add('Registration',registrationSummary(row));
      add('Entity type',row.entity_type_desc);
      add('Registration purpose',row.purpose_of_registration_desc);
      break;
    default: return generalDetails(table,row);
  }
  return items;
}
