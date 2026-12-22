/**
 * Sincronização. O aparelho é o dono: toda edição grava aqui primeiro e funciona sem internet; o servidor recebe depois.
 * Regra única: nunca escolher sozinho entre duas edições. Conflito guarda as duas e pergunta.
 */
import { withIds, type Song } from '../core/song.ts';
import type { Remote } from './remote.ts';

export interface Cloud {
  version: number | null;          // última versão do servidor que este aparelho conhece; null = nunca subiu
  dirty: boolean;                  // há edição que o servidor ainda não tem
  theirs?: { version: number; song: Song | null };        // conflito aberto; song null = foi apagada no outro aparelho
}
export interface Item { id: string; song: Song; cloud: Cloud; rev: number }      // rev sobe a cada edição
export interface Gone { id: string; version: number }
export interface Local {
  items(): Item[];
  /** Grava só se `rev` ainda for o mesmo: a pessoa pode ter editado durante a rede. Devolve se gravou. */
  update(id: string, rev: number, change: { song?: Song; cloud: Cloud }): Promise<boolean>;
  add(id: string, song: Song, version: number): Promise<void>;
  drop(id: string): Promise<void>;
  gone(): Promise<Gone[]>; forget(id: string): Promise<void>;
  epoch(): string | null; setEpoch(e: string): void;
}
export interface Report { sent: number; received: number; conflicts: number }
const same = (a: Song, b: Song): boolean => JSON.stringify(withIds(a)) === JSON.stringify(withIds(b));

export async function sync(local: Local, remote: Remote): Promise<Report> {
  const r: Report = { sent: 0, received: 0, conflicts: 0 }, { epoch, songs } = await remote.list();
  if (local.epoch() !== epoch) {                                   // servidor novo ou recriado: as versões antigas não valem nada
    for (const i of local.items()) await local.update(i.id, i.rev, { cloud: { version: null, dirty: i.cloud.dirty || i.cloud.version !== null } });      // seed intocado continua fora
    for (const g of await local.gone()) await local.forget(g.id);
    local.setEpoch(epoch);
  }
  const there = new Map(songs.map(s => [s.id, s]));
  for (const g of await local.gone()) {                            // apagadas aqui
    const s = there.get(g.id);
    if (s && !s.deleted) { if (s.version === g.version) { await remote.remove(g.id, g.version); there.delete(g.id); r.sent++; } }      // versão diferente: outro aparelho editou, a música volta
    else there.delete(g.id);
    await local.forget(g.id);
  }
  const mine = new Set(local.items().map(i => i.id));
  for (const s of there.values()) {
    if (s.deleted || mine.has(s.id)) continue;
    const got = await remote.get(s.id); if (got) { await local.add(s.id, got.song, got.version); r.received++; }
  }
  for (const i of local.items()) {
    const s = there.get(i.id), known = i.cloud.version;
    if (!i.cloud.dirty) {
      if (!s) { if (known !== null && !songs.some(x => x.id === i.id)) await push(i, null); continue; }      // sumiu sem marca de apagada: devolve, nunca apaga daqui
      // `known` nulo aqui é música do seed que ninguém mexeu: vale a do servidor, sem perguntar
      if (s.version === known) continue;
      if (s.deleted) { await local.drop(i.id); r.received++; continue; }
      const got = await remote.get(i.id); if (got && await local.update(i.id, i.rev, { song: got.song, cloud: { version: got.version, dirty: false } })) r.received++;
    } else if (!s) await push(i, null);
    else if (s.version === known) await push(i, known);
    else await clash(i, s.deleted ? { version: s.version, song: null } : undefined);
  }
  r.conflicts = local.items().filter(i => i.cloud.theirs).length;
  return r;

  async function push(i: Item, version: number | null): Promise<void> {
    const w = await remote.put(i.id, i.song, version);
    if (!w.ok) return clash(i);
    r.sent++;
    if (await local.update(i.id, i.rev, { cloud: { version: w.version, dirty: false } })) return;
    const now = local.items().find(x => x.id === i.id);             // editou durante o envio: guarda a versão e deixa pendente
    if (now) await local.update(now.id, now.rev, { cloud: { version: w.version, dirty: true } });
  }
  async function clash(i: Item, theirs?: Cloud['theirs']): Promise<void> {
    const t = theirs ?? await remote.get(i.id);
    if (!t) return;                                                 // mudou de novo agora: a próxima rodada resolve
    // mesmo conteúdo = a gravação tinha chegado e só a resposta se perdeu
    if (t.song && same(t.song, i.song)) { await local.update(i.id, i.rev, { cloud: { version: t.version, dirty: false } }); return; }
    await local.update(i.id, i.rev, { cloud: { ...i.cloud, dirty: true, theirs: t } });
  }
}
/** Escolha da pessoa. `mine` só acerta a versão: quem envia é a próxima sincronização, com If-Match normal. */
export function settle(i: Item, choice: 'mine' | 'theirs'): { song?: Song; cloud: Cloud } | 'drop' {
  const t = i.cloud.theirs!;
  if (choice === 'mine') return { cloud: { version: t.version, dirty: true } };
  return t.song ? { song: t.song, cloud: { version: t.version, dirty: false } } : 'drop';
}
