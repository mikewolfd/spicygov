import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const {outputFiles} = await build({
  stdin:{resolveDir:process.cwd(),contents:"export * from './lib/profile-keys';export {connectionFilters} from './lib/catalog';"}, bundle: true, platform: 'node', format: 'esm', write: false,
});
const {
  connectionFilters, profileDisposition, profileScopes, profileRoute, profileForRow, profileForJoin, parseProfileHref, resolveProfileInput,
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

function table(id, fields) {
  return {
    id, metadataState: 'current',
    columns: Object.entries(fields).map(([name, type]) => ({name, type})),
    recordIdentity: {basis:'declared_main_key', uniqueness:'unknown', columns:Object.keys(fields)},
  };
}
const members = table('members', {bioguide_id:'VARCHAR'});
const bills = table('congress_bills', {bill_id:'VARCHAR'});
const terms = table('member_terms', {bioguide_id:'VARCHAR', term_index:'BIGINT'});
const candidates = table('fec_candidate_history', {candidate_id:'VARCHAR', cycle:'INTEGER'});
const sam = table('sam_entities', {uei:'VARCHAR', entity_eft_indicator:'VARCHAR'});
const tables = [members, bills, terms, candidates, sam];
const member = {column: 'bioguide_id', value: 'E000295'};
const term = {column: 'term_index', value: '0'};
const blocked = route => assert.equal(route.kind, 'unavailable', JSON.stringify(route));

test('declared supported keys allow a check, supporting and missing keys stay separate', () => {
  for (const metadataState of ['current', 'older-publication', 'undocumented']) {
    assert.equal(profileDisposition({...members, metadataState}).kind, 'record');
  }
  for (const category of ['processing_evidence','diagnostics','reference_data','source_evidence']) {
    const supporting = {...members, category};
    assert.equal(profileDisposition(supporting).kind, 'supporting');
    blocked(profileRoute(supporting, [member]));
  }
  for (const invalid of [
    {recordsAvailable:false}, {metadataState:'missing'}, {metadataState:'incompatible'}, {metadataState:'loading'},
    {recordIdentity:undefined}, {recordIdentity:{...members.recordIdentity, columns:['bioguide_id','bioguide_id']}},
    {columns:[]}, {columns:[...members.columns, ...members.columns]}, {columns:[{name:'bioguide_id',type:'VARCHAR[]'}]},
  ]) blocked(profileRoute({...members, ...invalid}, [member]));
});

test('entering a native ID, pasting a link and selecting a record agree without reading files', t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected request'));
  for (const [id, row, source] of [
    ['E000295', {bioguide_id:'E000295'}, members],
    ['119-s-4952', {bill_id:'119-s-4952'}, bills],
  ]) {
    const route = resolveProfileInput(tables, id);
    assert.equal(route.kind, 'profile');
    assert.equal(route.id, source.id);
    assert.deepEqual(profileForRow(source, row), route);
    assert.deepEqual(resolveProfileInput(tables, 'https://spicygov.ai' + route.href), route);
    assert.deepEqual(parseProfileHref(tables, route.href.slice(1)), route);
  }
  for (const raw of ['123', 'district 0', 'S4IA00129', 'E00029', '119-xyz-1']) {
    assert.equal(resolveProfileInput(tables, raw).kind, 'choose');
  }
  blocked(resolveProfileInput([...tables, members], member.value));
  blocked(resolveProfileInput([terms], member.value));
  assert.equal(fetch.mock.callCount(), 0);
});

test('fractional bill IDs and their whole-number counterparts route independently', () => {
  for (const bill of ['30-hr-260','30-s-260','38-hr-14','40-hr-1382','41-hr-1025','41-hr-742','42-hr-189','42-hr-590']) {
    const exact = resolveProfileInput(tables, bill + '½');
    assert.equal(exact.kind, 'profile');
    assert.deepEqual(exact, profileForRow(bills, {bill_id:bill + '½'}));
    assert.deepEqual(parseProfileHref(tables, exact.href), exact);
    assert.notEqual(exact.href, resolveProfileInput(tables, bill).href);
  }
  for (const invalid of ['30-s-260½½', '30-s-½', '30-s-2601/2', '30-s-260 ½', 'E000295½']) {
    assert.equal(resolveProfileInput(tables, invalid).kind, 'choose');
  }
});

