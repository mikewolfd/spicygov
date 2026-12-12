import {uniqueTables, type Collection, type Dataset, type Filter, type Row} from './catalog';
import {filterKey, matchesFilters} from './filter-values';
import {hash, loadObject, shape} from './prepared-objects';
import type {PreparedTableRecord} from './prepared-tables';
import {canonicalKey} from './profile-blocks';
import policy from './profile-index-fields.json' with {type:'json'};
import {profileForRow, profileRoute} from './profile-keys';
import {readParquetProfile} from './profile-parquet';
import {DATA_BASE, digest, object, size} from './publication-evidence';

type Columns = {keyEncoding?:number; key:string[][]; fields:string[][]};
type SourceFile = {url:string; byteSize:number; etag:string};
const tables: Record<string,Columns> = policy;
const publicDigest = (value: unknown): value is string => digest(value) && value.startsWith('sha256:');

// The catalog has already resolved any external member manifest. Confirm the
// exact ordered selection, including empty parts, before contacting a source.
function pinnedMembers(table: Dataset, source: Row) {
  const {members, artifactDigest, family, id, partitionColumns = []} = table;
  if (source.id !== id || source.family !== family || !/^[a-z][a-z0-9_-]*$/.test(family) ||
      !publicDigest(artifactDigest) || source.artifactDigest !== artifactDigest ||
      table.prefix !== 'generations/' + family + '/' + artifactDigest.slice(7) ||
      !size(source.rows) || source.rows !== table.rows || !size(source.bytes) || source.bytes !== table.bytes ||
      !Array.isArray(source.members) || !members.length || source.members.length !== members.length ||
      (table.memberCount !== undefined && table.memberCount !== members.length)) return;
  const base = DATA_BASE + '/' + table.prefix + '/' + id;
  const files: SourceFile[] = [];
  let rows = 0, bytes = 0;
  for (const [i, file] of members.entries()) {
    const part = source.members[i];
    if (!shape(part,['url','rows','byteSize','sha256','etag']) || part.url !== file.url ||
        !publicDigest(part.sha256) || part.sha256 !== file.sha256 ||
        !size(part.rows) || part.rows !== file.rows || !size(part.byteSize) || !part.byteSize ||
        part.byteSize !== file.byteSize || typeof part.etag !== 'string' || !/^"[!#-~]+"$/.test(part.etag) ||
        (file.etag !== undefined && file.etag !== part.etag) || (i && file.url <= members[i-1].url)) return;
    if (file.url === base + '.parquet') {
      if (partitionColumns.length || members.length !== 1) return;
    } else {
      const path = file.url.slice(base.length+1).split('/');
      if (!file.url.startsWith(base+'/') || path.length !== partitionColumns.length+1 ||
          !/^part-\d{6}\.parquet$/.test(path.at(-1)!) || !partitionColumns.every((name,j) =>
            path[j].startsWith(name+'=') && /^[a-z][a-z0-9_-]*=[a-zA-Z0-9_.-]+$/.test(path[j]) &&
            !/=\.{1,2}$/.test(path[j]))) return;
    }
    files.push({url:file.url, byteSize:file.byteSize, etag:part.etag});
    rows += part.rows;
    bytes += part.byteSize;
  }
  if (rows === table.rows && bytes === table.bytes) return files;
}

async function currentMembers(files: SourceFile[], signal: AbortSignal) {
  const limit = 8;
  for (let i = 0; i < files.length; i += limit) {
    signal.throwIfAborted();
    const checked = await Promise.allSettled(files.slice(i,i+limit).map(async file => {
      const response = await fetch(file.url, {method:'HEAD', cache:'no-store', redirect:'error', signal});
      return response.status === 200 && !response.redirected &&
        response.headers.get('etag') === file.etag &&
        response.headers.get('content-length') === String(file.byteSize);
    }));
    if (!checked.every(r => r.status === 'fulfilled' && r.value)) return false;
  }
  return true;
}

