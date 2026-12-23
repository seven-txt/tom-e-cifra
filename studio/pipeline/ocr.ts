/**
 * OCR com coordenadas, em duas leituras independentes:
 *  1) Tesseract em português na página inteira: letra e posição de cada palavra;
 *  2) nas faixas com cara de acorde, o leitor de cifra (core/glyphs.ts), que conhece só desenhos de cifra e a gramática.
 */
import { blobs, readChordLine, type ChordReading } from '../core/glyphs.ts';
import { toPGM, type Gray } from '../core/image.ts';
import { classify, groupLines, type Line, type Page, type Token } from '../core/layout.ts';
import { keyFromChords, parseChord, type Key } from '../core/theory.ts';

interface Box { x0: number; y0: number; x1: number; y1: number }
interface Word { text: string; confidence: number; bbox: Box; baseline: Box; symbols: { text: string; bbox: Box }[] }
interface Block { paragraphs: { lines: { words: Word[]; bbox: Box; baseline: Box; rowAttributes?: { rowHeight: number } }[] }[] }
/** O que precisamos do Tesseract. Interface pequena para poder testar o parser sem o motor. */
export interface OcrEngine {
  setParameters(p: Record<string, string>): Promise<unknown>;
  recognize(image: Uint8Array, opts: object, out: { blocks: boolean; text: boolean }): Promise<{ data: { blocks: Block[] | null } }>;
}

async function read(engine: OcrEngine, g: Gray): Promise<Token[]> {
  await engine.setParameters({ tessedit_pageseg_mode: '11' });           // texto esparso: acorde solto não some
  const { data } = await engine.recognize(toPGM(g), {}, { blocks: true, text: false });
  const out: Token[] = [];
  for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) {
    const hs = l.words.map(w => w.bbox.y1 - w.bbox.y0).sort((a, c) => a - c);
    const size = (l.rowAttributes?.rowHeight || (hs[hs.length >> 1] ?? 0) * 1.25) || 1;
    for (const w of l.words) {
      const text = w.text.trim();
      if (!text || w.confidence < 5) continue;
      const slope = (l.baseline.y1 - l.baseline.y0) / Math.max(1, l.baseline.x1 - l.baseline.x0);
      const y = l.baseline.y0 + slope * ((w.bbox.x0 + w.bbox.x1) / 2 - l.baseline.x0);
      const cx = w.symbols.length === text.length ? w.symbols.map(s => s.bbox.x0) : undefined;
      out.push({ text, x: w.bbox.x0, y, w: w.bbox.x1 - w.bbox.x0, h: size, conf: w.confidence / 100, ...(cx ? { cx } : {}) });
    }
  }
  return out;
}

