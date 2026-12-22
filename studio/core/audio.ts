/**
 * Análise de áudio local, sem internet: afinação, tom (com mudança no meio), acordes e o quanto confiar.
 * Serve para gravação e arquivo. O modo ao vivo continua no motor de fluxo contínuo do aovivo.html.
 *
 * O que NÃO dá para prometer, e por isso aparece no resultado em vez de ficar escondido:
 *  - relativos (C e Am) têm as mesmas notas: devolvemos os dois com a margem entre eles;
 *  - música de 2 acordes, modal ou instrumento de percussão sozinho não definem tom;
 *  - guitarra 50 cents fora fica exatamente entre dois semitons: a afinação sai marcada como ambígua.
 */
import { harmonicField, isDiatonic, keyFor, keyName, mod, parseChord, pc, transposeChord, chordName, type Chord, type Key, type Mode } from './theory.ts';

export interface ChordSpan { from: number; to: number; name: string }
export interface KeySpan { from: number; to: number; key: string; confidence: number }
export interface Analysis {
  duration: number;
  status: 'ok' | 'uncertain' | 'no-harmony';        // no-harmony = silêncio, fala ou só bateria
  key: string | null; confidence: number;
  alternatives: { key: string; confidence: number }[];
  relativeDoubt: boolean;                           // dúvida só entre maior e menor relativo (as notas são as mesmas)
  tuning: { cents: number; a4: number; ambiguous: boolean };
  keys: KeySpan[];                                  // mais de um item = a música mudou de tom
  chords: ChordSpan[];
  loop: string[];                                   // progressão que se repete
  quality: { level: number; clipping: number; tonal: number };
  warnings: string[];
}

const FS = 11025, N = 4096, HOP = 1024, SEC = HOP / FS;

