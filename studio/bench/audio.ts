/**
 * node bench/audio.ts [cenários] — tom, acordes e mudança de tom em músicas sintéticas com gabarito.
 * É som sintético: serve para comparar versões e medir o efeito de cada estrago, não para prometer acerto em gravação real.
 */
import { analyze } from '../core/audio.ts';
import { CALIBRATION } from '../core/calibration.ts';
import type { Sample } from '../core/trust.ts';
import { chordPcs, mod, parseChord, parseKey, pc } from '../core/theory.ts';

interface Made { x: Float32Array; truth: { t0: number; t1: number; k: number; m: number; r: number; q: string }[] }
const g = globalThis as unknown as { window?: { BENCH?: { song(o: object): Made; setSeed(n: number): void } } };
g.window = {};
await import(new URL('../../testes/musicas-simuladas.js', import.meta.url).href);
const { song, setSeed } = g.window.BENCH!;
const SR = 44100;

export interface Scenario { name: string; opts?: object; cents?: number; snr?: number; clip?: number }
const SCENARIOS: Scenario[] = [
  { name: 'Banda completa (voz, teclado, baixo, bateria)' },
  { name: 'Voz + violão', opts: { guitar: 1, drums: 0 } },
  { name: 'Banda com acordes de 7ª', opts: { sev: 1 } },
  { name: 'Ensaio barulhento (10 dB)', snr: 10 },
  { name: 'Barulho muito forte (0 dB)', snr: 0 },
  { name: 'Afinação +30 cents', cents: 30 },
  { name: 'Afinação −35 cents', cents: -35 },
  { name: 'Som estourado (clipping)', clip: 2.5 },
  { name: 'Refrão sobe 1 tom', opts: { modAt: 24, modBy: 2 } },
  { name: 'Refrão sobe meio tom', opts: { modAt: 24, modBy: 1 } },
];
const MAJ = [['I', 'V', 'vi', 'IV'], ['vi', 'IV', 'I', 'V'], ['I', 'IV', 'V', 'IV'], ['ii', 'V', 'I', 'I'], ['I', 'iii', 'IV', 'V']], MIN = [['i', 'VI', 'III', 'VII'], ['i', 'iv', 'V', 'i'], ['i', 'VII', 'VI', 'VII']];

function spoil(x: Float32Array, s: Scenario): Float32Array {
  let y = x;
  if (s.cents) { const r = 2 ** (s.cents / 1200); y = new Float32Array(Math.floor(x.length / r)); for (let i = 0; i < y.length; i++) { const p = i * r, j = Math.floor(p); y[i] = x[j] + (p - j) * ((x[j + 1] ?? 0) - x[j]); } }
  if (s.snr !== undefined) {
    let e = 0; for (const v of y) e += v * v;
    const amp = Math.sqrt(e / y.length / 10 ** (s.snr / 10)); let a = 0, seed = 5; y = y.slice();
    const n = new Float32Array(y.length); let en = 0;
    for (let i = 0; i < y.length; i++) { seed = (seed * 16807) % 2147483647; a = 0.92 * a + (seed / 2147483647 - 0.5); n[i] = a; en += a * a; }      // ruído com mais grave que agudo, como salão cheio
    const k = amp / Math.sqrt(en / n.length); for (let i = 0; i < y.length; i++) y[i] += k * n[i];
  }
  if (s.clip) y = y.map(v => Math.max(-1, Math.min(1, v * s.clip!)));
  return y;
}
export function runScenario(s: Scenario) {
  const r = { n: 0, key: 0, relative: 0, other: 0, warned: 0, chord: 0, total: 0, mods: 0, falseMods: 0, border: [] as number[], ms: 0, samples: [] as Sample[] };
  setSeed(7);
  for (let k = 0; k < 12; k++) for (const m of [0, 1]) {
    const P = m ? MIN : MAJ, o = { k, m, prog: P[k % P.length], len: 32, ...s.opts } as { len: number; modAt?: number; modBy?: number };
    if (o.modAt) o.len = 48;
    const { x, truth } = song(o), y = spoil(x, s), t = performance.now(), a = analyze(y, SR); r.ms += performance.now() - t; r.n++;
    const stretch = 2 ** ((s.cents ?? 0) / 1200);
    const right = (key: string | null, T: { k: number; m: number }): string => { const q = key && parseKey(key); if (!q) return 'other'; const same = pc(q.tonic) === T.k; return same && (q.mode === 'minor') === !!T.m ? 'key' : (q.mode === 'minor') !== !!T.m && pc(q.tonic) === mod(T.k + (T.m ? 3 : 9)) ? 'relative' : 'other'; };
    const v = o.modAt ? right(a.keys[0]?.key ?? null, truth[0]) : right(a.key, truth[0]);
    r[v as 'key']++; r.samples.push({ confidence: o.modAt ? a.keys[0]?.confidence ?? 0 : a.confidence, right: v === 'key' });
    if (v !== 'key' && (a.relativeDoubt || a.status !== 'ok')) r.warned++;
    if (o.modAt) { if (a.keys.length === 2 && right(a.keys[1].key, truth.at(-1)!) !== 'other') { r.mods++; r.border.push(Math.abs(a.keys[1].from * stretch - o.modAt)); } } else if (a.keys.length > 1) r.falseMods++;
    for (let sec = 1; sec < o.len - 1; sec += 0.25) {
      const T = truth.find(q => sec >= q.t0 && sec < q.t1); if (!T || sec - T.t0 < 0.25 || T.t1 - sec < 0.25) continue;
      r.total++; const c = a.chords.find(q => sec / stretch >= q.from && sec / stretch < q.to), p = c && parseChord(c.name);
      if (p && pc(p.root) === T.r && chordPcs(p).includes(mod(T.r + 3)) === T.q.startsWith('m')) r.chord++;
    }
  }
  return r;
}
if (process.argv[1]?.endsWith('audio.ts')) {
  const only = process.argv[2]?.split(',').map(Number), p = (a: number, b: number): string => `${Math.round((100 * a) / b)}%`;
  for (const s of SCENARIOS.filter((_, i) => !only || only.includes(i))) {
    const r = runScenario(s), md = r.border.sort((a, b) => a - b)[r.border.length >> 1];
    console.log(`| ${s.name} | ${p(r.key, r.n)} | ${p(r.relative, r.n)} | ${p(r.other, r.n)} | ${r.n - r.key ? `${r.warned}/${r.n - r.key}` : '–'} | ${p(r.chord, r.total)} | ${r.border.length || (s.opts as { modAt?: number })?.modAt ? `${r.mods}/${r.n}, erro ${md?.toFixed(1)} s` : `${r.falseMods} falsas`} | ${Math.round(r.ms / r.n)} ms |`);
    const up = r.samples.filter(x => x.confidence >= CALIBRATION.key.likely), low = r.samples.filter(x => x.confidence < CALIBRATION.key.likely);
    console.log(`  acima do corte de tela: ${up.filter(x => x.right).length}/${up.length} certos; abaixo: ${low.filter(x => x.right).length}/${low.length}`);
  }
}
