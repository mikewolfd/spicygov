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
const {scorecardPage,scoreSections,scoreVersions,loadScores,scoreRequest,ratingValue,Scores,ScorecardRow,recordTitle}=mod.exports;
const ids=['scorecards','scorecard_members','scorecard_member_links','scorecard_member_ratings',
  'scorecard_metrics','scorecard_items','scorecard_item_links'];
const sha='sha256:'+'a'.repeat(64);
const collection={tables:ids.map(id=>({id,metadataState:'current',members:[{sha256:sha}]})),joins:[]};
const target={kind:'members',id:'E000295'};
const source={scorecard_id:'aauw:118-final',publisher_member_key:'Senate:IOWA:Ernst%2C%20Joni:no-district'};
const metric={metric_id:'Senate:118',name:'118th Score',primary:true,period:'118th Congress',
  unit:'percent',value:'0',status:null,rank:null};
const result={...source,publisher:'AAUW Action Fund',edition:'118th Congress',congress:118,
  basis:'Congress stated by the publisher',ratings:[metric]};
const data={...target,rows:[result],stale:[]};
const row={...source,resolution_status:'resolved',bioguide_id:target.id};
const sum=text=>createHash('sha256').update(text).digest('hex');

test('load at most a manifest and one member file, only on selection, refuse stale or duplicate results',async t=>{
  assert.equal(scoreRequest('members',row),undefined);
  assert.deepEqual(scoreRequest('members',row,'scorecard_member_links'),target);
  assert.deepEqual(scoreRequest('congress_bills',{bill_id:'119-hr-1'},'scorecard_item_links'),{kind:'bills',id:'119-hr-1'});
  const files=new Map(), signal=new AbortController().signal;
  const mock=t.mock.method(globalThis,'fetch',async url=>new Response(files.get(url)));
  const put=value=>{const text=JSON.stringify(value),digest=sum(text);files.set('/scorecard-results/'+digest+'.json',text);return digest};
  const pin=(value,version=2)=>put({version,sources:Object.fromEntries(ids.map(id=>[id,sha])),members:{E000295:put(value)},bills:{},votes:{},editions:{}});
  const versions=scoreVersions(collection);
  assert.deepEqual(await loadScores(pin(data),versions,target,signal),data);
  assert.equal(mock.mock.callCount(),2);
  for (const table of collection.tables){
    const before=mock.mock.callCount();
    table.members[0].sha256='sha256:'+'b'.repeat(64);
    assert.equal(await loadScores(pin(data),scoreVersions(collection),target,signal),undefined);
    // The verified manifest is reused by digest. Only the version comparison changes.
    assert.equal(mock.mock.callCount(),before);
    table.members[0].sha256=sha;
  }
  for (const invalid of [{...data,id:'X'}, {...data,rows:[result,result]},
    {...data,rows:[{...result,ratings:[metric,metric]}]}, {...data,rows:[{...result,ratings:[{...metric,value:0}]}]},
    {...data,rows:[{...result,congress:'118'}]}, {...data,rows:[{...result,congress:0}]},
    {...data,rows:[{...result,congress:-1}]}, {...data,rows:[{...result,congress:1.5}]},
    {...data,rows:[{...result,basis:null}]}, {...data,stale:[source]},
    {...data,stale:[{...source,extra:1}]}, {kind:'members',id:target.id,rows:[result]}, {...data,rows:[],stale:[]}])
    assert.equal(await loadScores(pin(invalid),versions,target,signal),undefined);
  assert.equal(await loadScores(pin(data,1),versions,target,signal),undefined);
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
  const root=JSON.stringify({version:2,sources:Object.fromEntries(ids.map(id=>[id,sha])),
    members:{E000295:sum(payload)},bills:{},votes:{},editions:{}});
  const base='https://data.spicygov.ai/prepared-tables/';
  const files=new Map([[base+sum(root)+'.json',root],[base+sum(payload)+'.json',payload+' ']]);
  t.mock.method(globalThis,'fetch',async url=>new Response(files.get(url)));
  const load=()=>remote.exports.loadScores(sum(root),scoreVersions(collection),target,new AbortController().signal);
  // Altered bytes are refused and not kept, so the correct file still loads afterwards.
  assert.equal(await load(),undefined);
  files.set(base+sum(payload)+'.json',payload);
  assert.deepEqual(await load(),data);
});

