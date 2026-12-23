/** Fluxo de importação, igual no navegador e no servidor. As partes que dependem do ambiente entram por `Env`. */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { prepare, type Gray, type Prepared } from '../core/image.ts';
import { buildSongs, type Page } from '../core/layout.ts';
import type { Song } from '../core/song.ts';
import { pageTrust } from '../core/trust.ts';
import { ocrPage, type OcrEngine } from './ocr.ts';
import { nativePage, needsOcr } from './pdf.ts';

export interface Env {
  drawPage(page: PDFPageProxy, longSide: number): Promise<Gray>;
  prepare?(image: Gray): Promise<Prepared>;         // no navegador roda num worker; no servidor, direto
  ocr(): Promise<OcrEngine>;                        // só é chamado (e baixado) quando alguma página precisa
}
const prep = async (env: Env, g: Gray): Promise<Prepared> => (env.prepare ? env.prepare(g) : prepare(g));
export type Progress = (done: number, total: number, what: 'text' | 'ocr') => void;
/** `refused`: páginas que o OCR não leu com segurança; ficam fora de `songs`. `drafts` é o que deu para ler delas, para quem quiser insistir. */
export interface ImportResult { songs: Song[]; pages: number; ocrPages: number[]; skipped: number[]; refused: number[]; drafts: Song[] }
/** Separa as folhas confiáveis das que não são, antes de montar as músicas. */
function sift(scanned: Page[], title?: string): Pick<ImportResult, 'songs' | 'refused' | 'drafts'> {
  const trust = new Map(scanned.map(p => [p, pageTrust(p)])), bad = scanned.filter(p => trust.get(p) === 'refuse'), weak = scanned.filter(p => trust.get(p) === 'check').map(p => p.number);
  const make = (pages: Page[]): Song[] => buildSongs(pages, { type: 'ocr', fallbackTitle: title });
  const songs = make(scanned.filter(p => !bad.includes(p)));
  for (const s of songs) if (s.source.pages.some(n => weak.includes(n))) s.warnings.push('Leitura no limite: confira com o papel antes de tocar.');
  return { songs, refused: bad.map(p => p.number), drafts: bad.length ? make(bad) : [] };
}

export async function importPdf(doc: PDFDocumentProxy, env: Env, o: { title?: string; maxOcrPages?: number; onProgress?: Progress; signal?: AbortSignal } = {}): Promise<ImportResult> {
  const text: Page[] = [], scan: number[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    o.signal?.throwIfAborted();
    const page = await doc.getPage(i), p = await nativePage(page);
    if (needsOcr(p)) scan.push(i); else text.push(p);
    page.cleanup();
    o.onProgress?.(i, doc.numPages, 'text');
  }
  // capa e folha em branco dentro de um PDF de texto não justificam OCR de centenas de páginas
  const wanted = scan.slice(0, o.maxOcrPages ?? 150), skipped = scan.slice(wanted.length), scanned: Page[] = [];
  for (const [n, i] of wanted.entries()) {
    o.signal?.throwIfAborted();
    o.onProgress?.(n, wanted.length, 'ocr');
    const page = await doc.getPage(i);
    scanned.push(await ocrPage(await env.ocr(), (await prep(env, await env.drawPage(page, 2200))).image, i));
    page.cleanup();
  }
  const read = sift(scanned, o.title);
  const songs = [...buildSongs(text, { type: 'pdf-text', fallbackTitle: o.title }), ...read.songs].sort((a, b) => a.source.pages[0] - b.source.pages[0]);
  return { ...read, songs, pages: doc.numPages, ocrPages: wanted, skipped };
}
export async function importPhotos(photos: Gray[], env: Env, o: { title?: string; onProgress?: Progress; signal?: AbortSignal } = {}): Promise<ImportResult> {
  const pages: Page[] = [], notes: string[] = [];
  for (const [i, g] of photos.entries()) {
    o.signal?.throwIfAborted();
    o.onProgress?.(i, photos.length, 'ocr');
    const p = await prep(env, g);
    if (Math.max(g.w, g.h) < 1000) notes.push('Foto pequena: tire de mais perto para ler melhor.');
    pages.push(await ocrPage(await env.ocr(), p.image, i + 1));
  }
  const read = sift(pages, o.title);
  read.songs.forEach(s => s.warnings.push(...new Set(notes)));
  return { ...read, pages: photos.length, ocrPages: photos.map((_, i) => i + 1), skipped: [] };
}
