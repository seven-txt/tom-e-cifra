import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createApi } from '../server/api.ts';
import { acrcloud, audd, createIdentifier, type Provider } from '../server/identify.ts';
import { Store, type Job } from '../server/store.ts';
import { readWav, writeWav } from '../server/wav.ts';
import { runWorker } from '../server/worker.ts';
import { makePdf, score, song } from '../bench/sheets.ts';
import type { ImportResult } from '../pipeline/import.ts';
import type { Analysis } from '../core/audio.ts';
import { songsFromText } from '../core/layout.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'studio-')), store = new Store(dir), stop = new AbortController();
let api: Server, base: string, worker: Promise<void>;
const auth = { authorization: 'Bearer segredo' };
const listen = async (s: Server): Promise<string> => { await new Promise<void>(r => s.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; };
const found: Provider = { name: 'falso', identify: async () => ({ title: 'T', artist: 'A' }) };
before(async () => {
  api = createApi({ store, token: 'segredo', origins: ['https://app.exemplo'], identify: createIdentifier([found]) });
  base = await listen(api); worker = runWorker(store, stop.signal, 30);
});
after(async () => { stop.abort(); await worker; api.close(); api.closeAllConnections(); store.close(); rmSync(dir, { recursive: true }); });
const wait = async (id: string): Promise<Job> => { for (let i = 0; i < 600; i++) { const j = await (await fetch(`${base}/v1/jobs/${id}`, { headers: auth })).json() as Job; if (j.status === 'done' || j.status === 'failed') return j; await sleep(50); } throw new Error('demorou'); };

test('AudD: manda token e arquivo, entende achou / não achou / erro', async () => {
  let reply: unknown; let seen: FormData | null = null;
  const http: typeof fetch = async (_u, i) => { seen = i!.body as FormData; return Response.json(reply); };
  const p = audd('tok', http), go = () => p.identify(new Uint8Array(9), 'audio/wav', AbortSignal.timeout(500));
  reply = { status: 'success', result: { title: 'Canção', artist: 'Alguém', album: 'Disco', timecode: '01:05' } };
  assert.deepEqual(await go(), { title: 'Canção', artist: 'Alguém', album: 'Disco', offsetMs: 65000 });
  assert.equal(seen!.get('api_token'), 'tok'); assert.equal((seen!.get('file') as Blob).size, 9);
  reply = { status: 'success', result: null }; assert.equal(await go(), null);
  reply = { status: 'error', error: { error_code: 900, error_message: 'x' } }; await assert.rejects(go, /900/);
});

test('ACRCloud: a assinatura confere do outro lado, como o serviço faria', async () => {
  const http: typeof fetch = async (u, i) => {
    const f = i!.body as FormData, s = ['POST', new URL(String(u)).pathname, f.get('access_key'), f.get('data_type'), f.get('signature_version'), f.get('timestamp')].join('\n');
    if (createHmac('sha1', 'sec').update(s).digest('base64') !== f.get('signature')) return Response.json({ status: { code: 3014, msg: 'Invalid signature' } });
    if (Number(f.get('sample_bytes')) !== (f.get('sample') as Blob).size) return Response.json({ status: { code: 3006, msg: 'Invalid arguments' } });
    return Response.json(f.get('access_key') === 'nada' ? { status: { code: 1001, msg: 'No result' } } : { status: { code: 0, msg: 'Success' }, metadata: { music: [{ title: 'X', artists: [{ name: 'Y' }, { name: 'Z' }], score: 98, play_offset_ms: 1200, external_ids: { isrc: 'BR' } }] } });
  };
  const sig = AbortSignal.timeout(500), a = new Uint8Array(7);
  const t = await acrcloud('h.exemplo', 'k', 'sec', http).identify(a, 'audio/wav', sig);
  assert.equal(t?.artist, 'Y, Z'); assert.equal(t?.isrc, 'BR');
  assert.equal(await acrcloud('h.exemplo', 'nada', 'sec', http).identify(a, 'audio/wav', sig), null);
  await assert.rejects(acrcloud('h.exemplo', 'k', 'errada', http).identify(a, 'audio/wav', sig), /3014/);
  assert.throws(() => acrcloud('evil.com/x?', 'k', 's'));
});

test('identificação: demora, troca de serviço, cache e teto de gasto', async () => {
  let calls = 0;
  const slow: Provider = { name: 'lento', identify: (_a, _t, s) => new Promise((_, no) => { calls++; s.addEventListener('abort', () => no(s.reason)); }) };
  const id = createIdentifier([slow, found], { timeoutMs: 30, dailyBudget: 3 });
  const first = await id(new Uint8Array([1]), 'x'); assert.equal(first.status, 'match'); assert.equal(first.status === 'match' && first.provider, 'falso');
  const again = await id(new Uint8Array([1]), 'x'); assert.ok(again.status === 'match' && again.cached); assert.equal(calls, 1);
  const over = await id(new Uint8Array([2]), 'x');                         // 3ª chamada gasta no lento; não sobra para o outro
  assert.ok(over.status === 'unavailable' && over.reason === 'budget');
  const none = await createIdentifier([])(new Uint8Array(1), 'x'); assert.ok(none.status === 'unavailable' && none.reason === 'not-configured');
});

test('API: sem token não entra; origem estranha não recebe CORS', async () => {
  assert.equal((await fetch(`${base}/v1/songs`)).status, 401);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  const r = await fetch(`${base}/healthz`, { headers: { origin: 'https://outro.exemplo' } }); assert.equal(r.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${base}/v1/identify`, { method: 'POST', headers: auth, body: new Uint8Array(5) })).status, 200);
});

test('importar PDF pela fila devolve a música transponível', async () => {
  const pdf = await makePdf([song(0)]), send = () => fetch(`${base}/v1/imports?name=manha.pdf`, { method: 'POST', headers: auth, body: pdf as BodyInit });
  const r = await send(); assert.equal(r.status, 202);
  const { id } = await r.json() as { id: string }, j = await wait(id), out = j.result as ImportResult;
  assert.equal(j.status, 'done'); assert.equal(score(song(0), out.songs).placed, score(song(0), out.songs).chords);
  assert.equal((await (await send()).json() as { id: string }).id, id);     // mesmo arquivo, mesmo trabalho
});

test('arquivo errado: recusa na porta ou falha uma vez só', async () => {
  const post = (b: BodyInit) => fetch(`${base}/v1/imports`, { method: 'POST', headers: auth, body: b });
  assert.equal((await post('MZ executável')).status, 415);
  const { id } = await (await post('%PDF-1.7 lixo')).json() as { id: string }, j = await wait(id);
  assert.equal(j.status, 'failed'); assert.equal(j.attempts, 1); assert.match(j.error!, /PDF não abriu/);
});

test('analisar WAV pela fila', async () => {
  const sr = 22050, x = new Float32Array(sr * 12), prog = [[60, 64, 67], [65, 69, 72], [67, 71, 74], [60, 64, 67]];
  for (let i = 0; i < x.length; i++) for (const m of prog[Math.floor(i / sr / 1.5) % 4]) for (let h = 1; h < 5; h++) x[i] += 0.05 / h * Math.sin(2 * Math.PI * 440 * 2 ** ((m - 69) / 12) * h * i / sr);
  const { id } = await (await fetch(`${base}/v1/analyses`, { method: 'POST', headers: auth, body: writeWav(x, sr) as BodyInit })).json() as { id: string };
  assert.equal(((await wait(id)).result as Analysis).key, 'C');
  assert.equal(readWav(writeWav(x, sr)).samples.length, x.length); assert.throws(() => readWav(new Uint8Array(60)));
});

test('músicas: criar, editar com versão, conflito e corpo inválido', async () => {
  const [s] = songsFromText('G      D\nVento no quintal'), url = `${base}/v1/songs/vento`, put = (h: Record<string, string>, b: unknown) => fetch(url, { method: 'PUT', headers: { ...auth, ...h }, body: JSON.stringify(b) });
  assert.equal((await put({}, s)).status, 428);
  assert.equal((await put({ 'if-none-match': '*' }, s)).headers.get('etag'), '"1"');
  assert.equal((await put({ 'if-none-match': '*' }, s)).status, 412);
  assert.equal((await put({ 'if-match': '"1"' }, { ...s, title: 'Vento' })).status, 200);
  assert.equal((await put({ 'if-match': '"1"' }, s)).status, 412);          // outro aparelho com versão velha
  assert.equal((await put({ 'if-match': '"2"' }, { ...s, sections: [{ name: '', lines: [{ kind: 'lyric', text: '', chords: [{ at: 0, name: '<img>' }] }] }] })).status, 422);
  assert.equal((await (await fetch(url, { headers: auth })).json() as { title: string }).title, 'Vento');
});

test('fila: worker que morre perde o aluguel, e o atrasado não sobrescreve', () => {
  const d = mkdtempSync(path.join(tmpdir(), 'fila-')), s = new Store(d), id = s.enqueue('import', new Uint8Array([1]), 'a', 'application/pdf');
  const a = s.claim(1000, 3, 10_000)!; assert.equal(s.claim(1000, 3, 10_500), null);
  const b = s.claim(1000, 3, 12_000)!; assert.equal(b.id, a.id); assert.equal(b.attempt, 2);
  assert.equal(s.heartbeat(a, 0.5), false); assert.equal(s.finish(a, 'velho'), false);
  s.claim(1000, 3, 14_000); assert.equal(s.claim(1000, 3, 16_000), null);   // três quedas: desiste em vez de girar para sempre
  assert.equal(s.job(id)!.status, 'failed'); assert.equal(s.purge(-1000), 1); assert.throws(() => s.getBlob('../../etc/passwd'));
  s.close(); rmSync(d, { recursive: true });
});
