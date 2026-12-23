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
    API --> L[(SQLite: gasto)]
  end
  IDB <-- sincroniza, ETag --> API
  UI -- arquivo ou trecho de áudio --> API
```

Três decisões sustentam o resto.

1. **O celular faz quase tudo.** A cifra é aberta no palco, muitas vezes sem internet, e a letra é protegida. PDF, foto e tom são processados no aparelho. Arquivo, letra ou som só saem dele se a pessoa ligar o servidor e marcar essa opção.
2. **Um núcleo só.** `core/` não importa nada, nem do Node nem do navegador. O que os testes provam no servidor é o mesmo código do celular.
3. **O servidor é simples de propósito.** `node:http` e `node:sqlite`, sem Redis nem framework. Serve uma máquina. A fila está atrás de cinco métodos (`enqueue`, `claim`, `heartbeat`, `finish`, `fail`), que é o que se troca para crescer.

### Sem internet desde a primeira abertura

`npm run build` embute em `estudio.html` tudo o que o app usa: PDF.js, Tesseract, idioma português, fontes e decodificadores de escaneado (JBIG2, JPEG 2000). São 5,8 MB num arquivo só. Se a página abriu, as peças estão nela; não há segunda baixada.

- **De onde abre:** APK ou arquivo no celular funcionam sem nunca ter tido internet. Pelo link, a página precisa chegar uma vez; o `estudio-sw.js` guarda essa cópia para as próximas.
- **Prova:** a política de segurança da página recusa script de fora. Ao abrir, `app/store.ts` ainda reduz a rede ao próprio endereço e ao servidor que a pessoa salvou; trocar de servidor recarrega a página. E o teste de celular corta a rede logo depois de abrir, antes de usar qualquer função, e confere que nenhum pedido saiu.
- **Se faltar peça:** o app compara o tamanho de cada uma ao abrir (`app/assets.ts`), diz o que ficou sem funcionar e desliga só isso. Peça corrompida é pega pelo CRC do gzip.
- **De fora, de propósito:** tabelas de codificação asiática do PDF.js (1,7 MB). Um PDF que dependa delas dá erro claro.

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

### Quando o papel não presta

`core/trust.ts` decide por folha: aceita, pede conferência ou **recusa**. Folha recusada não vira cifra. A tela oferece tirar outra foto, tocar pela imagem do próprio papel no modo palco, ou digitar olhando para ela. O rascunho só aparece se a pessoa insistir, com o aviso de que está errado. Letra de mão não é reconhecida como tal: ela cai na recusa por leitura ruim.

O corte (0,865 de qualidade média do OCR) foi escolhido em folhas simuladas e conferido em outras 36, com sorteio diferente: recusou as 6 ruins e nenhuma das 30 boas. Na escolha também entraram 32 páginas de um livreto real sem amassado, para o corte não recusar folha boa.

### Modelo

```json
{
  "version": 1, "title": "Manhã de Quintal", "artist": "", "key": "D",
  "keySource": "written", "keyConfidence": 1, "capo": 0,
  "keyboard": { "size": "tetrad" },
  "source": { "type": "pdf-text", "pages": [1] },
  "sections": [{ "name": "Refrão", "lines": [
    { "kind": "lyric", "text": "E se a chuva cair",
      "chords": [{ "at": 0, "name": "Bm", "confidence": 1, "keys": { "inversion": 1 } }] }
  ] }],
  "warnings": []
}
```

O acorde é guardado **sempre no tom original** e a transposição é calculada na hora de mostrar. Por isso subir e descer cem vezes não acumula erro. `at` aponta para a letra, não para uma coluna da tela, então a sílaba se mantém com qualquer tamanho de fonte.

`keyboard` e `keys` são opcionais, então arquivos antigos continuam válidos e a versão segue 1. A inversão é guardada como **grau**, não como notas: 1ª inversão é 1ª inversão em qualquer tom. O tom e a notação (`C D E` ou `Dó Ré Mi`) ficam fora do JSON, porque são de quem lê.

```ts
// core/keyboard.ts, sem Node nem DOM
keyboardPart(song: Song, view: View): KeyPart[]        // não altera song
chooseKeys(song: Song, ref: ChordRef, hint: KeyHint | null, everywhere?: boolean): Song   // devolve outra música
writtenInversion(chord: Chord): number | null          // C/E = 1, C/G = 2, C/D = null
```

Seção, linha e acorde têm `id` (`s1`, `l4`, `c12`). A tela edita sempre por `{sectionId, lineId, chordId}`, nunca por posição: se o acorde sumiu enquanto a folha de edição estava aberta, o app avisa em vez de mudar o vizinho. A numeração não usa sorteio, então a mesma música recebe os mesmos ids em dois aparelhos.

### Seed e cópia entre máquinas

`studio/data/seed.json` e o botão **Exportar JSON** usam o mesmo formato (`core/snapshot.ts`): músicas com ids, tom e inversões escolhidos, folhas em imagem, aberturas do teclado, preferências e a situação da confiança.

- **Seed:** entra só no primeiro uso e com o banco vazio, no app e no servidor. Apagar as músicas não traz o seed de volta. Exemplo intocado não sobe na sincronização.
- **Importar não sobrescreve edição.** Cada música guarda a marca do conteúdo na última troca:

| Mudou aqui? | Mudou no arquivo? | Resultado |
|---|---|---|
| Não | Sim | Atualiza |
| Sim | Não | Fica a daqui |
| Sim | Sim, ou sem histórico | Ficam as duas |

- **Arquivo com um defeito** é recusado inteiro. Senha e endereço do servidor nunca são exportados.
- **Confiança é informativa.** Um arquivo dizendo `basis: "real"` não libera a palavra "Tom"; só `core/calibration.ts` faz isso.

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

**O que a tela afirma.** Hoje ela diz no máximo "Tom provável, confira tocando". Abaixo de 60% mostra duas opções, sem escolher. Em som sintético, 97% dos tons acima desse corte estavam certos (179 de 185) e 84% dos que ficaram abaixo. A palavra "Tom", sem ressalva, só é liberada depois de calibrar com gravações reais ([ACERVO.md](ACERVO.md)); um teste impede ligar antes.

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
| `POST /v1/identify` | WAV, até 5 MB, conferido antes de gastar consulta | `200 {status:"match", provider, track, ms}` ou `{status:"no-match", tried, ms}`; `503 {status:"unavailable", reason, detail}` |
| `POST /v1/imports?name=` | PDF ou imagem, até 40 MB | `202 {id}` e `Location` |
| `POST /v1/analyses` | WAV, até 60 MB | `202 {id}` e `Location` |
| `GET /v1/jobs/:id` | | `{status, progress, attempts, error, result}` |
| `GET /v1/songs` | | `{epoch, songs:[{id, version, deleted, title, artist, key}]}` |
| `GET /v1/songs/:id` | | música e `ETag` |
| `PUT /v1/songs/:id` | JSON com `If-Match: "versão"`, ou `If-None-Match: *` para criar | `200 {id, version}` e `ETag` |
| `DELETE /v1/songs/:id` | `If-Match: "versão"` | `204` e `ETag` |

Outros códigos: `401` token, `412` alguém salvou antes, `413` grande demais, `415` tipo errado, `422` música inválida, `428` faltou a versão, `429` fila cheia.

**Fila.** O worker aluga o trabalho por 60 s e renova. Se morrer, o prazo vence e outro pega, até três tentativas. Um worker atrasado não grava por cima, porque o número da tentativa não confere. Desligar o servidor com calma devolve o trabalho na hora, sem contar como queda. Arquivo corrompido falha de primeira. Mandar o mesmo arquivo duas vezes devolve o mesmo trabalho.

**Gasto com identificação.** Cada chamada paga é gravada no SQLite, com `synchronous = FULL`, **antes** de sair:

```sql
CREATE TABLE calls (clip TEXT, provider TEXT, n INTEGER, day TEXT,
  state TEXT CHECK (state IN ('sent','match','none','failed')),
  lease_until INTEGER, track TEXT, error TEXT, PRIMARY KEY (clip, provider, n)) STRICT;
