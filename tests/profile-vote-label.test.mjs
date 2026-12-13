import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';

const {outputFiles} = await build({
  entryPoints:['lib/profile-vote-label.ts'], bundle:true, platform:'node', format:'esm', write:false,
});
const {voteLabel} = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
// Selected columns from the checksum-matched vote, bill and position files named in the fixture.
const {rows} = JSON.parse(readFileSync(new URL('fixtures/profile-vote-label.json',import.meta.url)));
function subject(id) {
  const {member,roll,bill}=rows[id];
  return voteLabel(member??roll,{roll,rollVerified:true,bill,billVerified:true});
}

test('distinguish a cloture motion from confirmation and the individual vote from the outcome',()=>{
  const cloture=subject('119-senate-1-506'), confirmation=subject('119-senate-1-505');
  assert.equal(cloture.position,'Yea');
  assert.match(cloture.action,/Invoke Cloture: Robert Law.*Homeland Security$/);
  assert.equal(cloture.question,'On the Cloture Motion PN129-10');
  assert.equal(cloture.result,'Cloture Motion Agreed to');
  assert.equal(cloture.date,rows['119-senate-1-506'].roll.vote_date);
  assert.equal(cloture.reference,'Senate roll call 506 · Congress 119 · Session 1');
  assert.equal(confirmation.position,'Not Voting');
  assert.match(confirmation.action,/Confirmation: Maria A. Lanahan/);
  assert.equal(confirmation.result,'Nomination Confirmed');
  assert.equal(cloture.measure,undefined);
  assert.equal(confirmation.measure,undefined);
});

test('keep separate actions on one measure and the complete verified measure title',()=>{
  const table=subject('119-senate-1-510'), proceed=subject('119-senate-1-511');
  assert.match(table.action,/Motion to Table/);
  assert.match(proceed.action,/Motion to Proceed/);
  assert.notEqual(table.reference,proceed.reference);
  assert.deepEqual(table.measure,proceed.measure);
  assert.equal(table.measure.id,'119-sres-377');
  assert.equal(table.measure.label,'S.Res. 377 (119th Congress)');
  assert.equal(table.measure.title,rows['119-senate-1-510'].bill.title);
  assert.deepEqual(table.wording,[]);
  const motion=subject('119-senate-1-337');
  assert.match(motion.action,/Motion to Commit/);
  assert.equal(motion.result,'Motion Rejected');
  assert.match(motion.measure.title,/^An act/);
  assert.equal(motion.wording.length,1);
  assert.match(motion.wording[0],/^A bill/);
});

test('preserve House procedural wording and never derive a target from measures in the description',()=>{
  const id='119-house-1-242';
  const label=subject(id);
  assert.match(label.action,/On Ordering the Previous Question.*H.R. 3838.*H.R. 3486/);
  assert.equal(label.measure.id,'119-hres-682');
  assert.equal(label.measure.title,rows[id].bill.title);
  assert.ok(label.measure.title.length>400);
  const first=subject('113-house-2-486'), second=subject('113-house-2-487');
  assert.equal(first.action,'On Agreeing to the Amendment');
  assert.equal(second.action,first.action);
  assert.notEqual(first.reference,second.reference);
  const adjourn=subject('105-house-1-371');
  assert.equal(adjourn.action,'On Motion to Adjourn');
  assert.equal(adjourn.measure,undefined);
  const vacated=subject('112-house-2-327');
  assert.match(vacated.action,/vacated.*roll call 340/);
  assert.equal(vacated.result,'');
  assert.match(vacated.reference,/House roll call 327/);
  assert.equal(subject('102-house-2-486').action,'House roll call 486 · Congress 102 · Session 2');
});

test('show every subject once without creating more votes or guessing a document',()=>{
  const multi=subject('115-senate-2-213');
  assert.equal(multi.wording.length,2);
  assert.match(multi.wording[0],/International Atomic Energy Agency/);
  assert.match(multi.wording[1],/Vienna Office/);
  assert.equal(multi.measure,undefined);
  const amendments=subject('110-senate-1-262');
  assert.match(amendments.wording[0],/2356.*Libby/);
  assert.match(amendments.wording[1],/2358/);
  const {roll}=rows['119-senate-1-337'];
  assert.deepEqual(voteLabel({...roll,documents:undefined,document_title:'Original',
    document_titles:['Original','Other'],amendment_titles:['Amendment']}).wording,['Original','Other','Amendment']);
});

test('retain positions when joins are absent, ambiguous, stale, reversed or mismatched',()=>{
  const {member,roll,bill}=rows['119-senate-1-337'];
  for (const context of [{},{roll},{roll,rollVerified:false},{roll:[roll,roll],rollVerified:true},
    {roll:{...roll,vote_id:'119-senate-1-338'},rollVerified:true}]) {
    const r=voteLabel(member,{...context,bill,billVerified:true});
    assert.equal(r.position,member.position);
    assert.equal(r.action,r.reference);
    assert.equal(r.result,'');
    assert.equal(r.measure,undefined);
  }
  for (const context of [{},{bill},{bill,billVerified:false},{bill:[bill,bill],billVerified:true},
    {bill:{...bill,bill_id:'119-s-1'},billVerified:true},{bill:{...bill,title:'  '},billVerified:true}]) {
    const r=voteLabel(member,{roll,rollVerified:true,...context});
    assert.equal(r.action,roll.vote_title);
    assert.equal(r.measure,undefined);
  }
  const indexed={vote_id:roll.vote_id,question:roll.question,result:roll.result,bill_id:roll.bill_id};
  assert.equal(voteLabel(indexed,{bill,billVerified:true}).measure,undefined);
  assert.equal(voteLabel(indexed,{roll,rollVerified:true,bill,billVerified:true}).measure.title,bill.title);
});

test('conflicts suppress only the disputed enrichment, keeping the chamber evidence',()=>{
  const disputed=subject('108-senate-1-225');
  assert.ok(disputed.conflict);
  assert.equal(disputed.measure,undefined);
  assert.equal(disputed.action,'H.R. 2115');
  assert.equal(disputed.question,'On Passage of the Bill H.R. 2115');
  assert.equal(disputed.result,'Bill Passed');
  const {roll,bill}=rows['119-senate-1-337'];
  const context={bill,billVerified:true};
  assert.equal(voteLabel({...roll,conflict_count:0n},context).measure.id,bill.bill_id);
  assert.equal(voteLabel({...roll,conflict_count:1n},{...context,roll,rollVerified:true}).measure,undefined);
  assert.equal(voteLabel({...roll,bill_id:'119-s-1'},{...context,roll,rollVerified:true}).measure,undefined);
});

test('absent and null measures agree, and subjects keep their resolution numbers',()=>{
  const {roll}=rows['119-senate-1-506'];
  const label=voteLabel({...roll,bill_id:null},{roll:{...roll,bill_id:undefined},rollVerified:true});
  assert.equal(label.conflict,'');
  assert.equal(label.measure,undefined);
  assert.deepEqual(voteLabel({documents:[28,30].map(n=>({name:'S.J.Res. '+n,title:'Same title'}))}).wording,
    ['S.J.Res. 28 · Same title','S.J.Res. 30 · Same title']);
});
