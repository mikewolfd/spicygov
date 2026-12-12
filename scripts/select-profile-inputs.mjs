/** Capture the selected public descriptors and served versions without fetching records. */
import {build} from 'esbuild';
import fields from '../lib/prepared-fields.json' with {type:'json'};

const {outputFiles} = await build({
  stdin: {resolveDir: process.cwd(), contents: "export {loadCollection, DATA_BASE} from './lib/catalog'"},
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const {loadCollection, DATA_BASE} = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const original = globalThis.fetch;
globalThis.fetch = (url, options = {}) => {
  if (!url.startsWith(DATA_BASE + '/') || (!url.endsWith('.json') && options.method !== 'HEAD'))
    throw Error('Only public metadata and file version checks are supported');
  const headers = new Headers(options.headers);
  headers.set('User-Agent', 'SpicyGov-Profile-Selection/1.0');
  return original(url, {...options, headers, redirect:'error',
    signal:options.signal ?? AbortSignal.timeout(10000)});
};

const collection = await loadCollection();
for (const warning of collection.warnings ?? []) console.error(warning);
const tables = await Promise.all(Object.keys(fields).map(async id => {
  const tables = collection.tables.filter(t => t.id === id);
  if (tables.length !== 1 || tables[0].members.length !== 1) throw Error('Expected one published file for ' + id);
  const [table] = tables;
  const [file] = table.members;
  const res = await fetch(file.url, {method:'HEAD',cache:'no-store'});
  const etag = res.headers.get('etag');
  if (res.status !== 200 || !etag || !/^"[^"\s]+"$/.test(etag) ||
      (file.etag && file.etag !== etag) || res.headers.get('content-length') !== String(file.byteSize))
    throw Error('Cannot pin the served version of ' + id);
  return {...table, members:[{...file,etag}]};
}));
const joins = collection.joins.filter(j => Object.hasOwn(fields, j.parent) && Object.hasOwn(fields, j.child));
console.log(JSON.stringify({tables, joins}, null, 2));
