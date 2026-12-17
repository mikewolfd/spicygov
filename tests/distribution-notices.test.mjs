import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const ROOT = resolve(import.meta.dirname, '..');

test('SiteFooter links to emitted license, notice, third-party, and brand files', () => {
  const headerSource = readFileSync(resolve(ROOT, 'components/site-header.tsx'), 'utf8');
  assert.match(headerSource, /href="\/LICENSE\.txt"/);
  assert.match(headerSource, /href="\/NOTICE\.txt"/);
  assert.match(headerSource, /href="\/third-party-licenses\.md"/);
  assert.match(headerSource, /BRAND\.md/);
});

test('source LICENSE, NOTICE, and BRAND files match expected SpicyGov attribution', () => {
  const license = readFileSync(resolve(ROOT, 'LICENSE'), 'utf8');
  const notice = readFileSync(resolve(ROOT, 'NOTICE'), 'utf8');
  const brand = readFileSync(resolve(ROOT, 'BRAND.md'), 'utf8');
  assert.match(license, /Apache License/);
  assert.match(notice, /Michael F\. Deeb and TealWolf Consulting LLC/);
  assert.ok(brand.trim().length > 50);
});

test('vite build config emits LICENSE.txt, NOTICE.txt, shadcn-LICENSE.txt, and third-party-licenses.md', () => {
  const viteConfig = readFileSync(resolve(ROOT, 'vite.config.ts'), 'utf8');
  for (const file of ['LICENSE.txt', 'NOTICE.txt', 'shadcn-LICENSE.txt', 'third-party-licenses.md']) {
    assert.ok(viteConfig.includes(file), `vite.config.ts must emit ${file}`);
  }
  const distDir = resolve(ROOT, 'dist');
  if (existsSync(resolve(distDir, 'index.html'))) {
    for (const file of ['LICENSE.txt', 'NOTICE.txt', 'shadcn-LICENSE.txt', 'third-party-licenses.md']) {
      const target = resolve(distDir, file);
      assert.ok(existsSync(target), `dist/${file} missing after build`);
      assert.ok(readFileSync(target, 'utf8').trim().length > 40, `dist/${file} is empty`);
    }
  }
});
