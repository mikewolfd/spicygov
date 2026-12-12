import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import policy from '../lib/profile-table-policy.json' with {type:'json'};
import {localSelector, verify} from './profile-release/verify.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value));
const listId = ({child,field}) => child+'.'+field;
const pageKey = (name,page=0) => JSON.stringify(['string:'+name,'number:'+page]);
const row = (id,values) => ({...Object.fromEntries(Object.keys(policy.tables[id].fields).map(k=>[k,null])),...values});

// A stable parent key, an independently changing child, a multi-page group and empty roots.
function fixture(edition='A') {
  const files = new Map(), versions = new Map(), sources = {}, roots = {}, blocks = {};
  function put(value) {
    const bytes = encode(value), id = sha(bytes);
    files.set(id,bytes);
    return id;
  }
  const rows = {committees:1,committee_assignments:1,fec_candidate_history:11};
  const tables = Object.entries(policy.tables).map(([id,{key,family,fields}])=>{
    const generation = sha(family + (family === 'committee-rosters' ? edition : ''));
    const prefix = 'generations/'+family+'/'+generation, artifactDigest = 'sha256:'+generation;
    const version = id === 'committee_assignments' ? edition : 'stable';
    const member = {url:'https://data.spicygov.ai/'+prefix+'/'+id+'.parquet',rows:rows[id] ?? 0,
      byteSize:24,sha256:'sha256:'+sha(id+version),etag:'"'+version+'"'};
    versions.set(member.url,{status:200,etag:member.etag,byteSize:member.byteSize});
    sources[id] = {...member,artifactDigest};
    return {id,family,prefix,artifactDigest,metadataState:'current',members:[member],rows:member.rows,bytes:member.byteSize,
      columns:Object.entries(fields).map(([name,type])=>({name,type})),recordIdentity:{columns:key,basis:'declared_main_key'}};
  });
  const joins = policy.relations.map(({child,parent,field})=>({parent,child,child_columns:[field],parent_columns:['system_code'],
    completeKey:{parent:true},directions:{forward:{available:true},reverse:{available:true}}}));
  const selected = {tables,joins};
  const groups = Object.entries(policy.groups).map(([id,field])=>id+'.'+field);
  for (const table of [...Object.keys(sources),...groups,...policy.relations.map(listId)]) {
    blocks[table] = {version:2,table,prefix:'',records:[]};
  }
  const counts = Object.fromEntries(policy.relations.map(r=>[listId(r),r.field === 'system_code' ? 1 : 0]));
  const parent = row('committees',{system_code:'C'});
  const child = row('committee_assignments',{congress:'119',system_code:'C',bioguide_id:'X',position:edition});
  const parentKey = JSON.stringify(['string:C']), label = sha(parentKey).slice(0,2);
  const leaf = {version:2,table:'committees',prefix:label,records:[[parentKey,{row:parent,counts}]]};
  blocks.committees = {version:2,table:'committees',prefix:'',children:{[label]:put(leaf)}};
  blocks.committee_assignments.records.push([JSON.stringify(['string:119','string:C','string:X']),{row:child,counts:{}}]);
  blocks['committee_assignments.system_code'].records.push([pageKey('C'),{count:1,rows:[{row:structuredClone(child),linkable:true}]}]);
  const cycles = Array.from({length:11},(_,i)=>row('fec_candidate_history',{cycle:2000+2*i,candidate_id:'F'}));
  blocks.fec_candidate_history.records = cycles.map(r=>[pageKey('F',r.cycle),{row:r,counts:{}}]);
  blocks['fec_candidate_history.candidate_id'].records = [0,1].map(i=>[pageKey('F',i),{
    count:11,rows:cycles.slice(i*10,(i+1)*10).map(r=>({row:r,linkable:true}))}]);
  const root = {version:3,policy:sha(encode(policy)),sources,roots};
  function snapshot() {
    if (Object.hasOwn(blocks.committees.children,label)) blocks.committees.children[label] = put(leaf);
    for (const [name,block] of Object.entries(blocks)) roots[name] = put(block);
    return {manifest:put(root),metadata:()=>encode(selected),object:id=>files.get(id),head:url=>versions.get(url)};
  }
  return {selected,blocks,root,files,versions,snapshot,parent,child,counts,leafId:blocks.committees.children[label]};
}

