/** Biblioteca no próprio aparelho (IndexedDB): as músicas não saem do celular e abrem sem internet. */
import type { Song } from '../core/song.ts';
import type { Accidental } from '../core/theory.ts';

export interface Saved { id: string; song: Song; semis: number; capo: number; prefer: Accidental; minutes: number; updated: number }
let opening: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> => (opening ??= new Promise((ok, no) => {
  const r = indexedDB.open('galo-estudio', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
}));
async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const t = (await open()).transaction('songs', mode), r = fn(t.objectStore('songs'));
  return new Promise((ok, no) => { t.oncomplete = () => ok(r ? r.result : undefined as T); t.onerror = t.onabort = () => no(t.error); });
}
export const all = (): Promise<Saved[]> => run('readonly', s => s.getAll());
export const put = (list: Saved[]): Promise<unknown> => run('readwrite', s => { for (const x of list) s.put(x); });
export const remove = (id: string): Promise<unknown> => run('readwrite', s => { s.delete(id); });
export const clear = (): Promise<unknown> => run('readwrite', s => { s.clear(); });
const newId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
export const wrap = (song: Song): Saved => ({ id: newId(), song, semis: 0, capo: 0, prefer: 'auto', minutes: 4, updated: Date.now() });

export interface Settings { instrument: 'violao' | 'teclado'; notation: 'letters' | 'latin'; size: number; server: string; token: string }
const DEFAULTS: Settings = { instrument: 'teclado', notation: 'letters', size: 18, server: '', token: '' };
export function settings(): Settings { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('galo-estudio') ?? '{}') as Partial<Settings> }; } catch { return { ...DEFAULTS }; } }
export function saveSettings(s: Settings): void { try { localStorage.setItem('galo-estudio', JSON.stringify(s)); } catch { /* navegação privada: vale só nesta sessão */ } }
