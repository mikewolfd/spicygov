import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const {outputFiles}=await build({entryPoints:['lib/profile-details.ts'],bundle:true,
  platform:'node',format:'esm',write:false,define:{'import.meta.env':'{}'}});
const {profileDetails}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const details=(id,row,keys=[])=>Object.fromEntries(profileDetails({id,recordIdentity:{columns:keys}},row).map(({label,value})=>[label,value]));

test('generic details preserve false and zero, while keeping identity, capture data and opaque references in evidence',()=>{
  const row={id:'1',capture_id:'hidden',snapshot_id:'private',code:'sha256:abc',receipt_url:'https://example.org/',
    source_generation:'internal',nested:{name:'Unsafe'},body_json:'{}',result:'Approved',count:0n,redacted:false};
  assert.deepEqual(details('reports',row,['id']),{Result:'Approved',Count:'0',Redacted:'No'});
  assert.deepEqual(details('reports',{id:'abc',value:null},['id']),{});
});

test('rulemaking events and court roles stay distinct',()=>{
  const rule=details('rulemaking_lifecycles',{observed_at:'last',outcome:'withdrawn',proposal_date:'Jan',withdrawal_date:'Mar',final_date:null,censor_date:'Apr'});
  assert.deepEqual(Object.values(rule),['withdrawn','Jan','Mar','Apr','last']);
  assert.equal(rule['Observation cutoff'],'Apr');
  const panel=details('court_opinion_cluster_panels',{person_id:27,cluster_id:3});
  assert.equal(panel['Person ID'],'27');
  assert.ok(!('Author ID' in panel));
  assert.equal(details('court_opinions',{author_id:47,opinion_type:'dissent'})['Author ID'],'47');
});

test('district estimates require a known measure, unit, survey and independent cell status',()=>{
  const id='census_acs_congressional_district_observations';
  const row={vintage:2024,dataset:'acs/acs5',measure:'population',unit:'persons',estimate_raw:'735406',
    estimate_status:'numeric',margin_raw:'-555555555',margin_status:'controlled_estimate'};
  assert.deepEqual(details(id,row),{Population:'735,406','90% margin of error':'Controlled estimate','American Community Survey':'2020–2024 · Five-year estimates',Unit:'People'});
  assert.equal(details(id,{...row,estimate_status:'unavailable'}).Population,'Unavailable');
  assert.equal(details(id,{...row,unit:'USD'}).Population,undefined);
  assert.equal(details(id,{...row,measure:'median_household_income',unit:'USD; inflation-adjusted to vintage',
    margin_raw:'401',margin_status:'numeric'})['90% margin of error'],'±$401');
});

test('drug spending respects aggregation, decimal precision, missing statuses and outlier flags',()=>{
  for (const id of ['cms_medicaid_drug_spending','cms_part_b_drug_spending','cms_part_d_drug_spending']) {
    const row={benefit_year:2024,total_spending_usd:'9007199254740993.220000000000',claims:'0.000000000000',outlier_flag_raw:'1',
      value_statuses_json:'{"claims":"value","total_spending_usd":"value"}'};
    const result=details(id,row);
    assert.equal(result['Total spending'],'$9,007,199,254,740,993.22 USD');
    assert.equal(result.Claims,'0');
    assert.equal(result['Publisher flag'],'Outlier');
    assert.equal(details(id,{...row,value_statuses_json:'{"claims":"non_numeric"}'}).Claims,'Non numeric');
    assert.equal(details(id,{...row,value_statuses_json:'{'})['Total spending'],'See source record');
  }
  assert.equal(details('cms_part_d_drug_spending',{aggregation_level:'all_manufacturers',manufacturer_name:'Overall'}).Manufacturer,'All manufacturers');
});

test('issuer filings retain point in time, unit, status and amendment flag',()=>{
  const row={value_text:'3.21',unit:'USD/shares',value_status:'reported',period_kind:'instant',period_end:'2023-04-01',is_amendment:false};
  assert.deepEqual(details('sec_reported_facts',row),{'Reported value':'3.21 · USD/shares','As of':'2023-04-01',Amendment:'No'});
  assert.ok(!('Reported value' in details('sec_reported_facts',{...row,value_status:'unavailable'})));
});

