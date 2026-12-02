import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['lib/exact-json.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { MAX_DEPTH, JsonBoundError, validateExactJson, parseExact } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);

const navBuild = await build({
  entryPoints: ['lib/navigation.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { fccDocumentOutcome, elements } = await import(
  `data:text/javascript;base64,${Buffer.from(navBuild.outputFiles[0].contents).toString('base64')}`
);

test('MAX_DEPTH is 128 and allows nesting up to 128 containers', () => {
  assert.equal(MAX_DEPTH, 128);
  const exactArray = '['.repeat(128) + ']'.repeat(128);
  assert.doesNotThrow(() => validateExactJson(exactArray));
  const parsedArray = parseExact(exactArray);
  let cursor = parsedArray;
  for (let i = 0; i < 127; i++) {
    assert.ok(Array.isArray(cursor) && cursor.length === 1);
    cursor = cursor[0];
  }
  assert.deepEqual(cursor, []);

  const exactObject = '{"a":'.repeat(128) + '1' + '}'.repeat(128);
  assert.doesNotThrow(() => parseExact(exactObject));

  // Alternating array and object containers count together toward MAX_DEPTH.
  const exactMixed = '[{"a":'.repeat(64) + 'null' + '}]'.repeat(64);
  assert.doesNotThrow(() => parseExact(exactMixed));
});

test('nesting deeper than MAX_DEPTH fails closed before JSON.parse', () => {
  const deepArray = '['.repeat(129) + ']'.repeat(129);
  assert.throws(
    () => parseExact(deepArray),
    (err) => err instanceof JsonBoundError && err.code === 'max_depth' && err.offset === 128,
  );

  const deepObject = '{"a":'.repeat(129) + '1' + '}'.repeat(129);
  assert.throws(
    () => parseExact(deepObject),
    (err) => err instanceof JsonBoundError && err.code === 'max_depth',
  );

  // Mixed containers exceeding MAX_DEPTH by 1.
  const deepMixed = '[{"a":'.repeat(64) + '[' + ']' + '}]'.repeat(64);
  assert.throws(
    () => parseExact(deepMixed),
    (err) => err instanceof JsonBoundError && err.code === 'max_depth',
  );

  // Hostile stack-bomb payload is refused iteratively without calling JSON.parse.
  const originalParse = JSON.parse;
  let called = false;
  JSON.parse = (...args) => {
    called = true;
    return originalParse(...args);
  };
  try {
    assert.throws(
      () => parseExact('['.repeat(50_000)),
      (err) => err instanceof JsonBoundError && err.code === 'max_depth' && err.offset === 128,
    );
    assert.equal(called, false);
  } finally {
    JSON.parse = originalParse;
  }
});

test('brackets and quotes inside string literals do not affect nesting depth', () => {
  const payload = JSON.stringify({
    brackets: '['.repeat(300) + '{'.repeat(300) + '}'.repeat(300) + ']'.repeat(300),
    escaped: '"{\\"[[[[[[\\""\\\\',
  });
  assert.deepEqual(parseExact(payload), JSON.parse(payload));
});

test('duplicate object keys fail closed at root, nested, escaped-Unicode, and prototype-key scopes', () => {
  assert.throws(
    () => parseExact('{"status":"ok","status":"error"}'),
    (err) => err instanceof JsonBoundError && err.code === 'duplicate_key' && err.key === 'status',
  );

  // Nested object duplicate key.
  assert.throws(
    () => parseExact('{"outer":{"a":1,"b":2,"a":3}}'),
    (err) => err instanceof JsonBoundError && err.code === 'duplicate_key' && err.key === 'a',
  );

  // Unicode escape normalization catches disguised duplicate keys.
  assert.throws(
    () => parseExact('{"\\u0061":1,"a":2}'),
    (err) => err instanceof JsonBoundError && err.code === 'duplicate_key' && err.key === 'a',
  );
  assert.throws(
    () => parseExact('{"a\\nb":1,"a\\u000ab":2}'),
    (err) => err instanceof JsonBoundError && err.code === 'duplicate_key' && err.key === 'a\nb',
  );
  assert.throws(
    () => parseExact('{"\\uD83D\\uDE00":1,"😀":2}'),
    (err) => err instanceof JsonBoundError && err.code === 'duplicate_key' && err.key === '😀',
  );

  // Empty key and prototype-property keys.
  assert.throws(
    () => parseExact('{"":1,"":2}'),
    (err) => err instanceof JsonBoundError && err.code === 'duplicate_key' && err.key === '',
  );
  assert.throws(
    () => parseExact('{"__proto__":1,"__proto__":2}'),
    (err) => err instanceof JsonBoundError && err.code === 'duplicate_key' && err.key === '__proto__',
  );
  assert.throws(
    () => parseExact('{"\\u005f_proto__":1,"__proto__":2}'),
    (err) => err instanceof JsonBoundError && err.code === 'duplicate_key' && err.key === '__proto__',
  );
  assert.throws(
    () => parseExact('{"constructor":1,"constructor":2}'),
    (err) => err instanceof JsonBoundError && err.code === 'duplicate_key' && err.key === 'constructor',
  );
});

test('custom maxDepth option and whitespace-padded primitives behave strictly', () => {
  assert.deepEqual(parseExact(' \t\n 42 \r\n '), 42);
  assert.deepEqual(parseExact('{"a":1}', false, { maxDepth: 1 }), { a: 1 });
  assert.throws(
    () => parseExact('{"a":{"b":1}}', false, { maxDepth: 1 }),
    (err) => err instanceof JsonBoundError && err.code === 'max_depth',
  );
  assert.deepEqual(parseExact('[-0, -0.5, 0e0, 1e+2, 1E-2]'), [-0, -0.5, 0, 100, 0.01]);
  assert.throws(() => parseExact(null), TypeError);
});

test('identical keys in sibling or nested distinct objects remain valid', () => {
  const valid = '{"a":{"k":1,"nested":{"k":2}},"b":{"k":3},"list":[{"k":4},{"k":5}]}';
  assert.deepEqual(parseExact(valid), {
    a: { k: 1, nested: { k: 2 } },
    b: { k: 3 },
    list: [{ k: 4 }, { k: 5 }],
  });
});

test('existing 64-bit integer and BigInt receipt checks remain intact', () => {
  // Safe integers stay numbers; unsafe integers become exact BigInts.
  assert.equal(parseExact('9007199254740991'), 9007199254740991);
  assert.equal(parseExact('9007199254740993'), 9007199254740993n);
  assert.equal(parseExact('-9007199254740993'), -9007199254740993n);
  assert.equal(parseExact('18446744073709551615', true), 18446744073709551615n);
  assert.equal(parseExact('-9223372036854775808', true), -9223372036854775808n);

  // Reference mode rejects decimals, scientific notation, and out-of-64-bit-range integers
  // as {unsupportedJsonNumber} without dropping sibling items.
  assert.deepEqual(
    parseExact('[7.0, 7e0, 18446744073709551616, -9223372036854775809, 999999999999999999999999999, 42]', true),
    [
      { unsupportedJsonNumber: '7.0' },
      { unsupportedJsonNumber: '7e0' },
      { unsupportedJsonNumber: '18446744073709551616' },
      { unsupportedJsonNumber: '-9223372036854775809' },
      { unsupportedJsonNumber: '999999999999999999999999999' },
      42,
    ],
  );
});

test('malformed JSON syntax and invalid options fail closed', () => {
  for (const bad of [
    '',
    '   ',
    '{',
    '{"a":1,}',
    '[1,]',
    '{"a": 01}',
    '{"a": -01}',
    '{"a": +1}',
    '{"a": 1.}',
    '{"a": 1e}',
    '{"a": "\n"}',
    '{"a": "\\x"}',
    '{"a": "\\u123g"}',
    'true1',
    '[true1]',
    'true false',
    '{} []',
  ]) {
    assert.throws(() => parseExact(bad), SyntaxError, `expected SyntaxError for ${JSON.stringify(bad)}`);
  }
  assert.throws(() => parseExact('{}', false, { maxDepth: 0 }), RangeError);
  assert.throws(() => parseExact('{}', false, { maxDepth: -5 }), RangeError);
  assert.throws(() => parseExact('{}', false, { maxDepth: 1.5 }), RangeError);
});

test('public receipt consumers in navigation fail closed on duplicate keys or excessive depth', () => {
  const url = 'https://docs.fcc.gov/public/attachments/DOC-1.pdf';
  const digest = 'sha256:' + 'a'.repeat(64);
  const dupReceipt = `[{"url":"${url}","status":"error","status":"ok","source_sha256":"${digest}","page_count":1,"error":null}]`;
  assert.equal(fccDocumentOutcome(url, { pdf_extraction_results_json: dupReceipt }).state, 'malformed');

  const deepRef = '['.repeat(130) + ']'.repeat(130);
  const spec = {
    id: 'meeting_nominations',
    source: 'committee_meetings',
    fields: ['refs'],
    field: 'refs',
    targets: [],
    mode: 'array',
    meaning: 'test',
    elementPath: [],
    ruleVersion: 'source-navigation/1',
  };
  assert.equal(elements(spec, { refs: deepRef }).state, 'unsupported shape');
});
