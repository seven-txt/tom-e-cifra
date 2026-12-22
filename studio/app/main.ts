import type { Analysis } from '../core/audio.ts';
import { progressionSignature, similar } from '../core/audio.ts';
import { dropDHelps, shapes, suggestSetups, TUNINGS } from '../core/guitar.ts';
import { inversions, voiceLead } from '../core/keyboard.ts';
import { songsFromText } from '../core/layout.ts';
import { parsedChords, retext, settleKey, showChord, showKey, songChords, songKey, toChordPro, toText, usedChords, validateSong, words, type PlacedChord, type Song, type SongLine } from '../core/song.ts';
import { chordName, harmonicField, isDiatonic, keyName, noteName, parseChord, parseKey, romanNumeral, transposeChord, transposeKey, type Accidental, type Key } from '../core/theory.ts';
import { importPdf, importPhotos, type ImportResult } from '../pipeline/import.ts';
import { writeWav } from '../server/wav.ts';
import type { Outcome } from '../server/identify.ts';
import { $, h } from './dom.ts';
import { fretboard, keyboard } from './diagrams.ts';
import { analyzeAudio, audio, decode, env, openPdf, openPhoto, playNotes, record, type Recording } from './engines.ts';
import * as db from './store.ts';

const cfg = db.settings();
let library: db.Saved[] = [], current: db.Saved | null = null, editing = false, undo: string[] = [];
const label = (name: string, v: db.Saved): string => showChord(name, songKey(v.song), { semis: v.semis, capo: capoOf(v), prefer: v.prefer, notation: cfg.notation });
/** Capotraste só faz sentido no violão; no teclado mostra o som real. */
const capoOf = (v: db.Saved): number => (cfg.instrument === 'violao' ? v.capo : 0);
const say = (t: string, bad = false): void => { const m = $('toast'); m.textContent = t; m.className = bad ? 'show bad' : 'show'; clearTimeout(Number(m.dataset.t)); m.dataset.t = String(setTimeout(() => (m.className = ''), bad ? 7000 : 3500)); };
const button = (text: string, onclick: () => void, cls = '', extra: Record<string, unknown> = {}): HTMLButtonElement => h('button', { class: cls, type: 'button', onclick, ...extra }, text);
const save = async (v: db.Saved): Promise<void> => { v.updated = Date.now(); await db.put([v]).catch(() => say('Não consegui salvar: memória do aparelho cheia?', true)); };

