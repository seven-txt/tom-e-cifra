/** npm run test:app — abre estudio.html num celular simulado e usa como uma pessoa usaria. Precisa do Playwright com Chromium. */
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { damage, makePdf, song, type Damage } from '../bench/sheets.ts';
import { createApi } from '../server/api.ts';
import { createIdentifier } from '../server/identify.ts';
import { Store } from '../server/store.ts';
import { runWorker } from '../server/worker.ts';
import { drawPage, openPdf } from '../pipeline/node.ts';
import { writeWav } from '../server/wav.ts';

const pw = createRequire(import.meta.url)(existsSync('node_modules/playwright') ? 'playwright' : path.join(execSync('npm root -g').toString().trim(), 'playwright')) as { chromium: { launch(o: object): Promise<any> }; devices: Record<string, object> };  // eslint-disable-line @typescript-eslint/no-explicit-any
const root = path.resolve(import.meta.dirname, '../..'), dir = mkdtempSync(path.join(tmpdir(), 'app-')), shots = process.argv[2];
const SR = 22050, prog = [[55, 59, 62], [50, 54, 57], [52, 55, 59], [48, 52, 55]], x = new Float32Array(SR * 24);
for (let i = 0; i < x.length; i++) for (const m of prog[Math.floor(i / SR / 1.5) % 4]) for (let q = 1; q < 5; q++) x[i] += 0.06 / q * Math.sin(2 * Math.PI * 440 * 2 ** ((m + 12 - 69) / 12) * q * i / SR);
writeFileSync(`${dir}/som.wav`, writeWav(x, SR));
writeFileSync(`${dir}/livro.pdf`, await makePdf([song(0), song(1), song(2)]));
async function photo(name: string, i: number, d: Damage): Promise<void> {
  const g = damage(await drawPage(await (await openPdf(await makePdf([song(i)]))).getPage(1), 2000), d), c = createCanvas(g.w, g.h), ctx = c.getContext('2d'), im = ctx.createImageData(g.w, g.h);
  g.d.forEach((v, k) => im.data.set([v, v, v, 255], k * 4)); ctx.putImageData(im, 0, 0); writeFileSync(`${dir}/${name}.jpg`, c.toBuffer('image/jpeg'));
}
await photo('foto', 2, { rotate: 4, noise: 8, table: true, seed: 3 }); await photo('amassada', 1, { crumple: 2.5, shadow: 0.4, rotate: 4, noise: 10, blur: 1, seed: 12 });

