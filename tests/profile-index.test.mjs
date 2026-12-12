import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {build} from 'esbuild';

const id = 'observations';
const key = [['code','VARCHAR'],['seq','BIGINT'],['seen','TIMESTAMP WITH TIME ZONE']];
const fields = [['label','VARCHAR'],['on_date','DATE'],['active','BOOLEAN'],['parent_id','BIGINT'],
  ['amount','INTEGER'],['year','SMALLINT'],['note','VARCHAR']];
const {outputFiles} = await build({stdin:{resolveDir:process.cwd(),contents:`
  export {readProfileIndex} from './lib/profile-index';
  export {readParquetProfile} from './lib/profile-parquet';
  export {profileForJoin} from './lib/profile-keys';
  export {profileSections,sectionRequest} from './lib/profile-sections';
`}, platform:'browser',bundle:true,format:'esm',write:false,plugins:[{
  name:'test-policy',setup(builder) {
    builder.onLoad({filter:/profile-index-fields\.json$/}, () => ({
      contents:JSON.stringify({[id]:{key,fields}}),loader:'json',
    }));
  },
}]});
const {readProfileIndex,readParquetProfile,profileForJoin,profileSections,sectionRequest} = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const sha = data => createHash('sha256').update(data).digest('hex');
const filters = [{column:'seen',value:'1970-01-01T01:00:00.000001+01:00'},
  {column:'seq',value:'009007199254740993'},{column:'code',value:'β'}];
const encoded = code => JSON.stringify(['string:'+code,'bigint:9007199254740993','bigint:1000']);
const first = encoded('β');
const values = ['😀'.repeat(110),'2024-02-29','false','-9223372036854775808','2147483647','-32768',null];
const invalid = [{v:values.slice(1)},{v:values,secret:true},{row:{}},
  ...['😀'.repeat(111),'2023-02-29','FALSE','-9223372036854775809','2147483648','-32769',12]
    .map((bad,i) => ({v:values.with(i,bad)}))];

// Build independent Parquet samples, including authenticated malformed values.
const samples = JSON.parse(execFileSync(process.env.SOURCE_CATALOG_PYTHON || 'python3',['-B','-c',`
import sys, base64, json
import pyarrow as pa, pyarrow.parquet as pq
keys, cases = json.load(sys.stdin)
schema = pa.schema([pa.field(n,pa.string(),nullable=False) for n in ('key','payload')])
def encode(payload):
    table = pa.Table.from_arrays([keys, [json.dumps(payload)]*len(keys)],schema=schema)
    out = pa.BufferOutputStream()
    pq.write_table(table,out,compression='zstd',use_dictionary=False,write_statistics=False)
    return base64.b64encode(out.getvalue()).decode()
print(json.dumps(list(map(encode,cases))))
`],{input:JSON.stringify([[first,encoded('δ')],[{v:values},...invalid]])}));

