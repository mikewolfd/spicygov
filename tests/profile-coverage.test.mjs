import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {auditProfiles} from '../scripts/audit-profile-coverage.mjs';

const digest = 'a'.repeat(64);
const prefix = 'materialized/rulemaking/snapshots/snapshot_one';
const rulemaking = {format_version: 2, dataset: 'rulemaking', snapshot_id: 'snapshot_one'};
const key = ['candidate_id', 'cycle'];
const relation = {child: 'roll_call_votes', child_columns: ['related_id'],
  parent: 'roll_call_votes', parent_columns: ['id']};

function inputs() {
  const schema = {
    roll_call_votes: ['id', 'related_id', 'congress', 'session'],
    fec_candidate_history: key,
    evidence: ['id'],
  };
  const tables = Object.entries(schema).map(([name, fields]) => [name, fields.map(f => [f, 'VARCHAR'])]);
  return {
    '/publication.v2.json': {version: 2, families: {sample: {
      artifactDigest: 'sha256:' + digest, prefix: 'generations/sample/' + digest,
      tables: Object.fromEntries(tables.map(([id, columns]) => [id + '.parquet', {
        rows: id === 'fec_candidate_history' ? 500001 : 2, byteSize: 100, columns,
      }])),
    }}},
    '/explorer-metadata.v1.json': {
      format: 'spicy-regs-explorer-metadata', version: 1, generatedAt: '2026-12-07',
      publication: {families: {sample: 'sha256:' + digest}},
      tables: Object.fromEntries(tables.map(([id, columns]) => [id, {
        family: 'sample', publicationSchema: columns,
        metadataStatus: 'documented', sourceStatus: 'documented',
        category: id === 'evidence' ? 'source_evidence' : 'query_data',
        recordIdentity: {basis: 'declared_main_key', uniqueness: 'unknown',
          columns: id === 'fec_candidate_history' ? key : ['id']},
      }])),
      joins: [{...relation, directions: {forward: {available: true}, reverse: {available: false}}},
        {...relation, parent: 'unpublished'}],
      omittedJoins: [{child: 'evidence', parent: 'roll_call_votes', reason: 'Needs review'}],
      navigation: ['roll_call_votes', 'unpublished'].map(source => ({
        id: 'ref_' + source, source, fields: [], mode: 'row', meaning: 'Related record',
        ruleVersion: 'source-navigation/1', elementPath: [], available: false,
        targets: [{table: 'roll_call_votes', columns: ['id'], guards: [],
          keys: [{parts: [{from: 'row', path: ['related_id']}], pattern: '.+', separator: ''}]}],
      })),
    },
    '/materialized/rulemaking/latest.json': {...rulemaking, manifest_key: prefix + '/manifest.json'},
    ['/' + prefix + '/manifest.json']: {...rulemaking, artifacts: {'rules.parquet': {
      visibility: 'public', remote_key: prefix + '/rules.parquet', rows: 1, bytes: 40, sha256: digest,
    }}},
    '/comments-publication.json': {format_version: 1, files: {}, source: {}},
  };
}

async function run(t, data) {
  const requested = [];
  const request = t.mock.method(globalThis, 'fetch', async (url, init) => {
    requested.push([url, init.headers.get('user-agent')]);
    const raw = data[new URL(url).pathname];
    if (raw instanceof Error) throw raw;
    return Response.json(raw ?? null, {status: raw ? 200 : 404});
  });
  const report = await auditProfiles();
  assert.equal(globalThis.fetch, request);
  assert.ok(requested.every(([url, ua]) => url.endsWith('.json') && ua.includes('SpicyGov')));
  return report;
}

