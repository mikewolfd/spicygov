import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {build} from 'esbuild';

// Keep the actual CLI, its emitted bytes and the browser reader in one offline check.
for (const format of ['JSON','Parquet']) test(format + ' supports exact member and fractional bill searches without a scan', async t => {
  const result = spawnSync(process.env.SOURCE_CATALOG_PYTHON || 'python3', ['-B', '-c', `
import base64, json, runpy, subprocess, sys
fixture = runpy.run_path("tests/test_prepared_profiles.py")["PreparedProfiles"]()
fixture.setUp()
try:
    fixture.source("members", [{"bioguide_id":"E000295", "name_first":"Zoë"}])
    fixture.source("member_terms", [{"bioguide_id":"E000295", "term_index":0}])
    for link in fixture.joins:
        link["directions"]["forward"] = {"available":True}
    fixture.source("congress_bills", [
        {"bill_id":k, "title":title, "sponsor_bioguide_id":"E000295"}
        for k,title in [("30-hr-260", "Whole"), ("30-hr-260½", "Fraction")]
    ])
    # Force the fractional bill over the first partition threshold.
    fixture.source("bill_actions", [
        {"bill_id":"30-hr-260½", "action_index":i, "action_date":"1848-01-01",
         "action_text":"x"*132000 if i==0 else "Short"}
        for i in (3, 1, 2, 0)
    ])
    snapshot = fixture.root / "selected.json"
    snapshot.write_text(json.dumps({"tables":list(fixture.tables.values()), "joins":fixture.joins}))
    receipt = json.loads(subprocess.check_output([
        sys.executable, "-B", "scripts/build-prepared-profiles.py", "--all",
        "--snapshot", str(snapshot), "--input", str(fixture.root), "--output", str(fixture.output)
    ]))
    output = fixture.output
    if "${format}" == "Parquet":
        output = fixture.root / "packed"
        receipt = json.loads(subprocess.check_output([
            sys.executable, "-B", "scripts/profile_parquet/build.py", "--objects", str(fixture.output),
            "--manifest", receipt["manifest"], "--output", str(output)
        ]))
    files = {p.name:base64.b64encode(p.read_bytes()).decode() for p in output.iterdir()}
    print(json.dumps([json.loads(snapshot.read_text()), receipt["manifest"], files]))
finally:
    fixture.tearDown()
    fixture.doCleanups()
`], {encoding:'utf8', timeout:30000});
  assert.equal(result.status, 0, result.stderr);
  const [collection, manifest, files] = JSON.parse(result.stdout);
  const {outputFiles} = await build({stdin:{resolveDir:process.cwd(), contents:`
    export {readPreparedProfile} from './lib/prepared-profiles';
    export {resolveProfileInput, profileForJoin} from './lib/profile-keys';`},
    bundle:true, platform:'browser', format:'esm', write:false});
  const {readPreparedProfile, resolveProfileInput, profileForJoin} = await import(
    'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
  const table = id => collection.tables.find(d => d.id === id);
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    reads.push([url, options.method ?? 'GET']);
    if (options.method === 'HEAD') {
      const file = collection.tables.flatMap(d => d.members).find(f => f.url === url);
      return new Response(null, {headers:{etag:file.etag, 'content-length':String(file.byteSize)}});
    }
    const body = files[url.slice('/prepared-profiles/'.length)];
    if (!body) return new Response('', {status:404});
    const bytes = Buffer.from(body, 'base64');
    if (url.endsWith('.json')) return new Response(bytes);
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(new Headers(options.headers).get('range'));
    return new Response(bytes.subarray(+start, +end+1), {status:206, headers:{
      'content-range':'bytes '+start+'-'+end+'/'+bytes.length, 'content-length':String(end-start+1)
    }});
  });
  const memberRoute = resolveProfileInput(collection.tables, 'E000295');
  assert.equal(memberRoute.kind, 'profile');
  const sponsor = collection.joins.find(j => j.child === 'congress_bills');
  for (const [key, title] of [['30-hr-260½', 'Fraction'], ['30-hr-260', 'Whole']]) {
    const start = reads.length;
    const route = resolveProfileInput(collection.tables, key);
    assert.equal(route.kind, 'profile');
    const bill = await readPreparedProfile(collection, table(route.id), route.filters, manifest);
    assert.equal(bill?.row.title, title);
    assert.deepEqual(profileForJoin(collection, route.id, sponsor, bill.row), memberRoute);
    const gets = reads.slice(start).filter(([, method]) => method === 'GET');
    assert.equal(gets.length, format === 'Parquet' || title === 'Fraction' ? 4 : 3);
    assert.equal(gets.filter(([url]) => url.endsWith('.parquet')).length, format === 'Parquet' ? 2 : 0);
    const actions = bill.sections.bill_actions;
    assert.equal(actions.count, title === 'Fraction' ? 4 : 0);
    assert.deepEqual(actions.rows.map(a => a.action_index), title === 'Fraction' ? [0n, 1n, 2n] : []);
  }
  const member = await readPreparedProfile(collection, table(memberRoute.id), memberRoute.filters, manifest);
  assert.equal(member?.row.name_first, 'Zoë');
  assert.equal(member.sections.congress_bills.count, 2);
  assert.equal(member.sections.member_terms.rows[0].term_index, 0n);
  assert.ok(reads.every(([url, method]) => method === 'HEAD' || /^\/prepared-profiles\/[a-f0-9]{64}\.(json|parquet)$/.test(url)));
});
