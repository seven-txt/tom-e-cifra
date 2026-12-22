# Arquitetura

## 1. Visão geral

```mermaid
flowchart LR
  subgraph Celular
    UI[Telas] --> CORE1[core]
    UI --> W[Web Worker: imagem e áudio]
    UI --> IDB[(IndexedDB)]
    PDFJS[PDF.js] --> CORE1
    TES[Tesseract] --> CORE1
  end
  subgraph Servidor opcional
    API[API HTTP] --> Q[(SQLite: fila e músicas)]
    API --> F[(Arquivos, 24 h)]
    Q --> WK[Worker: mesmo core]
    F --> WK
    API --> ACR[ACRCloud, depois AudD]
  end
  UI -- trecho de áudio --> API
```

Três decisões sustentam o resto.

1. **O celular faz quase tudo.** A cifra é aberta no palco, muitas vezes sem internet, e a letra é protegida. PDF, foto e tom são processados no aparelho. O trecho de áudio só sai dele quando a pessoa pede o nome da música.
2. **Um núcleo só.** `core/` não importa nada, nem do Node nem do navegador. O que os testes provam no servidor é o mesmo código do celular.
3. **O servidor é simples de propósito.** `node:http` e `node:sqlite`, sem Redis nem framework. Serve uma máquina. A fila está atrás de cinco métodos (`enqueue`, `claim`, `heartbeat`, `finish`, `fail`), que é o que se troca para crescer.

O app hoje usa do servidor apenas `/v1/identify`. Importação, análise e músicas na API estão prontas e testadas, mas ainda sem tela que as use.

## 2. Do papel ao JSON

```mermaid
flowchart TD
  P[Página do PDF] --> D{tem texto?}
  D -- sim --> N[PDF.js: texto com x, y, largura]
  D -- não --> R[desenha a página]
  FT[Foto] --> I
  R --> I[acha a folha, tira perspectiva, sombra e inclinação]
  I --> T[Tesseract: letra com caixas]
  I --> G[leitor próprio: cifras]
  T --> L[layout]
  G --> L
  N --> L
  L --> J[Song JSON]
```

- **`image.ts`** corrige fundo escuro, sombra (divide pela luz do papel), perspectiva (homografia da folha), inclinação (perfil de projeção) e binariza por Sauvola.
- **`glyphs.ts`** existe porque o Tesseract lê `D/F#` como `DIFH`. Ele compara cada mancha com 826 modelos de 8 fontes e escolhe a sequência que a gramática de acordes aceita. Isso levou os acordes certos de cerca de 55% para mais de 94% nas folhas legíveis.
- **`layout.ts`** encadeia linhas pelo vizinho, então aguenta papel ondulado. Separa colunas, distingue "duas colunas" de "melodia ao lado da letra", decide o que é linha de acordes, separa músicas e prende cada acorde a um índice de caractere.

Quando o OCR fica em dúvida, o acorde sai com `suspect`, o que foi lido em `raw` e até outras leituras em `options`. A tela destaca e corrige com um toque.

### Modelo

```json
{
  "version": 1, "title": "Manhã de Quintal", "artist": "", "key": "D",
  "keySource": "written", "keyConfidence": 1, "capo": 0,
  "source": { "type": "pdf-text", "pages": [1] },
  "sections": [{ "name": "Refrão", "lines": [
    { "kind": "lyric", "text": "E se a chuva cair",
      "chords": [{ "at": 0, "name": "Bm", "confidence": 1 }] }
  ] }],
  "warnings": []
}
```

O acorde é guardado **sempre no tom original** e a transposição é calculada na hora de mostrar. Por isso subir e descer cem vezes não acumula erro. `at` aponta para a letra, não para uma coluna da tela, então a sílaba se mantém com qualquer tamanho de fonte.

## 3. Transposição e enarmonia

Nota é letra mais acidente, não um número de 0 a 11. Transpor move letra e semitons juntos, então Ré para Mib leva `A/C#` para `Bb/D` e nunca para `A#/D`.

- A grafia segue a armadura do tom de destino.
- F# ou Gb é empate de verdade: decide a grafia da música original, ou a pessoa.
- `E#`, `B#`, `Cb`, `Fb` e acidentes dobrados são trocados pela nota comum na cifra, porque o objetivo é ler rápido.

## 4. Tom e nome da música

São dois problemas diferentes e o app não mistura as respostas.

| | Nome da gravação | Tom e acordes |
|---|---|---|
| Quem faz | ACRCloud, e AudD se o primeiro falhar ou não achar | Código próprio no aparelho |
| Internet | Precisa | Não precisa |
| Tempo | Até 6 s por serviço, depois desiste | 0,25 s de cálculo para 32 s de som, no computador de teste |
| Serve para | A gravação original tocando | Qualquer som com harmonia, inclusive a banda ao vivo |
| Falha com | Cover, versão ao vivo, música fora do catálogo | Percussão pura, fala, harmonia ambígua |

