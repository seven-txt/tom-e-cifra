/**
 * Violão/guitarra: em vez de um dicionário fixo, procura as posições tocáveis em qualquer afinação e
 * ordena por facilidade. Assim C7M(#11)/G ou uma afinação em Ré também têm desenho.
 */
import { isMinorKey, mod, pc, transposeChord, transposeKey, type Chord, type Key } from './theory.ts';

export interface Tuning { id: string; name: string; midi: number[] }          // da 6ª para a 1ª corda
export const TUNINGS: Tuning[] = [
  { id: 'std', name: 'Padrão (E A D G B E)', midi: [40, 45, 50, 55, 59, 64] },
  { id: 'half', name: 'Meio tom abaixo (Eb Ab Db Gb Bb Eb)', midi: [39, 44, 49, 54, 58, 63] },
  { id: 'dropD', name: 'Ré na 6ª (D A D G B E)', midi: [38, 45, 50, 55, 59, 64] },
];
export interface Shape {
  frets: (number | null)[];               // null = não toca, 0 = solta
  fingers: number[];                      // 0 = nenhum, 1 a 4
  barre: { fret: number; from: number; to: number } | null;
  cost: number;
}

/** Desenhos que todo violonista espera ver primeiro; o buscador completa com o resto. */
const FAMILIAR = new Set(['x32010', '320003', 'xx0232', 'x02220', '022100', 'x02210', '022000', 'xx0231', '133211', 'x24432',
  'x24442', '244222', '2x0232', 'x20003', '020100', 'x02020', 'xx0212', 'x21202', '320001', 'x32310', 'x02010', '022030', 'xx0211', 'x13331', 'x46654', '466444',
  'x35543', 'x68886', '133111', '355333', '244322', '466544', '242322', '131111', '353333', 'x35343', 'x24232', 'xx3210', 'x32030', 'x32000', '320002', 'x02120', 'xx0222', '330013', 'x02230', 'xx0233', '002200', '024100', 'x54550']);
export const shapeCode = (s: Shape): string => s.frets.map(f => f ?? 'x').join('');

function fingering(frets: (number | null)[]): { fingers: number[]; barre: Shape['barre'] } | null {
  const fretted = frets.map((f, i) => ({ f: f ?? 0, i })).filter(x => x.f > 0);
  const fingers = frets.map(() => 0);
  if (!fretted.length) return { fingers, barre: null };
  const min = Math.min(...fretted.map(x => x.f));
  const atMin = fretted.filter(x => x.f === min);
  const from = atMin[0].i, last = frets.findLastIndex(f => f !== null);
  // pestana só existe se nenhuma corda debaixo dela precisar soar solta
  const canBarre = atMin.length >= 2 && frets.slice(from).every(f => f === null || f >= min) && fretted.every(x => x.i >= from || x.f > min);
  const useBarre = canBarre && fretted.length > 4 || canBarre && frets.slice(from).every(f => f !== null) && last - from >= 4;
  const rest = useBarre ? fretted.filter(x => x.f > min) : fretted;
  if (rest.length > (useBarre ? 3 : 4)) return null;
  let next = useBarre ? 2 : 1;
  rest.sort((a, b) => a.f - b.f || a.i - b.i);
  rest.forEach((x, n) => {                                          // deixa dedo sobrando para casas puladas (ex.: 1-3-4)
    const skip = Math.min(x.f - min + 1, 4 - (rest.length - 1 - n));
    next = Math.max(next, useBarre || rest.length < 4 ? skip : 0);
    fingers[x.i] = next++;
  });
  if (useBarre) for (let i = from; i <= last; i++) if (frets[i] === min) fingers[i] = 1;
  return { fingers, barre: useBarre ? { fret: min, from, to: last } : null };
}

