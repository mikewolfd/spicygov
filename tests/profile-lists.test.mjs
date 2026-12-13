import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {build} from 'esbuild';

const {outputFiles} = await build({stdin:{resolveDir:process.cwd(),contents:
  "export * from './lib/prepared-lists';export {profileSections} from './lib/profile-sections'"},
  platform:'browser',bundle:true,format:'esm',write:false});
const {dashboardListId,readDashboardPage,profileSections} = await import('data:text/javascript;base64,' +
  Buffer.from(outputFiles[0].contents).toString('base64'));
const sha = data => createHash('sha256').update(data).digest('hex');
const sources = {
  members:['members','bioguide_id'],
  committees:['committee-rosters','system_code'],
  congress_bills:['bill-family','bill_id','title introduced_date'],
  member_votes:['roll-call-votes','vote_id member_key','bioguide_id position vote_date chamber roll_number'],
  bill_cosponsors:['bill-family','bill_id cosponsor_index','bioguide_id sponsorship_date sponsorship_withdrawn_date'],
  bill_committees:['bill-family','bill_id system_code','chamber'],
  roll_call_votes:['roll-call-votes','vote_id','chamber roll_number vote_date vote_day question result vote_title vote_question_text vote_desc bill_id conflict_count yea nay present not_voting documents amendments'],
};
const types = {
  ...Object.fromEntries('cosponsor_index conflict_count yea nay present not_voting'.split(' ').map(k=>[k,'BIGINT'])),
  documents:'STRUCT(congress BIGINT, "name" VARCHAR, nomination_id VARCHAR, number VARCHAR, short_title VARCHAR, title VARCHAR, "type" VARCHAR)[]',
  amendments:'STRUCT(number VARCHAR, purpose VARCHAR, to_amendment_number VARCHAR, to_amendment_to_amendment_number VARCHAR, to_document_number VARCHAR, to_document_short_title VARCHAR)[]',
};
const member='E000295', measure='119-hr-1', committee='ssfi00';
const vote = (n,clock='12:48 PM') => ({vote_id:'119-senate-1-'+n, chamber:'senate',roll_number:String(n),
  vote_date:'September 9, 2025,  '+clock,vote_day:'2025-09-09',question:'On the Cloture Motion',result:'Agreed to',
  vote_title:'Motion to Invoke Cloture',vote_question_text:null,vote_desc:null,bill_id:null,bill_title:null,
  conflict_count:0,yea:53,nay:47,present:0,not_voting:0,document_titles:['Nomination'],amendment_titles:[]});
const position = roll => ({member_key:'lis:S376',vote_id:roll.vote_id,bioguide_id:member,vote_date:roll.vote_date,position:'Yea',roll});
const sponsorship = i => ({bioguide_id:member,bill_id:measure,bill_title:'Title',cosponsor_index:i,
  sponsorship_date:'2025-04-15',sponsorship_withdrawn_date:i===10?'2025-05-01':null});
const referral = {system_code:committee,bill_id:measure,chamber:'House',bill_title:'Title',introduced_date:'2025-04-15'};
const voteList='member_votes.bioguide_id', sponsors='bill_cosponsors.bioguide_id',
  referrals='bill_committees.system_code', rolls='roll_call_votes.bill_id', detail='roll_call_votes.vote_id';
const cases=[];
function sample(id,parent,rows,patch={}) {
  return cases.push({id,parent,payload:{parent,page:0,count:rows.length,rows,...patch}})-1;
}
const first=sample(sponsors,member,Array.from({length:10},(_,i)=>sponsorship(i)),{count:11});
const last=sample(sponsors,member,[sponsorship(10)],{count:11,page:1});
const empty=sample(referrals,committee,[]);
const referred=sample(referrals,committee,[referral]);
const onBill=sample(rolls,measure,[{...vote(11),bill_id:measure,bill_title:'Title'},{...vote(10),bill_id:measure,conflict_count:1}]);
const nomination=sample(detail,vote(506).vote_id,[vote(506)]);
const votes=sample(voteList,member,[vote(3),vote(2),vote(10,'12:01 PM'),vote(11,'11:59 AM')].map(position));
const house={...vote(305),vote_id:'106-house-2-305',chamber:'house',vote_date:'21-JUN-2000',
  vote_day:'2000-06-21',bill_id:'106-hr-4635',bill_title:null,question:'On Agreeing to the Amendment',
  vote_title:null,document_titles:[]};
