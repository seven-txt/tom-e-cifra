/**
 * Fotografia do estado do app num JSON: serve de seed no primeiro uso e de cópia entre máquinas.
 * Nunca leva senha nem endereço de servidor, e nunca muda o que a tela pode afirmar: os cortes de confiança são do código.
 */
import { CALIBRATION } from './calibration.ts';
import { validateSong, withIds, type Song, type VoicingSize } from './song.ts';
import type { Accidental, Notation } from './theory.ts';

export interface ViewState { semis: number; capo: number; prefer: Accidental; minutes: number }
export interface SnapSong { id: string; song: Song; view: ViewState; photo?: string }           // photo: data:image/…;base64
export interface Preset { label: string; size: VoicingSize }
export interface Prefs { instrument: 'violao' | 'teclado'; notation: Notation; size: number }
export interface Snapshot { format: 'galo-estudio'; version: 1; created: string; songs: SnapSong[]; presets: Preset[]; prefs: Prefs; trust: typeof CALIBRATION }

export const PRESETS: Preset[] = [{ label: 'Completo', size: 'full' }, { label: 'Tríade', size: 'triad' }, { label: 'Tétrade', size: 'tetrad' }, { label: 'Acompanhar a voz (3ª e 7ª)', size: 'shell' }];
export const makeSnapshot = (songs: SnapSong[], presets: Preset[], prefs: Prefs, created = new Date().toISOString()): Snapshot =>
  ({ format: 'galo-estudio', version: 1, created, songs: songs.map(s => ({ id: s.id, song: withIds(s.song), view: { ...s.view }, ...(s.photo ? { photo: s.photo } : {}) })), presets, prefs: { instrument: prefs.instrument, notation: prefs.notation, size: prefs.size }, trust: CALIBRATION });

/** Confere tudo antes de devolver qualquer coisa: arquivo com um defeito não entra pela metade. */
export function parseSnapshot(x: unknown): Snapshot {
  const bad = (where: string): never => { throw new Error(`cópia inválida: ${where}`); }, s = x as Snapshot, num = (v: unknown, lo: number, hi: number): boolean => typeof v === 'number' && v >= lo && v <= hi;
  if (s?.format !== 'galo-estudio') bad('não é um arquivo exportado pelo Estúdio');
  if (s.version !== 1) bad('feita por uma versão mais nova do app');
  if (!Array.isArray(s.songs) || s.songs.length > 20_000) bad('songs');
  const seen = new Set<string>();
  const songs = s.songs.map((e, i): SnapSong => {
    const at = `songs[${i}]`, v = e?.view;
    if (typeof e?.id !== 'string' || !/^[\w-]{1,64}$/.test(e.id) || seen.has(e.id)) bad(`${at}.id`); seen.add(e.id);
    if (!v || !num(v.semis, -12, 12) || !Number.isInteger(v.semis) || !num(v.capo, 0, 11) || !Number.isInteger(v.capo) || !num(v.minutes, 0.5, 15) || !['auto', 'sharp', 'flat'].includes(v.prefer)) bad(`${at}.view`);
    if (e.photo !== undefined && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/.test(e.photo)) bad(`${at}.photo`);
    let song!: Song; try { song = withIds(validateSong(e.song)); } catch (err) { bad(`${at}: ${(err as Error).message}`); }
    return { id: e.id, song, view: { semis: v.semis, capo: v.capo, prefer: v.prefer, minutes: v.minutes }, ...(e.photo ? { photo: e.photo } : {}) };
  });
  if (!Array.isArray(s.presets) || s.presets.length > 20 || s.presets.some(p => typeof p?.label !== 'string' || p.label.length > 60 || !['triad', 'tetrad', 'full', 'shell'].includes(p.size))) bad('presets');
  const p = s.prefs; if (!p || !['violao', 'teclado'].includes(p.instrument) || !['letters', 'latin'].includes(p.notation) || !num(p.size, 12, 44)) bad('prefs');
  if (!s.trust?.key || !['synthetic', 'real'].includes(s.trust.key.basis)) bad('trust');
  return { ...s, songs };
}

/** Marca do conteúdo (53 bits). Só compara versões da mesma música; não é segurança. */
export function stamp(song: Song): string {
  let a = 0xdeadbeef, b = 0x41c6ce57; const t = JSON.stringify(withIds(song));
  for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
/** `base` = marca do conteúdo na última vez que esta música foi exportada ou importada aqui. */
export interface Here { id: string; song: Song; base?: string }
export interface Plan { add: SnapSong[]; update: SnapSong[]; both: SnapSong[]; keep: string[] }
/**
 * Junta sem sobrescrever edição. Só atualiza a música que não mudou aqui desde a última troca;
 * se mudou dos dois lados, ou não dá para saber, entram as duas.
 */
export function planImport(here: Here[], incoming: SnapSong[]): Plan {
  const mine = new Map(here.map(h => [h.id, h])), plan: Plan = { add: [], update: [], both: [], keep: [] };
  for (const e of incoming) {
    const h = mine.get(e.id); if (!h) { plan.add.push(e); continue; }
    const now = stamp(h.song), next = stamp(e.song);
    if (now === next || h.base === next) plan.keep.push(e.id);
    else (h.base === now ? plan.update : plan.both).push(e);
  }
  return plan;
}
