/** npm run test:app — abre estudio.html num celular simulado e usa como uma pessoa usaria. Precisa do Playwright com Chromium. */
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { damage, makePdf, song } from '../bench/sheets.ts';
import { drawPage, openPdf } from '../pipeline/node.ts';
import { writeWav } from '../server/wav.ts';

const pw = createRequire(import.meta.url)(existsSync('node_modules/playwright') ? 'playwright' : path.join(execSync('npm root -g').toString().trim(), 'playwright')) as { chromium: { launch(o: object): Promise<any> }; devices: Record<string, object> };  // eslint-disable-line @typescript-eslint/no-explicit-any
const root = path.resolve(import.meta.dirname, '../..'), dir = mkdtempSync(path.join(tmpdir(), 'app-')), shots = process.argv[2];
const SR = 22050, prog = [[55, 59, 62], [50, 54, 57], [52, 55, 59], [48, 52, 55]], x = new Float32Array(SR * 24);
for (let i = 0; i < x.length; i++) for (const m of prog[Math.floor(i / SR / 1.5) % 4]) for (let q = 1; q < 5; q++) x[i] += 0.06 / q * Math.sin(2 * Math.PI * 440 * 2 ** ((m + 12 - 69) / 12) * q * i / SR);
writeFileSync(`${dir}/som.wav`, writeWav(x, SR));
writeFileSync(`${dir}/livro.pdf`, await makePdf([song(0), song(1), song(2)]));
const g = damage(await drawPage(await (await openPdf(await makePdf([song(2)]))).getPage(1), 2000), { rotate: 4, noise: 8, table: true, seed: 3 }), c = createCanvas(g.w, g.h), ctx = c.getContext('2d'), im = ctx.createImageData(g.w, g.h);
g.d.forEach((v, k) => im.data.set([v, v, v, 255], k * 4)); ctx.putImageData(im, 0, 0); writeFileSync(`${dir}/foto.jpg`, c.toBuffer('image/jpeg'));

const server = createServer((q, r) => { r.setHeader('content-type', 'text/html'); createReadStream(path.join(root, path.basename(q.url!.split('?')[0]) || 'estudio.html')).on('error', () => r.writeHead(404).end()).pipe(r); });
await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
const browser = await pw.chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${dir}/som.wav`] });
const context = await browser.newContext({ ...pw.devices['Pixel 7'], permissions: ['microphone'] });
// o CDN responde com os mesmos arquivos de node_modules, na versão travada
await context.route('https://cdn.jsdelivr.net/npm/**', (r: any) => {
  const p = new URL(r.request().url()).pathname.replace(/^\/npm\//, '').replace(/^(@[^/]+\/[^/@]+|[^/@]+)@[^/]+/, '$1'), f = path.resolve(import.meta.dirname, '../node_modules', p);
  return existsSync(f) ? r.fulfill({ body: readFileSync(f), headers: { 'access-control-allow-origin': '*', 'content-type': f.endsWith('js') ? 'text/javascript' : 'application/octet-stream' } }) : r.fulfill({ status: 404 });
});
const page = await context.newPage(), errors: string[] = []; page.setDefaultTimeout(8000);
page.on('pageerror', (e: Error) => errors.push(e.message));
page.on('console', (m: any) => { if (m.type() === 'error' && !/Estimating resolution|Detected \d+ diacritics/.test(m.text())) errors.push(m.text()); });
const shot = async (n: string): Promise<void> => { if (shots) await page.screenshot({ path: `${shots}/${n}.png` }); };
const text = (q: string): Promise<string> => page.locator(q).innerText();
const ok = (n: string): void => console.log('ok', n);

await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/estudio.html`);
await page.setInputFiles('#file', `${dir}/livro.pdf`);
await page.waitForFunction(() => document.querySelectorAll('#list .row').length === 3); await shot('1-lista'); ok('PDF com 3 músicas');

await page.click('text=Manhã de Quintal'); assert.equal(await text('#keyNow'), 'D');
await page.click('#up'); assert.equal(await text('#keyNow'), 'Eb');
assert.match(await text('#body'), /Bb\/D/); await shot('2-musica-teclado'); ok('transpõe com grafia certa');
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

await page.click('#navL'); await page.setInputFiles('#sound', `${dir}/som.wav`); await page.waitForSelector('.bigkey'); assert.equal(await text('.bigkey'), 'G'); ok('tom de uma gravação');
await page.click('#mic'); await page.waitForTimeout(500); await page.waitForSelector('.bigkey', { timeout: 40_000 }); assert.equal(await text('.bigkey'), 'G'); await shot('9-ouvir'); await page.click('#mic'); ok('tom pelo microfone');
await page.click('#ident'); assert.match(await text('#sheet'), /AudD/); await page.click('#sheet header button');

await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#list .row').length >= 3); await page.click('text=Manhã de Quintal'); assert.match(await text('#body'), /linda/); assert.equal(await text('#keyNow'), 'Eb'); ok('tudo salvo depois de recarregar');
const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.ok(wide <= 0, `sobra ${wide}px na largura`);
assert.deepEqual(errors, []); ok('nenhum erro no console');
await browser.close(); server.close(); process.exit(0);
