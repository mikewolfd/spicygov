import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {build} from 'esbuild';
import policy from '../lib/profile-table-policy.json' with {type:'json'};

const {outputFiles} = await build({stdin:{resolveDir:process.cwd(),contents:`
  export {readPreparedTable} from './lib/prepared-profiles';
  export {readPreparedPage} from './lib/prepared-tables';
  export {profileSections} from './lib/profile-sections';
`},bundle:true,write:false,platform:'node',format:'esm'});
const {readPreparedTable,readPreparedPage,profileSections} = await import('data:text/javascript;base64,' +
  Buffer.from(outputFiles[0].text).toString('base64'));
const sha = text => createHash('sha256').update(text).digest('hex');
const fields = (id,values) => ({...Object.fromEntries(Object.keys(policy.tables[id].fields).map(k=>[k,null])), ...values});
const filters = values => Object.entries(values).map(([column,value]) => ({column,value:String(value)}));
const list = ({child,field}) => child+'.'+field;

function fixture(t) {
  const files = new Map(), heads = [];
  const store = object => {
    const text = JSON.stringify(object), id = sha(text);
    files.set('/prepared-tables/'+id+'.json',text);
    return id;
  };
  const sources = {};
  const tables = Object.entries(policy.tables).map(([id,{family,key,fields}])=>{
    const prefix = 'generations/'+family+'/'+sha(family);
    const artifactDigest = 'sha256:'+sha(family);
    const file = {rows:42,byteSize:123,sha256:'sha256:'+sha(id),
      url:'https://data.spicygov.ai/'+prefix+'/'+id+'.parquet'};
    sources[id] = {...file,artifactDigest,etag:'"verified"'};
    return {id,family,prefix,artifactDigest,members:[file],rows:file.rows,bytes:file.byteSize,
      columns:Object.entries(fields).map(([name,type])=>({name,type})),
      recordIdentity:{columns:key,basis:'declared_main_key'},metadataState:'older-publication'};
  });
  const joins = policy.relations.map(({parent,child,field})=>({parent,child,parent_columns:['system_code'],
    child_columns:[field],completeKey:{parent:true},directions:{reverse:{available:true},forward:{available:true}}}));
  const collection = {tables,joins};
  const indexes = [...Object.keys(sources),...policy.relations.map(list),
    ...Object.entries(policy.groups).map(([table,field])=>table+'.'+field)];
  const roots = Object.fromEntries(indexes.map(name=>[name,sha(name)]));
  const manifest = {version:3,sources,policy:sha(JSON.stringify(policy)),roots};
  const status = {code:200,etag:'"verified"'};
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if (options.method === 'HEAD') {
      heads.push(url);
      if (url === status.offline) throw new TypeError('Network unavailable');
      return new Response(null,{status:status.code,headers:{etag:status.etag,'content-length':'123'}});
    }
    if (status.reject && files.has(url) && status.reject === JSON.parse(files.get(url)).version) return new Response(null,{status:412});
    return new Response(files.get(url),{status:files.has(url)?200:404});
  });
  const block = (table,key,value) => {
    roots[table] = store({version:2,table,prefix:'',records:[[JSON.stringify(key),value]]});
    return store(manifest);
  };
  const table = id => tables.find(t=>t.id===id);
  const signal = new AbortController().signal;
  const read = (id,values,key,payload) => readPreparedTable(collection,table(id),filters(values),block(id,key,payload),signal);
  const sections = (kind,id,values,row) => profileSections(collection,{kind,id,href:'/',filters:filters(values)},row);
  const page = (section,n,value,expected) => readPreparedPage(collection,section,
    block(section.preparedIndex,['string:'+section.filters[0].value,'number:'+n],value),n,expected,signal);
  return {collection,table,status,heads,manifest,read,sections,page};
}

test('native identities follow declared order, restore BIGINT and require exact public columns',async t=>{
  const {read,manifest,table} = fixture(t);
  const id='member_terms', values={term_index:'00',bioguide_id:'E000295'};
  const row=fields(id,{...values,term_index:0});
  const get = data => read(id,values,['string:E000295','bigint:0'],{row:data,counts:{}});
  assert.deepEqual((await get(row)).row,{...row,term_index:0n});
  for (const bad of [{private:'raw'}, {term_index:'0'}, {term_index:1}, {term_start:undefined}, {bioguide_id:null}])
    assert.equal(await get({...row,...bad}),undefined);
  table(id).members.push(table(id).members[0]);
  assert.equal(await get(row),undefined);
  table(id).members.pop();
  manifest.policy=sha('wrong');
  assert.equal(await get(row),undefined);
});

