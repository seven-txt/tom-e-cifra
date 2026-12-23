/**
 * Leitor de cifra em imagem. O Tesseract foi treinado para texto corrido e quase não viu "D/F#": ele lê "DIFH".
 * Aqui o problema é bem menor: ~40 desenhos possíveis e uma gramática rígida (o parser de acordes).
 * Cada mancha preta é comparada com moldes de várias fontes, e fica a sequência mais parecida QUE É UM ACORDE.
 */
import type { Gray } from './image.ts';
import { GLYPHS, GRID_H, GRID_W, TEMPLATES } from './glyph-templates.ts';
import { isDiatonic, parseChord, type Key } from './theory.ts';

export interface Blob { x0: number; y0: number; x1: number; y1: number; area: number; mask: Uint8Array }    // mask: 1 = tinta, na caixa
export interface Features { grid: Float32Array; aspect: number; height: number; bottom: number }      // height e bottom medidos na altura da maiúscula
interface Template extends Features { glyph: string }

let bank: Template[] | null = null;
function templates(): Template[] {
  if (bank) return bank;
  const raw = Uint8Array.from(atob(TEMPLATES), c => c.charCodeAt(0)), cells = GRID_W * GRID_H, size = 4 + cells / 2;
  bank = [];
  for (let p = 0; p + size <= raw.length; p += size) {
    const grid = new Float32Array(cells);
    for (let i = 0; i < cells; i++) grid[i] = ((raw[p + 4 + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15) / 15;
    bank.push({ glyph: GLYPHS[raw[p]], aspect: raw[p + 1] / 64, height: raw[p + 2] / 128, bottom: (raw[p + 3] - 128) / 128, grid });
  }
  return bank;
}
export function describe(b: Blob, cap: number, base: number): Features {
  const w = b.x1 - b.x0, h = b.y1 - b.y0, grid = new Float32Array(GRID_W * GRID_H);
  for (let gy = 0; gy < GRID_H; gy++) for (let gx = 0; gx < GRID_W; gx++) {       // média por área, sem perder traço fino
    const xa = (gx * w) / GRID_W, xb = ((gx + 1) * w) / GRID_W, ya = (gy * h) / GRID_H, yb = ((gy + 1) * h) / GRID_H;
    let s = 0, n = 0;
    for (let y = Math.floor(ya); y < yb; y++) for (let x = Math.floor(xa); x < xb; x++) {
      const k = (Math.min(yb, y + 1) - Math.max(ya, y)) * (Math.min(xb, x + 1) - Math.max(xa, x));
      s += k * b.mask[y * w + x]; n += k;
    }
    grid[gy * GRID_W + gx] = s / (n || 1);
  }
  return { grid, aspect: w / h, height: h / cap, bottom: (b.y1 - base) / cap };
}
function distance(f: Features, t: Template, limit: number): number {
  let d = 0.5 * Math.min(1, Math.abs(Math.log(f.height / t.height))) + 0.25 * Math.min(1, Math.abs(Math.log(f.aspect / t.aspect))) + 0.5 * Math.min(1, Math.abs(f.bottom - t.bottom));
  if (d > limit) return d;
  let s = 0;
  for (let i = 0; i < f.grid.length; i++) s += (f.grid[i] - t.grid[i]) ** 2;
  d += s / f.grid.length;
  return d;
}
export interface Guess { glyph: string; cost: number }
export function guessGlyph(f: Features, top = 5): Guess[] {
  const best = new Map<string, number>();
  for (const t of templates()) { const d = distance(f, t, 0.6), o = best.get(t.glyph); if (o === undefined || d < o) best.set(t.glyph, d); }
  return [...best].map(([glyph, cost]) => ({ glyph, cost })).sort((a, b) => a.cost - b.cost).slice(0, top);
}

/** Manchas ligadas de uma faixa da imagem (0 = tinta). */
export function blobs(g: Gray, x0: number, y0: number, x1: number, y1: number): Blob[] {
  x0 = Math.max(0, Math.round(x0)); y0 = Math.max(0, Math.round(y0)); x1 = Math.min(g.w, Math.round(x1)); y1 = Math.min(g.h, Math.round(y1));
  const w = x1 - x0, h = y1 - y0, seen = new Uint8Array(Math.max(0, w * h)), out: Blob[] = [];
  for (let s = 0; s < seen.length; s++) {
    if (seen[s] || g.d[(y0 + ((s / w) | 0)) * g.w + x0 + (s % w)]) continue;
    const px = [s]; seen[s] = 1;
    let a = w, b = 0, c = h, d = 0;
    for (let i = 0; i < px.length; i++) {
      const x = px[i] % w, y = (px[i] / w) | 0;
      a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); d = Math.max(d, y);
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
        const q = v * w + u;
        if (!seen[q] && !g.d[(y0 + v) * g.w + x0 + u]) { seen[q] = 1; px.push(q); }
      }
    }
    const bw = b - a + 1, mask = new Uint8Array(bw * (d - c + 1));
    for (const p of px) mask[(((p / w) | 0) - c) * bw + (p % w) - a] = 1;
    out.push({ x0: x0 + a, y0: y0 + c, x1: x0 + b + 1, y1: y0 + d + 1, area: px.length, mask });
  }
  return out;
}
function join(a: Blob, b: Blob): Blob {
  const x0 = Math.min(a.x0, b.x0), y0 = Math.min(a.y0, b.y0), x1 = Math.max(a.x1, b.x1), y1 = Math.max(a.y1, b.y1), w = x1 - x0, mask = new Uint8Array(w * (y1 - y0));
  for (const p of [a, b]) { const pw = p.x1 - p.x0; for (let i = 0; i < p.mask.length; i++) if (p.mask[i]) mask[(p.y0 - y0 + ((i / pw) | 0)) * w + p.x0 - x0 + (i % pw)] = 1; }
  return { x0, y0, x1, y1, area: a.area + b.area, mask };
}
function slice(b: Blob, from: number, to: number): Blob | null {
  const w = b.x1 - b.x0, h = b.y1 - b.y0;
  let top = h, bottom = 0, left = to, right = from, area = 0;
  for (let y = 0; y < h; y++) for (let x = from; x < to; x++) if (b.mask[y * w + x]) { top = Math.min(top, y); bottom = Math.max(bottom, y + 1); left = Math.min(left, x); right = Math.max(right, x + 1); area++; }
  if (!area) return null;
  const nw = right - left, mask = new Uint8Array(nw * (bottom - top));
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) mask[(y - top) * nw + x - left] = b.mask[y * w + x];
  return { x0: b.x0 + left, x1: b.x0 + right, y0: b.y0 + top, y1: b.y0 + bottom, area, mask };
}

