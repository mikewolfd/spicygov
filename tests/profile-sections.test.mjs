import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';

const {outputFiles} = await build({stdin: {resolveDir: process.cwd(), contents:
  "export * from './lib/profile-sections';export {readPage} from './lib/reader';export {matchesConnection} from './lib/navigation';"},
  platform: 'node', format: 'esm', bundle: true, write: false});
const {profileSections, sectionRequest, sectionBinding, readPage, matchesConnection} =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

const metadata = {metadataState:'current'};
const members = {...metadata, id: 'members',recordIdentity:{basis:'declared_main_key',columns:['bioguide_id']}, columns: [{name:'bioguide_id',type:'VARCHAR'}]};
const terms = {...metadata,id:'member_terms', recordIdentity:{basis:'declared_main_key',columns:['bioguide_id','term_index']},
  columns:['bioguide_id','term_index','term_state','unrelated'].map(name=>({name,type:name==='term_index'?'BIGINT':'VARCHAR'})),
  members:[{etag:'v1'}]};
const join = {child:terms.id, parent:members.id, child_columns:['bioguide_id'],parent_columns:['bioguide_id'],
  completeKey:{parent:true}, directions:{reverse:{available:true}}};
const collection = {tables:[members,terms],joins:[join]};
const row = {bioguide_id:'E000295',current_term_district:'0'};
const route = {id:'members',href:'/?',kind:'profile',filters:[{column:'bioguide_id',value:'E000295'}]};

test('only complete direct member references qualify, with bounded and narrow reads',async () => {
  const geography = {...join,child_columns:['district'],parent_columns:['current_term_district']};
  const sections = profileSections({...collection,joins:[geography,join]},route,row);
  assert.deepEqual(sections.map(s=>s.id), ['member_terms']);
  const request = await sectionRequest(sections[0],0);
  assert.deepEqual(request.columns,['bioguide_id','term_index','term_state']);
  assert.deepEqual(request.filters,route.filters);
  assert.equal(request.maxScanRows,250000);
  assert.equal(request.sort,undefined);
  assert.equal(profileSections(collection,route,{bioguide_id:'someone else'}).length,0);
  const [blocked] = profileSections({...collection,joins:[{...join,directions:{reverse:{available:false}}}]},route,row);
  assert.ok(blocked.unavailable);
  await assert.rejects(sectionRequest(blocked,0),/qualified/);
  assert.notEqual(sectionBinding(sections[0]),sectionBinding({...sections[0],table:{...terms,members:[{etag:'v2'}]}}));
});

test('reverse scorecard links retain the recorded resolution guard',async () => {
  const navigation = {id:'resolved_scorecard_member_links_members',source:terms.id,available:true,mode:'row',
    targets:[{table:members.id,completeKey:true,columns:['bioguide_id'],directions:join.directions,
      available:true,guards:[{from:'row',path:['resolution_status'],values:['resolved']}]}]};
  const [section] = profileSections({...collection,joins:[],navigation:[navigation]},route,row);
  const request = await sectionRequest(section,0);
  assert.equal(request.navigation,navigation);
  assert.deepEqual(request.connection,{id:navigation.id,target:0,values:['E000295']});
  assert.deepEqual(request.filters,[]);
  // Only scorecard lists are read whole for grouping. The scan cap is unchanged.
  assert.deepEqual([request.limit,request.maxScanRows],[500,250000]);
  assert.equal((await sectionRequest(profileSections(collection,route,row)[0],0)).limit,10);
  assert.equal(profileSections({...collection,joins:[],navigation:[{...navigation,candidates:true}]},route,row).length,0);
});

