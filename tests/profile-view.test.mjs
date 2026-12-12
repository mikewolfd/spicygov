import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';

const {outputFiles} = await build({
  stdin:{resolveDir:process.cwd(), contents:`export * from './components/profiles/profile-view';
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
  assert.equal(html.match(/href="[^"]*entity_eft_indicator/g)?.length,2);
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
  assert.match(html,/Choice 5.*<summary>More connections \(2\)<\/summary>.*Choice 6.*Choice 7.*<\/details>.*<h2>Choice 7<\/h2>/);
});

test('a prepared overview shows publication counts, labels previews and preserves observed zero', () => {
  const sponsored = {id:bills.id,label:'Sponsored bills',table:bills,filters:[]};
  const rows = [1,2,3].map(i=>({bill_id:'119-s-'+i,title:'Bill '+i}));
  const html = render({lookup:undefined, sections:[service,sponsored], previews:{
    member_terms:{count:0,rows:[]}, congress_bills:{count:362,rows},
  }});
  assert.match(html,/0 records in the/);
  assert.match(html,/Latest 3 of 362 records in the/);
  assert.match(html,/Browse all sponsored bills/);
  assert.match(html,/Bill 3/);
  assert.doesNotMatch(html,/No service|Profile unavailable/);
  assert.doesNotMatch(render({page,previews:{member_terms:{count:0,rows:[]}}}),/0 records in the/);
});
