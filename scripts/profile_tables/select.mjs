/** Pin the policy's public files without fetching record bodies. Run at repository root. */
import {build} from 'esbuild';
import policy from '../../lib/profile-table-policy.json' with {type:'json'};

const {outputFiles} = await build({
  stdin: {resolveDir:process.cwd(), contents:"export {loadCollection, DATA_BASE} from './lib/catalog'"},
  bundle:true, platform:'node', format:'esm', write:false,
});
const {loadCollection, DATA_BASE} = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const original = globalThis.fetch;
globalThis.fetch = (url, options = {}) => {
  if (!url.startsWith(DATA_BASE + '/') || (!url.endsWith('.json') && options.method !== 'HEAD'))
    throw Error('Only public metadata and file version checks are supported');
  const headers = new Headers(options.headers);
  headers.set('User-Agent', 'SpicyGov-Profile-Tables/1.0');
  return original(url, {...options, headers, redirect:'error',
    signal:options.signal ?? AbortSignal.timeout(10000)});
};

const collection = await loadCollection();
for (const warning of collection.warnings ?? []) console.error(warning);
const tables = await Promise.all(Object.entries(policy.tables).map(async ([id, spec]) => {
  const matches = collection.tables.filter(t => t.id === id);
  if (matches.length !== 1 || matches[0].members.length !== 1 || matches[0].family !== spec.family)
    throw Error('Expected one selected public file for ' + id);
  const [table] = matches;
  const [file] = table.members;
  const res = await fetch(file.url, {method:'HEAD', cache:'no-store'});
  const etag = res.headers.get('etag');
  if (res.status !== 200 || !etag || !/^"[!#-~]+"$/.test(etag) ||
      (file.etag !== undefined && file.etag !== etag) || res.headers.get('content-length') !== String(file.byteSize))
    throw Error('Cannot pin the served version of ' + id);
  return {...table, members:[{...file, etag}]};
}));
const joins = collection.joins.filter(j =>
  Object.hasOwn(policy.tables, j.parent) && Object.hasOwn(policy.tables, j.child));
console.log(JSON.stringify({tables, joins}, null, 2));