test('section scans refuse replacement of the target or the prepared parent',async t => {
  const bytes = readFileSync(new URL('fixtures/part0.parquet',import.meta.url));
  const table = {id:'sample',columns:[{name:'id',type:'VARCHAR'}],rows:70,
    members:[{url:'https://example.invalid/target',byteSize:bytes.length,rows:70}]};
  const section = {id:'sample',table,filters:[{column:'id',value:'1'}]};
  let version='"first"',heads=0;
  t.mock.method(globalThis,'fetch',async (_url,init) => {
    if(init.method==='HEAD'){
      heads++;
      return new Response(null,{headers:{etag:version,'content-length':String(bytes.length)}});
    }
    const headers=new Headers(init.headers);
    if(headers.get('if-match')!==version)return new Response(null,{status:412});
    const [,lo,hi]=headers.get('range').match(/^bytes=(\d+)-(\d+)$/);
    return new Response(bytes.subarray(+lo,+hi+1),{status:206,headers:{etag:version,'content-range':'bytes '+lo+'-'+hi+'/'+bytes.length}});
  });
  const request=await sectionRequest(section,0);
  const first=await readPage({...request,maxScanRows:1});
  assert.equal(first.done,false);
  assert.deepEqual(first.rows,[]);
  const later=await sectionRequest(section,first.cursor,request.table);
  assert.equal((await readPage(later)).rows[0].id,'1');
  version='"changed"';
  await assert.rejects(readPage(later),/file changed/);
  const parent={...request.table,id:'parent',members:[{...request.table.members[0],url:'https://example.invalid/parent'}]};
  const child={...request.table,members:[{...request.table.members[0],etag:version}]};
  await assert.rejects(sectionRequest(section,0,child,undefined,parent),/Reload the catalog/);
  version='"first"';
  assert.equal((await sectionRequest(section,0,request.table,undefined,parent)).table,request.table);
  assert.equal(heads,1);
});

test('Stop interrupts version discovery and renewal before another file is checked',async t => {
  const table = {id:'sample',columns:[{name:'id',type:'VARCHAR'}],rows:4,
    members:[0,1,2,3].map(n=>({url:'https://example.invalid/'+n,byteSize:16,rows:1}))};
  const section = {id:'sample',table,filters:[{column:'id',value:'1'}]};
  let controller, requests;
  t.mock.method(globalThis,'fetch',async (_url,init) => {
    requests++;
    controller.abort();
    if(init.signal?.aborted) init.signal.throwIfAborted();
    return new Response(null,{headers:{etag:'"sample"', 'content-length':'16'}});
  });
  for (const pinned of [undefined,{...table,members:table.members.map(m=>({...m,etag:'"sample"'}))}]) {
    controller = new AbortController();
    requests=0;
    await assert.rejects(sectionRequest(section,0,pinned,controller.signal),{name:'AbortError'});
    assert.equal(requests,1);
  }
});

function dataset(id, keys, extra=[], types={}) {
  return {...metadata,id,label:id,members:[{etag:'v1'}],
    recordIdentity:{basis:'declared_main_key',columns:keys},
    columns:[...keys,...extra].map(name=>({name,type:types[name]??'VARCHAR'}))};
}
const profile = (source,values) => ({kind:'profile',id:source.id,href:'/?',filters:
  source.recordIdentity.columns.map((column,i)=>({column,value:values[i]}))});
const incoming = (source,child,columns) => ({...join,parent:source.id,child:child.id,
  parent_columns:source.recordIdentity.columns,child_columns:columns});

test('section previews request the subject and its source identity without full documents or nested payloads',async () => {
  // Put bulky fields before the label to catch regressions to the default first six columns.
  const cases = [
    ['committee_meetings',['congress','chamber','event_id'],['title','meeting_date','meeting_type']],
    ['bill_publisher_summaries',['bill_id','summary_version_code','action_date','update_date'],['action_desc']],
    ['scorecard_items',['scorecard_id','item_id'],['title','item_kind_text','item_date_text','chamber_text']],
    ['scorecard_member_links',['scorecard_id','publisher_member_key'],['resolution_status','source_snapshot_id','bioguide_id']],
    ['scorecard_item_links',['scorecard_id','item_id','reference_id'],['resolution_status','source_snapshot_id','bill_id','vote_id','amendment_id']],
    ['scorecard_members',['scorecard_id','publisher_member_key'],['member_name','chamber_text','state','party']],
    ['scorecard_metrics',['scorecard_id','metric_id'],['name','chamber_text']],
    ['bill_committees',['bill_id','system_code'],['name','chamber']],
    ['committee_assignments',['congress','system_code','bioguide_id'],
      ['committee_name','name_first','name_last','position','position_basis','entry_label','chamber']],
    ['member_votes',['vote_id','member_key'],['vote_date','position','chamber','roll_number','member_name','bioguide_id']],
    ['bill_cosponsors',['bill_id','cosponsor_index'],['full_name','bioguide_id','sponsorship_date','sponsorship_withdrawn_date']],
    ['lobbying_activities',['filing_uuid','activity_index'],['general_issue_code','general_issue_code_display']],
    ['amendments',['amendment_id','update_date','source_revision_sha256'],
      ['purpose','submitted_date','sponsor_bioguide_id','amended_bill_id','amended_amendment_id']],
    ['roll_call_votes',['vote_id'],['vote_date','question','result','bill_id','vote_title','vote_desc',
      'vote_question_text','vote_day','conflict_count','chamber','roll_number']],
  ];
  for (const [id,keys,labels] of cases) {
    const table = dataset(id,keys,['documents','summary_html','identifiers','description','references',...labels]);
    const filters = [{column:keys[0],value:'example'}];
    const request = await sectionRequest({id,table,filters},0);
    assert.deepEqual(request.columns,[...keys,...labels],id);
    assert.equal(request.limit,10);
    assert.equal(request.maxScanRows,250000);
  }
});