// ================================================================ músicas
const flat = (t: string): string => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function renderList(): void {
  const q = flat(($('q') as HTMLInputElement).value), hits = library.filter(v => !q || flat(`${v.song.title} ${v.song.artist}`).includes(q)).sort((a, b) => a.song.title.localeCompare(b.song.title, 'pt-BR'));
  $('list').replaceChildren(...hits.slice(0, 80).map(v => h('button', { class: 'row', onclick: () => openSong(v) },
    h('span', {}, h('b', {}, v.song.title), h('small', {}, [v.song.artist, v.song.warnings.length && songChords(v.song).some(c => c.suspect) ? 'conferir acordes' : ''].filter(Boolean).join(' · '))), h('em', {}, showKey(v.song, { semis: v.semis, prefer: v.prefer, notation: cfg.notation })))));
  if (hits.length > 80) $('list').append(h('p', { class: 'tip' }, `Mais ${hits.length - 80}. Digite parte do nome para achar.`));
  if (!library.length) $('list').append(h('p', { class: 'tip' }, 'Nenhuma música ainda. Abra um PDF, tire foto de uma folha ou cole a cifra de um site.'));
  else if (!hits.length) $('list').append(h('p', { class: 'tip' }, 'Nada com esse nome.'));
}
async function addSongs(songs: Song[]): Promise<db.Saved[]> {
  const id = (s: Song): string => flat(`${s.title}|${s.artist}|${songChords(s).length}`), have = new Set(library.map(v => id(v.song)));
  const fresh = songs.filter(s => { const k = id(s); if (have.has(k)) return false; have.add(k); return true; }).map(db.wrap);
  await db.put(fresh); library.push(...fresh); renderList();
  return fresh;
}
let cancel: AbortController | null = null;
async function importFiles(files: File[]): Promise<void> {
  if (!files.length) return;
  cancel = new AbortController(); const { signal } = cancel, bar = $('busy');
  const show = (text: string, part: number): void => { bar.hidden = false; $('busyT').textContent = text; ($('busyP') as HTMLProgressElement).value = part; };
  const added: db.Saved[] = []; let read = 0; const problems: string[] = [];
  const take = async (r: ImportResult): Promise<void> => { read += r.songs.length; added.push(...await addSongs(r.songs)); if (r.skipped.length) problems.push(`${r.skipped.length} páginas em imagem ficaram de fora`); };
  try {
    const photos = files.filter(f => f.type.startsWith('image/'));
    for (const f of files) {
      if (photos.includes(f)) continue;
      const title = f.name.replace(/\.\w{2,5}$/, '');
      if (/json$/i.test(f.name)) { const j = JSON.parse(await f.text()) as unknown; added.push(...await addSongs((Array.isArray(j) ? j : [j]).map(validateSong))); read++; continue; }
      if (f.type.startsWith('text/') || /\.(txt|cho|pro|chordpro|crd)$/i.test(f.name)) { const s = songsFromText(await f.text(), title); read += s.length; added.push(...await addSongs(s)); continue; }
      show(`Abrindo ${f.name}`, 0);
      const doc = await openPdf(await f.arrayBuffer());
      try { await take(await importPdf(doc, env, { title, signal, onProgress: (d, t, w) => show(w === 'text' ? `Lendo página ${d} de ${t}` : `Lendo imagem ${d + 1} de ${t} (mais demorado)`, d / t) })); } finally { void doc.loadingTask.destroy(); }
    }
    if (photos.length) {
      show('Preparando a foto', 0);
      const g = []; for (const f of photos) g.push(await openPhoto(f));
      await take(await importPhotos(g, env, { title: 'Foto', signal, onProgress: (d, t) => show(`Lendo foto ${d + 1} de ${t}`, d / t) }));
    }
    if (!read) say('Não achei acordes nesse arquivo.', true);
    else if (added.length === 1) openSong(added[0]);
    else say([added.length ? `${added.length} músicas novas` : 'Essas músicas já estavam aqui', ...problems].join('. ') + '.');
  } catch (e) { if (!signal.aborted) say((e as Error).message || 'Não consegui ler esse arquivo.', true); } finally { bar.hidden = true; cancel = null; }
}
function pasteDialog(): void {
  const t = h('textarea', { rows: 10, placeholder: 'Cole aqui a cifra, com os acordes em cima da letra' });
  sheet('Colar cifra', t, button('Criar música', () => { const s = songsFromText(t.value, 'Música colada'); if (!s.length) { say('Não achei acordes no texto.', true); return; } closeSheet(); void addSongs(s).then(a => (a[0] ? openSong(a[0]) : say('Essa música já está aqui.'))); }, 'main'));
  t.focus();
}

// ================================================================ música
function openSong(v: db.Saved): void { current = v; editing = false; undo = []; show('song'); renderSong(); scrollTo(0, 0); }
function change(fn: (v: db.Saved) => void): void { if (!current) return; fn(current); void save(current); renderSong(); }
function edit(fn: (s: Song) => void): void { if (!current) return; undo.push(JSON.stringify(current.song)); if (undo.length > 30) undo.shift(); change(v => fn(v.song)); }

