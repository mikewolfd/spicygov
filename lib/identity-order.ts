import type { FileMetaData, RowGroup, Statistics } from 'hyparquet';

const encoder = new TextEncoder();
/** Strict order as Parquet compares: UTF-8 bytes for strings. UTF-16 order differs above U+FFFF. */
function before(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string') {
    const x = encoder.encode(a), y = encoder.encode(b), n = Math.min(x.length, y.length);
    for (let i = 0; i < n; i++) if (x[i] !== y[i]) return x[i] < y[i];
    return x.length < y.length;
  }
  if (typeof a === 'number' && typeof b === 'number') return a < b;
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b;
  return false;
}

/** A bound the reader can prune with exactly. A string decoded from a bound cut inside a UTF-8
 *  sequence carries U+FFFD and no longer bounds the column; binary and Date bounds are not compared. */
const exact = (value: unknown) => typeof value === 'string' ? !value.includes('�') :
  typeof value === 'number' ? Number.isFinite(value) : typeof value === 'bigint' || typeof value === 'boolean';

/** `[min, max]` from `min_value`/`max_value` only. hyparquet prunes with the deprecated `min`/`max`
 *  when a current field is absent, so a chunk where it would do so is `unsafe`, never trusted. */
function bounds(statistics: Statistics | undefined): readonly [unknown, unknown] | 'none' | 'unsafe' {
  const { min_value: min, max_value: max } = statistics ?? {};
  if (min !== undefined && max !== undefined) return exact(min) && exact(max) ? [min, max] : 'unsafe';
  const pruned = (min ?? statistics?.min) !== undefined && (max ?? statistics?.max) !== undefined;
  return pruned ? 'unsafe' : 'none';
}

/** True when footer facts alone show one file is ordered by `identity`, so equality pruning is
 *  effective. It decides speed only: the bounded lookup that follows still reads every candidate. */
export function footerOrderedBy(metadata: FileMetaData, identity: string[]): boolean {
  const groups = (metadata.row_groups ?? []).filter(group => Number(group.num_rows) > 0);
  if (!identity.length || !groups.length) return false;
  // Leaf index, not field index: `sorting_columns[].column_idx` counts Parquet leaf columns.
  const leaves = identity.map(name => groups[0].columns.findIndex(column =>
    column.meta_data?.path_in_schema.length === 1 && column.meta_data.path_in_schema[0] === name));
  if (leaves.some(leaf => leaf < 0)) return false;
  const chunk = (group: RowGroup, leaf: number) => group.columns[leaf]?.meta_data;
  const range = (group: RowGroup, leaf: number) => bounds(chunk(group, leaf)?.statistics);
  if (groups.some(group => leaves.some(leaf => range(group, leaf) === 'unsafe'))) return false;
  // The writer's claim, ascending, with the identity as its prefix. Useful only where statistics prune.
  if (groups.every(group => leaves.every((leaf, i) => {
    const claim = group.sorting_columns?.[i], column = chunk(group, leaf);
    if (!claim || claim.column_idx !== leaf || claim.descending) return false;
    return Array.isArray(range(group, leaf)) || (column?.statistics?.null_count !== undefined &&
      Number(column.statistics.null_count) === Number(column.num_values));
  }))) return true;
  // Strict disjoint ranges of the leading column prove at most one group matches per key, even if
  // groups are not ascending (e.g. house summary tables). One row group proves nothing.
  if (groups.length < 2) return false;
  const ranges = groups.map(group => range(group, leaves[0]));
  if (!ranges.every((bound): bound is readonly [unknown, unknown] => Array.isArray(bound))) return false;
  const sorted = [...ranges].sort((a, b) => (before(a[0], b[0]) ? -1 : before(b[0], a[0]) ? 1 : 0));
  return sorted.every((bound, i) => i === 0 || before(sorted[i - 1][1], bound[0]));
}
