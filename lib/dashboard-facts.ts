import {ensureTableMembers,uniqueTables,type Collection,type Dataset,type Row} from './catalog';
import {hash,loadObject,sha256,shape} from './prepared-objects';
import {profileForRow} from './profile-keys';
import {canonicalKey} from './profile-blocks';
import {object} from './publication-evidence';
import fields from './dashboard-fields.json' with {type:'json'};

const local:Record<string,string[]>=fields;
const families=['house_mailing_summary','house_financial_summary','house_allowance_summary',
  'house_allowance_formula','senate_financial_summary'];
const supported=new Set([...Object.keys(local),...families.flatMap(f=>[f+'_values',f+'_rows']),
  'scorecard_publishers','scorecard_metric_components','bill_committee_activities','docket_attributes',
  'cbo_projection_errors','fjc_appointments','fjc_service_terms','fjc_judges','bill_vote_references',
  'usaspending_transactions','ofac_entity_observations','foreign_assistance_observations',
  'fec_election_results','scorecard_action_comparisons','scorecard_member_item_results']);

type Fact={label:string;value:string};
function validFact(f:unknown): f is Fact {
  return shape(f,['label','value']) && typeof f.label==='string' && f.label.length<=80 && !!f.label.trim() &&
    typeof f.value==='string' && f.value.length<=4096 && !!f.value.trim();
}

// These facts describe the immutable publication selected by the catalog.
// Bind every contributing table (including intermediary and multipart tables).
export async function readDashboardFacts(collection:Collection,table:Dataset,row:Row,pin:string,signal:AbortSignal) {
  if (signal.aborted || !hash(pin) || !supported.has(table.id)) return;
  const route=profileForRow(table,row);
  if (route.kind!=='profile') return;
  const selected=uniqueTables(collection.tables);
  if (selected.get(table.id)!==table) return;
  const root=await loadObject(pin,signal,'prepared-tables');
  if (!shape(root,['version','policy','tables']) || root.version!==1 ||
      root.policy!=='dashboard-facts-1' || !object(root.tables)) return;
  const entry=root.tables[table.id];
  if (!shape(entry,['keys','root','deps']) || !hash(entry.root) || !object(entry.deps) ||
      !Object.hasOwn(entry.deps,table.id) || JSON.stringify(entry.keys)!==JSON.stringify(route.filters.map(f=>f.column))) return;
  const key=canonicalKey(route.filters.map(f=>table.columns.find(c=>c.name===f.column)?.type??''),
    route.filters.map(f=>f.isNull?null:f.value),table.id);
  if (!key) return;
  for (const [id,expected] of Object.entries(entry.deps)) {
    const source=selected.get(id);
    if (!source || !hash(expected) || source.recordsAvailable===false ||
        !['current','older-publication','undocumented'].includes(source.metadataState)) return;
    const {members,memberCount}=await ensureTableMembers(source,signal);
    if (!members.length || (memberCount??members.length)!==members.length ||
        !members.every(m=>/^sha256:[a-f0-9]{64}$/.test(m.sha256??''))) return;
    if (await sha256(new TextEncoder().encode(members.map(m=>m.sha256).join('')))!==expected) return;
  }
  const {readParquetProfile}=await import('./profile-parquet');
  const data=await readParquetProfile(table.id,entry.root,key,'prepared-tables',signal,6);
  if (signal.aborted || !shape(data,['facts']) || !Array.isArray(data.facts) || !data.facts.length ||
      data.facts.length>16 || !data.facts.every(validFact) ||
      new Set(data.facts.map(f=>f.label)).size!==data.facts.length) return;
  const names=local[table.id];
  if (!names) return {contextFacts:data.facts};
  // Supplement only the allowlisted values. Never overwrite keys or source values.
  const enriched={...row};
  for (const {label,value} of data.facts) {
    const column=table.columns.find(c=>c.name===label);
    if (!column || !names.includes(label) || route.filters.some(f=>f.column===label)) return;
    if (column.type==='BOOLEAN' && !['true','false'].includes(value)) return;
    enriched[label]??=column.type==='BOOLEAN' ? value==='true' : value;
  }
  return {row:enriched};
}
