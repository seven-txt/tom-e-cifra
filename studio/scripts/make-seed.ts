/** npm run seed — gera data/seed.json. As letras são inventadas: o repositório é público. */
import { writeFileSync } from 'node:fs';
import { fromChordPro } from '../core/layout.ts';
import { chooseKeys, keyboardPart } from '../core/keyboard.ts';
import { makeSnapshot, PRESETS, type SnapSong } from '../core/snapshot.ts';
import { withIds, type VoicingSize } from '../core/song.ts';

const entry = (id: string, text: string, size?: VoicingSize, semis = 0): SnapSong => { const s = withIds(fromChordPro(text)); s.warnings = []; if (size) s.keyboard = { size }; return { id, song: s, view: { semis, capo: 0, prefer: 'auto', minutes: 3 } }; };
const a = entry('seed-janela-aberta', `{title: Janela Aberta}
{artist: Exemplo do Estúdio}
{key: G}
{comment: Verso}
[G]Abro a janela e o [D/F#]dia entra
[Em7]Traz um cheiro bom de [C]chão molhado
[G/B]Deixo a pressa do [Am7]lado de fora
[C]Fico aqui so[D4]ssega[D]do
{comment: Refrão}
[C]Vem, ma[D]nhã, me a[Em]corda
[C]Canta de[D]vagar co[G]migo`, 'tetrad');
a.song = chooseKeys(a.song, keyboardPart(a.song, { semis: 0 }).find(p => p.original === 'Em7')!.ref, { inversion: 1 });
const b = entry('seed-barco-de-papel', `{title: Barco de Papel}
{artist: Exemplo do Estúdio}
{key: Eb}
{comment: Verso}
[Eb]Fiz um barco de [Bb/D]papel
[Cm7]Pus no rio sem [Ab]saber
[Eb/G]Que a corrente leva [Fm7]longe
[Bb4]O que a gente [Bb7]quer esque[Eb]cer`, 'shell');
const c = entry('seed-roda-de-domingo', `{title: Roda de Domingo}
{artist: Exemplo do Estúdio}
{key: Am}
{comment: Verso}
[Am]Puxa a cadeira, [Dm7]chega mais perto
[G7]Tem lugar pra mais [C7M]um
[F7M]Quem não sabe a [Bm7(b5)]letra inventa
[E7]Ninguém repara [Am]nenhum`, undefined, 2);
const snap = makeSnapshot([a, b, c], PRESETS, { instrument: 'teclado', notation: 'letters', size: 18 }, '2026-12-22T00:00:00.000Z');
writeFileSync(new URL('../data/seed.json', import.meta.url), `${JSON.stringify(snap, null, 1)}\n`);
console.log(`seed.json: ${snap.songs.length} músicas, confiança ${snap.trust.key.basis}`);
