import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, URL } from 'node:url';

/**
 * Standalone Vite build for co-routing `/entities/` alongside `spicydash` on `spicygov.ai`.
 *
 * Every emitted HTML, JS, CSS, Web Worker, and license notice file lives strictly under
 * `dist-entities/entities/` (`assetsDir: 'entities/assets'`, `publicDir: false`) so merging
 * `dist-entities/entities/` into `spicydash/dist/entities/` cannot overwrite or collide with
 * any `spicydash` root file or `/assets/` bundle.
 */
export default defineConfig({
  base: '/',
  publicDir: false,
  plugins: [
    react(),
    {
      name: 'entities-distribution-notices',
      apply: 'build',
      async generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'entities/LICENSE.txt', source: await readFile('LICENSE') });
        this.emitFile({ type: 'asset', fileName: 'entities/NOTICE.txt', source: await readFile('NOTICE') });
        this.emitFile({
          type: 'asset',
          fileName: 'entities/shadcn-LICENSE.txt',
          source: await readFile('vendor/shadcn-tailwind-4.13.0.LICENSE.md'),
        });
      },
    },
  ],
  build: {
    outDir: 'dist-entities',
    emptyOutDir: true,
    assetsDir: 'entities/assets',
    license: { fileName: 'entities/third-party-licenses.md' },
    rollupOptions: {
      input: {
        entities: fileURLToPath(new URL('./entities/index.html', import.meta.url)),
      },
    },
  },
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
});
