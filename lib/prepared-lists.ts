import {uniqueTables, type Collection, type Dataset, type Row} from './catalog';
import {filterKey} from './filter-values';
import {hash, loadObject, pinned, PublicationChanged, shape} from './prepared-objects';
import {currentSources} from './prepared-tables';
import {canonicalKey, precedes} from './profile-blocks';
import {profileForRow, profileRoute} from './profile-keys';
import type {ProfileSection} from './profile-types';
import {DATA_BASE, object, size} from './publication-evidence';
import grammar from './source-link-grammar.json' with {type:'json'};

const rollStrings = ['vote_id','chamber','roll_number','vote_date','vote_day','question','result',
  'vote_title','vote_question_text','vote_desc','bill_id'];
const tallies = ['conflict_count','yea','nay','present','not_voting'];
const strings = (...fields:string[]) => Object.fromEntries(fields.map(name=>[name,'VARCHAR']));
const tables: Record<string,{family:string; key:string[]; fields:Record<string,string>}> = {
  members: {family:'members',key:['bioguide_id'],fields:strings('bioguide_id')},
  committees: {family:'committee-rosters',key:['system_code'],fields:strings('system_code')},
  congress_bills: {family:'bill-family',key:['bill_id'],fields:strings('bill_id','title','introduced_date')},
  bill_cosponsors: {family:'bill-family',key:['bill_id','cosponsor_index'],fields:{
    ...strings('bill_id','bioguide_id','sponsorship_date','sponsorship_withdrawn_date'),cosponsor_index:'BIGINT'}},
  bill_committees: {family:'bill-family',key:['bill_id','system_code'],fields:strings('bill_id','system_code','chamber')},
  member_votes: {family:'roll-call-votes',key:['vote_id','member_key'],fields:
    strings('vote_id','member_key','bioguide_id','position','vote_date','chamber','roll_number')},
  roll_call_votes: {family:'roll-call-votes',key:['vote_id'],fields:{
    ...strings(...rollStrings),...Object.fromEntries(tallies.map(name=>[name,'BIGINT'])),
    documents:'STRUCT(congress BIGINT, "name" VARCHAR, nomination_id VARCHAR, number VARCHAR, short_title VARCHAR, title VARCHAR, "type" VARCHAR)[]',
    amendments:'STRUCT(number VARCHAR, purpose VARCHAR, to_amendment_number VARCHAR, to_amendment_to_amendment_number VARCHAR, to_document_number VARCHAR, to_document_short_title VARCHAR)[]'}},
};

// First edge selects the list in reverse. Additional forward edges supply its subject.
const detail = 'roll_call_votes.vote_id';
const edges: Record<string,[string,string][]> = {
  'member_votes.bioguide_id': [['member_votes','members'],['member_votes','roll_call_votes'],['roll_call_votes','congress_bills']],
  'bill_cosponsors.bioguide_id': [['bill_cosponsors','members'],['bill_cosponsors','congress_bills']],
  'bill_committees.system_code': [['bill_committees','committees'],['bill_committees','congress_bills']],
  'roll_call_votes.bill_id': [['roll_call_votes','congress_bills']],
  [detail]: [['roll_call_votes','congress_bills']],
};

export function dashboardListId(parent:Dataset, section:ProfileSection):string|undefined {
  const {table,filters,preparedIndex:id} = section;
  if (!id || id===detail || !Object.hasOwn(edges,id) || section.unavailable !== undefined ||
      section.id!==table.id || filters.length!==1 || !shape(filters[0],['column','value']) ||
      id!==table.id+'.'+filters[0].column || parent.id!==edges[id][0][1]) return;
  if (profileRoute(parent,filters).kind==='profile') return id;
}

