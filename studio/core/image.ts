/**
 * Preparo de foto e escaneado, sem biblioteca externa: roda igual no celular e no servidor.
 * Ordem: cinza → endireitar perspectiva (se a folha aparece inteira) → tirar sombra → desentortar → preto e branco.
 */
export interface Gray { w: number; h: number; d: Uint8Array }

export function toGray(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Gray {
  const d = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < d.length; i++, j += 4) {
    const a = rgba[j + 3] / 255;                                    // transparente = papel branco
    // o menor canal deixa acorde vermelho ou azul tão escuro quanto letra preta
    const lum = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2], min = Math.min(rgba[j], rgba[j + 1], rgba[j + 2]);
    d[i] = (0.5 * lum + 0.5 * min) * a + 255 * (1 - a);
  }
  return { w, h, d };
}
export function resize(g: Gray, w: number, h: number): Gray {
  if (w === g.w && h === g.h) return g;
  const d = new Uint8Array(w * h), sx = g.w / w, sy = g.h / h;
  if (sx > 1.5 || sy > 1.5) {                                       // reduzir: média da área, senão o traço some
    for (let y = 0; y < h; y++) {
      const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(g.h, Math.floor((y + 1) * sy)));
      for (let x = 0; x < w; x++) {
        const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(g.w, Math.floor((x + 1) * sx)));
        let s = 0;
        for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) s += g.d[v * g.w + u];
        d[y * w + x] = s / ((y1 - y0) * (x1 - x0));
      }
    }
    return { w, h, d };
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = sample(g, (x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5);
  return { w, h, d };
}
function sample(g: Gray, x: number, y: number, outside = 255): number {
  if (x < -1 || y < -1 || x > g.w || y > g.h) return outside;
  const x0 = Math.max(0, Math.min(g.w - 1, Math.floor(x))), y0 = Math.max(0, Math.min(g.h - 1, Math.floor(y)));
  const x1 = Math.min(g.w - 1, x0 + 1), y1 = Math.min(g.h - 1, y0 + 1), fx = Math.max(0, x - x0), fy = Math.max(0, y - y0);
  const a = g.d[y0 * g.w + x0], b = g.d[y0 * g.w + x1], c = g.d[y1 * g.w + x0], e = g.d[y1 * g.w + x1];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + e * fx) * fy;
}

/** Divide pelo brilho do papel em volta: some com sombra da mão, vinco e canto escuro. */
export function flattenLight(g: Gray): Gray {
  const k = Math.max(8, Math.round(Math.max(g.w, g.h) / 90)), sw = Math.ceil(g.w / k), sh = Math.ceil(g.h / k);
  let bg = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {       // papel = tons claros de cada quadradinho
    const v: number[] = [];
    for (let j = y * k; j < Math.min(g.h, (y + 1) * k); j += 2) for (let i = x * k; i < Math.min(g.w, (x + 1) * k); i += 2) v.push(g.d[j * g.w + i]);
    v.sort((a, b) => a - b);
    bg[y * sw + x] = v[Math.floor(v.length * 0.85)] ?? 255;
  }
  for (const op of ['max', 'mean'] as const) {                      // dilata por cima do texto grosso e suaviza
    const o = new Uint8Array(bg.length);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      let m = 0, n = 0;
      for (let j = Math.max(0, y - 1); j <= Math.min(sh - 1, y + 1); j++) for (let i = Math.max(0, x - 1); i <= Math.min(sw - 1, x + 1); i++) {
        const v = bg[j * sw + i]; if (op === 'max') m = Math.max(m, v); else { m += v; n++; }
      }
      o[y * sw + x] = op === 'max' ? m : m / n;
    }
    bg = o;
  }
  const small: Gray = { w: sw, h: sh, d: bg }, d = new Uint8Array(g.d.length);
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
    const i = y * g.w + x, b = Math.max(40, sample(small, (x + 0.5) / k - 0.5, (y + 0.5) / k - 0.5));
    d[i] = Math.min(255, (g.d[i] * 255) / b);
  }
  return { w: g.w, h: g.h, d };
}

