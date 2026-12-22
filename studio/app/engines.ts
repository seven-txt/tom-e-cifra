/** Motores no navegador: PDF.js, Tesseract e o worker de contas. O que é grande só é baixado quando precisa. */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker } from 'tesseract.js';
import type { Analysis } from '../core/audio.ts';
import { toGray, type Gray, type Prepared } from '../core/image.ts';
import type { Env } from '../pipeline/import.ts';
import type { OcrEngine } from '../pipeline/ocr.ts';
import type { Ask } from './heavy.ts';

declare const __HEAVY__: string;                 // código do worker, embutido pelo build
declare const __CDN__: { pdf: string; pdfWorkerHash: string; tesseract: string; core: string; lang: string };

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

let pdfReady: Promise<void> | null = null;
export async function openPdf(data: ArrayBuffer): Promise<pdfjs.PDFDocumentProxy> {
  await (pdfReady ??= fetch(`${__CDN__.pdf}/legacy/build/pdf.worker.min.mjs`, { integrity: __CDN__.pdfWorkerHash }).then(async r => { pdfjs.GlobalWorkerOptions.workerSrc = blobUrl(await r.text()); })
    .catch(() => { pdfReady = null; throw new Error('Sem internet para baixar o leitor de PDF (só na primeira vez).'); }));
  return pdfjs.getDocument({ data: new Uint8Array(data), verbosity: 0, isEvalSupported: false, standardFontDataUrl: `${__CDN__.pdf}/standard_fonts/`, cMapUrl: `${__CDN__.pdf}/cmaps/` } as Parameters<typeof pdfjs.getDocument>[0]).promise;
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
let ocr: Promise<OcrEngine> | null = null;
export const env: Env = {
  async drawPage(page, longSide) {
    const v = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: longSide / Math.max(v.width, v.height) }), x = canvas(viewport.width, viewport.height);
    await page.render({ canvas: x.canvas, canvasContext: x, viewport }).promise;
    return gray(x);
  },
  ocr: () => (ocr ??= createWorker('por', 1, { workerPath: __CDN__.tesseract, corePath: __CDN__.core, langPath: __CDN__.lang, gzip: true })
    .catch(() => { ocr = null; throw new Error('Sem internet para baixar o leitor de fotos (só na primeira vez).'); }) as unknown as Promise<OcrEngine>),
  prepare: (image): Promise<Prepared> => ask({ kind: 'prepare', image }),
};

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
