import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const N = createRequire(import.meta.url)('../tocar-nucleo.js');
const quase = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} != ${b}`);

// I-V-vi-IV em sol, 80 bpm: baixo + acorde na esquerda, melodia na direita
const T = 60 / 80, prog = [[43,'G'],[38,'D'],[40,'Em'],[36,'C']], mel = [67,71,74,71, 69,74,78,74, 71,76,79,76, 72,76,79,76];
function musica(voltas = 4) { const L = []; for (let v = 0; v < voltas; v++) prog.forEach(([b, n], i) => { const s0 = (v * 16 + i * 4) * T, c = N.lerAcorde(n); for (const m of [0, 2]) { L.push({ p: b, s: s0 + m * T, e: s0 + (m + 2) * T - .05, v: .7 }); c.iv.forEach(x => L.push({ p: 48 + c.r % 12 + x - (c.r > 6 ? 12 : 0), s: s0 + m * T, e: s0 + (m + 2) * T - .05, v: .5 })); } for (let j = 0; j < 4; j++) L.push({ p: mel[i*4+j], s: s0 + j * T, e: s0 + (j + 1) * T - .05, v: .8 }); }); return L.sort((a, b) => a.s - b.s || a.p - b.p); }

test('pulso, tom e acordes', () => {
  const L = musica(), B = N.batidas(L, 64 * T), t = B.slice(1).map((x, i) => x - B[i]).sort((a, b) => a - b)[B.length >> 1];
  quase(t, T, .02); const ac = N.acordes(L, B), tom = N.tomDe(L, ac);
  assert.deepEqual(tom, { k: 7, m: 0 }); assert.deepEqual(ac.slice(0, 4).map(c => N.nomeAcorde(c, 0, false)), ['G', 'D', 'Em', 'C']);
});
test('melodia por cima do acompanhamento', () => { assert.deepEqual(N.melodia(musica(1)).map(x => x.p), mel); });
test('mãos separadas', () => { const L = N.dividirMaos(musica(2)); assert.ok(L.every(x => (x.p < 62) === (x.h === 'E'))); });
test('dedos: escala de dó sem repetir dedo em notas vizinhas, acorde 1-3-5 e 5-3-1', () => {
  const L = N.comDedos([60,62,64,65,67].map((p, i) => ({ p, s: i * .5, e: i * .5 + .5, v: 1, h: 'D' }))); assert.deepEqual(L.map(x => x.f), [1,2,3,4,5]);
  assert.deepEqual(N.comDedos([48,52,55].map(p => ({ p, s: 0, e: 1, v: 1, h: 'E' }))).map(x => x.f), [5,3,1]);
  assert.deepEqual(N.comDedos([60,64,67].map(p => ({ p, s: 0, e: 1, v: 1, h: 'D' }))).map(x => x.f), [1,3,5]);
});
test('MIDI: grava e lê de volta', () => {
  const L = N.dividirMaos(musica(1)), B = Array.from({ length: 18 }, (_, i) => i * T), m = N.lerMidi(N.fazerMidi(L, B).buffer);
  assert.equal(m.notas.length, L.length); m.notas.forEach((x, i) => { assert.equal(x.p, L[i].p); assert.equal(x.h, L[i].h); quase(x.s, L[i].s, .003); });
});
test('níveis: fácil tem menos notas que médio, que tem menos que original', () => {
  const m = N.lerMidi(N.fazerMidi(N.dividirMaos(musica(2)), Array.from({ length: 34 }, (_, i) => i * T)).buffer), q = [0,1,2].map(n => N.arranjo(m, n).length); assert.ok(q[0] < q[1] && q[1] < q[2], q.join());
});
test('partitura: cada compasso soma certo nas duas mãos', () => {
  const L = N.dividirMaos(musica(2)); L.push({ p: 73, s: 1.13, e: 1.3, v: 1, h: 'D' }); for (const porC of [3, 4]) for (const fase of [0, 1]) { const M = N.partitura(L, Array.from({ length: 40 }, (_, i) => i * T), porC, fase, 1); M.forEach(c => ['E','D'].forEach(h => assert.equal(c[h].reduce((a, x) => a + x.d, 0), porC * 4))); }
});
test('armadura e acidentes', () => {
  assert.equal(N.armadura(7, 0), 1); assert.equal(N.armadura(5, 0), -1); assert.equal(N.armadura(9, 1), 0);
  assert.deepEqual(N.escrever(60, 0), { d: 28, l: 0, alt: 0 }); assert.deepEqual(N.escrever(66, 1), { d: 31, l: 3, alt: 1 }); assert.deepEqual(N.escrever(70, -1), { d: 34, l: 6, alt: -1 });
  const [c] = N.partitura([{ p: 66, s: 0, e: 1, v: 1, h: 'D' }, { p: 65, s: 1, e: 2, v: 1, h: 'D' }], [0,1,2,3,4], 4, 0, 1); assert.deepEqual(c.D.filter(x => x.k).map(x => x.k[0].mostra), [false, true]);
});
test('cifra do PDF', () => { const m = N.deCifra({ k: 7, m: 0, lines: [{ cs: ['G','G','D'], ns: [67,69,66] }] }); assert.deepEqual(m.ac.map(c => [c.n, c.b0, c.b1]), [['G',0,2],['D',2,3]]); assert.ok(N.arranjo(m, 1).filter(x => x.h === 'E').length === 6); });
test('áudio sem música não vira música', () => { const n = 300; assert.equal(N.deAudio({ n, soando: new Float32Array(n*88), inicio: new Float32Array(n*88), tempo: Float32Array.from({ length: n+1 }, (_, i) => i * .0116) }, 3.4, 'banda'), null); });
