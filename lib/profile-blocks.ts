import {PublicationChanged} from './prepared-objects';
import {parseExact} from './exact-json';
import {allowedKey, keyRule, NULL_TAG, ordinaryLiteral} from './profile-key-rules';
import {exactTimestamp, filterKey} from './filter-values';

const encoder = new TextEncoder();
const maxBytes = 256 * 1024;
const types = new Set(['VARCHAR', 'INTEGER', 'BIGINT', 'DATE', 'TIMESTAMP WITH TIME ZONE']);
const minTime = exactTimestamp('0000-01-01T00:00:00+23:59')!;
const maxTime = exactTimestamp('9999-12-31T23:59:59.999999999-23:59')!;

type Payload = Record<string, unknown>;
type Loader = (digest: string, signal?: AbortSignal) => Promise<Uint8Array | undefined>;

function object(value: unknown): value is Payload {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function literal(value: unknown): value is string {
  return typeof value === 'string' && ordinaryLiteral(value);
}

/** Input order comes from the selected table's declared identity. */
export function canonicalKey(columnTypes: string[], values: (string|null)[], table?: string): string | undefined {
  if (!Array.isArray(columnTypes) || !Array.isArray(values) ||
      !columnTypes.length || columnTypes.length !== values.length) return;
  const parts = [];
  for (const [i,value] of values.entries()) {
    if (!types.has(columnTypes[i]) || (value !== null && (typeof value !== 'string' || value.length > 2048))) return;
    const part = value === null ? NULL_TAG : filterKey(value, columnTypes[i]);
    if (part === undefined) return;
    parts.push(part);
  }
  if (!values.every(literal) && !exceptionalKey(table,parts)) return;
  return JSON.stringify(parts);
}

// The wire tags follow filterKey. A timestamp is a bigint count of nanoseconds.
function component(part: unknown) {
  if (typeof part !== 'string') return false;
  if (part.startsWith('string:')) return literal(part.slice(7));
  if (!/^(number|bigint):(0|-?[1-9]\d{0,20})$/.test(part)) return false;
  if (part.startsWith('number:')) return filterKey(part.slice(7), 'INTEGER') === part;
  const n = BigInt(part.slice(7));
  return minTime <= n && n <= maxTime;
}

// Validate exceptional directory and row keys against the same ordered
// fields as URL keys. Unrelated tables keep the strict ordinary grammar.
function exceptionalKey(table: string | undefined, parts: unknown[]) {
  const rule = table && keyRule(table);
  if (!rule || rule.key.length !== parts.length) return false;
  const filters = [];
  for (const [i,part] of parts.entries()) {
    const column = rule.key[i];
    if (part === NULL_TAG) filters.push({column,value:'',isNull:true as const});
    else if (typeof part === 'string' && part.startsWith('string:')) filters.push({column,value:part.slice(7)});
    else if (typeof part === 'string' && component(part)) filters.push({column,value:part.slice(7)});
    else return false;
  }
  return allowedKey(table,filters);
}

export function validKey(key: unknown, table?: string): key is string {
  if (typeof key !== 'string' || key.length > maxBytes) return false;
  const parts = parseExact(key, false, {maxDepth: 1});
  return Array.isArray(parts) && parts.length > 0 && (parts.every(component) || exceptionalKey(table,parts)) &&
    JSON.stringify(parts) === key;
}

export function validJson(value: unknown): boolean {
  if (typeof value === 'bigint') return false;
  if (typeof value === 'number') return Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (typeof value === 'string') return !/[\ud800-\udfff]/u.test(value);
  if (Array.isArray(value)) return value.every(validJson);
  // parseExact marks fractional or out-of-range references with this reserved field.
  return !object(value) || (!Object.hasOwn(value,'unsupportedJsonNumber') &&
    Object.entries(value).every(([k,v]) => validJson(k) && validJson(v)));
}

function digest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

async function sha(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
}

export function precedes(a: Uint8Array, b: Uint8Array) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return a.length < b.length;
}

async function readLeaf(table: string, records: unknown[], prefix: string, key: string, signal?: AbortSignal) {
  let previous = new Uint8Array();
  let result: Payload | undefined;
  // Verify the entire leaf, including entries after the match. Bound concurrent digests.
  for (let i = 0; i < records.length; i += 64) {
    signal?.throwIfAborted();
    const batch = [];
    for (const item of records.slice(i, i + 64)) {
      if (!Array.isArray(item) || item.length !== 2 || !validKey(item[0],table) ||
          !object(item[1]) || !validJson(item[1])) return;
      const bytes = encoder.encode(item[0]);
      if (!precedes(previous, bytes)) return;
      previous = bytes;
      if (prefix) batch.push(bytes);
      if (item[0] === key) result = item[1];
    }
    if (prefix && !(await Promise.all(batch.map(sha))).every(hash => hash.startsWith(prefix))) return;
  }
  return signal?.aborted ? undefined : result;
}

/** Read one path from a trusted table root. A miss or invalid block needs exact lookup. */
export async function readProfileBlock(table: string, root: string, key: string, load: Loader,
                                       signal?: AbortSignal,
                                       options: {integerReferences?: boolean; maxBlocks?: 3 | 4} = {}): Promise<Payload | undefined> {
  try {
    if (signal?.aborted || !literal(table) || !digest(root) || !validKey(key,table)) return;
    const route = await sha(encoder.encode(key));
    let id = root;
    const maxDepth = options.maxBlocks === 3 ? 4 : 6;
    for (let depth = 0; depth <= maxDepth;) {
      signal?.throwIfAborted();
      const raw = await load(id, signal);
      if (signal?.aborted || !(raw instanceof Uint8Array) || raw.length > maxBytes) return;
      const bytes = new Uint8Array(raw);
      if (await sha(bytes) !== id || signal?.aborted) return;
      const text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
      const block = parseExact(text, options.integerReferences, {maxDepth:12});
      const prefix = route.slice(0, depth);
      const header = `{"version":2,"table":${JSON.stringify(table)},"prefix":"${prefix}",`;
      if (!object(block) || Object.keys(block).length !== 4 || !text.startsWith(header)) return;
      if (text.startsWith(header + '"records":[') && Array.isArray(block.records)) {
        return await readLeaf(table,block.records, prefix, key, signal);
      }
      const children = block.children;
      if (depth === 3 || depth === maxDepth || !object(children)) return;
      // JSON.parse reorders integer-like properties ("10" can precede "0a").
      // Check the actual directory bytes against hexadecimal order.
      const labels = Object.keys(children).sort();
      // Dense second-level partitions can split on one hex digit rather than two.
      const width = depth === 2 && labels[0]?.length === 1 ? 1 : 2;
      if (!labels.length || !labels.every(k => k.length === width && /^[0-9a-f]+$/.test(k) && digest(children[k]))) return;
      const pairs = labels.map(k => `"${k}":"${children[k]}"`).join(',');
      if (text !== header + '"children":{' + pairs + '}}') return;
      const label = route.slice(depth, depth + width);
      const child = children[label];
      if (!Object.hasOwn(children, label) || !digest(child)) return;
      depth += width;
      id = child;
    }
  } catch (error) {
    if (error instanceof PublicationChanged) throw error;
    return;
  }
}
