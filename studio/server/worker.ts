/** Processo separado que tira trabalho da fila. OCR é pesado: aqui ele não trava a API, e se cair a fila devolve o trabalho. */
import { setTimeout as sleep } from 'node:timers/promises';
import { analyze } from '../core/audio.ts';
import { importPdf, importPhotos, type Env } from '../pipeline/import.ts';
import { createOcr, decodeImage, drawPage, openPdf } from '../pipeline/node.ts';
import { readWav } from './wav.ts';
import { Store, type Claimed } from './store.ts';

let engine: ReturnType<typeof createOcr> | null = null;
const env: Env = { drawPage, ocr: () => (engine ??= createOcr()) };

/** Erro do arquivo em si: tentar de novo não resolve. */
export class BadInput extends Error {}

export async function work(store: Store, j: Claimed, stop?: AbortSignal): Promise<unknown> {
  const data = store.getBlob(j.blob), lost = new AbortController(), signal = stop ? AbortSignal.any([lost.signal, stop]) : lost.signal;
  const onProgress = (done: number, total: number): void => { if (!store.heartbeat(j, Math.min(0.99, done / Math.max(1, total)))) lost.abort(new Error('trabalho passou para outro worker')); };
  if (j.kind === 'analyze') { let w; try { w = readWav(data); } catch (e) { throw new BadInput((e as Error).message); } return analyze(w.samples, w.sampleRate); }
  const title = j.name.replace(/\.\w{2,5}$/, '');
  if (j.type === 'application/pdf') {
    let doc; try { doc = await openPdf(data); } catch (e) { throw new BadInput(`PDF não abriu: ${(e as Error).message}`); }
    try { return await importPdf(doc, env, { title, onProgress, signal }); } finally { await doc.loadingTask.destroy(); }
  }
  let photo; try { photo = await decodeImage(data); } catch { throw new BadInput('imagem não abriu'); }
  return await importPhotos([photo], env, { title, onProgress, signal });
}
export async function runWorker(store: Store, stop: AbortSignal, idleMs = 400): Promise<void> {
  while (!stop.aborted) {
    const j = store.claim();
    if (!j) { await sleep(idleMs, undefined, { signal: stop }).catch(() => undefined); continue; }
    const beat = setInterval(() => store.heartbeat(j, store.job(j.id)?.progress ?? 0), 15_000);
    try { store.finish(j, await work(store, j, stop)); } catch (e) { if (stop.aborted) store.release(j); else store.fail(j, (e as Error).message, !(e instanceof BadInput)); } finally { clearInterval(beat); }
  }
  await (await engine)?.terminate();
}
if (process.argv[1]?.endsWith('worker.ts')) {
  const stop = new AbortController();
  process.on('SIGTERM', () => stop.abort()); process.on('SIGINT', () => stop.abort());
  process.on('disconnect', () => stop.abort());                       // a API morreu: não fica órfão
  const store = new Store(process.env.DATA_DIR ?? './data');
  await runWorker(store, stop.signal);
  store.close(); process.exit(0);
}
