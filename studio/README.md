# Estúdio de cifras

Lê PDF e foto de cifra, transpõe sem errar a grafia, mostra violão e teclado, acha o tom de uma gravação e toca no palco. Um só núcleo em TypeScript, sem dependências, roda no navegador e no servidor.

- **App:** `../estudio.html`, um arquivo só. Tudo vai dentro dele, inclusive o leitor de PDF e de foto, então funciona sem internet. O `../estudio-sw.js` guarda a página quando ela é aberta por link.
- **Servidor (opcional):** dá o *nome* da gravação (a chave do serviço não pode ficar no navegador), sincroniza aparelhos e lê arquivos pesados.
- **Como funciona, medições e limites:** [docs/ARQUITETURA.md](docs/ARQUITETURA.md)
- **Como medir com gravações e fotos reais:** [docs/ACERVO.md](docs/ACERVO.md)

## Rodar

Precisa de Node 22.18 ou mais novo.

```sh
npm ci
npm run typecheck
npm test              # 82 testes, uns 30 s
npm run smoke         # sobe o servidor num banco novo; se falhar, mostra o log dele
npm run seed          # refaz data/seed.json
npm run build         # gera ../estudio.html e ../estudio-sw.js
npm run bench:pdf     # tabela de leitura de PDF e foto
npm run bench:audio   # tabela de tom, acordes e modulação
npm run bench:real -- <pasta> provar   # mede no acervo real
npm start             # API em http://127.0.0.1:8787
```

`npm run test:app` abre o app num Chrome simulando um celular e usa cada tela. Precisa do Playwright com Chromium instalado à parte.

## Variáveis do servidor

| Variável | Padrão | Para quê |
|---|---|---|
| `PORT`, `HOST` | `8787`, `127.0.0.1` | Endereço. Fora de `localhost`, `API_TOKEN` é obrigatório. |
| `DATA_DIR` | `./data` | Banco SQLite e arquivos temporários. |
| `API_TOKEN` | vazio | Exigido em `Authorization: Bearer …`. |
| `SEED_FILE` | `data/seed.json` | Músicas do primeiro uso, só em banco vazio. Vazio desliga. |
| `ALLOWED_ORIGINS` | vazio | Sites que podem chamar a API, separados por vírgula. |
| `ACRCLOUD_HOST`, `ACRCLOUD_KEY`, `ACRCLOUD_SECRET` | vazio | Primeiro serviço de identificação. |
| `AUDD_TOKEN` | vazio | Segundo serviço, ou o único. |
| `IDENTIFY_DAILY_BUDGET` | `200` | Teto diário de chamadas pagas (dia UTC). Fica no banco e sobrevive a reinício. |

## Por onde auditar

| Pasta | O que tem |
|---|---|
| `core/theory.ts` | Notas, acordes, tons, transposição, campo harmônico |
| `core/guitar.ts`, `core/keyboard.ts` | Desenhos, pestana, capotraste, afinação; inversões e condução de vozes |
| `core/layout.ts` | De texto com coordenadas para música: colunas, seções, acorde na sílaba |
| `core/image.ts`, `core/glyphs.ts` | Endireitar e limpar a foto; leitor próprio de cifras |
| `core/audio.ts` | Afinação, tom, acordes e modulação |
| `core/song.ts` | Modelo JSON, ids, validação, ChordPro |
| `core/snapshot.ts`, `data/seed.json` | Seed, exportar e importar |
| `pipeline/` | Junta PDF.js e Tesseract ao núcleo |
| `server/` | API, fila, worker, AudD e ACRCloud |
| `core/trust.ts`, `core/calibration.ts` | Quando mostrar, pedir conferência ou recusar |
| `app/sync.ts`, `app/remote.ts`, `app/assets.ts` | Sincronização, cliente da API, peças embutidas |
| `app/` | Telas |
| `test/`, `bench/` | Testes e medições. Todas as letras são inventadas. |

`core/glyph-templates.ts` é gerado por `npm run glyphs`, que usa as fontes instaladas na máquina.
