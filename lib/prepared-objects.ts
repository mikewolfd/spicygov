import type { Dataset, Row } from './catalog';
import { parseExact } from './exact-json';
import { profileDisposition } from './profile-keys';
import { DATA_BASE, digest, object, size } from './publication-evidence';

const maxBytes = 256 * 1024;
export const hash = (s: unknown): s is string => digest(s) && s.length === 64;
export const shape = (value: unknown, names: string[]): value is Row =>
  object(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));

// A release may split immutable profile objects from the Pages site.
// Local previews keep the same paths on the preview origin.
export const preparedBase = import.meta.env?.VITE_PREPARED_REMOTE === 'true' ? DATA_BASE : '';

/** Fetch by digest only, bounding decoded bytes even for compressed responses. */
export async function loadBytes(id: string, signal?: AbortSignal, folder: 'prepared-profiles' | 'prepared-tables' = 'prepared-profiles') {
  if (!hash(id)) return;
  signal?.throwIfAborted();
  const response = await fetch(preparedBase + '/' + folder + '/' + id + '.json', {signal, redirect:'error'});
  if (response.status === 412) throw new PublicationChanged();
  if (response.status !== 200 || response.redirected) return;
  return boundedBody(response, maxBytes);
}

export async function boundedBody(response: Response, limit: number) {
  if (!size(limit) || limit > maxBytes) return;
  return readBounded(response, limit);
}

// Scorecard files contain the results for a whole subject. Exact-profile limits stay separate.
export function scorecardBody(response: Response) {
  return readBounded(response, 2 * 1024 * 1024);
}

async function readBounded(response: Response, limit: number) {
  if (!response.body) return;
  const stream = response.body.getReader();
  const bytes = new Uint8Array(limit);
  let length = 0;
  for (;;) {
    const {done, value} = await stream.read();
    if (done) break;
    if (length + value.length > limit) {
      await stream.cancel();
      return;
    }
    bytes.set(value, length);
    length += value.length;
  }
  return bytes.subarray(0, length);
}

export async function loadObject(id: string, signal?: AbortSignal, folder: 'prepared-profiles' | 'prepared-tables' = 'prepared-profiles') {
  const body = await loadBytes(id, signal, folder);
  if (!body) return;
  if (await sha256(body) !== id) return;
  return parseExact(new TextDecoder('utf-8', {fatal:true}).decode(body), true, {maxDepth:12});
}

export async function sha256(body: Uint8Array<ArrayBuffer>) {
  const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', body));
  return Array.from(sha, x => x.toString(16).padStart(2,'0')).join('');
}

export function pinned(table: Dataset, source: unknown, expected: string[], fields: Record<string,string>) {
  if (!shape(source, ['artifactDigest','url','sha256','etag','byteSize','rows'])) return false;
  const [file] = table.members;
  const disposition = profileDisposition(table);
  return disposition.kind === 'record' && disposition.columns.length === expected.length &&
    expected.every((name,i) => disposition.columns[i] === name) &&
    Object.entries(fields).every(([name,type]) => {
      const columns = table.columns.filter(c => c.name === name);
      return columns.length === 1 && columns[0].type === type;
    }) &&
    table.members.length === 1 && digest(source.artifactDigest) && table.artifactDigest === source.artifactDigest &&
    digest(source.sha256) && file.sha256 === source.sha256 && file.url === source.url &&
    file.url.startsWith(DATA_BASE + '/generations/') &&
    size(source.byteSize) && file.byteSize === source.byteSize && table.bytes === file.byteSize &&
    size(source.rows) && file.rows === source.rows && table.rows === file.rows &&
    typeof source.etag === 'string' && /^"[^"\s]+"$/.test(source.etag) &&
    (file.etag === undefined || file.etag === source.etag);
}

export async function current(table: Dataset, etag: string, signal?: AbortSignal, afterHit = false) {
  const [file] = table.members;
  signal?.throwIfAborted();
  const response = await fetch(file.url, {method:'HEAD', cache:'no-store', redirect:'error', signal});
  const ok = response.status === 200 && response.headers.get('etag') === etag &&
    response.headers.get('content-length') === String(file.byteSize);
  if (afterHit && !ok && [200,403,404,410,412].includes(response.status)) throw new PublicationChanged();
  return ok;
}

export class PublicationChanged extends Error {
  constructor() { super('The publication changed. Reload the catalog before reading records.'); }
}
