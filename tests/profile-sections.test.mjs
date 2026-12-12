import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';

const {outputFiles} = await build({stdin: {resolveDir: process.cwd(), contents:
  "export * from './lib/profile-sections';export {readPage} from './lib/reader';"},
  platform: 'node', format: 'esm', bundle: true, write: false});
const {profileSections, sectionRequest, sectionBinding, readPage} =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

const members = {id: 'members', columns: [{name:'bioguide_id',type:'VARCHAR'}]};
const terms = {id:'member_terms', recordIdentity:{columns:['bioguide_id','term_index']},
  columns:['bioguide_id','term_index','term_state','unrelated'].map(name=>({name,type:name==='term_index'?'BIGINT':'VARCHAR'})),
  members:[{etag:'v1'}]};
const join = {child:terms.id, parent:members.id, child_columns:['bioguide_id'],parent_columns:['bioguide_id'],
  directions:{reverse:{available:true}}};
const collection = {tables:[members,terms],joins:[join]};
const row = {bioguide_id:'E000295',current_term_district:'0'};
const route = {id:'members',href:'/?',kind:'profile',filters:[{column:'bioguide_id',value:'E000295'}]};

test('only complete direct member references qualify, with bounded and narrow reads',async () => {
  const geography = {...join,child_columns:['district'],parent_columns:['current_term_district']};
  const sections = profileSections({...collection,joins:[geography,join]},route,row);
  assert.deepEqual(sections.map(s=>s.id), ['member_terms']);
  const request = await sectionRequest(sections[0],0);
  assert.deepEqual(request.columns,['bioguide_id','term_index','term_state']);
  assert.deepEqual(request.filters,route.filters);
  assert.equal(request.maxScanRows,250000);
  assert.equal(request.sort,undefined);
  assert.equal(profileSections(collection,route,{bioguide_id:'someone else'}).length,0);
  const [blocked] = profileSections({...collection,joins:[{...join,directions:{reverse:{available:false}}}]},route,row);
  assert.ok(blocked.unavailable);
  await assert.rejects(sectionRequest(blocked,0),/qualified/);
  assert.notEqual(sectionBinding(sections[0]),sectionBinding({...sections[0],table:{...terms,members:[{etag:'v2'}]}}));
});

test('reverse scorecard links retain the recorded resolution guard',async () => {
  const navigation = {id:'resolved_scorecard_member_links_members',source:terms.id,available:true,mode:'row',
    targets:[{table:members.id,completeKey:true,columns:['bioguide_id'],directions:join.directions,
      available:true,guards:[{from:'row',path:['resolution_status'],values:['resolved']}]}]};
  const [section] = profileSections({...collection,joins:[],navigation:[navigation]},route,row);
  const request = await sectionRequest(section,0);
  assert.equal(request.navigation,navigation);
  assert.deepEqual(request.connection,{id:navigation.id,target:0,values:['E000295']});
  assert.deepEqual(request.filters,[]);
  assert.equal(profileSections({...collection,joins:[],navigation:[{...navigation,candidates:true}]},route,row).length,0);
});

test('a later section page refuses a target-only replacement instead of rebinding silently',async t => {
  const bytes = readFileSync(new URL('fixtures/part0.parquet',import.meta.url));
  const table = {id:'sample',columns:[{name:'id',type:'VARCHAR'}],rows:70,
    members:[{url:'https://example.invalid/target',byteSize:bytes.length,rows:70}]};
  const section = {id:'sample',table,filters:[{column:'id',value:'1'}]};
  let version='"first"',heads=0;
  t.mock.method(globalThis,'fetch',async (_url,init) => {
    if(init.method==='HEAD'){
      heads++;
      return new Response(null,{headers:{etag:version,'content-length':String(bytes.length)}});
    }
    const headers=new Headers(init.headers);
    if(headers.get('if-match')!==version)return new Response(null,{status:412});
    const [,lo,hi]=headers.get('range').match(/^bytes=(\d+)-(\d+)$/);
    return new Response(bytes.subarray(+lo,+hi+1),{status:206,headers:{etag:version,'content-range':'bytes '+lo+'-'+hi+'/'+bytes.length}});
  });
  const request=await sectionRequest(section,0);
  const first=await readPage({...request,maxScanRows:1});
  assert.equal(first.done,false);
  assert.deepEqual(first.rows,[]);
  const later=await sectionRequest(section,first.cursor,request.table);
  assert.equal((await readPage(later)).rows[0].id,'1');
  version='"changed"';
  await assert.rejects(readPage(later),/file changed/);
  assert.equal(heads,1);
});

test('Stop interrupts version discovery and renewal before another file is checked',async t => {
  const table = {id:'sample',columns:[{name:'id',type:'VARCHAR'}],rows:4,
    members:[0,1,2,3].map(n=>({url:'https://example.invalid/'+n,byteSize:16,rows:1}))};
  const section = {id:'sample',table,filters:[{column:'id',value:'1'}]};
  let controller, requests;
  t.mock.method(globalThis,'fetch',async (_url,init) => {
    requests++;
    controller.abort();
    if(init.signal?.aborted) init.signal.throwIfAborted();
    return new Response(null,{headers:{etag:'"sample"', 'content-length':'16'}});
  });
  for (const pinned of [undefined,{...table,members:table.members.map(m=>({...m,etag:'"sample"'}))}]) {
    controller = new AbortController();
    requests=0;
    await assert.rejects(sectionRequest(section,0,pinned,controller.signal),{name:'AbortError'});
    assert.equal(requests,1);
  }
});
