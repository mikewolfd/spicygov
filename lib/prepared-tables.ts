import type { Collection, Dataset, Filter, Row } from './catalog';
import { filterKey, matchesFilters } from './filter-values';
import { current, hash, loadBytes, loadObject, pinned, PublicationChanged, sha256, shape } from './prepared-objects';
import { canonicalKey, readProfileBlock } from './profile-blocks';
import { profileForRow, profileRoute, type ProfileRoute } from './profile-keys';
import policy from './profile-table-policy.json' with { type: 'json' };
import type { ProfileSection } from './profile-types';
import { DATA_BASE, object, size } from './publication-evidence';

export type PreparedTableRecord = {row: Row; counts: Record<string,number>; indexedSource?: Dataset; etags?: Record<string,string>};
type Relation = typeof policy.relations[number];
const tables: Record<string,{family:string; key:string[]; fields:Record<string,string>}> = policy.tables;
const names = Object.keys(tables);
const listId = ({child,field}: Relation) => child + '.' + field;
const groups = Object.entries(policy.groups).map(([id,field]) => id + '.' + field);
const roots = [...names, ...groups, ...policy.relations.map(listId)];

export function isPreparedList(route: ProfileRoute, index: string) {
  if (!('id' in route)) return false;
  return route.kind === 'collection' ? groups.includes(index) && index.startsWith(route.id + '.')
    : policy.relations.some(r => r.parent === route.id && listId(r) === index);
}

function qualified(collection: Collection, {parent,child,field}: Relation) {
  const matches = collection.joins.filter(j => j.child === child && j.parent === parent &&
    j.child_columns.length === 1 && j.child_columns[0] === field &&
    j.parent_columns.length === 1 && j.parent_columns[0] === tables[parent].key[0]);
  const [join] = matches;
  return matches.length === 1 && join.completeKey?.parent === true && join.child_filter === undefined &&
    join.normalization === undefined && join.directions?.reverse?.available === true &&
    join.directions.forward?.available === true;
}

function restoreRow(table: Dataset, row: unknown): row is Row {
  const {fields} = tables[table.id];
  if (!shape(row, Object.keys(fields))) return false;
  return Object.entries(fields).every(([name,type]) => {
    const value = row[name];
    if (value === null) return true;
    if (type === 'VARCHAR') return typeof value === 'string';
    if (type === 'BOOLEAN') return typeof value === 'boolean';
    if (type === 'DATE') return typeof value === 'string' && filterKey(value,type) !== undefined;
    if (!Number.isSafeInteger(value) || !filterKey(String(value),type)) return false;
    if (type === 'BIGINT') row[name] = BigInt(value as number);
    return type === 'INTEGER' || type === 'BIGINT';
  });
}

// Validate the active publication for each contributing table. Older join
// measurements sometimes reference different generations and cannot pin a read.
async function lookup(collection: Collection, table: Dataset, manifest: string, index: string,
  key: string, relations: Relation[], signal: AbortSignal, afterHit = false) {
  if (signal.aborted || !hash(manifest) || !roots.includes(index) ||
      !relations.every(relation => qualified(collection, relation))) return;
  const root = await loadObject(manifest, signal, 'prepared-tables');
  if (!shape(root,['version','policy','sources','roots']) || (root.version !== 3 && root.version !== 5) ||
      root.policy !== await sha256(new TextEncoder().encode(JSON.stringify(policy))) ||
      !shape(root.sources,names) || !shape(root.roots,roots) || !Object.values(root.roots).every(hash)) return;
  const id = root.roots[index];
  if (!hash(id)) return;
  const sources = new Map<string,Dataset>();
  const etags: Record<string,string> = {};
  for (const name of new Set([table.id, ...relations.flatMap(r => [r.parent, r.child])])) {
    const matches = collection.tables.filter(t => t.id === name);
    const [selected] = matches;
    const source = root.sources[name];
    const {key, fields, family} = tables[name];
    if (matches.length !== 1 || (name === table.id && selected !== table) ||
        !object(source) || !pinned(selected, source, key, fields) || selected.family !== family ||
        selected.memberManifest || (selected.memberCount !== undefined && selected.memberCount !== 1) ||
        !source.artifactDigest.startsWith('sha256:') || !source.sha256.startsWith('sha256:')) return;
    const prefix = 'generations/' + family + '/' + source.artifactDigest.slice(7);
    if (selected.prefix !== prefix || source.url !== DATA_BASE + '/' + prefix + '/' + name + '.parquet') return;
    sources.set(name,selected);
    etags[name] = source.etag;
  }
  const value = root.version === 5
    ? await (await import('./profile-parquet')).readParquetProfile(index, id, key, 'prepared-tables', signal)
    : await readProfileBlock(index, id, key, (id,s) => loadBytes(id,s,'prepared-tables'),
      signal, {integerReferences:true,maxBlocks:3});
  if (!value) return;
  if (await currentSources(sources.values(),etags,signal,afterHit)) return {value,sources,etags};
}

