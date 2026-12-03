import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
const { outputFiles } = await build({
  entryPoints: ["lib/reader.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { readPage, readColumnBatches, renewTableVersion } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`
);
const files = [0, 1].map((n) =>
  readFileSync(new URL(`./fixtures/part${n}.parquet`, import.meta.url)),
);
const quarterlyFiles = [
  'lobbying-quarterly-profiles-part0',
  'lobbying-quarterly-profiles-part1',
  'lobbying-quarterly-integer-income',
].map(name => readFileSync(new URL(`./fixtures/${name}.parquet`, import.meta.url)));
const servedFiles = [...files, ...quarterlyFiles];
let rangeRequests = 0, renewalRequests = 0, changedMember = -1;
const server = createServer((req, res) => {
  rangeRequests++;
  if (req.headers.range === 'bytes=0-0') renewalRequests++;
  const url = new URL(req.url, 'http://127.0.0.1'), index = Number(url.pathname.slice(1)), mode = url.searchParams.get('mode');
  const file = servedFiles[index];
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  const etag = index === changedMember ? '"changed"' : `"fixture-${index}"`;
  if ((mode === 'guarded' || req.headers['if-match']) && req.headers['if-match'] !== etag) {
    res.writeHead(412).end();
    return;
  }
  res.setHeader('ETag', mode === 'wrong-etag' ? '"changed"' : etag);
  const match = /bytes=(\d+)-(\d+)/.exec(req.headers.range ?? "");
  if (match && mode !== 'whole') {
    const start = Number(match[1]),
      end = Number(match[2]);
    res.writeHead(206, {
      "Content-Range": `bytes ${mode === 'wrong-offset' ? start + 1 : start}-${end}/${mode === 'wrong-size' ? file.length + 1 : file.length}`,
      "Content-Length": end - start + 1,
    });
    res.end(file.subarray(start, end + 1));
  } else {
    res.writeHead(200, { "Content-Length": file.length });
    res.end(file);
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const table = {
  rows: 140,
  columns: [
    { name: "id", type: "VARCHAR" },
    { name: "group", type: "VARCHAR" },
    { name: "key", type: "VARCHAR" },
    { name: "large", type: "BIGINT" },
  ],
  members: files.map((f, i) => ({
    url: `http://127.0.0.1:${server.address().port}/${i}`,
    byteSize: f.length,
    rows: 70,
  })),
};
try {
  await test('ETag-backed quarterly multipart sort reuses order and checks filtered page boundaries', async () => {
    const quarterlyTable = {
      id: 'lobbying_quarterly_profiles',
      rows: 8,
      columns: ['profile_id', 'income', 'filing_period'].map(name => ({name, type: 'VARCHAR'})),
      members: [5, 3].map((rows, part) => {
        const index = files.length + part;
        return {
          url: `http://127.0.0.1:${server.address().port}/${index}?mode=guarded`,
          rows, byteSize: servedFiles[index].length, etag: `"fixture-${index}"`,
        };
      }),
    };
    const request = {table: quarterlyTable, columns: ['profile_id'], filters: [], cursor: 0, limit: 2};
    const incomeSort = {...request, sort: {column: 'income', direction: 'asc'}};
    const first = await readPage(incomeSort);
    assert.deepEqual(first.positions, [3, 4]);
    renewalRequests = 0;
    const second = await readPage({...incomeSort, cursor: first.cursor});
    assert.deepEqual(second.positions, [5, 0]);
    assert.equal(renewalRequests, quarterlyTable.members.length);

    // A shared cursor can refer to a row outside the current filter.
    const values = [second.rows[1].profile_id, 'test-only-high', 'test-only-tie', 'test-only-adjacent'];
    const filters = [{column: 'profile_id', value: values[0], values}];
    for (const [column, cursor, expected] of [
      ['income', 5, [5, 0]],
      ['filing_period', 4, [7, 1]],
    ]) {
      const sorted = {...request, filters, sort: {column, direction: 'asc'}};
      await readPage(sorted);
      const cachedProgress = [];
      const cached = await readPage({...sorted, cursor}, count => cachedProgress.push(count));
      assert.deepEqual(cached.positions, expected);
      assert.deepEqual(cachedProgress, [8]);

      await readPage({...sorted, sort: {column, direction: 'desc'}});
      const coldProgress = [];
      const cold = await readPage({...sorted, cursor}, count => coldProgress.push(count));
      assert.deepEqual(cold, cached);
      assert.deepEqual(coldProgress, [5, 8]);
    }
  });
  await test('raw quarterly INTEGER income sorts numerically in both directions', async () => {
    const index = servedFiles.length - 1;
    const rawTable = {
      id: 'lobbying_quarterly_profiles',
      metadataState: 'incompatible',
      rows: 2,
      columns: [{name: 'income', type: 'INTEGER'}],
      members: [{
        url: `http://127.0.0.1:${server.address().port}/${index}`,
        rows: 2, byteSize: servedFiles[index].length,
      }],
    };
    for (const [direction, expected] of [['asc', [2, 10]], ['desc', [10, 2]]]) {
      const request = {table: rawTable, columns: ['income'], filters: [], cursor: 0, limit: 1, sort: {column: 'income', direction}};
      const first = await readPage(request);
      const second = await readPage({...request, cursor: first.cursor});
      assert.deepEqual([...first.rows, ...second.rows].map(row => row.income), expected);
      assert.equal(second.done, true);
    }
  });
  await test('retained sorted pages preserve full multipart sequences and renew unselected members', async context => {
    const guarded={...table,id:'cache-sequence',members:table.members.map((m,i)=>({...m,etag:`"fixture-${i}"`}))};
    const request={table:guarded,columns:['id'],filters:[{column:'group',value:'a'}],cursor:0,limit:17,sort:{column:'key',direction:'asc'}};
    rangeRequests=0;const first=await readPage(request),firstRequests=rangeRequests;
    rangeRequests=0;renewalRequests=0;const second=await readPage({...request,cursor:first.cursor}),secondRequests=rangeRequests;
    assert.ok(secondRequests<firstRequests);
    assert.equal(renewalRequests,guarded.members.length);
    context.diagnostic(JSON.stringify({case:'real-multipart-parquet',rows:140,firstPageRangeRequests:firstRequests,nextPageRangeRequests:secondRequests,versionRenewalRequests:renewalRequests}));
    assert.equal(new Set([...first.positions,...second.positions]).size,34);
    const empty={...request,filters:[{column:'id',value:'absent'}]};
    assert.equal((await readPage(empty)).done,true);
    changedMember=1;await assert.rejects(readPage(empty),/identity could not be checked/);changedMember=-1;
    // Another semantic query evicts the one retained order; returning to it scans again.
    await readPage(request);await readPage({...request,sort:{column:'key',direction:'desc'}});
    rangeRequests=0;await readPage(request);assert.equal(rangeRequests,firstRequests);
  });
  await test('audit projections preserve member boundaries, exact integers and partial-scan status', async () => {
    const rows=[];
    assert.deepEqual(await readColumnBatches(table,['id','large'],75,batch=>rows.push(...batch)),{rows:75,complete:false});
    assert.deepEqual(rows.map(row=>row.id),Array.from({length:75},(_,i)=>String(i)));
    assert.equal(typeof rows[74].large,'bigint');
    const continued=[];
    assert.deepEqual(await readColumnBatches(table,['id'],75,batch=>continued.push(...batch),75),{rows:65,complete:true});
    assert.deepEqual(continued.map(row=>row.id),Array.from({length:65},(_,i)=>String(i+75)));
    const full=[];
    assert.deepEqual(await readColumnBatches(table,['id'],140,batch=>full.push(...batch)),{rows:140,complete:true});
    assert.equal(full.at(-1).id,'139');
    const wrong={...table,rows:141,members:[{...table.members[0],rows:71},table.members[1]]};
    await assert.rejects(readColumnBatches(wrong,['id'],141,()=>{}),/footer differs/);
    const hidden={...table,members:[...table.members,{...table.members[0],rows:0}]};
    await assert.rejects(readColumnBatches(hidden,['id'],140,()=>{}),/footer differs/);
    await assert.rejects(renewTableVersion({...hidden,members:hidden.members.map(m=>({...m,etag:`"fixture-${new URL(m.url).pathname.slice(1)}"`}))}),/footer differs/);
    await assert.rejects(readColumnBatches(table,['unknown'],140,()=>{}),/fields are unavailable/);
  });
  await test('mutable published files require the matching ETag and exact bounded byte range', async () => {
    const guarded={...table,members:table.members.map((member,index)=>({...member,etag:`"fixture-${index}"`}))};
    const result=await readPage({table:guarded,columns:['id'],filters:[],cursor:0,limit:1});assert.equal(result.rows[0].id,'0');
    for(const mode of ['wrong-etag','wrong-size','wrong-offset','whole']) {
      const changed={...guarded,members:guarded.members.map(member=>({...member,url:member.url+`?mode=${mode}`}))};
      await assert.rejects(readPage({table:changed,columns:['id'],filters:[],cursor:0,limit:1}),/identity could not be checked/);
    }
    const replaced={...guarded,members:guarded.members.map(member=>({...member,etag:'"previous"'}))};
    await assert.rejects(readPage({table:replaced,columns:['id'],filters:[],cursor:0,limit:1}),/identity could not be checked/);
    await assert.rejects(readPage({table:{...guarded,recordsAvailable:false},columns:['id'],filters:[],cursor:0,limit:1}),/physical fields match/);
  });
  await test("paging crosses file boundaries without duplicates or skipped rows", async () => {
    let cursor = 0;
    const ids = [];
    let done = false;
    while (!done) {
      const p = await readPage({ table, columns: ["id"], filters: [], cursor });
      ids.push(...p.rows.map((r) => r.id));
      cursor = p.cursor;
      done = p.done;
    }
    assert.deepEqual(
      ids,
      Array.from({ length: 140 }, (_, i) => String(i)),
    );
  });
  await test("composite filters preserve exact values and NULL does not match", async () => {
    const p = await readPage({
      table,
      columns: ["id"],
      filters: [
        { column: "group", value: "a" },
        { column: "key", value: "2" },
      ],
      cursor: 0,
    });
    assert.deepEqual(
      p.rows.map((r) => r.id),
      Array.from({ length: 140 }, (_, i) => i)
        .filter((i) => i % 3 && i % 7 && i % 5 === 2)
        .map(String),
    );
    assert.equal(p.done, true);
  });
  await test("filtered pagination resumes after the last returned physical row", async () => {
    const a = await readPage({
      table,
      columns: ["id"],
      filters: [{ column: "group", value: "a" }],
      cursor: 0,
    });
    const b = await readPage({
      table,
      columns: ["id"],
      filters: [{ column: "group", value: "a" }],
      cursor: a.cursor,
    });
    assert.equal(a.rows.length, 40);
    assert.equal(b.rows.length, 40);
    assert.equal(new Set([...a.rows, ...b.rows].map((r) => r.id)).size, 80);
    assert.deepEqual(
      [...a.rows, ...b.rows].map((r) => r.id),
      Array.from({ length: 140 }, (_, i) => i)
        .filter((i) => i % 3)
        .slice(0, 80)
        .map(String),
    );
  });
  await test("record reads preserve 64-bit integers and exact physical position", async () => {
    const p = await readPage({
      table,
      columns: ["id", "large"],
      filters: [],
      cursor: 72,
      limit: 1,
    });
    assert.equal(p.rows[0].id, "72");
    assert.equal(String(p.rows[0].large), "9007199254741065");
    assert.deepEqual(p.positions, [72]);
  });
  await test("unknown fields are rejected", async () => {
    await assert.rejects(
      readPage({ table, columns: ["missing"], filters: [], cursor: 0 }),
      /Unknown field/,
    );
  });
  await test("zero matches completes across all files", async () => {
    const p = await readPage({
      table,
      columns: ["id"],
      filters: [{ column: "id", value: "does-not-exist" }],
      cursor: 0,
    });
    assert.equal(p.rows.length, 0);
    assert.equal(p.cursor, 140);
    assert.equal(p.done, true);
  });
  await test('bounded related searches refuse a sort that exceeds the scan limit', async () => {
    const progress=[];
    await assert.rejects(readPage({table,columns:['id'],filters:[],cursor:0,maxScanRows:1,sort:{column:'id',direction:'asc'}}, n=>progress.push(n)), /clear sorting/);
    assert.deepEqual(progress,[]);
  });
  await test('text sorting covers every file, not just the visible page', async () => {
    const sort = {column: 'id', direction: 'asc'};
    const p = await readPage({table, columns: ['id'], filters: [], cursor: 0, sort});
    const expected = Array.from({length: 140}, (_, i) => String(i)).sort();
    assert.deepEqual(p.rows.map(row => row.id), expected.slice(0, 40));
    assert.equal(p.done, false);
    assert.deepEqual(p.positions, expected.slice(0, 40).map(Number));
  });
  await test('descending numeric sorting preserves adjacent 64-bit integers and record identity', async () => {
    const p = await readPage({table, columns: ['id', 'large'], filters: [], cursor: 0, sort: {column: 'large', direction: 'desc'}});
    assert.deepEqual(p.positions, Array.from({length: 40}, (_, i) => 139 - i));
    assert.deepEqual(p.rows.map(row => String(row.large)), Array.from({length: 40}, (_, i) => String(9007199254740993n + BigInt(139 - i))));
    const detail = await readPage({table, columns: ['id', 'large'], filters: [], cursor: p.positions[0], limit: 1});
    assert.deepEqual(detail.rows, [p.rows[0]]);
  });
  await test('sorted pagination keeps tied and null values across files without losing filtered records', async () => {
    const source = await readPage({table, columns: ['id', 'key', 'group'], filters: [], cursor: 0, limit: 200});
    for (const direction of ['asc', 'desc']) {
      const expected = source.rows.filter(row => row.group === 'a').sort((a, b) => {
        if (a.key == null && b.key != null) return 1;
        if (a.key != null && b.key == null) return -1;
        const comparison = a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
        return (direction === 'asc' ? comparison : -comparison) || Number(a.id) - Number(b.id);
      });
      let cursor = 0, done = false;
      const actual = [];
      while (!done) {
        const p = await readPage({table, columns: ['id', 'key'], filters: [{column: 'group', value: 'a'}], cursor, limit: 17, sort: {column: 'key', direction}});
        assert.equal(p.positions.length, p.rows.length);
        actual.push(...p.rows.map(row => row.id));
        cursor = p.cursor;
        done = p.done;
        assert.ok(actual.length <= expected.length);
      }
      assert.deepEqual(actual, expected.map(row => row.id));
      assert.equal(new Set(actual).size, expected.length);
    }
  });
  await test('sorted scans report full progress, support hidden sort fields, and finish zero matches', async () => {
    const progress = [];
    const p = await readPage({table, columns: ['id'], filters: [], cursor: 0, limit: 1, sort: {column: 'large', direction: 'desc'}}, n => progress.push(n));
    assert.equal(p.rows[0].id, '139');
    assert.equal('large' in p.rows[0], false);
    assert.equal(progress.at(-1), 140);
    const empty = await readPage({table, columns: ['id'], filters: [{column: 'id', value: 'absent'}], cursor: 0, sort: {column: 'id', direction: 'asc'}});
    assert.deepEqual(empty.rows, []);
    assert.equal(empty.done, true);
  });
  await test('unknown sort fields and invalid sorted boundaries are rejected', async () => {
    await assert.rejects(readPage({table, columns: ['id'], filters: [], cursor: 0, sort: {column: 'missing', direction: 'asc'}}), /Unknown field/);
    await assert.rejects(readPage({table, columns: ['id'], filters: [], cursor: 141, sort: {column: 'id', direction: 'asc'}}), /Invalid sort/);
    await assert.rejects(readPage({table, columns: ['id'], filters: [], cursor: 0, sort: {column: 'id', direction: 'sideways'}}), /Invalid sort/);
  });
  await test('literal alternatives preserve filtering and sorting across file partitions', async () => {
    const filters=[{column:'id',value:'1',values:['1','71']}];
    const page=await readPage({table,columns:['id'],filters,cursor:0});
    assert.deepEqual(page.rows.map(r=>r.id),['1','71']);
    const sorted=await readPage({table,columns:['id'],filters,cursor:0,sort:{column:'id',direction:'desc'}});
    assert.deepEqual(sorted.rows.map(r=>r.id),['71','1']);
    await assert.rejects(readPage({table,columns:['id'],filters:[{column:'id',value:'1',values:[]}],cursor:0}),/Invalid filter/);
  });
} finally {
  server.close();
}
