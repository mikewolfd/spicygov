import { defaultColumns, isIncomingJoin, joinTarget, loadCollection, related, type Dataset, type Filter } from './catalog';
import { initial, makeHref } from './explorer-location';
import { validFilter, validateFilterValue } from './filter-values';
import type { HomeToolName } from './home-tools';
import { fetchJson } from './publication-evidence';
import type { ReadRequest, ReadResult } from './reader';
import { datasetRank, tableDescription, tableLimitation, tablePublisherNames, tableScope } from './source-browser';
import { parseSourceReview, sourceEntries, type SourceEntry } from './source-directory';

// Use the same publication for successive searches, file lists and record previews
// in this document. A failed or cancelled load can be retried.
let catalog: Awaited<ReturnType<typeof publishedData>> | undefined;
async function currentCatalog(signal: AbortSignal) {
  signal.throwIfAborted();
  if (!catalog) {
    const result = await publishedData(signal);
    catalog ??= result;
  }
  return catalog;
}

async function publishedData(signal: AbortSignal) {
  const [collection, review] = await Promise.all([
    loadCollection(signal),
    fetchJson('/source-inventory.v1.json', signal).then(parseSourceReview).catch(() => undefined),
  ]);
  signal.throwIfAborted();
  return {
    entries: sourceEntries(collection.tables, [], review),
    joins: collection.joins,
    metadata: collection.metadata.state,
    warnings: [...(collection.warnings ?? []), ...(!review ? ['Source notes are unavailable.'] : [])],
  };
}

function preview(request: ReadRequest, signal: AbortSignal): Promise<ReadResult> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./parquet.worker.ts', import.meta.url), { type: 'module' });
  let cancel: () => void;
  return new Promise<ReadResult>((resolve, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    worker.onerror = () => reject(new Error('The data reader failed to start.'));
    worker.onmessage = ({ data }) => {
      if (data.type === 'result') resolve(data);
      if (data.type === 'error') reject(new Error(data.message));
    };
    worker.postMessage(request);
  }).finally(() => {
    signal.removeEventListener('abort', cancel);
    worker.terminate();
  });
}

function describe(entry: SourceEntry, filters: Filter[] = []) {
  const { table, explorer } = entry;
  return {
    id: table.id, name: table.label, rows: table.rows, published: table.published,
    publishers: tablePublisherNames(entry), description: tableDescription(entry),
    source: new URL('/sources/?table=' + encodeURIComponent(table.id), location.origin).href,
    explorer: explorer ? new URL(makeHref({ ...initial, id: table.id, filters }), location.origin).href : null,
  };
}

function filtersFor(table: Dataset, input: unknown): Filter[] {
  if (!Array.isArray(input) || input.length > 8) throw new Error('Use up to eight exact filters.');
  return input.map(filter => {
    if (!validFilter(filter) || filter.value.length > 256 || Object.keys(filter).some(k => !['column', 'value'].includes(k))) {
      throw new Error('Supply a column and a string value for each filter.');
    }
    const field = table.columns.find(column => column.name === filter.column);
    if (!field) throw new Error('Unknown field. Use get_dataset for column names.');
    const check = validateFilterValue(filter.value, field.type);
    if (!check.ok) throw new Error(check.reason);
    return { column: filter.column, value: filter.value };
  });
}

export async function runHomeTool(name: HomeToolName, input: unknown, signal: AbortSignal,
  load = currentCatalog, read = preview) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Expected an object.');
  const allowed = name === 'search_datasets' ? ['query', 'page'] :
    name === 'get_dataset' ? ['table', 'page'] : ['table', 'filters'];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new Error('Unexpected parameter.');
  const { page = 1, query = '', table: id, filters = [] } = input as Record<string, unknown>;
  if (typeof query !== 'string' || query.length > 200) throw new Error('Use a search of up to 200 characters.');
  if (name !== 'search_datasets' && (typeof id !== 'string' || !id)) throw new Error('Provide a dataset ID.');
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) throw new Error('Invalid page.');
  const size = 10;
  const start = (page - 1) * size;
  const { entries, joins, ...status } = await load(signal);
  signal.throwIfAborted();
  if (name === 'search_datasets') {
    const matches = entries.map(entry => ({ entry, rank: datasetRank(query, entry) }))
      .filter(item => item.rank > 0)
      .sort((a, b) => b.rank - a.rank || Number(a.entry.table.rows === 0) - Number(b.entry.table.rows === 0));
    return {
      ...status, total: matches.length, page, nextPage: start + size < matches.length ? page + 1 : null,
      datasets: matches.slice(start, start + size).map(({ entry }) => describe(entry)),
    };
  }
  const entry = entries.find(item => item.table.id === id);
  if (!entry) throw new Error('Dataset unavailable. Use search_datasets for published IDs.');
  const { table } = entry;
  if (name === 'get_dataset') {
    const files = table.members;
    // Only offer direct field matches that preview_records can express. A
    // declared link describes how to look up records, not whether any exist.
    const connections = related(table.id, joins).flatMap(join => {
      const direction = isIncomingJoin(join, table.id) ? 'reverse' : 'forward';
      if (join.directions?.[direction]?.available === false || join.normalization || join.child_filter) return [];
      const target = joinTarget(join, table.id);
      const destination = entries.find(item => item.table.id === target.id);
      if (!entry.explorer || !destination?.explorer || target.remote.length > 8) return [];
      return [{
        table: target.id, name: destination.table.label,
        fields: target.local.map((field, index) => ({ field, targetField: target.remote[index] })),
        metadata: destination.table.metadataState,
      }];
    });
    return {
      ...status, ...describe(entry), scope: tableScope(entry), limitation: tableLimitation(entry),
      columns: table.columns.map(({ name, type }) => ({ name, type })),
      connections, tableMetadata: table.metadataState,
      totalFiles: files.length, page, nextPage: start + size < files.length ? page + 1 : null,
      files: files.slice(start, start + size),
    };
  }
  if (!entry.explorer) throw new Error('Download only. Use get_dataset for published files.');
  const exact = filtersFor(table, filters);
  const result = await read({ table, columns: defaultColumns(table), filters: exact, cursor: 0, limit: 5, maxScanRows: 10000 }, signal);
  const records = JSON.stringify(result.rows, (_, v) => typeof v === 'bigint' ? v.toString() : v);
  if (records.length > 64000) throw new Error('Preview too large. Use get_dataset for the explorer and downloads.');
  return { ...status, ...describe(entry, exact), filters: exact, complete: result.done, records: JSON.parse(records) };
}
