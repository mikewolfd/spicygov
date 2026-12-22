import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';

const bundle = await build({stdin:{resolveDir:process.cwd(), contents:`
  export * from './lib/organization-profiles';
  export * from './lib/profile-keys';
  export * from './lib/profile-sections';
  export * from './lib/duckdb-query';
  export {ProfileView} from './components/profiles/profile-view';
  export {recordTitle} from './components/profiles/record-links';`},
  bundle:true, format:'cjs', platform:'node', define:{'import.meta.env':'{}'}, external:['react','react/jsx-runtime'], write:false});
const mod = {exports:{}};
new Function('require','module','exports',bundle.outputFiles[0].text)(createRequire(import.meta.url),mod,mod.exports);
const {withOrganizationTables, resolveProfileInput, parseProfileHref, profileRoute, profileSections, sectionRequest,
  pinnedDuckdbSql, ProfileView, recordTitle} = mod.exports;

const row = {org_id:'org:096ecfb1a8ccc5b5',status:'active',audience:'publishable',canonical_name:'AFL-CIO',fec_committee_id:'C70000112'};
const tables = withOrganizationTables([]);
const [table, relationships] = tables;
const route = resolveProfileInput(tables,row.org_id);
const sections = (record=row, entries=tables) =>
  profileSections({tables:entries,joins:[]},resolveProfileInput(entries,record.org_id),record);
const source = (id, ...fields) => ({id,metadataState:'current',columns:fields.map(name => ({name,type:'VARCHAR'}))});

test('a public organization ID opens the same exact route from search, a row or a URL', () => {
  assert.equal(route.kind,'profile');
  assert.deepEqual(route.filters,[{column:'org_id',value:row.org_id}]);
  assert.deepEqual(parseProfileHref(tables,route.href),route);
  assert.equal(profileRoute(table,[{column:'org_id',value:'AFL-CIO'}]).kind,'unavailable');
  assert.equal(resolveProfileInput(tables,'org:096ecfb1a8ccc5b5x').kind,'choose');
  assert.equal(resolveProfileInput(withOrganizationTables([table]),row.org_id).kind,'unavailable');
  assert.deepEqual(profileSections({tables,joins:[]},route,{...row,org_id:'org:0000000000000000'}),[]);
  for (const overrides of [{status:'inactive'},{status:'merged'},{status:'split'},{audience:'private'}]) {
    const list = sections({...row,...overrides});
    if (overrides.audience === 'private') {
      assert.deepEqual(list,[]);
    } else {
      assert.ok(list.every(s => s.table.family === 'spicyentities'));
    }
  }
});

test('hearing and committee sections preserve the published direction, system, audience and record key',async () => {
  const [hearing,inbound,history,outbound,labelsSection,ids] = sections();
  const criteria = s => Object.fromEntries(s.filters.map(f=>[f.column,f.value]));
  assert.deepEqual(criteria(hearing),{object_kind:'organization',object_entity_id:row.org_id,audience:'publishable',
    relationship_type:'testified_representing',subject_system:'ct_witness_appearance'});
  assert.equal(criteria(inbound).subject_system,'fec_committee');
  assert.equal(criteria(inbound).object_entity_id,row.org_id);
  assert.equal(criteria(outbound).subject_entity_id,row.org_id);
  assert.deepEqual(criteria(labelsSection),{entity_kind:'organization',entity_id:row.org_id});
  assert.deepEqual(criteria(ids),{entity_kind:'organization',org_id:row.org_id});
  assert.ok(history.unavailable);
  await assert.rejects(sectionRequest(history,0),/No qualified/);
  const read = await sectionRequest(hearing,0);
  assert.ok(read.columns.includes('relationship_key'));
  assert.deepEqual(read.filters,hearing.filters);
  assert.ok(read.maxScanRows <= 250000);
  const changed = {...relationships,members:[{...relationships.members[0],etag:'different'}]};
  assert.ok(sections(row,[table,changed])[0].unavailable);
  assert.equal(pinnedDuckdbSql(changed,[]),undefined);
});

test('native lookups use exact IDs, maintain grant roles and block ambiguous or stale destinations', () => {
  const sources = [source('irs990_grants','ein','recipient_ein'),source('fec_committee_history','committee_id'),
    source('usaspending_transactions','recipient_uei'),source('sam_entities','uei')];
  const org = {...row,ein:'001234567',uei:'123ABCDEF456'};
  const links = sections(org,[...tables,...sources]).filter(s=>!s.unavailable);
  const keys = id => links.filter(s=>s.table.id===id).flatMap(s=>s.filters);
  assert.deepEqual(keys('irs990_grants'),[{column:'ein',value:org.ein},{column:'recipient_ein',value:org.ein}]);
  assert.deepEqual(keys('sam_entities'),[{column:'uei',value:org.uei}]);
  assert.deepEqual(keys('usaspending_transactions'),[{column:'recipient_uei',value:org.uei}]);
  assert.deepEqual(keys('fec_committee_history'),[{column:'committee_id',value:row.fec_committee_id}]);
  assert.equal(links.some(s=>s.filters.some(f=>f.value===row.canonical_name)),false);
  const blocked = [...tables,sources[3],sources[3],{...sources[2],metadataState:'older-publication'},
    source('irs990_filings','organization_name'),source('fec_committee_history','committee_id','committee_id')];
  assert.ok(sections(org,blocked).filter(s=>!s.unavailable).every(s=>s.table.family==='spicyentities'));
  assert.ok(sections({...org,ein:'000-12',uei:'short',fec_committee_id:'C123'},[...tables,...sources])
    .every(s=>s.table.family==='spicyentities'));
});