// ---------------------------------------------------------------- sinal
/** Reamostra com média móvel (anti-aliasing suficiente: só usamos até 2 kHz). */
export function resample(x: Float32Array, sr: number): Float32Array {
  if (sr === FS) return x;
  const k = sr / FS, out = new Float32Array(Math.floor(x.length / k)), acc = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) acc[i + 1] = acc[i] + x[i];
  const at = (p: number): number => { const i = Math.max(0, Math.min(x.length - 1, Math.floor(p))); return acc[i] + (Math.min(p, x.length) - i) * x[i]; };
  for (let i = 0; i < out.length; i++) out[i] = k > 1 ? (at((i + 1) * k) - at(i * k)) / k : x[Math.round(i * k)] ?? 0;
  return out;
}
const WIN = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
const COS = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / N)), SIN = Float64Array.from({ length: N / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / N));
const REV = Uint16Array.from({ length: N }, (_, i) => { let r = 0; for (let b = 0; b < 12; b++) r |= ((i >> b) & 1) << (11 - b); return r; });
const re = new Float64Array(N), im = new Float64Array(N);
function spectrum(x: Float32Array, start: number, out: Float32Array): void {
  for (let i = 0; i < N; i++) { re[REV[i]] = (x[start + i] ?? 0) * WIN[i]; im[REV[i]] = 0; }
  for (let s = 2; s <= N; s <<= 1) {
    const h = s >> 1, st = N / s;
    for (let i = 0; i < N; i += s) for (let j = 0; j < h; j++) {
      const c = COS[j * st], d = SIN[j * st], a = i + j, b = a + h, tr = re[b] * c - im[b] * d, ti = re[b] * d + im[b] * c;
      re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.hypot(re[i], im[i]);
}
interface Peak { midi: number; mag: number }          // midi fracionário, na referência 440
interface Frame { peaks: Peak[]; energy: number; tonal: number }

function frames(x: Float32Array): Frame[] {
  const bins = Math.floor((2100 * N) / FS), n = Math.max(0, Math.floor((x.length - N) / HOP) + 1), mags: Float32Array[] = [];
  for (let f = 0; f < n; f++) { const m = new Float32Array(bins + 2); spectrum(x, f * HOP, m); mags.push(m); }
  return mags.map((m, f) => {
    // só fica o que dura: mediana com os quadros vizinhos apaga batida de bateria, que é instantânea
    const a = mags[Math.max(0, f - 2)], b = mags[Math.min(n - 1, f + 2)], p = mags[Math.max(0, f - 1)], q = mags[Math.min(n - 1, f + 1)];
    let energy = 0, top = 0, sum = 0;
    const held = new Float32Array(m.length);
    for (let i = 14; i < m.length; i++) {
      const v = [a[i], b[i], p[i], q[i], m[i]].sort((s, t) => s - t)[2];
      held[i] = v; energy += m[i] * m[i]; sum += v; if (v > top) top = v;
    }
    const peaks: Peak[] = [], mean = sum / m.length;
    let inPeaks = 0;
    for (let i = 15; i < m.length - 1; i++) {
      const v = held[i];
      if (v < top * 0.025 || v < 1.6 * mean || v <= held[i - 1] || v < held[i + 1]) continue;
      const l = Math.log(held[i - 1] + 1e-9), c = Math.log(v), r = Math.log(held[i + 1] + 1e-9), off = (0.5 * (l - r)) / (l - 2 * c + r || 1e-9);
      peaks.push({ midi: 69 + 12 * Math.log2(((i + Math.max(-0.5, Math.min(0.5, off))) * FS) / N / 440), mag: v });
      inPeaks += held[i - 1] + v + held[i + 1];
    }
    return { peaks, energy: Math.sqrt(energy / m.length), tonal: sum ? inPeaks / sum : 0 };
  });
}

/** Desvio médio dos picos em relação ao semitom, pela média circular (−50 e +50 cents são vizinhos). */
export function estimateTuning(fs: { peaks: Peak[] }[]): { cents: number; strength: number } {
  let s = 0, c = 0, n = 0;
  for (const f of fs) for (const p of f.peaks) {
    if (p.midi < 45 || p.midi > 88) continue;                   // grave demais: um bin já é mais largo que o desvio
    const w = Math.sqrt(p.mag), a = 2 * Math.PI * (p.midi - Math.round(p.midi));
    s += w * Math.sin(a); c += w * Math.cos(a); n += w;
  }
  return { cents: (Math.atan2(s, c) / (2 * Math.PI)) * 100, strength: n ? Math.hypot(s, c) / n : 0 };
}

function chroma(f: Frame, shift: number): { all: Float32Array; bass: Float32Array } {
  const all = new Float32Array(12), bass = new Float32Array(12);
  for (const p of f.peaks) {
    const m = p.midi - shift, k = Math.round(m), near = 1 - Math.min(1, Math.abs(m - k) * 1.6), w = Math.sqrt(p.mag) * near;
    if (m > 48) {
      all[mod(k)] += w;
      // o G4 pode ser só o 3º harmônico de um C3 (e o E, o 5º): parte do peso volta para a fundamental
      all[mod(k - 19)] += 0.12 * w; all[mod(k - 28)] += 0.06 * w;
    }
    if (m < 57) bass[mod(k)] += w * Math.min(1, (57 - m) / 12);
  }
  for (const v of [all, bass]) { let n = 0; for (const q of v) n += q * q; n = Math.sqrt(n) || 1; for (let i = 0; i < 12; i++) v[i] /= n; }
  return { all, bass };
}

// ---------------------------------------------------------------- acordes (Viterbi)
const KINDS: [string, number[], number][] = [['', [0, 4, 7], 0], ['m', [0, 3, 7], 0], ['7', [0, 4, 7, 10], 0.045], ['m7', [0, 3, 7, 10], 0.045], ['7M', [0, 4, 7, 11], 0.05], ['4', [0, 5, 7], 0.07], ['°', [0, 3, 6], 0.08]];
interface State { root: number; kind: number; t: Float32Array }
const STATES: State[] = [];
for (let root = 0; root < 12; root++) KINDS.forEach(([, iv], kind) => {
  const t = new Float32Array(12); iv.forEach((i, j) => (t[mod(root + i)] = j === 0 ? 1.1 : j === 3 ? 0.75 : 1));
  const n = Math.hypot(...t); STATES.push({ root, kind, t: t.map(v => v / n) });
});
const toChord = (s: State): Chord => parseChord(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][s.root] + KINDS[s.kind][0])!;
const CHORDS = STATES.map(toChord);

/** Caminho mais provável: trocar de acorde custa caro, então ruído de um quadro não vira acorde. */
function decode(ch: { all: Float32Array; bass: Float32Array }[], voiced: boolean[], bias: ((frame: number, state: number) => number) | null): number[] {
  const S = STATES.length + 1, SWITCH = 0.9, back: Uint8Array[] = [];          // último estado = sem acorde
  let cost = new Float64Array(S);
  ch.forEach((c, f) => {
    let bi = 0; for (let s = 1; s < S; s++) if (cost[s] < cost[bi]) bi = s;
    const next = new Float64Array(S), from = new Uint8Array(S);
    for (let s = 0; s < S; s++) {
      let e = voiced[f] ? 0.62 : 0.1;
      if (s < STATES.length) {
        const st = STATES[s]; let d = 0; for (let i = 0; i < 12; i++) d += st.t[i] * c.all[i];
        e = 1 - d + KINDS[st.kind][2] - 0.16 * c.bass[st.root] - (bias?.(f, s) ?? 0) + (voiced[f] ? 0 : 0.5);
      }
      const stay = cost[s], jump = cost[bi] + SWITCH;
      next[s] = Math.min(stay, jump) + e; from[s] = stay <= jump ? s : bi;
    }
    cost = next; back.push(from);
  });
  let s = cost.indexOf(Math.min(...cost));
  const path = new Array<number>(ch.length);
  for (let f = ch.length - 1; f >= 0; f--) { path[f] = s; s = back[f][s]; }
  return path;
}

// ---------------------------------------------------------------- tom
const PROFILE: Record<Mode, number[]> = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
};
const KEYS: { tonic: number; mode: Mode; key: Key }[] = Array.from({ length: 24 }, (_, i) => ({ tonic: i >> 1, mode: i & 1 ? 'minor' : 'major', key: keyFor(i >> 1, i & 1 ? 'minor' : 'major') }));
const FITS = KEYS.map(k => CHORDS.map(c => isDiatonic(c, k.key))), TONIC = KEYS.map(k => STATES.map(s => s.root === k.tonic && (k.mode === 'minor' ? s.kind === 1 || s.kind === 3 : s.kind === 0 || s.kind === 4)));
function correlate(p: Float32Array, k: number): number {
  const q = PROFILE[KEYS[k].mode], t = KEYS[k].tonic, mp = p.reduce((a, b) => a + b, 0) / 12, mq = q.reduce((a, b) => a + b, 0) / 12;
  let n = 0, a = 0, b = 0;
  for (let i = 0; i < 12; i++) { const u = p[i] - mp, v = q[mod(i - t)] - mq; n += u * v; a += u * u; b += v * v; }
  return n / Math.sqrt(a * b + 1e-12);
}
interface Seg { from: number; to: number; s: number }              // em quadros
/** Nota de cada tom num trecho: perfil das notas + acordes que cabem + repouso na tônica + cadência V→I. */
function keyScores(ch: { all: Float32Array }[], segs: Seg[], from: number, to: number): number[] {
  const prof = new Float32Array(12);
  for (let f = from; f < to; f++) for (let i = 0; i < 12; i++) prof[i] += ch[f].all[i];
  const inside = segs.map(g => ({ ...g, from: Math.max(g.from, from), to: Math.min(g.to, to) })).filter(g => g.to > g.from && g.s < STATES.length);
  const total = inside.reduce((a, g) => a + g.to - g.from, 0) || 1;
  return KEYS.map((K, k) => {
    let fit = 0, tonic = 0, cadence = 0;
    inside.forEach((g, i) => {
      const d = (g.to - g.from) / total; if (FITS[k][g.s]) fit += d;
      if (!TONIC[k][g.s]) return;
      tonic += 1 / inside.length;
      const p = inside[i - 1]; if (p) { const r = STATES[p.s]; if (r.root === mod(K.tonic + 7) && [0, 2, 5].includes(r.kind)) cadence += 1 / inside.length; }
    });
    const ends = inside.length ? (TONIC[k][inside[0].s] ? 0.12 : 0) + (TONIC[k][inside.at(-1)!.s] ? 0.12 : 0) : 0;
    return 0.9 * correlate(prof, k) + 1.4 * fit + 0.35 * tonic + 0.6 * cadence + ends;
  });
}
/** Divide a música em trechos de um tom só. Mudar de tom custa, então um acorde emprestado não vira modulação. */
function keyPath(ch: { all: Float32Array }[], segs: Seg[]): { from: number; to: number; k: number }[] {
  const step = Math.round(1 / SEC), half = Math.round(5 / SEC), n = ch.length, points: number[] = [];
  for (let f = 0; f < n; f += step) points.push(f);
  const sc = points.map(f => keyScores(ch, segs, Math.max(0, f - half), Math.min(n, f + half)));
  const back: number[][] = [];
  let cost = sc[0].map(v => -v);
  for (let i = 1; i < sc.length; i++) {
    let bi = 0; cost.forEach((v, k) => { if (v < cost[bi]) bi = k; });
    const from: number[] = [];
    cost = cost.map((c, k) => {
      const relative = KEYS[bi].mode !== KEYS[k].mode && KEYS[k].tonic === mod(KEYS[bi].tonic + (KEYS[bi].mode === 'major' ? 9 : 3));
      const jump = cost[bi] + (relative ? 9 : 4.5); from[k] = c <= jump ? k : bi; return Math.min(c, jump) - sc[i][k];
    });
    back.push(from);
  }
  let k = cost.indexOf(Math.min(...cost));
  const path = [k];
  for (let i = back.length - 1; i >= 0; i--) { k = back[i][k]; path.unshift(k); }
  const out: { from: number; to: number; k: number }[] = [];
  path.forEach((q, i) => { const l = out.at(-1); if (l && l.k === q) l.to = Math.min(n, points[i] + step); else out.push({ from: points[i], to: Math.min(n, points[i] + step), k: q }); });
  // a janela tem 10 s, então a borda fica borrada: ajusta para a troca de acorde que melhor separa os dois tons
  for (let i = 1; i < out.length; i++) {
    const A = out[i - 1], B = out[i];
    let best = B.from, bv = -Infinity;
    for (const g of segs) {
      if (g.from < B.from - half || g.from > B.from + half || g.from <= A.from || g.from >= B.to) continue;
      let v = 0;
      for (const q of segs) if (q.s < STATES.length && q.to > B.from - 2 * half && q.from < B.from + 2 * half) v += (q.to - q.from) * (Number(FITS[q.from < g.from ? A.k : B.k][q.s]) - Number(FITS[q.from < g.from ? B.k : A.k][q.s]));
      if (v > bv) { bv = v; best = g.from; }
    }
    A.to = B.from = best;
  }
  return out;
}

