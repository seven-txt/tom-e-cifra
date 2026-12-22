/** Peças grandes que o build embutiu nesta página (gzip em base64). Nada aqui usa a rede. */
declare const __ASSETS__: string[];
export type Feature = 'pdf' | 'photo' | 'scan';
/** O que cada função precisa. Faltou uma peça, só a função dela é desligada. */
const NEEDS: Record<Feature, (name: string) => boolean> = {
  pdf: n => n === 'pdf.worker.js',
  photo: n => /^ocr\.|^por\./.test(n),
  scan: n => /^ocr\.|^por\.|\.(wasm|pfb|ttf)$|^pdf\.worker/.test(n),
};
const TITLE: Record<Feature, string> = { pdf: 'abrir PDF', photo: 'ler foto', scan: 'ler PDF escaneado' };
export class Missing extends Error { constructor(what: string) { super(`Falta uma peça desta cópia do app (${what}). Abra o link de novo com internet para completar.`); } }

const find = (name: string): HTMLElement | null => document.querySelector(`[data-asset="${name}"]`);
/** Presente e inteira? Confere o tamanho sem descompactar, então custa quase nada ao abrir. */
const whole = (name: string): boolean => { const e = find(name), t = e?.textContent ?? '', n = t.length / 4 * 3 - (t.endsWith('==') ? 2 : t.endsWith('=') ? 1 : 0); return !!e && n === Number(e.dataset.size); };
export const can = (f: Feature): boolean => typeof DecompressionStream === 'function' && __ASSETS__.filter(NEEDS[f]).every(whole);
export const lost = (): string[] => (Object.keys(NEEDS) as Feature[]).filter(f => !can(f)).map(f => TITLE[f]);

/** Como veio na página: gzip em base64. */
export const packed = (name: string): string => { if (!whole(name)) throw new Missing(name); return find(name)!.textContent!; };
/** O gzip confere CRC e tamanho: peça trocada no caminho dá erro aqui, não resultado errado depois. */
export async function asset(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const zip = new Blob([Uint8Array.from(atob(packed(name)), c => c.charCodeAt(0))]);
  try { return new Uint8Array(await new Response(zip.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()); } catch { throw new Missing(name); }
}
export const scriptUrl = async (name: string): Promise<string> => URL.createObjectURL(new Blob([await asset(name)], { type: 'text/javascript' }));

export type Offline = 'file' | 'saved' | 'page-only';
/** `file` = aberto do aparelho ou do APK, sempre disponível; `saved` = o navegador guardou; `page-only` = só enquanto a aba viver. */
export async function keepOffline(): Promise<Offline> {
  if (location.protocol === 'file:' || location.hostname === 'appassets.androidplatform.net') return 'file';
  try {
    await navigator.serviceWorker.register('estudio-sw.js', { scope: 'estudio.html' });
    await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(no, 60_000))]);
    void navigator.storage?.persist?.();                            // pede para o navegador não apagar músicas quando faltar espaço
    return 'saved';
  } catch { return 'page-only'; }
}
