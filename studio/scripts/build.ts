/**
 * Junta tudo num único estudio.html na raiz do repositório: app, leitor de PDF, OCR, idioma e fontes.
 * Se a página abriu, tudo está nela; não existe "baixar depois". O estudio-sw.js só guarda essa página para a próxima visita.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { build, type BuildOptions } from 'esbuild';

const here = (p: string): string => new URL(p, import.meta.url).pathname, mod = (p: string): string => here(`../node_modules/${p}`);
const common: BuildOptions = { bundle: true, minify: true, format: 'iife', target: ['chrome94', 'safari16.4'], charset: 'utf8', write: false, legalComments: 'none', logLevel: 'warning' };
const fonts = readdirSync(mod('pdfjs-dist/standard_fonts')).filter(f => /\.(pfb|ttf)$/.test(f)).sort();
/** nome → arquivo. Os nomes são os que app/assets.ts pede; faltou um aqui, o build para. */
const ASSETS: Record<string, string> = {
  'pdf.worker.js': 'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  'ocr.worker.js': 'tesseract.js/dist/worker.min.js',
  'ocr.core.js': 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'por.traineddata': '@tesseract.js-data/por/4.0.0_best_int/por.traineddata.gz',
  ...Object.fromEntries(['jbig2.wasm', 'openjpeg.wasm', 'qcms_bg.wasm'].map(f => [f, `pdfjs-dist/wasm/${f}`])),
  ...Object.fromEntries(fonts.map(f => [f, `pdfjs-dist/standard_fonts/${f}`])),
};
const pack = (file: string): Buffer => { const b = readFileSync(mod(file)); return file.endsWith('.gz') ? b : gzipSync(b, { level: 9 }); };
const assets = Object.entries(ASSETS).map(([name, file]) => { const z = pack(file); return `<script type="text/plain" data-asset="${name}" data-size="${z.length}">${z.toString('base64')}</script>`; }).join('\n');

const heavy = (await build({ ...common, entryPoints: [here('../app/heavy.ts')] })).outputFiles![0].text;
const js = (await build({ ...common, entryPoints: [here('../app/main.ts')], platform: 'browser', define: { __HEAVY__: JSON.stringify(heavy), __ASSETS__: JSON.stringify(Object.keys(ASSETS)), 'import.meta.url': '"https://estudio.invalid/"' } })).outputFiles![0].text;
const out = readFileSync(here('../app/index.html'), 'utf8')
  .replace('/*CSS*/', () => readFileSync(here('../app/style.css'), 'utf8').trim())
  .replace('<!--ASSETS-->', () => assets)
  .replace('/*SEED*/', () => JSON.stringify(JSON.parse(readFileSync(here('../data/seed.json'), 'utf8'))).replace(/</g, '\\u003c'))
  .replace('/*JS*/', () => js.replace(/<\/script/gi, '<\\/script'));
writeFileSync(here('../../estudio.html'), out);
const version = createHash('sha256').update(out).digest('hex').slice(0, 16);
writeFileSync(here('../../estudio-sw.js'), readFileSync(here('../app/sw.js'), 'utf8').replace('__VERSION__', version));
console.log(`estudio.html ${(out.length / 1024 / 1024).toFixed(1)} MB, ${Object.keys(ASSETS).length} peças embutidas, versão ${version}`);
