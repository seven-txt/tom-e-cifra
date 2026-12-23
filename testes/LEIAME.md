# Bancada de testes do Tom ao Vivo

Gera 24 músicas simuladas (teclado, baixo, voz e bateria; uma em cada tom maior e menor) e passa cada uma pelo mesmo motor da página `aovivo.html`.

    node testes/bancada.js '{"len":30}'                              # tom, acordes e nota da voz
    node testes/bancada.js '{"len":52,"o":{"modAt":26,"modBy":2}}'   # música que sobe 1 tom no meio
    node testes/bancada.js '{"len":30,"o":{"voice":0}}'              # só banda, sem voz
    node testes/bancada.js '{"len":30,"o":{"sev":1}}'                # com acordes de 7ª

Precisa de Node e Playwright com Chromium.
    node testes/bancada.js '{"len":30,"o":{"guitar":1,"drums":0}}' # voz + violão
    node testes/bancada.js '{"len":30,"o":{"inst":0,"drums":0}}'   # só voz

Resultados em 20/dez (2ª rodada, tom usando a voz): banda 92% exato (8% relativo), voz + violão 98%, só voz 96%; acordes 91% com banda, 76% com voz + violão; nota da voz 93–99%.