test('two writers use the same predecessor, lost acknowledgement requires readback and rollback rejects stale revisions',()=>{
  const a = verify(fixture().snapshot()), b = verify(fixture('B').snapshot());
  assert.equal(a.roots.committees,b.roots.committees);
  assert.notEqual(a.roots.committee_assignments,b.roots.committee_assignments);
  assert.deepEqual(a.stats.bill_summaries,{records:0});
  assert.deepEqual(a.stats['fec_candidate_history.candidate_id'],{pages:2,rows:11});
  const {select,readback} = localSelector();
  const first = select(a,0);
  assert.throws(()=>select(b,first.revision,{loseAck:true}),/acknowledgement/);
  assert.throws(()=>select(b,first.revision),/Read back/);
  const second = readback();
  assert.deepEqual(second,{revision:2,manifest:b.manifest,selectedSha256:b.selectedSha256});
  assert.throws(()=>select(a,first.revision),/Stale selector/);
  const restored = select(a,second.revision);
  assert.deepEqual(restored,{...first,revision:3});
  assert.throws(()=>select(b,first.revision),/Stale selector/);
  assert.deepEqual(readback(),restored);
});

test('a lost acknowledgement followed by revoked child access allows rollback or disabling after readback',()=>{
  for (const disable of [false,true]) {
    const old = fixture(), fresh = fixture('B'), a = verify(old.snapshot()), b = verify(fresh.snapshot());
    const {select,readback} = localSelector();
    const first = select(a,0);
    assert.throws(()=>select(b,first.revision,{loseAck:true}),/acknowledgement/);
    fresh.versions.get(b.sources.committee_assignments.url).status = 403;
    assert.throws(()=>select(undefined,2),/Read back/);
    const observed = readback();
    assert.deepEqual(observed,{revision:2,manifest:b.manifest,selectedSha256:b.selectedSha256});
    assert.throws(()=>b.recheck(),/access revoked/);
    assert.throws(()=>select(b,observed.revision),/access revoked/);
    if (disable) {
      old.files.delete(old.leafId);
      assert.throws(()=>select(a,observed.revision),/Damaged/);
    }
    const restored = select(disable ? undefined : a,observed.revision);
    assert.equal(restored.manifest,disable ? undefined : a.manifest);
    assert.equal(restored.revision,3);
  }
});

test('partial, damaged and stale cached objects cannot replace a verified candidate',()=>{
  const old = fixture(), fresh = fixture('B'), snapshot = fresh.snapshot();
  const {select,readback} = localSelector(), active = select(verify(old.snapshot()),0);
  const candidate = verify(snapshot);
  const id = fresh.leafId, clean = fresh.files.get(id);
  for (const bytes of [undefined,Buffer.from('corrupt'),Buffer.alloc(262145)]) {
    fresh.files.set(id,bytes);
    assert.throws(()=>verify(snapshot),/Damaged or oversized/);
    assert.throws(()=>select(candidate,1),/Damaged or oversized/);
    assert.deepEqual(readback(),active);
  }
  fresh.files.set(id,clean);
  fresh.files.set(snapshot.manifest,old.files.get(active.manifest));
  assert.throws(()=>select(candidate,1),/Damaged or oversized/);
  assert.throws(()=>verify({...snapshot,manifest:'../untrusted'}),/Invalid digest/);
  assert.deepEqual(readback(),active);
});

test('exact metadata, child changes and access revocation block stale selection and incompatible rollback',()=>{
  const old = fixture(), fresh = fixture('B'), a = old.snapshot(), b = fresh.snapshot();
  assert.throws(()=>verify({...a,metadata:b.metadata}),/Unverified source/);
  const candidate = verify(a), {select,readback} = localSelector();
  const next = verify(b), active = select(next,0);
  const child = old.versions.get(old.root.sources.committee_assignments.url);
  child.etag = '"changed"';
  assert.throws(()=>select(candidate,1),/Source changed/);
  child.etag = old.root.sources.committee_assignments.etag;
  child.status = 403;
  assert.throws(()=>select(candidate,1),/access revoked/);
  assert.deepEqual(readback(),active);
  fresh.selected.joins[0].directions.reverse.available = false;
  assert.deepEqual(readback(),active);
  assert.throws(()=>next.recheck(),/metadata changed/);
  assert.throws(()=>verify(b),/Unverified relationship/);
  assert.equal(select(undefined,1).manifest,undefined);
});

test('multipart stays disabled for unproven changes even when the first member still matches',()=>{
  for (const mutate of [()=>{}, members=>members[1].etag='"changed"',members=>members.reverse(),
    members=>members.pop(),members=>members[1].status=403,members=>members[2].rows=1]) {
    const f = fixture(), table = f.selected.tables.find(t=>t.id === 'bill_summaries');
    const [first] = table.members;
    table.members.push({...first,url:first.url+'.middle'},{...first,url:first.url+'.last'});
    table.memberCount = table.members.length;
    mutate(table.members);
    assert.throws(()=>verify(f.snapshot()),/Multipart/);
  }
  const empty = fixture();
  empty.versions.get(empty.root.sources.bill_summaries.url).byteSize++;
  assert.throws(()=>verify(empty.snapshot()),/Source changed/);
});

