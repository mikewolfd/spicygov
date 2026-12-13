import type {Collection,Dataset,Row} from './catalog';
import {profileLinks} from './profile-links';

type Read=(collection:Collection,href:string,signal:AbortSignal)=>Promise<{table:Dataset;row:Row}|undefined>;
const text=(v:unknown)=>typeof v==='string' ? v.trim() : '';
const person=(r?:Row)=>r && (text(r.name_official_full) ||
  [r.name_first,r.name_middle,r.name_last,r.name_suffix].map(text).filter(Boolean).join(' '));

// Small set of subjects whose identity answers the primary question on a direct
// visit. Lists use their own prepared rows and never call this per result.
export async function dashboardSubject(collection:Collection,table:Dataset,row:Row,signal:AbortSignal,read:Read) {
  async function related(from:Dataset,record:Row,field:string,target:string) {
    const route=profileLinks(collection,from)?.field(record,field);
    if (signal.aborted || route?.kind!=='profile' || route.id!==target) return;
    const hit=await read(collection,route.href,signal).catch(()=>undefined);
    if (!signal.aborted && hit?.table.id===target) return hit;
  }
  if (table.id==='member_votes' && !text(row.member_name)) {
    const member=await related(table,row,'bioguide_id','members');
    const name=person(member?.row);
    if (name) return {...row,member_name:name};
  }
  if (table.id==='court_opinions') {
    const [cluster,author]=await Promise.all([related(table,row,'cluster_id','court_opinion_clusters'),
      related(table,row,'author_id','court_people')]);
    const caption=text(cluster?.row.case_name)||text(cluster?.row.case_name_short);
    const name=person(author?.row);
    if (caption || name) return {...row,case_name:text(row.case_name)||caption,
      linked_author:text(row.author_str) ? undefined : name,case_filed:cluster?.row.date_filed,
      approximate_filing_date:cluster?.row.date_filed_is_approximate,court_id:cluster?.row.court_id};
  }
  if (table.id==='lobbying_filings' || table.id==='lobbying_activities') {
    const filing=table.id==='lobbying_filings' ? {table,row} : await related(table,row,'filing_uuid','lobbying_filings');
    if (!filing) return;
    const [client,registrant]=await Promise.all([related(filing.table,filing.row,'client_id','lobbying_clients'),
      related(filing.table,filing.row,'registrant_id','lobbying_registrants')]);
    const clientName=text(row.client_name) ? '' : text(client?.row.name);
    const registrantName=text(row.registrant_name) ? '' : text(registrant?.row.name);
    if (clientName || registrantName) return {...row,linked_client:clientName,linked_registrant:registrantName};
  }
}
