/** Modelo único da música. PDF com texto, foto, texto colado e ChordPro viram todos isto. */
import {
  chordName, keyFromChords, keyName, note, noteName, parseChord, parseKey, transposeChord, transposeKey,
  type Accidental, type Chord, type Key, type Notation,
} from './theory.ts';

export type VoicingSize = 'triad' | 'tetrad' | 'full' | 'shell';
/** Escolha de teclado. É grau, não nota: "1ª inversão" continua 1ª inversão em qualquer tom, então transpor não mexe nela. */
export interface KeyHint { inversion?: 0 | 1 | 2 | 3; size?: VoicingSize }
export interface PlacedChord {
  id?: string;                // 'c12': não muda quando o acorde anda, a letra é editada ou outro acorde some
  at: number;                 // índice do caractere da letra sobre o qual o acorde cai (é o que segura a sílaba)
  name: string;               // cifra original, sempre em letras e no tom original
  confidence: number;         // 0..1; PDF com texto = 1
  suspect?: boolean;          // o OCR ficou em dúvida: a tela destaca para a pessoa conferir
  raw?: string;               // o que o OCR leu, quando foi corrigido
  options?: string[];         // outras leituras prováveis, para corrigir com um toque
  keys?: KeyHint;             // como tocar no teclado; ausente = o app escolhe o caminho mais curto da mão
  approx?: boolean;           // o papel não dizia a sílaba (acorde sobre notas de melodia, por exemplo)
}
export type SongLine =
  | { id?: string; kind: 'lyric'; text: string; chords: PlacedChord[]; melody?: string[] }
  | { id?: string; kind: 'chords'; text: ''; chords: PlacedChord[]; melody?: string[] }
  | { id?: string; kind: 'verbatim'; text: string; chords: PlacedChord[] };           // tablatura e afins: não se transpõe
export interface Section { id?: string; name: string; lines: SongLine[] }
export interface Song {
  version: 1;
  title: string;
  artist: string;
  key: string;                // 'D', 'F#m'
  keySource: 'written' | 'estimated' | 'user';
  keyConfidence: number;
  capo: number;
  keyboard?: { size: VoicingSize };                  // abertura padrão da música; campo opcional, então a versão continua 1
  source: { type: 'pdf-text' | 'ocr' | 'text' | 'chordpro'; pages: number[] };
  sections: Section[];
  warnings: string[];
}

/** Endereço estável de um acorde. Índice de lista serve para desenhar; para editar, só isto. */
export interface ChordRef { sectionId: string; lineId: string; chordId: string }
/**
 * Dá identificador a quem não tem (música antiga, importada, linha nova) e conserta repetido. Conta a partir do maior
 * que já existe, sem sorteio: a mesma música recebe os mesmos ids em dois aparelhos. Devolve a própria música se já estiver completa.
 */
export function withIds(song: Song): Song {
  const all = (s: Song): { id?: string }[][] => [s.sections, s.sections.flatMap(x => x.lines), songChords(s)], groups = all(song), marks = ['s', 'l', 'c'];
  if (groups.every(g => new Set(g.map(x => x.id)).size === g.length && g.every(x => x.id))) return song;
  const next = structuredClone(song);
  all(next).forEach((g, k) => {
    let top = Math.max(0, ...g.map(x => Number(x.id?.slice(1)) || 0)); const seen = new Set<string>();
    for (const x of g) { if (!x.id || seen.has(x.id)) x.id = `${marks[k]}${++top}`; seen.add(x.id); }
  });
  return next;
}
export function findLine(s: Song, r: Pick<ChordRef, 'sectionId' | 'lineId'>): { section: Section; line: SongLine; at: number } | null {
  const section = s.sections.find(x => x.id === r.sectionId), at = section?.lines.findIndex(l => l.id === r.lineId) ?? -1;
  return section && at >= 0 ? { section, line: section.lines[at], at } : null;
}
/** `null` quando o acorde não existe mais, por exemplo porque outra máquina o apagou. */
export const findChord = (s: Song, r: ChordRef): PlacedChord | null => findLine(s, r)?.line.chords.find(c => c.id === r.chordId) ?? null;