test('a disputed affiliation is withheld without removing the public registration',async () => {
  for (const org_id of ['org:2ad17000e376c3b4','org:5fb75628fc28fe74','org:1984c6bedf139c9c']) {
    const list = sections({...row,org_id,uei:'123ABCDEF456'},[...tables,source('sam_entities','uei')]);
    assert.match(list[0].unavailable,/withheld for review/);
    await assert.rejects(sectionRequest(list[0],0),/No qualified/);
    assert.ok(list.some(s=>s.table.id==='sam_entities'&&!s.unavailable));
  }
  const title = recordTitle(relationships,{relationship_type:'testified_representing',valid_from:'2009-01-01'});
  assert.match(title,/Hearing listing.*2009/);
  assert.doesNotMatch(title,/01-01/);
});

test('a related panel links all filters back to Explorer and distinguishes incomplete coverage', () => {
  const list = sections(), page = {id:list[0].id,status:'ready',rows:[],done:false};
  const html = renderToStaticMarkup(createElement(ProfileView,{collection:{tables,joins:[]},row,table,route,
    lookup:{status:'found'},sections:list,page}));
  assert.match(html,/cannot confirm testimony/);
  assert.match(html,/A missing match does not rule out activity/);
  assert.match(html,/No matches in this part/);
  const link = html.match(/href="([^"]+)"[^>]*>View matching records in Explorer/)[1];
  const search = new URL(link.replaceAll('&amp;','&'),'https://example.test').searchParams;
  assert.equal(search.get('table'),relationships.id);
  assert.deepEqual(JSON.parse(search.get('where')),list[0].filters);
  assert.equal(html.match(/Copy pinned DuckDB httpfs SQL/g).length,2);
});

const hash='a'.repeat(64), prefix='generations/example/'+hash;
const example = {...source('records','e"in','kind'),family:'example',prefix,artifactDigest:'sha256:'+hash,
  rows:3,bytes:30,memberCount:2,members:[1,2].map(n=>({url:'https://data.spicygov.ai/'+prefix+'/records/period='+n+'/part.parquet',
    rows:n,byteSize:10*n,sha256:'sha256:'+hash}))};

test('DuckDB queries quote the exact release, all parts, literal alternatives and NULLs', () => {
  const sql = pinnedDuckdbSql(example,[{column:'e"in',value:'ignored',values:["001'2",'003']},{column:'kind',value:'',isNull:true}]);
  assert.ok(sql.startsWith('INSTALL httpfs;\nLOAD httpfs;'));
  for(const m of example.members) assert.ok(sql.includes("'" + m.url + "'"));
  assert.ok(sql.includes(`"e""in" IN ('001''2', '003')`));
  assert.match(sql,/"kind" IS NULL/);
  assert.doesNotMatch(sql,/ignored/);
  assert.match(pinnedDuckdbSql(table,route.filters),/seed-v67-37f6048f37d4\/organization_crosswalk\.parquet/);
  const snap = {...example,members:[{url:'https://data.spicygov.ai/materialized/rulemaking/snapshots/snapshot_2026/records.parquet',
    rows:3,byteSize:30}],memberCount:1,publication:{kind:'rulemaking',snapshotId:'snapshot_2026',sha256:hash}};
  assert.match(pinnedDuckdbSql(snap,[]),/snapshot_2026/);
});

test('incomplete, mutable and malformed requests cannot produce a misleading unfiltered query', () => {
  const [first,last] = example.members;
  for (const override of [{members:[first]},{memberCount:3},{members:[first,first]},{prefix:'latest'},{recordsAvailable:false},
    {members:[first,{...last,url:last.url.replace('data.spicygov.ai','example.org')}]},
    {members:[first,{...last,url:last.url.replace('part','*')}]},{fecCompatibility:{}},
    {members:[first,{...last,url:last.url.replace('part','../part')}]},{artifactDigest:'sha256:'+'b'.repeat(64)}])
    assert.equal(pinnedDuckdbSql({...example,...override},[]),undefined);
  for (const f of [{column:'missing',value:'x'},{column:'kind',value:'x',values:[]},{column:'kind',value:'x\0'}])
    assert.equal(pinnedDuckdbSql(example,[f]),undefined);
});
