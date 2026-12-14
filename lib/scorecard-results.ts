import {uniqueTables, type Collection, type Row} from './catalog';
import {parseExact} from './exact-json';
import {hash, preparedBase, scorecardBody, sha256, shape} from './prepared-objects';
import {object} from './publication-evidence';
import calendar from './profile-calendar.v1.json' with {type:'json'};
import {congressLabel} from './profile-calendar';
import type {Section} from './profile-sections';
import type {SectionPage} from './profile-types';

type Kind = 'members' | 'bills' | 'votes' | 'editions';
export type ScoreRequest = {kind:Kind; id:string};
/** A subject's results, plus links to an older snapshot of their edition, which have no results. */
export type ScoreData = ScoreRequest & {rows: Row[]; stale: Row[]};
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

async function fetchFile(id: string) {
  const base = preparedBase ? preparedBase+'/prepared-tables/' : '/scorecard-results/';
  const result = await fetch(base+id+'.json',{signal:AbortSignal.timeout(15000),redirect:'error'});
  if (result.status !== 200 || result.redirected) return;
  const bytes = await scorecardBody(result);
  if (!bytes || await sha256(bytes) !== id) return;
  return parseExact(new TextDecoder('utf-8',{fatal:true}).decode(bytes), true, {maxDepth:8});
}

// Files are named by their digest, so one verified read serves the list and its
// results. Failures are not kept. The least recently used entries leave first.
const files = new Map<string,Promise<unknown>>();
function read(id: unknown, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  if (!hash(id)) return Promise.resolve(undefined);
  let file = files.get(id);
  if (file) files.delete(id);
  else {
    const loading = file = fetchFile(id).catch(() => undefined);
    file.then(value => { if (value === undefined && files.get(id) === loading) files.delete(id); });
  }
  files.set(id, file);
  if (files.size > 64) files.delete(files.keys().next().value!);
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, {once:true});
    file.then(resolve).finally(() => signal.removeEventListener('abort', stop));
  });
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
const edition = (r: Row) => optionalText(r,'publisher','edition') && typeof r.basis==='string' &&
  (r.congress===null || (Number.isSafeInteger(r.congress) && (r.congress as number) > 0));
const linkKeys: Record<Exclude<Kind,'editions'>,string[]> = {members:['scorecard_id','publisher_member_key'], bills:['scorecard_id','item_id','reference_id'],
  votes:['scorecard_id','item_id','reference_id']};
function validRows(kind:Kind, rows:unknown, stale:unknown) {
  if (!Array.isArray(rows)) return false;
  if (kind==='editions') {
    const [r]=rows;
    return rows.length===1 && object(r) && edition(r) &&
      unique(r.metrics,['metric_id'],metric) && unique(r.items,['item_id'],item) &&
      unique(r.members,['publisher_member_key'],m=>optionalText(m,'name'));
  }
  const keys=linkKeys[kind];
  const result=kind==='members' ? (r:Row)=>edition(r) &&
    unique(r.ratings,['metric_id'],m=>metric(m) && optionalText(m,'value','rank','status')) : (r:Row)=>edition(r) && item(r);
  // A result and a stale link never share an identity.
  if (!Array.isArray(stale) || rows.length+stale.length===0) return false;
  const staleSet=new Set(stale);
  return unique([...rows,...stale],keys,r=>staleSet.has(r) ? shape(r,keys) : result(r));
}

/** A subject's results from the selected release. Absence from a current manifest means no resolved links. */
export async function loadScores(pin:string, versions:string, target:ScoreRequest, signal:AbortSignal):Promise<ScoreData|undefined> {
  const manifest=await read(pin,signal);
  if (!shape(manifest,['version','sources','members','bills','votes','editions']) || manifest.version!==2 ||
      !shape(manifest.sources,sources)) return;
  const files=manifest.sources;
  if (!sources.every(id=>typeof files[id]==='string' && /^sha256:[a-f0-9]{64}$/.test(files[id] as string)) ||
      sources.map(id=>files[id]).join('|')!==versions) return;
  const index=manifest[target.kind];
  if (!object(index)) return;
  if (!Object.hasOwn(index,target.id)) return target.kind==='editions' ? undefined : {...target,rows:[],stale:[]};
  const file=await read(index[target.id],signal);
  const editions=target.kind==='editions';
  if (!shape(file,editions ? ['kind','id','rows'] : ['kind','id','rows','stale']) || file.kind!==target.kind ||
      file.id!==target.id || !validRows(target.kind,file.rows,editions ? [] : file.stale)) return;
  return {...target,rows:file.rows as Row[],stale:editions ? [] : file.stale as Row[]};
}

