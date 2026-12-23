/** Motores no navegador: PDF.js, Tesseract e o worker de contas. O que é grande só é descompactado quando precisa. */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker } from 'tesseract.js';
import type { Analysis } from '../core/audio.ts';
import { toGray, type Gray, type Prepared } from '../core/image.ts';
import type { Env } from '../pipeline/import.ts';
import type { OcrEngine } from '../pipeline/ocr.ts';
import { asset, can, Missing, packed, scriptUrl } from './assets.ts';
import type { Ask } from './heavy.ts';

declare const __HEAVY__: string;                 // código do worker, embutido pelo build

const blobUrl = (code: string): string => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
let heavy: Worker | null = null, seq = 0;
const waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>();
type Distribute<T> = T extends unknown ? Omit<T, 'id'> : never;
function ask<T>(m: Distribute<Ask>): Promise<T> {
  if (!heavy) {
    heavy = new Worker(blobUrl(__HEAVY__));
    heavy.onmessage = (e: MessageEvent<{ id: number; ok?: never; error?: string }>) => { const w = waiting.get(e.data.id); waiting.delete(e.data.id); if (e.data.error) w?.no(new Error(e.data.error)); else w?.ok(e.data.ok!); };
  }
  const id = ++seq;
  return new Promise<T>((ok, no) => { waiting.set(id, { ok: ok as (v: never) => void, no }); heavy!.postMessage({ ...m, id }); });
}
export const analyzeAudio = (samples: Float32Array, rate: number): Promise<Analysis> => ask({ kind: 'analyze', samples, rate });

/** O PDF.js pede fontes e decodificadores (JBIG2 e JPEG 2000, comuns em escaneados) por aqui, e não por endereço. */
class LocalFiles {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    if (kind === 'cMapUrl') throw new Error(`Este PDF usa codificação asiática (${filename}), que esta versão não lê.`);
    return asset(filename);
  }
}
let pdfReady: Promise<void> | null = null;
export async function openPdf(data: ArrayBuffer): Promise<pdfjs.PDFDocumentProxy> {
  await (pdfReady ??= scriptUrl('pdf.worker.js').then(u => { pdfjs.GlobalWorkerOptions.workerSrc = u; }).catch((e: unknown) => { pdfReady = null; throw e; }));
  // os três endereços só precisam existir: com useWorkerFetch desligado, quem responde é LocalFiles
  return pdfjs.getDocument({ data: new Uint8Array(data), verbosity: 0, isEvalSupported: false, useWorkerFetch: false, BinaryDataFactory: LocalFiles, standardFontDataUrl: 'local/', cMapUrl: 'local/', wasmUrl: 'local/' } as Parameters<typeof pdfjs.getDocument>[0]).promise;
}
function canvas(w: number, h: number): CanvasRenderingContext2D {
  const c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(h);
  const x = c.getContext('2d', { willReadFrequently: true })!; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  return x;
}
const gray = (x: CanvasRenderingContext2D): Gray => toGray(x.getImageData(0, 0, x.canvas.width, x.canvas.height).data, x.canvas.width, x.canvas.height);
export async function openPhoto(f: Blob): Promise<Gray> {
  const b = await createImageBitmap(f), k = Math.min(1, 3000 / Math.max(b.width, b.height)), x = canvas(b.width * k, b.height * k);
  x.drawImage(b, 0, 0, x.canvas.width, x.canvas.height); b.close();
  return gray(x);
}
// módulo WebAssembly mínimo com uma instrução SIMD: o motor embutido precisa dela
const SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
async function startOcr(): Promise<OcrEngine> {
  if (!can('photo')) throw new Missing('leitor de foto');
  if (!WebAssembly.validate(SIMD)) throw new Error('Este aparelho é antigo demais para ler foto. PDF com texto e cifra colada funcionam.');
  // motor e worker num arquivo só: aberto direto do disco (file://), um worker não consegue ler outro endereço blob
  const code = await Promise.all([asset('ocr.core.js'), asset('ocr.worker.js')]), workerPath = URL.createObjectURL(new Blob([code[0], '\n;', code[1]], { type: 'text/javascript' }));
  // o Tesseract soma "/por.traineddata.gz" ao endereço; depois de '#' isso é ignorado na leitura
  const start = createWorker('por', 1, { workerPath, workerBlobURL: false, corePath: 'embutido.js', langPath: `data:application/octet-stream;base64,${packed('por.traineddata')}#`, gzip: true, cacheMethod: 'none' });
  // falha dentro do worker às vezes não volta como erro: sem este prazo a tela esperaria para sempre
  return await Promise.race([start, new Promise<never>((_, no) => setTimeout(() => no(new Error('O leitor de foto não abriu neste aparelho.')), 45_000))]) as unknown as OcrEngine;
}
let ocr: Promise<OcrEngine> | null = null;
export const env: Env = {
  async drawPage(page, longSide) {
    const v = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: longSide / Math.max(v.width, v.height) }), x = canvas(viewport.width, viewport.height);
    await page.render({ canvas: x.canvas, canvasContext: x, viewport }).promise;
    return gray(x);
  },
  ocr: () => (ocr ??= startOcr().catch((e: unknown) => { ocr = null; throw e; })),
  prepare: (image): Promise<Prepared> => ask({ kind: 'prepare', image }),
};