```

| Situação | O que fica | Repete a chamada? |
|---|---|---|
| Respondeu | `match` ou `none` | Não, usa a resposta guardada |
| Recusou com erro claro | `failed` | Pode, e conta de novo no teto |
| Demorou, ou o servidor caiu no meio | `sent` vencido | **Não.** Pode ter sido cobrada; a tela pede outro trecho |

O teto diário (dia UTC) conta todas as linhas, inclusive falhas. Não encontrei chave de idempotência na documentação do ACRCloud nem do AudD; sem ela, "exatamente uma cobrança" não é possível; a garantia é **no máximo uma chamada automática por trecho e serviço**.

**Sincronização** (`app/sync.ts`). O aparelho grava primeiro e funciona sem rede; o servidor recebe depois.

```ts
interface Cloud { version: number | null; dirty: boolean; theirs?: { version: number; song: Song | null } }
```

- Edição sobe com `If-Match`. `412` busca a outra versão e guarda as duas; a pessoa escolhe esta, a outra ou as duas.
- `412` com conteúdo igual é resposta que se perdeu no caminho: só acerta a versão.
- Apagar deixa uma marca no servidor. Música que some **sem** marca é reenviada, nunca apagada do aparelho.
- `epoch` identifica o banco. Servidor recriado não apaga a biblioteca de ninguém.
- Importação e análise enviadas ficam anotadas no aparelho, com o arquivo; fechar o app não perde o resultado. Se o servidor não responde, a leitura acontece no celular.
- Foto de folha recusada não é enviada na sincronização.

**Armazenamento.** O banco tem migrações numeradas (`user_version`). Arquivos e resultados de trabalhos somem depois de 24 h. Músicas salvas ficam até serem apagadas.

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
| Muito amassado, com sombra e torto 4° | recusada, 3 de 3 (antes entregava 54,4% certo) |
| Muito borrado | recusada, 3 de 3 (antes, 1,5%) |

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
| Foto muito amassada ou ilegível | Recusar e oferecer outro caminho | `papel muito amassado é recusado…`, `foto que não dá para ler avisa…` | Passa; a folha não é reconstruída |
| Modulação no refrão | Dois trechos, fronteira a menos de 2 s | `modulação no refrão…` | Passa em som sintético |
| Acorde emprestado (Fm em C) | Não chamar de modulação | `acorde emprestado não é modulação` | Passa |
| Gravação desafinada | Medir e compensar | `afinação fora de 440…` | Passa |
| Entre dois semitons | Admitir a dúvida | `entre dois semitons…` | Passa |
| Silêncio, barulho, trecho curto | Não dar tom | `silêncio, barulho e trecho curto…` | Passa |
| Enarmônico (F# ou Gb, Ab ou G#) | Grafia do tom de destino | `F# ou Gb…`, `dentro do tom…` | Passa |
| Qualquer transposição | Ida e volta idêntica, notas certas | `propriedades: 24 tons × 25 transposições` | Passa |
| Acorde fica mais largo ao transpor | Não engolir o vizinho | `acorde mais largo depois de transpor…` | Passa |
| Letra editada | Acorde fica na sílaba | `mudar a letra…` | Passa |
| Serviço de áudio lento, fora do ar ou caro | Trocar, desistir, respeitar o teto | `gasto: demora não se repete…`, `gasto: teto…` | Passa com serviço simulado |
| Servidor morto com `kill -9` durante a chamada paga | Contar no teto e não repetir | `gasto: kill -9 de verdade…` | Passa |
| Dois pedidos iguais ao mesmo tempo | Uma chamada só | `gasto: demora não se repete…` | Passa |
| Arquivo falso em `/v1/identify` | Recusar sem gastar consulta | `API: sem token não entra…` | Passa |
| Acorde apagado com a edição aberta | Avisar, não mudar o vizinho | `ids: estáveis ao mover…` | Passa |
| Importar cópia depois de editar | Não perder a edição | `importar: atualiza o que não foi mexido…` | Passa |
| Banco da versão anterior | Atualizar sem perder nada | `banco da versão anterior…` | Passa |
| Sem rede desde a primeira abertura | Tudo funciona, nenhum pedido sai | `npm run test:app` | Passa em Chrome simulado |
| Página veio incompleta | Avisar e desligar só o que falta | `npm run test:app` | Passa |
| Resposta do servidor se perde | Não duplicar nem acusar conflito | `resposta perdida no caminho…` | Passa |
| Servidor recriado do zero | Não apagar o aparelho | `servidor recriado do zero…` | Passa |
| Transpor com inversão escolhida | Mesma inversão, original intacto | `teclado na música…` | Passa |
| Worker morre no meio | Outro assume, atrasado não grava | `fila: worker que morre…` | Passa |
| Dois aparelhos editam a mesma música | O segundo recebe conflito | `os dois editaram sem internet…` | Passa |
| Cifra escrita à mão | Recusar | nenhum, falta material real | **Não suportado, não medido** |

