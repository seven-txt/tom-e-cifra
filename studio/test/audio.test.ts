import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, findLoop, progressionSignature, similar } from '../core/audio.ts';
import { chordPcs, mod, parseChord, parseKey } from '../core/theory.ts';

const SR = 22050;
/** Teclado simples: cada acorde com baixo, 6 harmônicos e decaimento. */
function play(names: string[], o: { dur?: number; cents?: number; noise?: number; gain?: number } = {}): Float32Array {
  const dur = o.dur ?? 1.5, x = new Float32Array(Math.floor(names.length * dur * SR)); let s = 3;
  names.forEach((n, i) => {
    const c = parseChord(n)!, p = chordPcs(c), notes = [36 + p[0], ...p.map(q => 55 + mod(q - 7))], a = Math.floor(i * dur * SR);
    for (const m of notes) for (let h = 1; h <= 6; h++) { const w = 2 * Math.PI * 440 * 2 ** ((m - 69 + (o.cents ?? 0) / 100) / 12) * h / SR; for (let j = 0; j < dur * SR; j++) x[a + j] += 0.08 / h * Math.sin(w * j) * Math.exp(-j / SR); }
  });
  if (o.noise) for (let i = 0; i < x.length; i++) { s = (s * 16807) % 2147483647; x[i] += o.noise * (s / 2147483647 - 0.5); }
  return o.gain ? x.map(v => Math.max(-1, Math.min(1, v * o.gain!))) : x;
}
const rep = (p: string, n: number) => Array.from({ length: n }, () => p.split(' ')).flat();

test('tom, acordes, repetição e grafia certa (Ab, não G#)', () => {
  const a = analyze(play(rep('Eb Bb Cm Ab', 4)), SR);
  assert.equal(a.key, 'Eb'); assert.equal(a.status, 'ok'); assert.deepEqual(a.loop, ['Eb', 'Bb', 'Cm', 'Ab']);
});
test('afinação fora de 440 é medida e compensada', () => {
  for (const cents of [-35, -20, 25, 38]) { const a = analyze(play(rep('G D Em C', 3), { cents }), SR); assert.equal(a.key, 'G', `${cents}`); assert.ok(Math.abs(a.tuning.cents - cents) <= 6, `${cents} → ${a.tuning.cents}`); }
});
test('entre dois semitons: admite a dúvida', () => {
  const a = analyze(play(rep('G D Em C', 3), { cents: 49 }), SR);
  assert.ok(a.tuning.ambiguous); assert.ok(a.confidence <= 0.6); assert.ok(a.warnings.some(w => /meio tom/.test(w)));
});
test('modulação no refrão: dois trechos, fronteira a menos de 2 s', () => {
  for (const [p, q, k1, k2] of [['G D Em C', 'A E F#m D', 'G', 'A'], ['C G Am F', 'Db Ab Bbm Gb', 'C', 'Db']]) {
    const a = analyze(play([...rep(p, 4), ...rep(q, 4)]), SR);
    assert.deepEqual(a.keys.map(x => x.key), [k1, k2]); assert.ok(Math.abs(a.keys[0].to - 24) < 2, `${a.keys[0].to}`);
  }
});
test('acorde emprestado não é modulação', () => assert.equal(analyze(play(rep('C G F Fm C Bb F G', 3)), SR).keys.length, 1));
test('relativos: C e Am com as mesmas notas aparecem como dúvida, ou o certo vence', () => {
  const a = analyze(play(rep('F C G Am', 4)), SR);
  assert.ok([a.key, a.alternatives[0].key].every(k => ['C', 'Am'].includes(k!)) || a.key === 'C');
});
test('ruído e estouro não mudam o tom', () => {
  assert.equal(analyze(play(rep('D A Bm G', 3), { noise: 0.6 }), SR).key, 'D');
  const c = analyze(play(rep('D A Bm G', 3), { gain: 6 }), SR); assert.equal(c.key, 'D'); assert.ok(c.warnings.some(w => /estourou/.test(w)));
});
test('silêncio, barulho e trecho curto: não inventa tom', () => {
  assert.equal(analyze(new Float32Array(SR * 5), SR).key, null);
  assert.equal(analyze(play(['C']), SR).status, 'no-harmony');
  let s = 7; assert.equal(analyze(Float32Array.from({ length: SR * 12 }, () => (s = (s * 16807) % 2147483647) / 2147483647 - 0.5), SR).key, null);
});
test('achar música parecida não depende do tom', () => {
  const sig = (p: string, k: string) => progressionSignature(p.split(' ').map(c => parseChord(c)!), parseKey(k)!);
  assert.ok(similar(sig('G D Em C G D Em C', 'G'), sig('A E F#m D A E F#m D', 'A')) > 0.99);
  assert.ok(similar(sig('G D Em C G D Em C', 'G'), sig('A Bm E A Bm E', 'A')) < 0.5);
  assert.deepEqual(findLoop(['C', 'G', 'Am']), []);
});
