/** node bench/pdf.ts [ocr] — mede leitura de PDF e de foto contra gabarito. */
import { damage, makePdf, score, song, type Damage, type Score, type SheetOptions, type Truth } from './sheets.ts';
import { createCanvas } from '@napi-rs/canvas';
import { toGray, type Gray } from '../core/image.ts';
import { importPdf, importPhotos, type Env } from '../pipeline/import.ts';
import { createOcr, drawPage, openPdf } from '../pipeline/node.ts';

/** Folha desenhada direto em imagem, para usar fontes do sistema que o PDF de teste não tem. */
function drawSheet(t: Truth, face: string): Gray {
  const c = createCanvas(1413, 2000), x = c.getContext('2d'), size = face.includes('Mono') ? 24 : 29;
  x.fillStyle = '#fff'; x.fillRect(0, 0, 1413, 2000); x.fillStyle = '#111';
  x.font = `bold 46px "${face}"`; x.fillText(t.title, 110, 150);
  let y = 280;
  for (const l of t.lines) {
    x.font = `${size}px "${face}"`;
    const xs = l.chords.map(([at]) => 110 + x.measureText(l.text.slice(0, at)).width);
    x.fillText(l.text, 110, y + size * 1.15);
    x.font = `bold ${size}px "${face}"`;
    l.chords.forEach(([, n], i) => x.fillText(n, xs[i], y));
    y += size * 2.7;
  }
  return toGray(x.getImageData(0, 0, 1413, 2000).data, 1413, 2000);
}
const pct = (a: number, b: number): string => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
const add = (a: Score, b: Score): Score => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v + b[k as keyof Score]])) as unknown as Score;
const show = (name: string, s: Score, ms: number, n: number, refused = 0): void => console.log(
  `| ${name} | ${pct(s.found, s.chords)} | ${pct(s.placed, s.chords)} | ${pct(s.text, s.lines)} | ${s.extra} | ${s.silent} | ${refused}/${n} | ${Math.round(ms / n)} ms |`);
console.log('| Folha | acorde certo | na sílaba (±1 letra) | letra | errados | errados sem aviso | folhas recusadas | por página |\n|---|---|---|---|---|---|---|---|');

const noOcr: Env = { drawPage, ocr: () => { throw new Error('não deveria precisar de OCR'); } };
const native: [string, SheetOptions][] = [
  ['PDF Helvetica', {}], ['PDF Times', { font: 'TimesRoman' }], ['PDF Courier (monoespaçada)', { font: 'Courier', size: 10 }],
  ['PDF 2 colunas', { columns: 2 }], ['PDF com acorde gravado letra a letra', { spacedChords: true }], ['PDF com legenda de acordes na margem', { legend: true }],
];
for (const [name, o] of native) {
  let s: Score | null = null; const t = performance.now();
  for (let i = 0; i < 3; i++) for (const semis of [0, 3, 6]) {
    const truth = song(i, semis), r = await importPdf(await openPdf(await makePdf([truth], o)), noOcr);
    const v = score(truth, r.songs); s = s ? add(s, v) : v;
  }
  show(name, s!, performance.now() - t, 9);
}
const photos: [string, Damage, (SheetOptions & { face?: string })?][] = [
  ['Escaneado limpo', {}], ['Escaneado torto 7°, com ruído', { rotate: 7, noise: 14 }], ['Foto com sombra forte', { shadow: 0.6, noise: 10, blur: 1 }],
  ['Foto na mesa (perspectiva + 3°)', { table: true, rotate: 3, noise: 8, blur: 1 }], ['Papel amassado leve', { crumple: 1, noise: 8 }],
  ['Papel muito amassado + sombra + 4°', { crumple: 2.5, shadow: 0.4, rotate: 4, noise: 10, blur: 1 }], ['2 colunas escaneado', { rotate: 2, noise: 8 }, { columns: 2 }],
  ['Foto muito desfocada', { blur: 14, noise: 12 }],
  // fontes que o leitor de cifra nunca viu (não estão nos moldes)
  ['Fonte inédita: Inter', { noise: 8 }, { face: 'Inter' }], ['Fonte inédita: FreeSerif', { noise: 8 }, { face: 'FreeSerif' }],
  ['Fonte inédita: JetBrains Mono', { noise: 8 }, { face: 'JetBrains Mono' }], ['Fonte inédita: Loma, torta 4°', { noise: 8, rotate: 4 }, { face: 'Loma' }],
];
const only = process.argv[3]?.split(',').map(Number);
if (process.argv[2] === 'ocr') {
  const ocr = await createOcr(), env: Env = { drawPage, ocr: async () => ocr };
  for (const [name, d, o] of photos.filter((_, i) => !only || only.includes(i))) {
    let s: Score | null = null, ms = 0, no = 0;
    for (let i = 0; i < 3; i++) {
      const truth = song(i), doc = await openPdf(await makePdf([truth], o)), img = damage(o?.face ? drawSheet(truth, o.face) : await drawPage(await doc.getPage(1), 2000), { ...d, seed: 11 + i });
      const t = performance.now(), r = await importPhotos([img], env); ms += performance.now() - t; no += r.refused.length;
      const v = score(truth, r.songs); s = s ? add(s, v) : v;
      if (process.argv[4]) console.log('GABARITO', truth.key, truth.lines.map(l => l.chords.map(c => `${c[1]}@${c[0]}`).join(' ')).join(' | '));
      if (process.argv[4]) for (const x of r.songs) console.log(x.title, x.key, x.warnings, x.sections.flatMap(q => q.lines.map(l => `${l.text} :: ${l.chords.map(c => `${c.name}@${c.at}${c.suspect ? '?' : ''}${c.raw ? `(${c.raw})` : ''}`).join(' ')}`)).join('\n'));
    }
    show(name, s!, ms, 3, no);
  }
  await ocr.terminate();
}
