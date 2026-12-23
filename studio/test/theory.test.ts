import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chordName, chordNotes, harmonicField, isDiatonic, keyFor, keyFromChords, keyName, keySignature, noteName, parseChord,
  parseKey, pc, romanNumeral, transposeChord, transposeKey, chordPcs, mod, type Accidental,
} from '../core/theory.ts';

const ch = (s: string) => { const c = parseChord(s); assert.ok(c, `não leu ${s}`); return c; };
const key = (s: string) => parseKey(s)!;
const move = (s: string, from: string, semis: number, p: Accidental = 'auto') => chordName(transposeChord(ch(s), semis, key(from), p));

test('lê a escrita brasileira e a internacional com as mesmas notas', () => {
  const notes = (s: string) => chordNotes(ch(s)).map(n => noteName(n)).join(' ');
  const table: Record<string, string> = {
    'C': 'C E G', 'Am': 'A C E', 'D/F#': 'D F# A', 'G/B': 'G B D', 'C5': 'C G',
    'C7M': 'C E G B', 'Cmaj7': 'C E G B', 'C7+': 'C E G B', 'CM7': 'C E G B', 'Cm7M': 'C Eb G B', 'Cm(maj7)': 'C Eb G B',
    'Am7(b5)': 'A C Eb G', 'Am7(5-)': 'A C Eb G', 'Am7b5': 'A C Eb G', 'Aø': 'A C Eb G',
    'C4': 'C F G', 'Csus4': 'C F G', 'Csus': 'C F G', 'C7/4': 'C F G Bb', 'C7sus4': 'C F G Bb', 'Dsus2': 'D E A',
    'C5+': 'C E G#', 'C(#5)': 'C E G#', 'C+': 'C E G#', 'Caug': 'C E G#',
    'C°': 'C Eb Gb', 'Cº': 'C Eb Gb', 'Cdim7': 'C Eb Gb A', 'F#dim7': 'F# A C Eb',
    'C9': 'C E G D', 'Cadd9': 'C E G D', 'C7/9': 'C E G Bb D', 'C7(9)': 'C E G Bb D', 'C6/9': 'C E G A D', 'C6(9)': 'C E G A D',
    'E7(b9)': 'E G# B D F', 'E7(#9)': 'E G# B D G', 'G7(b9,13)': 'G B D F Ab E', 'F7M(#11)': 'F A C E B', 'F#m7(11)': 'F# A C# E B',
    'Bb7M/D': 'Bb D F A', 'A7(4)': 'A D E G', 'Cm6': 'C Eb G A',
  };
  for (const [s, want] of Object.entries(table)) assert.equal(notes(s), want, s);
});

test('recusa palavra e lixo em vez de inventar acorde', () => {
  for (const s of ['Deus', 'Ela', 'Em-', 'Do', 'Ao', 'Cada', 'H', 'C/', 'C/H', 'C((9))', 'C7(', 'G//B', 'Fé', 'Amém', 'C77x', '', 'C8', 'Bem', 'Dm7)', 'E,', 'C#maj7#'])
    assert.equal(parseChord(s), null, s);
});

test('grafia segue o tom de destino', () => {
  assert.equal(move('D/F#', 'D', 1), 'Eb/G');
  assert.equal(move('D/F#', 'D', 2), 'E/G#');
  assert.equal(move('G/B', 'G', 1), 'Ab/C');
  assert.equal(move('G/B', 'C', 6), 'C#/F');            // Fá# maior: o baixo teórico é E#; no palco lê-se F
  assert.equal(move('G/B', 'C', 6, 'flat'), 'Db/F');
  assert.equal(move('Am7(b5)', 'G', 1), 'Bbm7(b5)');
  assert.equal(move('Am7(b5)', 'G', 2), 'Bm7(b5)');
  assert.equal(move('E7', 'Am', 1), 'F7');
  assert.equal(move('Bb', 'C', 2), 'C');                // bVII continua bVII
  assert.equal(move('Bb', 'C', 4), 'D');
  assert.equal(move('Ab', 'C', 7), 'Eb');               // bVI de Sol é Eb, mesmo Sol sendo tom de sustenido
  assert.equal(move('C#°', 'C', 2), 'D#°');             // diminuto de passagem sobe: #I°, não bII°
  assert.equal(move('F#°', 'C', -2), 'E°');
});

