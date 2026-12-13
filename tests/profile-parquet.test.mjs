import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {build} from 'esbuild';

const {outputFiles} = await build({stdin:{resolveDir:process.cwd(), contents:
  "export * from './lib/profile-parquet'; export {PublicationChanged} from './lib/prepared-objects'"},
  platform:'browser', bundle:true, format:'esm', write:false});
const {readParquetProfile, PublicationChanged} = await import('data:text/javascript;base64,' +
  Buffer.from(outputFiles[0].contents).toString('base64'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const key = n => JSON.stringify(['string:'+n, 'number:0']);
const [a,b,c,d] = ['A','B','\ue000','\u{10000}'].map(key);
const table = 'test.parent';
const payload = {count:1,rows:[{id:'😀',value:null}]};

// Independent PyArrow files, two rows per group. The last two keys sort
// differently by UTF-8 and UTF-16. No test files or network access needed.
const samples = JSON.parse(execFileSync(process.env.SOURCE_CATALOG_PYTHON || 'python3',['-B','-c',`
import base64,json,sys
import pyarrow as pa, pyarrow.parquet as pq
a,b,c,d,payload=json.load(sys.stdin)
def sample(keys=[a,b,c,d], last='{}', nullable=False, stats=False):
    schema=pa.schema([pa.field(n,pa.string(),nullable=nullable) for n in ('key','payload')])
    rows=pa.Table.from_arrays([keys,['{}','{}',json.dumps(payload),last]],schema=schema)
    sink=pa.BufferOutputStream()
    pq.write_table(rows,sink,row_group_size=2,compression='zstd',compression_level=6,
                   use_dictionary=False,write_statistics=stats)
    data=sink.getvalue()
    second=pq.read_metadata(pa.BufferReader(data)).row_group(1).column(0).data_page_offset
    return [base64.b64encode(data).decode(),second]
print(json.dumps(dict(ok=sample(),duplicate=sample([a,b,c,c]),unordered=sample([a,b,c,b]),
    fraction=sample(last='{"n":0.5}'), overflow=sample(last='{"n":18446744073709551616}'),
    malformed=sample(last='{"n":0,"n":1}'), unsafe=sample(last='{"n":9007199254740993}'),
    nullable=sample(nullable=True),statistics=sample(stats=True),
    huge=sample(last=json.dumps(dict(text='X'*262144))))))
`],{input:JSON.stringify([a,b,c,d,payload]),encoding:'utf8'}));

function fixture(name = 'ok') {
  const [base64,start] = samples[name];
  const file = Buffer.from(base64,'base64'), bytes = file.length;
  const footer = bytes - 8 - file.readUInt32LE(bytes-8);
  const descriptor = {version:1,table,file:hash(file),bytes,footer,footerSha:hash(file.subarray(footer)),
    groups:[[a,4,hash(file.subarray(4,start)),2],[c,start,hash(file.subarray(start,footer)),2]]};
  return {descriptor,file,start,footer};
}

function server(t,{sample='ok',edit,children,intercept}={}) {
  const {descriptor,file,start,footer} = fixture(sample);
  edit?.(descriptor);
  const json = new Map();
  function store(object) {
    const body = JSON.stringify(object), id = hash(body);
    json.set(id+'.json',body);
    return id;
  }
  const id = store(descriptor);
  const root = children ? store({version:1,table,children:children(id)}) : id;
  const requests = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    const range = options.headers?.Range;
    requests.push({url,range,options});
    const name = url.split('/').at(-1);
    if (!range) return intercept?.({url,options}) ?? new Response(json.get(name));
    if (name !== hash(file)+'.parquet') throw Error('Unexpected file');
    const [,from,to] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number);
    const body = file.subarray(from,to+1);
    const headers = {'Content-Range':`bytes ${from}-${to}/${file.length}`};
    return intercept?.({url,options,from,to,body,headers,tail:from===footer}) ??
      new Response(body,{status:206,headers});
  });
  const read = (query=c,folder='prepared-tables',signal) => readParquetProfile(table,root,query,folder,signal);
  return {read,requests,root,start,footer,bytes:file.length};
}

test('read only the selected descriptor and two concurrent, exact ranges', async t => {
  let active = 0, peak = 0;
  const {read,requests,start,footer,bytes} = server(t,{
    children:id => [[key('0'),hash('unused')],[a,id],[key('😀'),hash('unused2')]],
    intercept:({body,headers}) => {
      if (!body) return;
      peak = Math.max(peak,++active);
      return Promise.resolve().then(() => {active--;return new Response(body,{status:206,headers});});
    },
  });
  assert.deepEqual(await read(),payload);
  assert.equal(peak,2);
  assert.deepEqual(requests.map(r => r.range),[undefined,undefined,
    `bytes=${footer}-${bytes-1}`,`bytes=${start}-${footer-1}`]);
  assert.ok(requests.every(r => r.options.redirect === 'error' &&
    /^\/prepared-tables\/[0-9a-f]{64}\.(json|parquet)$/.test(r.url)));
});