const recipe=(parent,field,patch={})=>({table:parent,columns:[field],keys:[{parts:[{path:[field],from:'row'}],separator:'',pattern:'.+'}],
  guards:[{path:['resolution_status'],from:'row',values:['resolved']}],...patch});
const section=(id,parent,table,field,value,patch)=>({id:'s',label:'Scorecards',table:{id:table},filters:[],
  navigation:{id,source:table,mode:'row',targets:[recipe(parent,field,patch)]},connection:{id,target:0,values:[value]}});
const member=(value=target.id,patch,id='resolved_scorecard_member_links_members')=>section(id,'members','scorecard_member_links','bioguide_id',value,patch);

test('build the whole resolved list from the release, keep stale links visible, and know an absent subject has none',async t=>{
  const files=new Map(), signal=new AbortController().signal;
  t.mock.method(globalThis,'fetch',async url=>new Response(files.get(url)));
  const put=value=>{const text=JSON.stringify(value),digest=sum(text);files.set('/scorecard-results/'+digest+'.json',text);return digest};
  const old={scorecard_id:'old:117',publisher_member_key:'k'};
  const scores={...data,stale:[old]};
  const item={scorecard_id:'a:119',item_id:'i',reference_id:'r',publisher:'Alpha',edition:'e',title:'t',kind:null,date:null,
    position:null,congress:119,basis:'Placed by edition year 2025'};
  const items=kind=>({kind,id:kind==='bills'?'119-hr-1':'119-senate-1-1',rows:[item],stale:[]});
  const staleOnly={kind:'members',id:'S000001',rows:[],stale:[old]};
  const root=put({version:2,sources:Object.fromEntries(ids.map(id=>[id,sha])),members:{E000295:put(scores),S000001:put(staleOnly)},
    bills:{'119-hr-1':put(items('bills'))},votes:{'119-senate-1-1':put(items('votes'))},editions:{}});
  const list=await scorecardPage(root,collection,'members',{bioguide_id:target.id},member(),signal);
  assert.deepEqual(list,{scores,rows:[row,{...old,bioguide_id:target.id,resolution_status:'resolved'}]});
  assert.deepEqual(await scorecardPage(root,collection,'members',{bioguide_id:'B000001'},member('B000001'),signal),
    {scores:{kind:'members',id:'B000001',rows:[],stale:[]},rows:[]});
  assert.deepEqual(await scorecardPage(root,collection,'members',{bioguide_id:'S000001'},member('S000001'),signal),
    {scores:staleOnly,rows:[{...old,bioguide_id:'S000001',resolution_status:'resolved'}]});
  for (const [parent,field,value,id] of [['congress_bills','bill_id','119-hr-1','resolved_scorecard_item_links_congress_bills'],
      ['roll_call_votes','vote_id','119-senate-1-1','resolved_scorecard_item_links_roll_call_votes']]) {
    const {rows}=await scorecardPage(root,collection,parent,{[field]:value},section(id,parent,'scorecard_item_links',field,value),signal);
    assert.deepEqual(rows,[{scorecard_id:'a:119',item_id:'i',reference_id:'r',[field]:value,resolution_status:'resolved'}]);
  }
  // Anything but the exact recipe and the selected sources goes to the reader.
  for (const other of [member(target.id,{},'member_terms'),member('X'),member(target.id,{guards:[]}),
      member(target.id,{guards:[{path:['resolution_status'],from:'row',values:['resolved','conflict']}]}),
      member(target.id,{keys:[{parts:[{path:['bioguide_id'],from:'row',transform:'lower'}]}]}),
      member(target.id,{keys:[{parts:[{path:['bioguide_id'],from:'row'}],separator:'',pattern:'A\\d+'}]}),
      member(target.id,{table:'other'}),
      {...member(target.id),unavailable:'unavailable'},
      member(target.id,{columns:['member_key']})])
    assert.equal(await scorecardPage(root,collection,'members',{bioguide_id:target.id},other,signal),undefined);
  assert.equal(await scorecardPage(root,collection,'congress_bills',{bill_id:'119-hr-1'},member(),signal),undefined);
  const changed={...collection,tables:collection.tables.map((t,i)=>i?t:{...t,members:[{sha256:'sha256:'+'b'.repeat(64)}]})};
  assert.equal(await scorecardPage(root,changed,'members',{bioguide_id:target.id},member(),signal),undefined);
  const page={id:'s',status:'ready',done:true,hasPrevious:false,progress:0,rows:list.rows};
  assert.deepEqual(scoreSections('scorecard_member_links',page,scores).map(s=>[s.title,s.items]),
    [['118th Congress · 2023–2024',[0]],['Not verified for this publication',[1]]]);
  assert.match(render(scores,list.rows[1]),/could not be verified/);
});

