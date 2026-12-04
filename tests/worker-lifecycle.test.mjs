import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import ts from 'typescript';

async function loadCjs(path) {
  const { outputFiles } = await build({
    entryPoints: [path],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    external: ['react', 'react/jsx-runtime'],
    logLevel: 'silent',
  });
  const loaded = { exports: {} };
  new Function('require', 'module', 'exports', outputFiles[0].text)(
    createRequire(import.meta.url),
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}

const { mergePendingCatalog } = await loadCjs('lib/use-collection.ts');
const { physicalPublicationIdentity, subjectBinding } = await loadCjs('lib/reader-binding.ts');
const { FILE_IDENTITY_CHANGED_MESSAGE, requiresCatalogReload } = await loadCjs('lib/reader.ts');

// Execute the actual effect/cancel/retry bodies with controlled Worker replies.
// This exercises ownership without a browser, publisher traffic or duplicated lifecycle code.
const source=readFileSync(new URL('../app/page.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('page.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const effects=[];let cancel,restartListScanFn,retryReadFn,activeBinding;
function visit(node){
  if(ts.isCallExpression(node)&&node.expression.getText(ast)==='useEffect')effects.push(node);
  if(ts.isFunctionDeclaration(node)&&node.name?.text==='cancel')cancel=node;
  if(ts.isFunctionDeclaration(node)&&node.name?.text==='restartListScan')restartListScanFn=node;
  if(ts.isFunctionDeclaration(node)&&node.name?.text==='retryRead')retryReadFn=node;
  if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='activeBinding')activeBinding=node.initializer;
  ts.forEachChild(node,visit);
}
visit(ast);
const list=effects.find(n=>n.arguments[0].getText(ast).includes('setProgress(location.sort'));
const unmount=effects.find(n=>n.arguments[0].getText(ast).includes('worker.current = null') &&
  n.arguments[0].getText(ast).includes('stopRecordRead()'));
function harness(){
  const workers=[],changes=[];
  const values={
    worker:{current:null},listRunning:{current:false},activeScanSeq:{current:1},
    scanIntent:{id:1,table:'fixture',filters:[],isTool:false},
    stopRecordRead(){},disposeLookup(){},
    table:{id:'fixture',columns:[],members:[],rows:3},catalog:[],publicationsPending:false,
    get activeBinding(){return this.table ? subjectBinding(this.table) : undefined;},
    get physicalPublication(){return this.table ? physicalPublicationIdentity(this.table) : undefined;},
    get availableColumns(){return this.table ? new Set(this.table.columns.map(column=>column.name)) : undefined;},
    activeBindingRef:{current:undefined},
    tableBindingsRef:{current:new Map()},
    location:{id:'fixture',cursor:0,filters:[]},locationRef:{current:{id:'fixture',cursor:0,filters:[]}},
    makeHref(){return '/';},window:{history:{state:null,replaceState(){}}},
    activeColumns:['id'],navigation:[],URL,LOBBYING_TABLES:[],
    scanRetry:0,catalogError:'',publicationWarnings:[],error:'',
    subjectBinding,requiresCatalogReload,
    Worker:class {constructor(){this.terminations=0;workers.push(this);}postMessage(value){this.request=value;}terminate(){this.terminations++;}},
  };
  for(const name of ['setBusy','setList','setError','setProgress','setDone','setNext','setSettledScanId','setScanIntent','setScanRetry','setRetry','setLocation'])values[name]=v=>changes.push([name,v]);
  function execute(text){return new Function(...Object.keys(values),`return (${text.replaceAll('import.meta.url',"'file:///fixture/app/page.tsx'")})()`)(...Object.values(values));}
  function evalExpr(text){return new Function(...Object.keys(values),`return (${text})`)(...Object.values(values));}
  function runRetryRead(){
    const code = `${restartListScanFn.getText(ast)}\n${retryReadFn.getText(ast)}\nreturn retryRead();`;
    return new Function(...Object.keys(values), code)(...Object.values(values));
  }
  return {
    values,workers,changes,
    run:()=>{
      values.activeBindingRef.current=values.activeBinding;
      return execute(list.arguments[0].getText(ast));
    },
    deps:()=>evalExpr(list.arguments[1].getText(ast)),
    cancel:()=>execute(cancel.getText(ast)),
    retryRead:runRetryRead,
    unmount:()=>execute(unmount.arguments[0].getText(ast))(),
  };
}
await test('completed list workers survive page changes; committed scanIntent protects delayed effects and exact-token success',()=>{
  const h=harness(),firstCleanup=h.run(),worker=h.workers[0];
  worker.onmessage({data:{type:'result',rows:[{id:'first'}],positions:[0],cursor:1,done:false}});
  assert.equal(h.values.listRunning.current,false);
  assert.deepEqual(h.changes.filter(([k])=>k==='setSettledScanId'),[['setSettledScanId',1]]);
  firstCleanup();assert.equal(worker.terminations,0);assert.equal(worker.onmessage,null);

  // Exact-token tool success through the real production effect: settles with exact scanIntent.id (7).
  h.values.activeScanSeq.current=7;
  h.values.scanIntent={id:7,table:'fixture',filters:[],isTool:true};
  const exactToolCleanup=h.run();assert.equal(h.workers.length,1);
  worker.onmessage({data:{type:'result',rows:[{id:'exact-tool'}],positions:[0],cursor:1,done:true}});
  assert.deepEqual(h.changes.filter(([k])=>k==='setSettledScanId').at(-1),['setSettledScanId',7]);
  assert.equal(h.values.activeScanSeq.current,7);
  exactToolCleanup();assert.equal(worker.terminations,0);

  // Active replacement ignores obsolete replies.
  h.values.activeScanSeq.current=8;
  h.values.scanIntent={id:8,table:'fixture',filters:[],isTool:true};
  const secondCleanup=h.run();assert.equal(h.workers.length,1);
  const obsolete=worker.onmessage;
  secondCleanup();assert.equal(worker.terminations,1);assert.equal(h.values.worker.current,null);
  const before=h.changes.length;obsolete({data:{type:'result',rows:[{id:'obsolete'}]}});assert.equal(h.changes.length,before);

  // F1 (BLOCKER): Delayed older passive effect (render committed with scanIntent.id = 1) running AFTER
  // a newer WebMCP request already reserved activeScanSeq = 10 MUST NOT consume or advance 10!
  h.values.activeScanSeq.current=10;
  h.values.scanIntent={id:1,table:'fixture',filters:[],isTool:false};
  const delayedCleanup=h.run();assert.equal(h.workers.length,2);
  assert.equal(h.values.activeScanSeq.current,10,'delayed older effect must not bump activeScanSeq past queued tool request');
  h.workers[1].onmessage({data:{type:'result',rows:[{id:'delayed-old'}],positions:[0],cursor:1,done:true}});
  assert.deepEqual(h.changes.filter(([k])=>k==='setSettledScanId').at(-1),['setSettledScanId',1]);
  assert.equal(h.values.activeScanSeq.current,10);
  delayedCleanup();

  // Then the newer Render 10 commits with its own committed scanIntent.id = 10 and settles cleanly as 10.
  h.values.scanIntent={id:10,table:'fixture',filters:[],isTool:true};
  const newerCleanup=h.run();
  h.workers[1].onmessage({data:{type:'result',rows:[{id:'newer-tool'}],positions:[0],cursor:1,done:true}});
  assert.deepEqual(h.changes.filter(([k])=>k==='setSettledScanId').at(-1),['setSettledScanId',10]);
  assert.equal(h.values.activeScanSeq.current,10);
  newerCleanup();

  // Mismatched tool scanIntent (different table) MUST NOT claim 10 — allocates fresh ID 11.
  h.values.scanIntent={id:10,table:'other_table',filters:[],isTool:true};
  h.run();assert.equal(h.workers.length,2);
  h.workers[1].onmessage({data:{type:'result',rows:[{id:'third'}],positions:[0],cursor:1,done:true}});
  assert.deepEqual(h.changes.filter(([k])=>k==='setSettledScanId').at(-1),['setSettledScanId',11]);
  assert.equal(h.values.activeScanSeq.current,11);
  assert.deepEqual(h.changes.filter(([k])=>k==='setError').at(-1),['setError','']);
});
await test('Stop, worker errors, and unmount release worker ownership',()=>{
  for(const outcome of ['cancel','error','onerror','unmount']){
    const h=harness();
    h.values.activeScanSeq.current=5;
    h.values.scanIntent={id:3,table:'fixture',filters:[],isTool:false};
    h.run();const worker=h.workers[0],message=worker.onmessage,error=worker.onerror;
    if(outcome==='error')worker.onmessage({data:{type:'error',message:'fixture failure'}});
    else if(outcome==='onerror')worker.onerror();else h[outcome]();
    assert.equal(worker.terminations,1);assert.equal(h.values.worker.current,null);assert.equal(h.values.listRunning.current,false);
    if(outcome==='cancel'){
      assert.deepEqual(h.changes.filter(([k])=>k==='setSettledScanId').at(-1),['setSettledScanId',3],'cancel settles its own render scanIntent.id without settling newer queued activeScanSeq');
    }
    const before=h.changes.length;message({data:{type:'progress',scanned:999}});message({data:{type:'result',rows:[{id:'obsolete'}]}});message({data:{type:'error',message:'obsolete'}});error();assert.equal(h.changes.length,before);
  }
});
await test('list and exact-lookup lifecycles depend on semantic table identity and committed scanIntent',()=>{
  assert.match(activeBinding.getText(ast),/subjectBinding\(table\)/);
  assert.match(list.arguments[1].getText(ast),/\bactiveBinding\b/);
  assert.match(list.arguments[1].getText(ast),/scanIntent\.id/);
  assert.doesNotMatch(list.arguments[1].getText(ast),/recordIdentity/);
  const exact=effects.find(n=>n.arguments[0].getText(ast).includes('findRecord()'));
  assert.match(exact.arguments[1].getText(ast),/\bactiveBinding\b/);
  assert.match(exact.arguments[1].getText(ast),/recordIdentity/);
});
await test('F2: real catalog-to-effect refresh retains separate-table binding across intermediate main-only snapshot',()=>{
  const mainTable = {
    id: 'congress_bills',
    rows: 100,
    columns: [{ name: 'bill_id', type: 'VARCHAR' }],
    members: [{ url: 'https://data.spicygov.ai/bills.parquet', byteSize: 1024, rows: 100, etag: '"bills-v1"' }],
  };
  const commentsTable = {
    id: 'comments',
    rows: 50,
    columns: [{ name: 'comment_id', type: 'VARCHAR' }],
    members: [{ url: 'https://data.spicygov.ai/comments.parquet', byteSize: 2048, rows: 50, etag: '"comments-v1"' }],
  };
  const previousComplete = {
    tables: [mainTable, commentsTable],
    joins: [],
    metadata: { state: 'current' },
    publicationsPending: false,
  };
  const h = harness();
  h.values.catalog = previousComplete.tables;
  h.values.table = commentsTable;
  h.values.location = { id: 'comments', cursor: 0, filters: [] };
  h.values.activeScanSeq.current = 4;
  h.values.scanIntent = { id: 4, table: 'comments', filters: [], isTool: true };
  const initialDeps = h.deps();
  const cleanup = h.run();
  const activeWorker = h.workers[0];
  assert.equal(h.values.listRunning.current, true);

  // Intermediate main-only snapshot from loadCollection (`publicationsPending: true`, omitting `comments`).
  const partialSnapshot = {
    tables: [mainTable],
    joins: [],
    metadata: { state: 'loading' },
    publicationsPending: true,
  };
  const mergedPartial = mergePendingCatalog(previousComplete, partialSnapshot);
  assert.ok(mergedPartial.tables.some((t) => t.id === 'comments'), 'separate table must survive intermediate refresh snapshot');
  h.values.catalog = mergedPartial.tables;
  h.values.table = mergedPartial.tables.find((t) => t.id === 'comments');
  h.values.publicationsPending = mergedPartial.publicationsPending;
  assert.deepEqual(h.deps(), initialDeps, 'list effect deps must stay identical across intermediate main-only snapshot');
  assert.equal(activeWorker.terminations, 0, 'in-flight separate-table worker must not be terminated during refresh');

  // Final resolved catalog with unchanged `comments` binding keeps deps identical and lets worker finish under scanIntent 4.
  const refreshedSame = {
    tables: [{ ...mainTable }, { ...commentsTable }],
    joins: [],
    metadata: { state: 'current' },
    publicationsPending: false,
  };
  h.values.catalog = refreshedSame.tables;
  h.values.table = refreshedSame.tables.find((t) => t.id === 'comments');
  h.values.publicationsPending = refreshedSame.publicationsPending;
  assert.deepEqual(h.deps(), initialDeps);
  activeWorker.onmessage({ data: { type: 'result', rows: [{ comment_id: 'c-1' }], positions: [0], cursor: 1, done: true } });
  assert.deepEqual(h.changes.filter(([k]) => k === 'setSettledScanId').at(-1), ['setSettledScanId', 4]);
  cleanup();

  // If the refreshed catalog delivers a NEW ETag for `comments`, subjectBinding changes and re-runs under the SAME scanIntent 4.
  const commentsV2 = {
    ...commentsTable,
    members: [{ ...commentsTable.members[0], etag: '"comments-v2"' }],
  };
  h.values.table = commentsV2;
  assert.notDeepEqual(h.deps(), initialDeps);
  const v2Cleanup = h.run();
  h.workers.at(-1).onmessage({ data: { type: 'result', rows: [{ comment_id: 'c-2' }], positions: [0], cursor: 1, done: true } });
  assert.deepEqual(h.changes.filter(([k]) => k === 'setSettledScanId').at(-1), ['setSettledScanId', 4]);
  assert.equal(h.values.activeScanSeq.current, 4);
  v2Cleanup();
});
await test('F3 & F2: real retryRead reloads catalog on stale file identity while keeping healthy transient retries worker-only',()=>{
  // 1. Stale ETag refusal on an otherwise healthy catalog MUST reload catalog (`setRetry`) AND restart scan.
  const stale = harness();
  stale.values.error = `We couldn’t read this file. ${FILE_IDENTITY_CHANGED_MESSAGE}`;
  stale.values.table = { id: 'fixture', columns: [], members: [], rows: 3, recordsAvailable: true, metadataState: 'current' };
  stale.retryRead();
  assert.equal(stale.changes.filter(([k]) => k === 'setRetry').length, 1, 'stale file identity must trigger catalog reload');
  assert.equal(stale.changes.filter(([k]) => k === 'setScanRetry').length, 1);

  // 2. Ordinary transient network error on a healthy catalog stays worker-only (0 catalog reloads).
  const transient = harness();
  transient.values.error = 'We couldn’t read this file. Network timeout.';
  transient.values.table = { id: 'fixture', columns: [], members: [], rows: 3, recordsAvailable: true, metadataState: 'current' };
  transient.retryRead();
  assert.equal(transient.changes.filter(([k]) => k === 'setRetry').length, 0);
  assert.equal(transient.changes.filter(([k]) => k === 'setScanRetry').length, 1);

  // 3. Publication warning reload while a healthy scan is already in flight reloads catalog without killing the running scan.
  const warnReload = harness();
  warnReload.values.publicationWarnings = ['Separately published files could not be checked. Reload the catalog to try again.'];
  warnReload.values.listRunning.current = true;
  warnReload.values.error = '';
  warnReload.retryRead();
  assert.equal(warnReload.changes.filter(([k]) => k === 'setRetry').length, 1);
  assert.equal(warnReload.changes.filter(([k]) => k === 'setScanRetry').length, 0);
  assert.equal(warnReload.values.activeScanSeq.current, 1);
});
