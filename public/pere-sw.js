// pere-sw.js — „Mis meil puudu on?“ lehe võrguta avamine. Kehtib AINULT aadressidel /pere...
// (ülejäänud Royali rakendust see ei puuduta). Nimekirja andmed ja saatmata muudatused hoiab leht ise
// telefoni mälus (localStorage); siin hoitakse ainult lehte ennast, et see avaneks ka ilma levita.
const VARU = 'pere-v6';
const LEHT = '/pere';
const FAILID = ['/pere-loogika.js', '/aipilt.js', '/icons/pere-192.png', '/icons/pere-180.png', '/pere-manifest.json',
  '/royalco-family.css', '/royalco-family.js', '/royalco-family.svg', '/avakuva-nupp.js',
  '/vendor/source-serif/source-serif-4-latin-wght-normal.woff2', '/vendor/source-serif/source-serif-4-latin-ext-wght-normal.woff2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VARU).then(c => c.addAll(FAILID.concat([LEHT]))).then(() => self.skipWaiting()).catch(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('pere-') && x !== VARU).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});
// Leht: kõigepealt võrgust (kuni 4 s), muidu viimati salvestatud koopia.
async function avaLeht(req) {
  const c = await caches.open(VARU);
  const vorgust = fetch(req).then(r => { if (r.ok) c.put(LEHT, r.clone()); return r; });
  vorgust.catch(() => {});
  const varu = await c.match(LEHT);
  if (!varu) return vorgust;
  try {
    const r = await Promise.race([vorgust, new Promise((_, j) => setTimeout(() => j(new Error('aeglane')), 4000))]);
    return r.ok ? r : varu;
  } catch (e) { return varu; }
}
// Abifailid: võrgust, kui saab (uus versioon), muidu salvestatud koopia
async function fail(req, tee) {
  const c = await caches.open(VARU);
  try {
    const r = await fetch(req);
    if (r.ok) c.put(tee, r.clone());
    return r;
  } catch (e) {
    const v = await c.match(tee);
    if (v) return v;
    throw e;
  }
}
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/api/')) return;   // andmed: leht ise hoiab vahemälu ja järjekorda
  if (e.request.mode === 'navigate' && (u.pathname === '/pere' || u.pathname.startsWith('/pere/'))) return e.respondWith(avaLeht(e.request));
  if (FAILID.includes(u.pathname)) e.respondWith(fail(e.request, u.pathname));
});

// Teavitus „Ralf lisas: piim, leib…“. Sama sildiga (tag) teade asendab eelmise, et telefonis ei koguneks hunnikut.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.title || '🛒 Poenimekiri', {
    body: d.body || 'Poenimekirja lisati midagi', icon: '/icons/pere-192.png', badge: '/icons/pere-192.png',
    tag: d.tag || 'pere-nimekiri', renotify: true, data: { url: d.url || '/pere' }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/pere';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const avatud = list.find(c => new URL(c.url).pathname.startsWith('/pere'));
    return avatud ? avatud.focus() : self.clients.openWindow(url);
  }));
});
