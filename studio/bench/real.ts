/**
 * node bench/real.ts <pasta do acervo> [calibrar|provar] — mede em gravações e folhas REAIS, com gabarito humano.
 * O acervo fica fora do repositório (gravações e letras têm dono). Formato: docs/ACERVO.md.
 *   calibrar: escolhe os cortes de confiança e imprime o bloco para core/calibration.ts
 *   provar:   mede com os cortes já escolhidos, em músicas que não serviram para escolher nada
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { analyze } from '../core/audio.ts';
import { CALIBRATION } from '../core/calibration.ts';
import { fromChordPro } from '../core/layout.ts';
import { songKey } from '../core/song.ts';
import { keyName, mod, parseKey, pc, type Key } from '../core/theory.ts';
import { chooseCut, keyLabel, pageTrust, wilsonLow, type Sample } from '../core/trust.ts';
import { readWav } from '../server/wav.ts';
import { score, type Truth } from './sheets.ts';

export type Split = 'calibrar' | 'provar';
export type Rights = 'gravacao-propria' | 'autorizada' | 'dominio-publico';
interface Common { id: string; file: string; sha256: string; song: string; split: Split; rights: Rights }
export interface KeySpan { from: number; to: number; key: string }
export interface Opinion { who: string; keys: KeySpan[] }
export interface Clip extends Common { where: 'mesa' | 'ensaio' | 'culto-ou-palco' | 'celular-em-casa'; device: string; opinions: Opinion[]; final: KeySpan[]; accept?: string[] }
export interface SheetItem extends Common { paper: 'lisa' | 'amassada' | 'muito-amassada' | 'manuscrita'; truth: string }
export interface Manifest { version: 1; clips: Clip[]; sheets: SheetItem[] }

/** Todos os problemas de uma vez. Acervo com problema não gera número. */
export function audit(m: Manifest, dir: string): string[] {
  const bad: string[] = [], splitOf = new Map<string, Split>(), ids = new Set<string>();
  const inside = (f: string): string | null => { const p = path.resolve(dir, f); return p.startsWith(path.resolve(dir) + path.sep) && existsSync(p) ? p : null; };
  for (const x of [...m.clips, ...m.sheets]) {
    const say = (t: string): void => { bad.push(`${x.id}: ${t}`); }, p = inside(x.file);
    if (ids.has(x.id)) say('id repetido'); ids.add(x.id);
    if (!p) say(`arquivo ${x.file} não existe na pasta`); else if (createHash('sha256').update(readFileSync(p)).digest('hex') !== x.sha256) say('arquivo mudou depois de rotulado (sha256)');
    if (!['gravacao-propria', 'autorizada', 'dominio-publico'].includes(x.rights)) say('falta dizer com que direito está no acervo');
    // a mesma música nos dois lados faz o teste reconhecer o que já viu
    if ((splitOf.get(x.song) ?? x.split) !== x.split) say(`a música "${x.song}" está em calibrar e em provar`); splitOf.set(x.song, x.split);
  }
  for (const c of m.clips) {
    const people = new Set(c.opinions.map(o => o.who));
    if (people.size < 2) bad.push(`${c.id}: precisa de dois músicos, cada um sem ver a resposta do outro nem a do app`);
    if (!c.final.length || [...c.final, ...c.opinions.flatMap(o => o.keys)].some(k => !parseKey(k.key) || k.to <= k.from)) bad.push(`${c.id}: rótulo de tom inválido`);
  }
  for (const s of m.sheets) if (!inside(s.truth)) bad.push(`${s.id}: falta o gabarito ${s.truth}`);
  return bad;
}
const same = (a: Key, b: Key): boolean => pc(a.tonic) === pc(b.tonic) && a.mode === b.mode;
/** Nota do MIREX: certo 1; quinta 0,5; relativo 0,3; homônimo (C e Cm) 0,2. */
export function mirex(got: string, want: string): number {
  const g = parseKey(got)!, w = parseKey(want)!, d = mod(pc(g.tonic) - pc(w.tonic));
  if (same(g, w)) return 1;
  if (g.mode === w.mode) return d === 7 ? 0.5 : 0;
  return d === (w.mode === 'major' ? 9 : 3) ? 0.3 : d === 0 ? 0.2 : 0;
}
const main = (k: KeySpan[]): KeySpan => k.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a));
/** Teto humano: se dois músicos discordam em 10% dos trechos, prometer 95% não faz sentido. */
export const agreement = (clips: Clip[]): number => clips.filter(c => { const [a, b] = c.opinions; return same(parseKey(main(a.keys).key)!, parseKey(main(b.keys).key)!); }).length / Math.max(1, clips.length);