test('even correctly rehashed releases must satisfy the public schema, directory and page invariants',()=>{
  for (const [mutate,reason] of [
    [f=>f.root.policy=sha('different'),/manifest/],
    [f=>f.root.sources.committee_assignments.etag='"changed"',/source/],
    [f=>delete f.selected.tables[0].members[0].etag,/source/],
    [f=>f.selected.tables[0].recordsAvailable=false,/source/],
    [f=>f.blocks.committees.children={'01':f.leafId},/Invalid leaf/],
    [f=>f.blocks.committee_assignments.records[0][1].row.private='hidden',/public row/],
    [f=>f.blocks.committee_assignments.records[0][1].row.system_code='Z',/Invalid record/],
    [f=>f.blocks.fec_candidate_history.records.reverse(),/unordered/],
    [f=>f.blocks['fec_candidate_history.candidate_id'].records.pop(),/Incomplete pages/],
    [f=>f.blocks['committee_assignments.system_code'].records[0][1].rows[0].row.position='mixed',/mismatched link/],
    [f=>f.blocks['committee_assignments.system_code'].records[0][1].rows[0].row.private='hidden',/public row/],
    [f=>f.blocks['committee_assignments.system_code'].records=[],/Missing list rows/],
  ]) {
    const f = fixture();
    mutate(f);
    assert.throws(()=>verify(f.snapshot()),reason);
  }
});

test('only verified candidates can cross the selector and public receipts cannot alter observations',()=>{
  const f = fixture(), candidate = verify(f.snapshot()), {select} = localSelector();
  assert.throws(()=>select({...candidate,recheck(){}},0),/Unverified candidate/);
  assert.throws(()=>candidate.sources.committee_assignments.etag='"changed"',TypeError);
  assert.throws(()=>candidate.roots.committees=sha('stale'),TypeError);
  f.versions.get(candidate.sources.committee_assignments.url).etag = '"changed"';
  assert.throws(()=>select(candidate,0),/Source changed/);
});

test('zero counts and empty pages cannot hide a known assignment',()=>{
  const f = fixture();
  f.counts['committee_assignments.system_code'] = 0;
  f.blocks['committee_assignments.system_code'].records = [];
  assert.throws(()=>verify(f.snapshot()),/Missing relationship link/);
});

test('an unlinked row cannot replace a known child even when the count agrees',()=>{
  const f = fixture();
  const entry = f.blocks['committee_assignments.system_code'].records[0][1].rows[0];
  entry.row.bioguide_id = null;
  entry.linkable = false;
  assert.throws(()=>verify(f.snapshot()),/Missing relationship link/);
});

test('each relationship checks its own prepared parents, including committee self-joins',()=>{
  for (const id of ['committee_assignments','committees']) {
    const f = fixture(), name = id+'.parent_system_code';
    const child = id === 'committees' ? f.parent : f.child;
    function snapshot(code) {
      child.parent_system_code = code;
      f.blocks['committee_assignments.system_code'].records[0][1].rows[0].row = structuredClone(f.child);
      return f.snapshot();
    }
    verify(snapshot('unprepared'));
    assert.throws(()=>verify(snapshot('C')),/Missing relationship link/);
    f.counts[name] = 1;
    f.blocks[name].records.push([pageKey('C'),{count:1,rows:[{row:child,linkable:true}]}]);
    verify(snapshot('C'));
  }
});

test('CLI refuses a candidate directory containing unreferenced files',t=>{
  const dir = mkdtempSync(join(tmpdir(),'profile-release-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const objects = join(dir,'objects'), selected = join(dir,'selected.json');
  const f = fixture(), snapshot = f.snapshot();
  mkdirSync(objects);
  writeFileSync(selected,snapshot.metadata());
  for (const [id,bytes] of f.files) writeFileSync(join(objects,id+'.json'),bytes);
  const cli = fileURLToPath(new URL('./profile-release/verify.mjs',import.meta.url));
  const run = ()=>spawnSync(process.execPath,[cli,snapshot.manifest,selected,objects],{encoding:'utf8'});
  const clean = run();
  assert.equal(clean.status,0,clean.stderr);
  for (const file of ['private.json',sha('{}')+'.json']) {
    writeFileSync(join(objects,file),'{}');
    const dirty = run();
    assert.notEqual(dirty.status,0);
    assert.match(dirty.stderr,/Unreferenced/);
    rmSync(join(objects,file));
  }
});
