import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';

const {outputFiles} = await build({
  entryPoints: ['components/profiles/profile-view.tsx'], bundle:true, format:'cjs', platform:'node',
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
