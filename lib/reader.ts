import {fecReadColumns, enrichFecRows} from './fec-compatibility';
import { matchesConnection, navigationColumns, validConnection, type Connection, type Navigation } from './navigation';
import { matchesFilters, parquetFilter, validFilter } from './filter-values';
import { exactParsers } from './exact-parquet';
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects, parquetScan, rowIndex, type FileMetaData } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { ensureTableMembers, type Dataset, type Filter, type Member, type Row } from "./catalog";
import { footerOrderedBy } from './identity-order';
import { compareEntries, retainEntry, sortEntryBytes, sortModeFor, sortValue, type RecordSort, type SortEntry } from "./record-sort";
import { checkMemberCounts, subjectBinding, versionBound } from './reader-binding';
export type ReadRequest = {
  table: Dataset;
  columns: string[];
  filters: Filter[];
  cursor: number;
  limit?: number;
  /** Candidate rows for supported scalar filters; physical rows otherwise, not decoded bytes. */
  maxScanRows?: number;
  sort?: RecordSort;
  connection?: Connection;
  navigation?: Navigation;
};
export type ReadResult = { rows: Row[]; positions: number[]; cursor: number; done: boolean };

/** Offline audit projection: one footer per pinned member, bounded batches. */
export async function readColumnBatches(table: Dataset, columns: string[], maxRows: number, onBatch: (rows: Row[]) => void | Promise<void>, startRow = 0): Promise<{rows: number; complete: boolean}> {
  if (!table.members.length && table.memberManifest) table = await ensureTableMembers(table);
  checkMemberCounts(table);
  if (table.recordsAvailable === false || columns.some(name => !table.columns.some(column => column.name === name))) throw new Error('Audit fields are unavailable in this publication.');
  if (!Number.isSafeInteger(maxRows) || maxRows < 1) throw new Error('Invalid audit row limit.');
  if (!Number.isSafeInteger(startRow) || startRow < 0 || startRow > table.rows) throw new Error('Invalid audit continuation.');
  let rows = 0, offset = 0;
  for (const member of table.members) {
    // A completed projection still checks declared-empty trailing members.
    if (rows >= maxRows && startRow + rows < table.rows) break;
    const memberStart = Math.max(0, startRow - offset);
    offset += member.rows;
    if (member.rows && memberStart >= member.rows) continue;
    const file = await remoteFile(member);
    const metadata = await memberFooter(member, file);
    if (Number(metadata.num_rows) !== member.rows) throw new Error('The Parquet footer differs from the published row count.');
    if (!member.rows) { await file.confirm(); continue; }
    for (let start = memberStart; start < member.rows && rows < maxRows;) {
      const end = Math.min(member.rows, start + 50000, start + maxRows - rows);
      const batch = await parquetReadObjects({parsers:exactParsers,file, metadata, compressors, columns:fecReadColumns(table,columns), rowStart:start, rowEnd:end, useOffsetIndex:true, usePageIndex:true});
      if (batch.length !== end - start) throw new Error('The audit projection returned an incomplete batch.');
      await onBatch(enrichFecRows(table,batch));
      rows += batch.length; start = end;
    }
  }
  return {rows, complete:startRow + rows === table.rows};
}

export const FILE_IDENTITY_CHANGED_MESSAGE =
  'This published file changed or its identity could not be checked. Reload the catalog before reading records.';

export function requiresCatalogReload(errorMessage: string | null | undefined): boolean {
  if (!errorMessage) return false;
  return (
    errorMessage.includes(FILE_IDENTITY_CHANGED_MESSAGE) ||
    errorMessage.includes('Reload the catalog')
  );
}

type SliceRequest = {
  start: number;
  end: number;
  resolve: (buffer: ArrayBuffer) => void;
  reject: (error: unknown) => void;
};
type CachedSpan = { start: number; end: number; buffer: ArrayBuffer };

