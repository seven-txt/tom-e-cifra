import type { Analysis } from '../core/audio.ts';
import { progressionSignature, similar } from '../core/audio.ts';
import { dropDHelps, shapes, suggestSetups, TUNINGS } from '../core/guitar.ts';
import { chooseKeys, inversions, keyboardPart, writtenInversion } from '../core/keyboard.ts';
import { songsFromText } from '../core/layout.ts';
import { makeSnapshot, parseSnapshot, planImport, PRESETS, stamp, type SnapSong, type Snapshot } from '../core/snapshot.ts';
import { findChord, findLine, parsedChords, retext, settleKey, showChord, showKey, songChords, songKey, toChordPro, toText, usedChords, validateSong, withIds, words, type ChordRef, type PlacedChord, type Song, type SongLine, type VoicingSize } from '../core/song.ts';
import { chordName, harmonicField, isDiatonic, keyName, noteName, parseChord, parseKey, romanNumeral, transposeChord, transposeKey, type Accidental, type Key } from '../core/theory.ts';
import { keyLabel } from '../core/trust.ts';
import { importPdf, importPhotos, type ImportResult } from '../pipeline/import.ts';
import { writeWav } from '../server/wav.ts';
import { keepOffline, can, lost, type Offline } from './assets.ts';
import { $, h } from './dom.ts';
import { fretboard, keyboard } from './diagrams.ts';
import { analyzeAudio, audio, decode, env, openPdf, openPhoto, pagePicture, playNotes, record, type Recording } from './engines.ts';
import { api, RemoteError, type Api } from './remote.ts';
import * as db from './store.ts';
import { settle, sync, type Item, type Local } from './sync.ts';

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
    h('span', {}, h('b', {}, v.song.title), h('small', {}, [v.cloud.theirs ? 'mudou em dois aparelhos' : '', v.song.artist, v.photo ? 'folha em imagem' : '', v.song.warnings.length && songChords(v.song).some(c => c.suspect) ? 'conferir acordes' : ''].filter(Boolean).join(' · '))), h('em', {}, showKey(v.song, { semis: v.semis, prefer: v.prefer, notation: cfg.notation })))));
  if (hits.length > 80) $('list').append(h('p', { class: 'tip' }, `Mais ${hits.length - 80}. Digite parte do nome para achar.`));
  if (!library.length) $('list').append(h('p', { class: 'tip' }, 'Nenhuma música ainda. Abra um PDF, tire foto de uma folha ou cole a cifra de um site.'));
  else if (!hits.length) $('list').append(h('p', { class: 'tip' }, 'Nada com esse nome.'));
}
async function addSongs(songs: Song[]): Promise<db.Saved[]> {
  const id = (s: Song): string => flat(`${s.title}|${s.artist}|${songChords(s).length}`), have = new Set(library.map(v => id(v.song)));
  const fresh = songs.filter(s => { const k = id(s); if (have.has(k)) return false; have.add(k); return true; }).map(db.wrap);
  await db.put(fresh); library.push(...fresh); renderList(); syncSoon();
  return fresh;
}
let cancel: AbortController | null = null;
async function importFiles(files: File[]): Promise<void> {
  if (!files.length) return;
  cancel = new AbortController(); const { signal } = cancel, bar = $('busy');
  const show = (text: string, part: number): void => { bar.hidden = false; $('busyT').textContent = text; ($('busyP') as HTMLProgressElement).value = part; };
  const added: db.Saved[] = []; let read = 0; const problems: string[] = [];
  const refused: Sheet[] = [];
  const take = async (r: ImportResult, picture: (page: number) => Promise<Blob>): Promise<void> => {
    read += r.songs.length; added.push(...await addSongs(r.songs)); if (r.skipped.length) problems.push(`${r.skipped.length} páginas em imagem ficaram de fora`);
    for (const n of r.refused.slice(0, 20)) refused.push({ picture: await picture(n), draft: r.drafts.find(s => s.source.pages.includes(n)) });
  };
  /** Manda para o servidor quando a pessoa pediu isso ou quando falta a peça local. `false` = leia aqui mesmo. */
  const away = async (f: File): Promise<boolean> => {
    const here = f.type.startsWith('image/') ? can('photo') : can('pdf'); if (!cfg.server || (!cfg.remoteRead && here)) return false;
    show(`Enviando ${f.name}`, 0);
    try { await db.addJob({ id: await cloud().send('imports', f, f.name), kind: 'imports', name: f.name, file: f, since: Date.now() }); sentAway++; return true; }
    catch (e) { if (!here || !(e instanceof RemoteError) || e.status === 401) throw e; problems.push(`Li aqui mesmo: ${e.message}`); return false; }
  };
  let sentAway = 0;
  try {
    const photos: File[] = [];
    for (const f of files) {
      if (f.type.startsWith('image/')) { if (!await away(f)) photos.push(f); continue; }
      const title = f.name.replace(/\.\w{2,5}$/, '');
      if (/json$/i.test(f.name)) { const j = JSON.parse(await f.text()) as unknown; if ((j as { format?: string })?.format === 'galo-estudio') { await restore(parseSnapshot(j)); return; } added.push(...await addSongs((Array.isArray(j) ? j : [j]).map(validateSong))); read++; continue; }
      if (f.type.startsWith('text/') || /\.(txt|cho|pro|chordpro|crd)$/i.test(f.name)) { const s = songsFromText(await f.text(), title); read += s.length; added.push(...await addSongs(s)); continue; }
      if (await away(f)) continue;
      show(`Abrindo ${f.name}`, 0);
      const doc = await openPdf(await f.arrayBuffer());
      try { await take(await importPdf(doc, env, { title, signal, onProgress: (d, t, w) => show(w === 'text' ? `Lendo página ${d} de ${t}` : `Lendo imagem ${d + 1} de ${t} (mais demorado)`, d / t) }), n => pagePicture(doc, n)); } finally { void doc.loadingTask.destroy(); }
    }
    if (photos.length) {
      show('Preparando a foto', 0);
      const g = []; for (const f of photos) g.push(await openPhoto(f));
      await take(await importPhotos(g, env, { title: 'Foto', signal, onProgress: (d, t) => show(`Lendo foto ${d + 1} de ${t}`, d / t) }), async n => photos[n - 1]);
    }
    if (sentAway) { say('O servidor está lendo. Pode fechar o app, eu busco quando ficar pronto.'); void followJobs(); }
    if (refused.length) refusedSheet(refused, added.length);
    else if (!read) { if (!sentAway) say('Não achei acordes nesse arquivo.', true); }
    else if (added.length === 1) openSong(added[0]);
    else say([added.length ? `${added.length} músicas novas` : 'Essas músicas já estavam aqui', ...problems].join('. ') + '.');
  } catch (e) { if (!signal.aborted) say((e as Error).message || 'Não consegui ler esse arquivo.', true); } finally { bar.hidden = true; cancel = null; }
}
interface Sheet { picture: Blob; draft?: Song }
/** O leitor recusou a folha. Nada de cifra adivinhada: tirar outra foto, usar o próprio papel no palco ou digitar olhando para ele. */
function refusedSheet(list: Sheet[], others: number): void {
  const keep = async (x: Sheet, song?: Song): Promise<db.Saved> => { const v = { ...db.wrap(song ?? blank()), photo: x.picture }; await db.put([v]); library.push(v); renderList(); return v; };
  const blank = (): Song => ({ version: 1, title: `Folha ${new Date().toLocaleDateString('pt-BR')}`, artist: '', key: 'C', keySource: 'estimated', keyConfidence: 0, capo: 0, source: { type: 'ocr', pages: [1] }, sections: [], warnings: [] });
  const one = list.length === 1;
  sheet(one ? 'Não li esta folha com segurança' : `${list.length} folhas sem leitura segura`,
    h('p', {}, `Papel amassado, foto sem foco ou letra de mão. ${others ? `As outras ${others} músicas entraram.` : 'Prefiro não mostrar acorde errado.'}`),
    h('label', { class: 'btn main', for: 'photo', onclick: closeSheet }, 'Tirar outra foto'), h('p', { class: 'tip' }, 'Estique o papel numa mesa, sem sombra, e encha a tela com a folha.'),
    button(one ? 'Guardar a folha e tocar por ela' : 'Guardar as folhas e tocar por elas', () => { closeSheet(); void Promise.all(list.map(x => keep(x))).then(v => { if (one) openSong(v[0]); }); }),
    one && button('Digitar olhando a foto', () => { void keep(list[0]).then(v => { openSong(v); typeSheet(v); }); }),
    one && list[0].draft && button(`Ver mesmo assim (${songChords(list[0].draft).length} acordes, muitos errados)`, () => { closeSheet(); void keep(list[0], list[0].draft).then(openSong); }, 'link'));
}
function typeSheet(v: db.Saved): void {
  const t = h('textarea', { rows: 8, value: v.song.sections.length ? toText({ ...v.song, title: '', artist: '' }) : '', placeholder: 'G        D\nLetra da primeira linha' });
  sheet('Digitar olhando a foto', h('div', { class: 'peek' }, h('img', { src: pictureOf(v), alt: 'Folha original' })), t,
    button('Pronto', () => { const s = songsFromText(t.value, v.song.title)[0]; if (!s) { say('Não achei acordes no texto.', true); return; } closeSheet(); edit(() => ({ ...s, title: v.song.title, artist: v.song.artist })); }, 'main'));
}
const pictures = new WeakMap<Blob, string>();
const pictureOf = (v: db.Saved): string => { let u = pictures.get(v.photo!); if (!u) pictures.set(v.photo!, u = URL.createObjectURL(v.photo!)); return u; };
function pasteDialog(): void {
  const t = h('textarea', { rows: 10, placeholder: 'Cole aqui a cifra, com os acordes em cima da letra' });
  sheet('Colar cifra', t, button('Criar música', () => { const s = songsFromText(t.value, 'Música colada'); if (!s.length) { say('Não achei acordes no texto.', true); return; } closeSheet(); void addSongs(s).then(a => (a[0] ? openSong(a[0]) : say('Essa música já está aqui.'))); }, 'main'));
  t.focus();
}

