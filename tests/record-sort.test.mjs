import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
async function module(path) {
  const {outputFiles} = await build({entryPoints: [path], bundle: true, platform: 'node', format: 'esm', write: false});
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}
const {sortModeFor, sortValue, compareEntries} = await module('lib/record-sort.ts');
const {readLocation, makeHref} = await module('lib/explorer-location.ts');
test('dates, numbers, booleans and missing values retain their sort meaning', () => {
  for (const direction of ['asc', 'desc']) {
    const sort = {column: 'field', direction};
    const entries = [null, 10, 2, NaN].map((value, position) => ({value: sortValue(value), position})).sort((a, b) => compareEntries(a, b, sort));
    assert.deepEqual(entries.map(entry => entry.position), direction === 'asc' ? [2, 1, 0, 3] : [1, 2, 0, 3]);
  }
  assert.ok(compareEntries({value: sortValue(new Date('2020-01-01')), position: 0}, {value: sortValue(new Date('2024-01-01')), position: 1}, {column: 'date', direction: 'asc'}) < 0);
  assert.ok(compareEntries({value: false, position: 0}, {value: true, position: 1}, {column: 'flag', direction: 'asc'}) < 0);
  assert.equal(sortValue(new Date('invalid')), null);
});

function assertOrder(values, asc, desc, sort, columnType = 'VARCHAR') {
  const mode = sortModeFor('lobbying_quarterly_profiles', sort, columnType);
  const entries = values.map((value, position) => ({value: sortValue(value, mode), position}));
  for (const [direction, expected] of [['asc', asc], ['desc', desc]]) {
    const compare = (a, b) => compareEntries(a, b, {column: sort, direction});
    assert.deepEqual([...entries].sort(compare).map(entry => entry.position), expected);
    for (const [i, left] of expected.entries()) {
      for (const [j, right] of expected.entries()) {
        assert.equal(Math.sign(compare(entries[left], entries[right])), Math.sign(i - j));
      }
    }
  }
}

test('quarterly money sorts exactly with physical ties, a lexical group for invalid text and nulls last', () => {
  const values = [
    '10000.000000', '9000.000000', null, '9007199254740993.000000000000000002',
    '-9007199254740993.000000000000000002', '-0.10', '0.100', '-000.00', '09000',
    '9007199254740993.000000000000000001', '-9007199254740993.000000000000000001',
    '9x', '1e3', '', '0.100000000000000000001', '0', null,
  ];
  const asc = [4, 10, 5, 7, 15, 6, 14, 1, 8, 0, 9, 3, 13, 12, 11, 2, 16];
  const desc = [11, 12, 13, 3, 9, 0, 1, 8, 14, 6, 7, 15, 5, 10, 4, 2, 16];
  for (const column of ['income', 'expenses', 'original_income', 'original_expenses',
    'income_amendment_change', 'expenses_amendment_change']) {
    assertOrder(values, asc, desc, column);
  }
  assert.equal(sortModeFor('lobbying_filings', 'income', 'VARCHAR'), 'default');
  assert.equal(sortModeFor('lobbying_quarterly_profiles', 'client_id', 'VARCHAR'), 'default');
  assert.equal(sortValue('10000.000000', sortModeFor('lobbying_filings', 'income', 'VARCHAR')), '10000.000000');
});

test('quarterly sort modes require a VARCHAR column and preserve native scalars', () => {
  for (const type of ['INTEGER', 'BIGINT', 'DOUBLE', 'DATE', 'BOOLEAN', undefined]) {
    assert.equal(sortModeFor('lobbying_quarterly_profiles', 'income', type), 'default');
    assert.equal(sortModeFor('lobbying_quarterly_profiles', 'filing_period', type), 'default');
  }
  assertOrder([10, 2], [1, 0], [0, 1], 'income', 'INTEGER');
  assert.equal(sortValue(10, 'decimal-text'), 10);
});

test('native quarter names sort in calendar order with stable ties, unknown codes and nulls', () => {
  assertOrder(
    ['second_quarter', 'first_quarter', null, 'fourth_quarter', 'third_quarter',
      'second_quarter', '01', 'constructor', null],
    [1, 0, 5, 4, 3, 6, 7, 2, 8], [7, 6, 3, 4, 0, 5, 1, 2, 8], 'filing_period',
  );
  assert.equal(sortModeFor('lobbying_filings', 'filing_period', 'VARCHAR'), 'default');
});

test('sort, filters and page history survive shared URLs; clearing sort removes its parameters', () => {
  const state = {id: 'records', filters: [{column: 'name', value: 'A & B'}], cursor: 93, view: 'records', sort: {column: 'event date', direction: 'desc'}, trail: [0, 47], from: 'Related records'};
  assert.deepEqual(readLocation(makeHref(state).slice(1)), state);
  assert.deepEqual(readLocation(makeHref({...state,detail:true}).slice(1)),{...state,detail:true});
  const cleared = makeHref({...state, sort: undefined, cursor: 0, trail: []});
  assert.equal(new URLSearchParams(cleared.slice(2)).has('sort'), false);
  assert.equal(new URLSearchParams(cleared.slice(2)).has('order'), false);
  assert.equal(readLocation('?table=records&sort=id').sort.direction, 'asc');
});