export const songChords = (s: Song): PlacedChord[] => s.sections.flatMap(x => x.lines.flatMap(l => l.chords));
export const parsedChords = (s: Song): Chord[] => songChords(s).flatMap(c => parseChord(c.name) ?? []);
export function songKey(s: Song): Key { return parseKey(s.key) ?? { tonic: note('C'), mode: 'major' }; }

/** Preenche o tom: o escrito vale se combinar com os acordes; senão estima e avisa. */
export function settleKey(s: Song, written: string | null): void {
  const guesses = keyFromChords(parsedChords(s)), w = written ? parseKey(written) : null;
  if (w) {
    s.key = keyName(w); s.keySource = 'written'; s.keyConfidence = 1;
    const rank = guesses.findIndex(g => keyName(transposeKey(g.key, 0)) === s.key || keyName(g.key) === s.key);
    if (guesses.length && rank > 5) s.warnings.push(`O tom escrito (${s.key}) não combina com os acordes, que parecem ${keyName(guesses[0].key)}.`);
  } else if (guesses.length) {
    s.key = keyName(guesses[0].key); s.keySource = 'estimated'; s.keyConfidence = guesses[0].confidence;
  }
}

export interface View { semis: number; capo?: number; prefer?: Accidental; notation?: Notation }
/** Cifra pronta para mostrar. Com capo, mostra a forma que a mão faz (o som continua `semis` acima do original). */
export function showChord(name: string, key: Key, v: View): string {
  const c = parseChord(name);
  return c ? chordName(transposeChord(c, v.semis - (v.capo ?? 0), key, v.prefer), v.notation) : name;
}
export const showKey = (s: Song, v: View): string => keyName(transposeKey(songKey(s), v.semis, v.prefer), v.notation);

/** Monta "linha de acordes" em cima de "linha de letra". Se dois acordes colidem, abre espaço na letra, não na cifra. */
export function stack(line: SongLine, label: (c: PlacedChord) => string): { chords: string; text: string } {
  let top = '', text = '', used = 0;
  for (const c of [...line.chords].sort((a, b) => a.at - b.at)) {
    const at = Math.max(c.at, used);
    text += line.text.slice(used, at); used = at;
    text = text.padEnd(at + (text.length - Math.min(text.length, at)), ' ');
    const need = top ? top.length + 1 : 0;
    if (text.length < need) {
      const inWord = /\S$/.test(text) && /^\S/.test(line.text.slice(used));
      text += (inWord ? '-' : ' ').repeat(need - text.length);
    }
    top = top.padEnd(text.length) + label(c);
  }
  return { chords: top, text: (text + line.text.slice(used)).trimEnd() };
}
export function toText(s: Song, v: View = { semis: 0 }): string {
  const key = songKey(s), out = [s.title, s.artist, `Tom: ${showKey(s, v)}${v.capo ? ` (capo ${v.capo})` : ''}`].filter(Boolean);
  for (const sec of s.sections) {
    out.push('', ...(sec.name ? [`[${sec.name}]`] : []));
    for (const l of sec.lines) {
      const r = stack(l, c => showChord(c.name, key, v));
      if (r.chords) out.push(r.chords);
      if (r.text) out.push(r.text);
    }
  }
  return out.join('\n');
}
export function toChordPro(s: Song, v: View = { semis: 0 }): string {
  const key = songKey(s), out = [`{title: ${s.title}}`, ...(s.artist ? [`{artist: ${s.artist}}`] : []), `{key: ${showKey(s, { ...v, notation: 'letters' })}}`];
  if (v.capo) out.push(`{capo: ${v.capo}}`);
  for (const sec of s.sections) {
    out.push('', `{comment: ${sec.name || 'Música'}}`);
    for (const l of sec.lines) {
      if (l.kind === 'verbatim') { out.push(l.text); continue; }
      let r = '', used = 0;
      for (const c of [...l.chords].sort((a, b) => a.at - b.at)) {
        r += l.text.slice(used, c.at).padEnd(c.at - used); used = Math.max(used, c.at);
        r += `[${showChord(c.name, key, { ...v, notation: 'letters' })}]`;
      }
      out.push(r + l.text.slice(used));
    }
  }
  return out.join('\n');
}

