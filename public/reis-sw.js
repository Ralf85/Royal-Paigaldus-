// reis-sw.js — Reisi lehe võrguta töö ja õhtune teavitus. Kehtib AINULT aadressidel /reis/...
// (ülejäänud Royali rakendust see ei puuduta, seal on endiselt sw.js).
const VARU = 'reis-v5';
const LEHT = '/reis/leht';
const FAILID = ['/aipilt.js', '/vendor/leaflet/leaflet.js', '/vendor/leaflet/leaflet.css', '/icons/reis-192.png', '/vendor/geist/geist-latin-wght-normal.woff2', '/vendor/geist/geist-latin-ext-wght-normal.woff2', '/vendor/source-serif/source-serif-4-latin-wght-normal.woff2', '/vendor/source-serif/source-serif-4-latin-ext-wght-normal.woff2', '/royalco-family.css', '/royalco-family.js', '/royalco-family.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VARU).then(c => c.addAll(FAILID)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('reis-') && x !== VARU).map(x => caches.delete(x)))).then(() => self.clients.claim()));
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
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (e.request.mode === 'navigate' && /^\/reis\/[a-f0-9]{32}$/.test(u.pathname)) return e.respondWith(avaLeht(e.request));
  // Kujundusfailid muutuvad: vastame kohe mälust ja uuendame taustal (järgmisel avamisel on uus versioon)
  if (/^\/royalco-family\./.test(u.pathname)) {
    return e.respondWith(caches.open(VARU).then(async c => {
      const varu = await c.match(u.pathname);
      const vorgust = fetch(e.request).then(r => { if (r.ok) c.put(u.pathname, r.clone()); return r; });
      if (varu) { vorgust.catch(() => {}); return varu; }
      return vorgust;
    }));
  }
  if (FAILID.includes(u.pathname)) e.respondWith(caches.match(u.pathname).then(r => r || fetch(e.request)));
});
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.title || 'Reis', { body: d.body || '', icon: '/icons/reis-192.png', tag: 'reis', data: d.url || '' }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data;
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(l => {
    const on = l.find(c => c.url.includes('/reis/'));
    return on ? on.focus() : (url ? self.clients.openWindow(url) : null);
  }));
});