// /furada/ entrega a mesma página sem o motor de OCR, como um download que veio incompleto
const server = createServer((q, r) => {
  const p = q.url!.split('?')[0], f = path.join(root, path.basename(p));
  if (!/\/estudio(-sw\.js|\.html)$/.test(p) || !existsSync(f)) { r.writeHead(404).end(); return; }
  const body = readFileSync(f, 'utf8');
  r.setHeader('content-type', p.endsWith('js') ? 'text/javascript' : 'text/html'); r.end(p.startsWith('/furada/') ? body.replace(/<script type="text\/plain" data-asset="ocr\.core\.js"[^>]*>[^<]*<\/script>/, '') : body);
});
await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
const home = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const browser = await pw.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${dir}/som.wav`] });
const phone = async (): Promise<any> => { const c = await browser.newContext({ ...pw.devices['Pixel 7'], permissions: ['microphone'] }); c.on('request', (q: any) => { const u = q.url(); if (/^(https?|wss?):/.test(u) && !u.startsWith('http://127.0.0.1:')) outside.push(u); }); return c; };
const outside: string[] = [], context = await phone();
const rows = (n: number): unknown[] => [(k: number) => document.querySelectorAll('#list .row').length === k, n];
const page = await context.newPage(), errors: string[] = []; page.setDefaultTimeout(8000);
page.on('pageerror', (e: Error) => errors.push(e.message));
page.on('console', (m: any) => { if (m.type() === 'error' && !/Estimating resolution|Detected \d+ diacritics/.test(m.text())) errors.push(m.text()); });
const shot = async (n: string): Promise<void> => { if (shots) await page.screenshot({ path: `${shots}/${n}.png` }); };
const text = (q: string): Promise<string> => page.locator(q).innerText();
const ok = (n: string): void => console.log('ok', n);

await page.goto(`${home}/estudio.html`);
await page.waitForFunction(() => /Abre sem internet/.test(document.querySelector('#offline')!.textContent!));
await context.setOffline(true);                                        // primeira abertura, nada usado ainda: daqui em diante não há rede
await page.waitForFunction(...rows(3)); assert.match(await text('#list'), /Janela Aberta/); await shot('0-seed'); ok('primeiro uso já abre com o seed');
assert.match(await page.evaluate(() => new Promise<string>(done => { document.addEventListener('securitypolicyviolation', e => done(`${e.effectiveDirective} ${e.blockedURI}`), { once: true }); fetch('https://exemplo.invalid/').then(() => done('passou'), () => setTimeout(() => done('falhou, mas não pela política'), 1000)); })), /^connect-src https:\/\/exemplo\.invalid/); errors.length = 0; ok('política de rede barra endereço que não é o servidor salvo');
await page.setInputFiles('#file', `${dir}/livro.pdf`);
await page.waitForFunction(...rows(6)); await shot('1-lista'); ok('PDF com 3 músicas');

await page.click('text=Manhã de Quintal'); assert.equal(await text('#keyNow'), 'D');
await page.click('#up'); assert.equal(await text('#keyNow'), 'Eb');
assert.match(await text('#body'), /Bb\/D/); await shot('2-musica-teclado'); ok('transpõe com grafia certa');
await page.locator('#body .p b[role=button]').first().click(); await page.locator('#sheet .inv').nth(2).locator('.bar button').first().click();
await page.click('#up'); await page.locator('#body .p b[role=button]').first().click(); assert.match(await text('#sheet .inv.here'), /2ª inversão[\s\S]*Escolhida/); assert.equal(await text('#sheet h2'), 'E'); await shot('2b-inversao'); await page.click('#sheet header button'); await page.click('#down'); ok('inversão escolhida acompanha a transposição');
await page.locator('#body .p b[role=button]').nth(4).click(); assert.equal(await text('#sheet h2'), 'Eb/G'); assert.ok(await page.locator('#sheet .piano').count() >= 3); await shot('3-acorde-teclado');
await page.locator('#sheet .piano .on').first().dispatchEvent('pointerdown'); await page.click('#sheet header button');
await page.click('#ins'); await page.click('#capo'); await shot('4-capo'); await page.locator('#sheet .row').first().click(); assert.match(await text('#capo'), /Capo \dª/);
assert.match(await text('#keyInfo'), /\+1/); await page.waitForSelector('#used .fret'); await shot('5-musica-violao'); ok('violão, capotraste e desenhos');

await page.click('#editB'); await page.locator('#body .p b[role=button]').first().click();
await page.fill('#sheet input', 'Xis'); await page.click('#sheet button:text-is("Trocar")'); assert.match(await text('#toast'), /Não reconheci/);
const before = await text('#body'); await page.fill('#sheet input', 'Dm7'); await page.click('#sheet button:text-is("Trocar")'); assert.match(await text('#body'), /Dm7/);
await page.click('#undoB'); assert.equal(await text('#body'), before); ok('corrige acorde e desfaz');
await page.locator('#body .t i').nth(3).click(); await page.fill('#sheet input', 'A7'); await page.click('#sheet button:text-is("Pôr")'); assert.match(await text('#body'), /A7/); await shot('6-editar');
await page.locator('.pen').first().click(); await page.fill('#sheet input', 'Quando a linda manhã chegar no meu quintal'); await page.click('#sheet button:text-is("Salvar")'); assert.match(await text('#body'), /linda/); ok('põe acorde e muda a letra');
await page.click('#editB');

await page.click('#stageB'); await page.waitForSelector('#stage:not([hidden])'); await page.click('#roll'); await page.waitForTimeout(2500);
const top1 = await page.evaluate(() => document.querySelector('#stageBody')!.scrollTop); assert.ok(top1 > 1, `rolou ${top1}`); await shot('7-palco');
await page.click('#roll'); const top2 = await page.evaluate(() => document.querySelector('#stageBody')!.scrollTop); await page.waitForTimeout(400);
assert.ok(Math.abs(await page.evaluate(() => document.querySelector('#stageBody')!.scrollTop) - top2) < 1); await page.keyboard.press('PageDown'); await page.waitForTimeout(700);
assert.ok(await page.evaluate(() => document.querySelector('#stageBody')!.scrollTop) > top2 + 50); await page.click('#stOut'); ok('palco: rola, para e obedece o pedal');

await page.click('#navS'); await page.setInputFiles('#photo', `${dir}/foto.jpg`); await page.waitForSelector('#song:not([hidden])', { timeout: 90_000 });
assert.match(await text('#body'), /violeiro/); const n = await page.locator('#body .p b[role=button]').count(); assert.ok(n >= 19, `${n} acordes`); await shot('8-foto'); ok(`foto torta vira cifra editável (${n} de 21 acordes)`);

await page.click('#navS'); await page.setInputFiles('#photo', `${dir}/amassada.jpg`); await page.waitForSelector('#sheet h2:has-text("Não li esta folha")', { timeout: 90_000 }); await shot('8b-recusada');
await page.click('text=Guardar a folha e tocar por ela'); await page.waitForSelector('#body img.paper'); await page.click('#stageB'); await page.waitForSelector('#stageBody img.paper'); await page.click('#roll'); await page.waitForTimeout(1500);
assert.ok(await page.evaluate(() => document.querySelector('#stageBody')!.scrollTop) > 1); await shot('8c-palco-folha'); await page.click('#stOut');
await page.click('text=Digitar olhando a foto'); await page.fill('#sheet textarea', 'G     D\nLinha digitada'); await shot('8d-digitar'); await page.click('#sheet button:text-is("Pronto")'); assert.match(await text('#body'), /digitada/); ok('folha amassada é recusada, toca pela imagem e pode ser digitada');

await page.click('#navL'); await page.setInputFiles('#sound', `${dir}/som.wav`); await page.waitForSelector('.bigkey'); assert.equal(await text('.bigkey'), 'G'); ok('tom de uma gravação');
await page.click('#mic'); await page.waitForTimeout(500); await page.waitForSelector('.bigkey', { timeout: 40_000 }); assert.equal(await text('.bigkey'), 'G'); await shot('9-ouvir'); await page.click('#mic'); ok('tom pelo microfone');
await page.click('#ident'); assert.match(await text('#sheet'), /AudD/); await shot('9b-servidor'); await page.click('#sheet header button');

await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#list .row').length >= 6); assert.equal(await page.locator('#list .row:has-text("Janela Aberta")').count(), 1); await page.click('text=Manhã de Quintal'); assert.match(await text('#body'), /linda/); assert.equal(await text('#keyNow'), 'Eb'); ok('sem internet: recarrega e tudo continua lá');
const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 0, `sobra ${wide}px na largura`);
assert.equal(errors.length, 0, errors.join()); ok('nenhum erro no console');

// ---------------- cópia em JSON para outra máquina
await page.click('#navS'); const [file] = await Promise.all([page.waitForEvent('download'), page.click('#export')]); await file.saveAs(`${dir}/copia.json`); const copy = readFileSync(`${dir}/copia.json`, 'utf8'), total = await page.locator('#list .row').count();
assert.equal(JSON.parse(copy).songs.length, total); assert.doesNotMatch(copy, /"(token|server)"/);
const other = await phone(), o = await other.newPage(); o.setDefaultTimeout(8000); await o.goto(`${home}/estudio.html`); await o.waitForFunction(...rows(3));
await o.setInputFiles('#restore', `${dir}/copia.json`); await o.waitForFunction(...rows(total)); await o.click('text=Manhã de Quintal'); assert.equal(await o.locator('#keyNow').innerText(), 'Eb'); assert.match(await o.locator('#body').innerText(), /linda/);
await o.locator('#body .p b[role=button]').first().click(); assert.match(await o.locator('#sheet').innerText(), /Escolhida/); await o.click('#sheet header button'); await o.click('#navS'); await o.click('#list .row:has-text("Folha ")'); assert.match(await o.locator('#body').innerText(), /digitada/);
const retitle = async (p: any, from: string, to: string): Promise<void> => { await p.click('#navS'); await p.click(`#list .row:has-text("${from}")`); await p.click('#more'); await p.click('text=Título, artista e tom original'); await p.fill('[aria-label="Título"]', to); await p.locator('#sheet details button').click(); await p.click('#navS'); };
await retitle(o, 'Rua das Laranjeiras', 'Editada na outra'); await o.setInputFiles('#restore', `${dir}/copia.json`); await o.waitForFunction(() => /em dia/.test(document.querySelector('#toast')!.textContent!)); assert.equal(await o.locator('#list .row:has-text("Editada na outra")').count(), 1); assert.equal(await o.locator('#list .row').count(), total); await o.screenshot({ path: `${shots ?? dir}/13-copia.png` });
writeFileSync(`${dir}/ruim.json`, copy.replace('"semis": 1', '"semis": 99')); await o.setInputFiles('#restore', `${dir}/ruim.json`); await o.waitForFunction(() => /cópia inválida/.test(document.querySelector('#toast')!.textContent!)); assert.equal(await o.locator('#list .row').count(), total);
await other.close(); await context.close(); ok('exporta, importa em outra máquina com tom, inversão e folha, sem sobrescrever edição');

