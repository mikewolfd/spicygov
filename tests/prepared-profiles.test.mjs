import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {build} from 'esbuild';
import fields from '../lib/prepared-fields.json' with {type:'json'};

const {outputFiles} = await build({stdin:{resolveDir:process.cwd(), contents:
  "export {readPreparedProfile} from './lib/prepared-profiles'; export {profileForRow} from './lib/profile-keys';"}, platform:'node',
  bundle:true, format:'esm', write:false});
const {readPreparedProfile,profileForRow} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const sha = text => createHash('sha256').update(text).digest('hex');
const row = (id, values) => ({...Object.fromEntries(fields[id].map(name => [name,null])), ...values});
const memberId = 'E000295', billId = '119-s-4952';
const member = row('members',{bioguide_id:memberId, fec_ids:['S4IA00129']});
const bill = row('congress_bills',{bill_id:billId, sponsor_bioguide_id:memberId});
const term = row('member_terms',{bioguide_id:memberId, term_index:0});
const action = row('bill_actions',{bill_id:billId, action_index:1});
const join = (child,parent,field) => ({child,parent,child_columns:[field],parent_columns:[fields[parent][0]],
  completeKey:{parent:true,child:false},directions:{reverse:{available:true}}});

function fixture(t, id='members') {
  const key = id==='members' ? memberId : billId;
  const tables = Object.entries(fields).map(([name,columns]) => ({
    id:name, rows:8, bytes:123, metadataState:'older-publication', artifactDigest:'sha256:'+sha(name),
    members:[{url:'https://data.spicygov.ai/generations/'+name+'.parquet', byteSize:123, rows:8, sha256:'sha256:'+sha(name+'File')}],
    columns:columns.map(name=>({name,type:name.endsWith('_index')?'BIGINT':name==='fec_ids'?'VARCHAR[]':'VARCHAR'})),
    recordIdentity:{basis:'declared_main_key',columns:columns.slice(0,columns[1].endsWith('_index')?2:1)},
  }));
  const joins = [join('member_terms','members','bioguide_id'),join('congress_bills','members','sponsor_bioguide_id'),
    join('bill_actions','congress_bills','bill_id')];
  const sources = Object.fromEntries(tables.map(t=>[t.id,{...t.members[0],artifactDigest:t.artifactDigest,etag:'"v1"'}]));
  const table = tables.find(t=>t.id===id);
  const record = structuredClone(id==='members'
    ? {row:member,sections:{member_terms:{count:1,rows:[term]},congress_bills:{count:1,rows:[bill]}}}
    : {row:bill,sections:{bill_actions:{count:1,rows:[action]}}});
  const root = {version:1,sources,ranges:{members:[],congress_bills:[]}};
  const shard = {version:1,table:id,records:{[key]:record}};
  const requests = [];
  const mock = {tables,joins,table,record,root,shard,requests};
  let files;
  t.mock.method(globalThis, 'fetch', async (url,options) => {
    requests.push(url);
    if (options.method==='HEAD') {
      assert.equal(options.cache,'no-store');
      return mock.head?.(url) ?? new Response(null,{headers:{etag:'"v1"','content-length':'123'}});
    }
    const body = files.get(url);
    return body === undefined ? new Response('',{status:404}) : new Response(body);
  });
  mock.read = (value=key, signal) => {
    const text = mock.shardText ?? JSON.stringify(shard);
    root.ranges[id] = mock.ranges ?? [[key,sha(text)]];
    const manifest = JSON.stringify(root);
    files = new Map([['/prepared-profiles/'+sha(text)+'.json', mock.payload ?? text],
      ['/prepared-profiles/'+sha(manifest)+'.json', mock.manifestBody ?? manifest]]);
    return readPreparedProfile({tables,joins},table,[{column:fields[id][0],value}],mock.pin ?? sha(manifest),signal);
  };
  // Build a pinned v2 path independently of the production key and routing helpers.
  mock.readV2 = (value=key, signal, widths=[2,1]) => {
    files = new Map();
    const put = text => {
      const digest = sha(text);
      files.set('/prepared-profiles/'+digest+'.json', text);
      return digest;
    };
    const encoded = JSON.stringify(['string:'+value]);
    const route = sha(encoded);
    let depth = widths.reduce((a,b)=>a+b,0);
    const leaf = {version:2, table:id, prefix:route.slice(0,depth), records:[[encoded,record]]};
    const text = mock.leafText?.(JSON.stringify(leaf)) ?? JSON.stringify(leaf);
    let next = put(text);
    if (mock.payload) files.set('/prepared-profiles/'+next+'.json',mock.payload);
    for (const width of [...widths].reverse()) {
      const label = route.slice(depth-width,depth);
      depth -= width;
      next = put(JSON.stringify({version:2,table:id,prefix:route.slice(0,depth),children:{[label]:next}}));
    }
    const roots = {members:sha('other'),congress_bills:sha('other'),[id]:next};
    const manifest = put(JSON.stringify({version:2,policy:'member-bill-1',sources,roots,...mock.override}));
    return readPreparedProfile({tables,joins},table,[{column:fields[id][0],value}],manifest,signal);
  };
  return mock;
}

