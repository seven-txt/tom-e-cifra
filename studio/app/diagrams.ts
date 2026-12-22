/** Desenhos: braço do violão e teclado tocável. */
import type { Shape, Tuning } from '../core/guitar.ts';
import type { KeyVoicing } from '../core/keyboard.ts';
import { mod, noteName, type Notation } from '../core/theory.ts';
import { s } from './dom.ts';

export function fretboard(sh: Shape, label: string, tuning: Tuning): SVGElement {
  const pressed = sh.frets.filter((f): f is number => !!f), max = Math.max(0, ...pressed), base = max <= 4 ? 1 : Math.min(...pressed);
  const X = (i: number): number => 22 + i * 14, Y = (f: number): number => 26 + (f - base) * 18 + 9, n = tuning.midi.length;
  return s('svg', { viewBox: '0 0 110 108', class: 'fret', role: 'img', 'aria-label': `${label}: ${sh.frets.map(f => f ?? 'x').join(' ')}` },
    ...Array.from({ length: 5 }, (_, i) => s('line', { x1: X(0), x2: X(n - 1), y1: 26 + i * 18, y2: 26 + i * 18, class: i === 0 && base === 1 ? 'nut' : 'wire' })),
    ...tuning.midi.map((_, i) => s('line', { x1: X(i), x2: X(i), y1: 26, y2: 98, class: 'wire' })),
    base > 1 && s('text', { x: 8, y: Y(base) + 4, class: 'side' }, `${base}ª`),
    sh.barre && s('rect', { x: X(sh.barre.from) - 6, y: Y(sh.barre.fret) - 6, width: X(sh.barre.to) - X(sh.barre.from) + 12, height: 12, rx: 6, class: 'dot' }),
    ...sh.frets.flatMap((f, i) => f === null ? [s('text', { x: X(i), y: 19, class: 'mute' }, '×')] : f === 0 ? [s('circle', { cx: X(i), cy: 15, r: 3.6, class: 'open' })]
      : [s('circle', { cx: X(i), cy: Y(f), r: 6.4, class: 'dot' }), s('text', { x: X(i), y: Y(f) + 3.4, class: 'finger' }, String(sh.fingers[i] || ''))]));
}

const WHITE = [0, 2, 4, 5, 7, 9, 11];
export function keyboard(v: KeyVoicing, notation: Notation, onPlay: (midi: number) => void): SVGElement {
  const lo = Math.min(48, ...v.right.map(n => n.midi)), from = lo - mod(lo), to = Math.max(from + 23, Math.max(...v.right.map(n => n.midi)));
  const whites: number[] = []; for (let m = from; m <= to || whites.length % 7; m++) if (WHITE.includes(mod(m))) whites.push(m);
  const W = 24, on = new Map(v.right.map(n => [n.midi, n]));
  const key = (m: number, x: number, w: number, hgt: number, black: boolean): SVGElement => {
    const n = on.get(m), el = s('g', { class: `k${black ? ' b' : ''}${n ? ' on' : ''}`, onpointerdown: () => onPlay(m) }, s('rect', { x, y: 0, width: w, height: hgt, rx: 2 }),
      n && s('text', { x: x + w / 2, y: hgt - 18 }, noteName(n.note, notation)), n && s('text', { x: x + w / 2, y: hgt - 6, class: 'fg' }, String(n.finger)));
    return el;
  };
  return s('svg', { viewBox: `0 0 ${whites.length * W} 92`, class: 'piano', role: 'img', 'aria-label': `Mão direita: ${v.right.map(n => noteName(n.note, notation)).join(', ')}` },
    ...whites.map((m, i) => key(m, i * W + 0.5, W - 1, 90, false)),
    ...whites.flatMap((m, i) => (WHITE.includes(mod(m + 1)) || i === whites.length - 1 ? [] : [key(m + 1, i * W + W - 8, 16, 56, true)])));
}