Impressão digital de áudio reconhece uma *gravação*, não uma composição. Banda tocando ao vivo normalmente não é reconhecida. Para esse caso o app compara a progressão ouvida com as cifras já salvas e mostra parecidas como sugestão, nunca como certeza.

Não há "nome da música" sem serviço externo: exigiria um catálogo próprio de impressões digitais, que é um produto à parte. Sem chave, a API responde `503 not-configured` e o app explica.

**Análise local:** picos espectrais, afinação pela média circular dos desvios, cromagrama, acordes por Viterbi e caminho de tons que permite modulação. Cada trecho recebe tom e confiança.

**Limites que o app declara em vez de esconder:**

- *Ruído:* a 0 dB (barulho tão forte quanto a música) o tom ainda foi achado em 92% dos casos sintéticos.
- *Relativos:* C e Am têm as mesmas notas. Quando nada decide, vem `relativeDoubt` e as duas opções.
- *Afinação:* desvios são medidos e compensados. Perto de 50 centésimos a música está entre dois tons; o app marca `ambiguous` e limita a confiança a 60%.
- *Modulação:* cada trecho aparece com horário. Acorde emprestado não conta como mudança.

## 5. API

Erros são `{ "error": "texto em português" }`. O tipo do arquivo é conferido pelos primeiros bytes.

| Rota | Entrada | Resposta |
|---|---|---|
| `GET /healthz` | | `200 {ok, queue}` |
| `POST /v1/identify` | áudio, até 5 MB | `200 {status:"match", provider, track, ms}` ou `{status:"no-match", tried, ms}`; `503 {status:"unavailable", reason, detail}` |
| `POST /v1/imports?name=` | PDF ou imagem, até 40 MB | `202 {id}` e `Location` |
| `POST /v1/analyses` | WAV, até 60 MB | `202 {id}` e `Location` |
| `GET /v1/jobs/:id` | | `{status, progress, attempts, error, result}` |
| `GET /v1/songs` | | `{songs:[{id, version, title, artist, key}]}` |
| `GET /v1/songs/:id` | | música e `ETag` |
| `PUT /v1/songs/:id` | JSON com `If-Match: "versão"`, ou `If-None-Match: *` para criar | `200 {id, version}` |
| `DELETE /v1/songs/:id` | | `204` |

Outros códigos: `401` token, `412` alguém salvou antes, `413` grande demais, `415` tipo errado, `422` música inválida, `428` faltou a versão, `429` fila cheia.

**Fila.** O worker aluga o trabalho por 60 s e renova. Se morrer, o prazo vence e outro pega, até três tentativas. Um worker atrasado não grava por cima, porque o número da tentativa não confere. Arquivo corrompido falha de primeira. Mandar o mesmo arquivo duas vezes devolve o mesmo trabalho.

**Armazenamento.** Arquivos e resultados de trabalhos somem depois de 24 h. Músicas salvas ficam até serem apagadas.

## 6. Medições

### PDF com texto, arquivos reais

Quatro coletâneas de cifras, cerca de 1.890 páginas e 985 músicas. A referência foi outro extrator (`pdftotext`) com um leitor de acordes à parte. Mede se o acorde foi **encontrado**; a posição na sílaba foi medida só nas folhas de teste.

| Arquivo | Acordes na referência | Encontrados |
|---|---|---|
| A | 38.297 | 99,92% |
| B | 4.528 | 99,98% |
| C | 4.560 | 100% |
| D | 1.666 | 100% |

Um quinto PDF, com o texto em curvas, precisou de OCR. Em cerca de 45 das 104 páginas, o conjunto de acordes bateu com a lista "Acordes usados" impressa na própria página em quase todas. Esses arquivos não estão no repositório porque têm letras protegidas, então esta parte não é reproduzível daqui.

### Fotos e escaneados, folhas simuladas

`npm run bench:pdf`. "Certo" é acorde igual e a no máximo um caractere da sílaba.

| Condição | Certo |
|---|---|
| Escaneado limpo | 100% |
| Torto 7° com ruído | 97,1% |
| Sombra forte | 98,5% |
| Foto em perspectiva | 98,5% |
| Papel levemente amassado | 94,1% |
| Duas colunas em imagem | 95,6% |
| Quatro fontes que o leitor nunca viu | 95,6% a 100% |
| **Muito amassado, com sombra e torto 4°** | **54,4%** |
| **Muito borrado** | **1,5%** (o app avisa que não deu) |

### Áudio, 24 músicas sintéticas por linha

`npm run bench:audio`. "Relativo" é confundir, por exemplo, C com Am.

