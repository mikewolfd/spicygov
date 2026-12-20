import type { Dataset, Filter } from './catalog';
import { effectiveFilterValues, exactTimestamp, keyType, validFilter, validateFilterValue } from './filter-values';
import { pinnedEntityFile } from './organization-profiles';
import { DATA_BASE, dataUrl, digest } from './publication-evidence';

function pinnedFiles(table: Dataset) {
  const {members, prefix, artifactDigest, publication} = table;
  if (!members?.length || table.recordsAvailable === false || table.fecCompatibility ||
      (table.memberCount !== undefined && table.memberCount !== members.length) ||
      new Set(members.map(m => m.url)).size !== members.length ||
      members.reduce((n, m) => n + m.rows, 0) !== table.rows ||
      members.reduce((n, m) => n + m.byteSize, 0) !== table.bytes) return false;
  if (table.family === 'spicyentities') return pinnedEntityFile(table);
  if (publication?.kind === 'rulemaking') {
    const id = publication.snapshotId;
    return id && /^snapshot_[a-zA-Z0-9]+$/.test(id) && members.length === 1 && digest(publication.sha256) &&
      members[0].url === dataUrl('materialized/rulemaking/snapshots/' + id + '/' + table.id + '.parquet');
  }
  if (!prefix || !/^generations\/[a-zA-Z0-9_-]+\/[0-9a-f]{64}$/.test(prefix) ||
      prefix !== 'generations/' + table.family + '/' + artifactDigest?.slice(7) || !artifactDigest?.startsWith('sha256:')) return false;
  const root = DATA_BASE + '/' + prefix + '/' + table.id;
  return members.every(m => digest(m.sha256) && dataUrl(m.url.slice(DATA_BASE.length + 1)) === m.url &&
    (m.url === root + '.parquet' || (m.url.startsWith(root + '/') && m.url.endsWith('.parquet'))));
}

const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";

function predicate(table: Dataset, filter: Filter) {
  if (!validFilter(filter)) return;
  const matches = table.columns.filter(c => c.name.toLowerCase() === filter.column.toLowerCase());
  if (matches.length !== 1 || matches[0].name !== filter.column || /[\0\ud800-\udfff]/u.test(filter.column)) return;
  const field = '"' + filter.column.replaceAll('"', '""') + '"';
  if (filter.isNull) return field + ' IS NULL';
  const type = matches[0].type, values = effectiveFilterValues(filter);
  if (!keyType(type) || values.some(v => /[\0\ud800-\udfff]/u.test(v) || !validateFilterValue(v,type).ok)) return;
  // Compare timestamps at the same precision as the browser's exact matcher.
  const time = type.startsWith('TIMESTAMP'), numeric = type === 'FLOAT' || type === 'DOUBLE';
  const column = time ? 'epoch_ns(' + field + ')' : numeric ? 'CAST(' + field + ' AS DOUBLE)' : field;
  const args = values.map(v => time ? String(exactTimestamp(v)) : literal(numeric ? String(Number(v)) : v));
  return column + (args.length === 1 ? ' = ' + args[0] : ' IN (' + args.join(', ') + ')');
}

/** The catalog has already expanded and checked member manifests. Never
 * substitute a glob, a mutable pointer or an unfiltered query on failure. */
export function pinnedDuckdbSql(table: Dataset, filters: Filter[]) {
  if (!pinnedFiles(table)) return;
  const clauses = filters.map(f => predicate(table, f));
  if (clauses.some(c => !c)) return;
  const files = table.members.map(m => literal(m.url)).join(',\n  ');
  return 'INSTALL httpfs;\nLOAD httpfs;\nSELECT * FROM read_parquet([\n  ' + files +
    '\n], hive_partitioning = false)' + (clauses.length ? '\nWHERE ' + clauses.join('\n  AND ') : '') + ';';
}