function renderSong(): void {
  const v = current; if (!v) return;
  const key = songKey(v.song), now = transposeKey(key, v.semis, v.prefer), guitar = cfg.instrument === 'violao';
  $('title').textContent = v.song.title; $('artist').textContent = v.song.artist;
  $('keyNow').textContent = keyName(now, cfg.notation);
  $('keyInfo').textContent = v.semis ? `${v.semis > 0 ? '+' : '−'}${Math.abs(v.semis)}, original ${keyName(key, cfg.notation)}` : v.song.keySource === 'estimated' ? 'tom estimado' : 'tom original';
  const doubts = songChords(v.song).filter(c => c.suspect).length, notes = v.song.warnings.filter(w => !/leitura duvidosa/.test(w));
  $('warn').replaceChildren(...(doubts ? [h('p', {}, `${doubts} acorde(s) marcados com ? foram lidos com dúvida. Toque neles para conferir.`)] : []), ...notes.map(w => h('p', {}, w)));
  $('warn').hidden = !$('warn').childNodes.length;
  ($('capoBox') as HTMLElement).hidden = !guitar;
  if (guitar) $('capo').textContent = v.capo ? `Capo ${v.capo}ª casa` : 'Sem capo';
  $('ins').textContent = guitar ? 'Violão' : 'Teclado';
  $('editB').className = editing ? 'on' : ''; $('undoB').hidden = !editing || !undo.length;
  $('tip').hidden = !editing;
  renderField($('field'), v); renderUsed(v);
  $('body').style.setProperty('--fs', `${cfg.size}px`);
  $('body').replaceChildren(...body(v));
}
function body(v: db.Saved): HTMLElement[] {
  return v.song.sections.map((sec, i) => h('section', {}, sec.name && h('h3', {}, sec.name), ...sec.lines.map((l, j) => lineView(v, l, i, j))));
}
function lineView(v: db.Saved, l: SongLine, i: number, j: number): HTMLElement {
  if (l.kind === 'verbatim') return h('pre', {}, l.text);
  let at = 0;
  // o nome do acorde só alarga a palavra quando o próximo acorde está perto demais; senão a letra fica corrida
  const spots = l.chords.map(c => c.at).sort((a, b) => a - b), room = (c: PlacedChord): number => (spots.find(x => x > c.at) ?? Infinity) - c.at;
  const row = h('div', { class: `ln${l.chords.length ? ' has' : ''}${l.kind === 'chords' ? ' solo' : ''}` }, ...words(l).map(w => h('span', { class: 'w' }, ...w.map(p => {
    const start = at; at += p.text.length;
    return h('span', { class: 'p' }, l.chords.length ? h('b', { class: `${p.chord?.suspect ? 'doubt ' : ''}${p.chord && label(p.chord.name, v).length + 2 < room(p.chord) * 0.8 ? 'free' : ''}`, ...(p.chord ? { onclick: (e: Event) => { e.stopPropagation(); chordSheet(v, i, j, p.chord!); }, role: 'button', tabindex: 0 } : {}) }, p.chord ? label(p.chord.name, v) : '\u200b') : null,
      editing ? h('span', { class: 't' }, ...[...p.text].map((c, n) => h('i', { onclick: () => addChord(i, j, start + n) }, c))) : h('span', { class: 't' }, p.text));
  }))));
  const melody = l.melody?.length && cfg.instrument === 'teclado' && !v.semis ? h('div', { class: 'mel' }, l.melody.join(' ')) : null;
  return h('div', { class: 'lw' }, melody, row, editing && h('button', { class: 'pen', 'aria-label': 'Editar letra desta linha', onclick: () => textSheet(i, j) }, '✎'));
}
/** Campo harmônico no tom atual; acende os que a música usa. */
function renderField(box: HTMLElement, v: db.Saved): void {
  const key = transposeKey(songKey(v.song), v.semis - capoOf(v), v.prefer), used = new Set(parsedChords(v.song).map(c => romanNumeral(c, songKey(v.song))));
  box.replaceChildren(...harmonicField(key).map(d => h('button', { class: `chip${used.has(romanNumeral(d.triad, key)) ? ' hit' : ''}`, onclick: () => infoSheet(chordName(d.triad)) }, h('i', {}, d.roman), chordName(d.triad, cfg.notation))));
}
function renderUsed(v: db.Saved): void {
  const names = usedChords(v.song).slice(0, 14).map(n => label(n, v)), plain = usedChords(v.song).slice(0, 14).map(n => showChord(n, songKey(v.song), { semis: v.semis, capo: capoOf(v), prefer: v.prefer }));
  const chords = plain.map(n => parseChord(n)!), lead = cfg.instrument === 'teclado' ? voiceLead(chords) : [];
  $('used').replaceChildren(...chords.map((c, i) => {
    const sh = cfg.instrument === 'violao' ? shapes(c)[0] : null;
    return h('button', { class: 'dia', onclick: () => infoSheet(plain[i]) }, h('b', {}, names[i]), sh ? fretboard(sh, names[i], TUNINGS[0]) : lead[i] ? keyboard(lead[i], cfg.notation, () => undefined) : null);
  }));
}

// ---------------------------------------------------------------- folhas que sobem
let sheetBack: HTMLElement | null = null;
function sheet(title: string, ...content: (Node | string | null | undefined | false)[]): void {
  sheetBack ??= document.activeElement as HTMLElement;
  $('sheet').replaceChildren(h('header', {}, h('h2', {}, title), button('Fechar', closeSheet)), ...content.filter((c): c is Node | string => !!c)); $('veil').hidden = false;
}
function closeSheet(): void { $('veil').hidden = true; sheetBack?.focus?.(); sheetBack = null; }
/** Como tocar um acorde (nome em letras, já no tom da tela). */
function howTo(name: string): HTMLElement {
  const c = parseChord(name)!, box = h('div', { class: 'how' });
  if (cfg.instrument === 'violao') box.append(...shapes(c).slice(0, 5).map(sh => h('button', { class: 'dia', 'aria-label': 'Ouvir', onclick: () => playNotes(sh.frets.flatMap((f, i) => (f === null ? [] : [TUNINGS[0].midi[i] + f])), 0.03) }, fretboard(sh, name, TUNINGS[0]))));
  else box.append(...inversions(c).map((v, i) => h('div', { class: 'inv' }, h('p', {}, h('b', {}, i ? `${i}ª inversão` : 'Posição fundamental'), ` Esquerda: ${noteName(v.left[0].note, cfg.notation)}`, button('Ouvir', () => playNotes([v.left[0].midi, ...v.right.map(n => n.midi)]))), keyboard(v, cfg.notation, m => playNotes([m])))));
  return box;
}
const infoSheet = (name: string): void => sheet(chordName(parseChord(name)!, cfg.notation), howTo(name));

