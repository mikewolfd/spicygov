import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {createElement as h} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const {outputFiles}=await build({stdin:{resolveDir:process.cwd(),contents:`
  export * from './lib/scorecard-results';
  export * from './components/profiles/scorecard-results';
  export {recordTitle} from './components/profiles/record-links';`},
  bundle:true,platform:'node',format:'cjs',external:['react','react/jsx-runtime'],write:false});
const mod={exports:{}};
new Function('require','module','exports',outputFiles[0].text)(createRequire(import.meta.url),mod,mod.exports);
const {scoreVersions,loadScores,scoreRequest,ratingValue,Scores,ScorecardRow,recordTitle}=mod.exports;
const ids=['scorecards','scorecard_members','scorecard_member_links','scorecard_member_ratings',
  'scorecard_metrics','scorecard_items','scorecard_item_links'];
const sha='sha256:'+'a'.repeat(64);
const collection={tables:ids.map(id=>({id,metadataState:'current',members:[{sha256:sha}]})),joins:[]};
const target={kind:'members',id:'E000295'};
const source={scorecard_id:'aauw:118-final',publisher_member_key:'Senate:IOWA:Ernst%2C%20Joni:no-district'};
const metric={metric_id:'Senate:118',name:'118th Score',primary:true,period:'118th Congress',
  unit:'percent',value:'0',status:null,rank:null};
const result={...source,publisher:'AAUW Action Fund',edition:'118th Congress',ratings:[metric]};
const data={...target,rows:[result]};
const row={...source,resolution_status:'resolved',bioguide_id:target.id};
const sum=text=>createHash('sha256').update(text).digest('hex');

test('load at most a manifest and one member file, only on selection, refuse stale or duplicate results',async t=>{
  assert.equal(scoreRequest('members',row),undefined);
  assert.deepEqual(scoreRequest('members',row,'scorecard_member_links'),target);
  assert.deepEqual(scoreRequest('congress_bills',{bill_id:'119-hr-1'},'scorecard_item_links'),{kind:'bills',id:'119-hr-1'});
  const files=new Map(), signal=new AbortController().signal;
  const mock=t.mock.method(globalThis,'fetch',async url=>new Response(files.get(url)));
  const put=value=>{const text=JSON.stringify(value),digest=sum(text);files.set('/scorecard-results/'+digest+'.json',text);return digest};
  const pin=value=>put({version:1,sources:Object.fromEntries(ids.map(id=>[id,sha])),members:{E000295:put(value)},bills:{},votes:{},editions:{}});
  const versions=scoreVersions(collection);
  assert.deepEqual(await loadScores(pin(data),versions,target,signal),data);
  assert.equal(mock.mock.callCount(),2);
  for (const table of collection.tables){
    const before=mock.mock.callCount();
    table.members[0].sha256='sha256:'+'b'.repeat(64);
    assert.equal(await loadScores(pin(data),scoreVersions(collection),target,signal),undefined);
    assert.equal(mock.mock.callCount(),before+1);
    table.members[0].sha256=sha;
  }
  for (const invalid of [{...data,id:'X'}, {...data,rows:[result,result]},
    {...data,rows:[{...result,ratings:[metric,metric]}]}, {...data,rows:[{...result,ratings:[{...metric,value:0}]}]}])
    assert.equal(await loadScores(pin(invalid),versions,target,signal),undefined);
  assert.equal(await loadScores('a'.repeat(64),versions,target,signal),undefined);
  const expired=AbortSignal.abort();
  await assert.rejects(loadScores(pin(data),versions,target,expired),/abort/i);
});

const render=(data,row,id='scorecard_member_links')=>renderToStaticMarkup(h(Scores.Provider,{value:data},
  h(ScorecardRow,{row,table:{id},collection,evidence:'/source'})));
test('credit a zero only to the exact member and edition, preserve other grades, never imply a zero for missing data',()=>{
  const html=render({...target,rows:[{...result,ratings:[metric,{...metric,metric_id:'old',primary:false,value:'14%'}]}]},row);
  assert.match(html,/AAUW Action Fund.*0%.*Other published scores.*14%/);
  assert.doesNotMatch(html,/14%%|Ernst%2C/);
  assert.match(render({...target,rows:[{...result,ratings:[]}]},row),/without a published rating/);
  for(const patch of [{resolution_status:'ambiguous'},{bioguide_id:'X'},{publisher_member_key:'X'},{scorecard_id:'X'}]){
    const refused=render(data,{...row,...patch});
    assert.match(refused,/href="\/source".*could not be verified/);
    assert.doesNotMatch(refused,/0%/);
  }
  assert.equal(ratingValue('A+','grade'),'A+');
  assert.equal(ratingValue('N/A','%'),'N/A');
  assert.equal(ratingValue('0','points'),'0 points');
});

test('retain the publisher mark, distinguish cosponsorship from an official vote and unknown eligibility',()=>{
  const sample={id:row.scorecard_id,kind:'editions',rows:[{members:[{...source,name:'Ernst, Joni'}],
    items:[{item_id:'A',kind:'cosponsorship',title:'Paycheck Fairness Act'}],metrics:[metric]}]};
  const html=render(sample,{...source,item_id:'A',metric_id:metric.metric_id,result_text:'✗',counts_toward_metric:null},'scorecard_member_item_results');
  assert.match(html,/Ernst, Joni.*Paycheck Fairness Act.*cosponsorship.*Publisher result ✗/);
  assert.doesNotMatch(html,/Nay|Official vote|Counts toward|Excluded/);
});

