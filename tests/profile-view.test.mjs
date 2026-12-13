import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';

const {outputFiles} = await build({
  stdin:{resolveDir:process.cwd(), contents:`export * from './components/profiles/profile-view';
    export {profileForRow} from './lib/profile-keys';
    export {TopicProfileLink} from './components/profiles/topic-profile-link';
    export {resolveSearch} from './components/profiles/id-search';`},
  bundle:true, format:'cjs', platform:'node',
  external:['react','react/jsx-runtime'], write:false,
});
const mod = {exports:{}};
new Function('require','module','exports',outputFiles[0].text)(createRequire(import.meta.url),mod,mod.exports);

function dataset(id, ...keys) {
  return {id, label:id, metadataState:'older-publication', sources:[], connectionNotes:[],
    recordIdentity:{columns:keys,basis:'declared_main_key',uniqueness:'unknown'},
    columns:keys.map(name=>({name,type:name==='term_index'?'BIGINT':'VARCHAR'}))};
}
const members = dataset('members','bioguide_id');
const terms = dataset('member_terms','bioguide_id','term_index');
const bills = dataset('congress_bills','bill_id');
bills.columns.push({name:'sponsor_bioguide_id',type:'VARCHAR'});
const candidate = dataset('fec_candidate_history','candidate_id','cycle');
const sponsor = {child:bills.id,parent:members.id,child_columns:['sponsor_bioguide_id'],parent_columns:['bioguide_id']};
const row = {bioguide_id:'E000295',name_official_full:'Joni Ernst',roster:'current',fec_ids:['S4IA00129']};
const service = {id:'member_terms',label:'Service history',table:terms,filters:[]};
const page = {id:service.id,status:'ready',done:true,rows:[]};
const base = {collection:{tables:[members,terms,bills,candidate],joins:[sponsor]},table:members,row,
  lookup:{status:'found'},sections:[service],route:{kind:'profile',id:'members',filters:[{column:'bioguide_id',value:'E000295'}],href:'/?view=profile'}};
const render = props => renderToStaticMarkup(createElement(mod.exports.ProfileView,{...base,...props}));

test('member service links preserve term keys and the release warning', () => {
  const rows = [0n,1n].map((term_index,i)=>({term_index,bioguide_id:'E000295',term_start:i?'2021-01-03':'2015-01-06',term_type:'sen'}));
  const html = render({page:{...page,rows}});
  assert.match(html,/Joni Ernst/);
  assert.match(html,/earlier publication/);
  assert.match(html,/2015-01-06/);
  assert.match(html,/2021-01-03/);
  assert.equal(html.match(/href="[^"]*term_index/g)?.length,2);
  assert.match(html,/S4IA00129/);
  assert.doesNotMatch(html,/view=collection/);
  const section = {id:'candidate',table:candidate,label:'Candidate history',filters:[{column:'candidate_id',value:'S4IA00129'}]};
  assert.match(render({sections:[section]}),/view=collection/);
  assert.doesNotMatch(render({sections:[{...section,unavailable:'Not qualified'}]}),/view=collection/);
});

test('historical roster and name fallback use the official source fields',()=>{
  const html=render({row:{bioguide_id:'A000001',name_first:'Fred',name_last:'Aandahl',roster:'historical',last_term_end:'1953-01-03',current_term_type:'rep'}});
  assert.match(html,/Fred Aandahl/);
  assert.match(html,/1953-01-03/);
  assert.doesNotMatch(html,/Current roster|Scheduled term end/);
});

