import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CALIBRATION } from '../core/calibration.ts';
import { makeSnapshot, parseSnapshot, planImport, PRESETS, stamp, type SnapSong, type Snapshot } from '../core/snapshot.ts';
import { songChords } from '../core/song.ts';
import { keyLabel } from '../core/trust.ts';

const seed = (): Snapshot => JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8')) as Snapshot;
const retitled = (e: SnapSong, title: string): SnapSong => ({ ...e, song: { ...e.song, title } });

test('seed do repositório: válido, ancorado na letra e com a confiança do código', () => {
  const s = parseSnapshot(seed()); assert.equal(s.songs.length, 3); assert.deepEqual(s.trust, CALIBRATION);      // mudou calibration.ts? rode npm run seed
  for (const e of s.songs) for (const x of e.song.sections) for (const l of x.lines) for (const c of l.chords) assert.ok(c.id && c.at < l.text.length && !/\s/.test(l.text[c.at]), `${e.id} ${c.name}`);
  assert.ok(s.songs.some(e => songChords(e.song).some(c => c.keys))); assert.ok(s.songs.some(e => e.song.keyboard));
});
test('arquivo não consegue liberar a palavra "Tom" sozinho', () => {
  const s = seed(); s.trust = { ...s.trust, key: { basis: 'real', firm: 0.1, likely: 0.1 } }; parseSnapshot(s);
  assert.notEqual(keyLabel(1), 'firm'); assert.deepEqual(CALIBRATION.key.basis, 'synthetic');
});
test('vai e volta sem perda; defeito em qualquer campo recusa o arquivo inteiro', () => {
  const s = parseSnapshot(seed()), back = parseSnapshot(JSON.parse(JSON.stringify(makeSnapshot(s.songs, PRESETS, { ...s.prefs, token: 'segredo', server: 'x' } as never)))); assert.deepEqual(back.songs, s.songs); assert.doesNotMatch(JSON.stringify(back), /segredo/);
  const breaks: [string, (x: any) => void][] = [['format', x => { x.format = 'outro'; }], ['version', x => { x.version = 2; }], ['id repetido', x => { x.songs[1].id = x.songs[0].id; }], ['view', x => { x.songs[0].view.semis = 40; }], ['acorde', x => { x.songs[2].song.sections[0].lines[0].chords[0].name = '<b>'; }], ['id de acorde', x => { x.songs[0].song.sections[0].lines[0].chords[0].id = 'x"1'; }], ['foto', x => { x.songs[0].photo = 'data:text/html;base64,AAAA'; }], ['presets', x => { x.presets[0].size = 'enorme'; }], ['prefs', x => { x.prefs.size = 900; }], ['trust', x => { delete x.trust; }]];
  for (const [name, f] of breaks) { const x = seed(); f(x); assert.throws(() => parseSnapshot(x), /cópia inválida/, name); }
  assert.throws(() => parseSnapshot(null)); assert.throws(() => parseSnapshot([]));
});
test('importar: atualiza o que não foi mexido, guarda as duas quando os dois mexeram', () => {
  const [a] = parseSnapshot(seed()).songs, b = retitled(a, 'veio nova'), mine = retitled(a, 'mexi aqui'), base = stamp(a.song), names = (h: Parameters<typeof planImport>[0], e: SnapSong) => { const p = planImport(h, [e]); return [p.add.length, p.update.length, p.both.length, p.keep.length]; };
  assert.deepEqual(names([], a), [1, 0, 0, 0]);
  assert.deepEqual(names([{ ...a, base }], a), [0, 0, 0, 1]);
  assert.deepEqual(names([{ ...a, base }], b), [0, 1, 0, 0]);
  assert.deepEqual(names([{ ...mine, base }], a), [0, 0, 0, 1]);       // só eu mexi: fica a minha
  assert.deepEqual(names([{ ...mine, base }], b), [0, 0, 1, 0]);
  assert.deepEqual(names([{ ...mine }], b), [0, 0, 1, 0]);             // sem histórico não adivinha
});