export interface ClipResult extends Sample { id: string; where: string; got: string | null; want: string; points: number }
export function runClips(clips: Clip[], dir: string): ClipResult[] {
  return clips.map(c => {
    const w = readWav(readFileSync(path.join(dir, c.file))), a = analyze(w.samples, w.sampleRate), want = main(c.final).key, all = [want, ...(c.accept ?? [])];
    return { id: c.id, where: c.where, got: a.key, want, confidence: a.confidence, right: !!a.key && all.some(k => same(parseKey(k)!, parseKey(a.key!)!)), points: a.key ? Math.max(...all.map(k => mirex(a.key!, k))) : 0 };
  });
}
/** ChordPro do gabarito no formato que o corretor usa. */
export function truthOf(text: string): Truth {
  const s = fromChordPro(text);
  return { title: s.title, key: keyName(songKey(s)), lines: s.sections.flatMap(x => x.lines).filter(l => l.kind === 'lyric' && l.chords.length).map(l => ({ text: l.text, chords: l.chords.map(c => [c.at, c.name] as [number, string]) })) };
}
const pct = (x: number): string => `${(100 * x).toFixed(0)}%`;
const rate = (n: number, of: number): string => (of ? `${pct(n / of)} (${n}/${of}; pelo menos ${pct(wilsonLow(n, of))} com 95% de certeza)` : 'sem exemplos');

if (process.argv[1]?.endsWith('real.ts')) {
  const dir = process.argv[2], split = (process.argv[3] ?? 'provar') as Split;
  if (!dir || !existsSync(path.join(dir, 'acervo.json'))) { console.error('Uso: npm run bench:real -- <pasta com acervo.json> [calibrar|provar]'); process.exit(1); }
  const m = JSON.parse(readFileSync(path.join(dir, 'acervo.json'), 'utf8')) as Manifest, bad = audit(m, dir);
  if (bad.length) { console.error(`O acervo tem ${bad.length} problema(s):\n${bad.join('\n')}`); process.exit(1); }
  const clips = m.clips.filter(c => c.split === split), r = runClips(clips, dir);
  if (r.length) {
    console.log(`Tom, ${r.length} trechos. Músicos concordam entre si em ${pct(agreement(clips))}.`);
    console.log(`Certo: ${rate(r.filter(x => x.right).length, r.length)}. Nota MIREX ${pct(r.reduce((a, x) => a + x.points, 0) / r.length)}.`);
    for (const w of new Set(r.map(x => x.where))) { const q = r.filter(x => x.where === w); console.log(`  ${w}: ${rate(q.filter(x => x.right).length, q.length)}`); }
    if (split === 'calibrar') {
      const firm = chooseCut(r, 0.9), likely = chooseCut(r, 0.7);
      console.log(likely ? `Cole em core/calibration.ts:\n  key: { basis: 'real', firm: ${firm?.cut.toFixed(3) ?? 'null'}, likely: ${likely.cut.toFixed(3)} },\n(firme cobre ${pct(firm?.coverage ?? 0)} dos trechos)` : 'Os dados ainda não autorizam corte nenhum: mantenha basis "synthetic".');
    } else for (const l of ['firm', 'likely', 'guess'] as const) { const q = r.filter(x => keyLabel(x.confidence) === l); console.log(`  tela diria "${{ firm: 'Tom', likely: 'Tom provável', guess: 'Ainda não dá para afirmar' }[l]}": ${rate(q.filter(x => x.right).length, q.length)}`); }
    for (const x of r.filter(y => !y.right)) console.log(`  errou ${x.id}: disse ${x.got}, é ${x.want}, confiança ${pct(x.confidence)}`);
  }
  const sheets = m.sheets.filter(s => s.split === split);
  if (sheets.length) {
    const [{ createOcr, decodeImage }, { ocrPage }, { prepare }, { buildSongs }] = await Promise.all([import('../pipeline/node.ts'), import('../pipeline/ocr.ts'), import('../core/image.ts'), import('../core/layout.ts')]);
    const ocr = await createOcr(), out: { paper: string; good: boolean; trust: string; quality: number; placed: number; chords: number; silent: number }[] = [];
    for (const s of sheets) {
      const page = await ocrPage(ocr, prepare(await decodeImage(readFileSync(path.join(dir, s.file)))).image, 1), v = score(truthOf(readFileSync(path.join(dir, s.truth), 'utf8')), buildSongs([page], { type: 'ocr' }));
      out.push({ paper: s.paper, good: v.placed / Math.max(1, v.chords) >= 0.9, trust: pageTrust(page), quality: page.quality ?? 0, placed: v.placed, chords: v.chords, silent: v.silent });
    }
    await ocr.terminate();
    console.log(`\nFolhas, ${out.length}. Corte atual: recusa abaixo de ${CALIBRATION.sheet.refuse}.`);
    for (const p of new Set(out.map(x => x.paper))) {
      const q = out.filter(x => x.paper === p), ok = q.filter(x => x.trust !== 'refuse'), sum = (f: 'placed' | 'chords' | 'silent'): number => ok.reduce((a, x) => a + x[f], 0);
      console.log(`  ${p}: aceitas ${ok.length}/${q.length}; acordes certos nas aceitas ${rate(sum('placed'), sum('chords'))}; errados sem aviso ${sum('silent')}; aceitou folha ruim ${ok.filter(x => !x.good).length}; recusou folha boa ${q.filter(x => x.trust === 'refuse' && x.good).length}`);
    }
    if (split === 'calibrar') { const cut = chooseCut(out.map(x => ({ confidence: x.quality, right: x.good })), 0.8, 20); console.log(cut ? `Cole em core/calibration.ts:  refuse: ${cut.cut.toFixed(3)}` : 'Folhas insuficientes para mudar o corte.'); }
  }
}