test('filing amounts belong to the filing and unresolved selections do not report estimates',()=>{
  const row={income:'100.00',expenses:'0.00',selection_status:'selected',income_status:'reported_estimate',
    expenses_status:'source_null',amount_basis:'reported_estimate_usd',coverage_status:'incomplete_retained_population'};
  const summary=details('lobbying_quarterly_profiles',row);
  assert.equal(summary['Reported income'],'$100.00 USD · Estimate');
  assert.equal(summary['Reported expenses'],'Not reported');
  assert.equal(summary.Coverage,'Partial collection');
  assert.doesNotMatch(JSON.stringify(details('lobbying_quarterly_profiles',{...row,selection_status:'unresolved'})),/100/);
  assert.match(details('lobbying_issue_financial_observations',{income:'100'}).Scope,/whole filing/);
  assert.deepEqual(details('lobbying_filings',{registrant_id:'20',client_id:'21',client_name:'Acme'}),{'Registrant ID':'20'});
});

test('election attribution, opposition spending and candidate history answer different questions',()=>{
  assert.equal(details('fec_candidate_history',{office:'H',office_state:'IA',office_district:'01'}).Office,'U.S. House · IA · District 01');
  const election=details('fec_election_results',{candidate_id:'X',candidate_id_status:'not_resolved',votes_status:'missing',votes:0});
  assert.equal(election.Votes,'Missing');
  assert.equal(election['Candidate ID'],undefined);
  assert.equal(details('fec_outside_spending_profiles',{support_oppose:'O',total:'0'})['Reported spending'],'Opposition · $0.00 USD');
});

test('selected obligations, overall obligations and registrations are reported separately',()=>{
  const award=details('usaspending_awards',{selected_fy_obligations:'-20.00',publisher_overall_award_obligated_amount:'100.00',publisher_overall_award_outlayed_amount:null});
  assert.deepEqual(award,{'Selected fiscal year obligations':'-$20.00 USD','Overall award obligations':'$100.00 USD'});
  assert.deepEqual(details('sam_entities',{registration_status:'Active',registration_expiration_date:'2019-01-01'}),{Registration:'Reported status Active · Expiration 2019-01-01'});
  const long='Recommendation '.repeat(60).trim();
  assert.equal(details('gao_recommendations',{recommendation:long}).Recommendation,long);
});

test('lobbying issues preserve the whole filing, the reporting period and dollar estimates',()=>{
  const result=details('lobbying_issue_financial_observations',{expenses:'3520000.000000',period_start:'2025-01-01',period_end:'2025-03-31'});
  assert.equal(result.Period,'2025-01-01 – 2025-03-31');
  assert.match(result['Estimated filing expenses'],/^\$3,520,000/);
  assert.equal(details('lobbying_issue_financial_observations',{period_start:'2025-01-01'})['Period start'],'2025-01-01');
});

test('directory names stay distinct from the names on an opinion or historical filing',()=>{
  assert.deepEqual(details('court_opinions',{linked_author:'Pascal Calogero'}),
    {'Author from court directory':'Pascal Calogero'});
  const parties={linked_client:'New company name',linked_registrant:'New firm name'};
  for (const table of ['lobbying_activities','lobbying_filings']) {
    const items=details(table,parties);
    assert.equal(items['Client (latest directory name)'],parties.linked_client);
    assert.equal(items['Registrant (latest directory name)'],parties.linked_registrant);
  }
});

test('agency median estimates distinguish suppression, a missing observation and a real zero',()=>{
  const median=row=>details('agency_lifecycle_stats',row)['Estimated median time to final rule'];
  assert.equal(median({suppressed:true,median_days:15}),'Estimate suppressed');
  assert.equal(median({suppressed:false,median_days:null}),'Median not reached');
  assert.equal(median({suppressed:false,median_days:0}),'0 days');
  assert.equal(median({suppressed:false}),undefined);
  assert.equal(median({median_days:0}),undefined);
});
test('rulemaking summaries preserve uncertain dates and unresolved scope',()=>{
  assert.deepEqual(details('comment_periods',{anchor_kind:'none',register_close_date:'June',regulations_gov_close_date:'July'}),
    {'Federal Register closing date':'June','Regulations.gov closing date':'July'});
  assert.equal(details('regulatory_agenda_items',{scope_status:'unresolved',linked_proceeding_count:3}).Scope,'Unresolved');
  assert.equal(details('agenda_item_proceedings',{source:'federal_register_rin'}).Source,'Regulation identifier in the Federal Register');
  assert.equal(details('lifecycle_events',{dated_by:'regulations_gov'})['Date basis'],'Regulations.gov upload');
  for(const kind of ['companion','upload_pair','open','finalized']){
    const value=details('rulemaking_lifecycles',{kind,duration_days:0})['Days between recorded dates'];
    assert.equal(value,kind==='finalized'?'0':undefined);
  }
});
