// Run after verify.py. Exercise the browser decoder on every group, including
// footer fields PyArrow doesn't expose. This only reads the local candidate.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {build} from 'esbuild';

const [manifest, directory] = process.argv.slice(2);
assert.match(manifest, /^[0-9a-f]{64}$/);
const json = id => {
  assert.match(id, /^[0-9a-f]{64}$/);
  return JSON.parse(readFileSync(join(directory, id + '.json')));
};
const root = json(manifest);
assert.ok(root.version === 4 || root.version === 5);
const folder = root.version === 4 ? 'prepared-profiles' : 'prepared-tables';
const {outputFiles} = await build({entryPoints:['lib/profile-parquet.ts'],
  bundle:true, platform:'browser', format:'esm', write:false});
const {readParquetProfile} = await import('data:text/javascript;base64,' +
  Buffer.from(outputFiles[0].contents).toString('base64'));

let current, data, ranges = 0, groups = 0, rows = 0;
globalThis.fetch = async (url, options) => {
  assert.ok(url.startsWith('/' + folder + '/'));
  const name = url.split('/').at(-1);
  assert.match(name, /^[0-9a-f]{64}\.(json|parquet)$/);
  if (name.endsWith('.json')) return new Response(readFileSync(join(directory,name)));
  if (name !== current) {
    current = name;
    data = readFileSync(join(directory,name));
  }
  const [,a,b] = /^bytes=(\d+)-(\d+)$/.exec(options.headers.Range);
  ranges++;
  return new Response(data.subarray(+a,+b+1), {status:206,headers:{
    'content-range':'bytes '+a+'-'+b+'/'+data.length,'content-length':String(b-a+1)
  }});
};

for (const [index, digest] of Object.entries(root.roots)) {
  const node = json(digest);
  const files = node.children ? node.children.map(([,id]) => json(id)) : [node];
  for (const file of files) {
    for (const [key,,,count] of file.groups) {
      assert.ok(await readParquetProfile(index,digest,key,folder), index + ' ' + key);
      groups++;
      rows += count;
      assert.equal(ranges, 2*groups);
    }
  }
}
console.log(JSON.stringify({manifest,groups,rows,ranges}));