const cache = new Map<string, Shape[]>();
export function shapes(c: Chord, tuning: Tuning = TUNINGS[0], limit = 6): Shape[] {
  const rootPc = pc(c.root), bassPc = pc(c.bass ?? c.root);
  const pcs = new Set(c.tones.map(t => mod(rootPc + t.semis)));
  pcs.add(bassPc);
  const id = `${tuning.id}|${rootPc}|${bassPc}|${c.tones.map(t => t.semis)}`;
  const hit = cache.get(id);
  if (hit) return hit.slice(0, limit);
  // indispensáveis: 3ª/4ª, 7ª, tensões e 5ª alterada. A 5ª justa pode sair; a fundamental também, se houver tensão demais.
  const needed = c.tones.filter(t => t.degree !== 1 && !(t.degree === 5 && t.semis === 7 && c.tones.length > 3));
  const must = needed.slice(0, 1).concat(needed.slice(1).reverse()).slice(0, 4).map(t => mod(rootPc + t.semis));
  if (c.tones.length <= 4) must.push(rootPc);

  const best = new Map<string, Shape>();
  const strings = tuning.midi.length;
  for (let base = 1; base <= 10; base++) {
    const options = tuning.midi.map(open => {
      const o: (number | null)[] = [null];
      for (const f of [0, base, base + 1, base + 2, base + 3]) if (pcs.has(mod(open + f))) o.push(f);
      return o;
    });
    const frets: (number | null)[] = [];
    const walk = (i: number): void => {
      if (i === strings) { consider(frets); return; }
      for (const f of options[i]) { frets[i] = f; walk(i + 1); }
    };
    walk(0);
  }
  function consider(frets: (number | null)[]): void {
    const played = frets.flatMap((f, i) => (f === null ? [] : [i]));
    if (played.length < Math.min(4, c.tones.length + 1) || played.length < 3) return;
    const first = played[0], last = played.at(-1)!;
    if (mod(tuning.midi[first] + frets[first]!) !== bassPc) return;
    const sound = new Set(played.map(i => mod(tuning.midi[i] + frets[i]!)));
    if (must.some(p => !sound.has(p))) return;
    const code = frets.map(f => f ?? 'x').join(',');
    if (best.has(code)) return;
    const f = fingering(frets);
    if (!f) return;
    const pressed = frets.filter((x): x is number => !!x);
    const lo = pressed.length ? Math.min(...pressed) : 0, hi = pressed.length ? Math.max(...pressed) : 0;
    const inner = last - first + 1 - played.length;
    const muted = strings - played.length;
    const opens = frets.filter(x => x === 0).length;
    const fifthMissing = c.tones.some(t => t.degree === 5) && !sound.has(mod(rootPc + c.tones.find(t => t.degree === 5)!.semis));
    const cost = lo * 0.55 + (hi - lo) * 0.9 + new Set(f.fingers.filter(Boolean)).size * 0.35 + (f.barre ? 1.6 : 0)
      + inner * 1.8 + (muted - inner) * 0.55 + (fifthMissing ? 0.8 : 0) + (opens && lo > 4 ? 2 : 0)
      + (tuning.id !== 'dropD' && FAMILIAR.has(frets.map(x => x ?? 'x').join('')) ? -6 : 0);
    best.set(code, { frets: [...frets], ...f, cost });
  }
  const sorted = [...best.values()].sort((a, b) => a.cost - b.cost);
  // variedade: no máximo duas opções por região do braço
  const picked: Shape[] = [], region = new Map<number, number>();
  for (const s of sorted) {
    const pressed = s.frets.filter((x): x is number => !!x);
    const r = Math.floor((pressed.length ? Math.min(...pressed) : 0) / 2);
    if ((region.get(r) ?? 0) >= 2) continue;
    region.set(r, (region.get(r) ?? 0) + 1);
    picked.push(s);
    if (picked.length === 8) break;
  }
  cache.set(id, picked);
  return picked.slice(0, limit);
}

export interface Setup { capo: number; tuning: Tuning; shapeKey: Key; difficulty: number; barres: number }
/**
 * Onde pôr o capotraste (ou se vale afinar meio tom abaixo) para tocar no tom pedido com os desenhos mais fáceis.
 * O som continua o mesmo; muda só a "forma" que a mão faz.
 */
export function suggestSetups(chords: Chord[], key: Key, maxCapo = 7): Setup[] {
  const count = new Map<string, { c: Chord; n: number }>();
  for (const c of chords) {
    const k = `${pc(c.root)}|${c.suffix}|${c.bass ? pc(c.bass) : ''}`;
    const e = count.get(k);
    if (e) e.n++; else count.set(k, { c, n: 1 });
  }
  const list = [...count.values()], total = chords.length || 1;
  const rate = (shift: number, tuning: Tuning, capo: number, penalty: number): Setup => {
    let d = 0, barres = 0;
    for (const { c, n } of list) {
      const s = shapes(transposeChord(c, shift, key), TUNINGS[0], 1)[0];
      d += (s ? Math.max(0, s.cost + 6) : 14) * n / total;
      if (s?.barre) barres += n;
    }
    return { capo, tuning, shapeKey: transposeKey(key, shift), difficulty: d + penalty, barres: barres / total };
  };
  const out: Setup[] = [];
  for (let capo = 0; capo <= maxCapo; capo++) out.push(rate(-capo, TUNINGS[0], capo, capo * 0.12));
  out.push(rate(1, TUNINGS[1], 0, 1));                              // reafinar dá mais trabalho que pôr capo
  return out.sort((a, b) => a.difficulty - b.difficulty);
}
/** Ré na 6ª corda compensa quando o tom é Ré e o acorde de Ré aparece muito. */
export function dropDHelps(chords: Chord[], key: Key): boolean {
  const d = chords.filter(c => pc(c.root) === 2 && !c.bass).length;
  return pc(key.tonic) === 2 && chords.length > 0 && d / chords.length >= (isMinorKey(key) ? 0.25 : 0.3);
}
