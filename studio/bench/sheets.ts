/**
 * Gabarito para PDF e foto: gera folhas com letra própria (nada de música protegida) em que sabemos o caractere
 * exato debaixo de cada acorde, e depois estraga a imagem de propósito.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { rotate, type Gray } from '../core/image.ts';
import { chordName, parseChord, parseKey, transposeChord } from '../core/theory.ts';
import type { Song, SongLine } from '../core/song.ts';

export interface TruthLine { text: string; chords: [number, string][] }
export interface Truth { title: string; key: string; lines: TruthLine[] }

/** `^` marca o ponto exato da sílaba. */
function line(marked: string, chords: string): TruthLine {
  const names = chords.split(' ').filter(Boolean), out: [number, string][] = [];
  let text = '';
  for (const c of marked) if (c === '^') out.push([text.length, names[out.length]]); else text += c;
  if (out.length !== names.length) throw new Error(marked);
  return { text, chords: out };
}
const SONGS: Truth[] = [
  { title: 'Manhã de Quintal', key: 'D', lines: [
    line('^Quando a manhã che^gar no meu quin^tal', 'D A/C# Bm'),
    line('^Vou abrir a ja^nela devagar', 'G D/F#'),
    line('^O café na mesa e o ^sol no va^ral', 'Em7 A4 A'),
    line('^Todo mundo vem pra ^conver^sar', 'G A7 D'),
    line('^E se a chuva cair eu ^canto mais ^forte', 'Bm F#m G'),
    line('^A roda gira no com^passo do vi^olão', 'D Bm7 Em'),
    line('^Quem tem amigo tem o ^dobro da ^sorte', 'G D/F# Em7'),
    line('^E bate palma com a ^palma da ^mão', 'A7(9) G/A D'),
  ] },
  { title: 'Estrada do Litoral', key: 'Ab', lines: [
    line('^Pela estrada velha ^desço a ^serra', 'Ab Eb/G Fm'),
    line('^Vejo o mar brilhando ^lá no ^fim', 'Db Ab/C Bbm7'),
    line('^Cheiro de sal misturado com ^terra', 'Eb4 Eb'),
    line('^Nada no mundo é tão ^bom assim', 'Db7M Ab'),
    line('^Leva este barco pra ^longe do ^cais', 'Fm Cm Db'),
    line('^Vento que sopra ^nunca é de^mais', 'Bbm7 Gm7(b5) C7'),
    line('^Volto cantando no ^meu cami^nhar', 'Fm Db Eb'),
    line('^Pela estrada ^velha do ^mar', 'Db Eb7 Ab'),
  ] },
  { title: 'Rua das Laranjeiras', key: 'E', lines: [
    line('^Mora um violeiro na ^rua de baixo', 'E B/D#'),
    line('^Toca baixinho pra ^não acor^dar', 'C#m7 A9 B7'),
    line('^Quem passa cansado de ^tanto tra^balho', 'E G#m A'),
    line('^Senta na pedra e ^fica a escu^tar', 'F#m7 B4 E'),
    line('^Laranjeira em flor na ^beira da es^trada', 'A E/G# F#m'),
    line('^Lua subindo ^clara no ^céu', 'C#m A B'),
    line('^Cada cantiga ^é uma mo^rada', 'A E/G# F#m7'),
    line('^Doce e simples ^como o ^mel', 'A/B B7(9) E'),
  ] },
];
export function song(i: number, semis = 0): Truth {
  const s = SONGS[i % SONGS.length], k = parseKey(s.key)!;
  return { ...s, lines: s.lines.map(l => ({ text: l.text, chords: l.chords.map(([a, c]) => [a, chordName(transposeChord(parseChord(c)!, semis, k))]) })) };
}