// ================================================================ música
function openSong(v: db.Saved): void { current = v; editing = false; undo = []; show('song'); renderSong(); scrollTo(0, 0); }
function change(fn: (v: db.Saved) => void): void { if (!current) return; fn(current); void save(current); renderSong(); }
/** Mudou a música (e não só a vista): a edição entra na fila para o servidor, se houver um. */
const touch = (v: db.Saved): void => { v.song = withIds(v.song); v.rev++; v.cloud = { ...v.cloud, dirty: true }; syncSoon(); };
function edit(fn: (s: Song) => Song | void): void { if (!current) return; undo.push(JSON.stringify(current.song)); if (undo.length > 30) undo.shift(); change(v => { v.song = fn(v.song) ?? v.song; touch(v); }); }

function renderSong(): void {
  const v = current; if (!v) return;
  const key = songKey(v.song), now = transposeKey(key, v.semis, v.prefer), guitar = cfg.instrument === 'violao';
  $('title').textContent = v.song.title; $('artist').textContent = v.song.artist;
  $('keyNow').textContent = keyName(now, cfg.notation);
  $('keyInfo').textContent = v.semis ? `${v.semis > 0 ? '+' : '−'}${Math.abs(v.semis)}, original ${keyName(key, cfg.notation)}` : v.song.keySource === 'estimated' ? 'tom estimado' : 'tom original';
  const only = !!v.photo && !v.song.sections.length;                 // só a imagem: tom, desenhos e campo não se aplicam
  for (const id of ['toneBox', 'used', 'fieldBox', 'ins', 'editB']) $(id).hidden = only;
  const doubts = songChords(v.song).filter(c => c.suspect).length, notes = v.song.warnings.filter(w => !/leitura duvidosa/.test(w));
  $('warn').replaceChildren(...(doubts ? [h('p', {}, `${doubts} acorde(s) marcados com ? foram lidos com dúvida. Toque neles para conferir.`)] : []), ...notes.map(w => h('p', {}, w)), ...(v.cloud.theirs ? [h('p', {}, 'Esta música mudou em dois aparelhos. ', button('Escolher', () => conflictSheet(v)))] : []));
  $('warn').hidden = !$('warn').childNodes.length;
  $('capoBox').hidden = !guitar || only;
  if (guitar) $('capo').textContent = v.capo ? `Capo ${v.capo}ª casa` : 'Sem capo';
  $('ins').textContent = guitar ? 'Violão' : 'Teclado';
  $('editB').className = editing ? 'on' : ''; $('undoB').hidden = !editing || !undo.length;
  $('tip').hidden = !editing;
  renderField($('field'), v); renderUsed(v);
  $('body').style.setProperty('--fs', `${cfg.size}px`);
  $('body').style.setProperty('--zoom', String(cfg.size / 18));
  $('body').replaceChildren(...(v.photo ? [h('div', { class: 'bar' }, button(v.song.sections.length ? 'Digitar de novo' : 'Digitar olhando a foto', () => typeSheet(v)))] : []), ...body(v));
}
function body(v: db.Saved): HTMLElement[] {
  if (v.photo && !v.song.sections.length) return [h('img', { class: 'paper', src: pictureOf(v), alt: 'Folha original' })];
  return v.song.sections.map(sec => h('section', {}, sec.name && h('h3', {}, sec.name), ...sec.lines.map(l => lineView(v, l, { sectionId: sec.id!, lineId: l.id! }))));
}
type LineRef = Pick<ChordRef, 'sectionId' | 'lineId'>;
function lineView(v: db.Saved, l: SongLine, ref: LineRef): HTMLElement {
  if (l.kind === 'verbatim') return h('pre', {}, l.text);
  let at = 0;
  // o nome do acorde só alarga a palavra quando o próximo acorde está perto demais; senão a letra fica corrida
  const spots = l.chords.map(c => c.at).sort((a, b) => a - b), room = (c: PlacedChord): number => (spots.find(x => x > c.at) ?? Infinity) - c.at;
  const row = h('div', { class: `ln${l.chords.length ? ' has' : ''}${l.kind === 'chords' ? ' solo' : ''}` }, ...words(l).map(w => h('span', { class: 'w' }, ...w.map(p => {
    const start = at; at += p.text.length;
    return h('span', { class: 'p' }, l.chords.length ? h('b', { class: `${p.chord?.suspect ? 'doubt ' : ''}${p.chord && label(p.chord.name, v).length + 2 < room(p.chord) * 0.8 ? 'free' : ''}`, ...(p.chord ? { onclick: (e: Event) => { e.stopPropagation(); chordSheet(v, { ...ref, chordId: p.chord!.id! }); }, role: 'button', tabindex: 0 } : {}) }, p.chord ? label(p.chord.name, v) : '\u200b') : null,
      editing ? h('span', { class: 't' }, ...[...p.text].map((c, n) => h('i', { onclick: () => addChord(ref, start + n) }, c))) : h('span', { class: 't' }, p.text));
  }))));
  const melody = l.melody?.length && cfg.instrument === 'teclado' && !v.semis ? h('div', { class: 'mel' }, l.melody.join(' ')) : null;
  return h('div', { class: 'lw' }, melody, row, editing && h('button', { class: 'pen', 'aria-label': 'Editar letra desta linha', onclick: () => textSheet(ref) }, '✎'));
}
/** Campo harmônico no tom atual; acende os que a música usa. */
function renderField(box: HTMLElement, v: db.Saved): void {
  const key = transposeKey(songKey(v.song), v.semis - capoOf(v), v.prefer), used = new Set(parsedChords(v.song).map(c => romanNumeral(c, songKey(v.song))));
  box.replaceChildren(...harmonicField(key).map(d => h('button', { class: `chip${used.has(romanNumeral(d.triad, key)) ? ' hit' : ''}`, onclick: () => infoSheet(chordName(d.triad)) }, h('i', {}, d.roman), chordName(d.triad, cfg.notation))));
}
function renderUsed(v: db.Saved): void {
  const view = { semis: v.semis, capo: capoOf(v), prefer: v.prefer }, part = cfg.instrument === 'teclado' ? keyboardPart(v.song, view) : [];
  $('used').replaceChildren(...usedChords(v.song).slice(0, 14).map(n => {
    const name = showChord(n, songKey(v.song), view), text = label(n, v), sh = cfg.instrument === 'violao' ? shapes(parseChord(name)!)[0] : null, k = part.find(p => p.original === n);
    return h('button', { class: 'dia', onclick: () => infoSheet(name) }, h('b', {}, text), sh ? fretboard(sh, text, TUNINGS[0]) : k ? keyboard(k.voicing, cfg.notation, () => undefined) : null);
  }));
}

