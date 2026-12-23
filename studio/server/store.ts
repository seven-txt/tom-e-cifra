/** Banco (SQLite do próprio Node) e fila durável. Um arquivo só, sem Redis: basta para um servidor; a interface permite trocar depois. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateSong, type Song } from '../core/song.ts';
import type { Ledger, Reserve, Track } from './identify.ts';

export type JobKind = 'import' | 'analyze';
export interface Job { id: string; kind: JobKind; status: 'queued' | 'running' | 'done' | 'failed'; progress: number; attempts: number; error: string | null; result: unknown }
export interface Claimed { id: string; kind: JobKind; blob: string; name: string; type: string; attempt: number }
export interface SongEntry { id: string; version: number; deleted: boolean; title: string; artist: string; key: string }
interface Row { id: string; kind: JobKind; status: Job['status']; progress: number; attempts: number; error: string | null; result: string | null; blob: string; name: string; type: string }

/** Cada passo roda uma vez, dentro de transação, e `user_version` guarda até onde o banco chegou. Nunca edite um passo já publicado. */
const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
     lease_until INTEGER NOT NULL DEFAULT 0, blob TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, result TEXT, error TEXT, created INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS jobs_next ON jobs (status, created);
   CREATE TABLE IF NOT EXISTS songs (id TEXT PRIMARY KEY, version INTEGER NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL);`,
  `CREATE TABLE calls (clip TEXT NOT NULL, provider TEXT NOT NULL, n INTEGER NOT NULL, day TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('sent','match','none','failed')),
     lease_until INTEGER NOT NULL, track TEXT, error TEXT, PRIMARY KEY (clip, provider, n)) STRICT;
   CREATE INDEX calls_day ON calls (day);
   ALTER TABLE jobs ADD COLUMN pardons INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE songs ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;`,
];

export class Store implements Ledger {
  readonly db: DatabaseSync;
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(path.join(dir, 'blobs'), { recursive: true });
    this.db = new DatabaseSync(path.join(dir, 'studio.db'));
    // FULL: a reserva de gasto precisa estar no disco antes de a chamada paga sair
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
    this.atomic(() => {
      const at = (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
      if (at > MIGRATIONS.length) throw new Error('o banco é de uma versão mais nova do servidor');
      MIGRATIONS.slice(at).forEach(m => this.db.exec(m));
      this.db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
      this.db.prepare(`INSERT INTO meta VALUES ('epoch', ?) ON CONFLICT DO NOTHING`).run(randomUUID());
    });
  }
  close(): void { this.db.close(); }
  private atomic<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  /** Identidade do banco. Se ele for recriado, o aparelho percebe e não confia nas versões antigas. */
  epoch(): string { return (this.db.prepare(`SELECT value FROM meta WHERE key = 'epoch'`).get() as { value: string }).value; }

  // ---- gasto com identificação: reserva no banco ANTES da chamada, acerto depois
  reserve(clip: string, provider: string, budget: number, leaseMs: number, now = Date.now()): Reserve {
    return this.atomic((): Reserve => {
      const last = this.db.prepare('SELECT * FROM calls WHERE clip = ? AND provider = ? ORDER BY n DESC LIMIT 1').get(clip, provider) as { n: number; state: string; lease_until: number; track: string | null } | undefined;
      if (last?.state === 'match') return { go: false, why: 'known', track: JSON.parse(last.track!) as Track };
      if (last?.state === 'none') return { go: false, why: 'known', track: null };
      // 'sent' vencido: caiu no meio ou não respondeu. Pode ter sido cobrado, então não se repete sozinho.
      if (last?.state === 'sent') return { go: false, why: last.lease_until > now ? 'busy' : 'unconfirmed' };
      const day = new Date(now).toISOString().slice(0, 10), used = this.spent(day);
      if (used >= budget) return { go: false, why: 'budget' };
      const n = (last?.n ?? 0) + 1;
      this.db.prepare(`INSERT INTO calls (clip, provider, n, day, state, lease_until) VALUES (?, ?, ?, ?, 'sent', ?)`).run(clip, provider, n, day, now + leaseMs);
      return { go: true, n };
    });
  }
  settle(clip: string, provider: string, n: number, r: { state: 'match'; track: Track } | { state: 'none' } | { state: 'failed'; error: string }): void {
    this.db.prepare(`UPDATE calls SET state = ?, track = ?, error = ? WHERE clip = ? AND provider = ? AND n = ? AND state = 'sent'`)
      .run(r.state, r.state === 'match' ? JSON.stringify(r.track) : null, r.state === 'failed' ? r.error.slice(0, 200) : null, clip, provider, n);
  }
  /** Conta toda chamada que saiu, inclusive as que falharam: na dúvida, considera cobrada. */
  spent(day: string): number { return (this.db.prepare('SELECT count(*) n FROM calls WHERE day = ?').get(day) as { n: number }).n; }

  // ---- arquivos: nome = conteúdo, então mandar o mesmo PDF duas vezes ocupa uma vez só
  putBlob(data: Uint8Array): string {
    const id = createHash('sha256').update(data).digest('hex'), to = this.blobPath(id), tmp = `${to}.${randomUUID()}`;
    writeFileSync(tmp, data); renameSync(tmp, to);
    return id;
  }
  getBlob(id: string): Uint8Array { return readFileSync(this.blobPath(id)); }
  private blobPath(id: string): string { if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('blob inválido'); return path.join(this.dir, 'blobs', id); }

  // ---- fila com aluguel: se o worker morre no meio, o prazo vence e outro pega
  enqueue(kind: JobKind, data: Uint8Array, name: string, type: string): string {
    const blob = this.putBlob(data);
    return this.atomic(() => {
      const same = this.db.prepare(`SELECT id FROM jobs WHERE blob = ? AND kind = ? AND status IN ('queued','running','done') LIMIT 1`).get(blob, kind) as { id: string } | undefined;
      if (same) return same.id;
      const id = randomUUID();
      this.db.prepare(`INSERT INTO jobs (id, kind, status, blob, name, type, created) VALUES (?, ?, 'queued', ?, ?, ?, ?)`).run(id, kind, blob, name, type, Date.now());
      return id;
    });
  }
  claim(leaseMs = 60_000, maxAttempts = 3, now = Date.now()): Claimed | null {
    this.db.prepare(`UPDATE jobs SET status = 'failed', error = 'o processamento caiu ' || (attempts - pardons) || ' vezes' WHERE status = 'running' AND lease_until < ? AND attempts - pardons >= ?`).run(now, maxAttempts);
    const r = this.db.prepare(`UPDATE jobs SET status = 'running', attempts = attempts + 1, lease_until = ? WHERE id =
      (SELECT id FROM jobs WHERE status = 'queued' OR (status = 'running' AND lease_until < ?) ORDER BY created LIMIT 1) RETURNING *`).get(now + leaseMs, now) as unknown as Row | undefined;
    return r ? { id: r.id, kind: r.kind, blob: r.blob, name: r.name, type: r.type, attempt: r.attempts } : null;
  }
  /** Devolve false se o trabalho já foi para outro worker: quem perdeu o aluguel deve parar. */
  heartbeat(j: Claimed, progress: number, leaseMs = 60_000): boolean {
    return this.db.prepare(`UPDATE jobs SET progress = ?, lease_until = ? WHERE id = ? AND status = 'running' AND attempts = ?`).run(progress, Date.now() + leaseMs, j.id, j.attempt).changes === 1;
  }
  finish(j: Claimed, result: unknown): boolean {
    return this.db.prepare(`UPDATE jobs SET status = 'done', progress = 1, result = ?, error = NULL WHERE id = ? AND status = 'running' AND attempts = ?`).run(JSON.stringify(result), j.id, j.attempt).changes === 1;
  }
  /** `retry` = falha que pode passar sozinha; arquivo corrompido não melhora tentando de novo. */
  fail(j: Claimed, error: string, retry: boolean): void {
    this.db.prepare(`UPDATE jobs SET status = CASE WHEN ? AND attempts - pardons < 3 THEN 'queued' ELSE 'failed' END, error = ? WHERE id = ? AND status = 'running' AND attempts = ?`).run(retry ? 1 : 0, error.slice(0, 500), j.id, j.attempt);
  }
  /** Servidor desligando com calma: devolve o trabalho na hora e sem contar como queda. `attempts` segue subindo, porque é ele que barra worker atrasado. */
  release(j: Claimed): boolean {
    return this.db.prepare(`UPDATE jobs SET status = 'queued', lease_until = 0, pardons = pardons + 1 WHERE id = ? AND status = 'running' AND attempts = ?`).run(j.id, j.attempt).changes === 1;
  }
  job(id: string): Job | null {
    const r = this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as unknown as Row | undefined;
    return r ? { id: r.id, kind: r.kind, status: r.status, progress: r.progress, attempts: r.attempts, error: r.error, result: r.result ? JSON.parse(r.result) : null } : null;
  }
  queued(): number { return (this.db.prepare(`SELECT count(*) n FROM jobs WHERE status IN ('queued','running')`).get() as { n: number }).n; }
  /** Apaga arquivos e resultados antigos: PDF de cifra tem letra protegida, não é para acumular. */
  purge(olderThanMs: number): number {
    const old = this.db.prepare(`SELECT id, blob FROM jobs WHERE created < ? AND status IN ('done','failed')`).all(Date.now() - olderThanMs) as { id: string; blob: string }[];
    for (const j of old) {
      this.db.prepare('DELETE FROM jobs WHERE id = ?').run(j.id);
      if (!this.db.prepare('SELECT 1 FROM jobs WHERE blob = ?').get(j.blob)) rmSync(this.blobPath(j.blob), { force: true });
    }
    // arquivo sem dono: o processo caiu entre gravar o arquivo e registrar o trabalho
    for (const f of readdirSync(path.join(this.dir, 'blobs'))) {
      const at = path.join(this.dir, 'blobs', f);
      if (!this.db.prepare('SELECT 1 FROM jobs WHERE blob = ?').get(f.slice(0, 64)) && statSync(at).mtimeMs < Date.now() - olderThanMs) rmSync(at, { force: true });
    }
    return old.length;
  }

  // ---- músicas, com versão: dois aparelhos editando não se atropelam em silêncio
  song(id: string): { version: number; song: Song } | null {
    const r = this.db.prepare('SELECT version, body FROM songs WHERE id = ? AND deleted = 0').get(id) as { version: number; body: string } | undefined;
    return r ? { version: r.version, song: JSON.parse(r.body) as Song } : null;
  }
  /** Inclui as apagadas (só id e versão), para os outros aparelhos saberem que foi de propósito. */
  listSongs(): SongEntry[] {
    return (this.db.prepare(`SELECT id, version, deleted, iif(deleted, '', body ->> 'title') title, iif(deleted, '', body ->> 'artist') artist, iif(deleted, '', body ->> 'key') key FROM songs ORDER BY title`).all() as unknown as (Omit<SongEntry, 'deleted'> & { deleted: number })[])
      .map(r => ({ ...r, deleted: !!r.deleted }));
  }
  /** Ponto de partida, uma vez na vida do banco e só se ele estiver vazio. Apagar tudo depois não traz de volta. */
  seed(list: { id: string; song: Song }[]): number {
    return this.atomic(() => {
      const fresh = this.db.prepare(`INSERT INTO meta VALUES ('seeded', ?) ON CONFLICT DO NOTHING`).run(new Date().toISOString()).changes === 1;
      if (!fresh || this.db.prepare('SELECT 1 FROM songs LIMIT 1').get()) return 0;
      for (const x of list) this.db.prepare('INSERT INTO songs (id, version, body, updated) VALUES (?, 1, ?, ?)').run(x.id, JSON.stringify(validateSong(x.song)), Date.now());
      return list.length;
    });
  }
  /** `expected` = 0 cria; senão precisa bater com a versão atual. Devolve null em conflito. */
  saveSong(id: string, body: unknown, expected: number): number | null {
    const song = JSON.stringify(validateSong(body));
    const r = expected === 0
      ? this.db.prepare('INSERT INTO songs (id, version, body, updated) VALUES (?, 1, ?, ?) ON CONFLICT DO NOTHING').run(id, song, Date.now())
      : this.db.prepare('UPDATE songs SET version = version + 1, body = ?, updated = ?, deleted = 0 WHERE id = ? AND version = ?').run(song, Date.now(), id, expected);
    return r.changes === 1 ? expected + 1 : null;
  }
  /** Apaga o conteúdo e deixa só a marca. Também exige a versão: não se apaga o que outro aparelho acabou de mudar. */
  deleteSong(id: string, expected: number): number | null {
    const r = this.db.prepare(`UPDATE songs SET version = version + 1, body = '{}', updated = ?, deleted = 1 WHERE id = ? AND version = ? AND deleted = 0`).run(Date.now(), id, expected);
    return r.changes === 1 ? expected + 1 : null;
  }
}