type Font = 'Helvetica' | 'TimesRoman' | 'Courier';
export interface SheetOptions { font?: Font; size?: number; columns?: 1 | 2; colored?: boolean; spacedChords?: boolean; legend?: boolean }
/** Desenha as músicas num PDF de verdade; cada acorde começa no x exato do caractere que ele marca. */
export async function makePdf(songs: Truth[], o: SheetOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts[o.font ?? 'Helvetica']), bold = await doc.embedFont(StandardFonts[`${o.font === 'TimesRoman' ? 'TimesRoman' : o.font ?? 'Helvetica'}Bold` as 'HelveticaBold']);
  const size = o.size ?? (o.columns === 2 ? 9.5 : 12);
  const body = (p: PDFPage, s: Truth, x: number, y0: number, f: PDFFont): number => {
    let y = y0;
    s.lines.forEach((l, i) => {
      if (i === 4) { p.drawText('Refrão', { x, y, size, font: bold }); y -= size * 1.6; }
      for (const [at, name] of l.chords) {
        const cx = x + f.widthOfTextAtSize(l.text.slice(0, at), size);
        const parts = o.spacedChords ? [...name] : [name];              // editores que gravam letra por letra
        let q = cx;
        for (const t of parts) { p.drawText(t, { x: q, y, size, font: bold, color: o.colored ? rgb(0.8, 0.1, 0.1) : rgb(0, 0, 0) }); q += bold.widthOfTextAtSize(t, size); }
      }
      y -= size * 1.15;
      p.drawText(l.text, { x, y, size, font: f });
      y -= size * 1.5;
    });
    return y;
  };
  if (o.columns === 2) {
    const p = doc.addPage([595, 842]);
    p.drawText(songs[0].title, { x: 60, y: 780, size: 18, font: bold });
    const half: Truth = { ...songs[0] };
    body(p, { ...half, lines: half.lines.slice(0, 4) }, 45, 735, font);
    body(p, { ...half, lines: half.lines.slice(4) }, 320, 735, font);
  } else for (const s of songs) {
    const p = doc.addPage([595, 842]);
    p.drawText(s.title, { x: 50, y: 780, size: 20, font: bold });
    p.drawText(`Tom: ${s.key}`, { x: 50, y: 755, size, font });
    body(p, s, 50, 720, font);
    if (o.legend) [...new Set(s.lines.flatMap(l => l.chords.map(c => c[1])))].slice(0, 6).forEach((c, i) => p.drawText(c, { x: 530, y: 700 - i * 90, size: 8, font: bold }));
  }
  return doc.save();
}