const segments = (path: number[]): Seg[] => {
  const out: Seg[] = [];
  path.forEach((s, f) => { const l = out.at(-1); if (l && l.s === s) l.to = f + 1; else out.push({ from: f, to: f + 1, s }); });
  return out;
};

/** Menor sequência de 2 a 8 acordes que explica a maior parte da música. */
export function findLoop(names: string[]): string[] {
  const seq = names.filter((n, i) => n !== names[i - 1]);
  let best: string[] = [], bs = 0.6;
  for (let len = 2; len <= 8 && len * 2 <= seq.length; len++) for (let o = 0; o < len; o++) {
    const L = seq.slice(o, o + len); if (new Set(L).size < 2) continue;
    let hit = 0; for (let i = o; i < seq.length; i++) if (seq[i] === L[(i - o) % len]) hit++;
    const s = hit / seq.length - len * 0.01; if (s > bs) { bs = s; best = L; }
  }
  return best;
}

export function analyze(input: Float32Array, sampleRate: number): Analysis {
  let peak = 0, clip = 0, sum = 0;
  for (const v of input) { const a = Math.abs(v); if (a > peak) peak = a; if (a > 0.985) clip++; sum += v * v; }
  const level = Math.sqrt(sum / Math.max(1, input.length)), clipping = clip / Math.max(1, input.length), duration = input.length / sampleRate;
  const none = (warnings: string[], tonal = 0): Analysis => ({ duration, status: 'no-harmony', key: null, confidence: 0, alternatives: [], relativeDoubt: false, tuning: { cents: 0, a4: 440, ambiguous: false }, keys: [], chords: [], loop: [], quality: { level, clipping, tonal }, warnings });
  if (duration < 3) return none(['Áudio curto demais: grave pelo menos 10 segundos.']);
  if (level < 1e-4) return none(['Não chegou som: confira o microfone.']);

  const x = resample(input, sampleRate), fs = frames(x);
  const loud = [...fs.map(f => f.energy)].sort((a, b) => a - b)[Math.floor(fs.length * 0.9)];
  const voiced = fs.map(f => f.energy > 0.06 * loud && f.peaks.length >= 3 && f.tonal > 0.12);
  const heard = fs.filter((_, i) => voiced[i]), tonal = heard.reduce((a, f) => a + f.tonal, 0) / Math.max(1, heard.length);
  const tune = estimateTuning(heard), ch = fs.map(f => chroma(f, tune.cents / 100));
  // média de 3 quadros: ~0,3 s, mais curto que qualquer acorde de verdade
  const smooth = ch.map((_, f) => {
    const all = new Float32Array(12), bass = new Float32Array(12);
    for (let g = Math.max(0, f - 1); g <= Math.min(ch.length - 1, f + 1); g++) for (let i = 0; i < 12; i++) { all[i] += ch[g].all[i] / 3; bass[i] += ch[g].bass[i] / 3; }
    return { all, bass };
  });
  if (heard.length < 0.15 * fs.length || tune.strength < 0.08) return none(['Não achei notas afinadas: parece fala, barulho ou só bateria.'], tonal);

  // 1ª rodada sem saber o tom; 2ª usando o tom como contexto
  let segs = segments(decode(smooth, voiced, null)), path = keyPath(smooth, segs);
  const keyAt = (f: number): number => (path.find(p => f < p.to) ?? path.at(-1)!).k;
  segs = segments(decode(smooth, voiced, (f, s) => (FITS[keyAt(f)][s] ? 0.05 : 0)));
  path = keyPath(smooth, segs);

  const judge = (from: number, to: number): { k: number; p: number }[] => {
    const v = keyScores(smooth, segs, from, to), m = Math.max(...v), e = v.map(q => Math.exp((q - m) * 7)), z = e.reduce((a, b) => a + b, 0);
    return e.map((q, k) => ({ k, p: q / z })).sort((a, b) => b.p - a.p);
  };
  // o caminho acha AS FRONTEIRAS; o tom de cada trecho é decidido de novo ouvindo o trecho inteiro
  path = path.map(p => ({ ...p, k: judge(p.from, p.to)[0].k })).reduce<typeof path>((a, p) => { const l = a.at(-1); if (l && l.k === p.k) l.to = p.to; else a.push(p); return a; }, []);
  const fitOf = (p: { from: number; to: number; k: number }): number => {            // quanto do tempo o acorde ouvido cabe no tom
    let n = 0, ok = 0;
    for (const g of segs) { const d = Math.min(g.to, p.to) - Math.max(g.from, p.from); if (d > 0 && g.s < STATES.length) { n += d; if (FITS[p.k][g.s]) ok += d; } }
    return n ? ok / n : 0;
  };
  const main = path.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a)), rank = judge(main.from, main.to);
  const chosen = rank.find(r => r.k === main.k)!, others = rank.filter(r => r.k !== main.k);
  const relativeOf = (k: number): number => KEYS.findIndex(q => q.mode !== KEYS[k].mode && q.tonic === mod(KEYS[k].tonic + (KEYS[k].mode === 'major' ? 9 : 3)));
  const second = others[0] as (typeof others)[number] | undefined, relativeDoubt = !!second && second.k === relativeOf(main.k) && second.p > 0.2;
  const chords = segs.filter(g => g.s < STATES.length && g.to - g.from >= 4).map(g => ({
    from: g.from * SEC, to: g.to * SEC + (N - HOP) / FS / 2, name: chordName(transposeChord(CHORDS[g.s], 12, KEYS[keyAt(g.from)].key, 'auto') as Chord),
  })).map(c => ({ ...c, name: spell(c.name, KEYS[keyAt(Math.round(c.from / SEC))].key) }));

  const ambiguous = Math.abs(tune.cents) > 40, warnings: string[] = [];
  if (ambiguous) warnings.push(`Afinação no meio do caminho entre dois semitons (${Math.round(tune.cents)} cents): o tom pode estar meio tom acima ou abaixo.`);
  else if (Math.abs(tune.cents) > 12) warnings.push(`Instrumento ${Math.abs(Math.round(tune.cents))} cents ${tune.cents > 0 ? 'acima' : 'abaixo'} de 440 Hz (já compensado).`);
  if (clipping > 0.002) warnings.push('O som estourou: afaste o microfone da caixa.');
  if (tonal < 0.25) warnings.push('Muito barulho em volta: a certeza cai.');
  if (relativeDoubt) warnings.push(`${keyName(KEYS[main.k].key)} e ${keyName(KEYS[second.k].key)} usam as mesmas notas: confirme pelo acorde em que a música descansa.`);
  if (path.length > 1) warnings.push('A música muda de tom.');
  const names = new Set(chords.map(c => c.name)).size, fit = fitOf(main), confidence = chosen.p * Math.min(1, tonal / 0.25) * Math.min(1, fit / 0.8) * (duration < 10 ? 0.7 : 1) * (names < 3 ? 0.6 : 1) * (ambiguous ? 0.6 : 1);
  if (fit < 0.65) warnings.push('Muitos acordes ouvidos não cabem no tom: trate como palpite.');
  if (names < 3) warnings.push('Poucos acordes diferentes: ouça mais um trecho para ter certeza.');
  return {
    duration, status: confidence >= 0.5 || (relativeDoubt && confidence >= 0.3) ? 'ok' : 'uncertain', key: keyName(KEYS[main.k].key), confidence,
    alternatives: others.slice(0, 3).map(r => ({ key: keyName(KEYS[r.k].key), confidence: r.p })), relativeDoubt,
    tuning: { cents: Math.round(tune.cents), a4: 440 * 2 ** (tune.cents / 1200), ambiguous },
    keys: path.map(p => ({ from: p.from * SEC, to: p.to * SEC, key: keyName(KEYS[p.k].key), confidence: judge(p.from, p.to).find(r => r.k === p.k)!.p * Math.min(1, fitOf(p) / 0.8) })),
    chords, loop: findLoop(chords.map(c => c.name)), quality: { level, clipping, tonal }, warnings,
  };
}
/** Acordes vêm do detector como número; a grafia sai do campo do tom. */
function spell(name: string, key: Key): string {
  const c = parseChord(name)!, hit = harmonicField(key).find(d => pc(d.triad.root) === pc(c.root));
  return hit ? chordName({ ...c, root: hit.triad.root }) : chordName(transposeChord(c, 0, key, 'auto'));
}

// ---------------------------------------------------------------- parecida com qual música da biblioteca?
/** Assinatura independente de tom: frequência dos graus e das passagens de um grau para outro. */
export function progressionSignature(chords: Chord[], key: Key): Map<string, number> {
  const m = new Map<string, number>(), d = chords.map(c => `${mod(pc(c.root) - pc(key.tonic))}${c.tones.some(t => t.degree === 3 && t.semis === 3) ? 'm' : ''}`);
  const add = (k: string, w: number): void => { m.set(k, (m.get(k) ?? 0) + w); };
  d.forEach((x, i) => { if (x === d[i - 1]) return; add(x, 1); if (i) add(`${d[i - 1]}>${x}`, 1.5); if (i > 1) add(`${d[i - 2]}>${d[i - 1]}>${x}`, 1.5); });
  return m;
}
export function similar(a: Map<string, number>, b: Map<string, number>): number {
  let n = 0, x = 0, y = 0;
  for (const [k, v] of a) { n += v * (b.get(k) ?? 0); x += v * v; }
  for (const v of b.values()) y += v * v;
  return n / Math.sqrt(x * y || 1);
}
