import type {Dataset,Filter,Row} from './catalog';
import {identityOrdered,plannedCandidateRows,readPage,renewTableVersion} from './reader';
import {KEY_MAP_ROWS,recordKeyCache,identityKey} from './subject-key-cache';
import {subjectBinding,versionBound} from './reader-binding';
import {allowedKey,legacyCboTable} from './profile-key-rules';
import {parquetFilter,validFilter} from './filter-values';
import {lookupKeyIndex} from './key-index';
export type LookupResult={status:'found'|'missing'|'ambiguous'|'incomplete';cursor:number;positions:number[];row?:Row};
let continuation:{request:string;table:Dataset;cursor:number;positions:number[]}|undefined;
const memo = new Map<string, {status: LookupResult['status']; cursor: number; positions: number[]; bytes: number}>();
let memoBinding = '', memoBytes = 0;
const MEMO_BYTES = 1024 * 1024, MEMO_ENTRIES = 128;
const ORDERED_CANDIDATE_MAX = 131072;
let ordered: { binding: string; value: boolean } | undefined;

async function orderedByIdentity(table: Dataset, filters: Filter[], binding: string): Promise<boolean> {
  const identity = table.recordIdentity!.columns;
  if (table.rows > KEY_MAP_ROWS || table.fecCompatibility) return false;
  const pruning = parquetFilter(filters, table.columns) as { $and?: unknown[] } | undefined;
  if (pruning?.$and?.length !== identity.length) return false;
  if (ordered?.binding !== binding) ordered = { binding, value: await identityOrdered(table, identity) };
  if (!ordered.value) return false;
  return (await plannedCandidateRows(table, filters)) <= ORDERED_CANDIDATE_MAX;
}

function rememberLookup(query: string, result: LookupResult) {
  const bytes = 256 + query.length * 2;
  if (bytes > MEMO_BYTES) return;
  while (memo.size && (memo.size >= MEMO_ENTRIES || memoBytes + bytes > MEMO_BYTES)) {
    const key = memo.keys().next().value!;
    memoBytes -= memo.get(key)!.bytes;
    memo.delete(key);
  }
  memo.set(query, { status: result.status, cursor: result.cursor, positions: [...result.positions], bytes });
  memoBytes += bytes;
}
export function completeIdentity(table:Dataset,filters:Filter[]):boolean {
  const identity=table.recordIdentity?.columns;
  return !!identity?.length && new Set(identity).size===identity.length && identity.length===filters.length &&
    filters.every(validFilter) && new Set(filters.map(f=>f.column)).size===filters.length &&
    identity.every(c=>!!c&&table.columns.some(column=>column.name===c)&&filters.some(f=>f.column===c&&!f.values)) &&
    allowedKey(table.id, identity.map(c => filters.find(f => f.column === c)!));
}
export async function bindLookupMembers(table:Dataset, signal?: AbortSignal):Promise<Dataset> {
  const members=[];
  for(const member of table.members) {
    if(member.etag&&!member.etag.startsWith('W/')){members.push(member);continue;}
    // Pin the served version once, then use If-Match for every key and detail range.
    signal?.throwIfAborted();
    const response=await fetch(member.url,{method:'HEAD',cache:'no-store',signal});
    const etag=response.headers.get('etag');
    if(!response.ok||!etag||etag.startsWith('W/')||Number(response.headers.get('content-length'))!==member.byteSize)throw new Error('This publication has no checked file version for an exact record lookup. Reload the catalog or show related records.');
    members.push({...member,etag});
  }
  return {...table,members};
}
/** Check current qualified keys before reading a single record's full fields. */
export async function lookupRecord(table:Dataset,filters:Filter[],cursor=0,previous:number[]=[],onProgress:(n:number)=>void=()=>{},maxScanRows=250000):Promise<LookupResult> {
  if(!completeIdentity(table,filters))throw new Error('This reference supplies a scope, not a complete record identity. Show related records.');
  if(!versionBound(table))throw new Error('This publication has no checked file version for an exact record lookup. Reload the catalog or show related records.');
  if(!Number.isSafeInteger(cursor)||cursor<0||previous.length>1||previous.some(p=>!Number.isSafeInteger(p)||p<0||p>=cursor))throw new Error('Invalid record lookup continuation.');
  if(maxScanRows>250000)throw new Error('Record lookup exceeds its bounded scan limit.');
  const result=await readPage({table,columns:filters.map(f=>f.column),filters,cursor,limit:2-previous.length,maxScanRows},onProgress);
  const positions=[...previous,...result.positions];
  if(positions.length>1)return {status:'ambiguous',cursor:result.cursor,positions};
  if(!result.done)return {status:'incomplete',cursor:result.cursor,positions};
  if(!positions.length)return {status:'missing',cursor:result.cursor,positions};
  const detail=await readPage({table,columns:table.columns.map(c=>c.name),filters:[],cursor:positions[0],limit:1});
  if(detail.positions[0]!==positions[0] || !qualifiedRow(table,filters,detail.rows[0]))throw new Error('The matched record is no longer readable in this publication.');
  return {status:'found',cursor:result.cursor,positions,row:detail.rows[0]};
}
function qualifiedRow(table:Dataset,filters:Filter[],row:Row) {
  return allowedKey(table.id,table.recordIdentity!.columns.map(c => filters.find(f => f.column === c)!),row);
}

