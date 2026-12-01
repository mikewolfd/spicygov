import { readdir, readFile } from 'node:fs/promises';
import { resolve, join, basename, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { catalogDigest, inspectCatalogCached } from './catalog-inspection.mjs';
let schemaReader;
async function validators() {
  if (!schemaReader) schemaReader = build({
    entryPoints: [fileURLToPath(new URL('../lib/source-catalog.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false,
  }).then(async ({ outputFiles }) => import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`));
  return schemaReader;
}
async function checkNoSymlinks(directory) {
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    if (entry.isSymbolicLink()) throw Error('Public artifact symlink');
    if (entry.isDirectory()) await checkNoSymlinks(join(directory, entry.name));
  }
}
export async function validatePublicDirectory(directory, {collectSourcePeriods = false, skipCatalogInspection = false} = {}) {
  const schema = await validators();
  let sourcePeriods;
  async function walk(path) {
    const entries = await readdir(path,{withFileTypes:true});
    if (entries.some(entry => entry.name === 'manifest.json' && entry.isFile())) {
      const candidate = join(path,'manifest.json');
      const raw = JSON.parse(await readFile(candidate,'utf8'));
      if (basename(path) === 'source-catalog' || raw?.format === 'spicy-source-catalog') {
        try {
          if (skipCatalogInspection) {
            await checkNoSymlinks(path);
          } else {
            const canonical = resolve(path) === resolve(directory) || resolve(path) === resolve(directory, 'source-catalog');
            const inspected = await inspectCatalogCached(path);
            if (collectSourcePeriods && canonical) sourcePeriods = inspected.sourcePeriods;
          }
        } catch (error) { throw Error(`${relative(directory,candidate)}: ${error.message}`); }
        return;
      }
    }
    for (const entry of entries) {
      const child = join(path, entry.name);
      try {
        if (entry.isSymbolicLink()) throw Error('Public artifact symlink');
        if (entry.isDirectory()) {
          if (/^(?:ops|operations|internal|catalog-ops)$/i.test(entry.name)) throw Error('Internal directory in public build');
          await walk(child);
        } else if (entry.name.endsWith('.json')) {
          const raw = JSON.parse(await readFile(child, 'utf8'));
          if (entry.name === 'archive-mirror.v1.json' || raw?.format === 'spicygov-archive-mirror') {
            if (resolve(path) !== resolve(directory) || entry.name !== 'archive-mirror.v1.json') throw Error('Archive mirror evidence must be at the public root');
            const manifest = await readFile(join(directory,'source-catalog/manifest.json'));
            schema.parseArchiveMirror(raw,schema.parseCatalogManifest(JSON.parse(manifest)),catalogDigest(manifest));
          } else if (basename(path) === 'source-catalog' || String(raw?.format ?? '').startsWith('spicy-source-')) {
            if (raw.format === 'spicy-source-catalog') schema.parseCatalogManifest(raw);
            else if (raw.format === 'spicy-source-collection') schema.parseCatalogDetail(raw, raw.generation, raw.collection?.id);
            else if (raw.format === 'spicy-source-files') schema.parseCatalogFilePage(raw, raw.generation, raw.collectionId, raw.files?.length);
            else throw Error('Invalid public catalog artifact');
          }
        }
      } catch (error) {
        // Replace bundled-module stacks with the artifact location and concise cause.
        if (entry.isDirectory()) throw error;
        throw Error(`${relative(directory, child)}: ${error.message}`);
      }
    }
  }
  await walk(directory);
  return sourcePeriods;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await validatePublicDirectory(resolve(process.argv[2] ?? 'public'));
    console.log('Public catalog artifacts contain no internal fields or local paths.');
  } catch (error) {
    console.error(`Public catalog validation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
