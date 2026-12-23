/** Cortes medidos. Só troque `basis` para 'real' com a saída de `npm run bench:real` sobre a parte de prova do acervo. */
export const CALIBRATION = {
  key: { basis: 'synthetic' as 'synthetic' | 'real', firm: null as number | null, likely: 0.6 },
  sheet: { basis: 'synthetic' as 'synthetic' | 'real', refuse: 0.865, check: 0.89 },
};