const SLICE_CACHE_MAX = 16 * 1024 * 1024;
const COALESCE_GAP = 32 * 1024;
const COALESCE_MAX = 2 * 1024 * 1024;
const DEFAULT_FOOTER_FETCH_BYTES = 256 * 1024;
/** Serialized footer bytes. A parsed footer measured ~8.5x its serialized size (193 KB -> 1.6 MiB heap). */
const FOOTER_CACHE_BYTES = 8 * 1024 * 1024;
const FOOTER_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const FOOTER_CACHE_ENTRIES = 128;

const footers = new Map<string, { metadata: FileMetaData; bytes: number }>();
let footerBytes = 0;

export type MemberFile = Awaited<ReturnType<typeof remoteFile>>;

export async function remoteFile(member: Member, signal?: AbortSignal) {
  const expectedEtag = member.etag?.replace(/^"|"$/g, '');
  const remote = await asyncBufferFromUrl({ url: member.url, byteLength: member.byteSize,
    ...(expectedEtag ? {requestInit: {cache: 'no-store' as RequestCache, headers: {'If-Match': `"${expectedEtag}"`}}, fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetch(input, signal ? {...init, signal} : init);
      const received = response.headers.get('etag')?.replace(/^"|"$/g, '');
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
      const requested = /^bytes=(\d+)-(\d*)$/.exec(new Headers(init?.headers).get('range') ?? '');
      if (response.status !== 206 || received !== expectedEtag || !range || !requested || Number(range[3]) !== member.byteSize
          || Number(range[1]) !== Number(requested[1]) || Number(range[2]) !== (requested[2] ? Number(requested[2]) : member.byteSize - 1)) {
        await response.body?.cancel();
        throw new Error(FILE_IDENTITY_CHANGED_MESSAGE);
      }
      return response;
    }} : {}),
  });
  const cache: CachedSpan[] = [];
  let cacheBytes = 0;
  let contacted = false;
  let pending: SliceRequest[] = [];
  let scheduled = false;

  function findCached(start: number, end: number): ArrayBuffer | undefined {
    for (let i = cache.length - 1; i >= 0; i--) {
      const span = cache[i];
      if (span.start <= start && span.end >= end) {
        return start === span.start && end === span.end
          ? span.buffer
          : span.buffer.slice(start - span.start, end - span.start);
      }
    }
    return undefined;
  }

  function remember(start: number, end: number, buffer: ArrayBuffer) {
    if (buffer.byteLength > SLICE_CACHE_MAX) return;
    while (cacheBytes + buffer.byteLength > SLICE_CACHE_MAX && cache.length) {
      cacheBytes -= cache.shift()!.buffer.byteLength;
    }
    cache.push({ start, end, buffer });
    cacheBytes += buffer.byteLength;
  }

  async function fetchSpan(group: SliceRequest[]) {
    const start = group[0].start;
    let end = group[0].end;
    for (let i = 1; i < group.length; i++) if (group[i].end > end) end = group[i].end;
    try {
      const buffer = await remote.slice(start, end);
      if (buffer.byteLength !== end - start) throw new Error('The published byte range is incomplete.');
      contacted = true;
      remember(start, end, buffer);
      for (const req of group) {
        req.resolve(
          req.start === start && req.end === end
            ? buffer
            : buffer.slice(req.start - start, req.end - start),
        );
      }
    } catch (error) {
      for (const req of group) req.reject(error);
    }
  }

  function flush() {
    const batch = pending;
    pending = [];
    scheduled = false;
    if (!batch.length) return;
    // Isolate one-byte version renewals and coalesce concurrent column/index ranges within the same microtask.
    const isolated: SliceRequest[] = [];
    const regular: SliceRequest[] = [];
    for (const req of batch) {
      const hit = findCached(req.start, req.end);
      if (hit) { req.resolve(hit); continue; }
      if (req.start === 0 && req.end === 1) isolated.push(req);
      else regular.push(req);
    }
    for (const req of isolated) void fetchSpan([req]);
    if (!regular.length) return;
    regular.sort((a, b) => a.start - b.start || a.end - b.end);
    const groups: SliceRequest[][] = [];
    let current = [regular[0]];
    let groupStart = regular[0].start;
    let groupEnd = regular[0].end;
    for (let i = 1; i < regular.length; i++) {
      const req = regular[i];
      const nextEnd = Math.max(groupEnd, req.end);
      if (req.start - groupEnd <= COALESCE_GAP && nextEnd - groupStart <= COALESCE_MAX) {
        current.push(req);
        groupEnd = nextEnd;
      } else {
        groups.push(current);
        current = [req];
        groupStart = req.start;
        groupEnd = req.end;
      }
    }
    groups.push(current);
    for (const group of groups) void fetchSpan(group);
  }

  function slice(start: number, end = member.byteSize): Promise<ArrayBuffer> {
    const hit = findCached(start, end);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      pending.push({ start, end, resolve, reject });
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(flush);
      }
    });
  }

  /** A cached footer has not contacted the server. One checked byte proves this version is still served. */
  async function confirm() {
    if (!contacted) await slice(0, 1);
  }

  return { byteLength: remote.byteLength, slice, confirm };
}