// Only convert an integer after the shared literal parser verifies its range.
// SQL null and an empty string remain distinct. Preserve timestamp precision.
function restore(value: string, type: string) {
  if (filterKey(value,type) === undefined) return;
  switch (type) {
    case 'BIGINT': return BigInt(value);
    case 'SMALLINT': case 'INTEGER': return Number(BigInt(value));
    case 'BOOLEAN': return value === 'true';
    case 'VARCHAR': case 'DATE': case 'TIMESTAMP WITH TIME ZONE': return value;
  }
}

function restoreRow({key,fields}: Columns, filters: Filter[], payload: Row) {
  if (!shape(payload,['v']) || !Array.isArray(payload.v) || payload.v.length !== fields.length) return;
  const row: Row = Object.fromEntries(key.map(([name,type],i) => [name,filters[i].isNull ? null : restore(filters[i].value,type)]));
  for (const [i,[name,type]] of fields.entries()) {
    const value = payload.v[i];
    if (value === null) row[name] = null;
    else {
      if (typeof value !== 'string' || value.length > 220) return;
      const typed = restore(value,type);
      if (typed === undefined || String(typed) !== value) return;
      row[name] = typed;
    }
  }
  return row;
}

/** Return only verified profile fields. Related records still use the catalog's live routes. */
export async function readProfileIndex(collection: Collection, table: Dataset, filters: Filter[],
  manifest: string, signal: AbortSignal): Promise<PreparedTableRecord | undefined> {
  try {
    if (signal.aborted || !hash(manifest) || !table.rows || !Object.hasOwn(tables,table.id) ||
        uniqueTables(collection.tables).get(table.id) !== table) return;
    const route = profileRoute(table,filters);
    const columns = tables[table.id];
    const all = [...columns.key,...columns.fields];
    if (route.kind !== 'profile' || columns.key.length !== route.filters.length ||
        !columns.key.every(([name],i) => name === route.filters[i].column) ||
        new Set(all.map(([name]) => name)).size !== all.length ||
        !all.every(([name,type]) => {
          const matches = table.columns.filter(c => c.name === name);
          return matches.length === 1 && matches[0].type === type;
        })) return;
    const key = canonicalKey(columns.key.map(([,type]) => type),route.filters.map(f => f.isNull ? null : f.value),table.id);
    if (!key) return;
    const root = await loadObject(manifest,signal,'prepared-tables');
    if (!shape(root,['version','tables']) || root.version !== 6 || !object(root.tables) ||
        !Object.entries(root.tables).every(([id,sha]) => Object.hasOwn(tables,id) && hash(sha))) return;
    const id = root.tables[table.id];
    if (!hash(id)) return;
    const source = await loadObject(id,signal,'prepared-tables');
    const encoding = columns.keyEncoding;
    if (!shape(source,['version','id','family','artifactDigest','rows','bytes','members','key','fields','root',
        ...(encoding === undefined ? [] : ['keyEncoding'])]) || source.keyEncoding !== encoding ||
        (encoding !== undefined && encoding !== 1) ||
        source.version !== 6 || !hash(source.root) ||
        JSON.stringify(source.key) !== JSON.stringify(columns.key) ||
        JSON.stringify(source.fields) !== JSON.stringify(columns.fields)) return;
    const files = pinnedMembers(table,source);
    if (!files) return;
    const payload = await readParquetProfile(table.id,source.root,key,'prepared-tables',signal,6);
    if (!payload) return;
    const row = restoreRow(columns,route.filters,payload);
    if (!row || !matchesFilters(row,route.filters,table.columns) || profileForRow(table,row).kind !== 'profile') return;
    if (await currentMembers(files,signal) && !signal.aborted) {
      const members = table.members.map((member,i) => ({...member,etag:files[i].etag}));
      return {row,counts:{},indexedSource:{...table,members}};
    }
  } catch {
    // Any refusal or changed version before a hit leaves the exact lookup in charge.
    return;
  }
}
