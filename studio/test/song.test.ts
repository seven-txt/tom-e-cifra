import test from 'node:test';
import assert from 'node:assert/strict';
import { songsFromText } from '../core/layout.ts';
import { findChord, findLine, retext, withIds, words, type Song, type SongLine } from '../core/song.ts';

const line = (text: string, ...chords: [number, string][]): SongLine => ({ kind: 'lyric', text, chords: chords.map(([at, name]) => ({ at, name, confidence: 1 })) });
const over = (l: SongLine) => l.chords.map(c => `${c.name}:${l.text.slice(c.at, c.at + 4)}`);

test('mudar a letra não tira o acorde da sílaba', () => {
  const l = line('Vou abrir a janela devagar', [0, 'G'], [12, 'D/F#'], [19, 'Em']);
  assert.deepEqual(over(retext(l, 'Eu vou abrir a janela devagar')), ['G:Eu v', 'D/F#:jane', 'Em:deva']);
  assert.deepEqual(over(retext(l, 'Vou abrir a porta e a janela devagar')).slice(-1), ['Em:deva']);
  assert.deepEqual(over(retext(l, 'Vou abrir a janela')).slice(0, 2), ['G:Vou ', 'D/F#:jane']);
  assert.equal(retext(l, '').kind, 'chords');
  assert.equal(retext(l, '').chords.length, 3);
});
test('mudar a letra: qualquer troca mantém os acordes em ordem e dentro da linha', () => {
  const l = line('abc def ghi', [0, 'C'], [4, 'F'], [8, 'G'], [14, 'C']);
  for (const t of ['x', 'abc ghi', 'abc def def ghi', 'zzz', 'abc def ghi jkl', 'c d']) {
    const at = retext(l, t).chords.map(c => c.at);
    assert.deepEqual(at, [...at].sort((a, b) => a - b), t); assert.ok(at.every(n => n >= 0), t);
  }
});
test('pedaços da tela: somam a letra inteira e cada acorde aparece uma vez', () => {
  const l = line('no quintal da casa', [0, 'C'], [6, 'G'], [21, 'Am']), w = words(l);
  assert.equal(w.flat().map(p => p.text).join('').trimEnd(), l.text);
  assert.deepEqual(w.flat().flatMap(p => p.chord?.name ?? []), ['C', 'G', 'Am']);
  assert.equal(w[1].map(p => p.text).join('').trim(), 'quintal');      // acorde no meio não parte a palavra
  assert.equal(words(line('', [0, 'C'], [1, 'F'])).flat().filter(p => p.chord).length, 2);
});
test('ids: estáveis ao mover, editar e apagar; iguais em dois aparelhos', () => {
  const raw: Song = { ...songsFromText('Tom: G\n\nG      D      Em\nUma linha de letra\nC      G\nOutra linha de letra')[0] }, s = withIds(raw), again = withIds(structuredClone(raw));
  assert.deepEqual(s, again); assert.equal(withIds(s), s); assert.equal(raw.sections[0].id, undefined);
  const { id: sectionId } = s.sections[0], line = s.sections[0].lines[0], ref = { sectionId: sectionId!, lineId: line.id!, chordId: line.chords[2].id! };
  line.chords.splice(0, 1); assert.equal(findChord(s, ref)!.name, 'Em');                          // o índice mudou, o endereço não
  s.sections[0].lines[0] = retext(line, 'Mais uma linha de letra'); assert.equal(findChord(s, ref)!.name, 'Em');
  s.sections[0].lines.reverse(); assert.equal(findChord(s, ref)!.name, 'Em'); assert.equal(findLine(s, ref)!.at, 1);
  s.sections[0].lines[1].chords = []; assert.equal(findChord(s, ref), null);                     // apagado é null, nunca o vizinho
  const twins = structuredClone(again); twins.sections[0].lines[1].id = twins.sections[0].lines[0].id; const fixed = withIds(twins).sections[0].lines.map(l => l.id); assert.equal(new Set(fixed).size, 2);
});
