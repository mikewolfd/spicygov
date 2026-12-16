import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { explorerLinkScript, homeAssets, prerenderIndex } from '../scripts/prerender-home.mjs';

const { outputFiles } = await build({
  stdin: { contents: "export * from './app/home-render'; export { isExplorerLink } from './lib/explorer-location';", resolveDir: process.cwd() },
  bundle: true, platform: 'node', format: 'cjs', write: false, packages: 'external',
  loader: { '.webp': 'empty', '.css': 'empty' }, external: ['./home-data'],
});
const loaded = { exports: {} };
new Function('require', 'module', 'exports', outputFiles[0].text)(createRequire(import.meta.url), loaded, loaded.exports);
const { explorerLinkParams, isExplorerLink, render } = loaded.exports;

test('the homepage keeps both connectors and links each SpicyRegs label to its current table', () => {
  const connectors = render().match(/<section id="connectors".*?<\/section>/s)?.[0];
  assert.ok(connectors?.includes('href="https://spicy-regs.dev/about"'));
  assert.ok(connectors.includes('href="https://civictechdc.github.io/congressional-tech/archive/"'));
  const nav = connectors.match(/<nav\b.*?<\/nav>/s)?.[0];
  assert.ok(nav, 'SpicyRegs table links must be in the initial HTML');
  const links = [...nav.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([^<]+)/g)];
  const expected = [
    ['Virginia regulatory actions', 'state-actions'],
    ['Virginia rulemaking stages', 'state-stages'],
    ['Public comments in Virginia', 'state-comments'],
    ['Federal rules and proposals for state programs', 'state-program-approvals'],
    ['Comments posted each day by federal docket', 'docket-daily-comment-volume'],
  ];
  assert.deepEqual(links.map(([, href, label]) => [label.trim(), href.replaceAll('&amp;', '&')]),
    expected.map(([label, id]) => [label, `https://ddk.spicygov.ai/?catalog=spicyregs&dataset=urn%3Addk%3Adataset%3A${id}&tab=Data`]));
});

const shell = `<!doctype html>
<html lang="en">
  <head>
    <title>SpicyGov</title>
    <script type="module" crossorigin src="/assets/main-A.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/explorer-location-B.js">
  </head>
  <body><div id="root"></div></body>
</html>
`;
const manifest = {
  'index.html': { file: 'assets/main-A.js', imports: ['_explorer-location.js'], dynamicImports: ['app/home.tsx'] },
  '_explorer-location.js': { file: 'assets/explorer-location-B.js' },
  '_jsx-runtime.js': { file: 'assets/jsx-runtime-C.js' },
  '_mcp-copy.js': { file: 'assets/mcp-copy-D.js', imports: ['_jsx-runtime.js'] },
  'app/home.tsx': { file: 'assets/home-E.js', imports: ['_jsx-runtime.js', '_explorer-location.js', '_mcp-copy.js'], css: ['assets/home-F.css'] },
};
const preload = '<link rel="preload" as="image" imageSrcSet="/assets/capitol-560-G.webp 560w" fetchPriority="high"/>';
const markup = '<header><nav><a class="wordmark" href="/">spicygov</a></nav></header><main><img src="/assets/capitol-1100-H.webp"/></main>';

test('collects the home chunk graph once, with its stylesheet', () => {
  assert.deepEqual(homeAssets(manifest), {
    modules: ['assets/home-E.js', 'assets/jsx-runtime-C.js', 'assets/explorer-location-B.js', 'assets/mcp-copy-D.js'],
    css: ['assets/home-F.css'],
  });
  assert.throws(() => homeAssets({}), /no chunk for app\/home.tsx/);
});

test('prerenders markup into the root and hoists resource hints to head', () => {
  const html = prerenderIndex(shell, { markup: preload + markup, explorerLinkParams, ...homeAssets(manifest) });
  const [head, body] = html.split('</head>');
  assert.match(body, /<div id="root"><header>.*<\/main><\/div>/);
  assert.ok(!body.includes('rel="preload"'), 'hydrated markup must not contain hoisted hints');
  assert.ok(head.includes(preload));
  assert.ok(head.includes('<link rel="modulepreload" crossorigin href="/assets/home-E.js">'));
  assert.equal(head.split('/assets/explorer-location-B.js').length, 2, 'existing preloads are not repeated');
  assert.ok(head.indexOf('<script>') < head.indexOf('id="home-css"'), 'explorer check never waits for the stylesheet');
  assert.ok(head.includes('<style>html[data-explorer-link] #root{visibility:hidden}</style>'));
});

test('refuses shells and render output it cannot place safely', () => {
  const assets = { explorerLinkParams, ...homeAssets(manifest) };
  assert.throws(() => prerenderIndex(shell.replace('<div id="root"></div>', '<div id="root">x</div>'), { markup, ...assets }), /empty root/);
  assert.throws(() => prerenderIndex(shell, { markup: preload, ...assets }), /Unexpected prerendered/);
  assert.throws(() => prerenderIndex(shell, { markup, ...assets, css: [] }), /at least one landing page stylesheet/);
  const multi = prerenderIndex(shell, { markup, ...assets, css: ['assets/site-header-A.css', 'assets/home-F.css'] });
  assert.ok(multi.includes('href="/assets/site-header-A.css" data-home-css id="home-css"'));
  assert.ok(multi.includes('href="/assets/home-F.css" data-home-css'));
});

test('inline explorer check agrees with isExplorerLink', () => {
  const script = explorerLinkScript(explorerLinkParams).replace(/^<script>|<\/script>$/g, '');
  const searches = ['', '?utm_source=x', '?q=medicare', '?table=congress_bills', '?view=profile', '?mt=1', '?where=a&utm=b', '?mark=1-2'];
  for (const search of searches) {
    let marked = false;
    const document = { documentElement: { setAttribute: name => { marked = name === 'data-explorer-link'; } } };
    new Function('location', 'document', script)({ search }, document);
    assert.equal(marked, isExplorerLink(search), search);
  }
  assert.throws(() => explorerLinkScript(['ok', 'x"y']), /Unexpected explorer link parameters/);
});
