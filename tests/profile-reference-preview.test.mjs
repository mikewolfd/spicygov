import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {build} from 'esbuild';

const {outputFiles}=await build({
  stdin:{resolveDir:process.cwd(),contents:`
    export * from './components/profiles/profile-references';
    export * from './components/profiles/reference-preview';
    export {profileRoute} from './lib/profile-keys';`},
  define:{'import.meta.env':JSON.stringify({VITE_PREPARED_INDEX_SHA256:'index',
    VITE_PREPARED_PROFILES_SHA256:'profile',VITE_PREPARED_TABLES_SHA256:'table'})},
  supported:{'dynamic-import':false},bundle:true,format:'cjs',platform:'node',write:false,
  external:['react','react/jsx-runtime','../../lib/prepared-profiles','../../lib/profile-index'],
});
const mod={exports:{}},require=createRequire(import.meta.url);
const reads=[];
function reader(kind) {
  return async (collection,table,filters,pin,signal)=>{
    reads.push([kind,table.id,filters,pin,signal]);
    return collection.hit;
  };
}
new Function('require','module','exports',outputFiles[0].text)(id=>
  id.endsWith('/profile-index') ? {readProfileIndex:reader('index')} :
  id.endsWith('/prepared-profiles') ? {readPreparedProfile:reader('profile'),readPreparedTable:reader('table')} :
  require(id),mod,mod.exports);
const {ProfileReferences,ReferenceSummary,loadReference,profileRoute}=mod.exports;
const dataset=(id,...keys)=>({id,label:id,metadataState:'current',
  recordIdentity:{columns:keys,basis:'declared_main_key'},columns:keys.map(name=>({name,type:'VARCHAR'}))});
const render=(component,props)=>renderToStaticMarkup(createElement(component,props));

test('direct links stay lazy, groups and incomplete references have no summary',()=>{
  const table=dataset('court_opinions','opinion_id'),person=dataset('court_people','person_id');
  table.columns.push({name:'author_id',type:'VARCHAR'});
  const join={child:table.id,parent:person.id,child_columns:['author_id'],parent_columns:['person_id']};
  const collection={tables:[table,person],joins:[join]};
  const props={collection,table,row:{author_id:'42'},current:'/'};
  assert.match(render(ProfileReferences,props),/table=court_people.*Author.*Show summary/);
  assert.equal(render(ProfileReferences,{...props,row:{}}),'');
  assert.equal(render(ProfileReferences,{...props,collection:{...collection,joins:[{...join,direction:'incoming'}]}}),'');
  const candidate=dataset('fec_candidate_history','candidate_id','cycle');
  const group=render(ProfileReferences,{table:candidate,collection:{tables:[candidate],joins:[]},row:{candidate_id:'A'}});
  assert.match(group,/view=collection/);
  assert.doesNotMatch(group,/Show summary/);
  assert.equal(reads.length,0);
});

test('one pinned reader per request, no fallback for a miss or late result',async()=>{
  for (const [id,key,pin] of [['court_people','person_id','index'],['members','bioguide_id','profile'],['committees','system_code','table']]) {
    const table=dataset(id,key),filters=[{column:key,value:'X'}],href=profileRoute(table,filters).href;
    const collection={tables:[table],joins:[]},controller=new AbortController();
    reads.length=0;
    assert.equal(await loadReference(collection,href,controller.signal),undefined);
    assert.deepEqual(reads,[[pin,id,filters,pin,controller.signal]]);
    collection.hit={row:{[key]:'X'}};
    assert.deepEqual(await loadReference(collection,href,controller.signal),{table,row:collection.hit.row});
    const pending=loadReference(collection,href,controller.signal);
    controller.abort();
    assert.equal(await pending,undefined);
  }
});

test('readable names and useful fields appear once without identifiers',()=>{
  const court=render(ReferenceSummary,{table:dataset('court_people','person_id'),row:{
    person_id:'123',name_first:'Mae',name_last:'Lee',fjc_id:'456'}});
  assert.equal(court,'<strong>Mae Lee</strong>');
  const client=render(ReferenceSummary,{table:dataset('lobbying_clients','client_id'),
    row:{client_id:'789',name:'Example Group',state:'WA',registrant_id:'999'}});
  assert.match(client,/Example Group.*State.*WA/);
  assert.equal(client.match(/Example Group/g).length,1);
  assert.doesNotMatch(client,/789|999/);
});
