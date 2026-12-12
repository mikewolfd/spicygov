import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import vectors from './profile-key-vectors.json' with {type:'json'};
import policy from '../lib/profile-table-policy.json' with {type:'json'};
import specs from '../lib/profile-index-fields.json' with {type:'json'};

const {outputFiles} = await build({
  stdin:{resolveDir:process.cwd(),contents:
    "export {profileForRow,profileRoute,parseProfileHref} from './lib/profile-keys';" +
    "export {canonicalKey,validKey} from './lib/profile-blocks';" +
    "export {identityKey} from './lib/subject-key-cache';" +
    "export {lookupRecord,locateRecord} from './lib/record-lookup';" +
    "export {searchFields} from './components/profiles/id-search';" +
    "export {defaultColumns} from './lib/catalog';" +
    "export {makeHref, readLocation} from './lib/explorer-location';"},
  bundle:true,platform:'node',format:'cjs',write:false,
});
const mod = {exports:{}};
new Function('require','module','exports',outputFiles[0].text)(createRequire(import.meta.url),mod,mod.exports);
const {profileForRow,profileRoute,parseProfileHref,canonicalKey,validKey,identityKey,lookupRecord,
  locateRecord,searchFields,defaultColumns,makeHref,readLocation} = mod.exports;

function dataset(id) {
  const legacy = policy.tables[id];
  const keys = legacy ? legacy.key.map(k=>[k,legacy.fields[k]]) : specs[id].key;
  const columns = keys.map(([name,type]) => ({name,type}));
  if (id === 'fr_docket_links') columns.push({name:'link_source',type:'VARCHAR'});
  return {id, metadataState:'current', columns,
    recordIdentity:{basis:'declared_main_key',columns:keys.map(([k])=>k)}};
}

function example({id,values}) {
  const table = dataset(id), names = table.recordIdentity.columns;
  const types = names.map((_,i) => table.columns[i].type);
  const row = {}, form = new FormData();
  values.forEach((value,i) => {
    row[names[i]] = value !== null && types[i] === 'BIGINT' ? BigInt(value) : value;
    if (value === null || value === '') form.set('missing-'+i,'on');
    else form.set('field-'+i,value);
  });
  if (id === 'fr_docket_links') row.link_source = 'regulations_dot_gov_info';
  return {table,types,row,form,names};
}

test('shared vectors agree with record clicks, field search, URLs, View record and both index formats', () => {
  for (const vector of vectors) {
    const {id,values,key} = vector;
    const {table,types,row,form,names} = example(vector);
    const route = profileForRow(table,row);
    assert.equal(canonicalKey(types,values,id) ?? null,key,id);
    assert.equal(route.kind,key ? 'profile' : 'unavailable',id);
    if (!key) continue;
    assert.equal(validKey(key,id),true);
    assert.equal(identityKey(table,route.filters),key);
    assert.deepEqual(searchFields(table,names,form),route);
    assert.deepEqual(profileForRow(table,Object.fromEntries(defaultColumns(table).map(k=>[k,row[k]]))),route);
    assert.deepEqual(parseProfileHref([table],route.href),route);
    const detail = makeHref({id,filters:route.filters,detail:true,view:'records',cursor:0});
    assert.deepEqual(readLocation(detail.slice(1)).filters,route.filters);
    assert.doesNotMatch(route.href,/[\x00-\x1f]/);
  }
});

test('only explicit, approved absent components change a key', () => {
  const sam = dataset('sam_entities'), names = sam.recordIdentity.columns;
  const form = new FormData();
  form.set('field-0','01');
  assert.equal(searchFields(sam,names,form).kind,'collection');
  form.set('missing-1','on');
  const exact = searchFields(sam,names,form);
  assert.equal(exact.kind,'profile');
  assert.equal(validKey('["string:01","null:v1"]','unrelated'),false);
  assert.equal(validKey('["null:v1","string:01"]',sam.id),false);
  assert.equal(profileForRow(sam,{uei:'01'}).kind,'unavailable');
  for (const patch of [{value:'null'}, {isNull:false}, {values:['']}, {extra:1}]) {
    const filters = [exact.filters[0],{...exact.filters[1],...patch}];
    assert.equal(profileRoute(sam,filters).kind,'unavailable');
  }
  const docket = dataset('fr_docket_links');
  const missing = {document_number:'1',publication_date:'2025',docket_source_ordinal:null,docket_id:'D'};
  for (const link_source of [undefined,'printed']) {
    assert.equal(profileForRow(docket,{...missing,link_source}).kind,'unavailable');
  }
});

test('exact fallback compares source rows even on cache hit and never guesses a CBO file', async t => {
  const fixtures = {};
  for (const v of vectors.filter(v=>v.key)) {
    const {table,row} = example(v);
    (fixtures[v.id] ??= {table,rows:[]}).rows.push(row);
  }
  for (const id of ['cbo_revenue_detail','cbo_data_snapshots']) {
    const {rows,table} = fixtures[id];
    rows.push({...rows[0],source_file:'other.csv'}, {...rows[0],[table.recordIdentity.columns[0]]:'unique'});
  }
  const bytes = JSON.parse(execFileSync(process.env.SOURCE_CATALOG_PYTHON || 'python3',['-B','-c',[
    'import json, sys, base64, pyarrow as pa, pyarrow.parquet as pq',
    'files = {}',
    'for name, fixture in json.load(sys.stdin).items():',
    '    out = pa.BufferOutputStream()',
    "    pq.write_table(pa.Table.from_pylist(fixture['rows']),out,compression='zstd')",
    '    files[name] = base64.b64encode(out.getvalue()).decode()',
    'print(json.dumps(files))',
  ].join('\n')],{input:JSON.stringify(fixtures,(_,v)=>typeof v === 'bigint' ? Number(v) : v)}));
  t.mock.method(globalThis,'fetch',async (url,{headers}) => {
    const id = new URL(url).pathname.slice(1), file = Buffer.from(bytes[id],'base64');
    const request = new Headers(headers);
    assert.equal(request.get('if-match'),'"fixture"');
    const [,start,end] = /^bytes=(\d+)-(\d*)$/.exec(request.get('range'));
    const last = end ? Number(end) : file.length-1;
    return new Response(file.subarray(+start,last+1),{status:206,headers:{
      etag:'"fixture"', 'content-range':'bytes '+start+'-'+last+'/'+file.length,
    }});
  });
  for (const [id,{table,rows}] of Object.entries(fixtures)) {
    table.rows = rows.length;
    table.members = [{url:'https://test.invalid/'+id,rows:rows.length,
      byteSize:Buffer.from(bytes[id],'base64').length,etag:'"fixture"'}];
    for (const row of rows) {
      const route = profileForRow(table,row);
      for (const lookup of [lookupRecord,locateRecord]) {
        const result = await lookup(table,route.filters);
        assert.equal(result.status,'found',id);
        assert.deepEqual(profileForRow(table,result.row),route,id);
      }
    }
    if (id.startsWith('cbo_')) {
      for (const [index,status] of [[0,'ambiguous'],[2,'found']]) {
        const filters = profileForRow(table,rows[index]).filters.slice(0,-1);
        const href = '/?' + new URLSearchParams({table:id,where:JSON.stringify(filters),view:'profile'});
        const legacy = parseProfileHref([table],href);
        assert.equal(legacy.kind,'profile');
        assert.equal(profileRoute(table,filters).kind,'unavailable');
        const result = await locateRecord(table,legacy.filters);
        assert.equal(result.status,status);
        if (index === 0) assert.equal(result.row,undefined);
        else assert.equal(result.row.source_file,rows[index].source_file);
      }
    }
  }
});