// ---------------------------------------------------------------- folhas que sobem
let sheetBack: HTMLElement | null = null;
function sheet(title: string, ...content: (Node | string | null | undefined | false)[]): void {
  sheetBack ??= document.activeElement as HTMLElement;
  $('sheet').replaceChildren(h('header', {}, h('h2', {}, title), button('Fechar', closeSheet)), ...content.filter((c): c is Node | string => !!c)); $('veil').hidden = false;
  $('sheet').querySelector('.inv.here')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}
function closeSheet(): void { $('veil').hidden = true; sheetBack?.focus?.(); sheetBack = null; }
/** Como tocar um acorde (nome em letras, já no tom da tela). */
function howTo(name: string, place?: { v: db.Saved; ref: ChordRef }): HTMLElement {
  const c = parseChord(name)!, box = h('div', { class: 'how' });
  if (cfg.instrument === 'violao') box.append(...shapes(c).slice(0, 5).map(sh => h('button', { class: 'dia', 'aria-label': 'Ouvir', onclick: () => playNotes(sh.frets.flatMap((f, i) => (f === null ? [] : [TUNINGS[0].midi[i] + f])), 0.03) }, fretboard(sh, name, TUNINGS[0]))));
  else {
    const size = place?.v.song.keyboard?.size ?? 'full', now = place && keyboardPart(place.v.song, { semis: place.v.semis, prefer: place.v.prefer }).find(p => p.ref.chordId === place.ref.chordId);
    const use = (inversion: 0 | 1 | 2 | 3 | null, all: boolean): void => { const { ref } = place!; closeSheet(); edit(x => chooseKeys(x, ref, inversion === null ? null : { inversion }, all)); };
    const written = writtenInversion(c);
    box.append(...inversions(c, size).map((v, i) => { const here = now?.voicing.inversion === i, k = i as 0 | 1 | 2 | 3; return h('div', { class: `inv${here ? ' here' : ''}` }, h('p', {}, h('b', {}, i ? `${i}ª inversão` : 'Posição fundamental'), ` Esquerda: ${noteName(v.left[0].note, cfg.notation)}`, button('Ouvir', () => playNotes([v.left[0].midi, ...v.right.map(n => n.midi)]))), keyboard(v, cfg.notation, m => playNotes([m])),
      place && h('div', { class: 'bar' }, here && now!.chosen ? button('Escolhida. Voltar ao automático', () => use(null, false), 'on') : button(here ? 'Fixar esta aqui' : 'Usar aqui', () => use(k, false)), button('Em todos iguais', () => use(k, true)))); }));
    if (written) box.append(h('p', { class: 'tip' }, `A cifra já pede ${written}ª inversão no baixo.`));
  }
  return box;
}
const infoSheet = (name: string): void => sheet(chordName(parseChord(name)!, cfg.notation), howTo(name));