test('selected collection preserves key order, scoped browse, supporting roles and unavailable destinations', async t => {
  const data = inputs();
  const report = await run(t, data);
  assert.equal(report.inputsLoaded, true);
  assert.equal(report.inputs.length, Object.keys(data).length);
  for (const {url, sha256} of report.inputs) {
    assert.equal(sha256, createHash('sha256').update(JSON.stringify(data[new URL(url).pathname])).digest('hex'));
  }
  const find = id => report.tables.find(row => row.table === id);
  assert.deepEqual(find('fec_candidate_history').disposition.columns, key);
  assert.deepEqual(find('fec_candidate_history').groupColumns, ['candidate_id']);
  assert.equal(find('fec_candidate_history').lookup, 'bounded-scan');
  assert.equal(find('evidence').disposition.kind, 'supporting');
  assert.equal(find('rules').publication, 'rulemaking');
  assert.equal(find('rules').disposition.kind, 'unavailable');
  assert.deepEqual(find('roll_call_votes').sharedFields.find(f => f.axis === 'session').requires, ['congress']);
  const {joins, rejected, omitted, navigation, excludedNavigation} = report.relationships;
  assert.equal(joins.length, 1);
  assert.equal(joins[0].forward.available, true);
  assert.equal(joins[0].reverse.available, false);
  assert.equal(rejected[0].target, 'unpublished');
  assert.equal(omitted[0].reason, 'Needs review');
  assert.equal(navigation[0].forward.available, false);
  assert.equal(navigation[0].reverse.available, false);
  assert.equal(excludedNavigation[0].source, 'unpublished');
});

test('missing secondary inputs are gaps even when main metadata loads', async t => {
  const data = inputs();
  data['/comments-publication.json'] = new Error('network failure');
  const report = await run(t, data);
  assert.equal(report.inputsLoaded, false);
  assert.equal(report.inputs.find(i => i.url.endsWith('comments-publication.json')).error, 'network failure');
  assert.match(report.warnings.join(' '), /Comments/);
  assert.ok(report.tables.length);
});

test('invalid metadata never yields a successful empty inventory', async t => {
  const data = inputs();
  data['/explorer-metadata.v1.json'] = {version: -1};
  const report = await run(t, data);
  assert.equal(report.inputsLoaded, false);
  assert.equal(report.metadata.state, 'unavailable');
  assert.ok(report.tables.every(row => row.disposition.kind === 'unavailable'));
});

test('retain relationship evidence and distinguish catalog rejection reasons from source declarations', async t => {
  const data = inputs();
  const metadata = data['/explorer-metadata.v1.json'];
  metadata.tables.evidence.joinAudit = {status: 'excluded', reason: 'Evidence only'};
  Object.assign(metadata.joins[0], {role: 'reference', completeKey: {child: false, parent: true}});
  metadata.joins.push({...relation, child_columns: ['absent']}, {...relation, parent_columns: []});
  const [active, excluded] = metadata.navigation;
  active.role = 'reference';
  active.targets[0].completeKey = true;
  excluded.unavailableReason = 'Source paused';
  Object.assign(excluded.targets[0], {
    unavailableReason: 'Target missing', completeKey: false,
    directions: {forward: {available: true, lookup: {status: 'scan'}}},
  });
  const report = await run(t, data);
  const {joins, rejected, navigation, excludedNavigation} = report.relationships;
  assert.equal(report.tables.find(row => row.table === 'evidence').joinAudit.reason, 'Evidence only');
  assert.equal(joins[0].role, 'reference');
  assert.deepEqual(joins[0].completeKey, {child: false, parent: true});
  assert.match(rejected[0].reason, /not published/);
  assert.match(rejected[1].reason, /no longer published/);
  assert.match(rejected[2].reason, /invalid or incomplete/);
  assert.equal(navigation[0].role, 'reference');
  assert.equal(navigation[0].completeKey, true);
  assert.equal(excludedNavigation[0].reason, 'Source paused');
  const target = excludedNavigation[0].targets[0];
  assert.equal(target.reason, 'Target missing');
  assert.deepEqual(target.targetColumns, ['id']);
  assert.deepEqual(target.forward, {available: false, declaredAvailable: true, lookup: 'scan'});
});
