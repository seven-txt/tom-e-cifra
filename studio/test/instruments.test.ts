import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { chordName, chordPcs, keyName, mod, noteName, parseChord, parseKey, pc } from '../core/theory.ts';
import { shapeCode, shapes, suggestSetups, TUNINGS } from '../core/guitar.ts';
import { chooseKeys, handTravel, inversions, keyboardPart, voiceLead, voicing, writtenInversion } from '../core/keyboard.ts';
import { songsFromText } from '../core/layout.ts';
import { validateSong } from '../core/song.ts';

const ch = (s: string) => parseChord(s)!;
const SUFFIXES = ['', 'm', '7', 'm7', '7M', '4', '°', '5+', 'm7(b5)', '9', '7(9)', '7(b9)', '6', 'm6', 'dim7', '7(9,13)', '7M(#11)'];

test('violão: o primeiro desenho é o que todo mundo toca', () => {
  const canon: Record<string, string> = {
    C: 'x32010', D: 'xx0232', E: '022100', G: '320003', A: 'x02220', Am: 'x02210', Em: '022000', Dm: 'xx0231', F: '133211',
    Bm: 'x24432', B: 'x24442', 'F#m': '244222', Bb: 'x13331', 'C#m': 'x46654', 'G#m': '466444', 'D/F#': '2x0232', 'G/B': 'x20003',
    E7: '020100', A7: 'x02020', D7: 'xx0212', B7: 'x21202', G7: '320001', C7: 'x32310', Am7: 'x02010',
  };
  for (const [c, want] of Object.entries(canon)) assert.equal(shapeCode(shapes(ch(c))[0]), want, c);
});

test('violão: todo desenho soa as notas certas, com o baixo certo, e cabe na mão', () => {
  for (const tuning of TUNINGS) for (const root of ['C', 'Db', 'E', 'F#', 'Ab', 'B']) for (const s of SUFFIXES) for (const bass of ['', '/3']) {
    let c = ch(root + s);
    if (bass) { const third = c.tones[1]; c = { ...c, bass: { step: mod(c.root.step + third.degree - 1, 7), alt: 0 } }; }
    const list = shapes(c, tuning);
    assert.ok(list.length > 0, `${chordName(c)} sem desenho em ${tuning.id}`);
    const allowed = new Set([...chordPcs(c), pc(c.bass ?? c.root)]);
    for (const sh of list) {
      const first = sh.frets.findIndex(f => f !== null);
      assert.equal(mod(tuning.midi[first] + sh.frets[first]!), pc(c.bass ?? c.root));
      sh.frets.forEach((f, i) => f !== null && assert.ok(allowed.has(mod(tuning.midi[i] + f))));
      const pressed = sh.frets.filter((f): f is number => !!f);
      assert.ok(pressed.length === 0 || Math.max(...pressed) - Math.min(...pressed) <= 3);
      const byFinger = new Map<number, Set<number>>();
      sh.fingers.forEach((n, i) => { if (n) { assert.ok(n <= 4); (byFinger.get(n) ?? byFinger.set(n, new Set()).get(n)!).add(sh.frets[i]!); } else assert.ok(!sh.frets[i]); });
      for (const fr of byFinger.values()) assert.equal(fr.size, 1);           // um dedo, uma casa
    }
  }
});

test('capotraste: Mib vira forma fácil sem mudar o som', () => {
  const song = ['Eb', 'Bb/D', 'Cm', 'Ab', 'Eb', 'Bb'].map(ch);
  const [best] = suggestSetups(song, parseKey('Eb')!);
  assert.ok(best.barres <= 1 / 6 + 1e-9);                                   // sobra no máximo o F ou o Bm
  assert.ok(best.capo > 0 || best.tuning.id === 'half');
  assert.equal(mod(pc(best.shapeKey.tonic) + best.capo + (best.tuning.id === 'half' ? -1 : 0)), 3);
  assert.equal(suggestSetups(['G', 'D', 'Em', 'C'].map(ch), parseKey('G')!)[0].capo, 0);
  assert.equal(keyName(suggestSetups(['G', 'D', 'Em', 'C'].map(ch), parseKey('G')!)[0].shapeKey), 'G');
});

test('teclado: fundamental, 1ª e 2ª inversão, tríade e tétrade', () => {
  const rh = (s: string, inversion: number, size: 'triad' | 'tetrad' | 'full' = 'full') => voicing(ch(s), { inversion, size }).right.map(n => noteName(n.note)).join(' ');
  assert.equal(rh('C', 0), 'C E G');
  assert.equal(rh('C', 1), 'E G C');
  assert.equal(rh('C', 2), 'G C E');
  assert.equal(rh('C7M', 3), 'B C E G');
  assert.equal(rh('C7M', 0, 'triad'), 'C E G');
  assert.equal(rh('Eb7', 1), 'G Bb Db Eb');
  assert.deepEqual(voicing(ch('D/F#')).left.map(n => noteName(n.note)), ['F#', 'F#']);
});

