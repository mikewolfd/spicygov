import assert from 'node:assert/strict';
import test from 'node:test';
import {inventory} from '../scripts/profile_batches/inventory.mjs';

function table(id, rows, bytes) {
  return {id, family:'sample', rows, bytes, metadataState:'older-publication',
    members:[{url:'a', rows, byteSize:bytes}],
    recordIdentity:{basis:'declared_main_key', columns:['b','a']},
    columns:[{name:'a', type:'BIGINT'}, {name:'b', type:'VARCHAR'}]};
}

test('preserve order, disposition, warnings and independent byte and row limits offline', t => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected network read'));
  const first = table('first', 500000, 128 * 1024 ** 2);
  first.members.push({url:'0', rows:0, byteSize:10});
  first.members[0].byteSize -= 10;
  const {tables, warnings} = inventory(JSON.stringify({warnings:['prior'], tables:[
    first, table('rows',500001,100), table('bytes',1,128 * 1024 ** 2 + 1),
    {...table('evidence',2,3), category:'diagnostics'},
    {...table('unknown',0,1), metadataState:'incompatible'},
  ]}));
  assert.deepEqual(tables.map(t => t.large), [false,true,true,false,false]);
  assert.deepEqual(tables.map(t => t.kind), ['record','record','record','supporting','unavailable']);
  assert.deepEqual(tables[0].members, first.members);
  assert.equal(tables[0].multipart,true);
  assert.equal(tables[0].metadataState,'older-publication');
  assert.deepEqual(tables[0].key, first.columns.reverse());
  assert.deepEqual(warnings,['prior']);
});

test('refuse repeated IDs and unreconciled member totals', () => {
  const first = table('a',2,3);
  assert.throws(() => inventory(JSON.stringify({tables:[first,first]})), /duplicate/);
  assert.throws(() => inventory(JSON.stringify({tables:[{...first, memberCount:2}]})), /member/);
  assert.throws(() => inventory(JSON.stringify({tables:[{...first, rows:3}]})), /member/);
});