/** Tarja escura com letra clara (títulos de apostila) e mesa escura em volta da folha: inverte só esses blocos. */
export function invertDark(g: Gray): Gray {
  const k = Math.max(6, Math.round(g.w / 120)), sw = Math.ceil(g.w / k), sh = Math.ceil(g.h / k), dark = new Uint8Array(sw * sh), d = g.d.slice();
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let n = 0, all = 0;
    for (let j = y * k; j < Math.min(g.h, (y + 1) * k); j += 2) for (let i = x * k; i < Math.min(g.w, (x + 1) * k); i += 2) { all++; if (g.d[j * g.w + i] < 110) n++; }
    dark[y * sw + x] = n > 0.55 * all ? 1 : 0;
  }
  const seen = new Uint8Array(dark.length);
  for (let s = 0; s < dark.length; s++) {
    if (!dark[s] || seen[s]) continue;
    const cells = [s]; seen[s] = 1;
    let x0 = sw, x1 = 0, y0 = sh, y1 = 0;
    for (let i = 0; i < cells.length; i++) {
      const x = cells[i] % sw, y = (cells[i] / sw) | 0;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (let v = Math.max(0, y - 1); v <= Math.min(sh - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(sw - 1, x + 1); u++) { const q = v * sw + u; if (dark[q] && !seen[q]) { seen[q] = 1; cells.push(q); } }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (bw < 12 || bh < 3 || cells.length < 0.45 * bw * bh) continue;           // letra grossa e linha de tabela ficam como estão
    // sombra também é escura, mas nela a letra é MAIS escura que o fundo; na tarja é mais clara
    const hist = new Array<number>(256).fill(0);
    let n = 0, m = 0, light = 0, ink = 0;
    for (const c of cells) for (let j = ((c / sw) | 0) * k; j < Math.min(g.h, (((c / sw) | 0) + 1) * k); j += 2) for (let i = (c % sw) * k; i < Math.min(g.w, ((c % sw) + 1) * k); i += 2) { hist[g.d[j * g.w + i]]++; n++; }
    for (let q = 0; m < 255 && (q += hist[m]) < n / 2;) m++;
    hist.forEach((v, i) => { if (i > m + 60) light += v; if (i < m - 35) ink += v; });
    if (light < 0.01 * n || light < ink) continue;
    for (let j = y0 * k; j < Math.min(g.h, (y1 + 1) * k); j++) for (let i = x0 * k; i < Math.min(g.w, (x1 + 1) * k); i++) d[j * g.w + i] = 255 - g.d[j * g.w + i];
  }
  return { w: g.w, h: g.h, d };
}

/** Limiar de Sauvola: cada ponto é comparado com a média e o contraste da vizinhança. */
export function binarize(g: Gray, radius = Math.max(8, Math.round(g.w / 90)), k = 0.22): Gray {
  const W = g.w + 1, s = new Float64Array(W * (g.h + 1)), q = new Float64Array(W * (g.h + 1)), d = new Uint8Array(g.d.length);
  for (let y = 0; y < g.h; y++) {
    let a = 0, b = 0;
    for (let x = 0; x < g.w; x++) {
      const v = g.d[y * g.w + x]; a += v; b += v * v;
      s[(y + 1) * W + x + 1] = s[y * W + x + 1] + a; q[(y + 1) * W + x + 1] = q[y * W + x + 1] + b;
    }
  }
  for (let y = 0; y < g.h; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(g.h, y + radius + 1);
    for (let x = 0; x < g.w; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(g.w, x + radius + 1), n = (x1 - x0) * (y1 - y0);
      const sum = (t: Float64Array): number => t[y1 * W + x1] - t[y0 * W + x1] - t[y1 * W + x0] + t[y0 * W + x0];
      const m = sum(s) / n, sd = Math.sqrt(Math.max(0, sum(q) / n - m * m));
      d[y * g.w + x] = g.d[y * g.w + x] < m * (1 + k * (sd / 128 - 1)) ? 0 : 255;
    }
  }
  return { w: g.w, h: g.h, d };
}

/** Ângulo do texto em graus. Na inclinação certa, a soma por linha fica com picos altos e vales limpos. */
export function skewAngle(g: Gray, max = 15): number {
  const k = Math.min(1, 900 / Math.max(g.w, g.h)), s = binarize(flattenLight(resize(g, Math.round(g.w * k), Math.round(g.h * k))));
  const xs: number[] = [], ys: number[] = [], mx = s.w * 0.04, my = s.h * 0.04;
  for (let y = Math.ceil(my); y < s.h - my; y++) for (let x = Math.ceil(mx); x < s.w - mx; x++) if (!s.d[y * s.w + x]) { xs.push(x); ys.push(y); }
  if (xs.length < 200) return 0;
  const hist = new Float64Array(s.h + s.w);
  const score = (deg: number): number => {
    hist.fill(0);
    const t = Math.tan((deg * Math.PI) / 180), off = s.w / 2;
    for (let i = 0; i < xs.length; i++) hist[Math.max(0, Math.min(hist.length - 1, Math.round(ys[i] - (xs[i] - s.w / 2) * t + off)))]++;
    let v = 0;
    for (let i = 1; i < hist.length; i++) v += (hist[i] - hist[i - 1]) ** 2;
    return v;
  };
  let best = 0, bs = -1;
  const scan = (from: number, to: number, step: number): void => { for (let a = from; a <= to + 1e-9; a += step) { const v = score(a); if (v > bs) { bs = v; best = a; } } };
  scan(-max, max, 0.5); scan(best - 0.5, best + 0.5, 0.1);
  return bs > 1.05 * score(0) ? best : 0;
}
export function rotate(g: Gray, deg: number): Gray {
  if (Math.abs(deg) < 0.05) return g;
  const r = (deg * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r), w = Math.round(Math.abs(g.w * c) + Math.abs(g.h * s)), h = Math.round(Math.abs(g.h * c) + Math.abs(g.w * s));
  const d = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x - w / 2, v = y - h / 2;
    d[y * w + x] = sample(g, u * c - v * s + g.w / 2, u * s + v * c + g.h / 2);
  }
  return { w, h, d };
}

