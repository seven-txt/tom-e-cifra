// Gera ../tocar-ia.js (motor + modelo num arquivo só, para funcionar sem internet no APK).
import { build } from 'esbuild';
await build({
  entryPoints: ['ia.js'], outfile: '../tocar-ia.js', bundle: true, minify: true, format: 'iife', globalName: 'TocarIA',
  loader: { '.bin': 'binary' }, target: 'es2020', platform: 'browser', legalComments: 'none',
  banner: { js: '/* GERADO por tocar/montar.mjs. Contém Basic Pitch (c) Spotify AB e TensorFlow.js (c) Google LLC, licença Apache-2.0. */' },
});
