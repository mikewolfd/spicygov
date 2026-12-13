import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['lib/briefing.ts'], bundle: true, format: 'esm', write: false,
});
const { examples, examplePrompt } =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

test('copying an example preserves its answer and maps each inline citation to the original record', () => {
  for (const example of examples) {
    const prompt = examplePrompt(example);
    assert.ok(prompt.startsWith(example.question));
    assert.match(example.followUp, /\?$/);
    assert.ok(example.sourceNotes.length > 0);
    assert.ok(prompt.includes(example.followUp + ' ' + example.sourceNotes));
    assert.match(prompt, /cannot open a source/);
    const links = example.answer.filter(part => typeof part !== 'string');
    assert.ok(links.length > 0);
    for (const [index, { label, url }] of links.entries()) {
      assert.equal(new URL(url).protocol, 'https:');
      assert.ok(prompt.includes(label + ' [' + (index + 1) + ']'));
      assert.ok(prompt.includes('[' + (index + 1) + '] ' + url));
    }
    const visible = example.answer.map(part => typeof part === 'string' ? part : part.label).join('');
    assert.ok(prompt.replace(/ \[\d+\]/g, '').includes(visible));
    for (const other of examples) {
      if (other !== example) assert.ok(!prompt.includes(other.question));
    }
  }
});

test('each citation has its own readable passage, surrounding source text and original', () => {
  for (const { answer } of examples) {
    const originals = new Set();
    for (const citation of answer) {
      if (typeof citation === 'string') continue;
      const { url, label, title, reference, publisher, passage, before, after } = citation;
      assert.ok(!originals.has(url), label);
      originals.add(url);
      assert.ok(title && reference && publisher && label);
      assert.equal(passage.length, 3);
      assert.ok(passage[1].trim(), label + ' has a highlight');
      assert.ok(before?.trim() || after?.trim(), label + ' can expand');
    }
  }
});
