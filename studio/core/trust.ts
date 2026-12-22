/** Quando mostrar, quando pedir conferência e quando recusar. Aqui só há contas; os cortes vêm de medição (calibration.ts). */
import { CALIBRATION } from './calibration.ts';
import { buildSongs, type Page } from './layout.ts';

export type Trust = 'ok' | 'check' | 'refuse';
/**
 * Folha lida por OCR. Abaixo do corte o certo é não entregar cifra: nas folhas simuladas, quem ficou abaixo dele
 * tinha em geral menos da metade dos acordes certos. Corrigir isso dá mais trabalho do que digitar.
 */
export function pageTrust(p: Page): Trust {
  const cut = CALIBRATION.sheet, q = p.quality ?? 1, lines = buildSongs([p], { type: 'ocr' }).flatMap(s => s.sections.flatMap(x => x.lines));
  const share = lines.length ? lines.filter(l => l.chords.length).length / lines.length : 0;
  if (q < cut.refuse || (q < cut.check + 0.01 && lines.length > 4 && share < 0.5)) return 'refuse';
  return q < cut.check ? 'check' : 'ok';
}

export type KeyLabel = 'firm' | 'likely' | 'guess';
/** `firm` só existe depois de medir em gravações reais: calibração sintética nunca autoriza a tela a afirmar o tom. */
export function keyLabel(confidence: number, cal: { basis: 'synthetic' | 'real'; firm: number | null; likely: number } = CALIBRATION.key): KeyLabel {
  if (cal.basis === 'real' && cal.firm !== null && confidence >= cal.firm) return 'firm';
  return confidence >= cal.likely ? 'likely' : 'guess';
}

/** Limite inferior de Wilson (95%): com poucos exemplos ele cai, e é isso que impede anunciar 100% com 5 músicas. */
export function wilsonLow(right: number, n: number, z = 1.96): number {
  if (!n) return 0;
  const p = right / n, k = z * z / n;
  return (p + k / 2 - z * Math.sqrt((p * (1 - p)) / n + k / (4 * n))) / (1 + k);
}
export interface Sample { confidence: number; right: boolean }
/** Menor corte em que o acerto, já descontada a incerteza da amostra, chega ao alvo. `null` = os dados não autorizam corte nenhum. */
export function chooseCut(samples: Sample[], target: number, atLeast = 30): { cut: number; n: number; right: number; low: number; coverage: number } | null {
  const s = [...samples].sort((a, b) => b.confidence - a.confidence);
  let right = 0, best: ReturnType<typeof chooseCut> = null;
  s.forEach((x, i) => {
    if (x.right) right++;
    const n = i + 1;
    if (n < atLeast || s[i + 1]?.confidence === x.confidence) return;
    const low = wilsonLow(right, n);
    if (low >= target) best = { cut: x.confidence, n, right, low, coverage: n / s.length };
  });
  return best;
}