test('available names replace technical identifiers across unrelated subject areas',()=>{
  for(const [id,record,heading] of [
    ['cms_part_d_drug_spending',{brand_name:'Drug brand'},'Drug brand'],
    ['court_dockets',{case_name:'Example case'},'Example case'],
    ['fjc_judges',{first_name:'Jane',last_name:'Doe'},'Jane Doe'],
    ['unclassified',{},'Details'],
  ]) assert.equal(recordTitle({id,label:'Details',recordIdentity:{columns:['record_id']}},{record_id:sha,...record}),heading);
});

test('publisher threshold and N/A flags qualify ratings consistently on member, list and detail views',()=>{
  const examples=[
    ['ila:2025-api-catalogue','score','false','100',/100%.*Did not meet the publisher’s threshold/],
    ['ila:api-details','leaderboard:lifetime:score','true','64',/64%.*Meets the publisher’s threshold/],
    ['ila:api-details','allScores:2023:score','1','13.33',/<strong>N\/A<\/strong>.*Reported value 13\.33%/],
    ['ila:api-details','scores:2025:score','0','0',/<strong>0%<\/strong>.*Publisher marked this value as applicable/],
    ['unknown:edition','score','1','40',/40%.*Publisher status 1/],
    ['ila:api-details','other','1','40',/40%.*Publisher status 1/],
    ['ila:api-details','other','Pending','40',/40%.*Publisher status Pending/],
  ];
  for(const [scorecard_id,metric_id,status,value,expected] of examples){
    const entry={...metric,metric_id,name:'Score',period:null,status,value};
    const member={...target,rows:[{...source,scorecard_id,publisher:'Test organization',edition:'Annual report',ratings:[entry]}]};
    const edition={id:scorecard_id,kind:'editions',rows:[{members:[],items:[],metrics:[entry]}]};
    const ratingRow={...source,scorecard_id,metric_id,value_status_text:status,value_text:value};
    const table={id:'scorecard_member_ratings'};
    const detail=renderToStaticMarkup(h(Scores.Provider,{value:edition},
      h(mod.exports.ScorecardSummary,{table,row:ratingRow})));
    for(const html of [render(member,{...row,scorecard_id}),render(edition,ratingRow,table.id),detail])
      assert.match(html,expected);
  }
});

test('outgoing matches, zero weights and untitled roll calls keep their own meaning',()=>{
  const sample={id:row.scorecard_id,kind:'editions',rows:[{members:[],metrics:[],
    items:[{item_id:'A',roll:'House roll call 4'}]}]};
  const html=renderToStaticMarkup(h(Scores.Provider,{value:sample},h(ScorecardRow,
    {row,origin:'scorecard_members',table:{id:'scorecard_member_links'},collection,evidence:'/source'})));
  assert.match(html,/Match status resolved.*E000295/);
  assert.doesNotMatch(html,/could not be verified/);
  const rule=render(sample,{...source,item_id:'A',participation_id:'cosponsorRating',weight_text:'0'},'scorecard_metric_items');
  assert.match(rule,/House roll call 4.*cosponsor Rating.*Weight 0/);
  const {ScorecardSummary}=mod.exports;
  const fallback=renderToStaticMarkup(h(ScorecardSummary,{table:{id:'scorecard_items'},
    row:{title:'Measure',item_kind_text:'cosponsorship',item_date_text:'2025',publisher_position_text:'Support'}}));
  assert.match(fallback,/cosponsorship.*2025.*Support.*Edition details unavailable/);
  const roll=renderToStaticMarkup(h(ScorecardSummary,{table:{id:'scorecard_items'},
    row:{title:null,chamber_text:'House',roll_number_text:'4'}}));
  assert.match(roll,/House roll call 4/);
});

test('remote releases read scorecards from the prepared object store and check the content hash',async t=>{
  const {outputFiles}=await build({entryPoints:['lib/scorecard-results.ts'],bundle:true,
    platform:'node',format:'cjs',write:false,define:{'import.meta.env.VITE_PREPARED_REMOTE':'"true"'}});
  const remote={exports:{}};
  new Function('require','module','exports',outputFiles[0].text)(createRequire(import.meta.url),remote,remote.exports);
  const payload=JSON.stringify(data);
  const root=JSON.stringify({version:1,sources:Object.fromEntries(ids.map(id=>[id,sha])),
    members:{E000295:sum(payload)},bills:{},votes:{},editions:{}});
  const base='https://data.spicygov.ai/prepared-tables/';
  const files=new Map([[base+sum(root)+'.json',root],[base+sum(payload)+'.json',payload]]);
  t.mock.method(globalThis,'fetch',async url=>new Response(files.get(url)));
  const load=()=>remote.exports.loadScores(sum(root),scoreVersions(collection),target,new AbortController().signal);
  assert.deepEqual(await load(),data);
  files.set(base+sum(payload)+'.json',payload+' ');
  assert.equal(await load(),undefined);
});