export async function locateRecord(table:Dataset,filters:Filter[],cursor=0,previous:number[]=[],onProgress:(n:number)=>void=()=>{}):Promise<LookupResult> {
  if (!completeIdentity(table,filters) && filters.every(validFilter)) table = legacyCboTable(table,filters) ?? table;
  if(!completeIdentity(table,filters))throw new Error('This reference supplies a scope, not a complete record identity. Show related records.');
  if(!cursor&&previous.length)throw new Error('Invalid record lookup continuation.');
  const request=JSON.stringify([subjectBinding(table),table.recordIdentity!.columns,filters]);
  if(cursor && (!continuation||continuation.request!==request||continuation.cursor!==cursor||JSON.stringify(continuation.positions)!==JSON.stringify(previous)))throw new Error('This lookup continuation no longer matches its selected files. Restart the lookup.');
  const bound=cursor?continuation!.table:await bindLookupMembers(table);
  const binding=JSON.stringify([subjectBinding(bound),bound.recordIdentity!.columns]);
  if(memoBinding!==binding){memo.clear();memoBytes=0;memoBinding=binding;}
  const query=JSON.stringify(bound.recordIdentity!.columns.map(column=>filters.find(f=>f.column===column)));
  const saved=cursor===0?memo.get(query):undefined;
  if(saved){
    memo.delete(query);memoBytes-=saved.bytes;
    await renewTableVersion(bound);
    const result=await locatedDetail(bound,filters,saved.positions,saved.cursor);
    memo.set(query,saved);memoBytes+=saved.bytes;continuation=undefined;
    return result;
  }
  if (cursor === 0) {
    const indexed = await lookupKeyIndex(bound, filters);
    if (indexed) {
      continuation = undefined;
      if (indexed.positions.length === 1) {
        const result = await locatedDetail(bound, filters, indexed.positions, bound.rows);
        if (bound.members.length > 1) await renewTableVersion(bound);
        rememberLookup(query, result);
        return result;
      }
      await renewTableVersion(bound);
      const result: LookupResult = indexed.positions.length === 0
        ? { status: 'missing', cursor: bound.rows, positions: [] }
        : { status: 'ambiguous', cursor: bound.rows, positions: indexed.positions.slice(0, 2) };
      rememberLookup(query, result);
      return result;
    }
  }
  const pruned = cursor === 0 && await orderedByIdentity(bound, filters, binding);
  const cache = cursor === 0 && !pruned ? await recordKeyCache(bound, onProgress) : undefined;
  if(!cache){
    const result=await lookupRecord(bound,filters,cursor,previous,onProgress);
    continuation=result.status==='incomplete'?{request,table:bound,cursor:result.cursor,positions:[...result.positions]}:undefined;
    if(result.status!=='incomplete'){
      if (!(result.status === 'found' && bound.members.length === 1)) await renewTableVersion(bound);
      rememberLookup(query, result);
    }
    return result;
  }
  continuation=undefined;
  const key=identityKey(bound,filters);
  return locatedDetail(bound,filters,key===undefined?[]:cache.positions.get(key)??[],bound.rows);
}

async function locatedDetail(table:Dataset,filters:Filter[],witnesses:number[],cursor:number):Promise<LookupResult>{
  const positions=[...witnesses];
  if(!positions.length)return {status:'missing',cursor,positions};
  if(positions.length>1)return {status:'ambiguous',cursor,positions};
  const position=positions[0];
  const detail=await readPage({table,columns:table.columns.map(c=>c.name),filters,cursor:position,limit:1,maxScanRows:1});
  if(detail.positions[0]!==position || !qualifiedRow(table,filters,detail.rows[0]))throw new Error('The admitted locator no longer matches its exact subject key. Reload the catalog.');
  return {status:'found',cursor,positions,row:detail.rows[0]};
}
