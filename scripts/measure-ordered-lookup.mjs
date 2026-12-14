#!/usr/bin/env node
// Measure exact lookups against one local Parquet file through the real reader over HTTP ranges.
// Usage: node scripts/measure-ordered-lookup.mjs <file.parquet> <col[,col...]> <key[,key...]> [more keys...]
// Prints one JSON line per key. Keys run in order against one cold worker-equivalent module, so the
// first key pays footer and key-map costs and later keys show what a warm worker repeats.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { parquetMetadata, parquetSchema } from 'hyparquet';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ETAG = '"measure"';
const INDEX_ETAG = '"measure-index"';

function columnType(node) {
  if (node.children.length) return 'VARCHAR[]';
  const { type, converted_type: converted, logical_type: logical } = node.element;
  if (type === 'INT64') return 'BIGINT';
  if (type === 'INT32') return converted === 'DATE' || logical?.type === 'DATE' ? 'DATE' : 'INTEGER';
  if (type === 'BOOLEAN') return 'BOOLEAN';
  if (type === 'DOUBLE' || type === 'FLOAT') return 'DOUBLE';
  return 'VARCHAR';
}

/** Byte regions of one file, so each logged range can be classified without trusting the reader. */
function layout(metadata, size) {
  const footerStart = size - Number(metadata.metadata_length) - 8;
  const groups = metadata.row_groups.map(group => {
    const starts = group.columns.map(c => Number(c.meta_data.dictionary_page_offset || c.meta_data.data_page_offset));
    return [Math.min(...starts), Math.max(...group.columns.map((c, i) => starts[i] + Number(c.meta_data.total_compressed_size)))];
  });
  return { footerStart, groups, dataEnd: Math.max(0, ...groups.map(span => span[1])) };
}

function classify(log, { footerStart, groups, dataEnd }) {
  const counts = { footerRequests: 0, oneByteRequests: 0, indexRequests: 0, dataRequests: 0 }, touched = new Set();
  for (const [start, end] of log) {
    if (start === 0 && end === 0) counts.oneByteRequests++;
    else if (end >= footerStart) counts.footerRequests++;
    else if (start >= dataEnd) counts.indexRequests++;
    else {
      counts.dataRequests++;
      groups.forEach(([from, to], i) => { if (start < to && end >= from) touched.add(i); });
    }
  }
  return { ...counts, rowGroups: [...touched].sort((a, b) => a - b) };
}

/** Measure exact lookups against one local Parquet file (and optional key index) through the real reader over HTTP ranges. */
export async function measureLookups({ file, indexFile, tableId = 'measure', identity, keys, columns: declared }) {
  const bytes = readFileSync(file);
  const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const metadata = parquetMetadata(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const regions = layout(metadata, bytes.length);
  const indexBytes = indexFile ? readFileSync(indexFile) : undefined;
  const indexSha256 = indexBytes ? 'sha256:' + createHash('sha256').update(indexBytes).digest('hex') : undefined;
  const log = [];
  const indexLog = [];
  const server = createServer((req, res) => {
    const isIdx = req.url === '/index';
    const buf = isIdx ? indexBytes : bytes;
    const tag = isIdx ? INDEX_ETAG : ETAG;
    if (!buf) { res.writeHead(404).end(); return; }
    if (req.method === 'HEAD') {
      res.writeHead(200, { ETag: tag, 'Content-Length': buf.length });
      res.end();
      return;
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
    if (req.headers['if-match'] !== tag || !range) { res.writeHead(412).end(); return; }
    const start = Number(range[1]), end = Math.min(Number(range[2]), buf.length - 1);
    (isIdx ? indexLog : log).push([start, end]);
    res.writeHead(206, { ETag: tag, 'Content-Range': `bytes ${start}-${end}/${buf.length}`, 'Content-Length': end - start + 1 });
    res.end(buf.subarray(start, end + 1));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const { outputFiles } = await build({ entryPoints: [`${ROOT}lib/record-lookup.ts`], bundle: true, platform: 'node', format: 'esm', write: false });
    // A unique suffix gives each call its own module instance, so every call starts with cold caches.
    const source = `${outputFiles[0].text}\n// ${randomUUID()}`;
    const { locateRecord } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    const base = `http://127.0.0.1:${server.address().port}`;
    const table = {
      id: tableId, rows: Number(metadata.num_rows), publicationIdentity: tableId,
      columns: declared ?? parquetSchema(metadata).children.map(node => ({ name: node.element.name, type: columnType(node) })),
      members: [{ url: `${base}/file`, rows: Number(metadata.num_rows), byteSize: bytes.length, sha256, etag: ETAG }],
      recordIdentity: { columns: identity, basis: 'declared_main_key', uniqueness: 'unknown' },
      ...(indexBytes ? {
        keyIndex: {
          url: `${base}/index`,
          byteSize: indexBytes.length,
          rows: Number(metadata.num_rows),
          sha256: indexSha256,
          etag: INDEX_ETAG,
          columns: identity,
        },
      } : {}),
    };
    const results = [];
    for (const key of keys) {
      log.length = 0;
      indexLog.length = 0;
      const started = performance.now();
      const result = await locateRecord(table, identity.map((column, i) => ({ column, value: key[i] })));
      const ms = Math.round(performance.now() - started);
      const dataBytes = log.reduce((n, [start, end]) => n + end - start + 1, 0);
      const idxBytes = indexLog.reduce((n, [start, end]) => n + end - start + 1, 0);
      results.push({
        key, status: result.status, positions: result.positions,
        requests: log.length + indexLog.length,
        bytes: dataBytes + idxBytes,
        ...(indexBytes ? { keyIndexRequests: indexLog.length, keyIndexBytes: idxBytes } : {}),
        ms, ...classify(log, regions),
      });
    }
    return results;
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  let indexFile, tableId = 'measure';
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--index') indexFile = args[++i];
    else if (args[i] === '--table') tableId = args[++i];
    else rest.push(args[i]);
  }
  const [file, identity, ...keys] = rest;
  if (!file || !identity || !keys.length) {
    console.error('usage: node scripts/measure-ordered-lookup.mjs [--index idx.parquet] [--table id] <file.parquet> <col[,col...]> <key[,key...]> [more keys...]');
    process.exit(2);
  }
  for (const result of await measureLookups({ file, indexFile, tableId, identity: identity.split(','), keys: keys.map(key => key.split(',')) })) {
    console.log(JSON.stringify(result));
  }
}
