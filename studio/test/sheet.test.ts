/** Testes adversariais de folha: colunas, legenda, melodia ao lado, foto estragada, texto colado. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { damage, makePdf, score, song, type Damage, type SheetOptions } from '../bench/sheets.ts';
import { findSheet, prepare, skewAngle } from '../core/image.ts';
import { buildSongs, repairChord, songsFromText, type Token } from '../core/layout.ts';
import { showChord, songChords, songKey, stack, toChordPro, toText, validateSong } from '../core/song.ts';
import { parseKey } from '../core/theory.ts';
import { importPdf, importPhotos, type Env } from '../pipeline/import.ts';
import { createOcr, drawPage, openPdf } from '../pipeline/node.ts';

const noOcr: Env = { drawPage, ocr: () => { throw new Error('PDF com texto não deveria ir para o OCR'); } };
const native = async (pdf: Uint8Array) => (await importPdf(await openPdf(pdf), noOcr)).songs;
const perfect = (i: number, songs: Awaited<ReturnType<typeof native>>, semis = 0) => { const s = score(song(i, semis), songs); assert.deepEqual([s.found, s.placed, s.extra], [s.chords, s.chords, 0]); };

test('PDF com texto: acorde na sílaba exata em toda variação', async () => {
  const kinds: SheetOptions[] = [{}, { font: 'TimesRoman' }, { font: 'Courier', size: 10 }, { columns: 2 }, { spacedChords: true }, { legend: true }];
  for (const [n, o] of kinds.entries()) for (let i = 0; i < 3; i++) perfect(i, await native(await makePdf([song(i, n)], o)), n);
});
test('duas colunas: lê a esquerda inteira antes da direita', async () => {
  const [s] = await native(await makePdf([song(0)], { columns: 2 }));
  assert.deepEqual(s.sections.flatMap(x => x.lines.map(l => l.text)), song(0).lines.map(l => l.text));
});
test('várias músicas no mesmo arquivo saem separadas, com o tom escrito', async () => {
  const songs = await native(await makePdf([song(0), song(1), song(2)]));
  assert.deepEqual(songs.map(s => [s.title, s.key, s.keySource]), [0, 1, 2].map(i => [song(i).title, song(i).key, 'written']));
});
test('página girada 90° continua legível', async () => {
  const doc = await PDFDocument.create(), f = await doc.embedFont(StandardFonts.Helvetica), p = doc.addPage([595, 842]);
  p.setRotation(degrees(90));
  const put = (t: string, x: number, y: number) => p.drawText(t, { x: y, y: x, size: 12, font: f, rotate: degrees(90) });
  put('G', 60, 100); put('D/F#', 60 + f.widthOfTextAtSize('Vento bate ', 12), 100); put('Vento bate na porteira', 60, 114);
  const [s] = await native(await doc.save());
  assert.deepEqual(songChords(s).map(c => [c.name, c.at]), [['G', 0], ['D/F#', 11]]);
});
test('melodia à esquerda e letra à direita são a mesma linha', () => {
  const t = (text: string, x: number, y: number): Token => ({ text, x, y, w: text.length * 5, h: 9, conf: 1 }), tokens: Token[] = [];
  const rows = [['re si do re', 'Vento manso', 'G'], ['sol si la sol', 'traz a chuva', 'C'], ['la sol mi re', 'para a roça', 'D'], ['re do si la', 'devagar', 'G']];
  rows.forEach(([notes, words, chord], i) => { const y = 50 + i * 30; tokens.push(t(chord, 80, y)); notes.split(' ').forEach((n, j) => tokens.push(t(n, 40 + j * 28, y + 12))); let x = 300; for (const w of words.split(' ')) { tokens.push(t(w, x, y + 12)); x += w.length * 5 + 4; } });
  const [s] = buildSongs([{ number: 1, width: 595, height: 842, tokens }], { type: 'pdf-text' }), l = s.sections[0].lines;
  assert.deepEqual(l.map(q => q.text), rows.map(r => r[1])); assert.deepEqual(l[0].kind === 'lyric' && l[0].melody, ['re', 'si', 'do', 're']);
  assert.ok(songChords(s).every(c => c.approx));                          // não finge saber a sílaba
});
test('texto colado: palavras que parecem acorde não viram acorde', () => {
  const [s] = songsFromText('Roda Mansa\n\nTom: A\n\n[Intro] A  E/G#  F#m\n\nA             E/G#\nE a gente vem e vai\n      F#m           D\nA vida é uma só, amém\n\ne|--0--2--3--|\nB|--1--3--0--|');
  assert.equal(s.title, 'Roda Mansa'); assert.equal(s.key, 'A');
  assert.deepEqual(songChords(s).map(c => c.name), ['A', 'E/G#', 'F#m', 'A', 'E/G#', 'F#m', 'D']);
  assert.equal(s.sections.flatMap(x => x.lines).filter(l => l.kind === 'verbatim').length, 2);
  assert.equal(songsFromText('Em casa\nA porta\nDo lado').length, 0);
});
test('ida e volta: ChordPro e texto preservam acorde e posição', async () => {
  const [s] = await native(await makePdf([song(1)])), again = songsFromText(toChordPro(s))[0];
  assert.deepEqual(songChords(again).map(c => [c.at, c.name]), songChords(s).map(c => [c.at, c.name]));
  assert.deepEqual(songChords(songsFromText(toText(s))[0]).map(c => c.name), songChords(s).map(c => c.name));
  validateSong(JSON.parse(JSON.stringify(s)));
});
test('acorde mais largo depois de transpor não engole o vizinho nem muda de sílaba', () => {
  const l = { kind: 'lyric' as const, text: 'Aleluia', chords: [{ at: 0, name: 'C7M(9)', confidence: 1 }, { at: 3, name: 'G/B', confidence: 1 }] };
  const r = stack(l, c => c.name), at = r.chords.indexOf('G/B');
  assert.match(r.chords, /^C7M\(9\) G\/B$/); assert.equal(r.text.slice(at), 'luia');
});
test('capotraste mostra a forma e mantém o som', () => {
  assert.equal(showChord('Eb/G', parseKey('Eb')!, { semis: 0, capo: 1 }), 'D/F#');
  assert.equal(showChord('Am7(b5)', parseKey('G')!, { semis: -2, notation: 'latin' }), 'Solm7(b5)');
});
test('conserto de OCR usa o tom para decidir', () => {
  assert.equal(repairChord('DIF#', parseKey('G'))!.name, 'D/F#');
  assert.equal(repairChord('4m', parseKey('C'))!.name, 'Am');
  assert.equal(repairChord('Quintal', null), null);
});
test('ruído aleatório nunca derruba o montador', () => {
  let s = 9; const r = () => (s = (s * 16807) % 2147483647) / 2147483647, bits = ['G', 'D/F#', 'Tom:', '[', '|', '12', 'amor', 'E', 'ré', '((', '---', 'Refrão', 'ME:', 'Capo', '\u0000'];
  for (let i = 0; i < 300; i++) {
    const tokens = Array.from({ length: Math.floor(r() * 60) }, (): Token => ({ text: bits[Math.floor(r() * bits.length)], x: r() * 500, y: r() * 800, w: 5 + r() * 60, h: 4 + r() * 20, conf: r() }));
    for (const type of ['ocr', 'pdf-text'] as const) for (const q of buildSongs([{ number: 1, width: 595, height: 842, tokens }], { type })) { validateSong(q); toText(q, { semis: 5, capo: 2 }); songKey(q); }
  }
});

const engine = createOcr(); after(async () => (await engine).terminate());
const env: Env = { drawPage, ocr: () => engine };
const sheet = async (i: number, d: Damage, o?: SheetOptions) => damage(await drawPage(await (await openPdf(await makePdf([song(i)], o))).getPage(1), 2000), { seed: 11 + i, ...d });

test('preparo: acha a inclinação e a folha em cima da mesa', async () => {
  assert.ok(Math.abs(Math.abs(skewAngle(await sheet(0, { rotate: 6 }))) - 6) < 0.3);
  assert.equal(findSheet(await sheet(0, {})), null);
  const p = prepare(await sheet(0, { table: true })); assert.ok(p.warped); assert.ok(Math.abs(p.image.w / p.image.h - 595 / 842) < 0.08);
});
for (const [name, i, d, min, o] of [
  ['escaneado limpo', 2, {}, 1, undefined], ['torto 7° com ruído', 1, { rotate: 7, noise: 14 }, 0.9, undefined], ['sombra forte', 1, { shadow: 0.6, noise: 10, blur: 1 }, 0.9, undefined],
  ['foto em perspectiva', 2, { table: true, rotate: 3, noise: 8 }, 0.9, undefined], ['papel amassado', 0, { crumple: 1, noise: 8 }, 0.85, undefined], ['duas colunas em imagem', 1, { rotate: 2 }, 0.85, { columns: 2 as const }],
] as [string, number, Damage, number, SheetOptions | undefined][]) test(`foto: ${name}`, async () => {
  const s = score(song(i), (await importPhotos([await sheet(i, d, o)], env)).songs);
  assert.ok(s.placed / s.chords >= min, `${s.placed}/${s.chords}`); assert.ok(s.silent <= 1, `${s.silent} errados sem aviso`);
});
test('foto que não dá para ler avisa, em vez de entregar cifra inventada', async () => {
  const r = await importPhotos([await sheet(0, { blur: 14, noise: 12 })], env);
  assert.deepEqual(r.refused, [1]); assert.equal(r.songs.length, 0); assert.equal(score(song(0), r.drafts).silent, 0);
});
test('papel muito amassado é recusado, com ou sem PDF em volta', async () => {
  const r = await importPhotos([await sheet(1, { crumple: 2.5, shadow: 0.4, rotate: 4, noise: 10, blur: 1 }), await sheet(2, {})], env);
  assert.deepEqual(r.refused, [1]); assert.equal(r.songs.length, 1); assert.deepEqual(r.songs[0].source.pages, [2]);      // a folha boa segue
});
test('PDF de imagem vai para o OCR sozinho', async () => {
  const doc = await PDFDocument.create(), { createCanvas } = await import('@napi-rs/canvas'), g = await sheet(2, {}), c = createCanvas(g.w, g.h), x = c.getContext('2d'), im = x.createImageData(g.w, g.h);
  g.d.forEach((v, k) => im.data.set([v, v, v, 255], k * 4)); x.putImageData(im, 0, 0);
  doc.addPage([595, 842]).drawImage(await doc.embedPng(c.toBuffer('image/png')), { x: 0, y: 0, width: 595, height: 842 });
  const r = await importPdf(await openPdf(await doc.save()), env); assert.deepEqual(r.ocrPages, [1]); assert.equal(r.songs[0].source.type, 'ocr');
  const s = score(song(2), r.songs); assert.ok(s.placed / s.chords > 0.95);
});
