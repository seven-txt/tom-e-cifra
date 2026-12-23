/** Identificação da gravação por serviço externo. A chave mora aqui no servidor e nunca vai para o navegador. */
import { createHash, createHmac } from 'node:crypto';

export interface Track { title: string; artist: string; album?: string; isrc?: string; offsetMs?: number; score?: number }
export type Outcome =
  | { status: 'match'; provider: string; track: Track; ms: number; cached?: boolean }
  | { status: 'no-match'; tried: string[]; ms: number; cached?: boolean }
  | { status: 'unavailable'; reason: 'not-configured' | 'budget' | 'busy' | 'unconfirmed' | 'provider-error'; detail: string[]; ms: number };
export interface Provider { name: string; identify(audio: Uint8Array, type: string, signal: AbortSignal): Promise<Track | null> }      // null = procurou e não achou
type Fetch = typeof fetch;

export function audd(token: string, http: Fetch = fetch, url = 'https://api.audd.io/'): Provider {
  return { name: 'audd', async identify(audio, type, signal) {
    const form = new FormData();
    form.set('api_token', token); form.set('file', new Blob([audio as BlobPart], { type }), 'trecho');
    const r = await http(url, { method: 'POST', body: form, signal });
    if (!r.ok) throw new Refused(`audd HTTP ${r.status}`);
    const j = await r.json() as { status: string; error?: { error_code: number; error_message: string }; result?: { title: string; artist: string; album?: string; timecode?: string } | unknown[] | null };
    if (j.status !== 'success') throw new Refused(`audd erro ${j.error?.error_code ?? '?'}`);
    if (!j.result || Array.isArray(j.result)) return null;
    const time = /^(\d+):(\d+)$/.exec(j.result.timecode ?? '');
    return { title: j.result.title, artist: j.result.artist, album: j.result.album, ...(time ? { offsetMs: (Number(time[1]) * 60 + Number(time[2])) * 1000 } : {}) };
  } };
}
export function acrSignature(secret: string, key: string, timestamp: string): string {
  return createHmac('sha1', secret).update(['POST', '/v1/identify', key, 'audio', '1', timestamp].join('\n')).digest('base64');
}
export function acrcloud(host: string, key: string, secret: string, http: Fetch = fetch): Provider {
  if (!/^[\w.-]+(:\d+)?$/.test(host)) throw new Error('ACRCLOUD_HOST deve ser só o domínio, ex.: identify-eu-west-1.acrcloud.com');
  return { name: 'acrcloud', async identify(audio, type, signal) {
    const timestamp = String(Math.floor(Date.now() / 1000)), form = new FormData();
    const fields = { access_key: key, data_type: 'audio', signature_version: '1', timestamp, signature: acrSignature(secret, key, timestamp), sample_bytes: String(audio.length) };
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    form.set('sample', new Blob([audio as BlobPart], { type }), 'trecho');
    const r = await http(`https://${host}/v1/identify`, { method: 'POST', body: form, signal });
    if (!r.ok) throw new Refused(`acrcloud HTTP ${r.status}`);
    const j = await r.json() as { status: { code: number; msg: string }; metadata?: { music?: { title: string; artists?: { name: string }[]; album?: { name: string }; external_ids?: { isrc?: string }; play_offset_ms?: number; score?: number }[] } };
    if (j.status.code === 1001 || j.status.code === 2004) return null;      // sem resultado; ou som sem conteúdo para comparar
    if (j.status.code !== 0) throw new Refused(`acrcloud ${j.status.code} ${j.status.msg}`);
    const m = j.metadata?.music?.[0];
    return m ? { title: m.title, artist: (m.artists ?? []).map(a => a.name).join(', '), album: m.album?.name, isrc: m.external_ids?.isrc, offsetMs: m.play_offset_ms, score: m.score } : null;
  } };
}
export function providersFromEnv(env: Record<string, string | undefined>): Provider[] {
  const out: Provider[] = [];
  if (env.ACRCLOUD_HOST && env.ACRCLOUD_KEY && env.ACRCLOUD_SECRET) out.push(acrcloud(env.ACRCLOUD_HOST, env.ACRCLOUD_KEY, env.ACRCLOUD_SECRET));
  if (env.AUDD_TOKEN) out.push(audd(env.AUDD_TOKEN));
  return out;
}

/** Resposta de quem controla o gasto. `unconfirmed` = saiu uma chamada e não se sabe se foi cobrada. */
export type Reserve = { go: true; n: number } | { go: false; why: 'known'; track: Track | null } | { go: false; why: 'budget' | 'busy' | 'unconfirmed' };
export interface Ledger {
  reserve(clip: string, provider: string, budget: number, leaseMs: number, now?: number): Reserve;
  settle(clip: string, provider: string, n: number, r: { state: 'match'; track: Track } | { state: 'none' } | { state: 'failed'; error: string }): void;
}
/** O serviço respondeu com erro: é certo que não identificou, então tentar de novo é seguro. */
export class Refused extends Error {}

export interface IdentifyOptions { timeoutMs?: number; dailyBudget?: number; now?: () => number }
/**
 * Tenta os serviços em ordem. A documentação deles não traz chave de idempotência; sem ela, "exatamente uma cobrança" não existe:
 * escolhemos "no máximo uma chamada automática por trecho e serviço". Resposta perdida vira `unconfirmed`, nunca repetição.
 */
export function createIdentifier(providers: Provider[], ledger: Ledger, o: IdentifyOptions = {}) {
  const now = o.now ?? Date.now, timeout = o.timeoutMs ?? 6000;
  return async (audio: Uint8Array, type: string): Promise<Outcome> => {
    const t0 = now(), ms = (): number => now() - t0;
    if (!providers.length) return { status: 'unavailable', reason: 'not-configured', detail: ['defina AUDD_TOKEN ou ACRCLOUD_HOST/KEY/SECRET'], ms: 0 };
    const clip = createHash('sha256').update(audio).digest('hex'), tried: string[] = [], problems: string[] = [];
    let fresh = false, reason: (Outcome & { status: 'unavailable' })['reason'] = 'provider-error';
    for (const p of providers) {
      const r = ledger.reserve(clip, p.name, o.dailyBudget ?? 200, timeout + 5000, now());
      if (!r.go) {
        if (r.why === 'known') { if (r.track) return { status: 'match', provider: p.name, track: r.track, ms: ms(), ...(fresh ? {} : { cached: true }) }; tried.push(p.name); continue; }
        problems.push(`${p.name}: ${{ budget: 'teto do dia atingido', busy: 'este trecho já está sendo consultado', unconfirmed: 'consulta anterior sem confirmação; grave outro trecho' }[r.why]}`);
        reason = r.why; if (r.why === 'unconfirmed') continue; break;
      }
      fresh = true;
      try {
        const track = await p.identify(audio, type, AbortSignal.timeout(timeout));
        ledger.settle(clip, p.name, r.n, track ? { state: 'match', track } : { state: 'none' });
        if (track) return { status: 'match', provider: p.name, track, ms: ms() };
        tried.push(p.name);
      } catch (e) {
        if (e instanceof Refused) ledger.settle(clip, p.name, r.n, { state: 'failed', error: e.message });      // sem resposta clara: fica 'sent' de propósito
        problems.push(`${p.name}: ${e instanceof Refused ? e.message : 'não respondeu'}`); reason = 'provider-error';
      }
    }
    if (tried.length) return { status: 'no-match', tried, ms: ms(), ...(fresh ? {} : { cached: true }) };
    return { status: 'unavailable', reason, detail: problems, ms: ms() };
  };
}