test('compound keys have one canonical order and require all and only declared fields', () => {
  const route = profileRoute(terms, [term, member]);
  assert.deepEqual(route.filters, [member, term]);
  assert.deepEqual(parseProfileHref(tables, route.href), route);
  assert.deepEqual(profileForRow(terms, {bioguide_id:'E000295', term_index:0n}), route);
  for (const filters of [[member], [member, member], [term, member, term], [member, {...term, values:['1']}],
    [member, {...term, value:'9223372036854775808'}], [member, {...term, value:'0.5'}]]) {
    blocked(profileRoute(terms, filters));
  }
  for (const value of [null, undefined, {}, [], 1e30, NaN, '', ' ', 'a\n', 'x'.repeat(2049)]) {
    blocked(profileForRow(members, {bioguide_id:value}));
  }
  blocked(profileForRow(terms, {bioguide_id:'E000295'}));
});

test('preserve exact literals and escapes without silently rounding big integers', () => {
  const source = table('example', {key:'VARCHAR', large:'UBIGINT', day:'DATE'});
  const row = {key:'0001 & #/% + 🦊', large:18446744073709551615n, day:'2024-02-29'};
  const route = profileForRow(source, row);
  assert.equal(route.filters[0].value, row.key);
  assert.equal(route.filters[1].value, String(row.large));
  assert.deepEqual(parseProfileHref([source], route.href), route);
  blocked(profileForRow(source, {...row, large:row.large + 1n}));
  blocked(profileForRow(source, {...row, day:'2025-02-29'}));
});

test('rounding and type coercion cannot manufacture a matching identifier', () => {
  const target = table('target', {id:'INTEGER'});
  function link(type, value, destination = target) {
    const source = table('source', {ref:type});
    const join = {child:source.id, child_columns:['ref'], parent:target.id, parent_columns:['id']};
    return profileForJoin({tables:[source,destination], joins:[join]}, source.id, join, {ref:value});
  }
  for (const type of ['FLOAT', 'DOUBLE']) {
    const approximate = table('measurements', {id:type});
    blocked(profileRoute(approximate, [{column:'id', value:'1e-400'}]));
    blocked(profileForRow(approximate, {id:0}));
    blocked(link(type, 0));
  }
  blocked(link('VARCHAR', '001'));
  blocked(link('VARCHAR', '-0'));
  blocked(link('VARCHAR', '2147483648'));
  assert.deepEqual(link('VARCHAR', '42'), profileForRow(target, {id:42}));
  const text = table('target', {id:'VARCHAR'});
  assert.deepEqual(link('DATE', '2025-02-28', text), profileForRow(text, {id:'2025-02-28'}));
  blocked(link('DATE', '2025-02-29', text));
  blocked(link('BIGINT', 2147483648n));
  assert.deepEqual(link('BIGINT', 42n), profileForRow(target, {id:42}));
});

test('scoped collections never become exact records or cross to similarly named columns', () => {
  for (const [source, column, value] of [[candidates, 'candidate_id', 'S4IA00129'], [sam, 'uei', '000000012345']]) {
    const filters = [{column, value}];
    assert.deepEqual(profileScopes(source), [column]);
    const route = profileRoute(source, filters, 'collection');
    assert.equal(route.kind, 'collection');
    assert.deepEqual(parseProfileHref(tables, route.href), route);
    blocked(profileRoute(source, filters));
    blocked(parseProfileHref(tables, route.href.replace('view=collection','view=profile')));
    blocked(profileRoute({...source,id:'other'}, filters, 'collection'));
    blocked(profileRoute(table(source.id, {[column]:'VARCHAR'}), filters, 'collection'));
  }
});

test('require a declared, complete, available parent link and reject shared geography', () => {
  const source = {...bills, columns:[...bills.columns, {name:'sponsor_bioguide_id',type:'VARCHAR'}]};
  const join = {child:source.id, child_columns:['sponsor_bioguide_id'], parent:members.id, parent_columns:['bioguide_id']};
  const row = {sponsor_bioguide_id:member.value};
  const collection = {tables:[source,members], joins:[join]};
  assert.deepEqual(profileForJoin(collection, source.id, join, row), profileRoute(members,[member]));
  for (const duplicate of [source, members]) {
    blocked(profileForJoin({...collection, tables:[...collection.tables,{...duplicate}]}, source.id, join, row));
  }
  blocked(profileForJoin({...collection, joins:[]}, source.id, join, row));
  blocked(profileForJoin(collection, source.id, join, {}));
  blocked(profileForJoin(collection, members.id, join, row));
  for (const change of [{directions:{}}, {directions:{forward:{available:false}}}, {completeKey:{parent:false}}, {direction:'incoming'},
    {child_columns:['district'],parent_columns:['current_term_district']}]) {
    const other = {...join,...change};
    blocked(profileForJoin({...collection, joins:[other]}, source.id, other, {...row,district:'0'}));
  }
});

