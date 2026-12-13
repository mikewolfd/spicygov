import {parquetMetadata, parquetReadObjects, type FileMetaData} from 'hyparquet';
import {decompressZstd} from 'hyparquet-compressors';
import {parseExact} from './exact-json';
import {boundedBody, hash, loadObject, preparedBase, PublicationChanged, sha256, shape} from './prepared-objects';
import {precedes, validJson, validKey} from './profile-blocks';
import {object, size} from './publication-evidence';

const maxRange = 256 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});
type Group = [first: string, offset: number, digest: string, count: number];
type Folder = 'prepared-profiles' | 'prepared-tables';

// Directories and group lists have the same inclusive lower-bound rule.
// Compare encoded keys because JS string order differs for non-BMP characters.
function select(table: string, entries: unknown[], target: Uint8Array, upper?: Uint8Array) {
  let previous = new Uint8Array(), index = -1;
  for (const [i, entry] of entries.entries()) {
    if (!Array.isArray(entry) || !validKey(entry[0],table)) return;
    const first = encoder.encode(entry[0]);
    if (!precedes(previous,first) || (upper && !precedes(first,upper))) return;
    if (!precedes(target,first)) index = i;
    previous = first;
  }
  return index < 0 ? undefined : index;
}

function validGroups(groups: unknown, footer: number): groups is Group[] {
  if (!Array.isArray(groups) || !groups.length || groups.length > 64 || groups[0]?.[1] !== 4) return false;
  let end = footer;
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i];
    if (!Array.isArray(group) || group.length !== 4) return false;
    const [,start,digest,count] = group;
    if (!size(start) || start >= end || end - start > maxRange ||
        !hash(digest) || !size(count) || !count || count > 1024) return false;
    end = start;
  }
  return true;
}

async function range(url: string, bytes: number, start: number, end: number, digest: string, signal?: AbortSignal) {
  try {
    signal?.throwIfAborted();
    const response = await fetch(url, {signal, redirect:'error',headers:{Range:`bytes=${start}-${end-1}`}});
    if (response.status === 412) throw new PublicationChanged();
    const encoding = response.headers.get('content-encoding');
    const length = response.headers.get('content-length');
    if (response.status !== 206 || response.redirected || (encoding && encoding !== 'identity') ||
        (length !== null && length !== String(end-start)) ||
        response.headers.get('content-range') !== `bytes ${start}-${end-1}/${bytes}`) {
      await response.body?.cancel();
      return;
    }
    const body = await boundedBody(response,end-start);
    if (body?.length === end-start && await sha256(body) === digest) return body.buffer;
  } catch (error) {
    // A failed request must not hide a concurrent 412 on the other range.
    if (error instanceof PublicationChanged) throw error;
  }
}

// Match every physical column to its descriptor before decoding any pages.
function validMetadata(metadata: FileMetaData, groups: Group[], footer: number) {
  const {schema,row_groups} = metadata;
  const names = ['key','payload'];
  if (schema.length !== 3 || schema[0].num_children !== 2 || schema[0].type ||
      row_groups.length !== groups.length || !names.every((name,i) => {
        const field = schema[i+1];
        return field.name === name && field.type === 'BYTE_ARRAY' && field.repetition_type === 'REQUIRED' &&
          !field.num_children && field.converted_type === 'UTF8' && field.logical_type?.type === 'STRING';
      })) return false;
  let rows = 0n;
  for (const [i,group] of row_groups.entries()) {
    const [,start,,count] = groups[i];
    const end = groups[i+1]?.[1] ?? footer;
    if (group.num_rows !== BigInt(count) || group.columns.length !== 2 ||
        group.total_byte_size > maxRange || group.total_compressed_size !== BigInt(end-start)) return false;
    let offset = BigInt(start), uncompressed = 0n;
    for (const [j,column] of group.columns.entries()) {
      const m = column.meta_data;
      if (column.file_path !== undefined || !m || m.type !== 'BYTE_ARRAY' || m.path_in_schema.length !== 1 ||
          m.path_in_schema[0] !== names[j] || m.num_values !== group.num_rows || m.codec !== 'ZSTD' ||
          m.dictionary_page_offset !== undefined || m.statistics || m.data_page_offset !== offset ||
          m.total_compressed_size <= 0n || m.total_uncompressed_size <= 0n) return false;
      offset += m.total_compressed_size;
      uncompressed += m.total_uncompressed_size;
    }
    if (offset !== BigInt(end) || uncompressed !== group.total_byte_size) return false;
    rows += group.num_rows;
  }
  return metadata.num_rows === rows;
}

