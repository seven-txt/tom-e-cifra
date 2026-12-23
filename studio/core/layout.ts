/**
 * Do papel para o modelo: recebe palavras com posição (x, y) e devolve músicas.
 * O mesmo código atende o PDF com texto e o OCR; a diferença é só a confiança de cada palavra.
 */
import { isDiatonic, parseChord, type Key } from './theory.ts';
import { settleKey, songKey, songChords, type PlacedChord, type Section, type Song, type SongLine } from './song.ts';

export interface Token {
  text: string;
  x: number; y: number;          // esquerda e linha de base, y cresce para baixo
  w: number; h: number;          // largura e altura da fonte
  conf: number;                  // 0..1
  options?: string[];            // outras leituras prováveis (OCR de cifra)
  cx?: number[];                 // borda esquerda de cada caractere, quando a origem sabe
}
export interface Page { number: number; width: number; height: number; tokens: Token[]; unread?: number; quality?: number }     // unread: palavras ilegíveis em linha de acorde
export interface Line { tokens: Token[]; x: number; y: number; h: number; right: number; text: string }
type Source = Song['source']['type'];

const median = (a: number[]): number => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);

// ---------------------------------------------------------------- largura dos caracteres
const NARROW = /[ijlIt.,;:'’!|()[\]frºª° -]/, WIDE = /[mwMWÀ-ÃA-HK-VX-Z0-9#%&@Ç]/;
const weight = (c: string): number => (/[mwMW]/.test(c) ? 0.85 : NARROW.test(c) ? 0.3 : WIDE.test(c) ? 0.66 : 0.53);
/** Reparte a largura conhecida entre os caracteres. `mono` = fonte de largura fixa. */
export function charEdges(text: string, x: number, w: number, mono = false): number[] {
  const ws = [...text].map(c => (mono ? 1 : weight(c))), k = w / (ws.reduce((a, b) => a + b, 0) || 1);
  let p = x;
  return ws.map(v => { const at = p; p += v * k; return at; });
}
/** Quebra um trecho com espaços em palavras, mantendo a posição de cada uma. */
export function splitWords(t: Token, mono = false): Token[] {
  const cx = t.cx ?? charEdges(t.text, t.x, t.w, mono), end = t.x + t.w;
  return [...t.text.matchAll(/\S+/g)].map(m => {
    const a = m.index, b = a + m[0].length;
    return { ...t, text: m[0], x: cx[a], w: (cx[b] ?? end) - cx[a], cx: cx.slice(a, b) };
  });
}

// ---------------------------------------------------------------- linhas
/**
 * Agrupa palavras em linhas seguindo a vizinha da esquerda, e não uma altura fixa: numa foto torta ou
 * com o papel ondulado, a linha sobe e desce, mas de uma palavra para a próxima quase não muda.
 */
export function groupLines(tokens: Token[]): Line[] {
  const rows: Token[][] = [];
  for (const t of [...tokens].sort((a, b) => a.x - b.x)) {
    let best: Token[] | null = null, bestD = Infinity;
    for (const r of rows) {
      const last = r.at(-1)!, d = Math.abs(last.y - t.y);
      if (d < 0.45 * Math.min(Math.max(last.h, t.h * 0.7), Math.max(t.h, last.h * 0.7)) && t.x > last.x + last.w - 0.35 * t.h && d < bestD) { best = r; bestD = d; }
    }
    if (best) best.push(t); else rows.push([t]);
  }
  return rows.map(makeLine).sort((a, b) => a.y - b.y);
}
/** Título "E S T R O F E" com letras afastadas vira palavra; uma fila de acordes de uma letra só (C G A F) não. */
function joinSpaced(row: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < row.length;) {
    let j = i;
    while (j < row.length && /^[\p{L}/]$/u.test(row[j].text) && (j === i || row[j].x - row[j - 1].x - row[j - 1].w < 1.1 * row[j].h)) j++;
    const run = row.slice(i, j);
    if (run.length < 4 || !run.some(t => !/[A-Ga-g]/.test(t.text))) { out.push(row[i++]); continue; }
    const gaps = run.slice(1).map((t, k) => t.x - run[k].x - run[k].w), usual = median(gaps);
    run.forEach((t, k) => {
      const p = out.at(-1)!;
      if (k === 0 || gaps[k - 1] > 1.25 * Math.max(usual, 0.05 * t.h)) out.push({ ...t, cx: [t.x] });
      else { p.text += t.text; p.cx!.push(t.x); p.w = t.x + t.w - p.x; }
    });
    i = j;
  }
  return out;
}
/** "A/C#Bm7": em fonte larga o fim de um acorde encosta no próximo e o PDF entrega os dois como uma palavra. */
function splitGlued(t: Token): Token[] {
  if (t.text.length < 4 || !/[#\d/]/.test(t.text) || parseChord(t.text)) return [t];
  const cuts = [...t.text.matchAll(/(?<=[^/(])[A-G]/g)].map(m => m.index), ends = [0, ...cuts, t.text.length];
  const parts = ends.slice(1).map((e, i) => t.text.slice(ends[i], e));
  if (parts.length < 2 || !parts.every(p => parseChord(p))) return [t];
  const cx = t.cx ?? charEdges(t.text, t.x, t.w);
  return parts.map((text, i) => ({ ...t, text, x: cx[ends[i]], w: (cx[ends[i + 1]] ?? t.x + t.w) - cx[ends[i]], cx: cx.slice(ends[i], ends[i + 1]) }));
}
function makeLine(raw: Token[]): Line {
  const row = joinSpaced(raw.flatMap(splitGlued));
  const tokens: Token[] = [];
  for (const t of row) {                                   // "F" "#" "m" desenhados soltos voltam a ser "F#m"
    const p = tokens.at(-1), gap = p ? t.x - (p.x + p.w) : 1;
    const twoChords = p && p.text.length + t.text.length > 2 && parseChord(p.text) && parseChord(t.text) && !parseChord(p.text + t.text);      // "A/C#" e "Bm7" encostados
    if (p && !twoChords && gap < 0.1 * Math.min(p.h, t.h)) {
      p.cx = [...(p.cx ?? charEdges(p.text, p.x, p.w)), ...(t.cx ?? charEdges(t.text, t.x, t.w))];
      p.text += t.text; p.w = t.x + t.w - p.x; p.conf = Math.min(p.conf, t.conf);
    } else tokens.push({ ...t });
  }
  return {
    tokens, x: tokens[0].x, y: median(tokens.map(t => t.y)), h: median(tokens.flatMap(t => Array(t.text.length).fill(t.h))),
    right: Math.max(...tokens.map(t => t.x + t.w)), text: tokens.map(t => t.text).join(' '),
  };
}

// ---------------------------------------------------------------- tipo de cada linha
const SECTION = /^[[({]?\s*((?:pr[eé][- ]?)?(?:intro(?:du[cç][aã]o)?|verso|estrofe|ref[r]?[aã]o|coro|ponte|solo|final|fim|interl[uú]dio|tag|instrumental|(?:primeira|segunda|terceira|quarta|[1-4][ªa]) parte|parte [1-4a-d]|riff|chorus|verse|bridge)(?:\s*[1-9]|\s*\(?\s*\d?\s*x\s*\d?\)?)?)\s*[\])}]?\s*[:\-–]?\s*(?:\((.{0,40})\))?$/i;
const LABEL = /^[[(]?\s*(intro(?:du[cç][aã]o)?|solo|final|ponte|interl[uú]dio|refr[aã]o)\s*[\])]?\s*[:\-–]?\s+/i;
const KEY_LINE = /^\W*(?:tom|tonalidade|key)(?:\s+prov[aá]vel)?\s*[:=-]?\s*([A-G][#b]?m?)\b/i;
const CAPO_LINE = /\bcapo(?:traste)?\b\D{0,20}(\d{1,2})/i;
const KEY_LATIN = /(?:^|\s)(d[oó]|r[eé]|mi|f[aá]|sol|l[aá]|si)\s*(#|b|sustenido|bemol)?\s+(maior|menor)\s*$/i;
const DIAGRAM = /^(ME|MD|Notas?)\s*:/;                    // legenda de teclado: mão esquerda, mão direita
const LEGEND = /^(acordes usados|tom\/|conferid[ao]$|cifra club|www\.|https?:|composi[cç][aã]o de|afina[cç][aã]o)/i;
const FILLER = /^(\||\|\||%|-+|–|\/|\\|x\d|\d+x|\(?\d+x\)?|\(?x\d+\)?|\.+|:|N\.?C\.?|\(|\)|\[|\]|bis|2vezes)$/i;
const NOTE_WORD = /^(d[oó]|r[eé]|mi|f[aá]|sol|l[aá]|si)([#b]|♯|♭)?[-.,]?$/i;
const TAB = /^\s*[eEBGDAd]?\s*[|:]?(?:[\d|hpbr/\\~x()]*-+){3,}[-\d|hpbr/\\~x()\s]*$/;

const clean = (s: string): string => s.replace(/^[([|{]+(?=[A-Ga-g])/, '').replace(/[|\]},;:]+$/, '').replace(/^([^()]*)\)$/, '$1');
const isChord = (s: string): boolean => parseChord(clean(s)) !== null;
export const isNoteWord = (s: string): boolean => NOTE_WORD.test(s);

export type LineKind = 'chords' | 'notes' | 'lyric' | 'section' | 'tab' | 'key' | 'noise';
export function classify(l: Line, ocr: boolean): LineKind {
  if (KEY_LINE.test(l.text)) return 'key';
  if (SECTION.test(l.text)) return 'section';
  if (LEGEND.test(l.text) || DIAGRAM.test(l.text)) return 'noise';
  if (l.text.length < 60 && KEY_LATIN.test(l.text)) return 'key';
  if (TAB.test(l.text)) return 'tab';
  const words = l.tokens.map(t => t.text).filter(t => !FILLER.test(t));
  if (!words.length) return ocr ? 'noise' : /\d|\w/.test(l.text) ? 'lyric' : 'noise';
  const good = words.filter(isChord).length;
  if (good === words.length) return 'chords';
  const label = LABEL.exec(l.text);
  if (label) {
    const rest = l.text.slice(label[0].length).split(/\s+/).filter(t => !FILLER.test(t));
    if (rest.length && rest.every(isChord)) return 'chords';
  }
  if (words.length >= 2 && words.every(w => NOTE_WORD.test(w))) return 'notes';
  // OCR: maioria acorde e o resto "quase acorde" (4m, F4#, Ab7M lido Ab7N...)
  if (ocr && good >= words.length * 0.5 && words.every(w => isChord(w) || (w.length <= 7 && repairChord(w, null)))) return 'chords';
  if (ocr && words.length === 1 && words[0].length <= 4 && /[#\d]/.test(words[0]) && repairChord(words[0], null)) return 'chords';
  return 'lyric';
}

// ---------------------------------------------------------------- conserto de acorde lido errado
const CONFUSED: Record<string, string[]> = {
  H: ['#'], '4': ['A', '#'], '8': ['B'], '0': ['D', '°'], O: ['D', 'C', '°'], Q: ['D'], '6': ['G', 'b'], '£': ['E'], '€': ['C', 'E'], h: ['b'], $: ['#'], '&': ['#', 'B'],
  '*': ['#', '°'], í: ['#'], i: ['#', '/'], é: ['#'], f: ['#', 'F'], t: ['#'], l: ['/', ''], I: ['/', ''], '|': ['/', ''], '\\': ['/'], n: ['m'], N: ['M'], r: ['m'], '1': ['/', '7'], T: ['7'], '?': ['7'], '/': ['7'],
  c: ['C'], e: ['E'], g: ['G'], a: ['A'], d: ['D'], b: ['B'], o: ['°'], '"': ['#', ''], "'": [''], '.': [''], ',': [''], ';': [''], '-': [''], '_': [''], '=': ['#', ''], '%': ['#'], '+': ['#'], P: ['F'], '(': [''], ')': [''],
};
export interface Repair { name: string; options: string[] }
/** Procura a leitura válida mais próxima do que o OCR viu; entre iguais, prefere a que cabe no tom. */
export function repairChord(raw: string, key: Key | null): Repair | null {
  const start = clean(raw).replace(/^([A-G])\1(?=$|[^a-z])/i, '$1').replace(/rn/g, 'm').replace(/(tt|ff|fi|ﬁ|HH)/g, '#');
  if (!start || start.length > 12) return null;
  const found = new Map<string, number>(), seen = new Set([start]);
  let layer = [start];
  for (let edits = 0; edits <= 2 && layer.length; edits++) {
    const next: string[] = [];
    for (const s of layer) {
      const c = parseChord(s);
      if (c) found.set(s, edits + (key && !isDiatonic(c, key) ? 0.6 : 0));
      if (edits < 2) for (let i = 0; i < s.length; i++) for (const r of CONFUSED[s[i]] ?? []) {
        const v = s.slice(0, i) + r + s.slice(i + 1);
        if (v && !seen.has(v)) { seen.add(v); next.push(v); }
      }
    }
    if (found.size && !key) break;
    layer = next.slice(0, 400);
  }
  const ranked = [...found].sort((a, b) => a[1] - b[1] || a[0].length - b[0].length).map(x => x[0]);
  return ranked.length ? { name: ranked[0], options: ranked.slice(1, 5) } : null;
}

// ---------------------------------------------------------------- acorde sobre a sílaba
/** Índice do caractere da letra que está debaixo de `x`. Depois do fim da linha, conta espaços. */
export function charUnder(l: Line, x: number): number {
  let index = 0, best = 0, bestD = Infinity, n = 0;
  for (const [i, t] of l.tokens.entries()) {
    const cx = t.cx ?? charEdges(t.text, t.x, t.w);
    cx.forEach((c, j) => {
      // começo de palavra atrai um pouco: quem digita alinha pelo começo da palavra
      const d = Math.abs(c - x) - (j === 0 ? 0.12 * l.h : 0);
      if (d < bestD) { bestD = d; best = index + j; }
    });
    index += t.text.length + (i < l.tokens.length - 1 ? 1 : 0);
    n += t.text.length;
  }
  const avg = l.tokens.reduce((s, t) => s + t.w, 0) / Math.max(1, n);
  if (x >= l.right - 0.1 * avg) return index + Math.max(0, Math.round((x - l.right) / avg));
  return best;
}
function placeChords(l: Line, ocr: boolean, at: (t: Token) => number): PlacedChord[] {
  const out: PlacedChord[] = [];
  for (const t of l.tokens) {
    if (FILLER.test(t.text)) continue;
    const name = clean(t.text), c = parseChord(name);
    if (c) out.push({ at: at(t), name, confidence: t.conf, ...(ocr && t.conf < 0.6 ? { suspect: true } : {}), ...(t.options ? { options: t.options } : {}) });
    else {
      const r = repairChord(t.text, null);
      if (r) out.push({ at: at(t), name: r.name, confidence: Math.min(t.conf, 0.5), suspect: true, raw: t.text, options: r.options });
    }
  }
  return out;
}
/** Segunda passada do OCR: com o tom conhecido, refaz consertos e desconfia de acorde fora do tom com leitura fraca. */
function reviewSuspects(s: Song): void {
  const key = songKey(s);
  for (const c of songChords(s)) {
    if (c.raw) { const r = repairChord(c.raw, key); if (r) { c.name = r.name; c.options = r.options; } continue; }
    const p = parseChord(c.name)!;
    if (isDiatonic(p, key) || c.confidence >= 0.9) continue;
    c.suspect = true;
    c.options = [...(c.options ?? []), ...['#', 'b', ''].flatMap(a => ['', 'm'].map(m => c.name[0] + a + m)).filter(n => { const q = parseChord(n)!; return isDiatonic(q, key); })];
  }
}

// ---------------------------------------------------------------- colunas
export interface Region { tokens: Token[]; role: 'normal' | 'parallel' }
/**
 * Acha a calha entre colunas. Três casos parecidos no papel e diferentes na música:
 *  - duas colunas de verdade: lê a da esquerda inteira e depois a da direita;
 *  - melodia à esquerda e letra à direita: são a MESMA linha, não pode separar ("parallel");
 *  - legenda com desenhos de acorde no canto: sai fora.
 */
export function splitColumns(page: Page): { regions: Region[]; note?: string } {
  const all: Region[] = [{ tokens: page.tokens, role: 'normal' }];
  const lines = groupLines(page.tokens);
  if (lines.length < 6) return { regions: all };
  const h = median(page.tokens.map(t => t.h));
  const left = Math.min(...page.tokens.map(t => t.x)), right = Math.max(...page.tokens.map(t => t.x + t.w)), width = right - left;
  let best: { a: number; b: number } | null = null, a = -1;
  const allowed = Math.max(1, Math.floor(lines.length * 0.08));
  const step = Math.max(0.5, h / 4);
  for (let x = left + width * 0.2; x <= left + width * 0.95; x += step) {
    const crossing = page.tokens.filter(t => t.x < x && t.x + t.w > x).length;
    if (crossing <= allowed) { if (a < 0) a = x; if (x - a > (best ? best.b - best.a : 0.8 * h)) best = { a, b: x }; } else a = -1;
  }
  // a calha mais larga pode ser a margem depois das linhas curtas; testa também onde várias linhas COMEÇAM alinhadas
  const starts = new Map<number, number>();
  for (const l of lines) l.tokens.forEach((t, i) => { if (i > 0 && t.x - (l.tokens[i - 1].x + l.tokens[i - 1].w) < 1.2 * h) return; if (t.x > left + width * 0.2) { const k = Math.round(t.x / h); starts.set(k, (starts.get(k) ?? 0) + 1); } });
  const cuts = [...starts].filter(([k, n]) => n + (starts.get(k + 1) ?? 0) >= Math.max(3, lines.length * 0.15)).sort((p, q) => q[1] - p[1]).slice(0, 4).map(([k]) => (k - 0.75) * h);
  if (best) cuts.push(best.b - 0.25 * h);
  for (const x of cuts) {
    const crossing = page.tokens.filter(t => t.x < x && t.x + t.w > x);
    if (crossing.length > allowed) continue;
    // linhas que atravessam a calha (título, rodapé) dividem a página em faixas
    const spanY = new Set(lines.filter(l => l.tokens.some(t => crossing.some(c => c.x === t.x && c.text.startsWith(t.text.slice(0, 3)) && Math.abs(c.y - t.y) < h)) && l.tokens.every((t, i) => i === 0 || t.x - l.tokens[i - 1].x - l.tokens[i - 1].w < 1.5 * h)).map(l => l.y));
    const spans = (t: Token): boolean => [...spanY].some(y => Math.abs(y - t.y) < 0.45 * h);
    const L = page.tokens.filter(t => !spans(t) && t.x < x), R = page.tokens.filter(t => !spans(t) && t.x >= x);
    const lk = groupLines(L).map(l => ({ l, k: classify(l, true) })), rk = groupLines(R).map(l => ({ l, k: classify(l, true) }));
    const count = (v: typeof lk, k: LineKind): number => v.filter(z => z.k === k).length;
    const musicOnly = (v: typeof lk): boolean => count(v, 'notes') >= 3 && count(v, 'notes') + count(v, 'chords') >= 0.8 * v.length;
    if (musicOnly(lk) && count(rk, 'lyric') >= 3) return { regions: [{ tokens: page.tokens, role: 'parallel' }], note: 'melodia e letra lado a lado' };
    const words = rk.filter(z => z.k === 'lyric' && z.l.text.replace(/[^\p{L}]/gu, '').length >= 6).length;
    if (words === 0 && count(lk, 'lyric') >= 3 && rk.length >= 2 && rk.filter(z => z.l.tokens.length === 1).length >= 0.7 * rk.length && x > left + width * 0.6) {
      return { regions: [{ tokens: page.tokens.filter(t => t.x < x || spans(t)), role: 'normal' }], note: 'legenda de acordes ignorada' };
    }
    if (count(lk, 'lyric') < 3 || count(rk, 'lyric') < 3 || rk.length < 5) continue;
    if (count(rk, 'chords') < 1 && count(lk, 'chords') > 0 && count(rk, 'lyric') < 6) continue;
    const margin = median(rk.filter(z => z.k !== 'chords').map(z => z.l.x));
    if (rk.filter(z => z.k !== 'chords' && Math.abs(z.l.x - margin) < 1.2 * h).length < 0.6 * rk.filter(z => z.k !== 'chords').length) continue;
    const regions: Region[] = [], ys = [...spanY].sort((p, q) => p - q);
    let from = -Infinity;
    for (const y of [...ys, Infinity]) {
      const inBand = (t: Token): boolean => t.y > from + 0.45 * h && t.y < y - 0.45 * h;
      for (const side of [L, R]) { const tokens = side.filter(inBand); if (tokens.length) regions.push({ tokens, role: 'normal' }); }
      if (y < Infinity) regions.push({ tokens: page.tokens.filter(t => Math.abs(t.y - y) <= 0.45 * h), role: 'normal' });
      from = y;
    }
    return { regions, note: 'duas colunas' };
  }
  return { regions: all };
}

// ---------------------------------------------------------------- montagem
const NUMBERED = /^\d{1,4}\s*[.)–-]\s+(?=\p{L})/u;
export interface BuildOptions { type: Source; fallbackTitle?: string }

/** Cabeçalho e rodapé que se repetem de página em página ("Site X", "página 12"). */
function dropRunningHeads(pages: Page[]): Page[] {
  const seen = new Map<string, number>();
  const id = (l: Line, p: Page): string | null => (l.y < p.height * 0.07 || l.y > p.height * 0.93 ? l.text.replace(/\d+/g, '#').toLowerCase() : null);
  const lines = pages.map(p => groupLines(p.tokens));
  lines.forEach((ls, i) => new Set(ls.map(l => id(l, pages[i]))).forEach(k => k && seen.set(k, (seen.get(k) ?? 0) + 1)));
  return pages.map((p, i) => {
    const usual = median(lines[i].map(l => l.h));
    const drop = lines[i].filter(l => classify(l, false) !== 'chords' && l.h < 1.25 * usual ).filter(l => { const k = id(l, p); return k && (seen.get(k)! >= 3 || /^\W*#?\W*$|^p[aá]g(ina)?\W*#/.test(k)); });
    return drop.length ? { ...p, tokens: p.tokens.filter(t => !drop.some(l => Math.abs(l.y - t.y) < 0.3 * l.h && t.x >= l.x - 1 && t.x <= l.right)) } : p;
  });
}

/** Mancha, grampo ou desenho que o OCR leu como letra. */
function isDirt(l: Line): boolean {
  if (l.tokens.every(t => isChord(t.text))) return false;
  const n = l.text.length, conf = l.tokens.reduce((a, t) => a + t.conf * t.text.length, 0) / Math.max(1, n);
  return conf < 0.35 || l.text.replace(/[^\p{L}\d#]/gu, '').length <= 2;
}
/** Tamanho da letra da música: medido nas linhas de acorde e na linha logo abaixo, não em legendas e capas. */
function musicHeight(pages: Page[], ocr: boolean): number {
  const hs: number[] = [];
  for (const p of pages) {
    const ls = groupLines(p.tokens);
    ls.forEach((l, i) => { if (classify(l, ocr) === 'chords') { hs.push(l.h); if (ls[i + 1] && !DIAGRAM.test(ls[i + 1].text)) hs.push(ls[i + 1].h); } });
  }
  return median(hs) || median(pages.flatMap(p => p.tokens.map(t => t.h)));
}
function latinKey(text: string): string | null {
  const m = KEY_LATIN.exec(text);
  if (!m) return null;
  const c = parseChord(m[1], 'latin');
  if (!c) return null;
  return 'CDEFGAB'[c.root.step] + (/^(#|s)/i.test(m[2] ?? '') ? '#' : m[2] ? 'b' : '') + (/menor/i.test(m[3]) ? 'm' : '');
}
const plain = (s: string): string => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function buildSongs(input: Page[], o: BuildOptions): Song[] {
  const ocr = o.type === 'ocr', pages = dropRunningHeads(input);
  const bodyH = musicHeight(pages, ocr);
  const songs: Song[] = [];
  let song!: Song, section!: Section, written: string | null;
  let pageNow = 0;
  let titleAt = null as { y: number; h: number; page: number } | null;
  const start = (title: string): void => {
    section = { name: '', lines: [] };
    song = { version: 1, title, artist: '', key: 'C', keySource: 'estimated', keyConfidence: 0, capo: 0, source: { type: o.type, pages: [] }, sections: [section], warnings: [] };
    written = null; titleAt = null;
  };
  const finish = (): void => {
    song.sections = song.sections.filter(s => s.lines.length);
    if (!songChords(song).length) return;                     // índice, capa, página de teoria
    settleKey(song, written);
    if (ocr) {
      reviewSuspects(song);
      settleKey(song, written);
      const n = songChords(song).filter(c => c.suspect).length;
      if (n) song.warnings.push(`${n} acorde(s) com leitura duvidosa: confira os destacados.`);
      const mine = pages.filter(p => song.source.pages.includes(p.number)), lost = mine.reduce((a, p) => a + (p.unread ?? 0), 0);
      if (lost) song.warnings.push(`${lost} acorde(s) não deu para ler: compare com o papel.`);
      if (mine.some(p => (p.quality ?? 1) < 0.75)) song.warnings.push('Leitura fraca: vale tirar outra foto, com luz e foco.');
    }
    songs.push(song);
  };
  const push = (l: SongLine): void => { section.lines.push(l); };
  start('');

  for (const page of pages) {
    pageNow = page.number;
    const { regions, note } = splitColumns(page);
    const touch = (): void => touchPage(page.number);
    for (const region of regions) {
      if (region.role === 'parallel') { touch(); parallel(region.tokens, page.number); continue; }
      const lines = groupLines(region.tokens).filter(l => !ocr || !isDirt(l)), kinds = lines.map(l => classify(l, ocr));
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i], k = kinds[i];
        if (k === 'noise' || (k === 'chords' && lines[i + 1] && DIAGRAM.test(lines[i + 1].text))) continue;
        const capo = CAPO_LINE.exec(l.text);
        if (capo && k !== 'chords') { song.capo = Math.min(11, Number(capo[1])); continue; }
        if (k === 'key') { written ??= KEY_LINE.exec(l.text)?.[1] ?? latinKey(l.text); continue; }
        if (k === 'section') { section = { name: SECTION.exec(l.text)![1].trim(), lines: [] }; song.sections.push(section); touch(); continue; }
        if (k === 'tab') { push({ kind: 'verbatim', text: l.text, chords: [] }); continue; }
        if (k === 'lyric' && isTitle(l, i, lines, kinds)) {
          title(l, page.number);
          touch();
          continue;
        }
        touch();
        if (k === 'chords') {
          const next = lines[i + 1], nk = kinds[i + 1], label = LABEL.exec(l.text);
          if (label && !isChord(l.tokens[0].text)) {
            section = { name: label[1], lines: [] }; song.sections.push(section);
            const skip = label[0].trim().split(/\s+/).length;
            push(standalone({ ...l, tokens: l.tokens.slice(skip) }));
            section = { name: '', lines: [] }; song.sections.push(section);
            continue;
          }
          let melody: string[] | undefined, j = i + 1;
          if (nk === 'notes' && next.y - l.y < 3 * next.h) { melody = next.tokens.map(t => t.text); j++; }
          const lyric = lines[j];
          if (lyric && kinds[j] === 'lyric' && lyric.y - l.y < (melody ? 5 : 2.8) * Math.max(lyric.h, l.h) && !isTitle(lyric, j, lines, kinds)) {
            push({ kind: 'lyric', text: lyric.text, chords: placeChords(l, ocr, t => charUnder(lyric, t.x)), ...(melody ? { melody } : {}) });
            i = j;
          } else { push({ ...standalone(l), ...(melody ? { melody } : {}) }); if (melody) i++; }
          continue;
        }
        if (k === 'notes') {
          const lyric = lines[i + 1];
          if (lyric && kinds[i + 1] === 'lyric' && lyric.y - l.y < 2.8 * lyric.h) { push({ kind: 'lyric', text: lyric.text, chords: [], melody: l.tokens.map(t => t.text) }); i++; continue; }
        }
        const credit = /^(.{2,60}?)\s+[-–]\s+(.+)$/.exec(l.text);                  // "Artista - Título" logo abaixo do título
        if (credit && song.title && !section.lines.length && plain(song.title).startsWith(plain(credit[2]).slice(0, 20))) { song.artist = credit[1]; continue; }
        if (titleAt?.page === page.number && !song.sections.some(s => s.lines.length) && l.h < 0.9 * bodyH && l.y - titleAt.y < 2.2 * titleAt.h) {
          song.artist ||= l.text.replace(/^\d+\s+/, '');                          // letra miúda colada no título: artista
          continue;
        }
        push({ kind: 'lyric', text: l.text, chords: [] });
      }
    }
    if (note && song.source.pages.includes(page.number) && !song.warnings.includes(`Página com ${note}.`)) song.warnings.push(`Página com ${note}.`);
  }
  finish();
  if (songs.length === 1 && !songs[0].title) songs[0].title = o.fallbackTitle ?? 'Sem título';
  songs.forEach((s, i) => { if (!s.title) s.title = `${o.fallbackTitle ?? 'Sem título'}${i ? ` (${i + 1})` : ''}`; });
  return songs;

  function touchPage(n: number): void { if (!song.source.pages.includes(n)) song.source.pages.push(n); }
  function title(l: Line, page: number): void {
    const words = [...l.tokens];                                                 // número da música solto na ponta não é título
    const apart = (a: Token, b: Token): boolean => b.x - a.x - a.w > 1.2 * Math.min(a.h, b.h);
    if (words.length > 1 && /^\d+$/.test(words.at(-1)!.text) && apart(words.at(-2)!, words.at(-1)!)) words.pop();
    if (words.length > 1 && /^\d+$/.test(words[0].text) && apart(words[0], words[1])) words.shift();
    const text = words.map(t => t.text).join(' ').replace(NUMBERED, '').trim(), empty = !song.sections.some(s => s.lines.length);
    if (song.title && plain(text).startsWith(plain(song.title))) return;        // a mesma música continua na outra página
    if (song.title && empty && titleAt?.page === page) {                        // já há título e ainda não há letra: subtítulo
      const near = l.y - titleAt.y < 2.2 * Math.max(titleAt.h, l.h);
      if (near && l.h >= 0.9 * titleAt.h) song.title += ' ' + text;
      else if (near && !song.artist) song.artist = text;
      return;
    }
    finish(); start(text); titleAt = { y: l.y, h: l.h, page };
  }
  function standalone(l: Line): SongLine {
    const unit = 0.55 * l.h, x0 = l.tokens[0]?.x ?? 0;
    return { kind: 'chords', text: '', chords: placeChords(l, ocr, t => Math.max(0, Math.round((t.x - x0) / unit))) };
  }
  function isTitle(l: Line, i: number, lines: Line[], kinds: LineKind[]): boolean {
    if (l.text.length > 90 || !/\p{L}{2}/u.test(l.text)) return false;
    if (ocr) { if (l.h >= 1.4 * bodyH && l.text.replace(/[^\p{L}]/gu, '').length >= 4 && titleAt?.page !== pageNow) return true; }
    else if (l.h >= 1.25 * bodyH) return true;
    if (!NUMBERED.test(l.text)) return false;
    return lines[i - 1] === undefined || kinds[i - 1] !== 'chords' || l.y - lines[i - 1].y > 2.8 * l.h;
  }
  /** Notas à esquerda, letra à direita: o acorde vai para a sílaba proporcional à nota sobre a qual ele está. */
  function parallel(tokens: Token[], number: number): void {
    let pending: Line | null = null;
    for (const l of groupLines(tokens)) {
      const cut = l.tokens.findIndex((t, i) => i > 0 && t.x - (l.tokens[i - 1].x + l.tokens[i - 1].w) > 2.2 * l.h && !isNoteWord(t.text) && !isChord(t.text));
      const notes = l.tokens.slice(0, cut < 0 ? l.tokens.length : cut), words = cut < 0 ? [] : l.tokens.slice(cut);
      const kind = classify(l, ocr);
      if (kind === 'chords') { if (pending) push(standalone(pending)); pending = l; continue; }
      if (kind === 'section') { section = { name: l.text, lines: [] }; song.sections.push(section); continue; }
      if (!notes.every(t => isNoteWord(t.text))) {
        if (isTitle(l, 0, [l], ['lyric'])) { title(l, number); touchPage(number); }
        continue;
      }
      const text = words.map(t => t.text).join(' ');
      const at = (t: Token): number => {
        const n = notes.filter(q => q.x + q.w * 0.5 < t.x).length / Math.max(1, notes.length);
        const target = Math.round(n * text.length), begin = text.lastIndexOf(' ', target) + 1;
        return n === 0 ? 0 : begin;
      };
      const chords: PlacedChord[] = pending ? placeChords(pending, ocr, at).map(c => ({ ...c, approx: true })) : [];
      push(text ? { kind: 'lyric', text, chords, melody: notes.map(t => t.text) } : { kind: 'chords', text: '', chords, melody: notes.map(t => t.text) });
      pending = null;
    }
    if (pending) push(standalone(pending));
  }
}

// ---------------------------------------------------------------- texto colado e ChordPro
/** Texto colado de site: cada coluna de caractere vira uma posição x, e o resto do caminho é o mesmo do PDF. */
export function songsFromText(text: string, fallbackTitle = 'Sem título'): Song[] {
  if (/\[[A-G][^\]\s]{0,12}\]\S*/.test(text) && !/^\s*\[[A-G][^\]]*\]\s*$/m.test(text) || /^\s*\{(title|t):/mi.test(text)) return [fromChordPro(text, fallbackTitle)];
  const rows = text.replace(/\r/g, '').replace(/\t/g, '    ').split('\n'), cw = 0.6;
  const tokens = rows.flatMap((r, i) => (r.trim() ? splitWords({ text: r, x: 0, y: 1.3 * i, w: r.length * cw, h: 1, conf: 1 }, true) : []));
  const first = rows.findIndex(r => r.trim());
  const page: Page = { number: 1, width: 80 * cw, height: 1e9, tokens };
  if (first >= 0) {                                              // primeira linha sem cifra e seguida de linha vazia = título
    const l = groupLines(tokens.filter(t => t.y === 1.3 * first))[0];
    if (classify(l, false) === 'lyric' && !rows[first + 1]?.trim()) {
      page.tokens = tokens.filter(t => t.y !== 1.3 * first);
      return buildSongs([page], { type: 'text', fallbackTitle: rows[first].trim() });
    }
  }
  return buildSongs([page], { type: 'text', fallbackTitle });
}
export function fromChordPro(text: string, fallbackTitle = 'Sem título'): Song {
  const song: Song = { version: 1, title: fallbackTitle, artist: '', key: 'C', keySource: 'estimated', keyConfidence: 0, capo: 0, source: { type: 'chordpro', pages: [] }, sections: [], warnings: [] };
  let section: Section = { name: '', lines: [] }, written: string | null = null;
  song.sections.push(section);
  for (const row of text.replace(/\r/g, '').split('\n')) {
    const d = /^\s*\{([\w-]+)(?::\s*(.*?))?\s*\}\s*$/.exec(row);
    if (d) {
      const name = d[1].toLowerCase(), v = d[2] ?? '';
      if (name === 'title' || name === 't') song.title = v;
      else if (name === 'artist' || name === 'subtitle' || name === 'st') song.artist = v;
      else if (name === 'key') written = v;
      else if (name === 'capo') song.capo = Math.min(11, Number(v) || 0);
      else if (/^(comment|c|start_of_\w+|so[cvb])$/.test(name)) { section = { name: v || name.replace('start_of_', ''), lines: [] }; song.sections.push(section); }
      continue;
    }
    if (!row.trim()) continue;
    let out = '';
    const chords: PlacedChord[] = [];
    for (const part of row.split(/(\[[^\]]*\])/)) {
      const c = /^\[(.*)\]$/.exec(part);
      if (c && parseChord(c[1])) chords.push({ at: out.length, name: c[1], confidence: 1 });
      else out += part;
    }
    section.lines.push(out.trim() ? { kind: 'lyric', text: out.trimEnd(), chords } : { kind: 'chords', text: '', chords: chords.map((c, i) => ({ ...c, at: i * 6 })) });
  }
  song.sections = song.sections.filter(s => s.lines.length);
  settleKey(song, written);
  return song;
}
