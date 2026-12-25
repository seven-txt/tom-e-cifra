# Tom e cifra

App para tecladistas: descobre o tom da música, os acordes (cifra) e as notas da melodia pelo microfone, ao vivo, ou por uma gravação. Mostra no teclado (mão esquerda acorde, mão direita melodia), tem treino passo a passo e um repertório com tom e acordes.

Abra pelo GitHub Pages no Chrome e permita o microfone.

## Estúdio de cifras

`estudio.html` lê PDF e foto de cifra, transpõe, mostra desenhos de violão e teclado e tem modo palco. O código, os testes e o servidor opcional ficam em [`studio/`](studio/README.md). O arquivo é gerado: edite `studio/app` e rode `npm run build` dentro de `studio`.

## Aba Tocar

`tocar.html` mostra as notas caindo no teclado e a partitura de uma música enviada, gravada, em MIDI ou das cifras melódicas já abertas.
`tocar-nucleo.js` monta notas, acordes, mãos, dedos e partitura. `tocar-ia.js` é gerado (`cd tocar && npm ci && npm run build`) e leva dentro o modelo
[Basic Pitch](https://github.com/spotify/basic-pitch-ts) da Spotify e o TensorFlow.js, ambos Apache-2.0. Os símbolos da partitura vêm da fonte
[Bravura](https://github.com/steinbergmedia/bravura) (SIL OFL 1.1). Testes: `npm test` dentro de `tocar/`.