test('match all typed key parts and preserve conditional child filters',async () => {
  const history = dataset('fec_candidate_history',['candidate_id','cycle'],[],{cycle:'INTEGER'});
  const financial = dataset('fec_financial_profiles',['entity_kind','entity_id','source_cycle'],[],{source_cycle:'INTEGER'});
  const relationship = {...incoming(history,financial,['entity_id','source_cycle']),child_filter:{entity_kind:'candidate'}};
  const route = profile(history,['S4IA00129','2026']);
  const row = {candidate_id:'S4IA00129', cycle:2026};
  const sections = (r=row, link=relationship, child=financial) =>
    profileSections({tables:[history,child],joins:[link]},route,r);
  const [section] = sections();
  const request = await sectionRequest(section,0);
  assert.deepEqual(request.filters,[{column:'entity_id',value:'S4IA00129'},{column:'source_cycle',value:'2026'},
    {column:'entity_kind',value:'candidate'}]);
  assert.equal(sections({...row,cycle:2024}).length,0);
  assert.equal(sections({...row,cycle:'2026'}).length,0);
  assert.equal(sections({...row,cycle:null}).length,0);
  assert.equal(sections(row,{...relationship,child_columns:['entity_id'],parent_columns:['candidate_id']}).length,0);
  assert.equal(sections(row,{...relationship,completeKey:{parent:false}}).length,0);
  assert.equal(sections(row,relationship,{...financial,category:'processing_evidence'}).length,0);
  for (const child of [{...financial,metadataState:'incompatible'},{...financial,recordsAvailable:false},
    {...financial,columns:financial.columns.filter(c=>c.name!=='entity_kind')}]) {
    const [blocked]=sections(row,relationship,child);
    assert.ok(blocked.unavailable);
    await assert.rejects(sectionRequest(blocked,0),/qualified/);
  }
});

test('distinguish both sides of a version comparison and the incoming side of a self-reference',()=>{
  const versions = dataset('bill_versions',['bill_id','version_code','printing_id']);
  const diffs = dataset('section_diffs',['id'],['bill_id','from_version_code','from_printing_id','to_version_code','to_printing_id']);
  const roles = ['from','to'].map(p=>incoming(versions,diffs,['bill_id',p+'_version_code',p+'_printing_id']));
  const sections = profileSections({tables:[versions,diffs],joins:roles},profile(versions,['119-s-4952','is','01']),
    {bill_id:'119-s-4952',version_code:'is',printing_id:'01'});
  assert.equal(new Set(sections.map(s=>s.id)).size,2);
  assert.equal(new Set(sections.map(s=>s.label)).size,2);
  for (const [i,section] of sections.entries()) assert.deepEqual(section.filters.map(f=>f.column),roles[i].child_columns);
  const committees=dataset('committees',['system_code'],['parent_system_code']);
  const [child]=profileSections({tables:[committees],joins:[incoming(committees,committees,['parent_system_code'])]},
    profile(committees,['hsag00']),{system_code:'hsag00',parent_system_code:null});
  assert.deepEqual(child.filters,[{column:'parent_system_code',value:'hsag00'}]);
  assert.match(child.label,/under this committee/);
});