function fixture(t, {sample=0, depth=3, count=10, edit, head}={}) {
  const files = new Map(), heads = [], ranges = [];
  function store(value) {
    const json = JSON.stringify(value), digest = sha(json);
    files.set('/prepared-tables/'+digest+'.json',json);
    return digest;
  }
  const file = Buffer.from(samples[sample],'base64');
  const footer = file.length - 8 - file.readUInt32LE(file.length-8);
  const descriptor = {version:1,table:id,file:sha(file),bytes:file.length,footer,
    footerSha:sha(file.subarray(footer)),groups:[[first,4,sha(file.subarray(4,footer)),2]]};
  let root = store(descriptor);
  for (let i=0;i<depth;i++) {
    const children = [[first,root]];
    edit?.directory?.(children,i);
    root = store({version:1,table:id,children});
  }
  const prefix = 'generations/test/'+sha('test');
  const members = Array.from({length:count},(_,i) => ({
    url:'https://data.spicygov.ai/'+prefix+'/'+id+(count===1?'.parquet':'/part-'+String(i).padStart(6,'0')+'.parquet'),
    byteSize:100+i,rows:i===0?2:0,sha256:'sha256:'+sha(String(i)),
  }));
  const source = {version:6,id,root,family:'test',artifactDigest:'sha256:'+sha('test'),
    bytes:members.reduce((n,m)=>n+m.byteSize,0),rows:2,key:structuredClone(key),fields:structuredClone(fields),
    members:members.map((m,i)=>({...m,etag:'"v'+i+'"'}))};
  const table = {id,prefix,artifactDigest:source.artifactDigest,family:source.family,bytes:source.bytes,rows:2,members,
    columns:[...key,...fields].map(([name,type])=>({name,type})),metadataState:'current',
    recordIdentity:{columns:key.map(([name])=>name),basis:'declared_main_key'}};
  const collection = {tables:[table],joins:[]};
  edit?.source?.(source,table,collection);
  const manifest = {version:6,tables:{[id]:store(source)}};
  edit?.manifest?.(manifest);
  const digest = store(manifest);
  let active = 0, peak = 0;
  t.mock.method(globalThis,'fetch',async (url,options) => {
    if (options.redirect !== 'error' || options.signal.aborted) throw Error('Unexpected request');
    if (options.method === 'HEAD') {
      const i = members.findIndex(m=>m.url===url);
      if (i<0 || options.cache !== 'no-store') throw Error('Unexpected member');
      heads.push(i);
      peak = Math.max(peak,++active);
      await Promise.resolve();
      active--;
      return head?.(i) ?? new Response(null,{headers:{'content-length':String(members[i].byteSize),etag:'"v'+i+'"'}});
    }
    if (url === '/prepared-tables/'+descriptor.file+'.parquet') {
      ranges.push(options.headers.Range);
      const [,a,b] = /^bytes=(\d+)-(\d+)$/.exec(options.headers.Range).map(Number);
      return new Response(file.subarray(a,b+1),{status:206,headers:{'content-range':`bytes ${a}-${b}/${file.length}`}});
    }
    return new Response(files.get(url),{status:files.has(url)?200:404});
  });
  const controller = new AbortController();
  const read = (query=filters) => readProfileIndex(collection,table,query,digest,controller.signal);
  return {read,table,collection,root,controller,heads,ranges,peak:()=>peak};
}

test('three directories, two ranges, all source versions, and exact values for linked records',async t=>{
  const {read,table,collection,heads,ranges,peak} = fixture(t);
  const parent = {...table,id:'parent',recordIdentity:{basis:'declared_main_key',columns:['parent_id']}};
  const child = {...table,id:'child',label:'Children'};
  collection.tables.push(parent,child);
  const join = {child:id,parent:'parent',child_columns:['parent_id'],parent_columns:['parent_id']};
  const names = table.recordIdentity.columns;
  collection.joins.push(join,{parent:id,child:'child',child_columns:names,parent_columns:names,
    completeKey:{parent:true},directions:{reverse:{available:true}}});
  const result = await read();
  assert.deepEqual(result,{row:{code:'β',seq:9007199254740993n,seen:filters[0].value,
    label:values[0],on_date:values[1],active:false,parent_id:-9223372036854775808n,amount:2147483647,year:-32768,note:null},
    counts:{}, indexedSource:{...table, members:table.members.map((m,i)=>({...m,etag:'"v'+i+'"'}))}});
  assert.deepEqual(heads,Array.from({length:10},(_,i)=>i));
  assert.equal(ranges.length,2);
  assert.equal(peak(),8);
  assert.deepEqual(profileForJoin(collection,id,join,result.row).filters,[{column:'parent_id',value:values[3]}]);
  const sections = profileSections(collection,{kind:'profile',id,href:'/',filters},result.row);
  assert.deepEqual(sections.map(s=>s.id),['child']);
});