function expected(record) {
  const result = structuredClone(record);
  for (const section of Object.values(result.sections)) {
    section.etag = '"v1"';
    for (const row of section.rows) {
      if ('term_index' in row) row.term_index = BigInt(row.term_index);
      if ('action_index' in row) row.action_index = BigInt(row.action_index);
    }
  }
  return result;
}
for (const id of ['members','congress_bills']) {
  test(id + ' requires exact case, a pinned range and renewed versions of just the referenced files',async t=>{
    const f = fixture(t,id);
    f.ranges = [['!',sha('earlier')], [Object.keys(f.shard.records)[0],sha(JSON.stringify(f.shard))], ['z',sha('later')]];
    const result = await f.read();
    for (const [name,section] of Object.entries(result.sections)) {
      const dataset = f.tables.find(t=>t.id===name);
      assert.equal(profileForRow(dataset,section.rows[0]).kind,'profile');
    }
    assert.deepEqual(result, expected(f.record));
    assert.deepEqual(f.requests.slice(2),[id,...Object.keys(f.record.sections)].map(name=>f.root.sources[name].url));
    f.requests.length=0;
    assert.equal(await f.read(id==='members'?memberId.toLowerCase():billId.toUpperCase()), undefined);
    assert.equal(f.requests.some(url=>url.endsWith('.parquet')),false);
    f.head = url => url.endsWith(id==='members'?'member_terms.parquet':'bill_actions.parquet')
      ? new Response(null,{headers:{etag:'"v2"','content-length':'123'}}) : undefined;
    assert.equal(await f.read(), undefined);
  });
}

test('preserve unpadded historical child IDs byte-for-byte', async t=>{
  const f=fixture(t);
  const row=f.record.sections.congress_bills.rows[0];
  row.bill_id='41-hr-742½';
  assert.deepEqual(await f.read(),expected(f.record));
  row.bill_id+=' ';
  assert.equal(await f.read(),undefined);
});

test('a valid zero requires a verified empty section', async t=>{
  const f = fixture(t);
  f.record.sections.congress_bills = {count:0,rows:[]};
  assert.deepEqual(await f.read(),expected(f.record));
  f.record.sections.congress_bills.count=1;
  assert.equal(await f.read(),undefined);
});

const invalid = {
  'new child condition': f=>f.joins[1].child_filter={origin_chamber:'House'},
  'new key normalization': f=>f.joins[1].normalization={child_transforms:['upper'],parent_transforms:['upper']},
  'manifest digest': f=>{ f.manifestBody=JSON.stringify({...f.root,ranges:{...f.root.ranges,members:[[memberId,sha(JSON.stringify(f.shard))]]}},null,2); },
  'shard digest': f=>f.payload=JSON.stringify(f.shard,null,2),
  'duplicate JSON fields': f=>f.shardText=JSON.stringify(f.shard).replace('"version":1','"version":1,"version":1'),
  'fractional index that would round': f=>f.shardText=JSON.stringify(f.shard).replace('"term_index":0','"term_index":1.0000000000000001'),
  'oversized decoded shard': f=>f.shardText=JSON.stringify(f.shard)+' '.repeat(256*1024),
  'malformed hash': f=>f.ranges=[[memberId,'https://example.org/']],
  'duplicate range': f=>f.ranges=[[memberId,sha('a')],[memberId,sha(JSON.stringify(f.shard))]],
  'wrong shard kind': f=>f.shard.table='congress_bills',
  'other member': f=>f.record.row.bioguide_id='X000001',
  'other sponsor': f=>f.record.sections.congress_bills.rows[0].sponsor_bioguide_id='X000001',
  'repeated identity': f=>f.record.sections.member_terms={count:2,rows:[term,term]},
  'impossible count': f=>f.record.sections.member_terms={count:9,rows:[term,{...term,term_index:1},{...term,term_index:2}]},
  'unapproved field': f=>f.record.row.other_name='private',
  'inactive join': f=>f.joins[0].directions.reverse.available=false,
  'different child column': f=>f.joins[1].child_columns=['other_id'],
  'unavailable metadata': f=>f.table.metadataState='incompatible',
  'undeclared key': f=>delete f.table.recordIdentity,
  'missing companion column': f=>f.tables.find(t=>t.id==='member_terms').recordIdentity.columns.pop(),
  'drifted generation': f=>f.root.sources.congress_bills.artifactDigest='sha256:'+sha('other'),
  'drifted file': f=>f.root.sources.members.sha256='sha256:'+sha('other'),
  'weak version': f=>f.root.sources.members.etag='W/"v1"',
  'new schema': f=>f.table.columns.at(-1).type='VARCHAR',
  'truncated HEAD': f=>f.head=()=>new Response(null,{headers:{etag:'"v1"','content-length':'12'}}),
  'offline': f=>f.head=()=>{throw Error('network');},
};
for (const [name,mutate] of Object.entries(invalid)) {
  test('defer to the exact reader on ' + name,async t=>{
    const f=fixture(t);
    mutate(f);
    assert.equal(await f.read(), undefined);
    assert.equal(f.requests.some(url=>url.includes('example.org')),false);
  });
}

