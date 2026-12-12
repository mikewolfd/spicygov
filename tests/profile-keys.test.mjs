import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const {outputFiles} = await build({
  entryPoints: ['lib/profile-keys.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
});
const {
  profileDisposition, profileScopes, profileRoute, profileForRow, profileForJoin, parseProfileHref, resolveProfileInput,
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
