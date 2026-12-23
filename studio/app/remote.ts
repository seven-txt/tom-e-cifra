/** Conversa com a API. Só traduz HTTP para tipos; quem decide o que fazer é sync.ts. */
import type { Analysis } from '../core/audio.ts';
import { validateSong, type Song } from '../core/song.ts';
import type { ImportResult } from '../pipeline/import.ts';
import type { Outcome } from '../server/identify.ts';
import type { Job, SongEntry } from '../server/store.ts';

/** `status` 0 = não chegou no servidor (sem internet, endereço errado ou bloqueado). */
export class RemoteError extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
export type Write = { ok: true; version: number } | { ok: false };         // ok:false = 412, outro aparelho gravou antes
export interface Remote {
  list(): Promise<{ epoch: string; songs: SongEntry[] }>;
  get(id: string): Promise<{ version: number; song: Song } | null>;
  put(id: string, song: Song, version: number | null): Promise<Write>;
  remove(id: string, version: number): Promise<Write>;
}
export interface Api extends Remote {
  send(kind: 'imports' | 'analyses', file: Blob, name: string): Promise<string>;
  job(id: string): Promise<Omit<Job, 'result'> & { result: ImportResult | Analysis | null }>;
  identify(wav: Blob): Promise<Outcome>;
}
export function api(server: string, token: string, http: typeof fetch = (u, i) => fetch(u, i)): Api {
  const base = server.replace(/\/+$/, '');
  const call = async (path: string, init: RequestInit = {}, allow: number[] = [], timeout = 15_000): Promise<Response> => {
    let r: Response;
    try { r = await http(base + path, { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers }, cache: 'no-store', signal: AbortSignal.timeout(timeout) }); } catch { throw new RemoteError(0, 'sem contato com o servidor'); }
    if (r.ok || allow.includes(r.status)) return r;
    throw new RemoteError(r.status, r.status === 401 ? 'senha do servidor errada' : ((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `o servidor respondeu ${r.status}`);
  };
  const tag = (r: Response): number => { const m = /^(?:W\/)?"(\d+)"$/.exec(r.headers.get('etag') ?? ''); if (!m) throw new RemoteError(r.status, 'o servidor não mandou a versão (ETag)'); return Number(m[1]); };
  const written = (r: Response): Write => (r.status === 412 ? { ok: false } : { ok: true, version: tag(r) });
  return {
    list: async () => (await call('/v1/songs')).json() as ReturnType<Remote['list']>,
    async get(id) { const r = await call(`/v1/songs/${id}`, {}, [404]); return r.status === 404 ? null : { version: tag(r), song: validateSong(await r.json()) }; },
    put: async (id, song, version) => written(await call(`/v1/songs/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json', ...(version === null ? { 'if-none-match': '*' } : { 'if-match': `"${version}"` }) }, body: JSON.stringify(song) }, [412])),
    async remove(id, version) { const r = await call(`/v1/songs/${id}`, { method: 'DELETE', headers: { 'if-match': `"${version}"` } }, [404, 412]); return r.status === 404 ? { ok: true, version } : written(r); },
    send: async (kind, file, name) => ((await (await call(`/v1/${kind}?name=${encodeURIComponent(name)}`, { method: 'POST', body: file }, [], 120_000)).json()) as { id: string }).id,
    job: async id => (await call(`/v1/jobs/${id}`)).json() as ReturnType<Api['job']>,
    identify: async wav => (await call('/v1/identify', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav }, [503])).json() as Promise<Outcome>,
  };
}
