import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true }); mkdirSync('dist/ui', { recursive: true });
const node = { bundle: true, platform: 'node', format: 'esm', target: 'node20', logLevel: 'warning', minify: false, banner: { js: "import{createRequire as __cr}from'node:module';import{fileURLToPath as __fu}from'node:url';import{dirname as __dn}from'node:path';const require=__cr(import.meta.url),__filename=__fu(import.meta.url),__dirname=__dn(__filename);" } };
await Promise.all([
  build({ ...node, entryPoints: { server: 'src/server/main.ts', worker: 'src/server/worker.ts' }, outdir: 'dist', outExtension: { '.js': '.mjs' }, loader: { '.json': 'json' } }),
  build({ entryPoints: ['src/ui/app.ts'], bundle: true, format: 'esm', target: 'es2022', minify: true, outfile: 'dist/ui/app.js', logLevel: 'warning' }),
]);
for (const f of ['index.html', 'app.css']) cpSync(`src/ui/${f}`, `dist/ui/${f}`);
cpSync('node_modules/unicode-properties/data.trie', 'dist/data.trie'); cpSync('assets/fonts', 'dist/fonts', { recursive: true }); cpSync('node_modules/occt-import-js/dist/occt-import-js.wasm', 'dist/occt-import-js.wasm');