test('direct descriptor supports both endpoints and exact misses', async t => {
  const {read,requests} = server(t);
  assert.equal(await read(key('0')),undefined);
  assert.equal(requests.length,1);
  assert.deepEqual(await read(a,'prepared-profiles'),{});
  assert.ok(requests.slice(1).every(r => r.url.startsWith('/prepared-profiles/')));
  assert.deepEqual(await read(d),{});
  assert.equal(await read(key('CC')),undefined);
});

test('bad inputs and cancellation cannot initiate extra reads', async t => {
  const controller = new AbortController();
  const {read,requests,root} = server(t,{intercept:() => {controller.abort();}});
  assert.equal(await read(c,'../other'),undefined);
  assert.equal(await read('[]'),undefined);
  assert.equal(await read(c,'prepared-tables',AbortSignal.abort()),undefined);
  assert.equal(await readParquetProfile(table,'../'+root,c,'prepared-tables'),undefined);
  assert.equal(requests.length,0);
  assert.equal(await read(c,'prepared-tables',controller.signal),undefined);
  assert.equal(requests.length,1);
});

test('fail closed on invalid routing and row group bounds', async t => {
  for (const children of [() => [], id => [[b,id]], id => [[a,id],[d,id]],
    id => [[a,id],[a,id]], id => [[a,id],[b,'../bad']]]) {
    const {read} = server(t,{children});
    assert.equal(await read(),undefined);
  }
  for (const edit of [
    o => o.table = 'wrong', o => o.extra = true, o => o.file = '../bad',
    o => o.bytes = 16*1024**2+1, o => o.bytes = o.footer+262145,
    o => o.groups[0][1]++, o => o.groups[1][1] = 4, o => o.groups[1][3] = 1025,
  ]) {
    const {read,requests} = server(t,{edit});
    assert.equal(await read(),undefined);
    assert.equal(requests.length,1);
  }
});

test('verify metadata, order, payload and uncompressed limit even after a hit', async t => {
  for (const sample of Object.keys(samples).filter(s => s !== 'ok')) {
    assert.equal(await server(t,{sample}).read(),undefined,sample);
  }
  for (const edit of [o => o.groups[0][3]++,o => o.groups[1][0] = b,
      o => o.footerSha = hash('other'),o => o.groups[1][2] = hash('other')]) {
    assert.equal(await server(t,{edit}).read(),undefined);
  }
});

test('reject full responses, bad headers, short, oversized, and altered ranges', async t => {
  for (const bad of [
    ({body}) => new Response(body),
    ({body}) => new Response(body,{status:206,headers:{'Content-Range':'bytes 1-2/3'}}),
    ({body,headers}) => new Response(body,{status:206,headers:{...headers,'Content-Encoding':'gzip'}}),
    ({body,headers}) => new Response(body.subarray(1),{status:206,headers}),
    ({body,headers}) => new Response(Buffer.concat([body,Buffer.of(0)]),{status:206,headers}),
    ({body,headers}) => new Response(Buffer.alloc(body.length),{status:206,headers}),
  ]) {
    const {read} = server(t,{intercept:r => r.body && !r.tail ? bad(r) : undefined});
    assert.equal(await read(),undefined);
  }
});

test('bubble up 412 on either range despite a sibling failure, or on the JSON route', async t => {
  for (const tail of [true,false,undefined]) {
    const {read} = server(t,{intercept:r => {
      if (tail === r.tail) return new Response(null,{status:412});
      if (r.body) throw Error('network failed');
    }});
    await assert.rejects(read(c,'prepared-profiles'),PublicationChanged);
  }
});

test('the release reads descriptors and exact ranges from the fixed public data host', async t => {
  const {outputFiles} = await build({stdin:{resolveDir:process.cwd(),
    contents:"export {readParquetProfile} from './lib/profile-parquet'"},
    define:{'import.meta.env.VITE_PREPARED_REMOTE':'"true"'},
    platform:'browser',bundle:true,format:'esm',write:false});
  const remote = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  const {root,requests} = server(t);
  assert.deepEqual(await remote.readParquetProfile(table,root,c,'prepared-tables'),payload);
  assert.equal(requests.length,3);
  for (const {url} of requests) assert.match(url,/^https:\/\/data\.spicygov\.ai\/prepared-tables\/[a-f0-9]{64}\.(json|parquet)$/);
});
