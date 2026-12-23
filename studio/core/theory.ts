/**
 * Teoria: notas com grafia, tons, leitura de acordes e transposição.
 *
 * Ideia central: uma nota é (letra, acidente), nunca só um número de 0 a 11. Transpor é somar um
 * INTERVALO (passos de letra + semitons), e o intervalo sai da distância entre a tônica de origem e a
 * de destino. Por isso D/F# em Ré vira Eb/G em Mib (e não D#/G): a grafia certa é consequência, não remendo.
 */

export interface Note { step: number; alt: number }          // step 0..6 = C..B; alt: -1 bemol, +1 sustenido
export type Mode = 'major' | 'minor';
export interface Key { tonic: Note; mode: Mode }
export interface Tone { degree: number; semis: number }      // 3ª menor = {3,3}; 9ª = {9,14}; #11 = {11,18}
export interface Chord { root: Note; suffix: string; bass: Note | null; tones: Tone[] }
export type Accidental = 'auto' | 'sharp' | 'flat';
export type Notation = 'letters' | 'latin';

const LETTERS = 'CDEFGAB';
const LATIN = ['Dó', 'Ré', 'Mi', 'Fá', 'Sol', 'Lá', 'Si'];
const STEP_SEMIS = [0, 2, 4, 5, 7, 9, 11];
export const mod = (x: number, n = 12): number => ((x % n) + n) % n;
export const pc = (n: Note): number => mod(STEP_SEMIS[n.step] + n.alt);
export const isMinorKey = (k: Key): boolean => k.mode === 'minor';

const accidental = (alt: number): string => (alt >= 0 ? '#'.repeat(alt) : 'b'.repeat(-alt));
export function noteName(n: Note, notation: Notation = 'letters'): string {
  return (notation === 'latin' ? LATIN[n.step] : LETTERS[n.step]) + accidental(n.alt);
}

