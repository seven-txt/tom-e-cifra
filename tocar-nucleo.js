/* Aba Tocar: a parte que pensa (sem tela). Testes em tocar/teste.mjs.
   Nota = {p: tecla MIDI, s: início (s), e: fim (s), v: força 0..1, h: 'E' mão esquerda | 'D' direita, f: dedo} */
(function (raiz) {
'use strict';
const SUS = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'], BEM = ['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];
const mod = (a, n) => ((a % n) + n) % n;
const usaBemol = (k, m) => m ? [0,2,3,5,7,10].includes(k) : [1,3,5,8,10].includes(k);
const nome = (pc, bem) => (bem ? BEM : SUS)[mod(pc, 12)];
const preta = p => [1,3,6,8,10].includes(mod(p, 12));

/* ---------- do ouvido para notas ---------- */
function notasDoOuvido(o, { corteInicio = .5, corteSom = .3, minimo = 11, folga = 11, grave = 28, aguda = 96 } = {}) {
  const { n, soando, inicio, tempo } = o, W = 88, resto = Float32Array.from(soando), ini = Float32Array.from(inicio);
  // reforça começos que o modelo só percebeu como aumento do som
  let maxI = 0, maxD = 0; const dif = new Float32Array(n * W);
  for (let i = 0; i < n * W; i++) if (ini[i] > maxI) maxI = ini[i];
  for (let t = 2; t < n; t++) for (let k = 0; k < W; k++) {
    const a = soando[t*W+k], d = Math.max(0, Math.min(a - soando[(t-1)*W+k], a - soando[(t-2)*W+k])); dif[t*W+k] = d; if (d > maxD) maxD = d;
  }
  if (maxD > 0) for (let i = 0; i < n * W; i++) ini[i] = Math.max(ini[i], dif[i] / maxD * maxI);
  const saida = [], kMin = grave - 21, kMax = aguda - 21;
  const nota = (k, a, b) => { let v = 0; for (let j = a; j < b; j++) v += soando[j*W+k]; saida.push({ p: k + 21, s: tempo[a], e: tempo[b], v: Math.min(1, v / (b - a)) }); };
  for (let t = n - 2; t >= 1; t--) for (let k = kMin; k <= kMax; k++) {
    const v = ini[t*W+k]; if (v < corteInicio || v <= ini[(t-1)*W+k] || v <= ini[(t+1)*W+k]) continue;
    let i = t + 1, q = 0; while (i < n - 1 && q < folga) { q = resto[i*W+k] < corteSom ? q + 1 : 0; i++; } i -= q;
    if (i - t <= minimo) continue;
    nota(k, t, i);
    for (let j = t; j < i; j++) { resto[j*W+k] = 0; if (k < 87) resto[j*W+k+1] = 0; if (k) resto[j*W+k-1] = 0; }
  }
  // o que sobrou soando sem um começo claro (voz, cordas)
  for (let k = kMin; k <= kMax; k++) for (let t = 0; t < n; t++) {
    if (resto[t*W+k] < corteSom) continue;
    let i = t + 1, q = 0; while (i < n - 1 && q < folga) { q = resto[i*W+k] < corteSom ? q + 1 : 0; i++; } i -= q;
    if (i - t > minimo * 1.5) nota(k, t, i); t = Math.max(t, i);
  }
  // bateria e outros ataques às vezes partem uma nota longa em duas: junta se o som não caiu e o modelo não viu um começo próprio
  saida.sort((a, b) => a.p - b.p || a.s - b.s); const R = [], qd = t => { let a = 0, b = n; while (b - a > 1) { const m = (a + b) >> 1; if (tempo[m] <= t + 1e-6) a = m; else b = m; } return a; };
  for (const x of saida) { const u = R.at(-1); if (u && u.p === x.p && x.s - u.e < .05) { const c = qd(x.s), k = x.p - 21; let vale = 1, comeco = 0; for (let j = Math.max(0, c - 4); j <= Math.min(n - 1, c + 4); j++) { vale = Math.min(vale, soando[j*W+k]); comeco = Math.max(comeco, inicio[j*W+k]); } if (vale > .75 * Math.min(u.v, x.v) && comeco < .7) { u.v = Math.max(u.v, x.v); u.e = Math.max(u.e, x.e); continue; } } R.push(x); }
  return R.sort((a, b) => a.s - b.s || a.p - b.p);
}

/* ---------- pulso ---------- */
function batidas(notas, dur) {
  const H = .01, N = Math.ceil(dur / H) + 1, env = new Float32Array(N);
  for (const x of notas) { const c = Math.round(x.s / H), g = x.v * (x.p < 52 ? 1.6 : 1); for (let i = -4; i <= 4; i++) if (c + i >= 0 && c + i < N) env[c+i] += g * Math.exp(-i * i / 6); }
  for (let i = 0; i < N; i++) env[i] = Math.sqrt(env[i]);
  let melhor = 60, nota = -1;
  const ac = lag => { let s = 0; const a = Math.floor(lag), f = lag - a; for (let i = 0; i + a + 1 < N; i++) s += env[i] * (env[i+a] * (1 - f) + env[i+a+1] * f); return s / (N - lag); };
  for (let bpm = 50; bpm <= 170; bpm += .5) { const L = 60 / bpm / H; if (L * 4 > N) continue;
    const v = (ac(L) + .5 * ac(L * 2) + .5 * ac(L * 4) + .25 * ac(L / 2)) * Math.exp(-.5 * (Math.log2(bpm / 92) / .7) ** 2); if (v > nota) { nota = v; melhor = bpm; } }
  const P = 60 / melhor / H, D = new Float32Array(N), de = new Int32Array(N).fill(-1); let media = 0; env.forEach(v => media += v); media = media / N || 1;
  for (let i = 0; i < N; i++) { let b = 0, w = -1; for (let j = Math.max(0, Math.round(i - 1.6 * P)); j <= i - .6 * P; j++) { const v = D[j] - 60 * Math.log((i - j) / P) ** 2; if (v > b) { b = v; w = j; } } D[i] = env[i] / media + b; de[i] = w; }
  let f = 0; for (let i = Math.max(0, Math.round(N - 1.5 * P)); i < N; i++) if (D[i] > D[f]) f = i;
  const B = []; for (let i = f; i >= 0; i = de[i]) B.push(i * H); B.reverse();
  const T = P * H; if (B.length < 2) return grade(T, dur);
  // regulariza um pouco (o músico oscila; a detecção mais ainda) e cobre a música toda
  const L = B.map((_, i) => { let s = 0, q = 0, sx = 0, sxx = 0, sxy = 0; for (let j = Math.max(0, i - 4); j <= Math.min(B.length - 1, i + 4); j++) { const x = j - i; q++; s += B[j]; sx += x; sxx += x * x; sxy += x * B[j]; } const d = q * sxx - sx * sx; return d ? (sxx * s - sx * sxy) / d : B[i]; });
  while (L[0] > .05) L.unshift(L[0] - T); while (L.at(-1) < dur + T) L.push(L.at(-1) + T);
  return L;
}
const grade = (T, dur) => Array.from({ length: Math.ceil(dur / T) + 2 }, (_, i) => i * T);
function paraBatida(B, t) { let a = 0, b = B.length - 1; if (t <= B[0]) return (t - B[0]) / (B[1] - B[0]); if (t >= B[b]) return b + (t - B[b]) / (B[b] - B[b-1]);
  while (b - a > 1) { const m = (a + b) >> 1; if (B[m] <= t) a = m; else b = m; } return a + (t - B[a]) / (B[a+1] - B[a]); }
function paraTempo(B, b) { const n = B.length - 1, i = Math.max(0, Math.min(n - 1, Math.floor(b))); return B[i] + (b - i) * (B[i+1] - B[i]); }

/* ---------- tom ---------- */
const MAI = [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88], MEN = [6.33,2.68,3.52,5.38,2.6,3.53,2.54,4.75,3.98,2.69,3.34,3.17];
function corr(a, b) { const x = a.reduce((p, c) => p + c) / 12, y = b.reduce((p, c) => p + c) / 12; let n = 0, u = 0, v = 0; for (let i = 0; i < 12; i++) { n += (a[i]-x)*(b[i]-y); u += (a[i]-x)**2; v += (b[i]-y)**2; } return n / Math.sqrt(u * v + 1e-12); }
function tomDe(notas, ac) {
  const h = new Array(12).fill(0); notas.forEach(x => h[x.p % 12] += Math.min(2, x.e - x.s) * x.v);
  const soma = (ac || []).reduce((a, c) => a + c.e - c.s, 0) || 1; let R = null;
  for (let k = 0; k < 12; k++) for (const m of [0, 1]) {
    const P = m ? MEN : MAI, campo = m ? { 0:'m',3:'',5:'m',7:'m',8:'',10:'' } : { 0:'',2:'m',4:'m',5:'',7:'',9:'m' }; let s = corr(h, h.map((_, i) => P[mod(i - k, 12)]));
    (ac || []).forEach((c, i) => { const g = mod(c.r - k, 12), q = c.q.startsWith('m') ? 'm' : '', w = (c.e - c.s) / soma; if (campo[g] === q) s += .8 * w; if (g === 0 && q === (m ? 'm' : '')) s += .5 * w + (i === 0 || i === ac.length - 1 ? .08 : 0); });
    if (!R || s > R.s) R = { k, m, s };
  }
  return { k: R.k, m: R.m };
}

/* ---------- acordes por batida ---------- */
const QUAL = [['',[0,4,7],0],['m',[0,3,7],0],['7',[0,4,7,10],.07],['m7',[0,3,7,10],.06],['7M',[0,4,7,11],.07],['sus4',[0,5,7],.09],['°',[0,3,6],.1]];
const MODELOS = []; for (let r = 0; r < 12; r++) for (const [q, iv, custo] of QUAL) MODELOS.push({ r, q, iv, custo });
function acordes(notas, B) {
  const nB = B.length - 1, C = Array.from({ length: nB }, () => ({ c: new Float32Array(12), b: new Float32Array(12), t: 0 }));
  for (const x of notas) { const a = Math.max(0, Math.floor(paraBatida(B, x.s))), z = Math.min(nB - 1, Math.floor(paraBatida(B, x.e)));
    for (let i = a; i <= z; i++) { const d = Math.min(x.e, B[i+1]) - Math.max(x.s, B[i]); if (d <= 0) continue; const w = Math.sqrt(d / (B[i+1] - B[i])) * x.v; C[i].c[x.p % 12] += w; C[i].t += w; if (x.p < 55) C[i].b[x.p % 12] += w * (60 - x.p) / 20; } }
  const S = C.map(({ c, b, t }) => { const n = Math.hypot(...c) || 1, g = Math.max(...b) || 1; const L = MODELOS.map(M => { let s = 0; M.iv.forEach((i, j) => s += c[(M.r + i) % 12] * (j === 0 ? 1.15 : j === 3 ? .8 : 1)); return s / n / Math.sqrt(M.iv.length + .3) + .22 * b[M.r] / g - M.custo; }); L.push(t < .15 ? 1.2 : .25); return L; });
  let ant = null; const tras = [];
  S.forEach((L, i) => { if (!ant) { ant = L; tras.push(null); return; } const pena = i % 2 ? .34 : .24; let m = 0; ant.forEach((v, j) => { if (v > ant[m]) m = j; }); const bk = [], at = L.map((v, j) => { if (ant[m] - pena > ant[j]) { bk[j] = m; return ant[m] - pena + v; } bk[j] = j; return ant[j] + v; }); ant = at; tras.push(bk); });
  if (!ant) return [];
  let j = 0; ant.forEach((v, i) => { if (v > ant[j]) j = i; }); const via = []; for (let i = nB - 1; i >= 0; i--) { via[i] = j; if (tras[i]) j = tras[i][j]; }
  const R = []; via.forEach((v, i) => { if (v >= MODELOS.length) return; const u = R.at(-1); if (u && u.v === v && u.b1 === i) { u.b1 = i + 1; u.e = B[i+1]; } else R.push({ v, r: MODELOS[v].r, q: MODELOS[v].q, iv: MODELOS[v].iv, b0: i, b1: i + 1, s: B[i], e: B[i+1] }); });
  return R;
}
const nomeAcorde = (c, dt, bem) => nome(c.r + dt, bem) + c.q + (c.bx != null && c.bx !== c.r ? '/' + nome(c.bx + dt, bem) : '');
/** Lê um nome de cifra (F#m7/C#) para {r,q,iv,bx}. */
function lerAcorde(n) {
  const m = /^([A-G])([#b]?)([^/]*)(?:\/([A-G])([#b]?))?/.exec((n || '').trim()); if (!m) return null;
  const V = { C:0,D:2,E:4,F:5,G:7,A:9,B:11 }, a = x => x === '#' ? 1 : x === 'b' ? -1 : 0, q = m[3]; let iv = /^m(?!aj)/.test(q) ? [0,3,7] : [0,4,7];
  if (/dim|°|º/.test(q)) iv = [0,3,6]; else if (/sus2/.test(q)) iv = [0,2,7]; else if (/sus|^4/.test(q)) iv = [0,5,7]; else if (/aug|^\+|#5/.test(q)) iv = [0,4,8]; else if (/b5/.test(q)) iv[2] = 6;
  if (/7M|maj7|M7|7\+/.test(q)) iv.push(11); else if (/7/.test(q)) iv.push(10);
  return { r: mod(V[m[1]] + a(m[2]), 12), q, iv, bx: m[4] ? mod(V[m[4]] + a(m[5]), 12) : null };
}
/** Primeiro tempo do compasso: onde os acordes mais trocam e o baixo mais ataca. */
function cabeca(ac, notas, B, porC) { const v = new Array(porC).fill(0); ac.forEach(c => v[c.b0 % porC] += 1 + Math.min(4, c.b1 - c.b0) / 4); notas.forEach(x => { if (x.p < 52) { const b = paraBatida(B, x.s), r = Math.round(b); if (r >= 0 && Math.abs(b - r) < .15) v[r % porC] += .3 * x.v; } }); return v.indexOf(Math.max(...v)); }

/* ---------- melodia principal de uma música com banda ---------- */
function melodia(notas) {
  const H = .05, dur = Math.max(0, ...notas.map(x => x.e)), N = Math.ceil(dur / H), at = Array.from({ length: N }, () => []);
  notas.forEach((x, i) => { if (x.p < 55 || x.p > 88) return; for (let t = Math.round(x.s / H); t < Math.min(N, Math.round(x.e / H)); t++) at[t].push(i); });
  let ant = [{ i: -1, v: 0 }]; const tras = [];
  for (let t = 0; t < N; t++) { const ops = [-1, ...at[t]], mel = ant.reduce((a, b) => b.v > a.v ? b : a);
    const at2 = ops.map(i => { const x = notas[i], g = i < 0 ? .22 : x.v * .8 + (x.p - 55) / 33 * .45 - (x.p > 81 ? .2 : 0); let b = null;
      for (const a of ant) { let c = 0; if (a.i !== i) { c = .35; if (i >= 0 && a.i >= 0) c += Math.min(.5, Math.abs(notas[a.i].p - x.p) / 24); if (i >= 0 && Math.abs(x.s - t * H) < .08) c -= .15; } if (a !== mel && a.v - c < mel.v - 1.2) continue; if (!b || a.v - c > b.v) b = { v: a.v - c, de: a }; }
      return { i, v: b.v + g, de: b.de }; }); tras.push(at2); ant = at2; }
  let c = ant.reduce((a, b) => b.v > a.v ? b : a); const via = []; for (let t = N - 1; t >= 0; t--) { via[t] = c.i; c = c.de; }
  const R = []; via.forEach((i, t) => { if (i < 0) return; const u = R.at(-1), x = notas[i]; if (u && u.i === i && Math.abs(u.e - t * H) < .11) u.e = (t + 1) * H; else R.push({ i, p: x.p, s: Math.max(x.s, t * H - .05), e: (t + 1) * H, v: x.v }); });
  R.forEach((x, i) => { const nx = R[i+1]; if (nx && x.e > nx.s) x.e = nx.s; });
  return R.filter(x => x.e - x.s >= .09).map(({ p, s, e, v }) => ({ p, s, e, v }));
}

/* ---------- mãos, níveis e arranjo ---------- */
function agrupar(notas, tol = .06) { const G = []; [...notas].sort((a, b) => a.s - b.s || a.p - b.p).forEach(x => { const g = G.at(-1); if (g && x.s - g.s <= tol) g.n.push(x); else G.push({ s: x.s, n: [x] }); }); return G; }
function dividirMaos(notas) {
  let corte = 60; const G = agrupar(notas), R = [];
  G.forEach((g, i) => { const P = []; for (let j = Math.max(0, i - 3); j <= Math.min(G.length - 1, i + 3); j++) if (Math.abs(G[j].s - g.s) < 1.2) P.push(...G[j].n.map(x => x.p)); P.sort((a, b) => a - b);
    let alvo = 60; if (P.at(-1) - P[0] > 14) { let m = -1; for (let j = 1; j < P.length; j++) { const c = (P[j] + P[j-1]) / 2, v = P[j] - P[j-1] - Math.abs(c - 59) * .35; if (c > 45 && c < 74 && v > m) { m = v; alvo = c; } } }
    corte = corte * .5 + alvo * .5; g.n.forEach(x => R.push({ ...x, h: x.p < corte ? 'E' : 'D' })); });
  return R;
}
/** Acorde da mão esquerda, sempre na região do dó2 ao dó4. */
function abrir(c, nivel) {
  const b = c.bx ?? c.r, base = 36 + b + (b < 5 ? 12 : 0); if (nivel === 0) return [base];
  const raiz = 48 + c.r - (c.r > 6 ? 12 : 0), V = c.iv.slice(0, nivel === 1 ? 3 : 4).map(i => raiz + i); if (c.bx != null && c.bx !== c.r) { const g = base < raiz ? base : base - 12; if (g >= 33) V.unshift(g); return V.slice(0, 4); } return V;
}
function acompanhar(ac, B, nivel, porC, fase) {
  const R = []; ac.forEach(c => { const V = abrir(c, nivel); let ps = [c.b0]; if (nivel === 2) for (let b = c.b0 + 1; b < c.b1; b++) if (mod(b - fase, porC) === 0 || (porC === 4 && mod(b - fase, 4) === 2)) ps.push(b); if (nivel < 2) for (let b = c.b0 + 1; b < c.b1; b++) if (mod(b - fase, porC) === 0) ps.push(b);
    ps.forEach((b, i) => { const s = paraTempo(B, b), e = paraTempo(B, ps[i+1] ?? c.b1) - .04; V.forEach(p => R.push({ p, s, e, v: .55, h: 'E' })); }); });
  return R;
}
function aliviar(notas, B, div) { // junta notas mais curtas que a grade (div por batida)
  const R = []; notas.forEach(x => { const q = Math.round(paraBatida(B, x.s) * div), u = R.at(-1); if (u && u.q === q) { if (x.e - x.s > u.e - u.s) Object.assign(u, x, { q }); return; } R.push({ ...x, q }); });
  R.forEach((x, i) => { const n = R[i+1]; if (n && (x.e > n.s || n.s - x.e < .12)) x.e = n.s; delete x.q; }); return R;
}
/** nivel: 0 fácil, 1 médio, 2 original. */
function arranjo(m, nivel) {
  let D, E;
  if (m.tipo === 'banda') { D = m.mel; E = acompanhar(m.ac, m.B, nivel, m.porC, m.fase); if (nivel < 2) D = aliviar(D, m.B, nivel ? 4 : 2); D = D.map(x => ({ ...x, h: 'D' })); }
  else if (nivel === 2 || !m.ac.length) return comDedos(m.notas);
  else { const d = m.notas.filter(x => x.h === 'D'); D = agrupar(d).map(g => ({ ...g.n.at(-1) })); D.forEach((x, i) => { if (D[i+1] && x.e > D[i+1].s) x.e = D[i+1].s; }); D = aliviar(D.filter(x => x.e - x.s > .05), m.B, nivel ? 4 : 2); E = acompanhar(m.ac, m.B, nivel, m.porC, m.fase); }
  return comDedos([...D, ...E]);
}
const MOLDE = { 1: [2], 2: [1,5], 3: [1,3,5], 4: [1,2,3,5], 5: [1,2,3,4,5] };
function comDedos(notas) {
  const R = [];
  for (const h of ['E', 'D']) { const G = agrupar(notas.filter(x => x.h === h)), s = h === 'D' ? 1 : -1;
    // caminho mais barato de dedo em dedo; a mão esquerda é o espelho da direita
    let ant = null; const tras = []; G.forEach((g, i) => { const n = g.n.length, vs = n === 1 ? [1,2,3,4,5] : [0], at = vs.map(f => ({ f: n === 1 ? f : (h === 'D' ? 1 : 5), v: Infinity, de: null })), p = g.n[0].p;
      at.forEach(a => { const pol = n === 1 && a.f === 1 && preta(p) ? 1.5 : 0, meio = n === 1 ? Math.abs(a.f - 3) * .15 : 0; if (!ant) { a.v = pol + meio; return; } const q = G[i-1].n[0].p, d = (p - q) * s, livre = g.s - Math.max(...G[i-1].n.map(x => x.e)) > .4;
        ant.forEach(b => { const df = a.f - b.f; let c = Math.abs(d - df * 1.9) * .6; if (d && !df) c += 3; if (!d && df) c += 2; if (d * df < 0) c += b.f === 1 || a.f === 1 ? 1.5 : 6; if (livre || n > 1) c *= .3; if (b.v + c + pol + meio < a.v) { a.v = b.v + c + pol + meio; a.de = b; } }); }); ant = at; tras.push(at); });
    let c = ant && ant.reduce((a, b) => b.v < a.v ? b : a); for (let i = G.length - 1; i >= 0; i--) { const g = G[i].n, M = MOLDE[Math.min(5, g.length)], L = h === 'D' ? M : M.map(x => 6 - x).sort((a, b) => b - a); g.forEach((x, j) => R.push({ ...x, f: g.length === 1 ? c.f : L[Math.min(j, L.length - 1)] })); c = c.de; } }
  return R.sort((a, b) => a.s - b.s || a.p - b.p);
}
function alinhar(notas, B, div = 4) { return notas.map(x => { const a = Math.max(0, Math.round(paraBatida(B, x.s) * div) / div), z = Math.max(a + 1 / div, Math.round(paraBatida(B, x.e) * div) / div); return { ...x, s: paraTempo(B, a), e: paraTempo(B, z) - .02 }; }); }

/* ---------- montar a música a partir de cada fonte ---------- */
function deAudio(ouvido, dur, tipo) {
  const N = notasDoOuvido(ouvido); if (N.length < 4) return null;
  const B = batidas(N, dur), ac = acordes(N, B), tom = tomDe(N, ac), m = { tipo, B, ac, k: tom.k, m: tom.m, porC: 4, dur, notas: tipo === 'piano' ? dividirMaos(N) : [] };
  m.fase = cabeca(ac, N, B, 4); if (tipo === 'banda') m.mel = melodia(N); return m;
}
/** Cifra melódica do PDF: não traz o ritmo, então cada nota vale uma batida. */
function deCifra(src) {
  const T = 60 / 72, notas = [], ac = []; let b = 0;
  src.lines.forEach(l => { l.ns.forEach((p, i) => { const n = l.cs[i], u = ac.at(-1); if (n && (!u || u.n !== n)) { const c = lerAcorde(n); if (c) ac.push({ ...c, n, b0: b }); } notas.push({ p, s: b * T, e: (b + 1) * T - .03, v: .8, h: 'D' }); b++; }); });
  const B = grade(T, b * T); ac.forEach((c, i) => { c.b1 = ac[i+1] ? ac[i+1].b0 : b; c.s = c.b0 * T; c.e = c.b1 * T; });
  return { tipo: 'banda', cifra: true, B, ac, mel: notas, notas: [], k: src.k, m: src.m, porC: 4, fase: 0, dur: b * T };
}
function lerMidi(buf) {
  const d = new DataView(buf), u = new Uint8Array(buf); if (d.getUint32(0) !== 0x4d546864) throw new Error('midi'); const div = d.getUint16(12); if (div & 0x8000) throw new Error('midi');
  let o = 8 + d.getUint32(4); const temp = [], trilhas = []; let porC = 4;
  while (o + 8 <= u.length) { const id = d.getUint32(o), fim = Math.min(u.length, o + 8 + d.getUint32(o + 4)); let i = o + 8, t = 0, st = 0; o = fim; if (id !== 0x4d54726b) continue; const ab = new Map, N = [];
    const vl = () => { let v = 0, b; do { b = u[i++]; v = v * 128 + (b & 127); } while (b & 128 && i < fim); return v; };
    const solta = k => { const f = ab.get(k); if (f && f.length) { const x = f.shift(); x.e = t; N.push(x); } };
    while (i < fim) { t += vl(); let b = u[i]; if (b & 128) { i++; if (b < 0xf0) st = b; } else b = st; if (!(b & 128)) break;
      if (b === 0xff) { const ty = u[i++], n = vl(); if (ty === 0x51) temp.push([t, (u[i] << 16 | u[i+1] << 8 | u[i+2]) / 1e6]); if (ty === 0x58 && t === 0) porC = u[i] === 3 ? 3 : 4; i += n; continue; }
      if (b === 0xf0 || b === 0xf7) { i += vl(); continue; }
      const c = b >> 4, a1 = u[i++], a2 = c === 12 || c === 13 ? 0 : u[i++]; if ((b & 15) === 9) continue; const k = (b & 15) * 128 + a1;
      if (c === 9 && a2) { if (!ab.has(k)) ab.set(k, []); ab.get(k).push({ p: a1, s: t, v: a2 / 127 }); } else if (c === 8 || c === 9) solta(k); }
    ab.forEach((f, k) => { while (f.length) solta(k); }); if (N.length) trilhas.push(N); }
  if (!trilhas.length) throw new Error('vazio'); temp.sort((a, b) => a[0] - b[0]); if (!temp.length || temp[0][0] > 0) temp.unshift([0, .5]);
  let ac = 0; const mapa = temp.map(([t, q], i) => { if (i) ac += (t - temp[i-1][0]) / div * temp[i-1][1]; return [t, q, ac]; }); const seg = t => { let m = mapa[0]; for (const x of mapa) if (x[0] <= t) m = x; return m[2] + (t - m[0]) / div * m[1]; };
  const fim = Math.max(...trilhas.flat().map(x => x.e)), B = []; for (let b = 0; b <= Math.ceil(fim / div) + 1; b++) B.push(seg(b * div));
  const media = L => L.reduce((a, x) => a + x.p, 0) / L.length, conv = (L, h) => L.map(x => ({ p: x.p, s: seg(x.s), e: Math.max(seg(x.s) + .05, seg(x.e)), v: x.v, ...(h && { h }) }));
  let notas; if (trilhas.length === 2) { const [a, b] = [...trilhas].sort((x, y) => media(x) - media(y)); notas = [...conv(a, 'E'), ...conv(b, 'D')].sort((x, y) => x.s - y.s || x.p - y.p); } else notas = dividirMaos(conv(trilhas.flat()).sort((x, y) => x.s - y.s || x.p - y.p));
  const acs = acordes(notas, B), tom = tomDe(notas, acs); return { tipo: 'piano', B, ac: acs, notas, k: tom.k, m: tom.m, porC, fase: 0, dur: seg(fim) };
}
function fazerMidi(notas, B, dt = 0) {
  const D = 480, vl = n => { const o = [n & 127]; while (n >>= 7) o.unshift(n & 127 | 128); return o; }, u32 = n => [n >>> 24, n >> 16 & 255, n >> 8 & 255, n & 255], tr = ev => { let t = 0; const o = []; ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]).forEach(([q, , ...x]) => { o.push(...vl(q - t), ...x); t = q; }); o.push(0, 255, 47, 0); return [0x4d,0x54,0x72,0x6b, ...u32(o.length), ...o]; };
  const tk = t => Math.max(0, Math.round(paraBatida(B, t) * D)), tp = []; for (let i = 0; i < B.length - 1; i++) { const q = Math.round((B[i+1] - B[i]) * 1e6); tp.push([i * D, 0, 255, 81, 3, q >> 16 & 255, q >> 8 & 255, q & 255]); }
  const mao = (h, c) => tr(notas.filter(x => x.h === h).flatMap(x => { const a = tk(x.s), z = Math.max(a + 1, tk(x.e)); return [[a, 1, 0x90 | c, x.p + dt, Math.max(1, Math.round(x.v * 110))], [z, 0, 0x80 | c, x.p + dt, 0]]; }));
  return new Uint8Array([0x4d,0x54,0x68,0x64,0,0,0,6,0,1,0,3,D >> 8,D & 255, ...tr(tp), ...mao('D', 0), ...mao('E', 1)]);
}

/* ---------- partitura ---------- */
const ARM = { 0:0,7:1,2:2,9:3,4:4,11:5,6:6,5:-1,10:-2,3:-3,8:-4,1:-5 }, ORDS = [3,0,4,1,5,2,6], ORDB = [6,2,5,1,4,0,3], BRANCA = [0,2,4,5,7,9,11];
const armadura = (k, m) => ARM[m ? (k + 3) % 12 : k];
const LS = [0,0,1,1,2,3,3,4,4,5,5,6], LB = [0,1,1,2,2,3,4,4,5,5,6,6];
/** Grau diatônico (dó4 = 28) e alteração de uma tecla, na escrita do tom. */
function escrever(p, arm) { const pc = mod(p, 12), l = (arm < 0 ? LB : LS)[pc], alt = pc - BRANCA[l]; return { d: (Math.floor(p / 12) - 1) * 7 + l, l, alt }; }
const VALORES = [16,12,8,6,4,3,2,1];
/** Devolve compassos: {b0, E:[...], D:[...]} com itens {b, d (em 1/4 de batida), n:[{p,d,alt,mostra}], pausa, liga}. */
function partitura(notas, B, porC, fase, arm) {
  const T = porC * 4, ini = fase ? fase - porC : 0, S = notas.map(x => { const a = Math.max(0, Math.round((paraBatida(B, x.s) - ini) * 4)); return { ...x, a, z: Math.max(a + 1, Math.round((paraBatida(B, x.e) - ini) * 4)) }; }), fim = Math.max(1, ...S.map(x => x.z)), nC = Math.ceil(fim / T), M = Array.from({ length: nC }, (_, i) => ({ b0: ini + i * porC, E: [], D: [] }));
  for (const h of ['E', 'D']) { const g = new Map; S.filter(x => x.h === h).forEach(x => { if (!g.has(x.a)) g.set(x.a, []); const L = g.get(x.a); if (!L.some(y => y.p === x.p)) L.push(x); }); const O = [...g.keys()].sort((a, b) => a - b);
    const por = (a, z, n) => { let lig = false; while (a < z) { const c = Math.floor(a / T), r = a % T; let q = Math.min(z - a, T - r); q = VALORES.find(v => v <= q && (v >= 16 || r % 4 === 0 || v <= 4 - r % 4 || (r % 2 === 0 && v <= 4))); if (M[c]) M[c][h].push({ b: r, d: q, n, liga: lig, t: ini + a / 4 }); a += q; lig = true; } };
    let pos = 0; O.forEach((a, i) => { const L = g.get(a).sort((x, y) => x.p - y.p), px = O[i+1] ?? nC * T; let z = Math.min(px, Math.max(...L.map(x => x.z))); if (px - z <= 1) z = px; if (a > pos) por(pos, a, null); por(a, z, L); pos = z; }); if (pos < nC * T) por(pos, nC * T, null);
    M.forEach(c => { const v = {}; const base = l => arm > 0 && ORDS.indexOf(l) < arm ? 1 : arm < 0 && ORDB.indexOf(l) < -arm ? -1 : 0; c[h].forEach(it => { if (!it.n) return; it.k = it.n.map(x => { const w = escrever(x.p, arm), e = v[w.d] ?? base(w.l), mostra = !it.liga && e !== w.alt; v[w.d] = w.alt; return { ...w, p: x.p, mostra }; }); }); }); }
  return M;
}

const Nucleo = { mod, nome, preta, usaBemol, notasDoOuvido, batidas, paraBatida, paraTempo, tomDe, acordes, nomeAcorde, lerAcorde, cabeca, melodia, agrupar, dividirMaos, arranjo, comDedos, alinhar, deAudio, deCifra, lerMidi, fazerMidi, armadura, escrever, partitura };
if (typeof module !== 'undefined' && module.exports) module.exports = Nucleo; else raiz.Nucleo = Nucleo;
})(typeof self !== 'undefined' ? self : this);