/** Parsed footer of one pinned member version. Only a strong ETag names a version. A hit makes no
 *  request: a caller that finishes with a member without reading a data range must `confirm()` it. */
export async function memberFooter(
  member: Member,
  file: MemberFile,
  initialFetchSize = DEFAULT_FOOTER_FETCH_BYTES,
): Promise<FileMetaData> {
  const etag = member.etag?.replace(/^"|"$/g, '');
  const key = etag && !member.etag!.startsWith('W/') ? JSON.stringify([member.url, etag, member.byteSize]) : undefined;
  const hit = key ? footers.get(key) : undefined;
  if (hit) {
    footers.delete(key!);
    footers.set(key!, hit);
    return hit.metadata;
  }
  const metadata = await parquetMetadataAsync(file, { parsers: exactParsers, initialFetchSize });
  const bytes = Number(metadata.metadata_length) || 0;
  if (key && bytes <= FOOTER_MAX_ENTRY_BYTES && bytes <= FOOTER_CACHE_BYTES) {
    while (footers.size && (footers.size >= FOOTER_CACHE_ENTRIES || footerBytes + bytes > FOOTER_CACHE_BYTES)) {
      const oldest = footers.keys().next().value!;
      footerBytes -= footers.get(oldest)!.bytes;
      footers.delete(oldest);
    }
    footers.set(key, { metadata, bytes });
    footerBytes += bytes;
  }
  return metadata;
}

/** Whether every non-empty member's footer shows rows ordered or disjointly grouped by `identity`. */
export async function identityOrdered(table: Dataset, identity: string[]): Promise<boolean> {
  checkMemberCounts(table);
  let proven = false;
  for (const member of table.members) {
    if (!member.rows) continue;
    const metadata = await memberFooter(member, await remoteFile(member));
    if (Number(metadata.num_rows) !== member.rows) throw new Error('The Parquet footer differs from the published row count.');
    if (!footerOrderedBy(metadata, identity)) return false;
    proven = true;
  }
  return proven;
}

/** Footer-only candidate row count for an exact lookup filter across all non-empty members. */
export async function plannedCandidateRows(table: Dataset, filters: Filter[]): Promise<number> {
  checkMemberCounts(table);
  const filter = table.fecCompatibility ? undefined : parquetFilter(filters, table.columns);
  if (!filter) return table.rows;
  const readColumns = fecReadColumns(table, [...new Set(filters.map(f => f.column))]);
  let candidates = 0;
  for (const member of table.members) {
    if (!member.rows) continue;
    const file = await remoteFile(member);
    const metadata = await memberFooter(member, file);
    if (Number(metadata.num_rows) !== member.rows) throw new Error('The Parquet footer differs from the published row count.');
    const { ranges } = await parquetScan({
      file,
      metadata,
      parsers: exactParsers,
      columns: readColumns,
      pruningFilter: filter,
      rowStart: 0,
      usePageIndex: false,
      useBloomFilters: false,
    });
    for (const range of ranges) candidates += range.rowEnd - range.rowStart;
  }
  return candidates;
}

