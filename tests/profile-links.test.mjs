import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const {outputFiles} = await build({
  entryPoints:['lib/profile-links.ts'],bundle:true,format:'esm',platform:'node',write:false,
});
const {profileLinks} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

function dataset(id, keys, other = {}) {
  return {id, metadataState:'current', recordIdentity:{basis:'declared_main_key', columns:Object.keys(keys)},
    columns:Object.entries({...keys,...other}).map(([name,type])=>({name,type}))};
}
function link(source, parent, columns, target = parent.recordIdentity.columns) {
  return {child:source.id, parent:parent.id, child_columns:columns, parent_columns:target,
    completeKey:{parent:target.length === parent.recordIdentity.columns.length}, directions:{forward:{available:true}}};
}
const members = dataset('members',{bioguide_id:'VARCHAR'});
const terms = dataset('member_terms',{bioguide_id:'VARCHAR',term_index:'BIGINT'});
const memberRef = link(terms,members,['bioguide_id']);
const term = {bioguide_id:'E000295',term_index:0n};

test('a foreign key opens its subject even inside a compound identity, and the complete row remains available', () => {
  const links = profileLinks({tables:[members,terms], joins:[memberRef]},terms);
  assert.equal(links.field(term,'bioguide_id').id,'members');
  assert.equal(links.record(term).id,'member_terms');
  assert.deepEqual(links.field(term,'term_index'),links.record(term));
  assert.deepEqual(links.record(term).filters.map(f=>f.value),['E000295','0']);
  assert.equal(links.field({term_index:0n},'term_index'),undefined);
  assert.equal(links.field({bioguide_id:'E000295'},'bioguide_id').id,'members');
});

test('use the active composite reference only with its guard, all required fields and exact types', () => {
  const observations = dataset('observations',{id:'VARCHAR'}, {source:'VARCHAR',member:'VARCHAR',ordinal:'BIGINT'});
  const ref = {...link(observations,terms,['member','ordinal']), child_filter:{source:'term'}};
  const links = profileLinks({tables:[observations,terms], joins:[ref]},observations);
  const row = {id:'0001',source:'term',member:'E000295',ordinal:0n};
  assert.deepEqual(links.field(row,'member').filters.map(f=>f.value),['E000295','0']);
  for(const invalid of [{ordinal:undefined},{ordinal:null},{ordinal:0},{source:'other'},{source:undefined}]) {
    assert.equal(links.field({...row,...invalid},'member'),undefined);
  }
  assert.equal(links.field(row,'source'),undefined);
  assert.equal(links.reference({...ref,child_columns:['id','ordinal']},row),undefined);
});

test('distinct valid destinations require a choice, identical destinations are deduplicated', () => {
  const source = dataset('records',{id:'VARCHAR'},{ref:'VARCHAR'});
  const other = dataset('other',{id:'VARCHAR'});
  const a = link(source,members,['ref']), b = link(source,other,['ref']);
  const row = {id:'record1',ref:'001'};
  const tables = [source,members,other];
  const links = profileLinks({tables,joins:[a,b]},source);
  assert.equal(links.field(row,'ref'),undefined);
  assert.equal(links.reference(a,row).id,'members');
  assert.equal(links.reference(b,row).id,'other');
  assert.equal(profileLinks({tables,joins:[a,a]},source).field(row,'ref').id,'members');
  assert.equal(profileLinks({tables:[...tables,members],joins:[a]},source).field(row,'ref'),undefined);
  assert.equal(profileLinks({tables:[...tables,source],joins:[a]},source),undefined);
  for (const bad of [{metadataState:'incompatible'}, {recordsAvailable:false}, {category:'diagnostics'}]) {
    const blocked = {...source,...bad};
    const blockedLinks = profileLinks({tables:[blocked,members],joins:[a]},blocked);
    assert.equal(blockedLinks?.field(row,'ref'),undefined);
    assert.equal(blockedLinks?.record(row),undefined);
  }
});

test('UEIs and candidate IDs open groups, while complete registrations and cycles stay distinct', () => {
  for(const [table,field,companion,value] of [
    [dataset('sam_entities',{uei:'VARCHAR',entity_eft_indicator:'VARCHAR'}),'uei','entity_eft_indicator','000'],
    [dataset('fec_candidate_history',{candidate_id:'VARCHAR',cycle:'INTEGER'}),'candidate_id','cycle',2024],
  ]) {
    const source = dataset('references',{id:'VARCHAR'}, {reported:'VARCHAR'});
    const collection = {tables:[table,source], joins:[link(source,table,['reported'],[field])]};
    const links = profileLinks(collection,table);
    const row = {[field]:'000100',[companion]:value};
    const group = links.field(row,field);
    assert.equal(group.kind,'collection');
    assert.deepEqual(group.filters,[{column:field,value:'000100'}]);
    const absent = links.record({...row,[companion]:null});
    if (table.id === 'sam_entities') {
      assert.equal(absent.kind,'profile');
      assert.deepEqual(absent.filters[1],{column:companion,value:'',isNull:true});
    } else assert.deepEqual(absent,group);
    assert.deepEqual(links.record({[field]:'000100'}),group);
    assert.equal(links.record(row).kind,'profile');
    assert.deepEqual(links.field(row,companion),links.record(row));
    assert.equal(links.field({...row,[field]:'  '},field),undefined);
    assert.deepEqual(profileLinks(collection,source).field({reported:'000100'},'reported'),group);
  }
});