// ---------------------------------------------------------------- estragos
export interface Damage { rotate?: number; blur?: number; noise?: number; shadow?: number; crumple?: number; table?: boolean; seed?: number }
export function damage(g: Gray, o: Damage): Gray {
  let s = o.seed ?? 1;
  const rnd = (): number => (s = (s * 16807) % 2147483647) / 2147483647;
  const gauss = (): number => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
  let out: Gray = { w: g.w, h: g.h, d: g.d.slice() };
  if (o.crumple) {                                                   // papel amassado: a folha ondula (geometria) e cada dobra faz sombra (luz)
    const waves = Array.from({ length: 7 }, () => { const a = rnd() * Math.PI, f = (2 + rnd() * 4) * 2 * Math.PI / g.h; return { x: Math.cos(a) * f, y: Math.sin(a) * f, p: rnd() * 7, k: 0.4 + rnd() * 0.6 }; });
    const folds = Array.from({ length: 5 }, () => { const a = rnd() * Math.PI; return { x: Math.cos(a), y: Math.sin(a), c: rnd() * g.w * Math.cos(a) + rnd() * g.h * Math.sin(a) }; });
    const d = new Uint8Array(g.d.length);
    for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
      let dx = 0, dy = 0, light = 0;
      for (const w of waves) { const t = x * w.x + y * w.y + w.p; dx += w.k * Math.sin(t); dy += w.k * Math.cos(t * 0.9 + 1); light += w.k * Math.cos(t); }
      for (const f of folds) light += -4 * Math.exp(-(((x * f.x + y * f.y - f.c) / (g.w * 0.006)) ** 2));
      const u = Math.round(x + dx * o.crumple * g.w * 0.0016), v = Math.round(y + dy * o.crumple * g.w * 0.0016);
      const px = u >= 0 && v >= 0 && u < g.w && v < g.h ? g.d[v * g.w + u] : 255;
      d[y * g.w + x] = Math.max(0, Math.min(255, px * (0.86 + 0.03 * o.crumple * light)));
    }
    out = { w: g.w, h: g.h, d };
  }
  if (o.shadow) for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {   // mão e celular fazendo sombra num canto
    const e = 1 / (1 + Math.exp(-((x / g.w) * 1.4 + (y / g.h) - 1.1) * 12));
    out.d[y * g.w + x] *= 1 - o.shadow * e;
  }
  if (o.table) {                                                     // foto de cima da mesa: perspectiva e fundo escuro
    const W = Math.round(g.w * 1.25), H = Math.round(g.h * 1.2), d = new Uint8Array(W * H).fill(45);
    const q = [[0.13, 0.07], [0.86, 0.1], [0.93, 0.93], [0.06, 0.9]].map(([a, b]) => [a * W, b * H]);
    const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3, ax = x1 - x2, bx = x3 - x2, ay = y1 - y2, by = y3 - y2, den = ax * by - bx * ay;
    const G = (sx * by - bx * sy) / den, Hh = (ax * sy - sx * ay) / den, a = x1 - x0 + G * x1, b = x3 - x0 + Hh * x3, dd = y1 - y0 + G * y1, e = y3 - y0 + Hh * y3;
    const [A, B, C, D, E, F, I, J, K] = [e - y0 * Hh, x0 * Hh - b, b * y0 - x0 * e, y0 * G - dd, a - x0 * G, x0 * dd - a * y0, dd * Hh - e * G, b * G - a * Hh, a * e - b * dd];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const z = I * x + J * y + K, u = (A * x + B * y + C) / z, v = (D * x + E * y + F) / z;
      if (u >= 0 && v >= 0 && u < 1 && v < 1) d[y * W + x] = out.d[Math.floor(v * g.h) * g.w + Math.floor(u * g.w)];
    }
    out = { w: W, h: H, d };
  }
  if (o.rotate) out = rotate(out, -o.rotate);
  for (let r = 0; r < (o.blur ?? 0); r++) {
    const d = out.d.slice();
    for (let y = 1; y < out.h - 1; y++) for (let x = 1; x < out.w - 1; x++) {
      const i = y * out.w + x;
      d[i] = (out.d[i] * 4 + 2 * (out.d[i - 1] + out.d[i + 1] + out.d[i - out.w] + out.d[i + out.w]) + out.d[i - out.w - 1] + out.d[i - out.w + 1] + out.d[i + out.w - 1] + out.d[i + out.w + 1]) / 16;
    }
    out = { ...out, d };
  }
  if (o.noise) for (let i = 0; i < out.d.length; i++) out.d[i] = Math.max(0, Math.min(255, out.d[i] + o.noise * gauss()));
  return out;
}

// ---------------------------------------------------------------- correção
const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, '');
function similarity(a: string, b: string): number {
  a = plain(a); b = plain(b);
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const n = [i]; for (let j = 1; j <= b.length; j++) n[j] = Math.min(row[j] + 1, n[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = n; }
  return 1 - row[b.length] / Math.max(1, a.length, b.length);
}
export interface Score { chords: number; found: number; placed: number; extra: number; text: number; lines: number; silent: number }
/**
 * found = acorde certo na linha certa; placed = além disso, a no máximo 1 caractere do lugar exato;
 * silent = acorde errado SEM destaque de dúvida (o erro que machuca, porque ninguém é avisado).
 */
export function score(truth: Truth, songs: Song[]): Score {
  const lines: SongLine[] = songs.flatMap(s => s.sections.flatMap(x => x.lines));
  const r: Score = { chords: 0, found: 0, placed: 0, extra: 0, text: 0, lines: truth.lines.length, silent: 0 };
  let from = 0;
  for (const t of truth.lines) {
    let bi = -1, bs = 0.5;
    for (let i = from; i < lines.length; i++) { const v = similarity(t.text, lines[i].text); if (v > bs) { bs = v; bi = i; } }
    r.chords += t.chords.length;
    if (bi < 0) continue;
    r.text += bs; from = bi + 1;
    const got = [...lines[bi].chords];
    for (const [at, name] of t.chords) {
      let i = -1;
      got.forEach((c, j) => { if (c.name === name && (i < 0 || Math.abs(c.at - at) < Math.abs(got[i].at - at))) i = j; });
      if (i < 0) continue;
      r.found++; if (Math.abs(got[i].at - at) <= 1) r.placed++;
      got.splice(i, 1);
    }
    r.extra += got.length; r.silent += got.filter(c => !c.suspect).length;
  }
  return r;
}
