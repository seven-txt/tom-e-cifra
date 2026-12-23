// GERADO a partir de studio/app/sw.js. Guarda estudio.html inteiro (app, leitores e fontes) para abrir sem internet.
const CACHE = 'estudio-1c332fbbc968834f', PAGE = new URL('estudio.html', self.location).href;
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.add(new Request(PAGE, { cache: 'no-cache' }))).then(() => self.skipWaiting())));
// só apaga a cópia antiga depois que a nova entrou inteira
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('estudio-') && k !== CACHE).map(async k => {
  const mine = await (await caches.open(k)).match(PAGE); if (mine) await caches.delete(k);      // outra cópia do app no mesmo domínio tem outro endereço: não é nossa
}))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || e.request.url.split(/[?#]/)[0] !== PAGE) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(PAGE)).then(hit => hit ?? fetch(e.request)));
});