const housePosition=sample(voteList,member,[position(house)]);
const houseDetail=sample(detail,house.vote_id,[house]);
const houseBill=sample(rolls,house.bill_id,[{...house,bill_title:'Title'}]);
const noTitleSponsor=sample(sponsors,member,[{...sponsorship(10),bill_title:null}]);
const noTitleReferral=sample(referrals,committee,[{...referral,bill_title:null,introduced_date:null}]);
const invalid=[
  ...['2000-06-20','2000-05-21','2001-06-21'].map(vote_day=>sample(detail,house.vote_id,[{...house,vote_day}])),
  sample(sponsors,member,[sponsorship(1),sponsorship(0)]),
  sample(sponsors,member,[sponsorship('1')]),
  sample(sponsors,member,[sponsorship(0)],{count:2}),
  sample(sponsors,member,[sponsorship(0)],{parent:'other'}),
  sample(sponsors,member,[sponsorship(0)],{count:0,page:1}),
  sample(detail,vote(506).vote_id,[]),
  sample(detail,vote(506).vote_id,[vote(505)]),
  sample(detail,vote(506).vote_id,[{...vote(506),conflict_count:1,bill_id:measure,bill_title:'Disputed title'}]),
  sample(rolls,measure,[{...vote(2),bill_id:'119-hr-2'}]),
  sample(voteList,member,[position(vote(1)),position(vote(1))]),
  sample(voteList,member,[position(vote(1)),position(vote(2))]),
  sample(voteList,member,[position(vote(2)),position(vote(1,'01:00 PM'))]),
  sample(voteList,member,[{...position(vote(1)),vote_id:vote(2).vote_id}]),
  sample(voteList,member,[position({...vote(1),vote_day:'2025-09-10'})]),
  sample(voteList,member,[position({...vote(1),yea:-1})]),
  sample(referrals,committee,[{...referral,system_code:'other'}]),
  sample(referrals,committee,[{...referral,href:'https://example.com'}]),
];
// Independent, single-group Parquet files exercise the real transport and row decoder.
const files = JSON.parse(execFileSync(process.env.SOURCE_CATALOG_PYTHON || 'python3',['-B','-c',`
import base64,json,sys,pyarrow as pa,pyarrow.parquet as pq
schema=pa.schema([pa.field(n,pa.string(),nullable=False) for n in ('key','payload')])
out=[]
for item in json.load(sys.stdin):
    value=item['payload']
    key=json.dumps(['string:'+item['parent'],'number:'+str(value['page'])],separators=(',',':'))
    sink=pa.BufferOutputStream()
    pq.write_table(pa.Table.from_arrays([[key],[json.dumps(value)]],schema=schema),sink,
                   compression='zstd',use_dictionary=False,write_statistics=False)
    out.append([key,base64.b64encode(sink.getvalue().to_pybytes()).decode()])
print(json.dumps(out))
`],{input:JSON.stringify(cases)}));

function setup(t) {
  const heads=[],ranges=[],status={},objects=new Map();
  const store = value => {
    const body=JSON.stringify(value),id=sha(body);
    objects.set('/prepared-tables/'+id+'.json',body);
    return id;
  };
  const roots=Object.fromEntries([voteList,sponsors,referrals,rolls,detail].map(id=>[id,sha(id)]));
  const manifest={version:1,policy:'dashboard-lists-1',sources:{},roots};
  const tables=Object.entries(sources).map(([id,[family,key,extra='']])=>{
    const prefix='generations/'+family+'/'+sha(family),artifactDigest='sha256:'+sha(family);
    const file={url:'https://data.spicygov.ai/'+prefix+'/'+id+'.parquet',rows:42,byteSize:123,sha256:'sha256:'+sha(id)};
    manifest.sources[id]={...file,artifactDigest,etag:'"current"'};
    return {id,prefix,family,artifactDigest,members:[file],bytes:123,rows:42,metadataState:'current',
      columns:(key+' '+extra).trim().split(' ').map(name=>({name,type:types[name]??'VARCHAR'})),
      recordIdentity:{basis:'declared_main_key',columns:key.split(' ')}};
  });
  const joins=[['member_votes','members'],['member_votes','roll_call_votes'],['roll_call_votes','congress_bills'],
    ['bill_cosponsors','members'],['bill_cosponsors','congress_bills'],['bill_committees','committees'],
    ['bill_committees','congress_bills']].map(([child,parent])=>({child,parent,completeKey:{parent:true},
      child_columns:[sources[parent][1]],parent_columns:[sources[parent][1]],directions:{forward:{available:true},reverse:{available:true}}}));
  const collection={tables,joins};
  t.mock.method(globalThis,'fetch',async (url,opt)=>{
    if (opt.method==='HEAD') {
      heads.push(url);
      return new Response(null,{status:status.offline?503:200,headers:{'content-length':'123',etag:url===status.stale?'"stale"':'"current"'}});
    }
    const body=objects.get(url);
    if (!body) return new Response(null,{status:404});
    if (!opt.headers?.Range) return new Response(status.corrupt?'{}':body);
    const [,start,end]=/^bytes=(\d+)-(\d+)$/.exec(opt.headers.Range).map(Number);
    ranges.push([start,end]);
    return new Response(body.subarray(start,end+1),{status:206,headers:{'Content-Range':'bytes '+start+'-'+end+'/'+body.length}});
  });
  const read=(n,options={})=>{
    const {id,parent,payload}=cases[n], [key,b64]=files[n], file=Buffer.from(b64,'base64'), bytes=file.length;
    const footer=bytes-8-file.readUInt32LE(bytes-8);
    objects.set('/prepared-tables/'+sha(file)+'.parquet',file);
    roots[id]=store({version:1,table:id,file:sha(file),bytes,footer,footerSha:sha(file.subarray(footer)),
      groups:[[key,4,sha(file.subarray(4,footer)),1]]});
    const [child,column]=id.split('.');
    const table=tables.find(t=>t.id===(id===detail?child:joins.find(j=>j.child===child && j.child_columns[0]===column).parent));
    const section=id===detail ? undefined : profileSections(collection,{kind:'profile',id:table.id,href:'/',
      filters:[{column,value:parent}]},{[column]:parent}).find(s=>s.table.id===child);
    if (section && options.edit) options.edit(section,table);
    return readDashboardPage(collection,table,section,options.value??parent,options.page??payload.page,
      options.pin??store(manifest),options.signal??new AbortController().signal);
  };
  return {read,heads,ranges,manifest,joins,status,tables};
}

