/** Peças que só existem no servidor: abrir PDF, desenhar página e carregar o Tesseract a partir de node_modules. */
import { createRequire } from 'node:module';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createWorker } from 'tesseract.js';
import { toGray, type Gray } from '../core/image.ts';
import type { OcrEngine } from './ocr.ts';

const root = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
export function openPdf(data: Uint8Array): Promise<pdfjs.PDFDocumentProxy> {
  return pdfjs.getDocument({ data: new Uint8Array(data), verbosity: 0, isEvalSupported: false, standardFontDataUrl: `${root}/standard_fonts/`, cMapUrl: `${root}/cmaps/`, wasmUrl: `${root}/wasm/` } as Parameters<typeof pdfjs.getDocument>[0]).promise;
}
export async function drawPage(page: pdfjs.PDFPageProxy, longSide: number): Promise<Gray> {
  const v1 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: longSide / Math.max(v1.width, v1.height) });
  const c = createCanvas(Math.round(vp.width), Math.round(vp.height)), ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvas: c as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport: vp }).promise;
  return toGray(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
}
export async function decodeImage(data: Uint8Array): Promise<Gray> {
  const im = await loadImage(Buffer.from(data)), k = Math.min(1, 3200 / Math.max(im.width, im.height));
  const c = createCanvas(Math.round(im.width * k), Math.round(im.height * k)), ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(im, 0, 0, c.width, c.height);
  return toGray(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
}
export async function createOcr(): Promise<OcrEngine & { terminate(): Promise<unknown> }> {
  const lang = path.join(path.dirname(createRequire(import.meta.url).resolve('@tesseract.js-data/por/package.json')), '4.0.0_best_int');
  return await createWorker('por', 1, { langPath: lang, gzip: true, cacheMethod: 'none' }) as unknown as OcrEngine & { terminate(): Promise<unknown> };
}