test('a bill only links a sponsor when the selected publication declares the join',()=>{
  const bill = {table:bills,row:{bill_id:'119-s-4952',title:'Sample bill',sponsor_bioguide_id:'E000295'}};
  assert.match(render(bill),/href="[^"]*table=members[^"]*E000295/);
  assert.doesNotMatch(render({...bill,collection:{...base.collection,joins:[]}}),/href="[^"]*table=members[^"]*E000295/);
});

test('sparse windows and failed reads cannot report confirmed zero',()=>{
  assert.match(render({page}),/No matching records/);
  for(const state of [{done:false},{status:'error'},{status:'stopped'},{hasPrevious:true}]){
    assert.doesNotMatch(render({page:{...page,...state}}),/No matching records/);
  }
  assert.match(render({page:{...page,done:false}}),/Continue checking/);
  for(const status of ['ambiguous','missing','incomplete']) {
    assert.doesNotMatch(render({lookup:{status}}),/Joni Ernst|One exact match/);
  }
});

test('committee seats distinguish printed positions from inferred roles', () => {
  const table = dataset('committee_assignments','congress','system_code','bioguide_id');
  const seats = ['inferred','printed'].map(position_basis=>({
    committee_name:'Agriculture', position:'Ranking Member', position_basis,
  }));
  const html = render({sections:[{...service,table}], page:{...page,rows:seats}});
  assert.match(html,/Ranking Member \(inferred from directory order\)/);
  assert.match(html,/Ranking Member \(printed\)/);
});

test('SAM rows identify distinct registrations and qualify their reported status and dates', () => {
  const table = dataset('sam_entities','uei','entity_eft_indicator');
  const rows = ['001','002',null].map(entity_eft_indicator=>({
    legal_business_name:'Sample Co', uei:'ABC123456789', entity_eft_indicator, registration_status:'Active',
    registration_date:'2020-03-12', registration_expiration_date:'2021-03-11',
  }));
  const html = render({sections:[{...service,table}], page:{...page,rows}});
  assert.match(html,/EFT indicator 001/);
  assert.match(html,/EFT indicator 002/);
  assert.match(html,/No EFT indicator/);
  assert.match(html,/Reported status Active/);
  assert.match(html,/Registered 2020-03-12/);
  assert.match(html,/Expiration 2021-03-11/);
  assert.equal(html.match(/href="[^"]*entity_eft_indicator/g)?.length,3);
});


test('copied same-origin links round trip without trusting arbitrary pasted hosts', () => {
  const origin = 'http://127.0.0.1:4173';
  const search = input => mod.exports.resolveSearch([members],input,origin);
  const member = search('E000295');
  assert.equal(member.kind,'profile');
  assert.deepEqual(search(origin + member.href),member);
  assert.deepEqual(search('https://spicygov.ai' + member.href),member);
  assert.equal(search(origin + '@example.com' + member.href).kind,'unavailable');
  assert.equal(search(origin + member.href + '&detail=1').kind,'unavailable');
});

test('preserve directory qualifications in both seat views and dates without action text', () => {
  const table = dataset('committee_assignments','congress','system_code','bioguide_id');
  const seat = {position:'Member', position_basis:'printed',entry_label:'after_departure',committee_name:'Agriculture'};
  assert.match(render({sections:[{...service,table}], page:{...page,rows:[seat]}}),/listed after departure/i);
  assert.match(render({table,row:seat}),/listed after departure/i);
  assert.match(render({table:bills,row:{bill_id:'119-s-4952',latest_action_date:'2026-09-01'}}),/2026-09-01/);
});

test('renew the catalog on a stale section and retry ordinary read errors', () => {
  const failed = error => render({page:{...page,status:'error',error}});
  assert.match(failed('Reload the catalog to verify this publication.'),/>Reload catalog<\/button>/);
  assert.match(failed('Network unavailable'),/>Retry<\/button>/);
});

test('keep secondary connections discoverable and show the selected records outside the disclosure', () => {
  const sections = Array.from({length:8}, (_,i)=>({...service,id:'s'+i,label:'Choice '+i}));
  const html = render({sections,page:{...page,id:'s7'}});
  assert.match(html,/Choice 5.*<summary>More connections \(2\)<\/summary>.*Choice 6.*Choice 7.*<\/details>.*<h2 tabindex="-1">Choice 7<\/h2>/);
});

test('a prepared overview shows publication counts, labels previews and preserves observed zero', () => {
  const sponsored = {id:bills.id,label:'Sponsored bills',table:bills,filters:[]};
  const rows = [1,2,3].map(i=>({bill_id:'119-s-'+i,title:'Bill '+i}));
  const html = render({lookup:undefined, sections:[service,sponsored], previews:{
    member_terms:{count:0,rows:[]}, congress_bills:{count:362,rows},
  }});
  assert.match(html,/0 records ·/);
  assert.match(html,/Latest 3 of 362 records ·/);
  assert.match(html,/Browse all sponsored bills/);
  assert.match(html,/Bill 3/);
  assert.doesNotMatch(html,/No service|Profile unavailable/);
  assert.doesNotMatch(render({page,previews:{member_terms:{count:0,rows:[]}}}),/0 records ·/);
});

test('a term profile links the member through the published relationship',()=>{
  const seat={id:terms.id,kind:'profile',filters:[{column:'bioguide_id',value:'E000295'},{column:'term_index',value:'0'}],href:'/?scope=term'};
  const memberJoin={...sponsor,child:terms.id,child_columns:['bioguide_id']};
  const props={table:terms,route:seat,row:{term_index:0n,bioguide_id:'E000295',term_type:'sen',term_state:'IA',term_start:'2015-01-06'}};
  const html=render({...props,collection:{...base.collection,joins:[memberJoin]}});
  assert.match(html,/U.S. Senate · IA · 2015-01-06/);
  assert.match(html,/Linked records.*table=members.*E000295/);
  assert.doesNotMatch(render(props),/Linked records/);
});

test('array references keep source guards, suppress ambiguous candidates and ignore external targets',()=>{
  const meeting=dataset('committee_meetings','event_id');
  const target={table:bills.id,columns:['bill_id'],completeKey:true,available:true,directions:{forward:{available:true}},
    guards:[{from:'element',path:['state'],values:['matched']}],
    keys:[{parts:[{from:'element',path:['bill']}],separator:'',pattern:'[a-z0-9-]+'}]};
  const nav={id:'meeting_bills',available:true,mode:'array',field:'listed',fields:['listed'],elementPath:[],
    source:meeting.id,meaning:'Listed bills',targets:[target]};
  const listed=[{bill:'119-s-1',state:'matched'},{bill:'119-s-2',state:'pending'}];
  const reference=(spec,items=listed)=>render({table:meeting,row:{event_id:'14',listed:items},
    collection:{tables:[meeting,bills],joins:[],navigation:[spec]}});
  assert.match(reference(nav),/Linked records.*119-s-1/);
  assert.doesNotMatch(reference(nav),/119-s-2/);
  assert.doesNotMatch(reference({...nav,targets:[{...target,table:'@url'}]}),/Linked records/);
  assert.doesNotMatch(reference({...nav,candidates:true},[{candidate_keys:listed}]),/Linked records/);
  assert.doesNotMatch(reference({...nav,targets:[{...target,completeKey:false}]}),/Linked records/);
});

test('a specific registration links back to the UEI group with no EFT inferred',()=>{
  const table=dataset('sam_entities','uei','entity_eft_indicator');
  const row={uei:'C12NSYAH27N4',entity_eft_indicator:'1234',legal_business_name:'Example Corp'};
  const html=render({table,row,collection:{tables:[table],joins:[]}});
  assert.match(html,/view=collection.*All registrations for this UEI/);
  assert.match(html,/<h1>Example Corp<\/h1>/);
});

test('topic search requires the active full key before linking a rule or bill',()=>{
  const rule=dataset('federal_register','document_number','publication_date');
  const link=(table,row)=>renderToStaticMarkup(createElement(mod.exports.TopicProfileLink,{table,row}));
  assert.equal(link(rule,{document_number:'123'}),'');
  assert.equal(link({...rule,metadataState:'incompatible'},{document_number:'123',publication_date:'2025-01-01'}),'');
  assert.match(link(rule,{document_number:'123',publication_date:'2025-01-01'}),/federal_register.*publication_date.*view=profile/);
  assert.match(link(bills,{bill_id:'119-s-4952'}),/table=congress_bills.*119-s-4952.*view=profile/);
  assert.equal(link(undefined,{bill_id:'119-s-4952'}),'');
});

test('a committee roster and a roll-call vote distinguish the people in each row',()=>{
  for(const [origin,id] of [['committees','committee_assignments'],['roll_call_votes','member_votes']]){
    const table=dataset(id,'bioguide_id');
    const rows=['A000001','A000002'].map(bioguide_id=>({bioguide_id,committee_name:'Agriculture',position:'Member',vote_id:'V'}));
    const html=render({table:dataset(origin,'id'),sections:[{...service,table}],page:{...page,rows}});
    for(const row of rows) assert.match(html,new RegExp('>'+row.bioguide_id+'(?: |<)'));
  }
});

test('prepared profiles disclose selected fields and distinguish zero from an unavailable section',()=>{
  const table=dataset('committees','system_code');
  const counts={'committees.parent_system_code':0};
  const row={system_code:'hsag00',name:'Agriculture'};
  const section={id:table.id,table,label:'Subcommittees',preparedIndex:'committees.parent_system_code'};
  const html=render({table,row,lookup:undefined,preparedTable:{row,counts},sections:[section],
    route:{kind:'profile',id:table.id,filters:[{column:'system_code',value:'hsag00'}],href:'/?view=profile'}});
  assert.match(html,/Subcommittees \(0\)/);
  assert.match(html,/earlier publication/);
  assert.match(html,/Open the full record/);
  assert.match(html,/detail=1/);
});

test('unverified rows remain visible without profile links in publication order',()=>{
  const rows=['First','Second','Third'].map((name,i)=>({candidate_id:'FEC',cycle:i===2?'2024':'2022',name}));
  const list=state=>render({table:candidate,row:null,sections:[{table:candidate,id:candidate.id}],
    route:{kind:'collection',id:candidate.id,href:'/?view=collection',filters:[{column:'candidate_id',value:'FEC'}]},
    page:{...page,id:candidate.id,rows,...state}});
  const html=list({linkable:[false,false,true],offset:10,count:13,hasPrevious:true});
  assert.match(html,/First.*Second.*Third/);
  assert.match(html,/11–13 of 13 records/);
  assert.equal(html.match(/view=profile/g)?.length,1);
  assert.doesNotMatch(html,/Latest/);
  for(const state of [{fallback:'page'},{}]) {
    const fallback=list(state);
    assert.match(fallback,/First.*Second.*Third/);
    assert.equal(fallback.match(/view=profile/g)?.length,1);
    assert.match(fallback,/href="[^"]*2024[^"]*">Third/);
  }
});

test('publication changes block other prepared lists, including cached zero counts',()=>{
  const table=dataset('committees','system_code');
  const row={system_code:'hsag00',name:'Agriculture'};
  const counts={seats:10,subseats:7,subcommittees:0};
  const sections=Object.keys(counts).map(id=>({id,table,label:id,preparedIndex:id}));
  const html=render({table,row,lookup:undefined,preparedTable:{row,counts},sections,
    route:{kind:'profile',id:table.id,filters:[{column:'system_code',value:'hsag00'}],href:'/?view=profile'},
    page:{...page,id:'seats',status:'error',error:'The publication changed. Reload the catalog before reading records.'}});
  assert.match(html,/>Reload catalog<\/button>/);
  assert.doesNotMatch(html,/subseats|subcommittees|No matching records|>Retry</);
});

test('a fallback window cannot prove unique identities on other pages',()=>{
  const filters=[{column:'candidate_id',value:'FEC'}];
  const section={table:candidate,id:candidate.id,preparedIndex:'fec_candidate_history.candidate_id',filters};
  const rows=[{candidate_id:'FEC',cycle:'2022',name:'Repeated'}];
  const show=state=>render({table:candidate,row:null,tableManifest:'manifest',sections:[section],
    route:{kind:'collection',id:candidate.id,href:'/?view=collection',filters},
    page:{...page,id:candidate.id,rows,...state}});
  for(const state of [{done:false,fallback:'page'},{hasPrevious:true}]) {
    const html=show(state);
    assert.match(html,/Repeated/);
    assert.doesNotMatch(html,/view=profile/);
    assert.match(html,/View matching source records/);
  }
  assert.match(show({done:false,linkable:[true]}),/view=profile/);
  assert.match(show({done:true}),/view=profile/);
});

test('member vote scans keep source access without assuming a unique vote across pages or members',()=>{
  const vote=dataset('member_votes','vote_id','member_key');
  vote.columns.push({name:'bioguide_id',type:'VARCHAR'});
  const roll=dataset('roll_call_votes','vote_id');
  const section={id:vote.id,table:vote,label:'Votes',preparedIndex:'member_votes.bioguide_id',filters:base.route.filters};
  const rows=[{bioguide_id:'E000295',vote_id:'119-senate-1-506',member_key:'lis:S376',position:'Yea'}];
  const collection={tables:[members,vote,roll],joins:[forward(vote,roll,'vote_id')]};
  const show=state=>render({collection,sections:[section],page:{...page,id:vote.id,rows,...state}});
  for(const state of [{done:false,fallback:'list'},{done:false},{hasPrevious:true},{}]) {
    const html=show(state);
    assert.match(html,/Yea.*Senate roll call 506/);
    assert.doesNotMatch(html,/<ul>.*<a |View member vote|saved page/);
    assert.match(html,/table=member_votes[^"]*bioguide_id[^"]*E000295[^"]*">View matching source records/);
  }
  assert.match(show({fallback:'list'}),/The prepared list was unavailable/);
  assert.match(show({fallback:'saved'}),/The saved page was unavailable/);
  assert.match(show({fallback:'page'}),/The requested page was unavailable/);
  const prepared=show({dashboard:true,done:false,linkable:[true]});
  assert.match(prepared,/table=roll_call_votes[^"]*119-senate-1-506[^"]*">Yea/);
  assert.match(prepared,/table=member_votes[^"]*member_key[^"]*">View member vote/);
  assert.doesNotMatch(prepared,/cannot verify individual links/);
});

test('a committee referral scan can check duplicates only after seeing every matching key',()=>{
  const committee=dataset('committees','system_code');
  const table=dataset('bill_committees','bill_id','system_code');
  const filters=[{column:'system_code',value:'ssfi00'}];
  const section={id:table.id,table,label:'Bill referrals',preparedIndex:'bill_committees.system_code',filters};
  const referral={bill_id:'119-s-3727',system_code:'ssfi00'};
  const show=state=>render({table:committee,row:{system_code:'ssfi00',name:'Finance'},sections:[section],
    route:{kind:'profile',id:committee.id,href:'/?view=profile',filters},
    collection:{tables:[committee,table,bills],joins:[forward(table,bills,'bill_id')]},
    page:{...page,id:table.id,rows:[referral],...state}});
  for(const state of [{done:false},{hasPrevious:true},{rows:[referral,referral]}]) {
    assert.doesNotMatch(show(state),/View referral|table=congress_bills/);
  }
  assert.match(show({}),/table=congress_bills.*View referral/);
});

test('verified totals stay in the first set of connections, including zero',()=>{
  const table=dataset('committees','system_code');
  const row={system_code:'hsag00',name:'Agriculture'};
  const sections=Array.from({length:7},(_,i)=>({id:String(i),table,label:'List '+i,preparedIndex:'index'+i}));
  const html=render({table,row,lookup:undefined,preparedTable:{row,counts:{index5:4,index6:0}},sections,
    route:{kind:'profile',id:table.id,filters:[{column:'system_code',value:'hsag00'}],href:'/?view=profile'}});
  assert.match(html,/List 5 \(4\).*List 6 \(0\).*More connections/);
});

test('after a prepared parent miss, a filtered worker scan can hide duplicates under other parents',()=>{
  const table=dataset('committees','system_code');
  const child=dataset('committee_assignments','congress','system_code','bioguide_id');
  const filters=[{column:'parent_system_code',value:'A'}];
  const section={table:child,id:child.id,preparedIndex:'committee_assignments.parent_system_code',filters};
  const rows=[{congress:'119',system_code:'B',bioguide_id:'Q',parent_system_code:'A'}];
  const show=tableManifest=>render({table,row:{system_code:'A'},tableManifest,sections:[section],
    route:{kind:'profile',id:table.id,href:'/?view=profile',filters:[{column:'system_code',value:'A'}]},
    page:{...page,id:child.id,rows,done:true}});
  assert.match(show(undefined),/view=profile/);
  assert.doesNotMatch(show('manifest'),/view=profile/);
  // A reverse-only join or an extra role condition has no prepared page.
  delete section.preparedIndex;
  assert.doesNotMatch(show('manifest'),/view=profile/);
  section.filters=[{column:'system_code',value:'B'},{column:'role',value:'member'}];
  assert.doesNotMatch(show('manifest'),/view=profile/);
  section.filters=[{column:'system_code',value:'B'}];
  assert.match(show('manifest'),/view=profile/);
  section.filters=filters;
  const html=show('manifest');
  assert.match(html,/Congress 119/);
  assert.doesNotMatch(html,/view=profile/);
  assert.match(html,/href="[^"]*committee_assignments[^"]*parent_system_code[^"]*">View matching source records/);
});

test('CBO observations retain the source value, period and dimensions in either field order', () => {
  const table = {...dataset('cbo_revenue_detail','source_record_id'),family:'cbo-data'};
  const id = 'revenue_detail:2024-06:annual_fy:1234';
  const route = {...base.route,id:table.id,filters:[{column:'source_record_id',value:id}]};
  const selected = {source_record_id:id,variable:'tax',date:'FY2027',vintage:'2024-06',
    value_raw:'0.000',unit:'Billions of $',file_type:'annual_fy',category:'income',
    series_description:'Income tax receipts',estimate_type:'projected',section:'Tax returns',variable_note:'Adjusted'};
  const overview = row => render({table,row,route,sections:[]}).split('Sources and coverage')[0];
  const html = overview({commit_sha:'internal',value:1.23,metadata_json:'private metadata',...selected});
  assert.equal(html,overview(Object.fromEntries(Object.entries(selected).sort())));
  assert.match(html,/<h1>Income tax receipts<\/h1>/);
  for (const value of Object.values(selected)) if (value !== id) assert.ok(html.includes(value),value);
  assert.ok(!html.includes(id));
  assert.ok(render({table,row:selected,route,sections:[]}).split('Sources and coverage')[1].includes(id));
  assert.doesNotMatch(html,/internal|1\.23|private metadata/);
  const missing = overview({...selected,series_description:null,value_raw:null,unit:null});
  assert.match(missing,/<h1>tax<\/h1>/);
  assert.match(missing,/Reported value<\/dt><dd>Not reported/);
  assert.match(missing,/Unit<\/dt><dd>Not reported/);
  assert.doesNotMatch(missing,/0\.000/);
});

function vetoProfile(table,row) {
  const route = mod.exports.profileForRow(table,row);
  assert.equal(route.kind,'profile');
  const props = {table,row,route,collection:{tables:[table],joins:[]},sections:[]};
  const html = render({...props,lookup:undefined,preparedTable:{row,counts:{}}});
  const full = render({...props,row:{...row,source_locator_json:'internal',footnotes_json:'raw note'}});
  assert.equal(html.split('Sources and coverage')[0],full.split('Sources and coverage')[0]);
  assert.match(html,/This overview shows selected fields/);
  const link = new URL(html.match(/href="([^"]+)">View record/)[1].replaceAll('&amp;', '&'),'https://example.org');
  assert.equal(link.searchParams.get('table'),table.id);
  assert.equal(link.searchParams.get('detail'),'1');
  assert.deepEqual(JSON.parse(link.searchParams.get('where')),route.filters);
  return html;
}

test('veto profiles distinguish administration spans, zero counts and the Senate observation date', () => {
  const table = dataset('historical_veto_administrations','snapshot_id','president','years_raw');
  const details = {snapshot_id:'snapshot-a',president:'Example',observed_at:'2026-11-13T11:38:03.756571+00:00',
    coinciding_congresses_raw:'119-120',regular_vetoes:2n,pocket_vetoes:0n,total_vetoes:2n,overridden_vetoes:0n};
  const overview = row => vetoProfile(table,row);
  for (const years_raw of ['2017-2021','2025-2029','1945-53']) {
    const row = {...details,years_raw};
    const html = overview(row);
    assert.doesNotMatch(html,/disputed exclusions/);
    assert.ok(html.includes(years_raw));
    assert.match(html,/Example.*Nov 13, 2026/);
    assert.match(html,/Pocket vetoes<\/dt><dd>0<\/dd>/);
    assert.match(html,/Overridden<\/dt><dd>0<\/dd>/);
    assert.match(html,/119-120/);
    assert.match(html,/provisional/);
    assert.match(html,/footnotes/);
    assert.doesNotMatch(html,/internal|raw note/);
  }
  assert.match(overview({...details,years_raw:'1881',pocket_vetoes:null}),/Pocket vetoes<\/dt><dd>Not reported/);
});

test('the Senate snapshot distinguishes administration totals from overrides', () => {
  const table = dataset('historical_veto_snapshots','snapshot_id');
  const html = vetoProfile(table,{snapshot_id:'snapshot-a',title:'Senate summary',observed_at:'2026-11-13',
    administration_rows:47n,regular_vetoes:1533n,pocket_vetoes:1066n,total_vetoes:2599n,overridden_vetoes:112n,
    scope:'Source scope and exclusions.'});
  assert.match(html,/<h1>Senate summary<\/h1>/);
  assert.match(html,/Total vetoes<\/dt><dd>2,599<\/dd>/);
  assert.match(html,/Administrations<\/dt><dd>47<\/dd>/);
  assert.match(html,/Overridden<\/dt><dd>112<\/dd>/);
  assert.match(html,/Source scope and exclusions/);
});

test('county profiles preserve five-digit IDs, unit, survey window and the published margin of error', () => {
  const table = dataset('census_acs_county_observations','vintage','county_geoid','measure');
  table.columns[0].type = 'INTEGER';
  const county = {vintage:2024,county_geoid:'01001',measure:'median_household_income',name:'Autauga County, Alabama',
    unit:'USD; inflation-adjusted to vintage',estimate_raw:'72481',margin_raw:'5640',estimate_status:'numeric',
    margin_status:'numeric',estimate_annotation:null,margin_annotation:null};
  const profile = changes => {
    const row = {...county,...changes};
    const route = mod.exports.profileForRow(table,row);
    assert.equal(route.kind,'profile');
    const props = {row,table,route,sections:[],collection:{tables:[table],joins:[]}};
    const ordinary = render({...props,row:{estimate:1,margin_of_error:1,variable_metadata_json:'hidden raw data',...row}});
    const prepared = render({...props,lookup:undefined,preparedTable:{row,counts:{}}});
    assert.equal(ordinary.split('Sources and coverage')[0],prepared.split('Sources and coverage')[0]);
    return prepared;
  };
  const income = profile({});
  assert.match(income,/<h1>Autauga County, Alabama<\/h1>/);
  assert.match(income,/2020–2024/);
  assert.match(income,/01001/);
  assert.match(income,/Median household income/);
  assert.match(income,/\$72,481/);
  assert.match(income,/90% margin of error<\/dt><dd>±\$5,640/);
  assert.match(income,/2024 dollars/);
  const population = {measure:'population',unit:'persons',estimate_raw:'0',margin_raw:'0'};
  assert.match(profile(population),/Population<\/dt><dd>0<\/dd>.*±0/);
  assert.match(profile({estimate_raw:'1234567890123456789'}),/1,234,567,890,123,456,789/);
  assert.match(profile({unit:'other'}),/check the measure, period and units/);
  assert.doesNotMatch(profile({estimate_raw:'-666666666',estimate_status:'unknown'}),/666666666/);
  const controlled = profile({...population,margin_status:'controlled_estimate',margin_raw:'-555555555',margin_annotation:'*****'});
  assert.match(controlled,/Controlled estimate/);
  assert.doesNotMatch(controlled,/555555555|±0/);
  const unavailable = profile({estimate_raw:'-666666666',estimate_status:'unavailable',estimate_annotation:'-',
    margin_raw:'-222222222',margin_status:'insufficient_observations',margin_annotation:'**'});
  assert.match(unavailable,/Unavailable.*Insufficient observations/);
  assert.doesNotMatch(unavailable,/666666666|222222222|±|\$0/);
});

function connection(table, record, tables = [], joins = [], origin = members, state = {}) {
  const collection = {tables:[table,...tables],joins};
  const html = render({collection,table:origin,sections:[{...service,table}],page:{...page,rows:[record],...state}});
  return html.match(/<ul>(.*?)<\/ul>/s)?.[1];
}

function forward(child,parent,column) {
  return {child:child.id,parent:parent.id,child_columns:[column],parent_columns:[column]};
}

test('committee assignments, referrals, votes and cosponsorships retain exact evidence behind the subject',()=>{
  const committee=dataset('committees','system_code');
  const roll=dataset('roll_call_votes','vote_id');
  const seat=dataset('committee_assignments','congress','system_code','bioguide_id');
  const referral=dataset('bill_committees','bill_id','system_code');
  const cosponsor=dataset('bill_cosponsors','bill_id','cosponsor_index');
  cosponsor.columns.push({name:'bioguide_id',type:'VARCHAR'});
  const vote=dataset('member_votes','vote_id','member_key');
  vote.columns.push({name:'bioguide_id',type:'VARCHAR'});
  const record={bioguide_id:'G000386',member_key:'lis:S123',member_name:'Grassley',name_last:'Grassley',
    full_name:'Charles Grassley',congress:'119',vote_id:'119-senate-1-506',system_code:'ssfi00',committee_name:'Finance',
    name:'Finance',bill_id:'119-s-3727',cosponsor_index:'7',sponsorship_withdrawn_date:'2026-01-04',position:'Not Voting'};
  for(const [table,origin,target,primary,secondary] of [
    [seat,members,committee,'Finance','assignment'],[seat,committee,members,'Grassley','assignment'],
    [referral,bills,committee,'Finance','referral'],[referral,committee,bills,'S. 3727','referral'],
    [vote,roll,members,'Grassley','member vote'],[vote,members,roll,'Not Voting','member vote'],
    [cosponsor,bills,members,'Charles Grassley','cosponsorship'],[cosponsor,members,bills,'S. 3727','cosponsorship'],
  ]) {
    const joins=[forward(table,target,target.recordIdentity.columns[0])];
    const html=connection(table,record,[target],joins,origin);
    const anchors=[...html.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)];
    assert.equal(anchors.length,2,html);
    assert.ok(anchors[1][1].includes('table='+table.id+'&amp;'),html);
    assert.equal(anchors[1][2],'View '+secondary);
    assert.ok(anchors[0][1].includes('table='+target.id+'&amp;'),html);
    assert.ok(anchors[0][2].includes(primary),html);
    if(table===cosponsor) assert.match(html,/Withdrawn 2026-01-04/);
    if(table===vote) assert.match(html,/Not Voting/);
  }
});

test('refused joins retain local evidence, unverified rows and duplicate keys stay unlinked',()=>{
  const table=dataset('committee_assignments','congress','system_code','bioguide_id');
  const target=dataset('committees','system_code');
  const seat={bioguide_id:'G000386',congress:'119',system_code:'ssfi00',committee_name:'Finance'};
  const join=forward(table,target,'system_code');
  for(const [tables,joins] of [[[target],[]],[[target,target],[join]],[[target],[{...join,direction:'incoming'}]],
    [[target],[{...join,directions:{forward:{available:false}}}]]]) {
    const html=connection(table,seat,tables,joins);
    assert.match(html,/Finance/);
    assert.match(html,/table=committee_assignments.*ssfi00/);
    assert.doesNotMatch(html,/table=committees/);
  }
  for(const state of [{linkable:[false]},{rows:[seat,seat]}]) {
    assert.doesNotMatch(connection(table,seat,[target],[join],members,state),/<a /);
  }
  const preview=render({collection:{tables:[table,target],joins:[join]},sections:[{...service,table}],
    previews:{[service.id]:{rows:[seat,seat],count:2}}});
  assert.doesNotMatch(preview,/table=committees|table=committee_assignments/);
  const noName=connection(table,{...seat,committee_name:null},[target],[join]);
  assert.match(noName,/table=committees[^"]*">[^<]*ssfi00/);
});

test('display names appear first in list and heading regardless of key order and title length',()=>{
  for(const [id,key,fields,label,context] of [
    ['committee_meetings',{event_id:'118455'},{title:'Senate amendment to H.R. 1 – One Big Beautiful Bill Act',meeting_date:'2025-07-02'},'Senate amendment to H.R. 1 – One Big Beautiful Bill Act','2025-07-02'],
    ['bill_publisher_summaries',{summary_version_code:'55'},{action_desc:'Passed Senate',action_date:'2025-07-01'},'Passed Senate','2025-07-01'],
    ['scorecard_items',{item_id:'House:A'},{title:'Paycheck Fairness Act (H.R. 17)',item_kind_text:'cosponsorship'},'Paycheck Fairness Act (H.R. 17)','cosponsorship'],
    ['scorecard_members',{publisher_member_key:'Ernst%20Joni'},{member_name:'Joni Ernst',chamber_text:'Senate',state:'IA'},'Joni Ernst','Senate · IA'],
    ['lobbying_activities',{filing_uuid:'filing',activity_index:'0'},{general_issue_code:'BUD',general_issue_code_display:'Budget/Appropriations'},'Budget/Appropriations','BUD'],
    ['scorecard_metrics',{metric_id:'m1'},{name:'Budget votes',chamber_text:'Senate'},'Budget votes','Senate'],
    ['bill_subjects',{bill_id:'119-hr-1'},{policy_area:'Taxation',subject_count:0n},'Taxation','0 subjects'],
    ['other',{id:'1'},{title:'Long title '.repeat(24)+'end'},'Long title '.repeat(24)+'end',''],
  ]) {
    const table=dataset(id,...Object.keys(key));
    const record={...key,...fields};
    const html=connection(table,record);
    assert.ok(html.includes('>'+label+'</a>'),html);
    assert.ok(html.includes(context),html);
    assert.doesNotMatch(html.replaceAll(/href="[^"]+"/g,''),/Ernst%20Joni/);
    const detail=render({table,row:record,route:mod.exports.profileForRow(table,record)});
    assert.ok(detail.includes('>'+label+'</h1>'),detail);
  }
});

test('a purpose-free amendment identifies its measure without losing the exact revision',()=>{
  const table=dataset('amendments','amendment_id','update_date','source_revision_sha256');
  table.columns.push({name:'amended_bill_id',type:'VARCHAR'});
  const record={amendment_id:'119-samdt-7057',update_date:'2026-12-11',source_revision_sha256:'sha256:1234',
    purpose:' ',amended_bill_id:'119-hr-1520'};
  const join=forward(table,bills,'amended_bill_id');
  join.parent_columns=['bill_id'];
  const html=connection(table,record,[bills],[join]);
  assert.match(html,/table=amendments.*source_revision_sha256[^"]*">S.Amdt. 7057 to H.R. 1520/);
  assert.match(html,/table=congress_bills.*119-hr-1520/);
  assert.doesNotMatch(connection(table,record,[bills]),/table=congress_bills/);
  const detail=render({table,row:record,route:mod.exports.profileForRow(table,record)});
  assert.match(detail,/S.Amdt. 7057 to H.R. 1520/);
  assert.doesNotMatch(detail.split('Sources and coverage')[0].replaceAll(/href="[^"]+"/g,''),/sha256/);
  assert.match(detail,/Sources and coverage.*sha256:1234/);
});

test('blank fields fall back to a readable record key, and markup is displayed as text',()=>{
  const table={...dataset('other','id','source_sha256'),label:'Meeting'};
  const record={source_url:'https://example.org',id:'42',source_sha256:'sha256:123',title:' ',name:null};
  const html=connection(table,record).replaceAll(/href="[^"]+"/g,'');
  assert.match(html,/Meeting · Id 42/i);
  assert.doesNotMatch(html,/example.org|sha256/);
  const title=connection(table,{...record,title:'<b>Judiciary</b>'});
  assert.match(title,/&lt;b&gt;Judiciary&lt;\/b&gt;/);
  assert.doesNotMatch(title,/<b>/);
});

test('the same committee in two cycles has distinct link labels and destinations',()=>{
  const table=dataset('fec_committee_history','committee_id','cycle');
  table.columns[1].type='INTEGER';
  const name='HISPANIC COMMITTEE FOR DEMOCRATIC GOVERNMENT(CARTER)';
  const rows=[1980,1982].map(cycle=>({committee_id:'C99003378',cycle,name}));
  const html=connection(table,rows[0],[],[],members,{rows});
  const anchors=[...html.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)];
  assert.equal(anchors.length,2,html);
  rows.forEach(({cycle},i)=>{
    assert.ok(anchors[i][1].includes('C99003378') && anchors[i][1].includes(String(cycle)));
    assert.equal(anchors[i][2],name+' · '+cycle+' election cycle');
  });
});

test('lobbying records describe the parties and reporting period without exposing a UUID',()=>{
  const table=dataset('lobbying_filings','filing_uuid');
  const filing_uuid='fffb8983-6b13-41c8-9f1f-9742c99adfea';
  const row={filing_uuid,filing_year:2010n,filing_period:'fourth_quarter',filing_type:'Q4'};
  const parties={client_name:'Acme',registrant_name:'Zenith'};
  const html=connection(table,{...row,...parties});
  assert.match(html,/>Client Acme · Registrant Zenith · 2010 · Fourth quarter<\/a>/);
  const quarterly=connection(dataset('lobbying_quarterly_profiles','profile_id'),
    {profile_id:'profile',...parties,filing_year:2010n,filing_period:'fourth_quarter'});
  assert.match(quarterly,/>Client Acme · Registrant Zenith · 2010 · Fourth quarter<\/a>/);
  assert.ok(html.includes(filing_uuid));
  assert.ok(!html.replaceAll(/href="[^"]+"/g,'').includes(filing_uuid));
  const indexed={...row,filing_type_display:'4th Quarter - Report',registrant_id:'1375',client_id:'102611'};
  const detail=render({table,row:indexed,route:mod.exports.profileForRow(table,indexed)});
  assert.match(detail,/<h1>2010 · 4th Quarter - Report<\/h1>/);
  assert.match(detail,/Client ID<\/dt><dd>102611/);
  assert.match(detail,/Registrant ID<\/dt><dd>1375/);
  const named=render({table,row:{...indexed,...parties},route:mod.exports.profileForRow(table,indexed)});
  assert.doesNotMatch(named,/Client ID<\/dt>|Registrant ID<\/dt>/);
  assert.ok(!detail.split('Sources and coverage')[0].replaceAll(/href="[^"]+"/g,'').includes(filing_uuid));
  assert.match(detail,/Sources and coverage.*fffb8983/);
});

test('profile headers put legislative context above identifiers and technical provenance',()=>{
  const main=html=>html.split('Sources and coverage')[0].replaceAll(/href="[^"]+"/g,'');
  const bill={bill_id:'119-hr-1',title:'Reconciliation',sponsor_full_name:'A. Member',sponsor_bioguide_id:'E000295'};
  const measure=render({table:bills,row:bill,route:mod.exports.profileForRow(bills,bill)});
  assert.match(main(measure),/H\.R\. 1 \(119th Congress\)/);
  assert.match(main(measure),/Sponsor.*A\. Member/);
  assert.doesNotMatch(main(measure),/119-hr-1|E000295|One exact match/);
  assert.match(measure,/Sources and coverage.*119-hr-1/);
  const roll=dataset('roll_call_votes','vote_id');
  const vote={vote_id:'119-senate-1-506',question:'On the Cloture Motion',chamber:'senate',result:'Cloture Motion Agreed to',vote_day:'2025-09-09'};
  const detail=render({table:roll,row:vote,route:mod.exports.profileForRow(roll,vote)});
  assert.match(main(detail),/Senate roll call 506.*Congress 119.*Session 1/);
  assert.match(main(detail),/Result<\/dt><dd>Cloture Motion Agreed to/);
  assert.doesNotMatch(main(detail),/119-senate-1-506|One exact match/);
  assert.match(detail,/Sources and coverage.*119-senate-1-506/);
});

test('the committee profile explains an observed false and retains dated publication caveats',()=>{
  const table=dataset('committees','system_code');
  const item={name:'Finance Committee',system_code:'ssfi00',chamber:'Senate',is_current:false,is_subcommittee:false,committee_type:'Standing'};
  const html=render({table,row:item,route:mod.exports.profileForRow(table,item)});
  const main=html.split('Sources and coverage')[0].replaceAll(/href="[^"]+"/g,'');
  assert.match(main,/Standing/);
  assert.match(main,/Current committee<\/dt><dd>No/);
  assert.match(main,/earlier publication/);
  assert.doesNotMatch(main,/ssfi00|Is subcommittee|>false<|additional lists/);
  assert.match(html,/Sources and coverage.*ssfi00/);
});

test('summaries prefer outcomes to process fields, keep zero, and omit empty fact boxes',()=>{
  const table=dataset('reports','report_id');
  const record={report_id:'123',title:'Observed report',capture_id:'internal',snapshot_id:'private',source_path:'disk',
    source_url:'https://example.test/',publisher_member_key:'private',processed_at:'raw',result:'Approved',count:0n};
  const detail=row=>render({table,row,route:mod.exports.profileForRow(table,row)}).split('Sources and coverage')[0];
  const summary=detail(record);
  assert.match(summary,/Result<\/dt><dd>Approved/);
  assert.match(summary,/Count<\/dt><dd>0/);
  assert.doesNotMatch(summary,/internal|private|disk|example.test/);
  assert.doesNotMatch(detail({report_id:'123',title:'Observed report'}),/profile-facts/);
});

test('a guarded bill reference displays the citation rather than a raw relationship column',()=>{
  const source=dataset('bill_committees','bill_id','system_code');
  const record={bill_id:'119-s-3727',system_code:'ssfi00',name:'Finance Committee'};
  const html=render({table:source,row:record,route:mod.exports.profileForRow(source,record),
    collection:{tables:[source,bills],joins:[forward(source,bills,'bill_id')]}});
  assert.match(html,/href="[^"]*119-s-3727[^"]*">S\. 3727 \(119th Congress\)<\/a>/);
  assert.doesNotMatch(html.split('Sources and coverage')[0],/>Bill id</);
});

test('nontechnical column names cannot put a digest or an encoded key back in the byline',()=>{
  const table=dataset('filings','record_id');
  for(const id of ['sha256:'+'a'.repeat(64),'Client%20Name','fffb8983-6b13-41c8-9f1f-9742c99adfea']){
    const item={record_id:id,title:'Filing',related_id:id,period:'FY 2023'};
    const html=render({table,row:item,route:mod.exports.profileForRow(table,item)});
    const [main,source]=html.split('Sources and coverage');
    assert.ok(!main.replaceAll(/href="[^"]+"/g,'').includes(id));
    assert.ok(source.includes(id));
    assert.match(main,/FY 2023/);
  }
});

test('publication dates qualify roster and committee status without duplicating unavailable labels',()=>{
  const published='2026-12-07';
  const main=html=>html.split('Sources and coverage')[0];
  assert.match(main(render({table:{...members,published}})),/Current roster.*Published Dec 7, 2026/);
  const table={...dataset('committees','system_code'),published};
  for(const is_current of [true,false]) {
    const item={name:'Finance',system_code:'ssfi00',is_current};
    const html=render({table,row:item,route:mod.exports.profileForRow(table,item)});
    assert.match(main(html),/Current committee.*Published Dec 7, 2026/);
  }
  const missing=render({page});
  assert.match(missing,/In publication order · Publication date unavailable/);
  assert.doesNotMatch(missing,/Published Publication date unavailable/);
});

test('an empty intermediate window only describes that part of the publication',()=>{
  const html=render({page:{...page,hasPrevious:true,done:false}});
  assert.match(html,/No matches in this part of the publication/);
  assert.match(html,/Continue checking/);
  assert.doesNotMatch(html,/No matches so far/);
});

test('an amendment description keeps its readable citation in the byline',()=>{
  const table=dataset('amendments','amendment_id');
  const item={amendment_id:'119-samdt-7057',purpose:'Revise the reporting deadline'};
  const detail=render({table,row:item,route:mod.exports.profileForRow(table,item)});
  assert.match(detail,/<h1>Revise the reporting deadline<\/h1>.*profile-byline.*S\.Amdt\. 7057/);
});

test('election profile headings never promote a worksheet ID to a person',()=>{
  const table=dataset('fec_election_results','record_id');
  const row={record_id:'observation-1',source_cycle:2016,candidate_id:'H4NC11086'};
  const props={table,row,route:mod.exports.profileForRow(table,row)};
  const heading=extra=>render({...props,...extra}).match(/<h1[^>]*>(.*?)<\/h1>/)[1];
  assert.doesNotMatch(heading({}),/H4NC11086/);
  assert.equal(heading({contextFacts:[{label:'Ballot entry',value:'n/a'},{label:'Election',value:'2016 · Senate'}]}),'2016 · Senate');
});

test('matched action results distinguish the publisher credit from the official vote without an edition fetch',()=>{
  const table=dataset('scorecard_member_item_results','result_id');
  const row={result_id:'printed-cell',result_text:'W'};
  const contextFacts=[['Member','Don Young'],['Item','Dodd-Frank'],['Scorecard','2015 Voting Record'],
    ['Publisher credit','W'],['Official vote','Yea']].map(([label,value])=>({label,value}));
  const html=render({table,row,contextFacts,route:mod.exports.profileForRow(table,row)});
  assert.match(html,/Don Young · Dodd-Frank/);
  assert.match(html,/Publisher credit<\/dt><dd>W/);
  assert.match(html,/Official vote<\/dt><dd>Yea/);
  assert.equal(html.match(/2015 Voting Record/g).length,1);
});

test('the explicit all-agency key is distinct from missing agency or stratum fields',()=>{
  const table=dataset('agency_lifecycle_stats','agency_code','stratum');
  const row={agency_code:null,stratum:'all',rules:35449,median_days:0,suppressed:false};
  const route=mod.exports.profileForRow(table,row);
  assert.equal(route.kind,'profile');
  assert.deepEqual(route.filters,[{column:'agency_code',value:'',isNull:true},{column:'stratum',value:'all'}]);
  assert.match(render({table,row,route}),/All agencies · All eligible proceedings/);
  for (const invalid of [{agency_code:''},{agency_code:undefined},{stratum:null},{stratum:''}])
    assert.equal(mod.exports.profileForRow(table,{...row,...invalid}).kind,'unavailable');
  assert.equal(mod.exports.profileForRow(dataset('other','agency_code','stratum'),row).kind,'unavailable');
});

test('rulemaking headings use reported subjects, distinguish derived windows and preserve the record URL',()=>{
  const digest='1234567890abcdef12345678';
  for (const [id,key,value,fields,expected] of [
    ['comment_periods','comment_period_id','comment_period_'+digest,{docket_ids:['DOT-12'],open_date:'2020-01-01',close_date:'2020-02-01'},'Derived comment window · Docket DOT-12 · 2020-01-01 to 2020-02-01'],
    ['rule_targets','rule_target_id',digest.repeat(2),{docket_id:'ABC',cfr_title:'2',cfr_part:'1800',rin:'3150-AL41'},'Docket ABC · 2 CFR part 1800 · RIN 3150-AL41'],
    ['regulatory_agenda_items','agenda_item_id','urn:rkaf:us:rin:1234-AB01',{rin:'1234-AB01'},'RIN 1234-AB01 · Regulatory agenda'],
    ['agenda_item_proceedings','relationship_id','agenda_proceeding_relationship_'+digest,{rin:'1234-AB01',evidence_date:'2020-01-01',evidence_id:'FAA-123@2020-01-01'},'RIN 1234-AB01 · Linked proceeding · 2020-01-01 · FAA-123'],
    ['proceedings','proceeding_id','proceeding_'+digest,{title:'Radio broadcasting'},'Radio broadcasting'],
    ['rulemaking_lifecycles','proceeding_id','proceeding_'+digest,{kind:'final_without_observed_proposal',agency_code:'BIS'},'BIS · Final rule without an observed proposal'],
    ['lifecycle_events','lifecycle_event_id',digest.repeat(2),{stage:'proposed',event_date:'2010-11-03',document_id:'2010-27825@2010-11-02'},'Proposed · 2010-11-03 · 2010-27825@2010-11-02'],
  ]){
    const table=dataset(id,key),row={[key]:value,...fields},route=mod.exports.profileForRow(table,row);
    const html=render({table,row,route,sections:[]});
    assert.ok(html.includes(expected),id);
    assert.ok(html.includes(encodeURIComponent(value)),id);
    assert.ok(!html.split('Sources and coverage')[0].replace(/<[^>]*>/g,'').includes(value),id);
  }
});