test('F# ou Gb: empate decidido pela origem ou pela pessoa', () => {
  assert.equal(keyName(transposeKey(key('F'), 1)), 'Gb');
  assert.equal(keyName(transposeKey(key('E'), 2)), 'F#');
  assert.equal(keyName(transposeKey(key('C'), 1)), 'Db');
  assert.equal(keyName(transposeKey(key('C'), 1, 'sharp')), 'C#');
  assert.equal(keyName(transposeKey(key('Am'), 6)), 'D#m');
  assert.equal(keyName(transposeKey(key('Dm'), 1)), 'Ebm');
  assert.equal(keyName(transposeKey(key('C'), 3, 'sharp')), 'Eb');   // Ré# maior teria 9 sustenidos: não existe na prática
});

test('propriedades: 24 tons × 25 transposições × acordes', () => {
  const sfx = ['', 'm', '7', '7M', 'm7(b5)', '°', '4', '7(b9)'];
  for (let t = 0; t < 12; t++) for (const mode of ['major', 'minor'] as const) {
    const from = keyFor(t, mode);
    assert.ok(Math.abs(keySignature(from)) <= 7);
    for (let s = -12; s <= 12; s++) for (const p of ['auto', 'sharp', 'flat'] as const) for (let r = 0; r < 12; r++) {
      const c = ch(noteName(keyFor(r, 'major').tonic) + sfx[(r + t) % sfx.length] + (r % 3 ? '' : '/' + noteName(keyFor(r + 4, 'major').tonic)));
      const d = transposeChord(c, s, from, p);
      assert.deepEqual(chordPcs(d).sort(), chordPcs(c).map(x => mod(x + s)).sort());        // som exato
      if (c.bass) assert.equal(pc(d.bass!), mod(pc(c.bass) + s));
      assert.ok(Math.abs(d.root.alt) <= 1 && Math.abs(d.bass?.alt ?? 0) <= 1);              // nada de Fbb no palco
      assert.ok(parseChord(chordName(d)), chordName(d));                                    // o que escrevemos, relemos
    }
  }
});

test('dentro do tom, a transposição nunca mistura # e b', () => {
  for (let t = 0; t < 12; t++) for (const mode of ['major', 'minor'] as const) for (let s = -12; s <= 12; s++) {
    const from = keyFor(t, mode);
    const signs = new Set(harmonicField(from).map(d => Math.sign(transposeChord(d.triad, s, from).root.alt)).filter(Boolean));
    assert.ok(signs.size <= 1, `${keyName(from)} ${s}`);
  }
});

test('notação Dó Ré Mi, ida e volta', () => {
  const c = ch('F#m7(b5)/A');
  assert.equal(chordName(c, 'latin'), 'Fá#m7(b5)/Lá');
  assert.equal(chordName(parseChord('Fá#m7(b5)/Lá', 'latin')!), 'F#m7(b5)/A');
  assert.equal(chordName(parseChord('Sol/Si', 'latin')!), 'G/B');
});

test('campo harmônico, graus e tom pela cifra', () => {
  assert.deepEqual(harmonicField(key('E')).map(d => chordName(d.triad)), ['E', 'F#m', 'G#m', 'A', 'B', 'C#m', 'D#°']);
  assert.deepEqual(harmonicField(key('Cm')).map(d => chordName(d.tetrad)), ['Cm7', 'Dm7(b5)', 'Eb7M', 'Fm7', 'Gm7', 'Ab7M', 'Bb7']);
  assert.equal(romanNumeral(ch('Bb'), key('C')), 'bVII');
  assert.equal(romanNumeral(ch('F#m7'), key('D')), 'iii');
  assert.ok(isDiatonic(ch('E7'), key('Am')));
  assert.ok(!isDiatonic(ch('E7'), key('C')));
  const guess = (s: string) => keyName(keyFromChords(s.split(' ').map(ch))[0].key);
  assert.equal(guess('G D/F# Em C G D G'), 'G');
  assert.equal(guess('Am Dm E7 Am F Dm E7 Am'), 'Am');
  assert.equal(guess('Eb Bb/D Cm Ab Eb Bb Eb'), 'Eb');
  assert.equal(guess('C#m A E B C#m A B E'), 'E');
});