/** Pode ser linha de acordes? Pergunta barata, só para decidir se vale reler; quem decide é o leitor de cifra. */
function maybeChords(l: Line): boolean {
  const w = l.tokens.map(t => t.text);
  return w.every(t => t.length <= 11 && !/[a-zà-ú]{5}/.test(t)) && w.filter(t => /^[(\[|]?[A-GO0-9£€ÁÉ]/.test(t)).length >= 0.4 * w.length;
}

export async function ocrPage(engine: OcrEngine, image: Gray, number: number): Promise<Page> {
  const tokens = (await read(engine, image)).filter(t => /[\p{L}\d#]/u.test(t.text));
  const lines = groupLines(tokens), out: Token[] = [];
  // tom provisório pelos acordes fáceis: ajuda a escolher entre leituras parecidas
  const easy = lines.filter(l => classify(l, false) === 'chords').flatMap(l => l.tokens.flatMap(t => (t.conf > 0.8 ? parseChord(t.text) ?? [] : [])));
  const key = easy.length >= 4 ? keyFromChords(easy)[0].key : null;
  const size = median(lines.filter(l => l.text.length > 12).map(l => l.h)) || median(lines.map(l => l.h));
  let unread = 0;
  for (const [i, l] of lines.entries()) {
    // a faixa vai até onde a letra de baixo vai: o Tesseract às vezes perde justo o primeiro acorde
    const below = lines[i + 1] && lines[i + 1].y - l.y < 3 * l.h ? lines[i + 1] : l;
    const read = maybeChords(l) ? readChordLine(image, { x0: Math.min(l.x, below.x) - 1.2 * l.h, x1: Math.max(l.right, below.right) + 1.2 * l.h, base: l.y, h: Math.min(l.h, 1.6 * size) }, key)
      .filter(r => touches(l, r.x0, r.x1) || (r.chord && r.chord.cost < 0.08)) : [];
    const good = read.filter(r => r.chord).length;
    if (good && good >= 0.5 * read.length) { const m = merge(l, read); unread += read.length - m.filter(t => parseChord(t.text)).length; out.push(...m); } else out.push(...l.tokens);
    // letra sem nada em cima: o OCR costuma pular um "G" sozinho, então olhamos a faixa de cima com critério apertado
    const above = lines[i - 1], gap = above ? l.y - above.y : Infinity;
    if (size && gap > 1.9 * size && l.text.length > 8 && classify(l, true) === 'lyric') out.push(...missed(image, l, size, Math.min(gap - 0.5 * size, 2.3 * size), key));
  }
  const letters = tokens.reduce((a, t) => a + t.text.length, 0), quality = tokens.reduce((a, t) => a + t.conf * t.text.length, 0) / Math.max(1, letters);
  return { number, width: image.w, height: image.h, tokens: out, unread, quality };
}
const touches = (l: Line, x0: number, x1: number): boolean => l.tokens.some(t => Math.min(t.x + t.w, x1) > Math.max(t.x, x0));
const median = (a: number[]): number => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);

function missed(image: Gray, l: Line, size: number, reach: number, key: Key | null): Token[] {
  const caps = blobs(image, l.x - size, l.y - reach - 0.2 * size, l.right + 2 * size, l.y - 0.95 * size).filter(b => b.y1 - b.y0 > 0.5 * size && b.y1 - b.y0 < 1.1 * size);
  if (!caps.length) return [];
  const base = median(caps.map(b => b.y1)), read = readChordLine(image, { x0: l.x - size, x1: l.right + 2 * size, base, h: size }, key);
  if (!read.length || !read.every(r => r.chord && r.chord.cost < 0.07)) return [];
  return read.map(r => toToken(r.chord!, base, size, 0.7));
}
function toToken(c: ChordReading, y: number, h: number, conf: number): Token {
  return { text: c.name, x: c.x0, y, w: c.x1 - c.x0, h, conf, ...(c.edges.length === c.name.length ? { cx: c.edges } : {}), ...(c.options.length ? { options: c.options } : {}) };
}
/** Junta as duas leituras: quando os dois leitores concordam, a confiança sobe; quando discordam, cai e a tela avisa. */
function merge(l: Line, read: { x0: number; x1: number; chord: ChordReading | null }[]): Token[] {
  return read.flatMap(({ x0, x1, chord }) => {
    const t = l.tokens.find(q => Math.min(q.x + q.w, x1) - Math.max(q.x, x0) > 0.5 * Math.min(q.w, x1 - x0));
    if (!chord) return t && parseChord(t.text) ? [{ ...t, conf: t.conf > 0.9 ? 0.7 : Math.min(t.conf, 0.5) }] : t && t.text.length <= 3 ? [] : t ? [{ ...t, conf: 0.3 }] : [];
    const same = t?.text === chord.name, rival = !same && t && parseChord(t.text) ? t.text : null;
    const conf = same ? Math.max(0.95, t.conf) : Math.max(0.1, 0.95 - 4 * chord.cost + (chord.options.length ? 0 : 0.12) - (rival && t!.conf > 0.7 ? 0.35 : 0));
    // o Tesseract só vence quando está muito seguro e o desenho está ruim
    if (rival && t!.conf > 0.9 && chord.cost > 0.09) return [{ ...t!, conf: 0.55, options: [chord.name, ...chord.options] }];
    return [toToken({ ...chord, options: [...new Set([...(rival ? [rival] : []), ...chord.options])] }, l.y, l.h, conf)];
  });
}
