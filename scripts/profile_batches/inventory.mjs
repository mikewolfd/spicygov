/** Offline inventory of a saved loadCollection() result. No record or version reads. */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles} = await build({
  stdin: {resolveDir:fileURLToPath(new URL('.', import.meta.url)),
    contents:"export {profileDisposition} from '../../lib/profile-keys'"},
  bundle:true, platform:'node', format:'esm', write:false,
});
const {profileDisposition} = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

// Batch thresholds use listed source bytes. The browser separately bounds key-map memory.
const limits = {rows:500_000, bytes:128 * 1024 * 1024};
const count = n => Number.isSafeInteger(n) && n >= 0;

export function inventory(data) {
  const collection = JSON.parse(data);
  const ids = new Set();
  const tables = collection.tables.map(table => {
    const {id, family, rows, bytes, artifactDigest = null, metadataState, members} = table;
    if (!id || ids.has(id) || !family) throw Error('Missing or duplicate table identity ' + id);
    ids.add(id);
    if (!count(rows) || !count(bytes) || !members.length ||
        (table.memberCount !== undefined && table.memberCount !== members.length) ||
        members.some(m => !m.url || !count(m.rows) || !count(m.byteSize)) ||
        new Set(members.map(m => m.url)).size !== members.length ||
        members.reduce((n, m) => n + m.rows, 0) !== rows ||
        members.reduce((n, m) => n + m.byteSize, 0) !== bytes)
      throw Error('Inconsistent member inventory for ' + id);

    const {kind, columns, reason} = profileDisposition(table);
    const key = columns.map(name => {
      const matches = table.columns.filter(c => c.name === name);
      return {name, type:matches.length === 1 ? matches[0].type : null};
    });
    return {id, family, rows, bytes, artifactDigest, metadataState, members, kind, reason, key,
      large:rows > limits.rows || bytes > limits.bytes, multipart:members.length > 1};
  });
  return {version:1, collectionSha256:createHash('sha256').update(data).digest('hex'),
    limits, warnings:collection.warnings ?? [], tables};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error('Usage: node scripts/profile_batches/inventory.mjs current.json');
  console.log(JSON.stringify(inventory(readFileSync(process.argv[2])), null, 2));
}