const LATIN_IN: [RegExp, number][] = [
  [/^d[oó]/i, 0], [/^r[eé]/i, 1], [/^mi/i, 2], [/^f[aá]/i, 3], [/^sol/i, 4], [/^l[aá]/i, 5], [/^si/i, 6],
];
/** Lê uma nota no começo do texto. Devolve a nota e quantos caracteres ela ocupou. */
export function readNote(s: string, notation: Notation = 'letters'): { note: Note; len: number } | null {
  let step = -1, len = 0;
  if (notation === 'latin') {
    for (const [re, st] of LATIN_IN) { const m = re.exec(s); if (m) { step = st; len = m[0].length; break; } }
  } else if (/^[A-G]/.test(s)) { step = LETTERS.indexOf(s[0]); len = 1; }
  if (step < 0) return null;
  let alt = 0;
  const a = /^(##|#|♯|bb|b|♭)/.exec(s.slice(len));
  if (a) { alt = a[0] === '♯' ? 1 : a[0] === '♭' ? -1 : a[0][0] === '#' ? a[0].length : -a[0].length; len += a[0].length; }
  return { note: { step, alt }, len };
}
export function note(s: string): Note {
  const r = readNote(s);
  if (!r || r.len !== s.length) throw new Error(`nota inválida: ${s}`);
  return r.note;
}

/** Soma um intervalo (passos de letra, semitons). Se sobrar dobrado sustenido/bemol, usa a enarmônica simples. */
export function addInterval(n: Note, steps: number, semis: number): Note {
  const step = mod(n.step + steps, 7);
  const target = mod(pc(n) + semis);
  const alt = mod(target - STEP_SEMIS[step] + 6) - 6;
  return Math.abs(alt) <= 1 ? { step, alt } : simplest(target, alt > 0);
}
function simplest(p: number, sharp: boolean): Note {
  const natural = STEP_SEMIS.indexOf(p);
  if (natural >= 0) return { step: natural, alt: 0 };
  return sharp ? { step: STEP_SEMIS.indexOf(p - 1), alt: 1 } : { step: STEP_SEMIS.indexOf(p + 1), alt: -1 };
}
/** E#, B#, Cb e Fb estão certos no papel, mas ninguém lê isso rápido no palco. */
function readable(n: Note): Note { return n.alt !== 0 && STEP_SEMIS.includes(pc(n)) ? simplest(pc(n), true) : n; }

// ---------------------------------------------------------------- tons
/** Posição no ciclo das quintas: positivo = sustenidos na armadura, negativo = bemóis. */
export function keySignature(k: Key): number {
  const fifths = [0, 2, 4, -1, 1, 3, 5][k.tonic.step] + 7 * k.tonic.alt;
  return fifths - (k.mode === 'minor' ? 3 : 0);
}
/** Escolhe a grafia da tônica. Em empate (F#/Gb, D#m/Ebm) segue os acidentes da música de origem. */
export function keyFor(tonicPc: number, mode: Mode, prefer: Accidental = 'auto', source?: Key): Key {
  const cands: Key[] = [];
  for (let step = 0; step < 7; step++) for (const alt of [-1, 0, 1]) {
    const k: Key = { tonic: { step, alt }, mode };
    if (pc(k.tonic) === mod(tonicPc) && Math.abs(keySignature(k)) <= 7) cands.push(k);
  }
  const wants = prefer === 'sharp' ? 1 : prefer === 'flat' ? -1 : 0;
  const src = source ? Math.sign(keySignature(source)) : 0;
  const cost = (k: Key): number => {
    const sig = keySignature(k), side = Math.sign(sig);
    if (wants) return (side === -wants ? 100 : 0) + Math.abs(sig);
    return Math.abs(sig) + (src && side === -src ? 0.5 : 0) + (side < 0 ? 0.1 : 0);
  };
  return cands.sort((a, b) => cost(a) - cost(b))[0];
}
export function parseKey(s: string): Key | null {
  const r = readNote(s.trim());
  if (!r) return null;
  const rest = s.trim().slice(r.len).trim();
  if (rest === '' || /^(maior|major|maj)$/i.test(rest)) return { tonic: r.note, mode: 'major' };
  if (rest === 'm' || /^(menor|minor|min)$/i.test(rest)) return { tonic: r.note, mode: 'minor' };
  return null;
}
export const keyName = (k: Key, n: Notation = 'letters'): string => noteName(k.tonic, n) + (k.mode === 'minor' ? 'm' : '');
export const transposeKey = (k: Key, semis: number, prefer: Accidental = 'auto'): Key =>
  mod(semis) === 0 && prefer === 'auto' ? k : keyFor(pc(k.tonic) + semis, k.mode, prefer, k);

// ---------------------------------------------------------------- acordes
const T = (degree: number, semis: number): Tone => ({ degree, semis });
const NATURAL: Record<number, number> = { 2: 14, 4: 5, 5: 7, 6: 9, 7: 10, 9: 14, 11: 17, 13: 21 };

/**
 * Lê a cifra inteira ou devolve null (nunca "meio acorde"). Aceita a escrita brasileira:
 * C7M = C7+ = Cmaj7, C4 = Csus4, C5+ = C(#5), Am7(5-) = Am7(b5), C7/9 = C7(9), Cº = C°.
 * Convenção: C9 e Am9 são "com nona" (add9), como nos sites e apostilas daqui; a dominante é C7(9).
 */
export function parseChord(input: string, notation: Notation = 'letters'): Chord | null {
  const s = input.trim().replace(/♯/g, '#').replace(/♭/g, 'b').replace(/[º˚]/g, '°').replace(/[–−]/g, '-');
  const head = readNote(s, notation);
  if (!head || s.length > 24) return null;
  let rest = s.slice(head.len), bass: Note | null = null;
  const slash = rest.lastIndexOf('/');
  if (slash >= 0) {
    const b = readNote(rest.slice(slash + 1), notation);
    if (b && b.len === rest.length - slash - 1) { bass = b.note; rest = rest.slice(0, slash); }
  }
  const tones = parseSuffix(rest);
  return tones ? { root: head.note, suffix: rest, bass, tones } : null;
}

function parseSuffix(suffix: string): Tone[] | null {
  let open = 0;
  for (const c of suffix) { if (c === '(') open++; if (c === ')') open--; if (open < 0 || open > 1) return null; }
  if (open || /[/,(]$/.test(suffix) || /\(\)|\/\/|^\//.test(suffix)) return null;
  let third: Tone | null = T(3, 4), fifth: Tone | null = T(5, 7), seventh: Tone | null = null;
  const ext = new Map<number, Tone>();
  let s = suffix, minor = false, i = 0;
  const eat = (re: RegExp): RegExpExecArray | null => { const m = re.exec(s); if (m) s = s.slice(m[0].length); return m; };

  if (eat(/^(ø7?)/)) { third = T(3, 3); fifth = T(5, 6); seventh = T(7, 10); }
  else if (eat(/^(dim7|°7|o7)/)) { third = T(3, 3); fifth = T(5, 6); seventh = T(7, 9); }
  else if (eat(/^(dim|°)/)) { third = T(3, 3); fifth = T(5, 6); }
  else if (eat(/^(aug|\+(?!\d))/)) fifth = T(5, 8);
  else if (eat(/^(min|m(?!aj)|-(?!\d))/)) { third = T(3, 3); minor = true; }

  while (s) {
    if (++i > 12) return null;
    if (eat(/^[(),/ ]/)) continue;
    if (eat(/^(maj7|Maj7|7M|M7|7\+|Δ7?)/)) { seventh = T(7, 11); continue; }
    if (i === 1 && eat(/^(maj|M)(?=$|[(/])/)) continue;
    if (eat(/^sus2/)) { third = T(2, 2); continue; }
    if (eat(/^sus4?/)) { third = T(4, 5); continue; }
    if (eat(/^alt/)) { seventh ??= T(7, 10); ext.set(9, T(9, 13)); ext.set(13, T(13, 20)); continue; }
    if (eat(/^(no|omit)3/)) { third = null; continue; }
    if (eat(/^(no|omit)5/)) { fifth = null; continue; }
    const m = eat(/^(?:add)?([#b+-]?)(13|11|9|7|6|5|4|2)([+-]|[b#](?!\d))?/);
    if (!m) return null;
    const d = Number(m[2]), sign = m[1] || (m[3] ?? '');
    if (m[1] && m[3]) return null;
    const shift = sign === '#' || sign === '+' ? 1 : sign === 'b' || sign === '-' ? -1 : 0;
    const semis = NATURAL[d] + shift;
    if (d === 7) { if (shift) return null; seventh = T(7, 10); }
    else if (d === 5) { if (!shift && suffix === '5') third = null; fifth = T(5, semis); }
    else if (d === 4 && !shift && !minor) third = T(4, 5);
    else if (d === 4) ext.set(11, T(11, semis + 12));
    else if (d === 2 && !shift && suffix === '2') third = T(2, 2);
    else if (d === 2) ext.set(9, T(9, semis));
    else {
      ext.set(d, T(d, semis));
      if (d === 13 && !m[0].startsWith('add')) seventh ??= T(7, 10);
    }
  }
  const out = [T(1, 0)];
  if (third) out.push(third);
  if (fifth) out.push(fifth);
  if (ext.has(6)) { out.push(ext.get(6)!); ext.delete(6); }
  if (seventh) out.push(seventh);
  return [...out, ...[...ext.values()].sort((a, b) => a.semis - b.semis)];
}

export const isMinorChord = (c: Chord): boolean => c.tones.some(t => t.degree === 3 && t.semis === 3);
export const isDimChord = (c: Chord): boolean => isMinorChord(c) && c.tones.some(t => t.degree === 5 && t.semis === 6);
export const toneNote = (root: Note, t: Tone): Note => addInterval(root, t.degree - 1, t.semis);
export const chordNotes = (c: Chord): Note[] => c.tones.map(t => toneNote(c.root, t));
export const chordPcs = (c: Chord): number[] => [...new Set(c.tones.map(t => mod(pc(c.root) + t.semis)))];
export function chordName(c: Chord, notation: Notation = 'letters'): string {
  return noteName(c.root, notation) + c.suffix + (c.bass ? '/' + noteName(c.bass, notation) : '');
}

// graus fora da escala: letra que o músico espera (bII, bIII, #IV, bVI, bVII); no diminuto de passagem, #I #II #V
const CHROMATIC: Record<number, number> = { 0: 0, 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3, 7: 4, 8: 5, 9: 5, 10: 6, 11: 6 };
const PASSING_DIM: Record<number, number> = { 1: 0, 3: 1, 6: 3, 8: 4 };
/** Grafia da fundamental dentro de um tom. */
export function spellInKey(p: number, key: Key, diminished = false): Note {
  const semis = mod(p - pc(key.tonic));
  const minorDegrees: Record<number, number> = { 3: 2, 8: 5, 10: 6 };
  const steps = diminished && semis in PASSING_DIM && !(isMinorKey(key) && semis in minorDegrees)
    ? PASSING_DIM[semis] : CHROMATIC[semis];
  return addInterval(key.tonic, steps, semis);
}
const BASS_STEPS: Record<number, number> = { 0: 0, 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3, 7: 4, 8: 5, 9: 5, 10: 6, 11: 6 };
function spellBass(c: Chord, root: Note): Note | null {
  if (!c.bass) return null;
  const semis = mod(pc(c.bass) - pc(c.root));
  const tone = c.tones.find(t => mod(t.semis) === semis);        // baixo que é nota do acorde: grafia do acorde
  return tone ? toneNote(root, tone) : addInterval(root, BASS_STEPS[semis], semis);
}

/**
 * Transpõe de `from` para `from + semis`. Com semis = 0 e prefer = 'auto' devolve a cifra como foi escrita.
 * Transponha sempre a partir do original: assim +5 seguido de -5 nunca acumula erro de grafia.
 */
export function transposeChord(c: Chord, semis: number, from: Key, prefer: Accidental = 'auto'): Chord {
  if (mod(semis) === 0 && prefer === 'auto') return c;
  const to = transposeKey(from, semis, prefer);
  const exact = spellInKey(pc(c.root) + semis, to, isDimChord(c));
  const bass = spellBass(c, exact);
  return { ...c, root: readable(exact), bass: bass && readable(bass) };
}

// ---------------------------------------------------------------- campo harmônico e graus
export interface Degree { roman: string; triad: Chord; tetrad: Chord }
const FIELD = {
  major: { semis: [0, 2, 4, 5, 7, 9, 11], tri: ['', 'm', 'm', '', '', 'm', '°'], tet: ['7M', 'm7', 'm7', '7M', '7', 'm7', 'm7(b5)'], roman: ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°'] },
  minor: { semis: [0, 2, 3, 5, 7, 8, 10], tri: ['m', '°', '', 'm', 'm', '', ''], tet: ['m7', 'm7(b5)', '7M', 'm7', 'm7', '7M', '7'], roman: ['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII'] },
};
export function harmonicField(key: Key): Degree[] {
  const f = FIELD[key.mode];
  return f.semis.map((semis, i) => {
    const root = readable(addInterval(key.tonic, i, semis));
    const mk = (suffix: string): Chord => ({ root, suffix, bass: null, tones: parseSuffix(suffix)! });
    return { roman: f.roman[i], triad: mk(f.tri[i]), tetrad: mk(f.tet[i]) };
  });
}
/** O acorde pertence ao tom? No menor aceita também o V maior (menor harmônica), que é o uso real. */
export function isDiatonic(c: Chord, key: Key): boolean {
  const i = FIELD[key.mode].semis.indexOf(mod(pc(c.root) - pc(key.tonic)));
  if (i < 0) return false;
  const kind = isDimChord(c) ? '°' : isMinorChord(c) ? 'm' : '';
  const open = !c.tones.some(t => t.degree === 3);                // sus e power chord não definem maior/menor
  return open || FIELD[key.mode].tri[i] === kind || (key.mode === 'minor' && i === 4 && kind === '');
}
const ROMAN = ['I', 'bII', 'II', 'bIII', 'III', 'IV', '#IV', 'V', 'bVI', 'VI', 'bVII', 'VII'];
const ROMAN_MINOR = ['I', 'bII', 'II', 'III', '#III', 'IV', '#IV', 'V', 'VI', '#VI', 'VII', '#VII'];
export function romanNumeral(c: Chord, key: Key): string {
  const r = (key.mode === 'minor' ? ROMAN_MINOR : ROMAN)[mod(pc(c.root) - pc(key.tonic))];
  return isMinorChord(c) ? r.toLowerCase() + (isDimChord(c) ? '°' : '') : r;
}

export interface KeyGuess { key: Key; score: number; confidence: number }
/** Tom a partir da cifra escrita: quanto cabe no campo, onde a música começa e repousa, e resoluções V→I. */
export function keyFromChords(chords: Chord[]): KeyGuess[] {
  if (!chords.length) return [];
  const flats = chords.reduce((a, c) => a + Math.sign(c.root.alt) + Math.sign(c.bass?.alt ?? 0), 0);
  const out: KeyGuess[] = [];
  for (let k = 0; k < 12; k++) for (const mode of ['major', 'minor'] as const) {
    const key = keyFor(k, mode, 'auto', flats ? { tonic: { step: flats > 0 ? 1 : 3, alt: 0 }, mode: 'major' } : undefined);
    const isTonic = (c: Chord): boolean => pc(c.root) === k && isMinorChord(c) === (mode === 'minor') && !isDimChord(c);
    let fit = 0, tonic = 0, cadence = 0;
    chords.forEach((c, i) => {
      if (isDiatonic(c, key)) fit++;
      if (!isTonic(c)) return;
      tonic++;
      const prev = chords[i - 1];
      if (prev && pc(prev.root) === mod(k + 7) && !isMinorChord(prev)) cadence++;
    });
    const n = chords.length;
    const score = 3 * fit / n + 0.8 * tonic / n + 1.2 * cadence / n
      + (isTonic(chords[0]) ? 0.25 : 0) + (isTonic(chords[n - 1]) ? 0.3 : 0);
    out.push({ key, score, confidence: 0 });
  }
  out.sort((a, b) => b.score - a.score);
  const z = out.reduce((a, g) => a + Math.exp((g.score - out[0].score) * 6), 0);
  for (const g of out) g.confidence = Math.exp((g.score - out[0].score) * 6) / z;
  return out;
}
