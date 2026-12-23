/** npm run smoke — sobe o servidor de verdade num banco novo e passa pelo caminho crítico. Falhou, imprime o log real do servidor e sai com 1. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CALIBRATION } from '../core/calibration.ts';
import { parseSnapshot } from '../core/snapshot.ts';
import { keyLabel } from '../core/trust.ts';
import { Store } from '../server/store.ts';
import { writeWav } from '../server/wav.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'fumaca-')), at = (p: string): string => fileURLToPath(new URL(p, import.meta.url)), started = Date.now(); let log = '', child: ChildProcess | null = null;
const probe = createServer().listen(0, '127.0.0.1'); await once(probe, 'listening'); const { port } = probe.address() as AddressInfo; probe.close(); await once(probe, 'close');
const base = `http://127.0.0.1:${port}`, step = async (name: string, fn: () => unknown): Promise<void> => { await fn(); console.log(`ok   ${name}`); };
async function boot(): Promise<void> {
  child = spawn(process.execPath, [at('../server/main.ts')], { env: { PATH: process.env.PATH, PORT: String(port), DATA_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => { log += d; });
  for (let i = 0; i < 100; i++) { if (await fetch(`${base}/healthz`).then(r => r.ok, () => false)) return; if (child.exitCode !== null) break; await new Promise(k => setTimeout(k, 100)); }
  throw new Error('o servidor não subiu');
}
async function halt(): Promise<void> { child!.kill('SIGTERM'); const [code] = await once(child!, 'exit') as [number]; assert.equal(code, 0, 'saída do servidor'); }
const list = async (): Promise<{ title: string; deleted: boolean; id: string }[]> => ((await (await fetch(`${base}/v1/songs`)).json()) as { songs: { title: string; deleted: boolean; id: string }[] }).songs;

try {
  console.log(`node ${process.version}, sqlite ${(process.versions as Record<string, string>).sqlite ?? '?'}`);
  const seed = parseSnapshot(JSON.parse(readFileSync(at('../data/seed.json'), 'utf8')));
  await step('sobe em banco vazio', boot);
  await step('seed aplicado, com títulos', async () => assert.deepEqual((await list()).map(s => s.title).sort(), seed.songs.map(s => s.song.title).sort()));
  await step('DELETE sem versão é recusado; com versão passa', async () => { const u = `${base}/v1/songs/${seed.songs[0].id}`; assert.equal((await fetch(u, { method: 'DELETE' })).status, 428); assert.equal((await fetch(u, { method: 'DELETE', headers: { 'if-match': '"1"' } })).status, 204); });
  await step('identify recusa bytes que não são WAV', async () => assert.equal((await fetch(`${base}/v1/identify`, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: 'nada' })).status, 415));
  await step('identify sem chave responde 503 claro', async () => { const r = await fetch(`${base}/v1/identify`, { method: 'POST', body: writeWav(new Float32Array(16000), 16000) as BodyInit }); assert.equal(r.status, 503); assert.equal((await r.json() as { reason: string }).reason, 'not-configured'); });
  await step('worker processa a fila', async () => { const { id } = await (await fetch(`${base}/v1/analyses`, { method: 'POST', body: writeWav(new Float32Array(22050 * 4), 22050) as BodyInit })).json() as { id: string }; for (let i = 0; i < 100; i++) { const j = await (await fetch(`${base}/v1/jobs/${id}`)).json() as { status: string; error: string }; if (j.status === 'done') return; if (j.status === 'failed') throw new Error(j.error); await new Promise(k => setTimeout(k, 100)); } throw new Error('fila parada'); });
  await step('desliga limpo e sobe de novo sem repetir o seed', async () => { await halt(); await boot(); assert.equal((await list()).filter(s => !s.deleted).length, seed.songs.length - 1); await halt(); });
  await step('reserve/settle: teto e estado sobrevivem à reabertura', () => {
    let s = new Store(dir); const a = s.reserve('trecho', 'servico', 1, 1000); assert.ok(a.go); s.close(); s = new Store(dir);
    assert.deepEqual(s.reserve('trecho', 'servico', 9, 1000, Date.now() + 5000), { go: false, why: 'unconfirmed' }); assert.deepEqual(s.reserve('outro', 'servico', 1, 1000), { go: false, why: 'budget' });
    s.settle('trecho', 'servico', a.n, { state: 'match', track: { title: 'T', artist: 'A' } }); const k = s.reserve('trecho', 'servico', 1, 1000); assert.ok(!k.go && k.why === 'known' && k.track?.title === 'T'); s.close();
  });
  await step('trust/calibration: base sintética não afirma o tom', () => { assert.deepEqual(seed.trust, CALIBRATION); assert.equal(keyLabel(0.27), 'guess'); assert.equal(keyLabel(1), CALIBRATION.key.basis === 'real' && CALIBRATION.key.firm !== null ? 'firm' : 'likely'); });
  console.log(`tudo certo em ${((Date.now() - started) / 1000).toFixed(1)} s`);
} catch (e) { console.error(`FALHOU ${(e as Error).stack}\n--- log do servidor ---\n${log || '(vazio)'}`); process.exitCode = 1; }
finally { const c = child as ChildProcess | null; if (c && c.exitCode === null) c.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); }
