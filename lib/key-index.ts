import { parquetReadObjects, parquetScan, type FileMetaData } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { DATA_BASE, type Dataset, type Filter, type KeyIndexRef, type Member } from './catalog';
import { exactParsers } from './exact-parquet';
import { matchesFilters, parquetFilter } from './filter-values';
import { footerOrderedBy } from './identity-order';
import { FILE_IDENTITY_CHANGED_MESSAGE, memberFooter, remoteFile } from './reader';

export const KEY_INDEX_FOOTER_KEY = 'spicy_regs.key_index.v1';
const KEY_INDEX_FOOTER_FETCH = 64 * 1024;
const KEY_INDEX_CANDIDATE_MAX = 131072;
const KEY_INDEX_ROW_POS = '__row_pos';
const SAFE_INDEX_PATH = /^key-indexes\/v1\/[a-f0-9]{64}\.parquet$/;
const SHA256_DIGEST = /^sha256:[a-f0-9]{64}$/;

type KeyIndexMemberBinding = {
  sha256: string;
  rows: number;
  byteSize: number;
};

type KeyIndexManifestEntry = {
  key: string;
  sha256: string;
  byteSize: number;
  rows: number;
  identity: string[];
  members: KeyIndexMemberBinding[];
};

type KeyIndexManifest = {
  tables: Record<string, KeyIndexManifestEntry>;
};

let manifestPromise: Promise<KeyIndexManifest | null> | undefined;
let manifestBase = '';
const pinnedIndexEtags = new Map<string, string>();

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function validMemberBindings(raw: unknown): raw is KeyIndexMemberBinding[] {
  return Array.isArray(raw) && raw.length > 0 && raw.every(
    item => isObject(item)
      && typeof item.sha256 === 'string' && SHA256_DIGEST.test(item.sha256)
      && typeof item.rows === 'number' && Number.isSafeInteger(item.rows) && item.rows >= 0
      && typeof item.byteSize === 'number' && Number.isSafeInteger(item.byteSize) && item.byteSize > 0,
  );
}

function membersMatchBindings(members: readonly Member[], bindings: readonly KeyIndexMemberBinding[]): boolean {
  if (members.length !== bindings.length) return false;
  for (let i = 0; i < members.length; i++) {
    const member = members[i], binding = bindings[i];
    if (member.rows !== binding.rows || member.byteSize !== binding.byteSize) return false;
    if (member.sha256 !== undefined && member.sha256 !== binding.sha256) return false;
  }
  return true;
}

function parseManifest(raw: unknown): KeyIndexManifest | null {
  if (!isObject(raw) || raw.format !== 'spicy-regs-key-indexes' || raw.version !== 1 || !isObject(raw.tables)) {
    return null;
  }
  const tables: Record<string, KeyIndexManifestEntry> = {};
  for (const [id, entry] of Object.entries(raw.tables)) {
    if (
      !isObject(entry)
      || typeof entry.key !== 'string' || !SAFE_INDEX_PATH.test(entry.key)
      || typeof entry.sha256 !== 'string' || !SHA256_DIGEST.test(entry.sha256)
      || typeof entry.byteSize !== 'number' || !Number.isSafeInteger(entry.byteSize) || entry.byteSize <= 0
      || typeof entry.rows !== 'number' || !Number.isSafeInteger(entry.rows) || entry.rows <= 0
      || !Array.isArray(entry.identity) || !entry.identity.length || !entry.identity.every(c => typeof c === 'string')
      || !validMemberBindings(entry.members)
    ) continue;
    tables[id] = {
      key: entry.key,
      sha256: entry.sha256,
      byteSize: entry.byteSize,
      rows: entry.rows,
      identity: entry.identity as string[],
      members: entry.members,
    };
  }
  return { tables };
}

async function loadKeyIndexManifest(dataBase = DATA_BASE): Promise<KeyIndexManifest | null> {
  if (manifestBase !== dataBase) {
    manifestBase = dataBase;
    manifestPromise = undefined;
  }
  if (!manifestPromise) {
    manifestPromise = fetch(`${dataBase}/key-indexes.v1.json`, { cache: 'no-store' })
      .then(async response => (response.ok ? parseManifest(await response.json()) : null))
      .catch(() => null);
  }
  return manifestPromise;
}

/** Resolve a verified KeyIndexRef for `table` if explicitly attached or published in key-indexes.v1.json. */
export async function resolveKeyIndex(table: Dataset): Promise<KeyIndexRef | undefined> {
  const identity = table.recordIdentity?.columns;
  if (!identity?.length || !table.rows || !table.members.length) return undefined;
  if (table.keyIndex) {
    const ref = table.keyIndex;
    if (ref.rows === table.rows && ref.byteSize > 0 && sameStrings(ref.columns, identity)) return ref;
    return undefined;
  }
  if (!table.members.every(m => m.url.startsWith(`${DATA_BASE}/`) && typeof m.sha256 === 'string')) {
    return undefined;
  }
  const manifest = await loadKeyIndexManifest(DATA_BASE);
  const entry = manifest?.tables[table.id];
  if (!entry || entry.rows !== table.rows || !sameStrings(entry.identity, identity)) return undefined;
  if (!membersMatchBindings(table.members, entry.members)) return undefined;
  return {
    url: `${DATA_BASE}/${entry.key}`,
    byteSize: entry.byteSize,
    rows: entry.rows,
    sha256: entry.sha256,
    columns: entry.identity,
  };
}

