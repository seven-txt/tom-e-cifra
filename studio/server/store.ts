/** Banco (SQLite do próprio Node) e fila durável. Um arquivo só, sem Redis: basta para um servidor; a interface permite trocar depois. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validateSong, type Song } from '../core/song.ts';

export type JobKind = 'import' | 'analyze';
export interface Job { id: string; kind: JobKind; status: 'queued' | 'running' | 'done' | 'failed'; progress: number; attempts: number; error: string | null; result: unknown }
export interface Claimed { id: string; kind: JobKind; blob: string; name: string; type: string; attempt: number }
interface Row { id: string; kind: JobKind; status: Job['status']; progress: number; attempts: number; error: string | null; result: string | null; blob: string; name: string; type: string }

export class Store {
  readonly db: DatabaseSync;
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(path.join(dir, 'blobs'), { recursive: true });
    this.db = new DatabaseSync(path.join(dir, 'studio.db'));
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, progress REAL NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
        lease_until INTEGER NOT NULL DEFAULT 0, blob TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, result TEXT, error TEXT, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS jobs_next ON jobs (status, created);
      CREATE TABLE IF NOT EXISTS songs (id TEXT PRIMARY KEY, version INTEGER NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL);`);
  }
  close(): void { this.db.close(); }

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
    const same = this.db.prepare(`SELECT id FROM jobs WHERE blob = ? AND kind = ? AND status IN ('queued','running','done') LIMIT 1`).get(blob, kind) as { id: string } | undefined;
    if (same) return same.id;
    const id = randomUUID();
    this.db.prepare(`INSERT INTO jobs (id, kind, status, blob, name, type, created) VALUES (?, ?, 'queued', ?, ?, ?, ?)`).run(id, kind, blob, name, type, Date.now());
    return id;
  }
  claim(leaseMs = 60_000, maxAttempts = 3, now = Date.now()): Claimed | null {
    this.db.prepare(`UPDATE jobs SET status = 'failed', error = 'o processamento caiu ' || attempts || ' vezes' WHERE status = 'running' AND lease_until < ? AND attempts >= ?`).run(now, maxAttempts);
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
    this.db.prepare(`UPDATE jobs SET status = ?, error = ? WHERE id = ? AND status = 'running' AND attempts = ?`).run(retry && j.attempt < 3 ? 'queued' : 'failed', error.slice(0, 500), j.id, j.attempt);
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
    return old.length;
  }

  // ---- músicas, com versão: dois aparelhos editando não se atropelam em silêncio
  song(id: string): { version: number; song: Song } | null {
    const r = this.db.prepare('SELECT version, body FROM songs WHERE id = ?').get(id) as { version: number; body: string } | undefined;
    return r ? { version: r.version, song: JSON.parse(r.body) as Song } : null;
  }
  listSongs(): { id: string; version: number; title: string; artist: string; key: string }[] {
    return this.db.prepare(`SELECT id, version, body ->> 'title' title, body ->> 'artist' artist, body ->> 'key' key FROM songs ORDER BY title`).all() as never;
  }
  /** `expected` = 0 cria; senão precisa bater com a versão atual. Devolve null em conflito. */
  saveSong(id: string, body: unknown, expected: number): number | null {
    const song = JSON.stringify(validateSong(body));
    const r = expected === 0
      ? this.db.prepare('INSERT INTO songs (id, version, body, updated) VALUES (?, 1, ?, ?) ON CONFLICT DO NOTHING').run(id, song, Date.now())
      : this.db.prepare('UPDATE songs SET version = version + 1, body = ?, updated = ? WHERE id = ? AND version = ?').run(song, Date.now(), id, expected);
    return r.changes === 1 ? expected + 1 : null;
  }
  deleteSong(id: string): boolean { return this.db.prepare('DELETE FROM songs WHERE id = ?').run(id).changes === 1; }
}
