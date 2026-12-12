import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {build} from 'esbuild';

const {outputFiles} = await build({stdin:{resolveDir:process.cwd(), contents:
  "export * from './lib/profile-blocks'"}, platform:'node', bundle:true, format:'esm', write:false});
const {canonicalKey, readProfileBlock} = await import('data:text/javascript;base64,' +
  Buffer.from(outputFiles[0].contents).toString('base64'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const id = canonicalKey(['VARCHAR'], ['E000295']);
const row = {name:'Joni Ernst'};
const leaf = (records = [[id,row]], prefix = '') =>
  JSON.stringify({version:2, table:'members', prefix, records});
const read = (body, key = id) => readProfileBlock('members', hash(body), key, async () => Buffer.from(body));

test('typed key bytes preserve Unicode, order, integral bounds and timestamps', () => {
  assert.equal(id, '["string:E000295"]');
  assert.equal(canonicalKey(['VARCHAR','BIGINT'], ['E000295','0']), '["string:E000295","bigint:0"]');
  assert.equal(canonicalKey(['VARCHAR'], ['30-hr-260½']), '["string:30-hr-260½"]');
  assert.equal(canonicalKey(['VARCHAR','BIGINT'], [' 001 ','9007199254740993']),
    '["string: 001 ","bigint:9007199254740993"]');
  const types = ['INTEGER','DATE','TIMESTAMP WITH TIME ZONE'];
  const key = '["number:-2","string:2024-02-29","bigint:1797078896123456000"]';
  assert.equal(canonicalKey(types, ['-002','2024-02-29','2026-12-12T12:34:56.123456Z']), key);
  assert.equal(canonicalKey(types, ['-2','2024-02-29','2026-12-12 13:34:56.123456+01:00']), key);
  assert.equal(canonicalKey(['TIMESTAMP WITH TIME ZONE'], ['1969-12-31T23:59:59.999999999Z']),
    '["bigint:-1"]');
});

test('invalid or unsupported components cannot create a key', () => {
  assert.equal(canonicalKey([], []), undefined);
  assert.equal(canonicalKey(['VARCHAR'], []), undefined);
  for (const [type, value] of [
    ['BIGINT','9223372036854775808'], ['INTEGER','-2147483649'], ['INTEGER','1.0'],
    ['DATE','2025-02-29'], ['TIMESTAMP WITH TIME ZONE','2026-01-01T25:00:00Z'],
    ['DOUBLE','0'], ['VARCHAR',null], ['BIGINT',42], ['VARCHAR',' '], ['VARCHAR','\t1'],
    ['VARCHAR','\u007f'], ['VARCHAR','\ud800'], ['VARCHAR','😀'.repeat(1024)+'a'],
  ]) assert.equal(canonicalKey([type], [value]), undefined);
  assert.ok(canonicalKey(['VARCHAR'], ['😀'.repeat(1024)]));
});

test('pinned root fixture, strict UTF-8 ordering and exact matches', async () => {
  assert.equal(hash(leaf()), 'b900f50523c5f1c47d7f8a65d043a3499ba663ffa80ecc7f2c8c6d9188732c21');
  assert.deepEqual(await read(leaf()), row);
  assert.equal(await read(leaf([])), undefined);
  const a = canonicalKey(['VARCHAR'], ['\ue000']), b = canonicalKey(['VARCHAR'], ['\u{10000}']);
  const records = [[a,{n:1}], [b,{n:2}]];
  assert.deepEqual(await read(leaf(records), b), {n:2});
  assert.equal(await read(leaf(records)), undefined);
  assert.equal(await read(leaf(records.reverse()), b), undefined);
});

test('bad fields, duplicate or noncanonical keys and unsafe payloads invalidate the entire leaf', async () => {
  for (const other of [
    [id,row], ['["string:Z"]',null], ['["string:Z"]',[]], ['["string:Z"]',row,{}],
    ['["string:Z"]',{n:[9007199254740992]}], ['["string:Z"]',{n:'\ud800'}],
    ['["string:Z" ]',row], ['["string:Z","number:01"]',row], ['["string:Z","bogus:x"]',row],
    ['["string:Z","bigint:999999999999999999999"]',row], ['["string:Z","string: "]',row],
  ]) assert.equal(await read(leaf([[id,row],other])), undefined);
  for (const body of [
    leaf().replace('"name"', '"name":null,"name"'), leaf().replace('"version":2','"version":1'),
    leaf().replace('members','other'), leaf().replace('"records"','"extra":1,"records"'),
    leaf(undefined,'52'), leaf([[id,{s:'x'.repeat(262144)}]]), '\ufeff'+leaf(),
    leaf().replace('"Joni Ernst"','1e999'), leaf().replace('"Joni Ernst"', '['.repeat(14)+'0'+']'.repeat(14)),
    Buffer.concat([Buffer.from(leaf().split('Joni')[0]), Buffer.of(255), Buffer.from('"}]]}')]),
  ]) assert.equal(await read(body), undefined);
});

test('walk only the selected hexadecimal path within the depth bound', async () => {
  const route = hash(id);
  const files = new Map();
  const store = body => {files.set(hash(body), Buffer.from(body)); return hash(body)};
  const directory = (prefix, children) =>
    store(`{"version":2,"table":"members","prefix":"${prefix}","children":{${children}}}`);
  const child = (depth, next) => `"${route.slice(depth,depth+2)}":"${next}"`;
  const terminal = store(leaf(undefined, route.slice(0,6)));
  const second = directory(route.slice(0,4),child(4,terminal));
  const first = directory(route.slice(0,2),child(2,second));
  const root = directory('', `"0a":"${hash('a')}",${child(0,first)}`);
  const requests = [];
  const lookup = digest => readProfileBlock('members', digest, id, async sha => {
    requests.push(sha);
    return files.get(sha);
  });
  assert.deepEqual(await lookup(root),row);
  assert.deepEqual(requests,[root,first,second,terminal]);
  assert.equal(await lookup(directory('', child(0,first)+`,"0a":"${hash('a')}"`)), undefined);
  assert.equal(await lookup(directory('', child(0,first)+',"zz":"bad"')), undefined);
  assert.equal(await lookup(directory('', child(0,first)+','+child(0,first))), undefined);
  assert.equal(await lookup(directory('', child(0,store(leaf())))), undefined);
  const mixed = store(leaf([[id,row],['["string:Z"]',{}]], route.slice(0,2)));
  assert.equal(await lookup(directory('', child(0,mixed))), undefined);
  files.delete(terminal);
  assert.equal(await lookup(root), undefined);
  const wrongDepth = directory(route.slice(0,6), child(6,store(leaf(undefined,route.slice(0,8)))));
  const tooDeep = directory('',child(0,directory(route.slice(0,2),
    child(2,directory(route.slice(0,4),child(4,wrongDepth))))));
  requests.length = 0;
  assert.equal(await lookup(tooDeep), undefined);
  assert.equal(requests.length, 4);
});

test('refuse corrupt bytes, invalid inputs and cancelled requests', async () => {
  const digest = hash(leaf()), controller = new AbortController();
  let requests = 0;
  const load = async (_id, signal) => {
    requests++;
    if (signal === controller.signal) controller.abort();
    return Buffer.from(leaf());
  };
  assert.equal(await readProfileBlock('members','../url',id,load),undefined);
  assert.equal(await readProfileBlock('members',digest,'[]',load),undefined);
  assert.equal(await readProfileBlock('members',digest,id,load,AbortSignal.abort()),undefined);
  assert.equal(requests,0);
  assert.equal(await readProfileBlock('members',digest,id,load,controller.signal),undefined);
  assert.equal(requests,1);
  assert.equal(await readProfileBlock('members',hash('changed'),id,load),undefined);
  assert.equal(await readProfileBlock('members',digest,id,async () => {throw Error('lost')}),undefined);
});

test('narrow labels are uniform second-level splits with terminal leaves', async () => {
  const route = hash(id), files = new Map();
  const store = text => {files.set(hash(text),Buffer.from(text)); return hash(text)};
  const prefix = route.slice(0,2);
  const directory = (p, children) =>
    store(`{"version":2,"table":"members","prefix":"${p}","children":{${children}}}`);
  const lookup = root => readProfileBlock('members',root,id,async digest=>files.get(digest));
  const first = branch => directory('',`"${prefix}":"${branch}"`);
  const narrow = terminal => `"${route[2]}":"${terminal}"`;
  const end = store(leaf(undefined,route.slice(0,3)));
  assert.deepEqual(await lookup(first(directory(prefix,narrow(end)))),row);
  assert.equal(await lookup(first(directory(prefix,`"00":"${end}",${narrow(end)}`))),undefined);
  const one = store(leaf(undefined,route[0]));
  assert.equal(await lookup(directory('',`"${route[0]}":"${one}"`)),undefined);
  const deep = store(leaf(undefined,route.slice(0,5)));
  const branch = directory(route.slice(0,3),`"${route.slice(3,5)}":"${deep}"`);
  assert.equal(await lookup(first(directory(prefix,narrow(branch)))),undefined);
});

test('an approved SAM null key and its ordinary neighbor share a readable leaf',async()=>{
  const records = [['["string:01","null:v1"]',{n:0}],['["string:01","string:001"]',{n:1}]];
  const body = JSON.stringify({version:2,table:'sam_entities',prefix:'',records});
  for (const [key,row] of records) assert.deepEqual(
    await readProfileBlock('sam_entities',hash(body),key,async()=>Buffer.from(body)),row);
});