function verifyIndexFooter(metadata: FileMetaData, table: Dataset, identity: string[]): boolean {
  if (Number(metadata.num_rows) !== table.rows) return false;
  if (!footerOrderedBy(metadata, identity)) return false;
  const kv = metadata.key_value_metadata?.find(entry => entry.key === KEY_INDEX_FOOTER_KEY)?.value;
  if (!kv) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(kv);
  } catch {
    return false;
  }
  if (
    !isObject(parsed)
    || parsed.version !== 1
    || parsed.table !== table.id
    || parsed.rows !== table.rows
    || !Array.isArray(parsed.identity) || !sameStrings(parsed.identity as string[], identity)
    || !validMemberBindings(parsed.members)
  ) return false;
  if (!membersMatchBindings(table.members, parsed.members)) return false;
  return true;
}

async function pinIndexMember(ref: KeyIndexRef): Promise<Member | undefined> {
  if (ref.etag && !ref.etag.startsWith('W/')) {
    return { url: ref.url, rows: ref.rows, byteSize: ref.byteSize, sha256: ref.sha256, etag: ref.etag };
  }
  const cacheKey = `${ref.url}#${ref.sha256}`;
  const cached = pinnedIndexEtags.get(cacheKey);
  if (cached) {
    return { url: ref.url, rows: ref.rows, byteSize: ref.byteSize, sha256: ref.sha256, etag: cached };
  }
  const response = await fetch(ref.url, { method: 'HEAD', cache: 'no-store' });
  const etag = response.headers.get('etag');
  if (!response.ok || !etag || etag.startsWith('W/') || Number(response.headers.get('content-length')) !== ref.byteSize) {
    return undefined;
  }
  pinnedIndexEtags.set(cacheKey, etag);
  return { url: ref.url, rows: ref.rows, byteSize: ref.byteSize, sha256: ref.sha256, etag };
}

function toSafePosition(raw: unknown, maxRows: number): number | undefined {
  const n = typeof raw === 'bigint' ? Number(raw) : typeof raw === 'number' ? raw : NaN;
  if (!Number.isSafeInteger(n) || n < 0 || n >= maxRows) return undefined;
  return n;
}

/**
 * Look up exact global row position(s) for `filters` using a published sorted key-locator Parquet index.
 * Returns `{ positions }` (0 = missing, 1 = unique hit, 2+ = ambiguous) when verified, or `undefined`
 * so the caller transparently falls back to direct table lookup.
 */
export async function lookupKeyIndex(
  table: Dataset,
  filters: Filter[],
): Promise<{ positions: number[] } | undefined> {
  const identity = table.recordIdentity?.columns;
  if (!identity?.length || !table.rows || table.fecCompatibility) return undefined;
  const pruning = parquetFilter(filters, table.columns);
  const clauses = (pruning as { $and?: unknown[] } | undefined)?.$and;
  if (!pruning || clauses?.length !== identity.length) return undefined;
  const ref = await resolveKeyIndex(table);
  if (!ref) return undefined;

  try {
    const idxMember = await pinIndexMember(ref);
    if (!idxMember) return undefined;
    const idxFile = await remoteFile(idxMember);
    const metadata = await memberFooter(idxMember, idxFile, KEY_INDEX_FOOTER_FETCH);
    if (!verifyIndexFooter(metadata, table, identity)) return undefined;

    const readColumns = [...identity, KEY_INDEX_ROW_POS];
    const { ranges } = await parquetScan({
      file: idxFile,
      metadata,
      parsers: exactParsers,
      columns: readColumns,
      pruningFilter: pruning,
      rowStart: 0,
      usePageIndex: false,
      useBloomFilters: false,
    });
    let candidateRows = 0;
    for (const range of ranges) candidateRows += range.rowEnd - range.rowStart;
    if (candidateRows > KEY_INDEX_CANDIDATE_MAX) return undefined;

    const positions: number[] = [];
    let read = false;
    for (const range of ranges) {
      const rows = await parquetReadObjects({
        parsers: exactParsers,
        file: idxFile,
        metadata,
        compressors,
        columns: readColumns,
        rowStart: range.rowStart,
        rowEnd: range.rowEnd,
        filter: pruning,
        useOffsetIndex: true,
        usePageIndex: true,
      });
      read = true;
      for (const row of rows) {
        if (!matchesFilters(row, filters, table.columns)) continue;
        const pos = toSafePosition(row[KEY_INDEX_ROW_POS], table.rows);
        if (pos === undefined) return undefined;
        if (!positions.includes(pos)) positions.push(pos);
        if (positions.length >= 2) return { positions };
      }
    }
    if (!read) await idxFile.confirm();
    return { positions };
  } catch (error) {
    // A changed index ETag is treated as stale (fall back seamlessly unless target also changed);
    // evict the pinned ETag so the next lookup can re-check or fall back cleanly.
    if (error instanceof Error && error.message === FILE_IDENTITY_CHANGED_MESSAGE) {
      pinnedIndexEtags.delete(`${ref.url}#${ref.sha256}`);
    }
    return undefined;
  }
}

/** Test hook to clear session-cached manifest and index ETag state. */
export function resetKeyIndexCache() {
  manifestPromise = undefined;
  manifestBase = '';
  pinnedIndexEtags.clear();
}
