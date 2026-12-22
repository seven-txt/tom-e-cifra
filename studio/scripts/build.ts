/** Junta tudo num único estudio.html na raiz do repositório: abre pelo link, pelo APK ou direto do disco. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { build, type BuildOptions } from 'esbuild';

const here = (p: string): string => new URL(p, import.meta.url).pathname;
const version = (p: string): string => (JSON.parse(readFileSync(here(`../node_modules/${p}/package.json`), 'utf8')) as { version: string }).version;
const cdn = (p: string): string => `https://cdn.jsdelivr.net/npm/${p}@${version(p)}`;
const common: BuildOptions = { bundle: true, minify: true, format: 'iife', target: ['chrome94', 'safari16'], charset: 'utf8', write: false, legalComments: 'none', logLevel: 'warning' };
const heavy = (await build({ ...common, entryPoints: [here('../app/heavy.ts')] })).outputFiles![0].text;
const CDN = {
  pdf: cdn('pdfjs-dist'), pdfWorkerHash: `sha384-${createHash('sha384').update(readFileSync(here('../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs'))).digest('base64')}`,
  tesseract: `${cdn('tesseract.js')}/dist/worker.min.js`, core: cdn('tesseract.js-core'), lang: `${cdn('@tesseract.js-data/por')}/4.0.0_best_int`,
};
const js = (await build({ ...common, entryPoints: [here('../app/main.ts')], platform: 'browser', define: { __HEAVY__: JSON.stringify(heavy), __CDN__: JSON.stringify(CDN), 'import.meta.url': '"https://estudio.invalid/"' } })).outputFiles![0].text;
const out = readFileSync(here('../app/index.html'), 'utf8')
  .replace('/*CSS*/', () => readFileSync(here('../app/style.css'), 'utf8').trim())
  .replace('/*JS*/', () => js.replace(/<\/script/gi, '<\\/script'));
writeFileSync(here('../../estudio.html'), out);
console.log(`estudio.html ${(out.length / 1024).toFixed(0)} KB`);
