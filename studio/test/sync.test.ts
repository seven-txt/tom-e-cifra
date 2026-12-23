import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { api, RemoteError, type Remote } from '../app/remote.ts';
import { settle, sync, type Gone, type Item, type Local } from '../app/sync.ts';
import { songsFromText } from '../core/layout.ts';
import type { Song } from '../core/song.ts';
import { createApi } from '../server/api.ts';
import { createIdentifier } from '../server/identify.ts';
import { Store } from '../server/store.ts';

// servidor de verdade, com ETag e If-Match passando por HTTP; só o aparelho é de memória
let dir: string, store: Store, server: Server, remote: Remote;
before(async () => { dir = mkdtempSync(path.join(tmpdir(), 'sync-')); store = new Store(dir); server = createApi({ store, token: 't', identify: createIdentifier([], store) }); await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); remote = api(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, 't'); });
after(() => { server.close(); server.closeAllConnections(); store.close(); rmSync(dir, { recursive: true }); });
const make = (title: string): Song => ({ ...songsFromText('G      D\nVento no quintal')[0], title });

class Phone implements Local {
  map = new Map<string, Item>(); bin: Gone[] = []; server: string | null = null;
  items() { return [...this.map.values()].map(i => structuredClone(i)); }
  async update(id: string, rev: number, c: { song?: Song; cloud: Item['cloud'] }) { const i = this.map.get(id); if (!i || i.rev !== rev) return false; if (c.song) i.song = c.song; i.cloud = c.cloud; return true; }
  async add(id: string, song: Song, version: number) { this.map.set(id, { id, song, rev: 0, cloud: { version, dirty: false } }); }
  async drop(id: string) { this.map.delete(id); }
  async gone() { return [...this.bin]; } async forget(id: string) { this.bin = this.bin.filter(g => g.id !== id); }
  epoch() { return this.server; } setEpoch(e: string) { this.server = e; }
  create(id: string, title: string) { this.map.set(id, { id, song: make(title), rev: 0, cloud: { version: null, dirty: true } }); }
  edit(id: string, title: string) { const i = this.map.get(id)!; i.song = { ...i.song, title }; i.rev++; i.cloud = { ...i.cloud, dirty: true }; }
  erase(id: string) { const v = this.map.get(id)!.cloud.version; this.map.delete(id); if (v !== null) this.bin.push({ id, version: v }); }
  title(id: string) { return this.map.get(id)?.song.title; }
}
const pair = async (id: string): Promise<[Phone, Phone]> => { const a = new Phone(), b = new Phone(); a.create(id, 'um'); await sync(a, remote); await sync(b, remote); return [a, b]; };

test('dois aparelhos: cria, edita e apaga', async () => {
  const [a, b] = await pair('s1'); assert.equal(b.title('s1'), 'um');
  b.edit('s1', 'dois'); await sync(b, remote); await sync(a, remote); assert.equal(a.title('s1'), 'dois');
  assert.deepEqual(await sync(a, remote), { sent: 0, received: 0, conflicts: 0 });      // nada a fazer é nada mesmo
  a.erase('s1'); await sync(a, remote); await sync(b, remote); assert.equal(b.title('s1'), undefined);
});
test('os dois editaram sem internet: guarda as duas e pergunta', async () => {
  for (const choice of ['mine', 'theirs'] as const) {
    const id = `c-${choice}`, [a, b] = await pair(id); a.edit(id, 'do A'); b.edit(id, 'do B'); await sync(a, remote);
    assert.equal((await sync(b, remote)).conflicts, 1); assert.equal(b.title(id), 'do B'); assert.equal(b.map.get(id)!.cloud.theirs!.song!.title, 'do A');
    assert.equal((await remote.get(id))!.song.title, 'do A');                          // o servidor não foi atropelado
    await sync(b, remote);                                                             // insistir não resolve sozinho
    const i = b.map.get(id)!, s = settle(i, choice); assert.notEqual(s, 'drop'); await b.update(id, i.rev, s as { cloud: Item['cloud'] });
    await sync(b, remote); await sync(a, remote);
    const want = choice === 'mine' ? 'do B' : 'do A'; assert.deepEqual([a.title(id), b.title(id)], [want, want]);
  }
});
test('apagou num, editou no outro: a edição não se perde', async () => {
  const [a, b] = await pair('d1'); a.erase('d1'); b.edit('d1', 'editada'); await sync(a, remote);
  assert.equal((await sync(b, remote)).conflicts, 1); assert.equal(b.map.get('d1')!.cloud.theirs!.song, null);
  const i = b.map.get('d1')!; await b.update('d1', i.rev, settle(i, 'mine') as { cloud: Item['cloud'] }); await sync(b, remote); await sync(a, remote); assert.equal(a.title('d1'), 'editada');
  const [c, d] = await pair('d2'); d.edit('d2', 'nova'); await sync(d, remote); c.erase('d2'); await sync(c, remote); assert.equal(c.title('d2'), 'nova');
});
test('resposta perdida no caminho não vira conflito nem cópia', async () => {
  const p = new Phone(); p.create('r1', 'x'); await sync(p, remote); p.edit('r1', 'y');
  const drops: Remote = { ...remote, put: async (...a) => { await remote.put(...a); throw new RemoteError(0, 'caiu'); } };
  await assert.rejects(sync(p, drops)); assert.ok(p.map.get('r1')!.cloud.dirty);
  assert.equal((await sync(p, remote)).conflicts, 0); assert.deepEqual(p.map.get('r1')!.cloud, { version: 2, dirty: false });
});
test('edição feita durante o envio continua pendente', async () => {
  const p = new Phone(); p.create('e1', 'x');
  const slow: Remote = { ...remote, put: async (...a) => { const w = await remote.put(...a); if (a[0] === 'e1' && p.title('e1') === 'x') p.edit('e1', 'depois'); return w; } };
  await sync(p, slow); assert.deepEqual(p.map.get('e1')!.cloud, { version: 1, dirty: true });
  await sync(p, remote); assert.equal((await remote.get('e1'))!.song.title, 'depois');
});
test('servidor recriado do zero não apaga a biblioteca do aparelho', async () => {
  const d2 = mkdtempSync(path.join(tmpdir(), 'sync2-')), s2 = new Store(d2), srv = createApi({ store: s2, identify: createIdentifier([], s2) }); await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const other = api(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`, ''), p = new Phone(); p.create('z1', 'fica'); await sync(p, remote);
  await sync(p, other); assert.equal(p.title('z1'), 'fica'); assert.equal((await other.get('z1'))!.song.title, 'fica');
  srv.close(); srv.closeAllConnections(); s2.close(); rmSync(d2, { recursive: true });
});
test('seed intocado não sobe nem vira conflito; editado sobe', async () => {
  const a = new Phone(), b = new Phone(), plant = (p: Phone) => p.map.set('seed-1', { id: 'seed-1', song: make('exemplo'), rev: 0, cloud: { version: null, dirty: false } }); plant(a); plant(b);
  await sync(a, remote); assert.equal(await remote.get('seed-1'), null);
  a.edit('seed-1', 'mudei'); await sync(a, remote); assert.equal((await sync(b, remote)).conflicts, 0); assert.equal(b.title('seed-1'), 'mudei');
});
test('erros chegam com nome: sem servidor e senha errada', async () => {
  await assert.rejects(api('http://127.0.0.1:9', '').list(), (e: RemoteError) => e.status === 0);
  await assert.rejects(api(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'x').list(), /senha/);
});
