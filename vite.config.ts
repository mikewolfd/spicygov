import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error JavaScript validation module is also used by node checks.
import { validatePublicDirectory } from './scripts/catalog-public-validation.mjs';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath, URL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
function operationsBoundary(request: IncomingMessage, response: ServerResponse, next: () => void) {
  if (request.url?.startsWith('/ops/') || request.url?.startsWith('/__source-catalog-internal/')) {
    response.statusCode = 404;
    response.end('Local operations require npm run dev:ops');
    return;
  }
  next();
}
export default defineConfig({
  plugins: [react(), {
    name: 'public-catalog-boundary',
    apply: 'build',
    async buildStart() { await validatePublicDirectory(resolve('public'), {skipCatalogInspection: true}); },
    async closeBundle() {
      const sourcePeriods = await validatePublicDirectory(resolve('dist'), {collectSourcePeriods: true});
      await writeFile(resolve('dist/register-source-periods.v1.json'), JSON.stringify(sourcePeriods ?? {
        format: 'spicygov-register-source-periods', version: 1, status: 'unavailable',
      }) + '\n');
    },
  }, {
    name: 'local-operations-boundary',
    configureServer(server) { server.middlewares.use(operationsBoundary); },
    configurePreviewServer(server) { server.middlewares.use(operationsBoundary); },
  }],
  // scripts/prerender-home.mjs reads, then removes, this manifest.
  build: { manifest: '.vite/build-manifest.json', rollupOptions: { input: {
    sources: fileURLToPath(new URL('./sources/index.html', import.meta.url)),
    main: fileURLToPath(new URL('./index.html', import.meta.url)),
    mcp: fileURLToPath(new URL('./mcp/index.html', import.meta.url)),
    search: fileURLToPath(new URL('./search/index.html', import.meta.url)),
    entities: fileURLToPath(new URL('./entities/index.html', import.meta.url)),
    topics: fileURLToPath(new URL('./topics/index.html', import.meta.url)),
  } } },
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
});