// ---------------- cópia incompleta
const holed = await phone(), broken = await holed.newPage(); broken.setDefaultTimeout(8000); await broken.goto(`${home}/furada/estudio.html`);
assert.match(await broken.locator('#lost').innerText(), /ler foto, ler PDF escaneado/); if (shots) await broken.screenshot({ path: `${shots}/10-incompleta.png` });
await broken.setInputFiles('#file', `${dir}/livro.pdf`); await broken.waitForFunction(...rows(6));
await broken.setInputFiles('#photo', `${dir}/foto.jpg`); await broken.waitForFunction(() => /Falta uma peça/.test(document.querySelector('#toast')!.textContent!)); await holed.close(); ok('peça faltando: avisa, desliga só a foto e o resto funciona');

// ---------------- servidor de verdade, dois aparelhos
const store = new Store(`${dir}/dados`), stop = new AbortController(), work = runWorker(store, stop.signal, 50), api = createApi({ store, token: 'senha', origins: [home], identify: createIdentifier([], store) });
await new Promise<void>(k => api.listen(0, '127.0.0.1', k)); const cloud = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
const join = async (read: boolean): Promise<[any, any]> => {
  const c = await phone(), p = await c.newPage(); p.setDefaultTimeout(8000); p.on('pageerror', (e: Error) => errors.push(e.message)); await p.goto(`${home}/estudio.html`); await p.click('#navL'); await p.click('#server');
  await p.fill('[aria-label="Endereço do servidor"]', cloud); await p.fill('[aria-label="Senha do servidor"]', 'errada'); await p.click('#sheet button:text-is("Salvar")'); await p.waitForFunction(() => /senha do servidor errada/.test(document.querySelector('#toast')!.textContent!));
  await p.fill('[aria-label="Senha do servidor"]', 'senha'); await p.locator('#sheet .check').first().click(); if (read) await p.locator('#sheet .check').nth(1).click(); await p.click('#sheet button:text-is("Salvar")'); await p.waitForSelector('#veil', { state: 'hidden' }); await p.click('#navS'); return [c, p];
};
const synced = (p: any): Promise<unknown> => p.waitForFunction(() => document.querySelector('#cloud')!.textContent === 'Tudo sincronizado');
const rename = async (p: any, from: string, to: string): Promise<void> => { await p.click('#navS'); await p.click(`#list .row:has-text("${from}")`); await p.click('#more'); await p.click('text=Título, artista e tom original'); await p.fill('[aria-label="Título"]', to); await p.locator('#sheet details button').click(); assert.equal(await p.locator('#title').innerText(), to); await p.click('#navS'); };
const [ca, a] = await join(true); await a.setInputFiles('#file', `${dir}/livro.pdf`); await a.waitForFunction(rows(6)[0], 6, { timeout: 20_000 }); assert.equal(store.db.prepare(`SELECT count(*) n FROM jobs WHERE status = 'done'`).get()!.n, 1); await synced(a); ok('PDF lido pela fila do servidor e músicas enviadas');
const [cb, b] = await join(false); await b.waitForFunction(...rows(6)); ok('segundo aparelho recebe as músicas');
await ca.setOffline(true); await rename(a, 'Manhã de Quintal', 'Título do A'); await a.waitForFunction(() => /1 para enviar/.test(document.querySelector('#cloud')!.textContent!)); if (shots) await a.screenshot({ path: `${shots}/11-pendente.png` });
await rename(b, 'Manhã de Quintal', 'Título do B'); await b.waitForTimeout(1700); await synced(b);
await ca.setOffline(false); await a.waitForFunction(() => /mudaram em dois aparelhos/.test(document.querySelector('#cloud')!.textContent!)); await a.click('#cloud'); if (shots) await a.screenshot({ path: `${shots}/12-conflito.png` });
await a.click('text=Ficar com a deste aparelho'); await a.waitForTimeout(1700); await synced(a); await b.click('#cloud'); await b.waitForSelector('#list .row:has-text("Título do A")'); ok('edição sem internet, conflito com If-Match e escolha da pessoa');
await a.click('#navL'); await a.setInputFiles('#sound', `${dir}/som.wav`); await a.waitForFunction(() => document.querySelector('.bigkey')?.textContent === 'G', null, { timeout: 20_000 }); assert.equal(store.db.prepare(`SELECT count(*) n FROM jobs WHERE kind = 'analyze'`).get()!.n, 1); ok('gravação analisada pelo servidor');
await ca.close(); await cb.close(); stop.abort(); await work; api.close(); api.closeAllConnections(); store.close();
assert.deepEqual(outside, []); assert.deepEqual(errors, []); ok('nenhum pedido a outro endereço');
await browser.close(); server.close(); process.exit(0);
