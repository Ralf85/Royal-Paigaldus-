// avakuva.js — „LISA AVAKUVALE“: iga eraelu mooduli jaoks oma veebiäpi manifest (nimi, ikoon, avaleht),
// et telefoni avakuvale saaks Reisiplaani, Kulujagaja, Pere köögi jne eraldi ikoonidena.
//   GET /avakuva/<moodul>.webmanifest?start=<sama saidi aadress>
// start_url = leht, kust lisati (nt /kulujagaja-admin?kui=tootaja või pereliikme isiklik /kj/<võti>).
// Lubatud on ainult selle mooduli enda aadressid — võõrale lehele avakuva ikooni teha ei saa.
const MOODULID = {
  pere:       { nimi: 'Pere köök',   lyhike: 'Pere köök',  kirjeldus: 'Ostunimekirjad, koduvarud, menüüd ja retseptid', ikoon: 'pere',      varv: '#0a0f15', lubatud: /^\/pere(\/|\?|$)/ },
  kulujagaja: { nimi: 'Kulujagaja',  lyhike: 'Kulujagaja', kirjeldus: 'Ühiste kulude jagamine',                         ikoon: 'kj',        varv: '#0a0f15', lubatud: /^\/(kulujagaja-admin|kulujagaja|kj\/[a-f0-9]{32})(\/|\?|$)/ },
  reis:       { nimi: 'Reisiplaan',  lyhike: 'Reisiplaan', kirjeldus: 'Reisi planeerimine, eelarve ja kulud',           ikoon: 'reis',      varv: '#0a0f15', lubatud: /^\/(reis-admin|reis\/[a-f0-9]{32})(\/|\?|$)/ },
  kell:       { nimi: 'Pokkerikell', lyhike: 'Pokker',     kirjeldus: 'Turniirikell ja blindid',                        ikoon: 'kell',      varv: '#0E2A1F', lubatud: /^\/kell(\/|\?|$)/ },
  viktoriin:  { nimi: 'Viktoriin',   lyhike: 'Viktoriin',  kirjeldus: 'Koosta ja mängi',                                ikoon: 'viktoriin', varv: '#0a0f15', lubatud: /^\/(viktoriin|v)(\/|\?|$)/ },
  padel:      { nimi: 'Padel',       lyhike: 'Padel',      kirjeldus: 'Mängud, paarid ja edetabel',                     ikoon: 'padel',     varv: '#0D1A12', lubatud: /^\/padel(\/|\?|$)/ }
};
function puhasStart(s) {
  s = String(s || '');
  if (!s.startsWith('/') || s.startsWith('//') || s.length > 300 || /[\s<>"'\\]/.test(s)) return null;
  return s;
}
function manifest(req, res) {
  const m = MOODULID[req.params.moodul];
  if (!m) return res.status(404).json({ ok: false });
  let start = puhasStart(req.query.start);
  if (!start || !m.lubatud.test(start)) start = { pere: '/pere', kulujagaja: '/kulujagaja-admin', reis: '/reis-admin', kell: '/kell', viktoriin: '/viktoriin', padel: '/padel' }[req.params.moodul];
  // Isiklik link (/kj/<võti>, /reis/<võti>) on ise id — iga link saab oma ikooni; muidu mooduli + vaate järgi.
  const id = start.split('#')[0];
  const ik = n => `/icons/${m.ikoon}-${n}.png`;
  // Pere köögi otseteed (Android: ikooni pikk vajutus) — nagu varasemas pere-manifest.json-is
  const otseteed = req.params.moodul === 'pere' ? [
    { name: 'Lisa poenimekirja', short_name: 'Lisa', url: '/pere?lisa=1', icons: [{ src: ik(192), sizes: '192x192' }] },
    { name: 'Poodi', short_name: 'Poodi', url: '/pere?vaade=poodi', icons: [{ src: ik(192), sizes: '192x192' }] },
    { name: 'Mis täna süüa?', short_name: 'Söök', url: '/pere?vaade=sook', icons: [{ src: ik(192), sizes: '192x192' }] }
  ] : undefined;
  res.set('Content-Type', 'application/manifest+json; charset=utf-8').set('Cache-Control', 'no-cache').send(JSON.stringify({
    name: m.nimi, short_name: m.lyhike, description: m.kirjeldus,
    id, start_url: start, scope: '/', display: 'standalone', orientation: 'portrait',
    background_color: m.varv, theme_color: m.varv,
    icons: [
      { src: ik(192), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: ik(512), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: ik(512), sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ],
    shortcuts: otseteed
  }));
}
module.exports = { manifest, MOODULID };