type Pt = [number, number];
/** Cantos de uma folha clara sobre fundo escuro (foto de cima da mesa). Devolve null se a folha não está clara. */
export function findSheet(g: Gray): Pt[] | null {
  const k = 400 / Math.max(g.w, g.h), s = resize(g, Math.round(g.w * k), Math.round(g.h * k)), hist = new Array<number>(256).fill(0);
  s.d.forEach(v => hist[v]++);
  let sum = 0, sb = 0, nb = 0, best = 0, th = 128;
  hist.forEach((n, v) => (sum += n * v));
  for (let v = 0; v < 256; v++) {                                   // Otsu
    nb += hist[v]; sb += v * hist[v];
    const nf = s.d.length - nb; if (!nb || !nf) continue;
    const between = nb * nf * (sb / nb - (sum - sb) / nf) ** 2;
    if (between > best) { best = between; th = v; }
  }
  // maior mancha clara
  const label = new Int32Array(s.d.length), stack: number[] = [];
  let big = 0, bigN = 0, id = 0;
  for (let i = 0; i < s.d.length; i++) {
    if (label[i] || s.d[i] <= th) continue;
    id++; let n = 0; stack.push(i); label[i] = id;
    while (stack.length) {
      const p = stack.pop()!, x = p % s.w; n++;
      for (const q of [x > 0 ? p - 1 : -1, x < s.w - 1 ? p + 1 : -1, p - s.w, p + s.w]) if (q >= 0 && q < s.d.length && !label[q] && s.d[q] > th) { label[q] = id; stack.push(q); }
    }
    if (n > bigN) { bigN = n; big = id; }
  }
  if (bigN < 0.25 * s.d.length) return null;
  const ext: [number, Pt][] = [[Infinity, [0, 0]], [Infinity, [0, 0]], [Infinity, [0, 0]], [Infinity, [0, 0]]];
  let edge = 0;
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
    if (label[y * s.w + x] !== big) continue;
    if (!x || !y || x === s.w - 1 || y === s.h - 1) edge++;
    [x + y, y - x, -x - y, x - y].forEach((v, i) => { if (v < ext[i][0]) ext[i] = [v, [x, y]]; });     // ↖ ↗ ↘ ↙
  }
  if (edge > 0.25 * (s.w + s.h)) return null;                       // a folha encosta na borda: já está enquadrada
  const c = ext.map(e => e[1]);
  const area = Math.abs(c.reduce((a, p, i) => a + p[0] * c[(i + 1) % 4][1] - c[(i + 1) % 4][0] * p[1], 0)) / 2;
  if (area < 0.25 * s.d.length || bigN < 0.75 * area) return null;
  return c.map(([x, y]) => [x / k, y / k]);
}
/** Estica os quatro cantos para um retângulo (homografia). */
export function warpSheet(g: Gray, c: Pt[]): Gray {
  const len = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const w = Math.round(Math.max(len(c[0], c[1]), len(c[3], c[2]))), h = Math.round(Math.max(len(c[0], c[3]), len(c[1], c[2])));
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = c;
  const dx1 = x1 - x2, dx2 = x3 - x2, sx = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, sy = y0 - y1 + y2 - y3, den = dx1 * dy2 - dx2 * dy1;
  const gg = (sx * dy2 - dx2 * sy) / den, hh = (dx1 * sy - sx * dy1) / den;
  const A = x1 - x0 + gg * x1, B = x3 - x0 + hh * x3, D = y1 - y0 + gg * y1, E = y3 - y0 + hh * y3, d = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / w, v = y / h, z = gg * u + hh * v + 1;
    d[y * w + x] = sample(g, (A * u + B * v + x0) / z, (D * u + E * v + y0) / z);
  }
  return { w, h, d };
}

