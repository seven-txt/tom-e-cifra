/** Contas pesadas fora da tela: análise de áudio e preparo de foto rodam aqui para o app não travar. */
import { analyze } from '../core/audio.ts';
import { prepare, type Gray } from '../core/image.ts';

export type Ask = { id: number; kind: 'analyze'; samples: Float32Array; rate: number } | { id: number; kind: 'prepare'; image: Gray };
self.onmessage = (e: MessageEvent<Ask>) => {
  const m = e.data;
  try { postMessage({ id: m.id, ok: m.kind === 'analyze' ? analyze(m.samples, m.rate) : prepare(m.image) }); }
  catch (err) { postMessage({ id: m.id, error: (err as Error).message }); }
};
