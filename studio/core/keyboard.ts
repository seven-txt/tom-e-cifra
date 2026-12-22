/** Teclado: aberturas (voicings) com inversão, mão esquerda/direita, dedos e condução de vozes entre acordes. */
import { mod, pc, toneNote, type Chord, type Note, type Tone } from './theory.ts';

export interface KeyNote { midi: number; note: Note; degree: number; finger: number }
export interface KeyVoicing { inversion: number; left: KeyNote[]; right: KeyNote[] }
export interface VoicingOptions { inversion?: number; size?: 'triad' | 'tetrad' | 'full'; low?: number }

/** Notas da mão direita: tríade, tétrade ou tudo. Com 5 ou mais sons, a fundamental fica só na mão esquerda. */
function rightHandTones(c: Chord, size: 'triad' | 'tetrad' | 'full'): Tone[] {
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
export const inversions = (c: Chord, size: VoicingOptions['size'] = 'full'): KeyVoicing[] =>
  Array.from({ length: Math.min(4, rightHandTones(c, size).length) }, (_, inversion) => voicing(c, { inversion, size }));

/** Quanto a mão anda entre duas posições (soma dos menores movimentos nota a nota, nos dois sentidos). */
export function handTravel(a: KeyVoicing, b: KeyVoicing): number {
  const one = (x: KeyNote[], y: KeyNote[]): number => x.reduce((s, n) => s + Math.min(...y.map(m => Math.abs(m.midi - n.midi))), 0) / x.length;
  return one(a.right, b.right) + one(b.right, a.right);
}
/** Escolhe a inversão e a oitava de cada acorde para a mão andar o mínimo na música inteira (programação dinâmica). */
export function voiceLead(chords: Chord[], size: VoicingOptions['size'] = 'full'): KeyVoicing[] {
  if (!chords.length) return [];
  const options = chords.map(c => inversions(c, size).flatMap(v => [v, voicing(c, { inversion: v.inversion, size, low: 52 })]));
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
