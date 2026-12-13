import {publicationDate, uniqueTables, type Collection, type Dataset, type Row} from './catalog';
import {makeHref} from './explorer-location';
import {validateFilterValue} from './filter-values';
import {profileDisposition, profileForRow} from './profile-keys';
import calendar from './profile-calendar.v1.json' with {type:'json'};

type Service = {links:{congress:number;label:string;href:string}[]; note?:string};
const plural = new Intl.PluralRules('en',{type:'ordinal'});
const suffix:Record<string,string> = {one:'st',two:'nd',few:'rd'};

export const congressLabel=(congress:number)=>congress+(suffix[plural.select(congress)]??'th')+' Congress';

function current(table: Dataset | undefined, first: string, second: string): table is Dataset {
  // A refreshed roster can be published ahead of its compatible descriptions.
  // The calendar itself must still be current and match the complete digest.
  return !!table && (table.metadataState==='current' || (table.id==='member_terms' &&
    table.metadataState==='older-publication' && ['term_type','term_start','term_end'].every(name=>
      table.columns.some(c=>c.name===name && c.type==='VARCHAR')))) &&
    profileDisposition(table).kind==='record' &&
    table.recordIdentity?.columns.length===2 && table.recordIdentity.columns[0]===first &&
    table.recordIdentity.columns[1]===second;
}

function matchesCalendar(table:Dataset) {
  const [file]=table.members;
  return calendar.version===1 && table.artifactDigest===calendar.artifactDigest &&
    table.published===calendar.published && table.members.length===1 && (table.memberCount??1)===1 &&
    file.url===calendar.file.url && file.sha256===calendar.file.sha256 &&
    file.rows===calendar.file.rows && table.rows===file.rows &&
    file.byteSize===calendar.file.byteSize && table.bytes===file.byteSize &&
    table.columns.some(c=>c.name==='congress' && c.type==='INTEGER') &&
    table.columns.some(c=>c.name==='session' && c.type==='VARCHAR');
}

function date(value:unknown):value is string {
  return typeof value==='string' && validateFilterValue(value,'DATE').ok;
}

/** A service term can intersect multiple Congresses. A Congress alone is a filter, never a session key. */
export function serviceCongresses(collection:Collection,row:Row):Service {
  const tables=uniqueTables(collection.tables);
  const terms=tables.get('member_terms'), sessions=tables.get('congress_sessions');
  if (!current(terms,'bioguide_id','term_index') || profileForRow(terms,row).kind!=='profile' ||
      !current(sessions,'congress','session') || !matchesCalendar(sessions))
    return {links:[],note:'Congress links could not be verified for this publication.'};
  const {term_type:type,term_start:start,term_end:end}=row;
  if (!date(start) || !date(end) || start>=end)
    return {links:[],note:'The service dates are incomplete or invalid.'};
  const chamber=type==='sen'?'senate':type==='rep'?'house':undefined;
  if (!chamber) return {links:[],note:'The chamber is unknown.'};

  // Both ranges are half-open. Valid YYYY-MM-DD strings sort in calendar order.
  const numbers=new Set<number>();
  let missing=false, limited=false;
  for (const session of calendar.sessions) {
    if (session.chamber!=='both' && session.chamber!==chamber || session.start>=end) continue;
    if (!session.end) {
      if (start<=session.start) missing=true;
      continue;
    }
    if (start>=session.end) continue;
    numbers.add(session.congress);
    if (session.open && end>session.end) limited=true;
  }
  const links=Array.from(numbers,congress=>({
    congress,
    label:congressLabel(congress),
    href:makeHref({id:'congress_sessions',view:'records',cursor:0,filters:[{column:'congress',value:String(congress)}]}),
  }));
  const note=missing ? 'Sessions without a stated end date were excluded.' :
    limited ? 'Session dates verified through '+publicationDate(calendar.published)+'.' :
    links.length ? undefined : 'No overlapping session could be verified.';
  return {links,note};
}