// A network failure must not mask a different source reporting a change.
export async function currentSources(sources: Iterable<Dataset>, etags: Record<string,string>,
  signal: AbortSignal, afterHit: boolean) {
  const tables = [...new Set(sources)];
  if (tables.some(table => !etags[table.id])) throw new PublicationChanged();
  const checks = await Promise.all(tables.map(table => {
    return current(table,etags[table.id],signal,afterHit).catch(error => {
      if (error instanceof PublicationChanged) throw error;
      return false;
    });
  }));
  return !signal.aborted && checks.every(Boolean);
}

export async function readPreparedTable(collection: Collection, table: Dataset, filters: Filter[],
  manifest: string, signal: AbortSignal): Promise<PreparedTableRecord | undefined> {
  try {
    if (!names.includes(table.id) || !table.rows) return;
    const route = profileRoute(table,filters);
    if (route.kind !== 'profile') return;
    const fields = tables[table.id].fields;
    const key = canonicalKey(route.filters.map(f => fields[f.column]),route.filters.map(f => f.isNull ? null : f.value),table.id);
    if (!key) return;
    const relations = policy.relations.filter(r => r.parent === table.id);
    const result = await lookup(collection,table,manifest,table.id,key,relations,signal);
    if (!result || !shape(result.value,['row','counts'])) return;
    const {row,counts} = result.value;
    if (!restoreRow(table,row) || !matchesFilters(row,route.filters,table.columns) ||
        profileForRow(table,row).kind !== 'profile' || !shape(counts,relations.map(listId))) return;
    for (const relation of relations) {
      const total = counts[listId(relation)];
      if (!size(total) || total > result.sources.get(relation.child)!.rows) return;
    }
    // Carry the verified versions through a possible fallback to a Parquet scan.
    return {row,counts:counts as Record<string,number>,...(relations.length ? {etags:result.etags} : {})};
  } catch {
    return;
  }
}

export async function readPreparedPage(collection: Collection, section: ProfileSection, manifest: string,
  page: number, expected: number | undefined, signal: AbortSignal) {
  try {
    const {table, filters, preparedIndex} = section;
    if (!preparedIndex || section.unavailable || !size(page) || filters.length !== 1 ||
        !shape(filters[0],['column','value']) || preparedIndex !== table.id + '.' + filters[0].column) return;
    const relations = policy.relations.filter(r => listId(r) === preparedIndex);
    if (relations.length ? expected === undefined :
        !groups.includes(preparedIndex) || profileRoute(table,filters,'collection').kind !== 'collection') return;
    const [{column,value}] = filters;
    const key = canonicalKey(['VARCHAR','INTEGER'],[value,String(page)]);
    if (!key) return;
    const result = await lookup(collection,table,manifest,preparedIndex,key,relations,signal,expected !== undefined);
    if (!result || !shape(result.value,['count','rows'])) return;
    const {count,rows} = result.value;
    const offset = policy.pageSize * page;
    if (!size(count) || count > table.rows || count <= offset || (expected !== undefined && count !== expected) ||
        !Array.isArray(rows) || rows.length !== Math.min(policy.pageSize,count-offset)) return;
    const seen = new Map<string,boolean>();
    const records: Row[] = [], linkable: boolean[] = [];
    for (const item of rows) {
      if (!shape(item,['row','linkable']) || typeof item.linkable !== 'boolean' ||
          !restoreRow(table,item.row) || item.row[column] !== value) return;
      const route = profileForRow(table,item.row);
      if (route.kind === 'profile') {
        if (seen.get(route.href) || (item.linkable && seen.has(route.href))) return;
        seen.set(route.href,item.linkable);
      } else if (item.linkable) return;
      records.push(item.row);
      linkable.push(item.linkable);
    }
    return {rows:records,linkable,count,offset,done:offset + rows.length === count,etag:result.etags[table.id]};
  } catch (error) {
    if (expected !== undefined && error instanceof PublicationChanged) throw error;
    return;
  }
}
