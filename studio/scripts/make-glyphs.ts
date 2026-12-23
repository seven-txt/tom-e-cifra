/**
 * Gera core/glyph-templates.ts a partir das fontes livres do sistema: node scripts/make-glyphs.ts
 * FreeSans, FreeSerif, FreeMono e JetBrains Mono ficam de FORA: são as fontes de prova do bench.
 */
import { writeFileSync } from 'node:fs';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { toGray } from '../core/image.ts';

writeFileSync(new URL('../core/glyph-templates.ts', import.meta.url), 'export const GLYPHS = "";\nexport const GRID_W = 12;\nexport const GRID_H = 16;\nexport const TEMPLATES = "";\n');
const { blobs, describe } = await import('../core/glyphs.ts');
const GLYPHS = 'ABCDEFGmb#/()+-°12345679Madgjisult,', W = 12, H = 16;
const wanted = ['Liberation Sans', 'Liberation Serif', 'Liberation Mono', 'DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono', 'Carlito', 'Caladea', 'Liberation Sans Narrow'];
const families = wanted.filter(f => GlobalFonts.has(f)), out: number[] = [], kept: { g: number; v: number[] }[] = [];
const c = createCanvas(300, 300), ctx = c.getContext('2d');
const shape = (ch: string, font: string) => {
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 300, 300); ctx.fillStyle = '#000'; ctx.font = font; ctx.fillText(ch, 80, 200);
  const g = toGray(ctx.getImageData(0, 0, 300, 300).data, 300, 300);
  g.d.forEach((v, i) => (g.d[i] = v < 128 ? 0 : 255));
  return blobs(g, 0, 0, 300, 300);
};
for (const f of families) for (const style of ['', 'bold ', 'italic ', 'bold italic ']) {
  const font = `${style}120px "${f}"`, cap = shape('E', font)[0], capH = cap.y1 - cap.y0;
  [...GLYPHS].forEach((ch, gi) => {
    let parts = shape(ch, font).sort((a, b) => b.area - a.area);
    if (!parts.length) return;
    let b = parts[0];
    if (parts.length > 1) {                                             // i e j: junta o pingo
      const x0 = Math.min(...parts.map(p => p.x0)), y0 = Math.min(...parts.map(p => p.y0)), x1 = Math.max(...parts.map(p => p.x1)), y1 = Math.max(...parts.map(p => p.y1)), mask = new Uint8Array((x1 - x0) * (y1 - y0));
      for (const p of parts) p.mask.forEach((v, i) => { if (v) mask[(p.y0 - y0 + Math.floor(i / (p.x1 - p.x0))) * (x1 - x0) + p.x0 - x0 + (i % (p.x1 - p.x0))] = 1; });
      b = { x0, y0, x1, y1, area: 0, mask }; parts = [];
    }
    const d = describe(b, capH, cap.y1);
    const v = [...d.grid].map(q => Math.round(q * 15));
    if (kept.some(k => k.g === gi && k.v.reduce((s, q, i) => s + (q - v[i]) ** 2, 0) / v.length / 225 < 0.012)) return;       // quase igual a outro molde
    kept.push({ g: gi, v });
    const byte = (x: number): number => Math.max(0, Math.min(255, Math.round(x)));
    out.push(gi, byte(d.aspect * 64), byte(d.height * 128), byte(d.bottom * 128 + 128));
    for (let i = 0; i < v.length; i += 2) out.push(v[i] * 16 + v[i + 1]);
  });
}
writeFileSync(new URL('../core/glyph-templates.ts', import.meta.url),
  `// GERADO por scripts/make-glyphs.ts. Não editar à mão. ${kept.length} moldes de ${families.length} famílias livres.\nexport const GLYPHS = ${JSON.stringify(GLYPHS)};\nexport const GRID_W = ${W};\nexport const GRID_H = ${H};\nexport const TEMPLATES =\n  '${Buffer.from(out).toString('base64')}';\n`);
console.log(families, kept.length, 'moldes', out.length, 'bytes');