test('one download serves concurrent readers even when one of them stops',async t=>{
  const text=JSON.stringify({version:2,sources:Object.fromEntries(ids.map(id=>[id,sha])),members:{},bills:{},votes:{},editions:{}});
  let release;
  const mock=t.mock.method(globalThis,'fetch',()=>new Promise(resolve=>{release=()=>resolve(new Response(text))}));
  const stop=new AbortController(), versions=scoreVersions(collection);
  const first=loadScores(sum(text),versions,target,stop.signal), second=loadScores(sum(text),versions,target,new AbortController().signal);
  stop.abort();
  await assert.rejects(first,/abort/i);
  release();
  assert.deepEqual(await second,{...target,rows:[],stale:[]});
  assert.deepEqual(await loadScores(sum(text),versions,target,new AbortController().signal),{...target,rows:[],stale:[]});
  assert.equal(mock.mock.callCount(),1);
});

test('group a complete list by Congress newest first, publishers in order, and leave a partial page alone',()=>{
  const link=(scorecard_id,status='resolved')=>({scorecard_id,publisher_member_key:'k',resolution_status:status,bioguide_id:target.id});
  const score=(scorecard_id,publisher,congress)=>({scorecard_id,publisher_member_key:'k',publisher,edition:'e',congress,basis:'',ratings:[]});
  const rows=[link('z:117'),link('life'),link('stale'),link('b:2026'),link('a:119'),link('open','unresolved'),link('a:117')];
  const scores={...target,stale:[],rows:[score('z:117','Zeta',117),score('life','Life',null),score('b:2026','beta',119),
    score('a:119','Alpha',119),score('a:117','Alpha',117)]};
  const page={id:'s',status:'ready',done:true,hasPrevious:false,progress:0,rows};
  assert.deepEqual(scoreSections('scorecard_member_links',page,scores),[
    {key:'119',title:'119th Congress · 2025–2026',items:[4,3]},
    {key:'117',title:'117th Congress · 2021–2022',items:[6,0]},
    {key:'0',title:'No single Congress',items:[1]},
    {key:'-1',title:'Not verified for this publication',items:[2,5]}]);
  for (const partial of [{...page,done:false},{...page,hasPrevious:true},{...page,status:'loading'},{...page,rows:[]}])
    assert.equal(scoreSections('scorecard_member_links',partial,scores),undefined);
  assert.equal(scoreSections('scorecard_member_links',page,'loading'),undefined);
  assert.equal(scoreSections('scorecard_member_ratings',page,scores),undefined);
  const items={kind:'bills',id:'119-hr-1',stale:[],rows:[{scorecard_id:'a:119',item_id:'i',reference_id:'r',publisher:'Alpha',edition:'e',title:'t',congress:119}]};
  const item={scorecard_id:'a:119',item_id:'i',reference_id:'r',resolution_status:'resolved',bill_id:'119-hr-1'};
  assert.deepEqual(scoreSections('scorecard_item_links',{...page,rows:[item]},items).map(s=>[s.key,s.items]),[['119',[0]]]);
});

test('show how an edition was placed and mark a lifetime result inside a session list',()=>{
  const life={...metric,metric_id:'life',name:'Freedom Score',period:'lifetime',value:'0'};
  const html=render({...data,rows:[{...result,ratings:[metric,life]}]},row);
  assert.match(html,/118th Score.*<strong>0%<\/strong>.*Freedom Score · lifetime.*<strong>0%<\/strong>.*Not limited to one session/);
  assert.equal(html.match(/Not limited to one session/g).length,1);
  assert.match(html,/Congress stated by the publisher · <a href="\/source">View match evidence/);
  assert.doesNotMatch(render({...data,rows:[{...result,basis:''}]},row),/stated by the publisher|Not limited/);
});
