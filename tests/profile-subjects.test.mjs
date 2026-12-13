import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const {outputFiles}=await build({entryPoints:['lib/dashboard-subjects.ts'],bundle:true,
  platform:'node',format:'esm',write:false,define:{'import.meta.env':'{}'}});
const {dashboardSubject}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
function table(id,key,...fields) {
  return {id,metadataState:'current',recordIdentity:{basis:'declared_main_key',columns:[key]},
    columns:[key,...fields].map(name=>({name,type:'VARCHAR'}))};
}
const link=(child,parent,column)=>({child:child.id,parent:parent.id,child_columns:[column],
  parent_columns:parent.recordIdentity.columns,completeKey:{parent:true},directions:{forward:{available:true}}});

test('verified voter names stay with their vote and require a forward member relationship',async()=>{
  const votes=table('member_votes','vote_id','bioguide_id'),members=table('members','bioguide_id');
  const row={bioguide_id:'E000295',vote_id:'119-senate-1-506',position:'Yea'};
  const join=link(votes,members,'bioguide_id');
  const collection={tables:[votes,members],joins:[join]};
  const controller=new AbortController();
  let reads=0;
  const read=async(_,href)=>{
    reads++;
    assert.match(href,/table=members.*E000295/);
    return {table:members,row:{name_official_full:'Joni Ernst'}};
  };
  const result=()=>dashboardSubject(collection,votes,row,controller.signal,read);
  assert.deepEqual(await result(),{...row,member_name:'Joni Ernst'});
  join.directions.forward.available=false;
  assert.equal(await result(),undefined);
  join.directions.forward.available=true;
  controller.abort();
  assert.equal(await result(),undefined);
  assert.equal(reads,1);
});

test('a missing judge cannot erase the case caption, and the panel is never the author',async()=>{
  const opinion=table('court_opinions','opinion_id','cluster_id','author_id');
  const cluster=table('court_opinion_clusters','cluster_id'),person=table('court_people','person_id');
  const collection={tables:[opinion,cluster,person],joins:[link(opinion,cluster,'cluster_id'),link(opinion,person,'author_id')]};
  const row={opinion_id:'1',cluster_id:'2',author_id:'3',opinion_type:'100trialcourt'};
  const result=await dashboardSubject(collection,opinion,row,new AbortController().signal,async(_,href)=>{
    if(href.includes('court_people'))throw Error('unavailable');
    return {table:cluster,row:{case_name_short:'Short caption',judges:'Panel',date_filed_is_approximate:true}};
  });
  assert.equal(result.case_name,'Short caption');
  assert.equal(result.author_str,undefined);
  assert.equal(result.approximate_filing_date,true);
});

test('lobbying activities show the parties from the exact filing without allocating money to an issue',async()=>{
  const activity=table('lobbying_activities','activity_index','filing_uuid');
  const filing=table('lobbying_filings','filing_uuid','client_id','registrant_id');
  const client=table('lobbying_clients','client_id'),agent=table('lobbying_registrants','registrant_id');
  const collection={tables:[activity,filing,client,agent],joins:[link(activity,filing,'filing_uuid'),
    link(filing,client,'client_id'),link(filing,agent,'registrant_id')]};
  const row={filing_uuid:'ABC',activity_index:'1'};
  const result=await dashboardSubject(collection,activity,row,new AbortController().signal,async(_,href)=>{
    if(href.includes('lobbying_filings'))return {table:filing,row:{client_id:'A',registrant_id:'B',expenses:'2000'}};
    if(href.includes('lobbying_clients'))return {table:client,row:{name:'Client A'}};
    return {table:agent,row:{name:'Registrant B'}};
  });
  assert.deepEqual(result,{...row,linked_client:'Client A',linked_registrant:'Registrant B'});
});
