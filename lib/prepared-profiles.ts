import type { Collection, Dataset, Filter, Row } from './catalog';
import { canonicalKey, readProfileBlock } from './profile-blocks';
import { current, hash, loadBytes, loadObject, pinned, shape } from './prepared-objects';
export { readPreparedTable, type PreparedTableRecord } from './prepared-tables';
import fields from './prepared-fields.json' with { type: 'json' };
import { profileRoute } from './profile-keys';
import { object, size } from './publication-evidence';

type Preview = {count: number; rows: Row[]};
export type PreparedProfile = {row: Row; sections: Record<string, Preview & {etag: string}>};
type Source = keyof typeof fields;
const children = {
  members: ['member_terms', 'congress_bills'],
  congress_bills: ['bill_actions'],
} as const;
const rangeKey = (s: unknown): s is string => typeof s === 'string' && /^[!-~]+$/.test(s);
const index = (name: string) => name === 'term_index' || name === 'action_index';
function tableRoots(value: unknown): value is Record<keyof typeof children, string> {
  return shape(value, Object.keys(children)) && Object.values(value).every(hash);
}

function shardFor(ranges: unknown, requested: string) {
  if (!Array.isArray(ranges)) return;
  let previous = '', selected;
  for (const pair of ranges) {
    if (!Array.isArray(pair) || pair.length !== 2 || !rangeKey(pair[0]) || pair[0] <= previous || !hash(pair[1])) return;
    previous = pair[0];
    if (requested >= previous) selected = {start: previous, id: pair[1], end: ''};
    else if (selected && !selected.end) selected.end = previous;
  }
  return selected;
}

function validRow(id: Source, row: unknown): row is Row {
  if (!shape(row, fields[id])) return false;
  // Historical bill IDs in a member's list can contain fractions such as 742½.
  const value = row[fields[id][0]];
  if (typeof value !== 'string' || !value || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) return false;
  return fields[id].every(name => {
    const value = row[name];
    if (index(name)) return size(value);
    if (value === null) return true;
    return name === 'fec_ids' ? Array.isArray(value) && value.every(v => typeof v === 'string')
      : typeof value === 'string';
  });
}

function pinnedProfile(id: Source, table: Dataset, source: unknown) {
  const expected = fields[id].slice(0, index(fields[id][1]) ? 2 : 1);
  return pinned(table, source, expected, Object.fromEntries(fields[id].map(name =>
    [name, index(name) ? 'BIGINT' : name === 'fec_ids' ? 'VARCHAR[]' : 'VARCHAR'])));
}

function validSection(id: Source, section: unknown, parentKey: string, foreignKey: string,
  limit: number): section is Preview {
  if (!shape(section, ['count','rows']) || !size(section.count) || section.count > limit ||
      !Array.isArray(section.rows) || section.rows.length !== Math.min(3, section.count)) return false;
  const seen = new Set();
  for (const row of section.rows) {
    if (!validRow(id, row) || row[foreignKey] !== parentKey) return false;
    const identity = id === 'congress_bills' ? row.bill_id : row[fields[id][1]];
    if (seen.has(identity)) return false;
    seen.add(identity);
  }
  return true;
}

/** A miss never proves absence. Explorer will do the usual exact lookup instead. */
export async function readPreparedProfile(collection: Pick<Collection,'tables'|'joins'>, table: Dataset,
  filters: Filter[], manifest: string, signal?: AbortSignal): Promise<PreparedProfile | undefined> {
  try {
    const id = table.id;
    if (signal?.aborted || !hash(manifest) || (id !== 'members' && id !== 'congress_bills') ||
        profileRoute(table, filters).kind !== 'profile' || filters.length !== 1) return;
    const requested = filters[0].value;
    const root = await loadObject(manifest, signal);
    if (!object(root) || !shape(root.sources, Object.keys(fields))) return;
    const targets = children[id];
    const tables: {table: Dataset; etag: string}[] = [];
    for (const name of [id, ...targets] as const) {
      const matches = collection.tables.filter(t => t.id === name);
      const source = root.sources[name];
      if (matches.length !== 1 || (name === id && matches[0] !== table) ||
          !object(source) || !pinnedProfile(name, matches[0], source)) return;
      tables.push({table:matches[0], etag:source.etag});
    }
    let record: unknown;
    if (root.version === 2 || root.version === 4) {
      if (!shape(root, ['version','policy','sources','roots']) || root.policy !== 'member-bill-1' ||
          !tableRoots(root.roots)) return;
      const key = canonicalKey(['VARCHAR'], [requested]);
      if (!key) return;
      record = root.version === 4
        ? await (await import('./profile-parquet')).readParquetProfile(id, root.roots[id], key, 'prepared-profiles', signal)
        : await readProfileBlock(id, root.roots[id], key, loadBytes, signal, {integerReferences:true, maxBlocks:3});
    } else {
      if (root.version !== 1 || !shape(root, ['version','sources','ranges']) ||
          !shape(root.ranges, Object.keys(children)) || !rangeKey(requested)) return;
      const range = shardFor(root.ranges[id], requested);
      if (!range) return;
      const shard = await loadObject(range.id, signal);
      if (!shape(shard, ['version','table','records']) || shard.version !== 1 || shard.table !== id ||
          !object(shard.records) || !Object.hasOwn(shard.records, requested) || !Object.hasOwn(shard.records, range.start) ||
          Object.keys(shard.records).some(k => !rangeKey(k) || k < range.start || (range.end && k >= range.end))) return;
      record = shard.records[requested];
    }
    if (!shape(record, ['row','sections']) || !validRow(id, record.row) ||
        record.row[fields[id][0]] !== requested || !shape(record.sections, [...targets])) return;
    const sections: PreparedProfile['sections'] = {};
    for (const child of targets) {
      const foreignKey = child === 'congress_bills' ? 'sponsor_bioguide_id' : fields[id][0];
      const joins = collection.joins.filter(j => j.parent === id && j.child === child &&
        j.parent_columns.length === 1 && j.parent_columns[0] === fields[id][0] &&
        j.child_columns.length === 1 && j.child_columns[0] === foreignKey);
      const section = record.sections[child];
      const target = tables.find(t => t.table.id === child);
      if (joins.length !== 1 || joins[0].child_filter !== undefined || joins[0].normalization !== undefined ||
          joins[0].completeKey?.parent !== true || joins[0].directions?.reverse.available !== true ||
          !target || !validSection(child, section, requested, foreignKey, target.table.rows)) return;
      // The native key parser accepts BIGINT fields only in their lossless Parquet form.
      const ordinal = fields[child][1];
      if (index(ordinal)) {
        for (const row of section.rows) row[ordinal] = BigInt(row[ordinal] as number);
      }
      sections[child] = {...section, etag:target.etag};
    }
    const checked = await Promise.all(tables.map(t => current(t.table, t.etag, signal)));
    if (!signal?.aborted && checked.every(Boolean)) return {row:record.row, sections};
  } catch {
    // Includes invalid JSON, failed version checks, unsupported browsers and cancelled reads.
    return;
  }
}