/** Página de PDF como imagem, para guardar a folha que o leitor recusou. */
export async function pagePicture(doc: pdfjs.PDFDocumentProxy, n: number): Promise<Blob> {
  const page = await doc.getPage(n), v = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: 1600 / Math.max(v.width, v.height) }), x = canvas(viewport.width, viewport.height);
  await page.render({ canvas: x.canvas, canvasContext: x, viewport }).promise;
  return new Promise((ok, no) => x.canvas.toBlob(b => (b ? ok(b) : no(new Error('Não consegui guardar a página.'))), 'image/jpeg', 0.85));
}

// ---------------------------------------------------------------- som
let ac: AudioContext | null = null;
export const audio = (): AudioContext => { ac ??= new AudioContext(); void ac.resume(); return ac; };
export function playNotes(midi: number[], strum = 0): void {
  const c = audio(), t0 = c.currentTime + 0.02;
  midi.forEach((m, i) => {
    const o = c.createOscillator(), g = c.createGain(), t = t0 + i * strum;
    o.type = 'triangle'; o.frequency.value = 440 * 2 ** ((m - 69) / 12);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5 / Math.max(3, midi.length), t + 0.01); g.gain.exponentialRampToValueAtTime(0.0008, t + 1.6);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + 1.7);
  });
}
export interface Recording { rate: number; samples(): Float32Array; stop(): void }
/** Microfone cru: os filtros de chamada (eco, ruído, ganho) destroem a harmonia. */
export async function record(onLevel: (v: number) => void, maxSeconds = 90): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  const c = audio(), code = `registerProcessor('rec',class extends AudioWorkletProcessor{process(i){if(i[0][0])this.port.postMessage(i[0][0].slice());return true}})`;
  await c.audioWorklet.addModule(blobUrl(code));
  const src = c.createMediaStreamSource(stream), node = new AudioWorkletNode(c, 'rec', { numberOfOutputs: 0 }), parts: Float32Array[] = []; let n = 0;
  node.port.onmessage = (e: MessageEvent<Float32Array>) => {
    parts.push(e.data); n += e.data.length; if (n % 2048 < 128) onLevel(Math.max(...e.data.map(Math.abs)));
    while (n > maxSeconds * c.sampleRate) n -= parts.shift()!.length;
  };
  src.connect(node);
  return { rate: c.sampleRate, samples() { const x = new Float32Array(n); let p = 0; for (const q of parts) { x.set(q, p); p += q.length; } return x; }, stop() { stream.getTracks().forEach(t => t.stop()); src.disconnect(); node.port.close(); } };
}
export async function decode(f: Blob): Promise<{ samples: Float32Array; rate: number }> {
  const b = await audio().decodeAudioData(await f.arrayBuffer()), out = new Float32Array(b.length);
  for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / b.numberOfChannels; }
  return { samples: out, rate: b.sampleRate };
}
