/** Teclado: aberturas (voicings) com inversão, mão esquerda/direita, dedos e condução de vozes entre acordes. */
import { mod, parseChord, pc, toneNote, transposeChord, type Chord, type Note, type Tone } from './theory.ts';
import { showChord, songKey, type KeyHint, type PlacedChord, type Song, type View, type VoicingSize } from './song.ts';

export interface KeyNote { midi: number; note: Note; degree: number; finger: number }
export interface KeyVoicing { inversion: number; left: KeyNote[]; right: KeyNote[] }
export interface VoicingOptions { inversion?: number; size?: VoicingSize; low?: number }

/** Notas da mão direita: tríade, tétrade, só o essencial (3ª e 7ª) ou tudo. Com 5 ou mais sons, a fundamental fica só na mão esquerda. */
function rightHandTones(c: Chord, size: VoicingSize): Tone[] {
  if (size === 'shell') {
    const colour = c.tones.find(t => t.degree === 3) ?? c.tones.find(t => t.degree === 4 || t.degree === 2), top = c.tones.find(t => t.degree === 7) ?? c.tones.find(t => t.degree === 6);
    return colour && top ? [colour, top] : rightHandTones(c, 'triad');                   // sem 7ª não há essencial menor que a tríade
  }
  const base = c.tones.filter(t => t.degree <= 5);
  if (size === 'triad') return base.slice(0, 3);
  if (size === 'tetrad') return c.tones.slice(0, 4);
  return c.tones.length > 4 ? c.tones.filter(t => t.degree !== 1).slice(-4) : c.tones;
}
const FINGERS: Record<number, number[][]> = {
  2: [[1, 5]],
  3: [[1, 3, 5], [1, 2, 5], [1, 3, 5]],
  4: [[1, 2, 3, 5], [1, 2, 3, 5], [1, 2, 3, 5], [1, 2, 4, 5]],
};

export function voicing(c: Chord, o: VoicingOptions = {}): KeyVoicing {
  const low = o.low ?? 57;                                         // Lá2: região em que o acorde não embola
  const tones = rightHandTones(c, o.size ?? 'full').map(t => ({ t, p: mod(pc(c.root) + t.semis) }))
    .sort((a, b) => mod(a.p - pc(c.root)) - mod(b.p - pc(c.root)));
  const uniq = tones.filter((x, i) => tones.findIndex(y => y.p === x.p) === i);
  const inversion = mod(o.inversion ?? 0, uniq.length);
  const order = [...uniq.slice(inversion), ...uniq.slice(0, inversion)];
  const fingers = (FINGERS[order.length] ?? [[1, 2, 3, 4, 5]])[inversion] ?? FINGERS[order.length]?.[0] ?? [1, 2, 3, 4, 5];
  let midi = low - 1;
  const right = order.map((x, i) => {
    midi += mod(x.p - midi - 1) + 1;
    return { midi, note: toneNote(c.root, x.t), degree: x.t.degree, finger: fingers[i] };
  });
  const bass = c.bass ?? c.root;
  const lowBass = 36 + pc(bass);
  const bassDegree = c.tones.find(t => mod(pc(c.root) + t.semis) === pc(bass))?.degree ?? 0;
  const left: KeyNote[] = [{ midi: lowBass, note: bass, degree: bassDegree, finger: 5 }, { midi: lowBass + 12, note: bass, degree: bassDegree, finger: 1 }];
  return { inversion, left, right };
}
export const inversions = (c: Chord, size: VoicingSize = 'full'): KeyVoicing[] =>
  Array.from({ length: Math.min(4, rightHandTones(c, size).length) }, (_, inversion) => voicing(c, { inversion, size }));