test('reject invalid policy, catalog, generation and ordered membership before reading a group',async t=>{
  for (const source of [
    s=>s.version=5, s=>s.fields.reverse(), s=>s.key.reverse(), s=>s.extra=true,
    s=>s.artifactDigest=sha('test'), s=>s.members.reverse(), s=>s.members.pop(),
    s=>s.members[9].sha256='sha256:'+sha('wrong'), s=>s.members[9].etag='W/"v9"',
    (s,table)=>table.members[9].etag='"changed"', (s,table)=>table.memberCount=1,
    (s,table)=>table.members[0].url=s.members[0].url='https://elsewhere.test/data',
    (s,table)=>table.columns[3].type='BIGINT', (s,table)=>table.recordIdentity.columns.reverse(),
    (s,table,collection)=>collection.tables.push({...table}),
  ]) {
    const {read,ranges} = fixture(t,{edit:{source}});
    assert.equal(await read(),undefined,String(source));
    assert.equal(ranges.length,0);
  }
  for (const manifest of [m=>m.version=5,m=>m.tables.unknown=sha('unknown'),m=>m.tables[id]='../file']) {
    assert.equal(await fixture(t,{edit:{manifest}}).read(),undefined);
  }
});

test('legacy depth stays limited and descendants inherit both ancestor bounds',async t=>{
  const {root,controller} = fixture(t);
  assert.equal(await readParquetProfile(id,root,first,'prepared-tables',controller.signal),undefined);
  assert.equal(await fixture(t,{depth:4}).read(),undefined);
  for (const directory of [
    (c,i)=>{if(i===2)c[0][0]=encoded('a');},
    (c,i)=>{if(i===2)c.push([encoded('γ'),sha('unused')]);},
    (c,i)=>{if(i===2)c.push([encoded('γ'),sha('unused')]);if(i===1)c.push([encoded('δ'),sha('bad')]);},
    (c,i)=>{if(i===2)for(let j=0;j<768;j++)c.push([encoded('δ'+String(j).padStart(3,'0')),sha(String(j))]);},
  ]) assert.equal(await fixture(t,{edit:{directory}}).read(),undefined);
});

test('missing keys and invalid compact rows make no claims or source requests',async t=>{
  const {read,heads} = fixture(t,{depth:0,count:1});
  assert.equal(await read(filters.slice(1)),undefined);
  assert.equal(await read(filters.with(2,{column:'code',value:'γ'})),undefined);
  assert.equal(heads.length,0);
  assert.ok(await read());
  for (let i=1;i<samples.length;i++) {
    const bad = fixture(t,{sample:i});
    assert.equal(await bad.read(),undefined,String(i));
    assert.equal(bad.heads.length,0);
  }
});

test('changed or unavailable trailing files and cancellation invalidate the entire hit',async t=>{
  for (const failure of [
    ()=>new Response(null,{status:412}), ()=>{throw Error('offline');},
    ()=>new Response(null,{headers:{etag:'"v9"','content-length':'99'}}),
    ()=>new Response(null,{headers:{etag:'"other"','content-length':'109'}}),
  ]) assert.equal(await fixture(t,{head:i=>i===9?failure():undefined}).read(),undefined);
  const {controller,heads,read} = fixture(t,{head:i=>{if(i===0)controller.abort();}});
  assert.equal(await read(),undefined);
  assert.equal(heads.length,8);
});

test('a self-reference retains the checked versions and rejects a changed member',async t=>{
  const {read,table,controller} = fixture(t);
  const {indexedSource} = await read();
  assert.ok(table.members.every(m=>m.etag===undefined));
  const section = {table,filters};
  const observed = [];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    observed.push(new Headers(options.headers).get('If-Match'));
    return new Response(null,{status:412});
  });
  await assert.rejects(sectionRequest(section,0,indexedSource,controller.signal,indexedSource));
  assert.deepEqual(observed,['"v0"']);
});
