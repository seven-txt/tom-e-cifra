# Acervo real: como medir sem se enganar

O acervo fica **fora do repositório**, que é público. Gravação e letra têm dono, e cada item diz com que direito está ali.

## Formato

Uma pasta com `acervo.json`, os áudios em WAV e as folhas em JPG com o gabarito em ChordPro.

```json
{
  "version": 1,
  "clips": [{
    "id": "ensaio-014", "file": "audio/ensaio-014.wav", "sha256": "…",
    "song": "nome-da-musica", "split": "calibrar", "rights": "gravacao-propria",
    "where": "ensaio", "device": "celular a 3 m da caixa",
    "opinions": [
      { "who": "m1", "keys": [{ "from": 0, "to": 24, "key": "D" }, { "from": 24, "to": 40, "key": "E" }] },
      { "who": "m2", "keys": [{ "from": 0, "to": 25, "key": "D" }, { "from": 25, "to": 40, "key": "E" }] }
    ],
    "final": [{ "from": 0, "to": 24, "key": "D" }, { "from": 24, "to": 40, "key": "E" }],
    "accept": []
  }],
  "sheets": [{
    "id": "folha-007", "file": "fotos/folha-007.jpg", "sha256": "…",
    "song": "outra-musica", "split": "provar", "rights": "autorizada",
    "paper": "muito-amassada", "truth": "fotos/folha-007.cho"
  }]
}
```

Para converter um áudio: `ffmpeg -i entrada.m4a -ac 1 -ar 22050 saida.wav`

## Regras

`npm run bench:real` confere as quatro primeiras e não imprime número nenhum se alguma falhar.

1. **Dois músicos por trecho**, sem ver a resposta um do outro.
2. **Mesma música nunca dos dois lados.** Se está em `calibrar`, nenhuma versão dela entra em `provar`.
3. **Arquivo travado por sha256** depois de rotulado.
4. **Direito declarado** em cada item.
5. **Rótulo antes do app.** Quem rotula não vê o palpite do programa.
6. Discordância vai a um terceiro músico, que escreve `final`. Se há mesmo duas respostas boas, a outra entra em `accept`.

## Tamanho

| Parte | Trechos de 20 a 40 s | Folhas |
|---|---|---|
| `calibrar` | 100, de pelo menos 60 músicas | 60 |
| `provar` | 100, de outras 60 músicas | 60 |

Divida por igual entre mesa de som, ensaio, palco e celular em casa; e entre papel liso, amassado, muito amassado e manuscrito. O tamanho não é chute: com 95 certos em 100, o que se pode afirmar com 95% de certeza é "pelo menos 89%". Com 5 em 5, só "pelo menos 57%".

## Do número para a tela

```sh
npm run bench:real -- ~/acervo calibrar   # escolhe os cortes
npm run bench:real -- ~/acervo provar     # mede em músicas nunca vistas
```

| A tela diz | Regra |
|---|---|
| **Tom** | Limite inferior de 95% do acerto chega a 90%, em gravações reais |
| **Tom provável, confira tocando** | O mesmo, com alvo de 70% |
| **Ainda não dá para afirmar** e duas opções | Todo o resto |

Os cortes vão para `core/calibration.ts`. Enquanto `basis` for `'synthetic'`, a primeira linha da tabela fica desligada no código. `provar` roda uma vez por versão do motor: se ela for usada para ajustar, deixou de ser prova e precisa de músicas novas.

Publique sempre junto: quantos trechos, o limite inferior, o resultado por local de gravação e o quanto os músicos concordam entre si, que é o teto do que se pode prometer.

## Papel ruim

O programa mede quatro coisas, por tipo de papel: folhas aceitas, acordes certos **nas aceitas**, folhas ruins aceitas por engano e folhas boas recusadas. A que não pode subir é a terceira. Recusar e deixar tocar pela foto é um resultado bom; entregar cifra errada em silêncio não é.

Treinar um modelo para folha amassada ou letra de mão só entra em pauta se o acervo mostrar que essas folhas são comuns no uso real.