/** Quanto a mão anda entre duas posições (soma dos menores movimentos nota a nota, nos dois sentidos). */
export function handTravel(a: KeyVoicing, b: KeyVoicing): number {
  const one = (x: KeyNote[], y: KeyNote[]): number => x.reduce((s, n) => s + Math.min(...y.map(m => Math.abs(m.midi - n.midi))), 0) / x.length;
  return one(a.right, b.right) + one(b.right, a.right);
}
/** Escolhe a inversão e a oitava de cada acorde para a mão andar o mínimo na música inteira (programação dinâmica). */
export function voiceLead(chords: Chord[], size: VoicingSize = 'full', fixed: (KeyHint | undefined)[] = []): KeyVoicing[] {
  if (!chords.length) return [];
  const options = chords.map((c, i) => {
    const f = fixed[i], sz = f?.size ?? size, list = f?.inversion === undefined ? inversions(c, sz) : [voicing(c, { inversion: f.inversion, size: sz })];
    return list.flatMap(v => [v, voicing(c, { inversion: v.inversion, size: sz, low: 52 })]);
  });
  const centre = (v: KeyVoicing): number => Math.abs(v.right.reduce((s, n) => s + n.midi, 0) / v.right.length - 63) * 0.15;
  let cost = options[0].map(v => centre(v) + v.inversion * 0.1);
  const back: number[][] = [];
  for (let i = 1; i < options.length; i++) {
    const from: number[] = [];
    cost = options[i].map((v, j) => {
      let best = Infinity;
      options[i - 1].forEach((p, k) => { const x = cost[k] + handTravel(p, v); if (x < best) { best = x; from[j] = k; } });
      return best + centre(v);
    });
    back.push(from);
  }
  let j = cost.indexOf(Math.min(...cost));
  const out = [options.at(-1)![j]];
  for (let i = back.length - 1; i >= 0; i--) { j = back[i][j]; out.unshift(options[i][j]); }
  return out;
}

// ---------------------------------------------------------------- o teclado de uma música
export interface ChordRef { section: number; line: number; chord: number }
export interface KeyPart { ref: ChordRef; original: string; label: string; chosen: boolean; voicing: KeyVoicing }

/**
 * Como o teclado toca a música inteira na vista pedida. Não altera `song`: `original` é sempre a cifra guardada e só
 * `label` e `voicing` mudam com o tom e a notação. Capotraste é ignorado, porque teclado toca o som real.
 */
export function keyboardPart(song: Song, view: View): KeyPart[] {
  const key = songKey(song), found: { ref: ChordRef; c: PlacedChord; chord: Chord }[] = [];
  song.sections.forEach((s, section) => s.lines.forEach((l, line) => l.chords.forEach((c, chord) => {
    const p = parseChord(c.name); if (p) found.push({ ref: { section, line, chord }, c, chord: transposeChord(p, view.semis, key, view.prefer) });
  })));
  const lead = voiceLead(found.map(f => f.chord), song.keyboard?.size, found.map(f => f.c.keys));
  return found.map((f, i) => ({ ref: f.ref, original: f.c.name, label: showChord(f.c.name, key, { ...view, capo: 0 }), chosen: !!f.c.keys, voicing: lead[i] }));
}
/** Guarda a escolha da pessoa num acorde, ou em todos os iguais. Devolve outra música; `null` volta ao automático. */
export function chooseKeys(song: Song, ref: ChordRef, hint: KeyHint | null, everywhere = false): Song {
  const next = structuredClone(song), name = next.sections[ref.section].lines[ref.line].chords[ref.chord].name;
  next.sections.forEach((s, i) => s.lines.forEach((l, j) => l.chords.forEach((c, k) => {
    if (everywhere ? c.name !== name : i !== ref.section || j !== ref.line || k !== ref.chord) return;
    if (hint) c.keys = { ...hint }; else delete c.keys;
  })));
  return next;
}
/** Inversão que já vem escrita na cifra pelo baixo: C = 0, C/E = 1, C/G = 2, C7/Bb = 3; `null` se o baixo não é do acorde. */
export function writtenInversion(c: Chord): number | null {
  if (!c.bass || pc(c.bass) === pc(c.root)) return 0;
  const tone = c.tones.find(t => mod(pc(c.root) + t.semis) === pc(c.bass!));
  return tone ? ({ 3: 1, 4: 1, 2: 1, 5: 2, 7: 3, 6: 3 } as Record<number, number>)[tone.degree] ?? null : null;
}