export interface Prepared { image: Gray; angle: number; warped: boolean; contrast: number }
/** `targetH` ~2200 px dá letra de 25 a 35 px numa folha A4, a faixa em que o OCR acerta mais. */
export function prepare(input: Gray, targetH = 2200): Prepared {
  let g = input;
  const sheet = findSheet(g);
  if (sheet) g = warpSheet(g, sheet);
  const k = targetH / Math.max(g.w, g.h);
  if (k < 0.8 || k > 1.25) g = resize(g, Math.round(g.w * Math.min(k, 3)), Math.round(g.h * Math.min(k, 3)));
  g = flattenLight(invertDark(g));
  const angle = skewAngle(g);
  g = rotate(g, angle);
  let sum = 0, sq = 0;
  for (const v of g.d) { sum += v; sq += v * v; }
  const contrast = Math.sqrt(Math.max(0, sq / g.d.length - (sum / g.d.length) ** 2)) / 128;
  return { image: binarize(g), angle, warped: !!sheet, contrast };
}
export function crop(g: Gray, x: number, y: number, w: number, h: number, pad = 0): Gray {
  x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
  const W = w + 2 * pad, H = h + 2 * pad, d = new Uint8Array(W * H).fill(255);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const u = x + i, v = y + j;
    if (u >= 0 && v >= 0 && u < g.w && v < g.h) d[(j + pad) * W + i + pad] = g.d[v * g.w + u];
  }
  return { w: W, h: H, d };
}
/** PGM: formato trivial que o Tesseract lê direto, sem canvas nem compressão. */
export function toPGM(g: Gray): Uint8Array {
  const head = new TextEncoder().encode(`P5\n${g.w} ${g.h}\n255\n`), out = new Uint8Array(head.length + g.d.length);
  out.set(head); out.set(g.d, head.length);
  return out;
}