test('a self-reference can use the forward copy from related() without accepting the reverse', () => {
  const source = {...members, columns:[...members.columns, {name:'prior_id',type:'VARCHAR'}]};
  const join = {child:source.id, parent:source.id, child_columns:['prior_id'], parent_columns:['bioguide_id']};
  const collection = {tables:[source], joins:[join]};
  const row = {prior_id:member.value};
  assert.deepEqual(profileForJoin(collection, source.id, {...join}, row), profileRoute(source,[member]));
  blocked(profileForJoin(collection, source.id, {...join, direction:'incoming'}, row));
});

test('malformed links cannot select a default dataset or silently change the key', () => {
  const {href} = profileRoute(members, [member]);
  for (const url of [
    '', '/?', 'https://other.invalid'+href, 'https://spicygov.ai@other.invalid'+href, '//other.invalid'+href,
    href+'#x', href+'&table=members', href+'&at=1', href+'&detail=1', href.replace('members','deleted'),
    href.replace('E000295','%ab'), href.replace('view=profile','detail=1'), href.replace('E000295','%00'),
    href.replace('E000295','x'.repeat(17000)),
  ]) blocked(parseProfileHref(tables, url));
  for (const where of ['[', 'null', '{}', '[]', '[null]', '[{"column":"bioguide_id","value":"a","value":"b"}]',
    JSON.stringify([{...member, extra:'unknown'}]), JSON.stringify([{...member, value:42}])]) {
    blocked(parseProfileHref(tables, '/?' + new URLSearchParams({table:'members', where, view:'profile'})));
  }
});

test('a conditional join applies its child type in both directions', () => {
  const source = table('financial',{entity_id:'VARCHAR',entity_kind:'VARCHAR',year:'INTEGER'});
  const join = {child:source.id,parent:candidates.id,child_columns:['entity_id','year'],
    parent_columns:['candidate_id','cycle'],child_filter:{entity_kind:'candidate'}};
  const collection={tables:[source,candidates],joins:[join]};
  const row={entity_id:'S4IA00129',year:2026};
  for (const entity_kind of [undefined,'committee','Candidate']) {
    blocked(profileForJoin(collection,source.id,join,{...row,entity_kind}));
  }
  assert.equal(profileForJoin(collection,source.id,join,{...row,entity_kind:'candidate'}).kind,'profile');
  assert.deepEqual(connectionFilters(join,candidates.id,{candidate_id:row.entity_id,cycle:2026}),[
    {column:'entity_id',value:row.entity_id},{column:'year',value:'2026'},{column:'entity_kind',value:'candidate'},
  ]);
  for(const child_filter of [{},null,[],{entity_kind:''},{year:'2026'}])
    assert.equal(connectionFilters({...join,child_filter},candidates.id,{candidate_id:row.entity_id,cycle:2026}),null);
});

test('only an explicitly declared group key opens a collection from another source',()=>{
  const source=table('recipient',{recipient_uei:'VARCHAR'});
  const join={child:source.id,parent:sam.id,child_columns:['recipient_uei'],parent_columns:['uei'],
    completeKey:{parent:false},directions:{forward:{available:true}}};
  const row={recipient_uei:'C12NSYAH27N4'};
  const link=j=>profileForJoin({tables:[source,sam],joins:[j]},source.id,j,row);
  assert.deepEqual(link(join),profileRoute(sam,[{column:'uei',value:row.recipient_uei}],'collection'));
  blocked(link({...join,parent_columns:['entity_eft_indicator']}));
  blocked(link({...join,directions:{forward:{available:false}}}));
});

test('a normalized comparison cannot manufacture an exact record link',()=>{
  const source=table('source',{member:'VARCHAR'});
  const link=(value,transform)=>{
    const join={child:source.id,parent:members.id,child_columns:['member'],parent_columns:['bioguide_id'],
      normalization:{child_transforms:[transform],parent_transforms:[transform]}};
    return profileForJoin({tables:[source,members],joins:[join]},source.id,join,{member:value});
  };
  assert.equal(link('E000295','upper').kind,'profile');
  blocked(link('e000295','upper'));
  blocked(link(' E000295','nonempty'));
  blocked(link('E000295','unknown'));
});
