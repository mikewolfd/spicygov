/** Freeze the current public catalog and strong file versions. No record bodies. */
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {build} from 'esbuild';
import fields from '../../lib/profile-index-fields.json' with {type:'json'};
import {inventory} from '../profile_batches/inventory.mjs';

const output = process.argv[2];
if (!output || process.argv.length !== 3) throw Error('Expected a new private selection directory');
const {outputFiles} = await build({stdin:{resolveDir:process.cwd(),
  contents:"export {loadCollection, DATA_BASE} from './lib/catalog'"},
  bundle:true, platform:'node', format:'esm', write:false});
const {loadCollection,DATA_BASE} = await import('data:text/javascript;base64,' +
  Buffer.from(outputFiles[0].contents).toString('base64'));
const original = globalThis.fetch;
globalThis.fetch = (url,options={}) => {
  if (!url.startsWith(DATA_BASE+'/') || !(url.endsWith('.json') || options.method==='HEAD'))
    throw Error('Unexpected selection request');
  const headers = new Headers(options.headers);
  headers.set('User-Agent','SpicyGov-Profile-Selection/1.0');
  return original(url,{...options,headers,redirect:'error',signal:options.signal ?? AbortSignal.timeout(15000)});
};

const collection = await loadCollection();
const snapshot = JSON.stringify(collection);
const {tables,warnings} = inventory(snapshot);
for (const warning of warnings) console.error(warning);
const selected = Object.entries(fields).map(([id,spec])=>{
  const entry = tables.find(t=>t.id===id);
  const source = collection.tables.find(t=>t.id===id);
  if (entry?.kind!=='record' || !entry.artifactDigest ||
      JSON.stringify(entry.key.map(k=>[k.name,k.type]))!==JSON.stringify(spec.key) ||
      !spec.fields.every(([name,type])=>source.columns.some(c=>c.name===name && c.type===type)))
    throw Error('Changed or unavailable profile fields for '+id);
  const {family,artifactDigest,rows,bytes,members} = entry;
  return {version:6,id,family,artifactDigest,rows,bytes,...spec,
    members:members.map(({url,rows,byteSize,sha256,etag})=>({url,rows,byteSize,sha256,etag}))};
});
const pending = selected.flatMap(t=>t.members).values();
await Promise.all(Array.from({length:6},async ()=>{
  for (const file of pending) {
    const r = await fetch(file.url,{method:'HEAD',cache:'no-store'});
    const etag = r.headers.get('etag');
    if (r.status!==200 || !etag || !/^"[!#-~]+"$/.test(etag) ||
        (file.etag!==undefined && file.etag!==etag) || String(file.byteSize)!==r.headers.get('content-length'))
      throw Error('Cannot pin the selected file '+file.url);
    file.etag=etag;
  }
}));
mkdirSync(output);
writeFileSync(join(output,'current.json'),snapshot);
mkdirSync(join(output,'manifests'));
for (const t of selected) writeFileSync(join(output,'manifests',t.id+'.json'),JSON.stringify(t));