## 8. O que falta para vender

Em ordem do que mais ameaça o produto:

1. **Direito das letras.** Hoje cada pessoa abre o próprio arquivo no próprio aparelho. Oferecer catálogo ou guardar letra de terceiros num servidor exige licença das editoras.
2. **Gravações e fotos reais.** O método, o formato e o programa que mede estão prontos ([ACERVO.md](ACERVO.md)); falta o material.
3. **Conta no ACRCloud ou AudD.** O código segue a documentação e foi testado contra um serviço simulado que confere a assinatura. Nunca falou com o serviço verdadeiro. Preço e regra de guardar respostas precisam ser vistos direto com eles.
4. **Aparelhos de verdade.** O app foi testado num Pixel 7 simulado. Falta celular modesto, iPhone, microfone real em palco e pedal Bluetooth.
5. **Contas de usuário.** O servidor tem uma senha única: serve para uma pessoa ou uma banda, não para clientes diferentes.
6. **Endereço próprio.** Em `raw.githack.com` páginas de outras pessoas têm a mesma origem e podem ler o que o app guarda. Por isso a senha do servidor não é salva lá. Para uso sério, domínio próprio ou APK.
7. **Papel muito amassado e manuscrito.** Hoje são recusados. Ler de verdade exige um modelo treinado.
8. **Operação.** Hospedagem com HTTPS, cópia de segurança do SQLite, monitoramento. Uma máquina só.