test('committee counts, including zero, require both join directions and selected versions', async t=>{
  const {read,sections,heads,collection,status,page} = fixture(t);
  const id='committees', values={system_code:'hsag00'}, row=fields(id,{...values,is_current:true});
  const counts=Object.fromEntries(policy.relations.map((r,i)=>[list(r),i]));
  const get = () => read(id,values,['string:hsag00'],{row,counts});
  assert.deepEqual((await get()).counts,counts);
  assert.equal(heads.length,2);
  const choices=sections('profile',id,values,row);
  assert.ok(choices.some(s=>s.label==='Committee assignments'));
  assert.deepEqual(choices.map(s=>s.preparedIndex).sort(),Object.keys(counts).sort());
  const seats=choices.find(s=>s.label==='Subcommittee assignments');
  const data={count:1,rows:[{row:fields('committee_assignments',{parent_system_code:'hsag00'}),linkable:false}]};
  assert.equal((await page(seats,0,data,1)).count,1);
  assert.equal(await page(seats,0,data,2),undefined);
  status.etag='"changed"';
  assert.equal(await get(),undefined);
  await assert.rejects(page(seats,0,data,1),/Reload the catalog/);
  status.etag='"verified"';
  const join=collection.joins[0];
  join.directions.forward.available=false;
  assert.equal(await get(),undefined);
  join.directions.forward.available=true;
  join.child_filter={congress:'119'};
  assert.equal(await get(),undefined);
  delete join.child_filter;
  delete counts['committee_assignments.system_code'];
  assert.equal(await get(),undefined);
});

test('SAM group links one null indicator and rejects blank or duplicate identities',async t=>{
  const {sections,page}=fixture(t);
  const id='sam_entities';
  const [group]=sections('collection',id,{uei:'ABC'},null);
  const rows=[null,'1','1','2',''].map(entity_eft_indicator=>({linkable:entity_eft_indicator===null || entity_eft_indicator==='2',
    row:fields(id,{uei:'ABC',entity_eft_indicator,registration_date:'2024-02-29'})}));
  const read=()=>page(group,0,{count:rows.length,rows});
  const result=await read();
  assert.deepEqual(result.rows,rows.map(item=>item.row));
  assert.deepEqual(result.linkable,[true,false,false,true,false]);
  for (const i of [1,2,4]) {
    rows[i].linkable=true;
    assert.equal(await read(),undefined);
    rows[i].linkable=false;
  }
  rows[4].row.entity_eft_indicator=null;
  assert.equal(await read(),undefined);
  rows[4].row.entity_eft_indicator='';
  rows[1].row.registration_date='2025-02-29';
  assert.equal(await read(),undefined);
});

test('FEC pages preserve order, require the exact group and compare totals across reads',async t=>{
  const {sections,page,status}=fixture(t);
  const id='fec_candidate_history';
  const [group]=sections('collection',id,{candidate_id:'S123'},null);
  const rows=Array.from({length:11},(_,i)=>({linkable:true,row:fields(id,{candidate_id:'S123',cycle:2000+i*2})}));
  const first=await page(group,0,{count:11,rows:rows.slice(0,10)});
  assert.equal(first.done,false);
  const get = () => page(group,1,{count:11,rows:rows.slice(10)},first.count);
  const last=await get();
  assert.equal(last.offset,10);
  assert.equal(last.rows[0].cycle,2020);
  assert.equal(last.done,true);
  assert.equal(await page(group,1,{count:12,rows:rows.slice(9)},first.count),undefined);
  for (const code of [403,404,410,412]) {
    status.code=code;
    await assert.rejects(get(),/Reload the catalog/);
  }
  status.code=200;
  rows[10].row.candidate_id='S456';
  assert.equal(await get(),undefined);
});

test('a changed committee source takes precedence over a concurrent network error',async t=>{
  const {sections,page,status,table}=fixture(t);
  const values={system_code:'hsag00'};
  const choices=sections('profile','committees',values,fields('committees',values));
  const seats=choices.find(s=>s.label==='Subcommittee assignments');
  const data={count:1,rows:[{row:fields('committee_assignments',{parent_system_code:'hsag00'}),linkable:false}]};
  const get=()=>page(seats,0,data,1);
  for (const offline of ['committee_assignments','committees']) {
    status.offline=table(offline).members[0].url;
    status.code=200;
    status.etag='"verified"';
    assert.equal(await get(),undefined);
    status.code=412;
    await assert.rejects(get(),/Reload the catalog/);
    status.code=200;
    status.etag='"changed"';
    await assert.rejects(get(),/Reload the catalog/);
  }
});

for (const version of [3,2]) test('HTTP 412 on the prepared '+(version===3?'manifest':'block')+' requires reload after a hit',async t=>{
  const {sections,page,status}=fixture(t);
  const id='fec_candidate_history';
  const [group]=sections('collection',id,{candidate_id:'S123'},null);
  const rows=Array.from({length:11},(_,i)=>({linkable:true,row:fields(id,{candidate_id:'S123',cycle:2000+i*2})}));
  const first=()=>page(group,0,{count:11,rows:rows.slice(0,10)});
  const {count}=await first();
  status.reject=version;
  await assert.rejects(page(group,1,{count,rows:rows.slice(10)},count),/Reload the catalog/);
  assert.equal(await first(),undefined);
});