| Condição | Tom exato | Relativo | Errado | Acordes |
|---|---|---|---|---|
| Banda completa | 96% | 4% | 0% | 99% |
| Ruído a 10 dB | 100% | 0% | 0% | 99% |
| Ruído a 0 dB | 92% | 8% | 0% | 97% |
| Voz e violão | 79% | 13% | 8% | 78% |
| Refrão 2 semitons acima | 83% | 17% | 0% | |
| Refrão 1 semitom acima | 92% | 8% | 0% | |

Desafinado +30 e −35 centésimos: 100%. As mudanças de tom foram achadas em 24 de 24, com erro médio de 2,1 s (dois semitons) e 0,1 s (um semitom).

**Som sintético não é prova de som real.** A única gravação real testada, um trecho de vídeo de 31 s, deu o tom esperado (E), mas com confiança de 27% e um `Em` estranho nos primeiros 14 s. Até existir um conjunto de gravações reais conferidas por músico, a precisão em música de verdade é desconhecida.

## 7. Matriz de testes adversariais

| Ataque | O que deve acontecer | Teste | Situação |
|---|---|---|---|
| PDF em 2 colunas | Esquerda inteira, depois direita | `duas colunas: lê a esquerda inteira antes da direita` | Passa |
| Melodia ao lado da letra | Não confundir com 2 colunas | `melodia à esquerda e letra à direita são a mesma linha` | Passa |
| Página girada 90° | Ler normalmente | `página girada 90° continua legível` | Passa |
| Várias músicas no arquivo | Separar, cada uma com seu tom | `várias músicas no mesmo arquivo saem separadas…` | Passa |
| Palavra que parece acorde ("A", "Em") | Continuar letra | `texto colado: palavras que parecem acorde…` | Passa |
| Foto torta, com sombra, em perspectiva | Pelo menos 90% certo | `foto: …` | Passa |
| Foto levemente amassada | Pelo menos 85% certo | `foto: papel amassado` | Passa |
| Foto muito amassada | Reconstruir a folha | só no bench | **Falha: 54%** |
| Foto ilegível | Avisar, não inventar | `foto que não dá para ler avisa…` | Passa |
| Modulação no refrão | Dois trechos, fronteira a menos de 2 s | `modulação no refrão…` | Passa em som sintético |
| Acorde emprestado (Fm em C) | Não chamar de modulação | `acorde emprestado não é modulação` | Passa |
| Gravação desafinada | Medir e compensar | `afinação fora de 440…` | Passa |
| Entre dois semitons | Admitir a dúvida | `entre dois semitons…` | Passa |
| Silêncio, barulho, trecho curto | Não dar tom | `silêncio, barulho e trecho curto…` | Passa |
| Enarmônico (F# ou Gb, Ab ou G#) | Grafia do tom de destino | `F# ou Gb…`, `dentro do tom…` | Passa |
| Qualquer transposição | Ida e volta idêntica, notas certas | `propriedades: 24 tons × 25 transposições` | Passa |
| Acorde fica mais largo ao transpor | Não engolir o vizinho | `acorde mais largo depois de transpor…` | Passa |
| Letra editada | Acorde fica na sílaba | `mudar a letra…` | Passa |
| Serviço de áudio lento, fora do ar ou caro | Trocar, desistir, respeitar o teto | `identificação: demora, troca…` | Passa com serviço simulado |
| Worker morre no meio | Outro assume, atrasado não grava | `fila: worker que morre…` | Passa |
| Dois aparelhos editam a mesma música | O segundo recebe conflito | `músicas: criar, editar com versão…` | Passa |
| Cifra escrita à mão | | nenhum | **Não suportado** |

## 8. O que falta para vender

Em ordem do que mais ameaça o produto:

1. **Direito das letras.** Hoje cada pessoa abre o próprio arquivo no próprio aparelho. Oferecer catálogo ou guardar letra de terceiros num servidor exige licença das editoras.
2. **Gravações reais.** Montar cerca de 200 trechos com tom e acordes conferidos por músico, medir, e só então anunciar porcentagem.
3. **Conta no ACRCloud ou AudD.** O código segue a documentação e foi testado contra um serviço simulado que confere a assinatura. Nunca falou com o serviço verdadeiro. Preço e termos de uso comercial precisam ser vistos direto com eles.
4. **Aparelhos de verdade.** O app foi testado num Pixel 7 simulado. Falta celular modesto, iPhone, microfone real em palco e pedal Bluetooth.
5. **Contas e sincronização.** A API tem um token único e controle de versão, mas não tem usuários. Músicas vivem num aparelho só; a cópia é manual por arquivo.
6. **Papel muito amassado e manuscrito.** Precisam de um modelo treinado para desentortar a folha e ler letra de mão.
7. **Operação.** Hospedagem com HTTPS, cópia de segurança, monitoramento, limite por usuário. O teto de gasto fica na memória e zera se o servidor reiniciar.
8. **Bibliotecas baixadas do CDN.** Na primeira vez que se abre um PDF ou foto é preciso internet. Num app de loja elas devem ir dentro do pacote.
