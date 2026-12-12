import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { build } from 'esbuild';

// Exercise the actual bytes at the Python/browser boundary, including a directory split.
test('a Python profile index preserves the exact identities used by the browser', async () => {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      export * from './lib/profile-blocks';
      export { filterKey } from './lib/filter-values';` },
    bundle: true, platform: 'browser', format: 'esm', write: false,
  });
  const { canonicalKey, readProfileBlock, filterKey } = await import(
    'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
  );
  const samples = [
    [['VARCHAR'], ['30-hr-260½']],
    [['VARCHAR'], ['30-hr-260']],
    [['VARCHAR', 'BIGINT'], ['E000295', '0']],
    [['VARCHAR', 'BIGINT'], ['E000295', '9007199254740993']],
    [['INTEGER', 'DATE'], ['-002', '2024-02-29']],
    [['VARCHAR', 'TIMESTAMP WITH TIME ZONE'], ['R001', '2026-12-12T07:34:56.123456789-05:00']],
    [['VARCHAR'], [' 00 "é" / é\u0301 🏛 ']],
  ];
  const result = spawnSync(process.env.SOURCE_CATALOG_PYTHON || 'python3', ['-B', '-c', `
import json, sys
from scripts.profile_blocks import build_blocks, canonical_key
entries = [(canonical_key(types, values), {"index": i})
           for i, (types, values) in enumerate(json.load(sys.stdin))]
blocks = {}
root = build_blocks("examples", entries, lambda h, b: blocks.update({h: b.decode()}), target_bytes=256)
print(json.dumps([root, blocks]))
`], { input: JSON.stringify(samples), encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  const [root, blocks] = JSON.parse(result.stdout);
  assert.ok(Object.keys(blocks).length > 1);
  const unknown = [];
  const load = async hash => {
    if (!Object.hasOwn(blocks, hash)) {
      unknown.push(hash);
      return undefined;
    }
    return new TextEncoder().encode(blocks[hash]);
  };
  for (const [index, [types, values]] of samples.entries()) {
    const key = canonicalKey(types, values);
    assert.equal(key, JSON.stringify(types.map((t, i) => filterKey(values[i], t))));
    assert.deepEqual(await readProfileBlock('examples', root, key, load), { index });
  }
  const alias = canonicalKey(['VARCHAR', 'TIMESTAMP WITH TIME ZONE'], ['R001', '2026-12-12T12:34:56.123456789Z']);
  assert.deepEqual(await readProfileBlock('examples', root, alias, load), { index: 5 });
  const missing = canonicalKey(['VARCHAR', 'BIGINT'], ['E000295', '9007199254740992']);
  assert.ok(missing);
  assert.equal(await readProfileBlock('examples', root, missing, load), undefined);
  // A loader exception would be caught as a miss by the reader.
  assert.deepEqual(unknown, []);
});
