/** API HTTP. Contratos descritos em docs/ARQUITETURA.md; os testes em test/server.test.ts exercitam cada um. */
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { createIdentifier } from './identify.ts';
import type { Store } from './store.ts';
import { readWav } from './wav.ts';

export interface ApiOptions { store: Store; identify: ReturnType<typeof createIdentifier>; token?: string; origins?: string[]; maxQueue?: number }
class HttpError extends Error { readonly status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
const MB = 1024 * 1024;

async function body(req: IncomingMessage, limit: number): Promise<Uint8Array> {
  if (Number(req.headers['content-length'] ?? 0) > limit) throw new HttpError(413, `arquivo maior que ${limit / MB} MB`);
  const parts: Buffer[] = []; let n = 0;
  for await (const c of req as AsyncIterable<Buffer>) { n += c.length; if (n > limit) throw new HttpError(413, `arquivo maior que ${limit / MB} MB`); parts.push(c); }
  if (!n) throw new HttpError(400, 'corpo vazio');
  return Buffer.concat(parts);
}
/** O tipo vem dos primeiros bytes, não do cabeçalho que o cliente declarou. */
function sniff(b: Uint8Array): string | null {
  const s = Buffer.from(b.subarray(0, 1024)).toString('latin1');
  if (s.includes('%PDF-')) return 'application/pdf';
  if (s.startsWith('\x89PNG')) return 'image/png';
  if (s.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'image/webp';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WAVE') return 'audio/wav';
  return null;
}

export function createApi(o: ApiOptions): Server {
  const json = (res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}): void => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers }).end(status === 204 ? undefined : JSON.stringify(data));
  };
  const allowed = (req: IncomingMessage): boolean => {
    if (!o.token) return true;
    const got = Buffer.from(req.headers.authorization ?? ''), want = Buffer.from(`Bearer ${o.token}`);
    return got.length === want.length && timingSafeEqual(got, want);
  };
  return createServer((req, res) => { void handle(req, res).catch((e: unknown) => {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) json(res, status, { error: status === 500 ? 'erro interno' : (e as Error).message }, status === 413 ? { connection: 'close' } : {});
  }); });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x'), origin = req.headers.origin;
    if (origin && o.origins?.includes(origin)) {
      res.setHeader('access-control-allow-origin', origin); res.setHeader('vary', 'origin'); res.setHeader('access-control-expose-headers', 'etag, location');
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-methods': 'GET, POST, PUT, DELETE', 'access-control-allow-headers': 'authorization, content-type, if-match, if-none-match', 'access-control-max-age': '600' }).end(); return; }
    }
    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /healthz') return json(res, 200, { ok: true, queue: o.store.queued() });
    if (!allowed(req)) throw new HttpError(401, 'token ausente ou inválido');

    if (route === 'POST /v1/identify') {
      const audio = await body(req, 5 * MB), type = sniff(audio);
      // confere antes de reservar: arquivo errado não pode gastar uma consulta paga
      if (type !== 'audio/wav') throw new HttpError(415, 'mande WAV');
      try { readWav(audio); } catch (e) { throw new HttpError(422, (e as Error).message); }
      const r = await o.identify(audio, type);
      return json(res, r.status === 'unavailable' ? 503 : 200, r);
    }
    if (route === 'POST /v1/imports' || route === 'POST /v1/analyses') {
      const kind = route.endsWith('imports') ? 'import' as const : 'analyze' as const;
      if (o.store.queued() >= (o.maxQueue ?? 50)) { res.setHeader('retry-after', '30'); throw new HttpError(429, 'fila cheia, tente em instantes'); }
      const data = await body(req, (kind === 'import' ? 40 : 60) * MB), type = sniff(data);
      if (!type || (kind === 'analyze') !== (type === 'audio/wav')) throw new HttpError(415, kind === 'import' ? 'mande PDF, PNG, JPEG ou WebP' : 'mande WAV');
      const id = o.store.enqueue(kind, data, (url.searchParams.get('name') ?? 'arquivo').slice(0, 200), type);
      return json(res, 202, { id }, { location: `/v1/jobs/${id}` });
    }
    const job = /^GET \/v1\/jobs\/([0-9a-f-]{36})$/.exec(route);
    if (job) { const j = o.store.job(job[1]); if (!j) throw new HttpError(404, 'trabalho não existe'); return json(res, 200, j); }

    if (route === 'GET /v1/songs') return json(res, 200, { epoch: o.store.epoch(), songs: o.store.listSongs() });
    const song = /^(GET|PUT|DELETE) \/v1\/songs\/([\w-]{1,64})$/.exec(route);
    if (song) {
      const [, method, id] = song;
      if (method === 'GET') { const s = o.store.song(id); if (!s) throw new HttpError(404, 'música não existe'); return json(res, 200, s.song, { etag: `"${s.version}"` }); }
      const match = /^"(\d+)"$/.exec(req.headers['if-match'] ?? '');
      if (method === 'DELETE') {
        if (!match) throw new HttpError(428, 'mande If-Match com a versão que você quer apagar');
        const gone = o.store.deleteSong(id, Number(match[1]));
        if (gone === null) throw o.store.song(id) ? new HttpError(412, 'a música mudou em outro aparelho') : new HttpError(404, 'música não existe');
        return json(res, 204, null, { etag: `"${gone}"` });
      }
      if (!match && req.headers['if-none-match'] !== '*') throw new HttpError(428, 'mande If-Match com a versão que você editou, ou If-None-Match: * para criar');
      let data: unknown; try { data = JSON.parse(Buffer.from(await body(req, 2 * MB)).toString('utf8')); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'JSON inválido'); }
      let version: number | null; try { version = o.store.saveSong(id, data, match ? Number(match[1]) : 0); } catch (e) { throw /^música inválida/.test((e as Error).message) ? new HttpError(422, (e as Error).message) : e; }
      if (version === null) throw new HttpError(412, 'a música mudou em outro aparelho: recarregue antes de salvar');
      return json(res, 200, { id, version }, { etag: `"${version}"` });
    }
    throw new HttpError(404, 'rota não existe');
  }
}