const lists: Record<string,Kind> = {resolved_scorecard_member_links_members:'members',
  resolved_scorecard_item_links_congress_bills:'bills', resolved_scorecard_item_links_roll_call_votes:'votes'};
const subjects: Record<Exclude<Kind,'editions'>,string> = {members:'bioguide_id', bills:'bill_id', votes:'vote_id'};

const single = (list: string[] | undefined, value: string) => list?.length === 1 && list[0] === value;

// The release applies one recipe: a resolved link whose own field equals the subject.
// Any other recipe under the same name must be read by the reader.
function releaseRecipe(section:Section, parent:string|undefined, field:string, id:string) {
  const {navigation:nav,connection}=section, target=connection && nav?.targets[connection.target];
  const [guard]=target?.guards ?? [], [key]=target?.keys ?? [], [part]=key?.parts ?? [];
  if (section.unavailable || !target || nav!.mode!=='row' || nav!.source!==section.table.id ||
      target.table!==parent || !single(target.columns,field) ||
      target.guards.length!==1 || guard.from!=='row' || !single(guard.path,'resolution_status') ||
      !single(guard.values,'resolved') || guard.pattern || guard.sameAs || guard.transform || guard.literal!==undefined ||
      target.keys.length!==1 || key.parts.length!==1 || part.from!=='row' || !single(part.path,field) ||
      part.transform || part.literal!==undefined) return false;
  try {
    return !key.pattern || new RegExp(`^(?:${key.pattern})$`).test(id);
  } catch {
    return false;
  }
}

/**
 * A subject's complete resolved scorecard list as reader rows, built from the
 * selected release instead of scanning the links. Undefined means use the reader.
 */
export async function scorecardPage(pin:string, collection:Collection, parent:string|undefined, row:Row|null,
  section:Section, signal:AbortSignal):Promise<{rows:Row[]; scores:ScoreData}|undefined> {
  const target=scoreRequest(parent,row,section.table.id);
  if (!target || target.kind==='editions' || lists[section.navigation?.id ?? '']!==target.kind ||
      !single(section.connection?.values,target.id) || !releaseRecipe(section,parent,subjects[target.kind],target.id)) return;
  const scores=await loadScores(pin,scoreVersions(collection),target,signal);
  const keys=linkKeys[target.kind], subject=subjects[target.kind];
  return scores && {scores, rows:scores.rows.concat(scores.stale).map(r=>({...Object.fromEntries(keys.map(k=>[k,r[k]])),
    [subject]:target.id, resolution_status:'resolved'}))};
}

/** The verified result for one reader row. Only an exact resolved match to the selected subject counts. */
export function resolvedResult(data:ScoreData|'loading'|undefined, row:Row) {
  if (!data || data==='loading' || row.resolution_status!=='resolved') return;
  if (data.kind==='members' && data.id===row.bioguide_id)
    return data.rows.find(r=>r.scorecard_id===row.scorecard_id && r.publisher_member_key===row.publisher_member_key);
  if ((data.kind==='bills' && data.id===row.bill_id) || (data.kind==='votes' && data.id===row.vote_id))
    return data.rows.find(r=>r.scorecard_id===row.scorecard_id && r.item_id===row.item_id && r.reference_id===row.reference_id);
}

/**
 * A published rating as display text. A percent sign the publisher already wrote
 * is kept and never doubled. A float with more than two decimal digits is a
 * computed ratio (5.2631578947368425), shown to one place; `13.33` is as published.
 */