function qualified(collection:Collection, id:string) {
  return edges[id].every(([child,parent],i)=>{
    const field = tables[parent].key[0];
    const matches = collection.joins.filter(j=>j.child===child && j.parent===parent &&
      j.child_columns.length===1 && j.child_columns[0]===field && j.parent_columns.length===1 && j.parent_columns[0]===field);
    const [join] = matches;
    return matches.length===1 && join.direction===undefined && join.completeKey?.parent===true &&
      join.normalization===undefined && join.child_filter===undefined && join.directions?.forward?.available===true &&
      (i>0 || id===detail || join.directions.reverse?.available===true);
  });
}

const months = 'January February March April May June July August September October November December'.split(' ');
// Use the published local clock, with no browser time zone conversion or inferred midnight.
function minutes(date:string, day:string) {
  if (!filterKey(day,'DATE')) return;
  const [year,month,number] = day.split('-');
  const name = months[Number(month)-1];
  if (date.toUpperCase()===Number(number)+'-'+name.slice(0,3).toUpperCase()+'-'+year) return -1;
  const match = /^([A-Za-z]+) (\d{1,2}), (\d{4})(?:, +(0?[1-9]|1[0-2]):([0-5]\d) (AM|PM))?$/.exec(date);
  if (!match || match[1]!==name || Number(match[2])!==Number(number) || match[3]!==year) return;
  return match[4] ? Number(match[4])%12*60+Number(match[5])+(match[6]==='PM'?720:0) : -1;
}

const text = (v:unknown):v is string => typeof v==='string';
const optional = (v:unknown) => v===null || text(v);
const date = (v:unknown) => v===null || v==='' || text(v) && !!filterKey(v,'DATE');
const bill = new RegExp('^'+grammar.billIdentity+'½?$');
const rollFields = [...rollStrings,...tallies,'bill_title','document_titles','amendment_titles'];
type Order = [string,number,number,string,string,number];

function rollOrder(roll:unknown, member:string):Order|undefined {
  if (!shape(roll,rollFields) || !rollStrings.every(k=>optional(roll[k])) ||
      !tallies.every(k=>roll[k]===null || size(roll[k])) || !optional(roll.bill_title) ||
      !['document_titles','amendment_titles'].every(k=>Array.isArray(roll[k]) && roll[k].every(text))) return;
  const {vote_id,vote_day,vote_date,roll_number,bill_id} = roll;
  if (!text(vote_id) || !text(vote_day) || !text(vote_date)) return;
  const identity = /^(\d+)-(house|senate)-(\d+)-(\d+)$/.exec(vote_id);
  const time = minutes(vote_date,vote_day);
  if (!identity || identity[2]!==roll.chamber || identity[4]!==roll_number || !size(Number(roll_number)) ||
      time===undefined || (bill_id && (!text(bill_id) || bill.exec(bill_id)?.[1]!==identity[1])) ||
      ((!bill_id || roll.conflict_count!==0) && roll.bill_title)) return;
  return [vote_day,time,Number(roll_number),vote_id,member,0];
}

function order(table:string, row:Row):Order|undefined {
  if (table==='roll_call_votes') return rollOrder(row,'');
  if (table==='member_votes') {
    if (!shape(row,['bioguide_id','vote_id','member_key','position','vote_date','roll']) ||
        !text(row.member_key) || !optional(row.position) || !object(row.roll) ||
        row.roll.vote_id!==row.vote_id || row.roll.vote_date!==row.vote_date) return;
    return rollOrder(row.roll,row.member_key);
  }
  if (!text(row.bill_id) || !bill.test(row.bill_id) || !optional(row.bill_title)) return;
  if (table==='bill_cosponsors') {
    if (!shape(row,['bioguide_id','bill_id','cosponsor_index','sponsorship_date','sponsorship_withdrawn_date','bill_title']) ||
        !size(row.cosponsor_index) || !date(row.sponsorship_date) || !date(row.sponsorship_withdrawn_date)) return;
    const index = row.cosponsor_index;
    row.cosponsor_index = BigInt(index);
    return [String(row.sponsorship_date??''),0,0,row.bill_id,'',index];
  }
  if (shape(row,['system_code','bill_id','chamber','bill_title','introduced_date']) &&
      optional(row.chamber) && date(row.introduced_date)) return [String(row.introduced_date??''),0,0,row.bill_id,'',0];
}

