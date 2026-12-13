import {parquetReadObjects} from 'hyparquet';
import {compressors} from 'hyparquet-compressors';
import {uniqueTables, type Collection, type Row} from './catalog';
import calendar from './profile-calendar.v1.json' with {type:'json'};
import {congressLabel} from './profile-calendar';
import {boundedBody, sha256} from './prepared-objects';
import type {SectionPage} from './profile-types';
import {resolvedResult, type ScoreData} from './scorecard-results';

export type Period = {congress?:number; basis:string};
export type ScoreSection = {key:string; title:string; items:number[]};

// Session start years place an annual edition. A year that opens sessions of
// two Congresses places nothing.
const starts=new Map<number,Set<number>>(), years=new Map<number,number[]>();
for (const {congress,start} of calendar.sessions) {
  const year=Number(start.slice(0,4));
  starts.set(year,(starts.get(year)??new Set()).add(congress));
  const [first=year,last=year]=years.get(congress)??[];
  years.set(congress,[Math.min(first,year),Math.max(last,year)]);
}

const text=(v:unknown)=>typeof v==='string' ? v.trim() : '';
function stated(v:unknown) {
  const n=/^(\d{1,3})(?:(?:st|nd|rd|th) congress)?$/i.exec(text(v));
  return n ? Number(n[1]) : undefined;
}

/**
 * Place an edition from the publisher's stated fields only, never its title or ID.
 * A stated Congress wins. Otherwise an edition year counts only when no stated
 * span or period points anywhere else.
 */
export function editionPeriod(edition:Row):Period {
  const span=text(edition.timespan_text);
  const other={basis:span ? 'Publisher period: '+span : 'No single Congress stated'};
  if (text(edition.congress_text)) {
    const congress=stated(edition.congress_text);
    return congress ? {congress,basis:'Congress stated by the publisher'} : other;
  }
  const year=text(edition.year_text);
  const [congress,...more]=/^\d{4}$/.test(year) ? starts.get(Number(year))??[] : [];
  if (!congress || more.length) return other;
  // A span in words ("over the past eight years") cannot confirm the edition year.
  if (span && (!/\d/.test(span) || (span.match(/\b\d{4}\b/g)??[]).some(y=>y!==year))) return other;
  const periods=Array.isArray(edition.periods) ? edition.periods as Row[] : [];
  if (periods.some(p=>(text(p?.congress_text) && stated(p.congress_text)!==congress) ||
      (text(p?.year_text) && text(p.year_text)!==year))) return other;
  return {congress,basis:'Placed by edition year '+year};
}

/** Read the selected scorecards file once. Any doubt returns nothing, and the list stays ungrouped. */
export async function loadEditions(collection:Collection, signal:AbortSignal) {
  const table=uniqueTables(collection.tables).get('scorecards');
  const [file]=table?.members??[];
  if (!table || table.metadataState!=='current' || table.recordsAvailable===false ||
      table.members.length!==1 || (table.memberCount??1)!==1 || !file.sha256) return;
  const response=await fetch(file.url,{signal,redirect:'error'});
  if (response.status!==200 || response.redirected) return;
  const bytes=await boundedBody(response,file.byteSize);
  if (!bytes || bytes.length!==file.byteSize || 'sha256:'+await sha256(bytes)!==file.sha256) return;
  signal.throwIfAborted();
  const rows=await parquetReadObjects({file:bytes.slice().buffer,compressors,
    columns:['scorecard_id','congress_text','year_text','timespan_text','periods']});
  const editions=new Map<string,Period>();
  for (const row of rows) if (text(row.scorecard_id)) editions.set(row.scorecard_id,editionPeriod(row));
  if (rows.length===file.rows && editions.size===rows.length) return editions;
}

/**
 * Group one complete list: Congresses newest first, then editions without a
 * single Congress, then matches whose result was not verified. A partial page
 * would show a Congress with editions missing, so it stays ungrouped. Items are
 * row positions, so the caller's link checks stay attached to their rows.
 */
export function scoreSections(table:string, page:SectionPage|undefined, data:ScoreData|'loading'|undefined):ScoreSection[]|undefined {
  if (!/^scorecard_(member|item)_links$/.test(table) || page?.status!=='ready' || !page.done || page.hasPrevious ||
      !page.rows.length || !data || data==='loading' || !data.editions) return;
  const {rows}=page, {editions}=data;
  const groups=new Map<number,{name:string; i:number}[]>();
  rows.forEach((row,i)=>{
    const r=resolvedResult(data,row);
    const key=!r ? -1 : editions.get(String(row.scorecard_id))?.congress ?? 0;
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