export function ratingValue(value:unknown, unit:unknown) {
  const v=String(value??'').trim();
  const m=/^([+-]?)(\d+(?:\.\d+)?|\.\d+)\s*(%?)$/.exec(v);
  if (!m) return v;
  const [,sign,digits,percent]=m;
  const decimals=digits.split('.')[1]?.length ?? 0;
  const n=sign+(decimals>2 ? String(Number(Number(digits).toFixed(1))) : digits);
  const u=String(unit??'').trim();
  if (percent || /^(%|percent|percentage)$/i.test(u)) return n+'%';
  return /^(points|votes)$/i.test(u) ? n+' '+u : n;
}

const acronyms=/^(acu|cpac|aclu|nra|lcv|ila|hrc|naacp)$/;
/**
 * Some publishers name a metric by its API path (`acuLifetimeRatings.acuVotes`).
 * Only such a raw dotted identifier is rewritten: `ACU Lifetime Votes`.
 */
export function metricName(name:unknown) {
  const raw=String(name??'').trim();
  if (!/^[a-z][A-Za-z0-9]*\.[A-Za-z0-9.]+$/.test(raw)) return raw;
  const parts=raw.split('.').filter(Boolean).map(p=>p.replace(/([a-z0-9])([A-Z])/g,'$1 $2').toLowerCase().split(' '));
  // The collection a metric sits in ("ratings") says nothing the metric itself does not.
  const words=parts.flatMap((p,i)=>i<parts.length-1 && p.length>1 ? p.filter(w=>!/^(ratings?|scores?)$/.test(w)) : p);
  return words.filter((w,i)=>words.indexOf(w)===i)
    .map(w=>acronyms.test(w) ? w.toUpperCase() : w[0].toUpperCase()+w.slice(1)).join(' ');
}

export function scorecardItemTitle(row:Row) {
  const title=String(row.title??'').trim();
  if (title) return title;
  const roll=String(row.roll_number_text??'').trim();
  return roll ? [row.chamber_text,'roll call',roll].filter(Boolean).join(' ') : '';
}

export type ScoreSection = {key:string; title:string; items:number[]};
const years=new Map<number,number[]>();
for (const {congress,start} of calendar.sessions) {
  const year=Number(start.slice(0,4));
  const [first=year,last=year]=years.get(congress)??[];
  years.set(congress,[Math.min(first,year),Math.max(last,year)]);
}
const text=(v:unknown)=>typeof v==='string' ? v.trim() : '';

/**
 * Group one complete list: Congresses newest first, then editions without a
 * single Congress, then matches whose result was not verified. A partial page
 * would show a Congress with editions missing, so it stays ungrouped. Items are
 * row positions, so the caller's link checks stay attached to their rows.
 */
export function scoreSections(table:string, page:SectionPage|undefined, data:ScoreData|'loading'|undefined):ScoreSection[]|undefined {
  if (!/^scorecard_(member|item)_links$/.test(table) || page?.status!=='ready' || !page.done || page.hasPrevious ||
      !page.rows.length || !data || data==='loading') return;
  const groups=new Map<number,{name:string; i:number}[]>();
  page.rows.forEach((row,i)=>{
    const r=resolvedResult(data,row);
    const key=!r ? -1 : (r.congress as number|null) ?? 0;
    const name=r ? [r.publisher,r.edition,r.title].map(text).join('\n') : '';
    const list=groups.get(key);
    if (list) list.push({name,i}); else groups.set(key,[{name,i}]);
  });
  return [...groups].sort(([a],[b])=>b-a).map(([key,list])=>{
    const [first,last]=years.get(key)??[];
    return {key:String(key),
      title:key>0 ? congressLabel(key)+(first ? ' · '+first+(last===first ? '' : '–'+last) : '') :
        key ? 'Not verified for this publication' : 'No single Congress',
      items:list.sort((a,b)=>a.name.localeCompare(b.name,'en') || a.i-b.i).map(x=>x.i)};
  });
}
