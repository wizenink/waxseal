import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * `import b64 from './x.wasm?b64'` → the file as a base64 string literal.
 * With `connect-src 'none'` the app may not fetch() anything, its own .wasm included,
 * so the binary ships inside the worker bundle and is compiled with `initSync`.
 */
function wasmBase64(): Plugin {
  const SUFFIX = '?b64';
  return {
    name: 'waxseal:wasm-b64',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!source.endsWith('.wasm' + SUFFIX) || !importer) return null;
      return resolve(dirname(importer), source.slice(0, -SUFFIX.length)) + SUFFIX;
    },
    load(id) {
      if (!id.endsWith(SUFFIX)) return null;
      const file = id.slice(0, -SUFFIX.length);
      this.addWatchFile(file);
      return `export default ${JSON.stringify(readFileSync(file).toString('base64'))};`;
    },
  };
}

/** The dev server needs inline scripts + a websocket for HMR; production keeps the strict CSP. */
function relaxCspInDev(): Plugin {
  return {
    name: 'waxseal:csp-dev',
    apply: 'serve',
    transformIndexHtml: (html) =>
      html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/s, '<!-- CSP removed by dev server -->'),
  };
}

/** Emits sw.js with a precache list of every built file, versioned by content. */
function serviceWorker(): Plugin {
  return {
    name: 'waxseal:sw',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const publicFiles = ['manifest.webmanifest', 'icon.svg'];
      const files = [...new Set(['index.html', ...Object.keys(bundle), ...publicFiles])]
        .filter((f) => !f.endsWith('.map'))
        .sort();
      const version = createHash('sha256');
      for (const name of Object.keys(bundle).sort()) {
        const item = bundle[name]!;
        version.update(name).update(item.type === 'chunk' ? item.code : item.source);
      }
      const precache = ['./', ...files.map((f) => './' + f)];
      const source = readFileSync(resolve(here, 'web/sw-template.js'), 'utf8')
        .replace('__VERSION__', 'waxseal-' + version.digest('hex').slice(0, 16))
        .replace('__PRECACHE__', JSON.stringify(precache, null, 2));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  root: 'web',
  base: './',
  plugins: [wasmBase64(), relaxCspInDev(), serviceWorker()],
  worker: { format: 'es', plugins: () => [wasmBase64()] },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    modulePreload: { polyfill: false },
    // The entry chunk carries the engine worker inline (blob: worker, so it inherits the
    // page CSP), and the worker carries the WASM as base64 plus pdf-lib: ~600 kB that
    // code-splitting can't shrink, only move. Precached by sw.js; ~280 kB gzipped.
    chunkSizeWarningLimit: 800,
  },
});