const utf8 = new TextEncoder();
function ordered(a:Order,b:Order) {
  if (a[0]!==b[0]) return a[0]>b[0]; // ISO dates descending, absent dates last
  if (a[1]!==b[1]) return a[1]>b[1];
  if (a[2]!==b[2]) return a[2]>b[2];
  for (const i of [3,4] as const)
    if (a[i]!==b[i]) return precedes(utf8.encode(a[i]),utf8.encode(b[i]));
  return a[5]<b[5];
}

function validate(result:unknown, table:Dataset, field:string, parent:string, page:number, direct:boolean) {
  if (!shape(result,['parent','page','count','rows']) || result.parent!==parent || result.page!==page) return;
  const {rows,count} = result;
  const offset = page*10;
  if (!size(count) || count>table.rows || (direct && count!==1) || (page>0 && offset>=count) ||
      !Array.isArray(rows) || rows.length!==Math.min(10,count-offset)) return;
  const seen = new Set<string>();
  let previous:Order|undefined;
  for (const row of rows) {
    if (!object(row) || row[field]!==parent) return;
    const next = order(table.id,row);
    const route = profileForRow(table,row);
    if (!next || (previous && !ordered(previous,next)) || route.kind!=='profile' || seen.has(route.href)) return;
    previous = next;
    seen.add(route.href);
  }
  return {rows:rows as Row[],count,offset,done:offset+rows.length===count};
}

export async function readDashboardPage(collection:Collection, parent:Dataset, section:ProfileSection|undefined,
  value:string, page:number, pin:string, signal:AbortSignal) {
  try {
    const id = section ? dashboardListId(parent,section) : parent.id==='roll_call_votes' ? detail : undefined;
    if (!id || signal.aborted || !hash(pin) || !size(page) || (section ? section.filters[0].value!==value : page!==0) ||
        !qualified(collection,id)) return;
    const table = section?.table ?? parent;
    const selected = uniqueTables(collection.tables);
    const key = canonicalKey(['VARCHAR','INTEGER'],[value,String(page)]);
    if (!key || selected.get(parent.id)!==parent || selected.get(table.id)!==table) return;
    const root = await loadObject(pin,signal,'prepared-tables');
    if (!shape(root,['version','policy','sources','roots']) || root.version!==1 || root.policy!=='dashboard-lists-1' ||
        !shape(root.sources,Object.keys(tables)) || !shape(root.roots,Object.keys(edges)) ||
        !Object.values(root.roots).every(hash)) return;
    const sources:Dataset[] = [], etags:Record<string,string> = {};
    for (const name of new Set(edges[id].flat())) {
      const source = root.sources[name], dataset = selected.get(name);
      const {family,key,fields} = tables[name];
      if (!dataset || dataset.family!==family || dataset.memberManifest || (dataset.memberCount??1)!==1 ||
          !object(source) || !pinned(dataset,source,key,fields) || !source.sha256.startsWith('sha256:') ||
          !source.artifactDigest.startsWith('sha256:')) return;
      const prefix = 'generations/'+family+'/'+source.artifactDigest.slice(7);
      if (dataset.prefix!==prefix || source.url!==DATA_BASE+'/'+prefix+'/'+name+'.parquet') return;
      sources.push(dataset);
      etags[name] = source.etag;
    }
    const {readParquetProfile} = await import('./profile-parquet');
    const payload = await readParquetProfile(id,root.roots[id] as string,key,'prepared-tables',signal,6);
    const pageData = validate(payload,table,id.split('.')[1],value,page,id===detail);
    if (pageData && await currentSources(sources,etags,signal,true)) return pageData;
  } catch (error) {
    if (error instanceof PublicationChanged) throw error;
  }
}