test('disabled pilot and pre-cancelled lookup never start a request', async t=>{
  const f=fixture(t);
  assert.equal(await f.read(memberId,AbortSignal.abort()), undefined);
  f.pin='../other';
  assert.equal(await f.read(),undefined);
  assert.deepEqual(f.requests,[]);
});


test('v2 verifies split paths and restores lossless ordinals before showing a member', async t=>{
  const f=fixture(t);
  for (const widths of [[2],[2,1],[2,2]]) {
    f.requests.length=0;
    assert.deepEqual(await f.readV2(memberId,undefined,widths),expected(f.record));
    assert.equal(f.requests.filter(u=>u.endsWith('.json')).length,widths.length+2);
    assert.deepEqual(f.requests.slice(-3),['members','member_terms','congress_bills'].map(name=>f.root.sources[name].url));
  }
  f.requests.length=0;
  assert.equal(await f.readV2(memberId,undefined,[2,2,2]),undefined);
  assert.ok(f.requests.length<=4);
});

test('v2 retains the exact fractional bill key and its action reference',async t=>{
  const f=fixture(t,'congress_bills');
  const key='30-hr-260½';
  f.record.row.bill_id=f.record.sections.bill_actions.rows[0].bill_id=key;
  const result=await f.readV2(key);
  assert.deepEqual(result,expected(f.record));
  assert.equal(profileForRow(f.tables.find(t=>t.id==='bill_actions'),result.sections.bill_actions.rows[0]).kind,'profile');
  assert.equal(await f.readV2('30-hr-260'),undefined);
  assert.equal(await f.read(key),undefined);
});

test('v2 requires an exact pinned policy, valid block roots and an uncancelled request', async t=>{
  const f=fixture(t);
  assert.equal(await f.readV2(memberId,AbortSignal.abort()),undefined);
  assert.deepEqual(f.requests,[]);
  for (const override of [{version:3},{policy:'member-bill-2'}, {extra:true},
    {roots:{members:'https://example.org/',congress_bills:'a'.repeat(64)}}]) {
    f.override=override;
    f.requests.length=0;
    assert.equal(await f.readV2(),undefined);
    assert.equal(f.requests.length,1);
  }
});

for (const name of ['new child condition','new key normalization','other member','other sponsor',
  'impossible count','unapproved field','inactive join','drifted file','drifted generation','truncated HEAD']) {
  test('v2 defers on '+name,async t=>{
    const f=fixture(t);
    invalid[name](f);
    assert.equal(await f.readV2(),undefined);
  });
}

test('v2 rejects fractional ordinals, oversized decoded blocks, corrupt bytes and stale child versions', async t=>{
  const f=fixture(t);
  f.leafText=s=>s.replace('"term_index":0','"term_index":1.0000000000000001');
  assert.equal(await f.readV2(),undefined);
  f.leafText=s=>s+' '.repeat(256*1024);
  assert.equal(await f.readV2(),undefined);
  f.leafText=undefined;
  f.payload='{}';
  assert.equal(await f.readV2(),undefined);
  assert.ok(!f.requests.some(u=>u.endsWith('.parquet')));
  f.payload=undefined;
  f.head=url=>url.endsWith('member_terms.parquet') ?
    new Response(null,{headers:{etag:'"v2"','content-length':'123'}}) : undefined;
  assert.equal(await f.readV2(),undefined);
});

test('v2 drops a late success after cancellation during source checks', async t=>{
  const f=fixture(t);
  const controller=new AbortController();
  f.head=()=>{ controller.abort(); };
  assert.equal(await f.readV2(memberId,controller.signal),undefined);
  assert.ok(controller.signal.aborted);
});