export interface ChordReading { name: string; cost: number; x0: number; x1: number; edges: number[]; options: string[] }
const MAX_COST = 0.17;            // média por desenho acima disso não é cifra: é letra, rabisco ou mancha

/** Lê uma palavra (manchas já ordenadas) como acorde. */
function readWord(word: Blob[], key: Key | null): ChordReading | null {
  const first = word.find(b => b.y1 - b.y0 > 0.6 * Math.max(...word.map(q => q.y1 - q.y0))) ?? word[0], cap = first.y1 - first.y0, base = first.y1;
  const slots: { g: Guess[]; x: number }[] = [];
  for (const b of word) {
    const g = guessGlyph(describe(b, cap, base));
    const w = b.x1 - b.x0;
    if (g[0].cost > 0.11 && w > 0.7 * cap) {                          // duas letras coladas: procura o melhor corte
      let best: { a: Guess[]; b: Guess[]; x: number; c: number } | null = null;
      for (let k = 2; k <= 8; k++) {
        const cut = Math.round((w * k) / 10), l = slice(b, 0, cut), r = slice(b, cut, w);
        if (!l || !r) continue;
        const gl = guessGlyph(describe(l, cap, base)), gr = guessGlyph(describe(r, cap, base)), c = (gl[0].cost + gr[0].cost) / 2;
        if (!best || c < best.c) best = { a: gl, b: gr, x: r.x0, c };
      }
      if (best && best.c < g[0].cost * 0.8) { slots.push({ g: best.a, x: b.x0 }, { g: best.b, x: best.x }); continue; }
    }
    slots.push({ g, x: b.x0 });
  }
  if (slots.length > 12) return null;
  // busca em feixe: mantém as sequências mais baratas e só aceita as que são acorde
  let beam = [{ s: '', c: 0 }];
  for (const { g } of slots) beam = beam.flatMap(b => g.map(q => ({ s: b.s + q.glyph, c: b.c + q.cost }))).sort((a, b) => a.c - b.c).slice(0, 160);
  const found = beam.flatMap(b => {
    const c = parseChord(b.s);
    return c ? [{ name: b.s, cost: b.c / slots.length + (key && !isDiatonic(c, key) ? 0.012 : 0) }] : [];
  }).sort((a, b) => a.cost - b.cost);
  if (!found.length || found[0].cost > MAX_COST) return null;
  return { ...found[0], x0: word[0].x0, x1: word.at(-1)!.x1, edges: slots.map(s => s.x), options: found.slice(1).filter(f => f.cost < found[0].cost + 0.03).slice(0, 4).map(f => f.name) };
}

/** Lê uma faixa inteira. Devolve null em `chord` para as palavras que não são acorde. */
export function readChordLine(image: Gray, box: { x0: number; x1: number; base: number; h: number }, key: Key | null = null): { x0: number; x1: number; chord: ChordReading | null }[] {
  const { base, h } = box;
  const parts = blobs(image, box.x0, base - 1.05 * h, box.x1, base + 0.35 * h)
    .filter(b => b.area > (0.05 * h) ** 2 && b.y1 - b.y0 < 1.3 * h && b.y1 > base - 0.8 * h && b.y0 < base + 0.02 * h)
    .sort((a, b) => a.x0 - b.x0);
  const letters: Blob[] = [];
  for (const p of parts) {                                             // pingo do i/j e pedaços do mesmo desenho
    const q = letters.at(-1), over = q ? Math.min(q.x1, p.x1) - Math.max(q.x0, p.x0) : 0;
    if (q && over > 0.6 * Math.min(q.x1 - q.x0, p.x1 - p.x0) && (q.y1 <= p.y0 + 2 || p.y1 <= q.y0 + 2)) letters[letters.length - 1] = join(q, p);
    else letters.push(p);
  }
  const words: Blob[][] = [];
  for (const b of letters) { const w = words.at(-1); if (w && b.x0 - w.at(-1)!.x1 < 0.2 * h) w.push(b); else words.push([b]); }
  return words.flatMap(w => {
    const whole = { x0: w[0].x0, x1: w.at(-1)!.x1, chord: readWord(w, key) };
    if (whole.chord || w.length < 3) return [whole];
    let cut = 0, gap = 0;                                              // "Ab/C Bbm7" quase encostados: separa no maior vão
    for (let i = 1; i < w.length; i++) { const d = w[i].x0 - w[i - 1].x1; if (d > gap) { gap = d; cut = i; } }
    const a = cut ? readWord(w.slice(0, cut), key) : null, b = cut ? readWord(w.slice(cut), key) : null;
    return a && b ? [{ x0: a.x0, x1: a.x1, chord: a }, { x0: b.x0, x1: b.x1, chord: b }] : [whole];
  });
}
