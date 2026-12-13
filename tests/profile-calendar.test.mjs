import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {build} from 'esbuild';

const {outputFiles} = await build({stdin:{resolveDir:process.cwd(),contents:
  "export {serviceCongresses} from './lib/profile-calendar';export {readLocation} from './lib/explorer-location';"},
  bundle:true,platform:'node',format:'esm',write:false});
const {serviceCongresses, readLocation} = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const calendar=JSON.parse(readFileSync('lib/profile-calendar.v1.json'));
const table=(id,types)=>({id, metadataState:'current', recordIdentity:{basis:'declared_main_key',columns:Object.keys(types)},
  columns:Object.entries(types).map(([name,type])=>({name,type}))});
const terms=table('member_terms',{bioguide_id:'VARCHAR',term_index:'BIGINT'});
const sessions={...table('congress_sessions',{congress:'INTEGER',session:'VARCHAR'}),
  artifactDigest:calendar.artifactDigest,published:calendar.published,rows:calendar.file.rows,bytes:calendar.file.byteSize,
  members:[calendar.file]};
const collection={tables:[terms,sessions]};
const ernst={bioguide_id:'E000295',term_index:0n,term_type:'sen',term_start:'2015-01-06',term_end:'2021-01-03'};
const overlap=(from,to,type='sen')=>serviceCongresses(collection,{...ernst,term_type:type,term_start:from,term_end:to});
const numbers=({links})=>links.map(link=>link.congress);

test('Ernst service spans distinct Congress lists with no extra request or invented session identity',t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected request')});
  const first=serviceCongresses(collection,ernst);
  const second=serviceCongresses(collection,{...ernst,term_index:1n,term_start:'2021-01-03',term_end:'2027-01-03'});
  assert.deepEqual(numbers(first),[114,115,116]);
  assert.deepEqual(numbers(second),[117,118,119]);
  assert.equal(fetch.mock.callCount(),0);
  for (const {href,congress,label} of [...first.links,...second.links]){
    const state=readLocation(new URL(href,'https://spicygov.ai').search);
    assert.equal(state.id,'congress_sessions');
    assert.equal(state.view,'records');
    assert.deepEqual(state.filters,[{column:'congress',value:String(congress)}]);
    assert.equal(label,congress+'th Congress');
  }
  assert.deepEqual(calendar.sessions.filter(s=>s.congress===119).map(s=>s.session),['1','2']);
  assert.deepEqual(numbers(overlap('2021-01-02','2021-01-03')),[116]);
  assert.deepEqual(numbers(overlap('2021-01-03','2021-01-04')),[117]);
});

test('chamber disagreements, Senate-only sessions and documented corrections use the applicable dates',()=>{
  assert.deepEqual(numbers(overlap('2014-12-17','2014-12-20','rep')),[113]);
  assert.deepEqual(numbers(overlap('2014-12-17','2014-12-20')),[]);
  assert.equal(overlap('1929-03-04','1929-03-05').links[0].label,'71st Congress');
  assert.deepEqual(numbers(overlap('1929-03-04','1929-03-05','rep')),[]);
  assert.deepEqual(numbers(overlap('1983-05-01','1983-05-02')),[98]);
  assert.deepEqual(numbers(overlap('1901-12-01','1901-12-02')),[]);
  assert.deepEqual(numbers(overlap('1901-12-02','1901-12-03')),[57]);
  assert.ok(calendar.sessions.some(s=>s.congress===97 && s.disagreement==='senate-mistyped-year'));
});

test('an open session includes only through the UTC publication day and an unstated end stays unknown',()=>{
  assert.deepEqual(numbers(overlap('2026-11-26','2026-11-27')),[119]);
  assert.match(overlap('2026-11-26','2026-12-31').note,/Nov 26, 2026/);
  assert.deepEqual(numbers(overlap('2026-11-27','2026-12-31')),[]);
  const missing=overlap('1793-03-04','1793-03-05');
  assert.deepEqual(missing.links,[]);
  assert.match(missing.note,/without a stated end/);
});

test('unverified calendar versions, unsupported filters, invalid terms and stale metadata cannot supply links',()=>{
  function refused(tables,patch={}){
    const output=serviceCongresses({tables},{...ernst,...patch});
    assert.deepEqual(output.links,[]);
    assert.ok(output.note);
  }
  for(const change of [{published:'2026-11-27'}, {artifactDigest:'abc'}, {members:[]}, {rows:1},
    {memberCount:2}, {members:[{...calendar.file,sha256:'wrong'}]}, {recordsAvailable:false},
    {columns:[{name:'congress',type:'VARCHAR'},sessions.columns[1]]},
    {recordIdentity:{...sessions.recordIdentity,columns:['congress']}}, {metadataState:'older-publication'}])
    refused([terms,{...sessions,...change}]);
  refused([terms]); refused([terms,sessions,sessions]); refused([sessions]);
  refused([{...terms,metadataState:'older-publication'},sessions]);
  for(const patch of [{term_index:undefined}, {term_start:'2015-02-29'}, {term_end:null}, {term_type:'unknown'},
    {term_start:'2015-01-06T00:00:00Z'}, {term_end:ernst.term_start}, {term_end:'2012-01-01'}])
    refused(collection.tables,patch);
});

test('newer roster data with a verified compatible schema can still use the exact session calendar',()=>{
  const refreshed={...terms,metadataState:'older-publication',columns:[...terms.columns,
    ...['term_start','term_end','term_type'].map(name=>({name,type:'VARCHAR'}))]};
  assert.deepEqual(numbers(serviceCongresses({tables:[refreshed,sessions]},ernst)),[114,115,116]);
});