test('teclado: notas sobem, cabem na mão e batem com o acorde', () => {
  for (const r of ['C', 'F#', 'Bb', 'A']) for (const s of SUFFIXES) for (const v of inversions(ch(r + s))) {
    const m = v.right.map(n => n.midi);
    assert.ok(m.every((x, i) => i === 0 || x > m[i - 1]), r + s);
    assert.ok(m.at(-1)! - m[0] <= 14, `${r + s}: abertura ${m}`);
    assert.equal(new Set(v.right.map(n => n.finger)).size, v.right.length);
    v.right.forEach(n => { assert.equal(mod(n.midi), pc(n.note)); assert.ok(chordPcs(ch(r + s)).includes(mod(n.midi))); });
  }
});

test('teclado: condução de vozes anda menos que tocar tudo na fundamental', () => {
  const seq = ['C', 'G/B', 'Am', 'F', 'C', 'G', 'C'].map(ch);
  const sum = (v: ReturnType<typeof voiceLead>) => v.slice(1).reduce((a, x, i) => a + handTravel(v[i], x), 0);
  assert.ok(sum(voiceLead(seq)) < 0.5 * sum(seq.map(c => voicing(c))));
});

test('teclado na música: transpor e trocar a notação não tocam no original', () => {
  const [song] = songsFromText('Tom: D\n\nD      A/C#   Bm7\nLinha de teste para tocar'), first = { sectionId: 's1', lineId: 'l1', chordId: 'c1' }, chosen = chooseKeys(song, first, { inversion: 1 });
  assert.equal(song.sections[0].lines[0].chords[0].keys, undefined);          // devolve outra música
  const before = JSON.stringify(chosen), rh = (semis: number, notation: 'letters' | 'latin' = 'letters') => keyboardPart(chosen, { semis, notation }).map(p => [p.original, p.label, p.voicing.right.map(n => noteName(n.note, notation)).join(' ')]);
  assert.deepEqual(rh(0)[0], ['D', 'D', 'F# A D']);
  assert.deepEqual(rh(1)[0], ['D', 'Eb', 'G Bb Eb']);
  assert.deepEqual(rh(1, 'latin')[0], ['D', 'Mib', 'Sol Sib Mib']);
  assert.equal(rh(1)[1][1], 'Bb/D');
  for (let s = -12; s <= 12; s++) { const p = keyboardPart(chosen, { semis: s }); assert.equal(p[0].voicing.inversion, 1); assert.ok(p[0].chosen); assert.deepEqual(p.map(x => x.original), ['D', 'A/C#', 'Bm7']); }
  assert.equal(JSON.stringify(chosen), before);
  assert.deepEqual(validateSong(JSON.parse(before)), chosen);                 // vai e volta pelo JSON
  assert.equal(chooseKeys(chosen, first, null).sections[0].lines[0].chords[0].keys, undefined);
  for (const keys of [{ inversion: 7 }, { size: 'enorme' }, 3]) { const bad = structuredClone(chosen) as never as { sections: { lines: { chords: { keys: unknown }[] }[] }[] }; bad.sections[0].lines[0].chords[0].keys = keys; assert.throws(() => validateSong(bad), /chords/); }
});
test('teclado: inversão escrita no baixo e abertura só com 3ª e 7ª', () => {
  assert.deepEqual(['C', 'C/E', 'C/G', 'C7/Bb', 'C/D', 'C4/F'].map(c => writtenInversion(ch(c))), [0, 1, 2, 3, null, 1]);
  const shell = (s: string) => voicing(ch(s), { size: 'shell' }).right.map(n => noteName(n.note)).join(' ');
  assert.equal(shell('Dm7'), 'F C'); assert.equal(shell('G7(13)'), 'B F'); assert.equal(shell('C'), 'C E G');
});
test('core não conhece Node nem navegador', () => {
  for (const f of readdirSync(new URL('../core/', import.meta.url))) {
    const code = readFileSync(new URL(`../core/${f}`, import.meta.url), 'utf8');
    for (const [, from] of code.matchAll(/from '([^']+)'/g)) assert.match(from, /^\.\/[\w-]+\.ts$/, `${f} importa ${from}`);
    assert.doesNotMatch(code.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /\b(process|Buffer|require|document|window|navigator|localStorage|fetch)\s*[.(]/, f);
  }
});
