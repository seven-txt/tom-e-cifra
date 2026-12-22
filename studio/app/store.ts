/** Biblioteca no próprio aparelho (IndexedDB): as músicas não saem do celular e abrem sem internet. */
import type { Preset } from '../core/snapshot.ts';
import { withIds, type Song } from '../core/song.ts';
import type { Accidental } from '../core/theory.ts';
import type { Cloud, Gone } from './sync.ts';

export interface Saved {
  id: string; song: Song; semis: number; capo: number; prefer: Accidental; minutes: number; updated: number;
  cloud: Cloud; rev: number;
  base?: string;                   // marca do conteúdo na última exportação ou importação (core/snapshot.ts)
  photo?: Blob;                    // folha que o leitor recusou: mostra o papel em vez de inventar cifra. Não sai do aparelho.
}
export interface Pending { id: string; kind: 'imports' | 'analyses'; name: string; file: Blob; since: number }
let opening: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> => (opening ??= new Promise((ok, no) => {
  const r = indexedDB.open('galo-estudio', 2);
  r.onupgradeneeded = () => { for (const n of ['songs', 'gone', 'jobs']) if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n, { keyPath: 'id' }); };
  r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); opening = null; }; ok(r.result); }; r.onerror = () => no(r.error); r.onblocked = () => no(new Error('Feche as outras abas do Estúdio e abra de novo.'));
}));
async function run<T>(mode: IDBTransactionMode, names: string[], fn: (s: (n: string) => IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const t = (await open()).transaction(names, mode), r = fn(n => t.objectStore(n));
  return new Promise((ok, no) => { t.oncomplete = () => ok(r ? r.result : undefined as T); t.onerror = t.onabort = () => no(t.error); });
}
/** Música gravada por versão antiga do app não tem os campos da nuvem: entra como "nunca subiu". */
export const all = async (): Promise<Saved[]> => (await run<Saved[]>('readonly', ['songs'], s => s('songs').getAll())).map(v => ({ ...v, song: withIds(v.song), cloud: v.cloud ?? { version: null, dirty: true }, rev: v.rev ?? 0 }));
export const put = (list: Saved[]): Promise<unknown> => run('readwrite', ['songs'], s => { for (const x of list) s('songs').put(x); });
/** Apagar e anotar que apagou é uma transação só; senão a música voltaria na próxima sincronização. */
export const remove = (v: Saved, note = true): Promise<unknown> => run('readwrite', ['songs', 'gone'], s => { s('songs').delete(v.id); if (note && v.cloud.version !== null) s('gone').put({ id: v.id, version: v.cloud.version }); });
export const gone = (): Promise<Gone[]> => run('readonly', ['gone'], s => s('gone').getAll());
export const forget = (id: string): Promise<unknown> => run('readwrite', ['gone'], s => { s('gone').delete(id); });
export const jobs = (): Promise<Pending[]> => run('readonly', ['jobs'], s => s('jobs').getAll());
export const addJob = (j: Pending): Promise<unknown> => run('readwrite', ['jobs'], s => { s('jobs').put(j); });
export const endJob = (id: string): Promise<unknown> => run('readwrite', ['jobs'], s => { s('jobs').delete(id); });
const newId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('');
export const wrap = (song: Song): Saved => ({ id: newId(), song: withIds(song), semis: 0, capo: 0, prefer: 'auto', minutes: 4, updated: Date.now(), cloud: { version: null, dirty: true }, rev: 0 });

export interface Settings { instrument: 'violao' | 'teclado'; notation: 'letters' | 'latin'; size: number; server: string; token: string; share: boolean; remoteRead: boolean; epoch: string | null; presets?: Preset[]; seeded: boolean; confirm: boolean }
const DEFAULTS: Settings = { instrument: 'teclado', notation: 'letters', size: 18, server: '', token: '', share: false, remoteRead: false, epoch: null, seeded: false, confirm: false };
export function settings(): Settings {
  let s = { ...DEFAULTS }; try { Object.assign(s, JSON.parse(localStorage.getItem('galo-estudio') ?? '{}')); } catch { s = { ...DEFAULTS }; }
  try { const t = sessionStorage.getItem('galo-token'); if (t !== null) { sessionStorage.removeItem('galo-token'); s.token = t; } } catch { /* sem sessão: digita de novo */ }
  return s;
}
/** Leva a senha por uma única recarga, onde ela não pode ficar guardada. */
export const carryToken = (t: string): void => { try { sessionStorage.setItem('galo-token', t); } catch { /* idem */ } };
/**
 * Aperta a política de rede: a página só fala com ela mesma e com o servidor salvo. O HTML não tem como saber o endereço
 * antes, então a regra entra aqui, antes de qualquer pedido. Políticas somam restrição: nada depois consegue afrouxar.
 */
export function lockNetwork(server: string): string | null {
  let origin: string | null = null; try { origin = server ? new URL(server).origin : null; } catch { /* endereço salvo inválido: fica sem servidor */ }
  const m = document.createElement('meta'); m.httpEquiv = 'Content-Security-Policy'; m.content = `connect-src 'self' blob: data:${origin ? ` ${origin}` : ''}`; document.head.append(m);
  return origin;
}
export const allowed = lockNetwork(settingsServer());
function settingsServer(): string { try { return (JSON.parse(localStorage.getItem('galo-estudio') ?? '{}') as Partial<Settings>).server ?? ''; } catch { return ''; } }
/** Neste endereço de teste, páginas de outras pessoas têm a mesma origem e leriam a senha: ela vale só enquanto a aba viver. */
export const sharedHost = (): boolean => location.hostname === 'raw.githack.com';
export function saveSettings(s: Settings): void { try { localStorage.setItem('galo-estudio', JSON.stringify(sharedHost() ? { ...s, token: '' } : s)); } catch { /* navegação privada: vale só nesta sessão */ } }
