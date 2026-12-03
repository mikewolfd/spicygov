export type RecordSort = { column: string; direction: 'asc' | 'desc' };
type DecimalKey = { sign: number; whole: string; fraction: string; sourceLength: number };
export type SortValue = string | number | bigint | boolean | DecimalKey | null;
export type SortEntry = { value: SortValue; position: number };

type SortMode = 'default' | 'decimal-text' | 'filing-quarter';
const quarterlyAmounts = new Set([
  'income', 'expenses', 'original_income', 'original_expenses',
  'income_amendment_change', 'expenses_amendment_change',
]);
const quarterKeys = new Map([
  ['first_quarter', '01'], ['second_quarter', '02'],
  ['third_quarter', '03'], ['fourth_quarter', '04'],
]);
const decimalText = /^(-?)(\d+)(?:\.(\d+))?$/;

export function sortModeFor(tableId: string, column: string): SortMode {
  if (tableId === 'lobbying_quarterly_profiles') {
    if (column === 'filing_period') return 'filing-quarter';
    if (quarterlyAmounts.has(column)) return 'decimal-text';
  }
  return 'default';
}

export function sortValue(value: unknown, mode: SortMode = 'default'): SortValue {
  if (value == null || (typeof value === 'number' && Number.isNaN(value))) return null;
  if (mode === 'filing-quarter' || mode === 'decimal-text') {
    const text = typeof value === 'string' ? value : String(sortValue(value));
    // Unknown values form a separate, lexical group after known values in ascending order.
    if (mode === 'filing-quarter') return quarterKeys.get(text) ?? `1${text}`;
    const match = typeof value === 'string' ? decimalText.exec(value) : null;
    if (!match) return text;
    const whole = match[2].replace(/^0+/, '');
    const fraction = (match[3] ?? '').replace(/0+$/, '');
    return { sign: whole || fraction ? (match[1] ? -1 : 1) : 0, whole, fraction, sourceLength: text.length };
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (['string', 'number', 'bigint', 'boolean'].includes(typeof value)) return value as string | number | bigint | boolean;
  return JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v) ?? null;
}

function compareDecimals(a: DecimalKey, b: DecimalKey): number {
  if (a.sign !== b.sign) return a.sign - b.sign;
  // Equal-length whole parts and fractions without trailing zeros compare digit by digit.
  const magnitude = a.whole.length - b.whole.length ||
    compareScalars(a.whole, b.whole) || compareScalars(a.fraction, b.fraction);
  return a.sign * magnitude;
}

function compareScalars(a: string | number | bigint | boolean, b: typeof a): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareEntries(a: SortEntry, b: SortEntry, sort: RecordSort): number {
  // Missing values stay last in both directions; physical position breaks ties.
  const left = a.value, right = b.value;
  if (left === null || right === null) {
    if (left !== right) return left === null ? 1 : -1;
  } else {
    let order: number;
    if (typeof left === 'object') order = typeof right === 'object' ? compareDecimals(left, right) : -1;
    else order = typeof right === 'object' ? 1 : compareScalars(left, right);
    if (order) return sort.direction === 'asc' ? order : -order;
  }
  return a.position - b.position;
}

export function sortEntryBytes({ value }: SortEntry): number {
  // A normalized substring can keep the original decimal text in memory.
  if (value !== null && typeof value === 'object') return 192 + 2 * value.sourceLength;
  return 128 + (typeof value === 'string' ? value.length * 2 : 16);
}

/** Keep only the next page, with the worst retained entry at the heap root. */
export function retainEntry(heap: SortEntry[], entry: SortEntry, limit: number, sort: RecordSort) {
  if (heap.length < limit) {
    heap.push(entry);
    let child = heap.length - 1;
    while (child > 0) {
      const parent = Math.floor((child - 1) / 2);
      if (compareEntries(heap[parent], heap[child], sort) >= 0) break;
      [heap[parent], heap[child]] = [heap[child], heap[parent]];
      child = parent;
    }
    return;
  }
  if (compareEntries(entry, heap[0], sort) >= 0) return;
  heap[0] = entry;
  let parent = 0;
  while (parent * 2 + 1 < heap.length) {
    const left = parent * 2 + 1, right = left + 1;
    const child = right < heap.length && compareEntries(heap[right], heap[left], sort) > 0 ? right : left;
    if (compareEntries(heap[parent], heap[child], sort) >= 0) break;
    [heap[parent], heap[child]] = [heap[child], heap[parent]];
    parent = child;
  }
}