/** Renew the complete population, including members absent from a cached page. */
export async function renewTableVersion(table: Dataset, signal?: AbortSignal): Promise<void> {
  if (!table.members.length && table.memberManifest) table = await ensureTableMembers(table, signal);
  if (!versionBound(table)) throw new Error('This publication has no checked file version for cached records.');
  for (const member of table.members) {
    signal?.throwIfAborted();
    const file = await remoteFile(member, signal);
    await file.slice(0, 1);
    if (!member.rows) {
      const metadata = await memberFooter(member, file);
      if (Number(metadata.num_rows) !== 0) throw new Error('The Parquet footer differs from the published row count.');
    }
  }
}

const SORT_ROWS = 100000, SORT_BYTES = 32 * 1024 * 1024;
type SortedCache = { binding: string; entries: SortEntry[]; startCursor: number; remaining: number; complete: boolean };
let sortedCache: SortedCache | undefined;

async function readSortedPage(request: ReadRequest & { sort: RecordSort; limit: number }, onProgress: (n: number) => void): Promise<ReadResult> {
  const { table, columns, filters, cursor, sort, limit, connection, navigation } = request;
  if (cursor > table.rows || !['asc', 'desc'].includes(sort.direction)) throw new Error('Invalid sort or record position.');
  if (limit > 1000) throw new Error('Sorted pages are limited to 1,000 records.');
  const mode = sortModeFor(table.id, sort.column, table.columns.find(c => c.name === sort.column)?.type);
  const entryFor = (row: Row, position: number): SortEntry => ({ value: sortValue(row[sort.column], mode), position });
  async function readBoundary(): Promise<SortEntry> {
    const page = await readPage({ table, columns: [sort.column], filters: [], cursor: cursor - 1, limit: 1 });
    if (page.positions[0] !== cursor - 1) throw new Error('The sorted page boundary is no longer available.');
    return entryFor(page.rows[0], cursor - 1);
  }
  const binding = JSON.stringify([subjectBinding(table), filters, sort, connection, navigation]);
  const prior = sortedCache;
  sortedCache = undefined;
  let heap: SortEntry[] = [], remaining = 0, reused = false;
  if (prior?.binding === binding && versionBound(table)) {
    let start = cursor === prior.startCursor ? 0 : prior.entries.findIndex(e => e.position === cursor - 1) + 1;
    // A physical cursor absent from a complete filtered population still has a value boundary.
    if (cursor !== prior.startCursor && start === 0 && prior.complete && cursor) {
      const boundary = await readBoundary();
      start = prior.entries.findIndex(e => compareEntries(e, boundary, sort) > 0);
      if (start < 0) start = prior.entries.length;
    } else if (cursor !== prior.startCursor && start === 0) start = -1;
    if (start >= 0 && (prior.entries.length - start >= limit || prior.remaining === prior.entries.length)) {
      await renewTableVersion(table);
      heap = prior.entries.slice(start, start + limit);
      remaining = prior.remaining - start;
      sortedCache = prior;
      reused = true;
      onProgress(table.rows);
    }
  }
  const boundary = !reused && cursor ? await readBoundary() : undefined;
  let offset = 0;
  const scanColumns = [...new Set([sort.column, ...filters.map(f => f.column), ...(navigation ? navigationColumns(navigation) : [])])];
  let all: SortEntry[] | undefined = !reused && versionBound(table) && table.rows <= SORT_ROWS ? [] : undefined;
  let window: SortEntry[] | undefined = !reused && versionBound(table) && !all ? [] : undefined;
  let allBytes = 0, windowBytes = 0;
  const windowLimit = Math.min(limit * 8, 8000);
  if (!reused) for (const member of table.members) {
    const file = await remoteFile(member);
    const metadata = await memberFooter(member, file);
    if (Number(metadata.num_rows) !== member.rows) throw new Error('The Parquet footer differs from the published row count.');
    if (!member.rows) { await file.confirm(); continue; }
    for (let start = 0; start < member.rows; start += 50000) {
      const end = Math.min(member.rows, start + 50000);
      const rows = await parquetReadObjects({parsers:exactParsers, file, metadata, compressors, columns: fecReadColumns(table,scanColumns), rowStart: start, rowEnd: end, includeRowIndex: true, useOffsetIndex: true, usePageIndex: true });
      if (rows.length !== end - start) throw new Error('The sort projection returned an incomplete batch.');
      for (const row of enrichFecRows(table,rows)) {
        if (!matchesFilters(row, filters, table.columns) || connection && navigation && !matchesConnection(row, navigation, connection)) continue;
        const entry = entryFor(row, offset + row[rowIndex]!);
        if (boundary && compareEntries(entry, boundary, sort) <= 0) continue;
        remaining++;
        retainEntry(heap, entry, limit, sort);
        if (all) {
          allBytes += sortEntryBytes(entry);
          if (allBytes <= SORT_BYTES) all.push(entry);
          else all = undefined;
        }
        if (window) {
          if (window.length < windowLimit) windowBytes += sortEntryBytes(entry);
          else if (compareEntries(entry, window[0], sort) < 0) windowBytes += sortEntryBytes(entry) - sortEntryBytes(window[0]);
          if (windowBytes > SORT_BYTES) window = undefined;
          else retainEntry(window, entry, windowLimit, sort);
        }
      }
      onProgress(offset + end);
    }
    offset += member.rows;
  }
  heap.sort((a, b) => compareEntries(a, b, sort));
  const admitted = all ?? window;
  if (!reused && admitted) {
    admitted.sort((a, b) => compareEntries(a, b, sort));
    await renewTableVersion(table);
    sortedCache = { binding, entries: admitted, startCursor: cursor, remaining, complete: cursor === 0 && !!all };
  }
  // Read full visible fields only for the selected records, preserving their identities.
  const selected = [...heap].sort((a, b) => a.position - b.position);
  const records = new Map<number, Row>();
  offset = 0;
  for (const member of table.members) {
    const positions = selected.filter(entry => entry.position >= offset && entry.position < offset + member.rows).map(entry => entry.position - offset);
    if (positions.length) {
      const file = await remoteFile(member);
      const metadata = await memberFooter(member, file);
      for (let i = 0; i < positions.length;) {
        const start = positions[i];
        let end = start + 1;
        while (++i < positions.length && positions[i] === end) end++;
        const rows = await parquetReadObjects({parsers:exactParsers, file, metadata, compressors, columns: fecReadColumns(table,columns), rowStart: start, rowEnd: end, includeRowIndex: true, useOffsetIndex: true, usePageIndex: true });
        for (const row of enrichFecRows(table,rows)) records.set(offset + row[rowIndex]!, row);
      }
    }
    offset += member.rows;
  }
  if (records.size !== heap.length) throw new Error('Some sorted records could not be read. Retry this dataset.');
  return { rows: heap.map(entry => records.get(entry.position)!), positions: heap.map(entry => entry.position), cursor: heap.length ? heap.at(-1)!.position + 1 : cursor, done: remaining <= limit };
}
export async function readPage(
  { table, columns, filters, cursor, limit = 40, sort, connection, navigation, maxScanRows = connection ? 250000 : undefined }: ReadRequest,
  onProgress: (n: number) => void = () => {},
): Promise<ReadResult> {
  if (table.recordsAvailable === false) throw new Error('Records are paused until the physical fields match this data release. Reload the catalog to try again.');
  if (!table.members.length && table.memberManifest) table = await ensureTableMembers(table);
  checkMemberCounts(table);
  if (!Number.isSafeInteger(cursor) || cursor < 0)
    throw new Error("Invalid record position.");
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid page size.');
  if (maxScanRows !== undefined && (!Number.isSafeInteger(maxScanRows) || maxScanRows < 1)) throw new Error('Invalid scan size.');
  if (
    columns.some((n) => !table.columns.some((c) => c.name === n)) ||
    filters.some((f) => !table.columns.some((c) => c.name === f.column)) ||
    (sort && !table.columns.some((c) => c.name === sort.column))
  )
    throw new Error("Unknown field in this dataset.");
  if (!filters.every(validFilter)) throw new Error('Invalid filter values.');
  if(filters.some(f=>table.columns.find(c=>c.name===f.column)?.type.startsWith('DECIMAL')))throw new Error('Exact decimal filtering is unavailable in this reader. Decimal values cannot safely use a rounded numeric match.');
  if (connection && (!validConnection(connection) || !navigation || navigation.id !== connection.id || navigation.source !== table.id || !navigation.targets[connection.target] || navigation.targets[connection.target].columns.length !== connection.values.length)) throw new Error('This source connection is unavailable. Reload the catalog.');
  const connectionColumns = navigation ? navigationColumns(connection?{...navigation,targets:[navigation.targets[connection.target]]}:navigation) : [];
  if (connection && connectionColumns.some(c => !table.columns.some(x=>x.name===c))) {
    throw new Error('The main source fields for this connection are not published. Receipts remain available as evidence.');
  }
  if (sort) {
    if (maxScanRows !== undefined && table.rows > maxScanRows)
      throw new Error('Sorting requires checking every source row. This related-record search is bounded; clear sorting to continue checking it in batches.');
    return readSortedPage({ table, columns, filters, cursor, limit, sort, connection, navigation }, onProgress);
  }
  let offset = 0,
    position = cursor;
  let remaining = maxScanRows ?? Infinity;
  const results: Row[] = [],
    positions: number[] = [];
  const filter = connection || table.fecCompatibility ? undefined : parquetFilter(filters,table.columns);
  const readColumns = fecReadColumns(table,[...new Set([...columns, ...filters.map(f=>f.column), ...connectionColumns])]);
  const planCandidates = filter && maxScanRows !== undefined;
  scan: for (const member of table.members) {
    if (!member.rows) {
      const file = await remoteFile(member);
      const metadata = await memberFooter(member, file);
      if (Number(metadata.num_rows) !== 0) throw new Error('The Parquet footer differs from the published row count.');
      await file.confirm();
      continue;
    }
    if (offset + member.rows <= position) {
      offset += member.rows;
      continue;
    }
    const file = await remoteFile(member);
    const metadata = await memberFooter(member, file);
    if (Number(metadata.num_rows) !== member.rows) throw new Error('The Parquet footer differs from the published row count.');
    const start = Math.max(0, position - offset);
    // Footer-only planning uses the reader's existing conservative pruning.
    // Missing statistics remain candidates; no index fetch or value decode is needed.
    const ranges = planCandidates
      ? (await parquetScan({file, metadata, parsers:exactParsers, columns:readColumns,
          pruningFilter:filter, rowStart:start, usePageIndex:false, useBloomFilters:false})).ranges
      : [{rowStart:start, rowEnd:member.rows}];
    let read = false;
    for (const range of ranges) {
      let local = range.rowStart;
      position = offset + local;
      while (local < range.rowEnd) {
        if (remaining === 0) {
          if (!read) await file.confirm();
          break scan;
        }
        const end = Math.min(
          range.rowEnd,
          local + remaining,
          local + (filters.length || connection ? 50000 : limit - results.length),
        );
        const rows = await parquetReadObjects({parsers:exactParsers,
          file,
          metadata,
          compressors,
          columns: readColumns,
          rowStart: local,
          rowEnd: end,
          filter,
          includeRowIndex: true,
          useOffsetIndex: true,
          usePageIndex: true,
        });
        read = true;
        let last = end;
        for (const row of enrichFecRows(table,rows)) {
          if (
            matchesFilters(row, filters, table.columns) && (!connection || matchesConnection(row, navigation!, connection))
          ) {
            results.push(row);
            positions.push(offset + row[rowIndex]!);
            if (results.length === limit) {
              last = row[rowIndex]! + 1;
              break;
            }
          }
        }
        remaining -= last - local;
        local = last;
        position = offset + local;
        onProgress(position);
        if (results.length === limit && position < table.rows) break scan;
        if (!planCandidates && remaining === 0 && position < table.rows) break scan;
      }
    }
    if (!read) await file.confirm();
    offset += member.rows;
    position = offset;
    onProgress(position);
  }
  return {
    rows: results,
    positions,
    cursor: position,
    done: position >= table.rows,
  };
}
