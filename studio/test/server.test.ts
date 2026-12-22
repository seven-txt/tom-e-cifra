import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseSnapshot } from '../core/snapshot.ts';
import { createApi } from '../server/api.ts';
import { acrcloud, audd, createIdentifier, Refused, type Provider } from '../server/identify.ts';
import { Store, type Job, type SongEntry } from '../server/store.ts';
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
  api = createApi({ store, token: 'segredo', origins: ['https://app.exemplo'], identify: createIdentifier([found], store) });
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

const scratch = (): { dir: string; open(): Store; done(): void } => { const d = mkdtempSync(path.join(tmpdir(), 'base-')); return { dir: d, open: () => new Store(d), done: () => rmSync(d, { recursive: true }) }; };
const clip = (n: number): Uint8Array => new Uint8Array([n]);

test('gasto: teto, resposta guardada e reinício do servidor', async () => {
  const t = scratch(); let calls = 0;
  const count: Provider = { name: 'conta', identify: async a => { calls++; return a[0] === 9 ? null : { title: 'T', artist: 'A' }; } };
  let s = t.open(), id = createIdentifier([count], s, { dailyBudget: 2 });
  assert.equal((await id(clip(1), 'x')).status, 'match'); assert.equal((await id(clip(9), 'x')).status, 'no-match'); assert.equal(calls, 2);
  s.close(); s = t.open(); id = createIdentifier([count], s, { dailyBudget: 2 });      // reiniciou
  const again = await id(clip(1), 'x'), none = await id(clip(9), 'x'), over = await id(clip(3), 'x');
  assert.ok(again.status === 'match' && again.cached); assert.ok(none.status === 'no-match' && none.cached);
  assert.ok(over.status === 'unavailable' && over.reason === 'budget'); assert.equal(calls, 2);
  const tomorrow = await createIdentifier([count], s, { dailyBudget: 2, now: () => Date.now() + 86_400_000 })(clip(3), 'x');
  assert.equal(tomorrow.status, 'match'); s.close(); t.done();
});
test('gasto: caiu com a chamada na rua, não cobra de novo', async () => {
  const t = scratch(); let s = t.open(), calls = 0;
  const hangs: Provider = { name: 'pago', identify: () => new Promise(() => { calls++; }) };
  void createIdentifier([hangs], s)(clip(1), 'x'); assert.equal(calls, 1);
  s.close(); s = t.open();                                                       // processo morreu sem gravar resposta
  const pay: Provider = { name: 'pago', identify: async () => { calls++; return null; } };
  const soon = await createIdentifier([pay], s)(clip(1), 'x'), later = await createIdentifier([pay], s, { now: () => Date.now() + 60_000 })(clip(1), 'x');
  assert.ok(soon.status === 'unavailable' && soon.reason === 'busy'); assert.ok(later.status === 'unavailable' && later.reason === 'unconfirmed');
  assert.equal(calls, 1); assert.equal(s.spent(new Date().toISOString().slice(0, 10)), 1);      // e conta no teto
  assert.equal((await createIdentifier([pay], s)(clip(2), 'x')).status, 'no-match'); s.close(); t.done();      // outro trecho passa
});
test('gasto: kill -9 de verdade entre a reserva e a resposta', async () => {
  const t = scratch(), child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { Store } = await import(${JSON.stringify(new URL('../server/store.ts', import.meta.url).href)}), { createIdentifier } = await import(${JSON.stringify(new URL('../server/identify.ts', import.meta.url).href)});
    const p = { name: 'pago', identify: () => { process.stdout.write('saiu'); return new Promise(() => setInterval(() => {}, 1000)); } };
    await createIdentifier([p], new Store(${JSON.stringify(t.dir)}))(new Uint8Array([1]), 'x');`], { stdio: ['ignore', 'pipe', 'ignore'] });
  await once(child.stdout!, 'data'); child.kill('SIGKILL'); await once(child, 'exit');
  const s = t.open(); let calls = 0;
  const r = await createIdentifier([{ name: 'pago', identify: async () => { calls++; return null; } }], s, { now: () => Date.now() + 60_000 })(clip(1), 'x');
  assert.ok(r.status === 'unavailable' && r.reason === 'unconfirmed'); assert.equal(calls, 0); assert.equal(s.spent(new Date().toISOString().slice(0, 10)), 1);
  s.close(); t.done();
});
test('gasto: demora não se repete, recusa clara pode, e pedidos juntos viram uma chamada', async () => {
  const t = scratch(), s = t.open(); let slowCalls = 0, badCalls = 0, live = 0;
  const slow: Provider = { name: 'lento', identify: (_a, _t, sig) => new Promise((_, no) => { slowCalls++; sig.addEventListener('abort', () => no(sig.reason)); }) };
  const id = createIdentifier([slow, found], s, { timeoutMs: 30 });
  const first = await id(clip(1), 'x'); assert.ok(first.status === 'match' && first.provider === 'falso' && !first.cached);
  await id(clip(1), 'x'); assert.equal(slowCalls, 1);
  const bad: Provider = { name: 'recusa', identify: async () => { badCalls++; throw new Refused('HTTP 500'); } }, no = createIdentifier([bad], s);
  await no(clip(5), 'x'); const r = await no(clip(5), 'x'); assert.ok(r.status === 'unavailable' && r.reason === 'provider-error'); assert.equal(badCalls, 2);
  const one: Provider = { name: 'um', identify: async () => { live++; await sleep(20); return null; } }, both = createIdentifier([one], s);
  const pair = await Promise.all([both(clip(7), 'x'), both(clip(7), 'x')]); assert.equal(live, 1); assert.deepEqual(pair.map(p => p.status).sort(), ['no-match', 'unavailable']);
  const none = await createIdentifier([], s)(clip(1), 'x'); assert.ok(none.status === 'unavailable' && none.reason === 'not-configured');
  s.close(); t.done();
});
test('banco da versão anterior é atualizado sem perder músicas nem fila', () => {
  const t = scratch(), old = new DatabaseSync(path.join(t.dir, 'studio.db')), [s] = songsFromText('G      D\nVento no quintal');
  old.exec(`CREATE TABLE jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0, blob TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, result TEXT, error TEXT, created INTEGER NOT NULL);
    CREATE TABLE songs (id TEXT PRIMARY KEY, version INTEGER NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL);`);
  old.prepare(`INSERT INTO songs VALUES ('a', 4, ?, 0)`).run(JSON.stringify(s)); old.exec(`INSERT INTO jobs (id, kind, status, blob, name, type, created) VALUES ('j', 'import', 'queued', 'b', 'n', 't', 0)`); old.close();
  let now = t.open(); const epoch = now.epoch(); assert.equal(now.song('a')!.version, 4); assert.equal(now.claim()!.id, 'j'); now.close();
  now = t.open(); assert.equal(now.epoch(), epoch); now.close(); t.done();
});
test('seed: só em banco vazio, uma vez, e a lista sai com título (operador ->> do SQLite)', () => {
  const t = scratch(), list = parseSnapshot(JSON.parse(readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8'))).songs; let s = t.open();
  assert.equal(s.seed(list), 3); assert.equal(s.seed(list), 0); assert.deepEqual(s.listSongs().map(x => [x.title, x.key, x.version]), [['Barco de Papel', 'Eb', 1], ['Janela Aberta', 'G', 1], ['Roda de Domingo', 'Am', 1]]);
  for (const x of list) s.deleteSong(x.id, 1); s.close(); s = t.open(); assert.equal(s.seed(list), 0); s.close(); t.done();      // apagou tudo: não volta
  const u = scratch(), o = u.open(); o.saveSong('minha', list[0].song, 0); assert.equal(o.seed(list), 0); assert.equal(o.listSongs().length, 1); o.close(); u.done();
});
test('desligar no meio devolve o trabalho sem contar como queda', async () => {
  const t = scratch(), s = t.open(), id = s.enqueue('import', new TextEncoder().encode('%PDF'), 'a', 'application/pdf');
  for (let i = 0; i < 5; i++) { const j = s.claim()!; assert.equal(j.attempt, i + 1); assert.ok(s.release(j)); assert.equal(s.finish(j, 'atrasado'), false); }
  assert.equal(s.job(id)!.status, 'queued');                                     // cinco reinícios e continua valendo
  for (let i = 0; i < 3; i++) s.fail(s.claim()!, 'x', true);
  assert.equal(s.job(id)!.status, 'failed'); s.close(); t.done();
});

test('API: sem token não entra; origem estranha não recebe CORS', async () => {
  assert.equal((await fetch(`${base}/v1/songs`)).status, 401);
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  const r = await fetch(`${base}/healthz`, { headers: { origin: 'https://outro.exemplo' } }); assert.equal(r.headers.get('access-control-allow-origin'), null);
  const ask = (b: BodyInit) => fetch(`${base}/v1/identify`, { method: 'POST', headers: { ...auth, 'content-type': 'audio/wav' }, body: b }), day = new Date().toISOString().slice(0, 10), before = store.spent(day);
  assert.equal((await ask(new Uint8Array(5))).status, 415); assert.equal((await ask('%PDF-1.7')).status, 415);      // o cabeçalho diz WAV, os bytes não
  assert.equal((await ask(new Uint8Array([...new TextEncoder().encode('RIFF0000WAVE'), ...new Array(60).fill(0)]))).status, 422);
  assert.equal(store.spent(day), before);                                          // nada disso gastou consulta
  assert.equal((await ask(writeWav(new Float32Array(16000), 16000) as BodyInit)).status, 200); assert.equal(store.spent(day), before + 1);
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
  const del = (h: Record<string, string>) => fetch(url, { method: 'DELETE', headers: { ...auth, ...h } });
  assert.equal((await del({})).status, 428); assert.equal((await del({ 'if-match': '"1"' })).status, 412); assert.equal((await del({ 'if-match': '"2"' })).status, 204);
  assert.equal((await fetch(url, { headers: auth })).status, 404);
  const { songs } = await (await fetch(`${base}/v1/songs`, { headers: auth })).json() as { songs: SongEntry[] }; assert.deepEqual(songs.find(x => x.id === 'vento'), { id: 'vento', version: 3, deleted: true, title: '', artist: '', key: '' });
  assert.equal((await put({ 'if-match': '"3"' }, s)).status, 200);              // quem editou offline pode trazer de volta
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
