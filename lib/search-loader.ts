import type { Dataset, Row } from './catalog';
import { readCongressTable, type Bill } from './congress-topics';
import {
  buildBillEntries,
  buildDirectoryEntries,
  directories,
  type DirectorySpec,
  type Entry,
  type SearchKind,
} from './entity-search';
import { readColumnBatches } from './reader';
import { subjectBinding } from './reader-binding';

export const MAX_DIRECTORY_ROWS = 100_000;

export type KindLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; entries: Entry[]; count: number }
  | { status: 'error'; message: string };

export type SearchStore = Record<SearchKind, KindLoadState>;

export function emptyStore(): SearchStore {
  return {
    members: { status: 'idle' },
    congress_bills: { status: 'idle' },
    committees: { status: 'idle' },
    scorecard_publishers: { status: 'idle' },
    fjc_judges: { status: 'idle' },
    lobbying_registrants: { status: 'idle' },
  };
}

type CacheEntry = { binding: string; promise: Promise<Entry[]> };
const cache = new Map<SearchKind, CacheEntry>();

export function clearSearchCache() {
  cache.clear();
}

function directoryBinding(table: Dataset): string {
  return JSON.stringify([subjectBinding(table), table.recordsAvailable ?? true, table.metadataState]);
}

export async function fetchDirectory(
  spec: DirectorySpec,
  table: Dataset,
  readBatches: typeof readColumnBatches = readColumnBatches,
): Promise<Entry[]> {
  if (table.recordsAvailable === false) {
    throw new Error(`The ${table.label} dataset is unavailable in this publication.`);
  }
  if (table.rows > MAX_DIRECTORY_ROWS) {
    throw new Error(`${table.label} (${table.rows.toLocaleString()} rows) exceeds the browser search limit.`);
  }
  const available = new Set(table.columns.map(column => column.name));
  const missing = spec.requiredColumns.filter(column => !available.has(column));
  if (missing.length) {
    throw new Error(`The ${table.label} schema is missing required fields (${missing.join(', ')}).`);
  }
  const columns = spec.columns.filter(column => available.has(column));
  const rows: Row[] = [];
  const limit = Math.max(table.rows, 1);
  const result = await readBatches(table, columns, limit, batch => {
    for (const row of batch) rows.push(row);
  });
  if (!result.complete) {
    throw new Error(`${table.label} returned an incomplete directory read.`);
  }
  return buildDirectoryEntries(spec, rows);
}

export function loadDirectoryEntries(
  spec: DirectorySpec,
  table: Dataset,
  readBatches: typeof readColumnBatches = readColumnBatches,
): Promise<Entry[]> {
  const binding = directoryBinding(table);
  const existing = cache.get(spec.id);
  if (existing && existing.binding === binding) return existing.promise;
  const promise = fetchDirectory(spec, table, readBatches).catch(error => {
    if (cache.get(spec.id)?.promise === promise) cache.delete(spec.id);
    throw error;
  });
  cache.set(spec.id, { binding, promise });
  return promise;
}

export function loadBillTitleEntries(
  readBills: () => Promise<Bill[]> = () => readCongressTable('legislative_subjects'),
): Promise<Entry[]> {
  const existing = cache.get('congress_bills');
  if (existing) return existing.promise;
  const promise = readBills()
    .then(buildBillEntries)
    .catch(error => {
      if (cache.get('congress_bills')?.promise === promise) cache.delete('congress_bills');
      throw error;
    });
  cache.set('congress_bills', { binding: 'congress-topic-index', promise });
  return promise;
}

export function directorySpecFor(id: SearchKind): DirectorySpec | undefined {
  return directories.find(d => d.id === id);
}