test('each list verifies only its inputs and reads exactly two ranges per page',async t=>{
  const {read,heads,ranges}=setup(t);
  assert.equal((await read(votes)).rows[0].roll.document_titles[0],'Nomination');
  assert.equal(heads.length,4);
  assert.equal((await read(nomination)).rows[0].vote_id,vote(506).vote_id);
  assert.equal(heads.length,6);
  assert.equal((await read(onBill)).rows[1].conflict_count,1);
  assert.deepEqual((await read(referred)).rows,[referral]);
  assert.equal(ranges.length,8);
});
test('keep uppercase House dates and evidence with missing bill details',async t=>{
  const {read}=setup(t);
  assert.deepEqual((await read(housePosition)).rows[0].roll,house);
  assert.deepEqual((await read(houseDetail)).rows,[house]);
  assert.equal((await read(houseBill)).rows[0].vote_date,house.vote_date);
  assert.equal((await read(noTitleSponsor)).rows[0].sponsorship_withdrawn_date,'2025-05-01');
  assert.equal((await read(noTitleReferral)).rows[0].bill_id,measure);
});
test('preserve numeric order, BIGINT identities, withdrawals and explicit zero',async t=>{
  const {read}=setup(t);
  assert.equal((await read(first)).done,false);
  assert.deepEqual(await read(last),{count:11,offset:10,done:true,rows:[{...sponsorship(10),cosponsor_index:10n}]});
  assert.deepEqual(await read(empty),{count:0,offset:0,done:true,rows:[]});
  assert.equal(await read(empty,{page:1}),undefined);
});
test('reject unexpected keys, shapes, ordering, subject conflicts and counts',async t=>{
  const {read}=setup(t);
  for (const n of invalid) assert.equal(await read(n),undefined,'case '+n);
});
test('reject altered or ambiguous metadata and filters before range reads',async t=>{
  const {read,joins,ranges,tables}=setup(t);
  assert.equal(await read(votes,{value:'A000001'}),undefined);
  assert.equal(await read(votes,{edit:(s,p)=>{s.filters[0].values=[member];assert.equal(dashboardListId(p,s),undefined);}}),undefined);
  joins[1].normalization={};
  assert.equal(await read(votes),undefined);
  delete joins[1].normalization;
  joins[2].directions.forward.available=false;
  assert.equal(await read(votes),undefined);
  joins[2].directions.forward.available=true;
  tables.push(tables.find(t=>t.id==='congress_bills'));
  assert.equal(await read(votes),undefined);
  assert.equal(ranges.length,0);
});
test('reject bad pins and mixed sources, distinguish outage from a positive version change',async t=>{
  const {read,status,manifest,ranges}=setup(t);
  for (const pin of ['',sha('missing')]) assert.equal(await read(votes,{pin}),undefined);
  assert.equal(await read(votes,{signal:AbortSignal.abort()}),undefined);
  status.corrupt=true;
  assert.equal(await read(votes),undefined);
  status.corrupt=false;
  manifest.policy='dashboard-sample';
  assert.equal(await read(votes),undefined);
  manifest.policy='dashboard-lists-1';
  const title=manifest.sources.congress_bills;
  manifest.sources.congress_bills={...title,sha256:'sha256:'+sha('changed')};
  assert.equal(await read(votes),undefined);
  assert.equal(ranges.length,0);
  manifest.sources.congress_bills=title;
  status.offline=true;
  assert.equal(await read(votes),undefined);
  status.offline=false;
  status.stale=title.url;
  await assert.rejects(read(votes),/Reload the catalog/);
});
