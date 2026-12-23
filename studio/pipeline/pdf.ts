/** PDF: caminho com texto (coordenadas exatas) e decisão, página a página, de quando mandar para o OCR. */
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { charEdges, splitWords, type Page, type Token } from '../core/layout.ts';

interface Item { str: string; transform: number[]; width: number; height: number; fontName: string }

/** Fonte de largura fixa? Compara o quanto a largura por caractere varia nos dois modelos. */
function monoFonts(items: Item[]): Set<string> {
  const by = new Map<string, Item[]>();
  for (const it of items) if (it.str.trim().length > 3) (by.get(it.fontName) ?? by.set(it.fontName, []).get(it.fontName)!).push(it);
  const spread = (v: number[]): number => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) / m; };
  const out = new Set<string>();
  for (const [font, list] of by) {
    if (list.length < 3) continue;
    const size = (i: Item): number => Math.hypot(i.transform[2], i.transform[3]) || 1;
    if (spread(list.map(i => i.width / i.str.length / size(i))) < 0.02) out.add(font);
  }
  return out;
}

export async function nativePage(page: PDFPageProxy): Promise<Page> {
  const vp = page.getViewport({ scale: 1 });
  const items = (await page.getTextContent()).items.filter((i): i is typeof i & Item => 'str' in i && i.str.trim() !== '');
  const mono = monoFonts(items), tokens: Token[] = [];
  const [a, b, c, d, e, f] = vp.transform;                                    // já inclui rotação da página
  for (const it of items) {
    const [, , c2, d2, tx, ty] = it.transform;
    const x = a * tx + c * ty + e, y = b * tx + d * ty + f, h = Math.hypot(c2, d2);
    const dirX = a * it.transform[0] + c * it.transform[1];
    if (h < 1 || Math.abs(dirX) < 0.5 * Math.hypot(it.transform[0], it.transform[1])) continue;    // texto de lado (marca d'água)
    const t: Token = { text: it.str, x, y, w: it.width, h, conf: 1 };
    t.cx = charEdges(it.str, x, it.width, mono.has(it.fontName));
    tokens.push(...splitWords(t));
  }
  return { number: page.pageNumber, width: vp.width, height: vp.height, tokens: dedupe(tokens) };
}
/** "Negrito falso" desenha a mesma palavra duas vezes com um desvio mínimo. */
function dedupe(tokens: Token[]): Token[] {
  const seen = new Map<string, Token[]>();
  return tokens.filter(t => {
    const same = seen.get(t.text) ?? [];
    if (same.some(s => Math.abs(s.x - t.x) < 0.12 * t.h && Math.abs(s.y - t.y) < 0.12 * t.h)) return false;
    seen.set(t.text, [...same, t]);
    return true;
  });
}
/** Texto que não é texto: página escaneada (vazia), texto em curvas, ou fonte sem mapa de letras (símbolos). */
export function needsOcr(p: Page): boolean {
  const s = p.tokens.map(t => t.text).join('');
  if (s.length < 12) return true;
  const odd = [...s].filter(ch => /[\uE000-\uF8FF\uFFFD\u0000-\u001f]/.test(ch)).length;
  return odd / s.length > 0.2;
}
export type { PDFDocumentProxy };