/** Volta do que se vê (tom e capo da tela) para o tom original guardado. */
function toOriginal(typed: string, v: db.Saved): string | null {
  const c = parseChord(typed) ?? parseChord(typed, 'latin'); if (!c) return null;
  const shift = v.semis - capoOf(v); return chordName(transposeChord(c, -shift, transposeKey(songKey(v.song), shift, v.prefer)));
}
/** Aplica no acorde certo ou avisa que ele sumiu; nunca acerta o vizinho por engano. */
const MOVED = 'Esse trecho mudou enquanto você editava. Toque nele de novo.';
function onChord(ref: ChordRef, fn: (c: PlacedChord, s: Song) => void): void { closeSheet(); if (!current || !findChord(current.song, ref)) { say(MOVED, true); return; } edit(s => { fn(findChord(s, ref)!, s); }); }
function onLine(ref: LineRef, fn: (f: NonNullable<ReturnType<typeof findLine>>, s: Song) => void): void { closeSheet(); if (!current || !findLine(current.song, ref)) { say(MOVED, true); return; } edit(s => { fn(findLine(s, ref)!, s); }); }
function chordSheet(v: db.Saved, ref: ChordRef): void {
  const c = findChord(v.song, ref); if (!c) { say(MOVED, true); return; }
  const shown = showChord(c.name, songKey(v.song), { semis: v.semis, capo: capoOf(v), prefer: v.prefer });
  const input = h('input', { value: label(c.name, v), autocapitalize: 'characters', autocomplete: 'off', 'aria-label': 'Acorde', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') apply(input.value); } });
  const set = (name: string): void => onChord(ref, (t, s) => { t.name = name; t.confidence = 1; delete t.suspect; delete t.raw; delete t.options; delete t.keys; refreshKey(s); });
  const apply = (typed: string): void => { const n = toOriginal(typed, v); if (n) set(n); else say('Não reconheci esse acorde. Exemplos: D/F#, Am7(b5), Sol7.', true); };
  const picks = [...new Set([...(c.options ?? []), ...usedChords(v.song)])].filter(n => n !== c.name && parseChord(n)).slice(0, 10);
  const move = (d: number): void => onChord(ref, t => { t.at = Math.max(0, t.at + d); });
  sheet(label(c.name, v),
    c.suspect && h('div', { class: 'ask' }, h('p', {}, c.raw ? `No papel parecia "${c.raw}".` : 'O leitor ficou em dúvida neste acorde.'), button('Está certo', () => set(c.name), 'main')),
    howTo(shown, { v, ref }),
    h('details', { open: !!c.suspect || editing }, h('summary', {}, 'Corrigir'), h('div', { class: 'bar' }, input, button('Trocar', () => apply(input.value), 'main')),
      h('div', { class: 'picks' }, ...picks.map(n => button(label(n, v), () => set(n)))),
      h('div', { class: 'bar' }, button('◀ Mover', () => move(-1)), button('Mover ▶', () => move(1)), button('Apagar', () => onLine(ref, f => { f.line.chords = f.line.chords.filter(x => x.id !== ref.chordId); })))));
}
/** Tom estimado acompanha as correções; tom escrito no papel ou escolhido pela pessoa não muda sozinho. */
function refreshKey(s: Song): void { if (s.keySource === 'estimated') settleKey(s, null); }
function addChord(ref: LineRef, at: number): void {
  const v = current!, input = h('input', { autocapitalize: 'characters', autocomplete: 'off', placeholder: 'Ex.: D/F#', 'aria-label': 'Novo acorde', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') add(toOriginal(input.value, v)); } });
  const add = (n: string | null): void => { if (!n) { say('Não reconheci esse acorde.', true); return; } onLine(ref, (f, s) => { f.line.chords.push({ at, name: n, confidence: 1 }); f.line.chords.sort((a, b) => a.at - b.at); refreshKey(s); }); };
  sheet('Novo acorde aqui', h('div', { class: 'bar' }, input, button('Pôr', () => add(toOriginal(input.value, v)), 'main')), h('div', { class: 'picks' }, ...usedChords(v.song).slice(0, 12).map(n => button(label(n, v), () => add(n)))));
  input.focus();
}
function textSheet(ref: LineRef): void {
  const input = h('input', { value: findLine(current!.song, ref)?.line.text ?? '', 'aria-label': 'Letra' });
  sheet('Editar letra', input, button('Salvar', () => onLine(ref, f => { f.section.lines[f.at] = retext(f.line, input.value.trimEnd()); }), 'main'),
    button('Apagar linha', () => onLine(ref, f => { f.section.lines.splice(f.at, 1); })));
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
    cfg.instrument === 'teclado' && choice<VoicingSize>('Mão direita no teclado', v.song.keyboard?.size ?? 'full', (cfg.presets ?? PRESETS).map(p => [p.size, p.label]), x => { edit(s => ({ ...s, keyboard: { size: x } })); }),
    h('div', {}, h('p', {}, 'Tamanho da letra'), h('div', { class: 'bar' }, button('A−', () => resize(-2)), button('A+', () => resize(2)))),
    h('details', {}, h('summary', {}, 'Título, artista e tom original'), title, artist, keyIn, button('Salvar', () => { const k = parseKey(keyIn.value); if (!k) { say('Tom inválido. Exemplos: D, F#m, Bb.', true); return; } closeSheet(); edit(s => { s.title = title.value.trim() || s.title; s.artist = artist.value.trim(); if (keyName(k) !== s.key) { s.key = keyName(k); s.keySource = 'user'; s.keyConfidence = 1; } }); renderList(); }, 'main')),
    h('div', {}, h('p', {}, 'Guardar cópia'), h('div', { class: 'bar' }, button('Texto', () => download(`${file}.txt`, toText(v.song, view), 'text/plain')), button('ChordPro', () => download(`${file}.cho`, toChordPro(v.song, view), 'text/plain')), button('JSON', () => download(`${file}.json`, JSON.stringify(v.song, null, 1), 'application/json')))),
    button('Apagar esta música', () => sheet('Apagar esta música?', h('p', {}, v.song.title), h('div', { class: 'bar' }, button('Apagar', () => { void db.remove(v).then(syncSoon); library = library.filter(x => x !== v); closeSheet(); show('songs'); renderList(); }, 'danger'), button('Voltar', moreSheet)))));
}
function resize(d: number): void { cfg.size = Math.max(12, Math.min(44, cfg.size + d)); db.saveSettings(cfg); $('body').style.setProperty('--fs', `${cfg.size}px`); $('stageBody').style.setProperty('--fs', `${cfg.size * 1.25}px`); for (const id of ['body', 'stageBody']) $(id).style.setProperty('--zoom', String(cfg.size / 18)); }

// ================================================================ palco
let rolling = false, wake: WakeLockSentinel | null = null, pos = 0, last = 0;
async function stage(): Promise<void> {
  const v = current!; editing = false; show('stage'); renderStage(v); rolling = false; pos = 0; $('stageBody').scrollTop = 0; $('roll').textContent = '▶ Rolar';
  try { await document.documentElement.requestFullscreen(); } catch { /* iPhone e app não deixam: segue sem */ }
  await awake();
}
const awake = async (): Promise<void> => { try { wake = await navigator.wakeLock.request('screen'); } catch { wake = null; } };
function renderStage(v: db.Saved): void {
  const only = !!v.photo && !v.song.sections.length; for (const id of ['stDown', 'stUp', 'stKey', 'stField', 'stF']) $(id).hidden = only;
  $('stTitle').textContent = v.song.title; $('stKey').textContent = showKey(v.song, { semis: v.semis, prefer: v.prefer, notation: cfg.notation }) + (capoOf(v) ? ` · capo ${v.capo}` : '');
  $('stageBody').style.setProperty('--zoom', String(cfg.size / 18)); renderField($('stField'), v); $('stageBody').style.setProperty('--fs', `${cfg.size * 1.25}px`);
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
/** Gravação aberta pode ser analisada no servidor; microfone ao vivo é sempre aqui, porque não pode esperar rede. */
async function hearAway(name: string): Promise<boolean> {
  if (!cfg.server || !cfg.remoteRead || !lastClip) return false;
  const k = Math.max(1, Math.floor(lastClip.rate / 22050)), y = new Float32Array(Math.floor(lastClip.samples.length / k));
  for (let i = 0; i < y.length; i++) { let q = 0; for (let j = 0; j < k; j++) q += lastClip.samples[i * k + j]; y[i] = q / k; }
  try { const file = new Blob([writeWav(y, Math.round(lastClip.rate / k)) as BlobPart]); await db.addJob({ id: await cloud().send('analyses', file, name), kind: 'analyses', name, file, since: Date.now() }); void followJobs(); return true; } catch { return false; }
}
function renderHeard(a: Analysis): void {
  const nm = (k: string): string => keyName(parseKey(k)!, cfg.notation), cn = (n: string): string => chordName(parseChord(n)!, cfg.notation);
  if (!a.key) { $('heard').replaceChildren(...a.warnings.map(w => h('p', { class: 'tip' }, w))); return; }
  const key = parseKey(a.key)!, chords = a.chords.map(c => parseChord(c.name)!), sig = progressionSignature(chords, key);
  const like = chords.length > 5 ? library.map(v => ({ v, p: similar(sig, progressionSignature(parsedChords(v.song), songKey(v.song))) })).filter(x => x.p > 0.55).sort((x, y) => y.p - x.p).slice(0, 4) : [];
  const setup = cfg.instrument === 'violao' ? suggestSetups(chords, key)[0] : null, sure = keyLabel(a.confidence);
  $('heard').replaceChildren(...[
    h('div', { class: 'card' }, ...(sure === 'guess' ? [h('small', {}, 'Ainda não dá para afirmar. Teste os dois:'), h('div', { class: 'bar' }, ...[a.key, a.alternatives[0]?.key].filter(k => !!k).map(k => h('div', { class: 'maybe' }, nm(k!))))]
      : [h('small', {}, sure === 'firm' ? 'Tom' : 'Tom provável, confira tocando'), h('div', { class: 'bigkey' }, nm(a.key))]), h('div', { class: 'conf' }, h('i', { style: `width:${Math.round(a.confidence * 100)}%` })),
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
    const o = await cloud().identify(new Blob([writeWav(y, Math.round(lastClip.rate / k)) as BlobPart]));
    $('who').textContent = o.status === 'match' ? `${o.track.title}, de ${o.track.artist}` : o.status === 'no-match' ? 'Não achei essa gravação. Banda ao vivo quase nunca é reconhecida: o serviço compara com o disco.'
      : { 'not-configured': 'O servidor está sem a chave do AudD ou ACRCloud.', budget: 'O limite de consultas de hoje acabou.', busy: 'Esse trecho já está sendo consultado.', unconfirmed: 'O serviço não confirmou esse trecho. Grave outro.', 'provider-error': 'O serviço de identificação falhou. Tente de novo.' }[o.reason];
    if (o.status === 'match') { ($('q') as HTMLInputElement).value = o.track.title; renderList(); }
  } catch (e) { $('who').textContent = `Não consegui consultar: ${(e as Error).message}.`; }
}

// ================================================================ cópia entre máquinas
const toData = (b: Blob): Promise<string> => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(r.error); r.readAsDataURL(b); });
const fromData = (d: string): Blob => new Blob([Uint8Array.from(atob(d.slice(d.indexOf(',') + 1)), c => c.charCodeAt(0))], { type: d.slice(5, d.indexOf(';')) });
const viewOf = (v: db.Saved): SnapSong['view'] => ({ semis: v.semis, capo: v.capo, prefer: v.prefer, minutes: v.minutes });
async function exportAll(): Promise<void> {
  const songs: SnapSong[] = []; for (const v of library) songs.push({ id: v.id, song: v.song, view: viewOf(v), ...(v.photo ? { photo: await toData(v.photo) } : {}) });
  const text = JSON.stringify(makeSnapshot(songs, cfg.presets ?? PRESETS, cfg), null, 1);
  for (const v of library) v.base = stamp(v.song);                      // daqui em diante dá para saber o que mudou depois desta cópia
  await db.put(library);
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: `estudio-${new Date().toISOString().slice(0, 10)}.json` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  say(`${songs.length} música(s) exportadas. A senha do servidor não vai no arquivo.`);
}
const unpack = (e: SnapSong, clean: boolean): db.Saved => ({ ...db.wrap(e.song), id: e.id, ...e.view, base: stamp(e.song), cloud: { version: null, dirty: !clean }, ...(e.photo ? { photo: fromData(e.photo) } : {}) });
async function restore(s: Snapshot): Promise<void> {
  const empty = !library.length, plan = planImport(library, s.songs), added = plan.add.map(e => unpack(e, false)), changed: db.Saved[] = [];
  for (const e of plan.both) { const c = unpack({ ...e, song: { ...e.song, title: `${e.song.title} (da cópia)` } }, false); c.id = db.wrap(e.song).id; added.push(c); const v = library.find(x => x.id === e.id)!; v.base = stamp(e.song); changed.push(v); }      // já vista: importar o mesmo arquivo de novo não cria outra
  for (const e of plan.update) { const v = library.find(x => x.id === e.id)!; Object.assign(v, e.view, { song: e.song, base: stamp(e.song) }, e.photo ? { photo: fromData(e.photo) } : {}); touch(v); changed.push(v); }
  await db.put([...added, ...changed]); library.push(...added);
  if (empty) { Object.assign(cfg, s.prefs, { presets: s.presets }); db.saveSettings(cfg); }
  renderList(); syncSoon();
  say([plan.add.length && `${plan.add.length} nova(s)`, plan.update.length && `${plan.update.length} atualizada(s)`, plan.both.length && `${plan.both.length} mudaram dos dois lados: ficaram as duas`, plan.keep.length && `${plan.keep.length} já estavam em dia`].filter(Boolean).join('. ') || 'A cópia está vazia.');
}
/** Só no primeiro uso, com o aparelho vazio. Apagar as músicas depois não traz o seed de volta. */
async function plant(): Promise<void> {
  const raw = $('seed').textContent ?? ''; if (cfg.seeded) return;
  if (!library.length && raw && !(await db.gone()).length) {
    const s = parseSnapshot(JSON.parse(raw)), list = s.songs.map(e => unpack(e, true));      // clean: exemplo intocado não sobe para o servidor
    await db.put(list); library.push(...list); Object.assign(cfg, s.prefs, { presets: s.presets });
  }
  cfg.seeded = true; db.saveSettings(cfg);
}

// ================================================================ servidor (opcional)
const cloud = (): Api => api(cfg.server, cfg.token);
/** O que a sincronização enxerga deste aparelho. Folha só em imagem fica de fora: não há cifra para mandar. */
const local: Local = {
  items: () => library.filter(v => v.song.sections.length).map(v => ({ id: v.id, song: v.song, cloud: v.cloud, rev: v.rev })),
  async update(id, rev, c) { const v = library.find(x => x.id === id); if (!v || v.rev !== rev) return false; if (c.song) v.song = withIds(c.song); v.cloud = c.cloud; await db.put([v]); if (v === current && c.song) { undo = []; repaint(); } return true; },
  async add(id, song, version) { const v = { ...db.wrap(song), id, cloud: { version, dirty: false } }; await db.put([v]); library.push(v); },
  async drop(id) { const v = library.find(x => x.id === id); if (!v) return; await db.remove(v, false); library = library.filter(x => x !== v); if (v === current) { current = null; closeSheet(); if (!$('song').hidden || !$('stage').hidden) { show('songs'); say('Esta música foi apagada em outro aparelho.'); } } },
  gone: db.gone, forget: async id => { await db.forget(id); },
  epoch: () => cfg.epoch, setEpoch(e) { cfg.epoch = e; db.saveSettings(cfg); },
};
const repaint = (): void => { if (!$('stage').hidden) renderStage(current!); else if (!$('song').hidden) { closeSheet(); renderSong(); } };
let syncing = false, again = false, syncTimer = 0, cloudNote = '';
function syncSoon(): void { renderCloud(); if (!cfg.server || !cfg.share) return; clearTimeout(syncTimer); syncTimer = window.setTimeout(() => void syncNow(), 1500); }
async function syncNow(): Promise<void> {
  if (!cfg.server || !cfg.share) return;
  if (syncing) { again = true; return; }                                // nunca duas ao mesmo tempo
  syncing = true; renderCloud();
  try { await sync(local, cloud()); cloudNote = ''; } catch (e) { cloudNote = e instanceof RemoteError && !e.status ? 'sem internet' : (e as Error).message; }
  syncing = false; renderList(); renderCloud(); if (current && !$('song').hidden) renderSong();
  if (again) { again = false; syncSoon(); }
}
function renderCloud(): void {
  const b = $('cloud'), on = !!cfg.server && cfg.share, wait = local.items().filter(i => i.cloud.dirty && !i.cloud.theirs).length, open = library.filter(v => v.cloud.theirs).length;
  b.hidden = !on; if (!on) return;
  b.textContent = syncing ? 'Sincronizando…' : open ? `${open} música(s) mudaram em dois aparelhos: escolher` : cloudNote ? `Guardado aqui. ${wait ? `${wait} para enviar` : 'Nada para enviar'} (${cloudNote})` : wait ? `${wait} para enviar` : 'Tudo sincronizado';
}
function conflictSheet(v: db.Saved): void {
  const t = v.cloud.theirs!, brief = (s: Song): string => `${s.title}, tom ${keyName(songKey(s), cfg.notation)}, ${songChords(s).length} acordes`;
  const pick = (choice: 'mine' | 'theirs'): void => {
    closeSheet(); const r = settle({ id: v.id, song: v.song, cloud: v.cloud, rev: v.rev } satisfies Item, choice);
    void (r === 'drop' ? local.drop(v.id) : local.update(v.id, v.rev, r)).then(() => { renderList(); if (v === current && !$('song').hidden) renderSong(); syncSoon(); });
  };
  sheet('Qual versão fica?', h('p', {}, `Neste aparelho: ${brief(v.song)}.`), h('p', {}, t.song ? `No outro: ${brief(t.song)}.` : 'No outro aparelho ela foi apagada.'),
    button('Ficar com a deste aparelho', () => pick('mine'), 'main'), button(t.song ? 'Ficar com a do outro' : 'Apagar aqui também', () => pick('theirs')),
    t.song && button('Guardar as duas', () => { const other = { ...t.song!, title: `${t.song!.title} (outro aparelho)` }; void addSongs([other]).then(() => pick('mine')); }));
}
/** Trabalhos que o servidor está fazendo. Ficam gravados no aparelho: fechar o app não perde o resultado. */
let following = false;
async function followJobs(): Promise<void> {
  if (following || !cfg.server) return; following = true;
  let pause = 1000;
  try {
    for (let list = await db.jobs(); list.length; list = await db.jobs()) {
      for (const p of list) {
        let j: Awaited<ReturnType<Api['job']>>;
        try { j = await cloud().job(p.id); } catch (e) { if (e instanceof RemoteError && e.status === 404) { await db.endJob(p.id); say(`O servidor não tem mais ${p.name}. Abra o arquivo de novo.`, true); continue; } return; }      // sem internet: volta no evento online
        if (j.status === 'queued' || j.status === 'running') { $('busy').hidden = false; $('busyT').textContent = `O servidor está lendo ${p.name}`; ($('busyP') as HTMLProgressElement).value = j.progress; continue; }
        await db.endJob(p.id); $('busy').hidden = true; pause = 1000;
        if (j.status === 'failed') { say(`${p.name}: ${j.error}`, true); continue; }
        if (p.kind === 'analyses') { show('listen'); renderHeard(j.result as Analysis); continue; }
        const r = j.result as ImportResult, added = await addSongs(r.songs.map(validateSong));
        const doc = r.refused.length && !p.file.type.startsWith('image/') && can('pdf') ? await openPdf(await p.file.arrayBuffer()) : null, bad: Sheet[] = [];
        for (const n of r.refused.slice(0, 20)) if (doc || p.file.type.startsWith('image/')) bad.push({ picture: doc ? await pagePicture(doc, n) : p.file, draft: r.drafts.find(s => s.source.pages.includes(n)) });
        void doc?.loadingTask.destroy();
        if (bad.length) refusedSheet(bad, added.length); else say(added.length ? `${added.length} música(s) de ${p.name}` : `Nada novo em ${p.name}.`);
      }
      await new Promise(ok => setTimeout(ok, pause)); pause = Math.min(15_000, pause * 1.5);
    }
  } finally { following = false; $('busy').hidden = !cancel; }
}
function serverSheet(): void {
  const url = h('input', { value: cfg.server, placeholder: 'https://meu-servidor', inputmode: 'url', 'aria-label': 'Endereço do servidor' }), token = h('input', { value: cfg.token, type: 'password', placeholder: 'Senha do servidor', 'aria-label': 'Senha do servidor' });
  const check = (text: string, on: boolean): [HTMLElement, HTMLInputElement] => { const i = h('input', { type: 'checkbox', checked: on }); return [h('label', { class: 'check' }, i, text), i]; };
  const [shareL, share] = check('Sincronizar minhas músicas entre aparelhos (as letras vão para o servidor)', cfg.share), [readL, read] = check('Ler PDF, foto e gravação no servidor', cfg.remoteRead);
  const store = async (): Promise<void> => {
    const next = url.value.trim().replace(/\/+$/, '');
    if (next && !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(next)) { say('Use um endereço https://', true); return; }
    if (next && new URL(next).origin !== db.allowed) {                  // endereço novo: a página só pode falar com ele depois de recarregar com a política dele
      Object.assign(cfg, { server: next, token: token.value, share: share.checked, remoteRead: read.checked, confirm: true }); db.saveSettings(cfg); db.carryToken(token.value); location.reload(); return;
    }
    if (next) try { await api(next, token.value).list(); } catch (e) { say(`Não conectei: ${(e as Error).message}.`, true); return; }
    Object.assign(cfg, { server: next, token: token.value, share: share.checked, remoteRead: read.checked }); db.saveSettings(cfg); closeSheet(); say(next ? 'Servidor conectado.' : 'Servidor desligado. Tudo continua neste aparelho.'); renderCloud(); void syncNow(); void followJobs();
  };
  sheet('Servidor', h('p', {}, 'Opcional. Serve para dizer o nome da gravação (com conta no AudD ou ACRCloud), sincronizar aparelhos e ler arquivos pesados. Sem ele, o resto funciona igual.'), url, token,
    db.sharedHost() && h('p', { class: 'tip' }, 'Neste endereço de teste a senha não fica guardada: outras páginas do mesmo site poderiam ler.'), shareL, readL, button('Salvar', () => void store(), 'main'));
}
/** Cópia incompleta do app: diz o que ficou sem funcionar e oferece baixar a página inteira de novo. */
function renderLost(): void {
  const parts = lost(), box = $('lost'); box.hidden = !parts.length; if (!parts.length) return;
  box.replaceChildren(h('p', {}, `Esta cópia do app veio incompleta. Sem funcionar: ${parts.join(', ')}. Suas músicas, a transposição e o palco continuam.`), button('Completar com internet', () => void repair()));
}
async function repair(): Promise<void> {
  if (!navigator.onLine) { say('Precisa de internet para completar.', true); return; }
  for (const r of await navigator.serviceWorker?.getRegistrations() ?? []) if (r.scope.endsWith('/estudio.html') && location.href.startsWith(r.scope)) await r.unregister();
  await fetch(location.href, { cache: 'reload' }).catch(() => undefined); location.reload();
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
click('capo', capoSheet); click('more', moreSheet); click('editB', () => { editing = !editing; renderSong(); }); click('undoB', () => { const p = undo.pop(); if (p) change(v => { v.song = JSON.parse(p) as Song; touch(v); }); });
click('stageB', () => void stage()); click('stOut', leaveStage); click('roll', () => setRoll(!rolling)); click('stA', () => resize(2)); click('sta', () => resize(-2));
for (const [id, d] of [['slower', 0.25], ['faster', -0.25]] as const) click(id, () => { const v = current!; v.minutes = Math.max(0.5, Math.min(15, v.minutes + d)); $('time').textContent = clock(v.minutes); void save(v); });
click('stF', () => { $('stField').hidden = !$('stField').hidden; });
click('mic', () => void listen()); click('ident', () => void identify()); click('server', serverSheet); click('export', () => void exportAll().catch((e: Error) => say(e.message, true))); click('share', serverSheet);
$('restore').addEventListener('change', e => { const i = e.target as HTMLInputElement, f = i.files?.[0]; i.value = ''; if (f) void f.text().then(t => restore(parseSnapshot(JSON.parse(t)))).catch((err: Error) => say(err instanceof SyntaxError ? 'Esse arquivo não é um JSON.' : err.message, true)); });
click('cloud', () => { const v = library.find(x => x.cloud.theirs); if (v) conflictSheet(v); else void syncNow(); }); click('paste', pasteDialog); click('stopB', () => cancel?.abort());
for (const id of ['file', 'photo']) $(id).addEventListener('change', e => { const i = e.target as HTMLInputElement, f = [...i.files ?? []]; i.value = ''; void importFiles(f); });
$('sound').addEventListener('change', e => { const i = e.target as HTMLInputElement, f = i.files?.[0]; i.value = ''; if (!f) return; stopMic(); audio(); $('heard').replaceChildren(h('p', { class: 'tip' }, 'Analisando…')); void decode(f).then(async x => { lastClip = x; if (!await hearAway(f.name)) await hear(); }, () => say('Não consegui abrir esse áudio.', true)); });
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
renderLost();
const OFFLINE: Record<Offline, string> = { file: 'Pronto para usar sem internet.', saved: 'Guardado neste aparelho. Abre sem internet.', 'page-only': 'Este navegador não guardou o app: sem internet, não feche esta aba.' };
void keepOffline().then(k => { $('offline').textContent = OFFLINE[k]; });
db.all().then(async x => {
  library = x; await plant().catch((e: Error) => say(e.message, true)); renderList();
  if (cfg.confirm) { cfg.confirm = false; db.saveSettings(cfg); show('listen'); serverSheet(); ($('sheet').querySelector('button.main') as HTMLButtonElement).click(); return; }      // voltou da recarga: testa a conexão
  void syncNow(); void followJobs();
}, (e: Error) => { renderList(); say(/abas/.test(e?.message) ? e.message : 'Este navegador não deixa salvar músicas (aba anônima?).', true); });
addEventListener('online', () => { void syncNow(); void followJobs(); });