/** Volta do que se vê (tom e capo da tela) para o tom original guardado. */
function toOriginal(typed: string, v: db.Saved): string | null {
  const c = parseChord(typed) ?? parseChord(typed, 'latin'); if (!c) return null;
  const shift = v.semis - capoOf(v); return chordName(transposeChord(c, -shift, transposeKey(songKey(v.song), shift, v.prefer)));
}
function chordSheet(v: db.Saved, i: number, j: number, c: PlacedChord): void {
  const shown = showChord(c.name, songKey(v.song), { semis: v.semis, capo: capoOf(v), prefer: v.prefer });
  const input = h('input', { value: label(c.name, v), autocapitalize: 'characters', autocomplete: 'off', 'aria-label': 'Acorde', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') apply(input.value); } });
  const target = (s: Song): PlacedChord => s.sections[i].lines[j].chords[v.song.sections[i].lines[j].chords.indexOf(c)];
  const set = (name: string): void => { closeSheet(); edit(s => { const t = target(s); t.name = name; t.confidence = 1; delete t.suspect; delete t.raw; delete t.options; refreshKey(s); }); };
  const apply = (typed: string): void => { const n = toOriginal(typed, v); if (n) set(n); else say('Não reconheci esse acorde. Exemplos: D/F#, Am7(b5), Sol7.', true); };
  const picks = [...new Set([...(c.options ?? []), ...usedChords(v.song)])].filter(n => n !== c.name && parseChord(n)).slice(0, 10);
  const move = (d: number): void => { closeSheet(); edit(s => { const t = target(s); t.at = Math.max(0, t.at + d); }); };
  sheet(label(c.name, v),
    c.suspect && h('div', { class: 'ask' }, h('p', {}, c.raw ? `No papel parecia "${c.raw}".` : 'O leitor ficou em dúvida neste acorde.'), button('Está certo', () => set(c.name), 'main')),
    howTo(shown),
    h('details', { open: !!c.suspect || editing }, h('summary', {}, 'Corrigir'), h('div', { class: 'bar' }, input, button('Trocar', () => apply(input.value), 'main')),
      h('div', { class: 'picks' }, ...picks.map(n => button(label(n, v), () => set(n)))),
      h('div', { class: 'bar' }, button('◀ Mover', () => move(-1)), button('Mover ▶', () => move(1)), button('Apagar', () => { closeSheet(); edit(s => { const l = s.sections[i].lines[j]; l.chords.splice(v.song.sections[i].lines[j].chords.indexOf(c), 1); }); }))));
}
/** Tom estimado acompanha as correções; tom escrito no papel ou escolhido pela pessoa não muda sozinho. */
function refreshKey(s: Song): void { if (s.keySource === 'estimated') settleKey(s, null); }
function addChord(i: number, j: number, at: number): void {
  const v = current!, input = h('input', { autocapitalize: 'characters', autocomplete: 'off', placeholder: 'Ex.: D/F#', 'aria-label': 'Novo acorde', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') add(toOriginal(input.value, v)); } });
  const add = (n: string | null): void => { if (!n) { say('Não reconheci esse acorde.', true); return; } closeSheet(); edit(s => { s.sections[i].lines[j].chords.push({ at, name: n, confidence: 1 }); s.sections[i].lines[j].chords.sort((a, b) => a.at - b.at); refreshKey(s); }); };
  sheet('Novo acorde aqui', h('div', { class: 'bar' }, input, button('Pôr', () => add(toOriginal(input.value, v)), 'main')), h('div', { class: 'picks' }, ...usedChords(v.song).slice(0, 12).map(n => button(label(n, v), () => add(n)))));
  input.focus();
}
function textSheet(i: number, j: number): void {
  const input = h('input', { value: current!.song.sections[i].lines[j].text, 'aria-label': 'Letra' });
  sheet('Editar letra', input, button('Salvar', () => { closeSheet(); edit(s => { s.sections[i].lines[j] = retext(s.sections[i].lines[j], input.value.trimEnd()); }); }, 'main'),
    button('Apagar linha', () => { closeSheet(); edit(s => { s.sections[i].lines.splice(j, 1); }); }));
  input.focus();
}
function capoSheet(): void {
  const v = current!, key = songKey(v.song), chords = parsedChords(v.song).map(c => transposeChord(c, v.semis, key, v.prefer)), sounding = transposeKey(key, v.semis, v.prefer);
  const list = suggestSetups(chords, sounding);
  sheet('Capotraste e afinação', h('p', { class: 'tip' }, 'O som continua no mesmo tom. Muda só a forma que a mão faz.'),
    h('div', { class: 'opts' }, ...list.slice(0, 4).map((o, n) => h('button', { class: 'row', onclick: () => { if (o.tuning.id === 'std') { closeSheet(); change(x => { x.capo = o.capo; }); } else say('Afine todas as cordas meio tom abaixo e toque as formas desse tom.'); } },
      h('span', {}, h('b', {}, o.tuning.id === 'half' ? 'Afinar meio tom abaixo' : o.capo ? `Capo na ${o.capo}ª casa` : 'Sem capo'), h('small', {}, `formas de ${keyName(o.shapeKey, cfg.notation)}, ${o.barres < 0.02 ? 'sem pestana' : `pestana em ${Math.round(o.barres * 100)}%`}`)), n === 0 ? h('em', {}, 'mais fácil') : null))),
    dropDHelps(chords, sounding) && h('p', { class: 'tip' }, 'Essa música combina com a 6ª corda em Ré (D A D G B E).'),
    h('div', { class: 'picks' }, ...Array.from({ length: 10 }, (_, c) => button(c ? `${c}ª` : 'Sem', () => { closeSheet(); change(x => { x.capo = c; }); }, c === v.capo ? 'on' : ''))));
}
function moreSheet(): void {
  const v = current!, download = (name: string, text: string, type: string): void => { const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  const choice = <T extends string>(title: string, now: T, list: [T, string][], set: (x: T) => void): HTMLElement => h('div', {}, h('p', {}, title), h('div', { class: 'bar' }, ...list.map(([k, t]) => button(t, () => { set(k); db.saveSettings(cfg); renderSong(); moreSheet(); }, k === now ? 'on' : ''))));
  const file = v.song.title.replace(/[^\p{L}\d ]/gu, '').slice(0, 60) || 'musica', view = { semis: v.semis, capo: capoOf(v), prefer: v.prefer, notation: cfg.notation };
  const keyIn = h('input', { value: v.song.key, 'aria-label': 'Tom original' }), title = h('input', { value: v.song.title, 'aria-label': 'Título' }), artist = h('input', { value: v.song.artist, 'aria-label': 'Artista' });
  sheet('Opções',
    choice('Notas', cfg.notation, [['letters', 'C D E'], ['latin', 'Dó Ré Mi']], x => { cfg.notation = x; }),
    choice<Accidental>('Tons com # ou b', v.prefer, [['auto', 'Automático'], ['sharp', '♯'], ['flat', '♭']], x => { v.prefer = x; void save(v); }),
    h('div', {}, h('p', {}, 'Tamanho da letra'), h('div', { class: 'bar' }, button('A−', () => resize(-2)), button('A+', () => resize(2)))),
    h('details', {}, h('summary', {}, 'Título, artista e tom original'), title, artist, keyIn, button('Salvar', () => { const k = parseKey(keyIn.value); if (!k) { say('Tom inválido. Exemplos: D, F#m, Bb.', true); return; } closeSheet(); edit(s => { s.title = title.value.trim() || s.title; s.artist = artist.value.trim(); if (keyName(k) !== s.key) { s.key = keyName(k); s.keySource = 'user'; s.keyConfidence = 1; } }); renderList(); }, 'main')),
    h('div', {}, h('p', {}, 'Guardar cópia'), h('div', { class: 'bar' }, button('Texto', () => download(`${file}.txt`, toText(v.song, view), 'text/plain')), button('ChordPro', () => download(`${file}.cho`, toChordPro(v.song, view), 'text/plain')), button('JSON', () => download(`${file}.json`, JSON.stringify(v.song, null, 1), 'application/json')))),
    button('Apagar esta música', () => sheet('Apagar esta música?', h('p', {}, v.song.title), h('div', { class: 'bar' }, button('Apagar', () => { void db.remove(v.id); library = library.filter(x => x !== v); closeSheet(); show('songs'); renderList(); }, 'danger'), button('Voltar', moreSheet)))));
}
function resize(d: number): void { cfg.size = Math.max(12, Math.min(44, cfg.size + d)); db.saveSettings(cfg); $('body').style.setProperty('--fs', `${cfg.size}px`); $('stageBody').style.setProperty('--fs', `${cfg.size * 1.25}px`); }

// ================================================================ palco
let rolling = false, wake: WakeLockSentinel | null = null, pos = 0, last = 0;
async function stage(): Promise<void> {
  const v = current!; editing = false; show('stage'); renderStage(v); rolling = false; pos = 0; $('stageBody').scrollTop = 0; $('roll').textContent = '▶ Rolar';
  try { await document.documentElement.requestFullscreen(); } catch { /* iPhone e app não deixam: segue sem */ }
  await awake();
}
const awake = async (): Promise<void> => { try { wake = await navigator.wakeLock.request('screen'); } catch { wake = null; } };
function renderStage(v: db.Saved): void {
  $('stTitle').textContent = v.song.title; $('stKey').textContent = showKey(v.song, { semis: v.semis, prefer: v.prefer, notation: cfg.notation }) + (capoOf(v) ? ` · capo ${v.capo}` : '');
  renderField($('stField'), v); $('stageBody').style.setProperty('--fs', `${cfg.size * 1.25}px`);
  $('stageBody').replaceChildren(...body(v), h('div', { class: 'tail' })); $('time').textContent = clock(v.minutes);
}
const clock = (m: number): string => `${Math.floor(m)}:${String(Math.round((m % 1) * 60)).padStart(2, '0')}`;
/** A velocidade sai da duração da música: o texto inteiro passa nesse tempo, em qualquer tela e tamanho de letra. */
function tick(t: number): void {
  if (!rolling) return;
  const b = $('stageBody'), range = b.scrollHeight - b.clientHeight, dt = Math.min(100, t - last); last = t;
  if (Math.abs(b.scrollTop - pos) > 3) pos = b.scrollTop;               // a pessoa rolou com o dedo: continua de onde ela deixou
  pos += (range * dt) / (current!.minutes * 60_000); b.scrollTop = pos;
  if (pos >= range) { setRoll(false); return; }
  requestAnimationFrame(tick);
}
function setRoll(on: boolean): void { rolling = on; $('roll').textContent = on ? '❚❚ Parar' : '▶ Rolar'; if (on) { last = performance.now(); pos = $('stageBody').scrollTop; requestAnimationFrame(tick); } }
function leaveStage(): void { setRoll(false); void wake?.release(); wake = null; if (document.fullscreenElement) void document.exitFullscreen(); show('song'); renderSong(); }

// ================================================================ ouvir
let mic: Recording | null = null, timer = 0, lastClip: { samples: Float32Array; rate: number } | null = null;
async function listen(): Promise<void> {
  if (mic) { clearInterval(timer); const m = mic; mic = null; m.stop(); $('mic').textContent = 'Ouvir a música'; $('mic').className = 'main'; lastClip = { samples: m.samples(), rate: m.rate }; await hear(); return; }
  try { mic = await record(v => $('level').style.setProperty('--v', String(Math.min(1, v * 1.6)))); } catch { say('Sem acesso ao microfone. Abra pelo link no Chrome e toque em Permitir.', true); return; }
  $('mic').textContent = 'Parar'; $('mic').className = 'danger'; $('heard').replaceChildren(h('p', { class: 'tip' }, 'Ouvindo. O tom aparece em uns 10 segundos e vai firmando.'));
  let working = false;
  timer = window.setInterval(() => { if (!mic || working) return; const x = mic.samples(); if (x.length < 8 * mic.rate) return; working = true; lastClip = { samples: x, rate: mic.rate }; void hear().finally(() => (working = false)); }, 4000);
}
async function hear(): Promise<void> { if (!lastClip) return; try { renderHeard(await analyzeAudio(lastClip.samples, lastClip.rate)); } catch (e) { say((e as Error).message, true); } }
function renderHeard(a: Analysis): void {
  const nm = (k: string): string => keyName(parseKey(k)!, cfg.notation), cn = (n: string): string => chordName(parseChord(n)!, cfg.notation);
  if (!a.key) { $('heard').replaceChildren(...a.warnings.map(w => h('p', { class: 'tip' }, w))); return; }
  const key = parseKey(a.key)!, chords = a.chords.map(c => parseChord(c.name)!), sig = progressionSignature(chords, key);
  const like = chords.length > 5 ? library.map(v => ({ v, p: similar(sig, progressionSignature(parsedChords(v.song), songKey(v.song))) })).filter(x => x.p > 0.55).sort((x, y) => y.p - x.p).slice(0, 4) : [];
  const setup = cfg.instrument === 'violao' ? suggestSetups(chords, key)[0] : null;
  $('heard').replaceChildren(...[
    h('div', { class: 'card' }, h('small', {}, a.status === 'ok' ? 'Tom' : 'Palpite, continue ouvindo'), h('div', { class: 'bigkey' }, nm(a.key)), h('div', { class: 'conf' }, h('i', { style: `width:${Math.round(a.confidence * 100)}%` })),
      h('p', { class: 'tip' }, `Pode ser também: ${a.alternatives.slice(0, 2).map(x => nm(x.key)).join(' ou ')}. Afinação: Lá em ${a.tuning.a4.toFixed(0)} Hz.`), ...a.warnings.map(w => h('p', { class: 'tip warnp' }, w))),
    a.keys.length > 1 && h('div', { class: 'card' }, h('h2', {}, 'Mudança de tom'), ...a.keys.map(k => h('p', {}, `${clock(k.from / 60)} em ${nm(k.key)}`))),
    h('div', { class: 'card' }, h('h2', {}, a.loop.length ? 'Sequência que se repete' : 'Acordes ouvidos'), h('div', { class: 'seq' }, ...(a.loop.length ? a.loop : a.chords.slice(-12).map(c => c.name)).map(n => button(cn(n), () => infoSheet(n), isDiatonic(parseChord(n)!, key) ? 'chip hit' : 'chip'))),
      setup && setup.capo > 0 && h('p', { class: 'tip' }, `No violão: capo na ${setup.capo}ª casa, formas de ${keyName(setup.shapeKey, cfg.notation)}.`)),
    like.length > 0 && h('div', { class: 'card' }, h('h2', {}, 'Parecidas na sua biblioteca'), h('p', { class: 'tip' }, 'Pela sequência de acordes. Músicas diferentes podem ter a mesma.'), ...like.map(({ v }) => h('button', { class: 'row', onclick: () => { stopMic(); v.semis = nearest(songKey(v.song), key); void save(v); openSong(v); } }, h('span', {}, h('b', {}, v.song.title), h('small', {}, v.song.artist)), h('em', {}, `abrir em ${nm(a.key!)}`)))),
  ].filter(x => x !== false));
}
const nearest = (from: Key, to: Key): number => { let best = 0; for (let s = -5; s <= 6; s++) if (keyName(transposeKey(from, s)) === keyName(transposeKey(to, 0)) || (from.mode === to.mode && keyName(transposeKey(from, s, 'flat')) === keyName(to))) best = s; return best; };
function stopMic(): void { if (!mic) return; clearInterval(timer); mic.stop(); mic = null; $('mic').textContent = 'Ouvir a música'; $('mic').className = 'main'; }
/** Manda só 12 segundos. A chave do serviço fica no servidor, nunca aqui. */
async function identify(): Promise<void> {
  if (!cfg.server) { serverSheet(); return; }
  if (!lastClip) { say('Primeiro ouça uns 10 segundos da música.'); return; }
  const n = 12 * lastClip.rate, x = lastClip.samples.subarray(Math.max(0, lastClip.samples.length - n)), k = Math.max(1, Math.round(lastClip.rate / 16000)), y = new Float32Array(Math.floor(x.length / k));
  for (let i = 0; i < y.length; i++) { let s = 0; for (let j = 0; j < k; j++) s += x[i * k + j]; y[i] = s / k; }
  $('who').textContent = 'Procurando a gravação…';
  try {
    const r = await fetch(`${cfg.server.replace(/\/$/, '')}/v1/identify`, { method: 'POST', headers: { 'content-type': 'audio/wav', ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) }, body: writeWav(y, Math.round(lastClip.rate / k)) as BodyInit, signal: AbortSignal.timeout(15_000) });
    if (r.status === 401) throw new Error('senha do servidor errada');
    const o = await r.json() as Outcome;
    $('who').textContent = o.status === 'match' ? `${o.track.title}, de ${o.track.artist}` : o.status === 'no-match' ? 'Não achei essa gravação. Banda ao vivo quase nunca é reconhecida: o serviço compara com o disco.' : 'O serviço de identificação não respondeu.';
    if (o.status === 'match') { ($('q') as HTMLInputElement).value = o.track.title; renderList(); }
  } catch (e) { $('who').textContent = `Não consegui consultar: ${(e as Error).message}.`; }
}
function serverSheet(): void {
  const url = h('input', { value: cfg.server, placeholder: 'https://meu-servidor', inputmode: 'url', 'aria-label': 'Endereço do servidor' }), token = h('input', { value: cfg.token, type: 'password', placeholder: 'Senha do servidor', 'aria-label': 'Senha do servidor' });
  sheet('Reconhecer a gravação', h('p', {}, 'Dizer o nome da música, como o Shazam, depende de um serviço pago (AudD ou ACRCloud) e do servidor do projeto ligado. O tom e os acordes funcionam sem isso.'), url, token,
    button('Salvar', () => { if (url.value && !/^https:\/\/|^http:\/\/(localhost|127\.)/.test(url.value)) { say('Use um endereço https://', true); return; } cfg.server = url.value.trim(); cfg.token = token.value; db.saveSettings(cfg); closeSheet(); }, 'main'));
}

// ================================================================ navegação
type View = 'songs' | 'song' | 'stage' | 'listen';
function show(v: View): void {
  $('toast').className = '';
  for (const x of ['songs', 'song', 'stage', 'listen']) $(x).hidden = x !== v;
  $('nav').hidden = v === 'stage'; document.body.className = v; if (v !== 'listen') stopMic();
  $('navS').className = v === 'songs' || v === 'song' ? 'on' : ''; $('navL').className = v === 'listen' ? 'on' : '';
}
const click = (id: string, fn: () => void): void => $(id).addEventListener('click', fn);
const shift = (d: number): void => { change(v => { v.semis = v.semis + d > 12 ? v.semis - 11 : v.semis + d < -12 ? v.semis + 11 : v.semis + d; }); if (!$('stage').hidden) renderStage(current!); };
click('navS', () => { show('songs'); renderList(); }); click('navL', () => show('listen')); click('back', () => { show('songs'); renderList(); });
click('up', () => shift(1)); click('down', () => shift(-1)); click('stUp', () => shift(1)); click('stDown', () => shift(-1)); click('keyNow', () => change(v => { v.semis = 0; }));
click('ins', () => { cfg.instrument = cfg.instrument === 'violao' ? 'teclado' : 'violao'; db.saveSettings(cfg); renderSong(); });
click('capo', capoSheet); click('more', moreSheet); click('editB', () => { editing = !editing; renderSong(); }); click('undoB', () => { const p = undo.pop(); if (p) change(v => { v.song = JSON.parse(p) as Song; }); });
click('stageB', () => void stage()); click('stOut', leaveStage); click('roll', () => setRoll(!rolling)); click('stA', () => resize(2)); click('sta', () => resize(-2));
for (const [id, d] of [['slower', 0.25], ['faster', -0.25]] as const) click(id, () => { const v = current!; v.minutes = Math.max(0.5, Math.min(15, v.minutes + d)); $('time').textContent = clock(v.minutes); void save(v); });
click('stF', () => { $('stField').hidden = !$('stField').hidden; });
click('mic', () => void listen()); click('ident', () => void identify()); click('server', serverSheet); click('paste', pasteDialog); click('stopB', () => cancel?.abort());
for (const id of ['file', 'photo']) $(id).addEventListener('change', e => { const i = e.target as HTMLInputElement, f = [...i.files ?? []]; i.value = ''; void importFiles(f); });
$('sound').addEventListener('change', e => { const i = e.target as HTMLInputElement, f = i.files?.[0]; i.value = ''; if (!f) return; stopMic(); audio(); $('heard').replaceChildren(h('p', { class: 'tip' }, 'Analisando…')); void decode(f).then(x => { lastClip = x; return hear(); }, () => say('Não consegui abrir esse áudio.', true)); });
$('q').addEventListener('input', renderList);
$('veil').addEventListener('click', e => { if (e.target === $('veil')) closeSheet(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { if (!$('veil').hidden) closeSheet(); else if (!$('stage').hidden) leaveStage(); }
  if ($('stage').hidden || !$('veil').hidden) return;                    // pedal Bluetooth de virar página manda estas teclas
  const b = $('stageBody'), page = b.clientHeight * 0.8;
  if (['PageDown', 'ArrowDown', 'ArrowRight'].includes(e.key)) { e.preventDefault(); b.scrollBy({ top: page, behavior: 'smooth' }); }
  if (['PageUp', 'ArrowUp', 'ArrowLeft'].includes(e.key)) { e.preventDefault(); b.scrollBy({ top: -page, behavior: 'smooth' }); }
  if (e.key === ' ') { e.preventDefault(); setRoll(!rolling); }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !$('stage').hidden) void awake(); });
show('songs');
db.all().then(x => { library = x; renderList(); }, () => { renderList(); say('Este navegador não deixa salvar músicas (aba anônima?).', true); });