/** Resolve a single immutable path. A miss or refusal leaves exact lookup to the caller. */
export async function readParquetProfile(table: string, root: string, key: string, folder: Folder,
  signal?: AbortSignal, version?: 6): Promise<Record<string,unknown> | undefined> {
  try {
    if (signal?.aborted || (folder !== 'prepared-profiles' && folder !== 'prepared-tables') ||
        !table || typeof table !== 'string' || !hash(root) || !validKey(key,table)) return;
    const target = encoder.encode(key);
    let node = await loadObject(root,signal,folder);
    let lower: string | undefined, upper: Uint8Array | undefined;
    // Older releases use at most one directory. Each nested directory must
    // start exactly at its advertised key and respect every ancestor's end.
    for (let depth = 0; shape(node,['version','table','children']); depth++) {
      const children = node.children;
      if (depth >= (version === 6 ? 3 : 1) || node.version !== 1 || node.table !== table ||
          !Array.isArray(children) || (version === 6 && children.length > 768) ||
          (lower !== undefined && children[0]?.[0] !== lower) ||
          !children.every(c => Array.isArray(c) && c.length === 2 && hash(c[1]))) return;
      const i = select(table,children,target,upper);
      if (i === undefined) return;
      lower = children[i][0];
      if (children[i+1]) upper = encoder.encode(children[i+1][0]);
      node = await loadObject(children[i][1],signal,folder);
    }
    if (!shape(node,['version','table','file','bytes','footer','footerSha','groups']) ||
        node.version !== 1 || node.table !== table) return;
    const {file,bytes,footer,footerSha,groups} = node;
    if (!hash(file) || !hash(footerSha) || !size(bytes) || bytes > 16 * 1024 * 1024 ||
        !size(footer) || bytes-footer <= 8 || bytes-footer > maxRange ||
        !validGroups(groups,footer) || (lower !== undefined && lower !== groups[0][0])) return;
    const i = select(table,groups,target,upper);
    if (i === undefined) return;
    const [first,start,digest,count] = groups[i];
    const end = groups[i+1]?.[1] ?? footer;
    if (groups[i+1]) upper = encoder.encode(groups[i+1][0]);
    const url = preparedBase + '/' + folder + '/' + file + '.parquet';
    const [tail,data] = await Promise.all([
      range(url,bytes,footer,bytes,footerSha,signal),
      range(url,bytes,start,end,digest,signal),
    ]);
    if (!tail || !data || signal?.aborted) return;
    const metadata = parquetMetadata(tail,{geoparquet:false});
    if (metadata.metadata_length + 8 !== tail.byteLength || !validMetadata(metadata,groups,footer)) return;
    const rowStart = groups.slice(0,i).reduce((n,g) => n + g[3],0);
    let remaining = Number(metadata.row_groups[i].total_byte_size);
    const rows = await parquetReadObjects({
      metadata, rowStart, rowEnd:rowStart+count,
      // The decoder can only read authenticated bytes from the chosen group.
      file:{byteLength:bytes, slice(a,b = bytes) {
        if (a < start || b > end || b <= a) throw Error('Read outside profile group');
        return data.slice(a-start,b-start);
      }},
      parsers:{stringFromBytes:bytes => decoder.decode(bytes)},
      compressors:{ZSTD(input,length) {
        if (!size(length) || length > remaining) throw Error('Oversized profile page');
        remaining -= length;
        return decompressZstd(input,new Uint8Array(length));
      }},
    });
    if (rows.length !== count || rows[0].key !== first) return;
    let previous = new Uint8Array(), result;
    for (const row of rows) {
      if (!validKey(row.key,table) || typeof row.payload !== 'string') return;
      const current = encoder.encode(row.key);
      if (!precedes(previous,current)) return;
      previous = current;
      const value = parseExact(row.payload,true,{maxDepth:12});
      if (!object(value) || !validJson(value)) return;
      if (row.key === key) result = value;
    }
    if (!signal?.aborted && (!upper || precedes(previous,upper))) return result;
  } catch (error) {
    if (error instanceof PublicationChanged) throw error;
  }
}