const SIZES: readonly unknown[] = ['triad', 'tetrad', 'full', 'shell'] satisfies VoicingSize[];
const goodHint = (k: KeyHint | undefined): boolean => k === undefined || (!!k && typeof k === 'object' && (k.inversion === undefined || [0, 1, 2, 3].includes(k.inversion)) && (k.size === undefined || SIZES.includes(k.size)));
const goodId = (id: unknown, mark: string): boolean => id === undefined || (typeof id === 'string' && id[0] === mark && /^\d{1,9}$/.test(id.slice(1)));
/** Confere um JSON vindo de fora (arquivo, servidor) antes de confiar nele. Lança erro dizendo onde está o problema. */
export function validateSong(x: unknown): Song {
  const bad = (where: string): never => { throw new Error(`música inválida: ${where}`); };
  const s = x as Song;
  if (!s || typeof s !== 'object' || s.version !== 1) return bad('version');
  for (const k of ['title', 'artist', 'key'] as const) if (typeof s[k] !== 'string' || s[k].length > 300) bad(k);
  if (!parseKey(s.key)) bad('key');
  if (!Number.isInteger(s.capo) || s.capo < 0 || s.capo > 11) bad('capo');
  if (!s.source || !Array.isArray(s.source.pages)) bad('source');
  if (!Array.isArray(s.warnings)) bad('warnings');
  if (s.keyboard !== undefined && !SIZES.includes(s.keyboard?.size)) bad('keyboard');
  if (!Array.isArray(s.sections) || s.sections.length > 500) bad('sections');
  s.sections.forEach((sec, i) => {
    if (typeof sec?.name !== 'string' || !goodId(sec.id, 's') || !Array.isArray(sec.lines) || sec.lines.length > 5000) bad(`sections[${i}]`);
    sec.lines.forEach((l, j) => {
      const at = `sections[${i}].lines[${j}]`;
      if (!['lyric', 'chords', 'verbatim'].includes(l?.kind) || !goodId(l.id, 'l') || typeof l.text !== 'string' || !Array.isArray(l.chords)) bad(at);
      for (const c of l.chords) if (!Number.isInteger(c?.at) || c.at < 0 || c.at > 2000 || !parseChord(c.name) || !goodId(c.id, 'c') || !goodHint(c.keys)) bad(`${at}.chords`);
    });
  });
  return s;
}
/** Frequência de cada acorde, para a barra "acordes da música". */
export function usedChords(s: Song): string[] {
  const n = new Map<string, number>();
  for (const c of songChords(s)) n.set(c.name, (n.get(c.name) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(x => x[0]);
}
export { noteName };

/** Troca a letra de uma linha mantendo cada acorde na sua sílaba: só anda o que está depois do trecho alterado. */
export function retext(line: SongLine, text: string): SongLine {
  const old = line.text;
  let a = 0, b = 0;
  while (a < old.length && a < text.length && old[a] === text[a]) a++;
  while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
  const move = (at: number): number => (at <= a ? at : at >= old.length - b ? at + text.length - old.length : Math.min(at, Math.max(a, text.length - b)));
  const chords = line.chords.map(c => ({ ...c, at: move(c.at) })), id = line.id ? { id: line.id } : {};
  return line.kind === 'verbatim' ? { ...line, text } : text ? { ...id, kind: 'lyric', text, chords, ...(line.melody ? { melody: line.melody } : {}) } : { ...id, kind: 'chords', text: '', chords };
}
/** Pedaços para a tela: cada palavra é inteira (não quebra no meio) e cada pedaço começa sob o seu acorde. */
export interface Piece { chord: PlacedChord | null; text: string }
export function words(line: SongLine): Piece[][] {
  const chords = [...line.chords].sort((x, y) => x.at - y.at), out: Piece[][] = [];
  const end = Math.max(line.text.length, ...chords.map(c => c.at + 1)), text = line.text.padEnd(end);
  for (const m of text.matchAll(/\S+\s*|\s+/g)) {
    const from = m.index, to = from + m[0].length, inside = chords.filter(c => c.at >= from && c.at < to), word: Piece[] = [];
    let p = from;
    if (!inside.length || inside[0].at > from) { const e = inside[0]?.at ?? to; word.push({ chord: null, text: text.slice(p, e) }); p = e; }
    inside.forEach((c, i) => { const e = inside[i + 1]?.at ?? to; word.push({ chord: c, text: text.slice(p, e) }); p = e; });
    out.push(word);
  }
  return out;
}