test('reverse member vote navigation keeps both term keys, including zero, and the published match guard', async () => {
  const votes=dataset('member_vote_terms',['vote_id'],['bioguide_id','term_index','term_match'],{term_index:'BIGINT'});
  const target={table:terms.id,columns:['bioguide_id','term_index'],completeKey:true,available:true,directions:join.directions,
    keys:['bioguide_id','term_index'].map(name=>({parts:[{from:'row',path:[name]}],separator:'',pattern:'.+'})),
    guards:[{from:'row',path:['term_match'],values:['half_open','inclusive_end']}]};
  const spec={id:'member_vote_terms.bioguide_id+term_index -> member_terms.bioguide_id+term_index',
    source:votes.id,mode:'row',available:true,targets:[target]};
  const sections = t=>profileSections({tables:[terms,votes],joins:[],navigation:[{...spec,targets:[t]}]},
    profile(terms,['E000295','00']),{bioguide_id:'E000295',term_index:0n});
  const [section]=sections(target);
  const {navigation,connection}=await sectionRequest(section,0);
  assert.deepEqual(connection.values,['E000295','0']);
  const row = {bioguide_id:'E000295',term_index:0n,term_match:'half_open'};
  assert.equal(matchesConnection(row,navigation,connection),true);
  assert.equal(matchesConnection({...row,term_index:1n},navigation,connection),false);
  assert.equal(matchesConnection({...row,term_match:'unknown'},navigation,connection),false);
  assert.equal(sections({...target,columns:['bioguide_id']}).length,0);
  assert.ok(sections({...target,available:false})[0].unavailable);
});

test('do not mistake a stored-value filter for a normalized comparison',async ()=>{
  const committees = dataset('fec_committees',['committee_id']);
  const authorities = dataset('irs527_eains',['id'],['election_authority_id_number']);
  const relationship = incoming(committees,authorities,['election_authority_id_number']);
  relationship.normalization={child_transforms:['upper'],parent_transforms:['upper']};
  const [section]=profileSections({tables:[committees,authorities],joins:[relationship]},
    profile(committees,['C00000001']),{committee_id:'C00000001'});
  assert.ok(section.unavailable);
  await assert.rejects(sectionRequest(section,0),/qualified/);
});

test('collapse repeated direct paths without discarding guarded source references',()=>{
  const bill=dataset('congress_bills',['bill_id']);
  const links=dataset('administration_policy_bill_links',['link_id'],['bill_id','status']);
  const target={table:bill.id,columns:['bill_id'],completeKey:true,available:true,directions:join.directions,
    keys:[{parts:[{from:'row',path:['bill_id']}],separator:'',pattern:'.+'}],guards:[]};
  const spec={id:'administration_policy_bill',source:links.id,mode:'row',available:true,targets:[target]};
  const guarded={...spec,id:'qualified',targets:[{...target,guards:[{from:'row',path:['status'],values:['qualified']}]}]};
  const sections=profileSections({tables:[bill,links],joins:[incoming(bill,links,['bill_id'])],navigation:[spec,guarded]},
    profile(bill,['119-s-4952']),{bill_id:'119-s-4952'});
  assert.deepEqual(sections.map(s=>s.id),[links.id,'qualified-0']);
  assert.notEqual(sections[0].label,sections[1].label);
  assert.equal(sections[1].navigation,guarded);
});

test('duplicate publications cannot take over a section and same-column roles stay separate',()=>{
  const target=dataset('committees',['system_code']);
  const seats=dataset('committee_assignments',['seat_id'],['system_code','chamber']);
  const declared=incoming(target,seats,['system_code']);
  const joins=['house','senate'].map(chamber=>({...declared,child_filter:{chamber}}));
  const read=tables=>profileSections({tables,joins},profile(target,['hsag00']),{system_code:'hsag00'});
  assert.equal(read([target,seats,{...seats,artifactDigest:'new'}]).length,0);
  const result=read([target,seats]);
  assert.equal(result.length,2);
  assert.equal(new Set(result.map(s=>s.id)).size,2);
  assert.equal(new Set(result.map(s=>s.label)).size,2);
  assert.deepEqual(result.map(s=>s.filters[1].value),['house','senate']);
});
