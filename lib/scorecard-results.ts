import {uniqueTables, type Collection, type Row} from './catalog';
import {parseExact} from './exact-json';
import {hash, preparedBase, scorecardBody, sha256, shape} from './prepared-objects';
import {object} from './publication-evidence';
import type {Period} from './scorecard-editions';

type Kind = 'members' | 'bills' | 'votes' | 'editions';
export type ScoreRequest = {kind:Kind; id:string};
export type ScoreData = ScoreRequest & {rows: Row[]; editions?: Map<string,Period>};
const sources = ['scorecards','scorecard_members','scorecard_member_links','scorecard_member_ratings',
  'scorecard_metrics','scorecard_items','scorecard_item_links'];

export function scoreRequest(table: string | undefined, row: Row | null, section?: string): ScoreRequest | undefined {
  if (!row) return;
  if (table === 'members' && section === 'scorecard_member_links') return request('members',row.bioguide_id);
  if (table === 'congress_bills' && section === 'scorecard_item_links') return request('bills',row.bill_id);
  if (table === 'roll_call_votes' && section === 'scorecard_item_links') return request('votes',row.vote_id);
  if (table?.startsWith('scorecard') && !table.endsWith('_links')) return request('editions',row.scorecard_id);
}
function request(kind: Kind,id: unknown) {
  if (typeof id === 'string' && id.trim()) return {kind,id};
}

export function scoreVersions(collection: Collection) {
  const tables = uniqueTables(collection.tables);
  return sources.map(id=>{
    const table=tables.get(id);
    if (table && table.metadataState==='current' && table.recordsAvailable!==false &&
        table.members.length===1 && (table.memberCount??1)===1) return table.members[0].sha256;
  }).join('|');
}

async function read(id: unknown, signal: AbortSignal) {
  if (!hash(id)) return;
  const base = preparedBase ? preparedBase+'/prepared-tables/' : '/scorecard-results/';
  const result = await fetch(base+id+'.json',{signal,redirect:'error'});
  if (result.status !== 200 || result.redirected) return;
  const bytes = await scorecardBody(result);
  if (!bytes || await sha256(bytes) !== id) return;
  signal.throwIfAborted();
  return parseExact(new TextDecoder('utf-8',{fatal:true}).decode(bytes), true, {maxDepth:8});
}

const key = (v: unknown) => typeof v==='string' && !!v.trim();
const optionalText = (row: Row, ...fields:string[]) => fields.every(k=>row[k]===null || typeof row[k]==='string');
function unique(rows: unknown, columns: string[], test:(row:Row)=>boolean) {
  if (!Array.isArray(rows)) return false;
  const keys = new Set<string>();
  return rows.every(row=>{
    if (!object(row) || !columns.every(k=>key(row[k])) || !test(row)) return false;
    const id=JSON.stringify(columns.map(k=>row[k]));
    if (keys.has(id)) return false;
    keys.add(id);
    return true;
  });
}
const metric = (r: Row) => (r.primary===null || typeof r.primary==='boolean') && optionalText(r,'name','unit','period');
const item = (r: Row) => optionalText(r,'title','kind','date','position') && (r.roll===undefined || key(r.roll));
const edition = (r: Row) => optionalText(r,'publisher','edition');
function validRows(kind:Kind, rows:unknown) {
  if (!Array.isArray(rows) || !rows.length) return false;
  if (kind==='editions') {
    const [r]=rows;
    return rows.length===1 && object(r) && edition(r) &&
      unique(r.metrics,['metric_id'],metric) && unique(r.items,['item_id'],item) &&
      unique(r.members,['publisher_member_key'],m=>optionalText(m,'name'));
  }
  if (kind==='members') return unique(rows,['scorecard_id','publisher_member_key'],r=>edition(r) &&
    unique(r.ratings,['metric_id'],m=>metric(m) && optionalText(m,'value','rank','status')));
  return unique(rows,['scorecard_id','item_id','reference_id'],r=>edition(r) && item(r));
}

// The reader still selects and qualifies every row. The supplement supplies only displayed facts.
export async function loadScores(pin:string, versions:string, target:ScoreRequest, signal:AbortSignal):Promise<ScoreData|undefined> {
  const manifest=await read(pin,signal);
  if (!shape(manifest,['version','sources','members','bills','votes','editions']) || manifest.version!==1 ||
      !shape(manifest.sources,sources)) return;
  const files=manifest.sources;
  if (!sources.every(id=>typeof files[id]==='string' && /^sha256:[a-f0-9]{64}$/.test(files[id] as string)) ||
      sources.map(id=>files[id]).join('|')!==versions) return;
  const index=manifest[target.kind];
  if (!object(index) || !Object.hasOwn(index,target.id)) return;
  const file=await read(index[target.id],signal);
  if (!shape(file,['kind','id','rows']) || file.kind!==target.kind || file.id!==target.id ||
      !validRows(target.kind,file.rows)) return;
  return {...target,rows:file.rows as Row[]};
}

/** The verified result for one reader row. Only an exact resolved match to the selected subject counts. */
export function resolvedResult(data:ScoreData|'loading'|undefined, row:Row) {
  if (!data || data==='loading' || row.resolution_status!=='resolved') return;
  if (data.kind==='members' && data.id===row.bioguide_id)
    return data.rows.find(r=>r.scorecard_id===row.scorecard_id && r.publisher_member_key===row.publisher_member_key);
  if ((data.kind==='bills' && data.id===row.bill_id) || (data.kind==='votes' && data.id===row.vote_id))
    return data.rows.find(r=>r.scorecard_id===row.scorecard_id && r.item_id===row.item_id && r.reference_id===row.reference_id);
}

export function ratingValue(value:unknown, unit:unknown) {
  const v=String(value??'').trim();
  if (!v || !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v)) return v;
  const u=String(unit??'').trim();
  if (/^(%|percent|percentage)$/i.test(u)) return v+'%';
  return /^(points|votes)$/i.test(u) ? v+' '+u : v;
}

export function scorecardItemTitle(row:Row) {
  const title=String(row.title??'').trim();
  if (title) return title;
  const roll=String(row.roll_number_text??'').trim();
  return roll ? [row.chamber_text,'roll call',roll].filter(Boolean).join(' ') : '';
}
