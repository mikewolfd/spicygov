// Prerender the landing page into dist/index.html after `vite build`.
//
// Without this, index.html has an empty root and nothing appears until the
// entry script, the home chunk and React have downloaded and run. The
// prerendered markup shows text and the hero image on the first response;
// app/home.tsx hydrates it. Explorer links share index.html, so a small inline
// script hides the landing page before first paint and app/start.ts clears it.
import { access, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const buildManifest = '.vite/build-manifest.json';
const emptyRoot = '<div id="root"></div>';

/** The home chunk's module graph and styles, from Vite's build manifest. */
export function homeAssets(manifest, entry = 'app/home.tsx') {
  const modules = [];
  const css = new Set();
  const visit = key => {
    if (modules.includes(manifest[key]?.file)) return;
    const chunk = manifest[key];
    if (!chunk?.file) throw Error(`Build manifest has no chunk for ${key}`);
    modules.push(chunk.file);
    for (const child of chunk.imports ?? []) visit(child);
    for (const file of chunk.css ?? []) css.add(file);
  };
  visit(entry);
  return { modules, css: [...css] };
}

export function explorerLinkScript(params) {
  if (!params.length || params.some(key => !/^[A-Za-z]+$/.test(key))) throw Error('Unexpected explorer link parameters');
  return '<script>(function(){var p=new URLSearchParams(location.search);'
    + `if(${JSON.stringify(params)}.some(function(k){return p.has(k)}))`
    + "document.documentElement.setAttribute('data-explorer-link','')})()</script>";
}

/** Insert the prerendered markup, its styles and module preloads into index.html. */
export function prerenderIndex(html, { markup, css, modules, explorerLinkParams }) {
  if (html.split(emptyRoot).length !== 2) throw Error('index.html must contain exactly one empty root');
  if (!css.length) throw Error('Expected at least one landing page stylesheet, found 0');
  // React emits resource hints (the hero image preload) ahead of the markup.
  // Move them to <head>, where they belong and where hydration never sees them.
  const hints = markup.match(/^(?:<link rel="preload"[^>]*\/>)*/)[0];
  const body = markup.slice(hints.length);
  if (!body || body.includes(emptyRoot) || /^<link/.test(body)) throw Error('Unexpected prerendered landing page');
  const head = [
    ...modules.filter(file => !html.includes(`"/${file}"`))
      .map(file => `<link rel="modulepreload" crossorigin href="/${file}">`),
    ...(hints.match(/<link[^>]*\/>/g) ?? []),
    // Runs before the stylesheet so it never waits for it.
    explorerLinkScript(explorerLinkParams),
    '<style>html[data-explorer-link] #root{visibility:hidden}</style>',
    ...css.map((file, i) => `<link rel="stylesheet" crossorigin href="/${file}" data-home-css${i === 0 ? ' id="home-css"' : ''}>`),
  ];
  if (html.split('</head>').length !== 2) throw Error('index.html must contain one </head>');
  return html.replace('</head>', `  ${head.join('\n    ')}\n  </head>`)
    .replace(emptyRoot, `<div id="root">${body}</div>`);
}

async function main() {
  const root = process.cwd();
  const dist = resolve('dist');
  const manifest = JSON.parse(await readFile(join(dist, buildManifest), 'utf8'));
  const { build } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const out = resolve('.cache/home-prerender');
  await build({
    configFile: false, root, logLevel: 'warn', plugins: [react()],
    resolve: { alias: { '@': `${root}/` } },
    build: { ssr: 'app/home-render.tsx', outDir: out, emptyOutDir: true },
  });
  const { render, explorerLinkParams } = await import(pathToFileURL(join(out, 'home-render.js')).href);
  const markup = render();
  // Server and client builds hash assets identically; fail if they ever disagree.
  for (const [path] of markup.matchAll(/\/assets\/[^"'\s,]+/g)) await access(join(dist, path));
  const indexPath = join(dist, 'index.html');
  const html = await readFile(indexPath, 'utf8');
  await writeFile(indexPath, prerenderIndex(html, { markup, explorerLinkParams, ...homeAssets(manifest) }));
  await rm(join(dist, '.vite'), { recursive: true, force: true });
  await rm(out, { recursive: true, force: true });
  console.log(`Prerendered landing page into dist/index.html (${markup.length} bytes of markup)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
