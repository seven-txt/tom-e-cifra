import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chooseCut, keyLabel, wilsonLow } from '../core/trust.ts';
import { CALIBRATION } from '../core/calibration.ts';
import { agreement, audit, mirex, runClips, truthOf, type Clip, type Manifest } from '../bench/real.ts';
import { writeWav } from '../server/wav.ts';

test('sem calibração real a tela nunca afirma o tom', () => {
  assert.notEqual(keyLabel(1, { basis: 'synthetic', firm: 0.5, likely: 0.4 }), 'firm');
  assert.equal(keyLabel(0.95, { basis: 'real', firm: 0.9, likely: 0.6 }), 'firm'); assert.equal(keyLabel(0.7, { basis: 'real', firm: null, likely: 0.6 }), 'likely'); assert.equal(keyLabel(0.27), 'guess');
  if (CALIBRATION.key.basis === 'synthetic') assert.equal(CALIBRATION.key.firm, null);
});
test('corte: poucos exemplos não autorizam nada, e o alvo vale para o limite inferior', () => {
  assert.ok(Math.abs(wilsonLow(5, 5) - 0.566) < 0.002); assert.ok(Math.abs(wilsonLow(95, 100) - 0.888) < 0.002);
  const make = (n: number, f: (c: number) => boolean) => Array.from({ length: n }, (_, i) => ({ confidence: 1 - i / n, right: f(1 - i / n) }));
  assert.equal(chooseCut(make(20, () => true), 0.9), null);
  const c = chooseCut(make(200, x => x > 0.5), 0.9)!; assert.ok(c.cut > 0.45 && c.cut < 0.53); assert.ok(c.low >= 0.9);
  assert.equal(chooseCut(make(200, x => Math.round(x * 200) % 2 === 0), 0.9), null);
});
test('acervo: recusa vazamento, arquivo trocado, um rotulador só e falta de direito', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'acervo-')), SR = 22050, x = new Float32Array(SR * 16), prog = [[60, 64, 67], [67, 71, 74], [69, 72, 76], [65, 69, 72]];
  for (let i = 0; i < x.length; i++) for (const m of prog[Math.floor(i / SR / 2) % 4]) for (let h = 1; h < 5; h++) x[i] += 0.05 / h * Math.sin(2 * Math.PI * 440 * 2 ** ((m - 69) / 12) * h * i / SR);
  const wav = writeWav(x, SR); writeFileSync(path.join(dir, 'a.wav'), wav);
  const span = [{ from: 0, to: 16, key: 'C' }], clip: Clip = { id: 'a', file: 'a.wav', sha256: createHash('sha256').update(wav).digest('hex'), song: 'x', split: 'provar', rights: 'gravacao-propria', where: 'ensaio', device: 'celular', opinions: [{ who: 'p1', keys: span }, { who: 'p2', keys: span }], final: span };
  const m = (...clips: Clip[]): Manifest => ({ version: 1, clips, sheets: [] });
  assert.deepEqual(audit(m(clip), dir), []);
  const has = (c: Partial<Clip>, re: RegExp): void => assert.ok(audit(m(clip, { ...clip, id: 'b', ...c }), dir).some(t => re.test(t)), String(re));
  has({ split: 'calibrar' }, /calibrar e em provar/); has({ sha256: '0' }, /sha256/); has({ opinions: [clip.opinions[0]] }, /dois músicos/); has({ rights: '' as never }, /direito/); has({ file: '../../etc/passwd' }, /não existe/); has({ final: [] }, /inválido/);
  const [r] = runClips([clip], dir); assert.ok(r.right); assert.equal(r.points, 1); assert.equal(agreement([clip]), 1);
  rmSync(dir, { recursive: true });
});
test('nota MIREX e gabarito em ChordPro', () => {
  assert.deepEqual([['C', 'C'], ['G', 'C'], ['Am', 'C'], ['Cm', 'C'], ['D', 'C'], ['C', 'Am']].map(([a, b]) => mirex(a, b)), [1, 0.5, 0.3, 0.2, 0, 0.3]);
  assert.deepEqual(truthOf('{title: T}\n{key: G}\n[G]Linha de [D/F#]teste').lines, [{ text: 'Linha de teste', chords: [[0, 'G'], [9, 'D/F#']] }]);
});
