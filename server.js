require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
// Node.js 18-l pole globalThis.crypto vaikimisi olemas (alles Node 20+ vaikimisi) —
// @simplewebauthn/server (Face ID/sõrmejälje tugi) eeldab seda. Täidame selle ise.
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
const { initDB, pool } = require('./db');
const app = express();

// ── KOKKUJOOKSMISE KAITSE ────────────────────────────────────────────────
// Express 4 ei püüa async-funktsioonide vigu: üks andmebaasi viga ühes marsruudis sulges varem
// KOGU serveri (kõik kasutajad väljas, kuni Railway selle uuesti käivitas). See lõik suunab iga
// sellise vea allpool olevasse ühisesse veakäsitlejasse — päring saab vastuseks 500, server jääb tööle.
try {
  const Layer = require('express/lib/router/layer');
  Layer.prototype.handle_request = function handle(req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return next(); // veakäsitleja (4 argumenti) — tavapäringus jäetakse vahele
    try {
      const tulemus = fn(req, res, next);
      if (tulemus && typeof tulemus.catch === 'function') tulemus.catch(next);
    } catch (err) {
      next(err);
    }
  };
} catch (e) {
  console.error('Async-vigade kaitset ei saanud paigaldada:', e.message);
}
// Viimane turvavõrk: logime vea, aga ei lase ühel real kogu rakendust sulgeda.
process.on('unhandledRejection', (pohjus) => {
  console.error('⚠️ Püüdmata viga (unhandledRejection):', pohjus && pohjus.stack ? pohjus.stack : pohjus);
});
process.on('uncaughtException', (err) => {
  console.error('⚠️ Püüdmata viga (uncaughtException):', err && err.stack ? err.stack : err);
});
// Railway tõlgib liikluse HTTPS -> HTTP oma serverisse; see seadistus laseb Expressil
// õigesti tuvastada, et algne päring OLI HTTPS (vajalik nt WebAuthn/Face ID turvakontrolliks).
app.set('trust proxy', true);
const PORT = process.env.PORT || 8080;
// Sessioonide kehtivusajad — pärast seda aega token enam ei kehti (vt allpool WHERE loodud > ...)
const ADMIN_SESSIOON_PAEVI = 14;
const WORKER_SESSIOON_PAEVI = 180;
const GRAAFIK_ADMIN_SESSIOON_PAEVI = 30;
// Vaikimisi piir on 100 KB — suurem Exceli raport (sajad read saadetakse ühe päringuna) ei mahtunud ära
// ja raport andis vea. 5 MB on piisav varu.
// Tekst (HTML, JS, CSS, JSON) saadetakse kokkupakituna — telefonis laeb kiiremini. Pildid/ZIP-id jäävad puutumata.
app.use(require('compression')());
app.use(express.json({ limit: '5mb' }));
function puhastaTekst(obj, sygavus) {
  if (sygavus > 6) return;
  for (const voti of Object.keys(obj)) {
    const v = obj[voti];
    if (typeof v === 'string') { if (/[<>]/.test(v)) obj[voti] = v.replace(/</g, '‹').replace(/>/g, '›'); }
    else if (v && typeof v === 'object') puhastaTekst(v, sygavus + 1);
  }
}
app.use(express.urlencoded({ extended: true }));
app.use(async (req, res, next) => {
  const token = req.headers['x-session-token'] || req.query._token;
  req.session = {};
  req.sessionToken = token;
  if (token) {
    try {
      // Üks päring kolme sessioonitabeli asemel — vähendab iga HTTP päringu
      // andmebaasi round-trip'e kolmelt ühele.
      const r = await pool.query(`
        SELECT 'admin' AS tyyp, NULL::int AS worker_id, NULL::varchar AS worker_nimi, NULL::varchar AS nimi, NULL::varchar AS konto_tyyp
        FROM admin_sessions WHERE token=$1 AND loodud > NOW() - INTERVAL '${ADMIN_SESSIOON_PAEVI} days'
        UNION ALL
        SELECT 'worker' AS tyyp, ws.worker_id, ws.worker_nimi, NULL::varchar AS nimi, w.konto_tyyp
        FROM worker_sessions ws
        JOIN workers w ON w.id = ws.worker_id AND w.aktiivne = true  -- deaktiveeritud töötaja sessioon ei kehti
        WHERE ws.token=$1 AND ws.loodud > NOW() - INTERVAL '${WORKER_SESSIOON_PAEVI} days'
        UNION ALL
        SELECT 'graafik' AS tyyp, NULL::int AS worker_id, NULL::varchar AS worker_nimi, nimi, NULL::varchar AS konto_tyyp
        FROM graafik_admin_sessions WHERE token=$1 AND loodud > NOW() - INTERVAL '${GRAAFIK_ADMIN_SESSIOON_PAEVI} days'
      `, [token]);
      for (const row of r.rows) {
        if (row.tyyp === 'admin') {
          req.session.isAdmin = true;
          // "Libisev" admini sessioon: iga kasutamine pikendab kehtivust uuesti 14 päeva peale.
          // Nii ei küsi telefoni kiirlingid (Arved, Lidl) PIN-i, kui neid vähemalt korra 2 nädala jooksul avad.
          // Uuendame kõige rohkem kord päevas, et iga päring ei kirjutaks andmebaasi.
          pool.query(`UPDATE admin_sessions SET loodud = NOW() WHERE token=$1 AND loodud < NOW() - INTERVAL '1 day'`, [token]).catch(() => {});
        }
        if (row.tyyp === 'worker') {
          req.session.workerId = row.worker_id;
          req.session.workerNimi = row.worker_nimi;
          if (row.konto_tyyp === 'pere') req.session.ainultPere = true;   // pereliikme konto: ainult eraelu moodulid
        }
        if (row.tyyp === 'graafik') {
          req.session.isGraafikAdmin = true;
          req.session.graafikAdminNimi = row.nimi;
        }
      }
    } catch(e) {}
  }
  req.saveSession = async (data) => {
    // Krüptograafiliselt turvaline juhuslik token (varem Math.random(), mis pole selleks otstarbeks turvaline)
    const t = crypto.randomBytes(32).toString('hex');
    if (data.isAdmin) {
      await pool.query('INSERT INTO admin_sessions (token) VALUES ($1) ON CONFLICT DO NOTHING', [t]);
    }
    if (data.workerId) {
      await pool.query(`INSERT INTO worker_sessions (token, worker_id, worker_nimi) VALUES ($1,$2,$3)
        ON CONFLICT DO NOTHING`, [t, data.workerId, data.workerNimi]);
    }
    if (data.isGraafikAdmin) {
      await pool.query(`INSERT INTO graafik_admin_sessions (token, nimi) VALUES ($1,$2)
        ON CONFLICT DO NOTHING`, [t, data.graafikAdminNimi]);
    }
    return t;
  };
  // Mitte-admini saadetud tekstist (kommentaarid, märkused, nimed) eemaldatakse < ja > märgid.
  // Need tekstid kuvatakse hiljem admin-paneelis; nii ei saa keegi sinna HTML-i ega skripti sokutada.
  if (!req.session.isAdmin && req.body && typeof req.body === 'object' && ['POST', 'PUT', 'PATCH'].includes(req.method)) {
    puhastaTekst(req.body, 0);
  }
  next();
});
// TELJE POKKER: kui rakendus avatakse pokkeri oma domeenilt (nt teljepokker.ee), on avaleht kohe pokkeri leht.
app.get('/', (req, res, next) => {
  if (/teljepokker/i.test(req.hostname || '')) return res.sendFile(path.join(__dirname, 'public', 'pokker.html'));
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
// LISA AVAKUVALE — iga eraelu mooduli oma veebiäpi manifest (nimi, ikoon, avaleht), vt avakuva.js ja public/avakuva-nupp.js
app.get('/avakuva/:moodul([a-z]+).webmanifest', require('./avakuva').manifest);
// TÖÖOSA KAITSE: pereliikme konto (workers.konto_tyyp='pere') ei pääse tööandmetele — ka siis, kui keegi
// kirjutab API aadressi käsitsi. Lubatud on ainult „kas mul on ligipääs?“ päringud (vastus on neile alati „ei“/tühi),
// et töötaja leht oskaks plaadid peita. Eraelu moodulid (padel, viktoriin, pere, pokker, reis, kulujagaja, jõuluvana)
// kontrollivad oma õigusi ise.
const TOO_API = ['/api/tood', '/api/pildid', '/api/graafik', '/api/edgf', '/api/re', '/api/kristo', '/api/lidl-poed',
  '/api/projektid', '/api/omaarved', '/api/xseeria', '/api/arved', '/api/markmed', '/api/kaubik', '/api/arveldus',
  '/api/latvia', '/api/remont', '/api/pank', '/api/admin'];
const PERE_LUBATUD_KONTROLL = /\/(kontroll|oigus|check|minu-ettevotted)\/?$/;
app.use(TOO_API, (req, res, next) => {
  if (!req.session.ainultPere) return next();
  if (req.method === 'GET' && PERE_LUBATUD_KONTROLL.test(req.path)) return next();
  return res.status(403).json({ ok: false, veateade: 'See osa on ainult töötajatele' });
});
app.use('/api/auth', require('./routes/auth'));
app.use('/api/tood', require('./routes/tood'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/pildid', require('./routes/pildid'));
app.use('/api/push', require('./routes/push').router);
app.use('/api/graafik', require('./routes/graafik'));
app.use('/api/edgf', require('./routes/edgf'));
app.use('/api/re', require('./routes/re'));
app.use('/api/kristo', require('./routes/kristo'));
// Lidl projektide poed — "Tulevased projektid" (admin määrab poed, töötaja näeb pealehel)
app.use('/api/lidl-poed', require('./routes/lidlpoed'));
app.use('/api/projektid', require('./routes/projektid'));
app.use('/api/omaarved', require('./routes/omaarved'));
app.use('/api/xseeria', require('./routes/xseeria'));
app.use('/api/arved', require('./routes/arved'));
app.use('/api/markmed', require('./routes/markmed'));
app.use('/api/padel', require('./routes/padel'));
// PADEL AMERICANO — turniirid: väljakud + mänguaeg + osalejad -> süsteem genereerib voorud (iga mäng uus paariline), pingerida. Vt routes/padel-americano.js
app.use('/api/padel-americano', require('./routes/padel-americano'));
app.use('/api/webauthn', require('./routes/webauthn'));
// LIDL LATVIA — eraldiseisev fotomoodul (oma tabelid, oma admini PIN, kogu liides inglise keeles).
// Ei puuduta Eesti Lidli moodulit (/api/kristo) ega töökirjeid.
app.use('/api/latvia', require('./routes/latvia'));
// TELJE 10 (koduremont) — naabriga jagatud remondi arvestus (töötunnid + tšekid jagatakse kahe osapoole vahel,
// naaber näeb kõike oma PIN-iga lehel /remont). Oma tabelid, vt routes/remont.js.
app.use('/api/remont', require('./routes/remont'));
// TELJE POKKER — sõpruskonna pokkeriturniirid: turniirikell, TV-vaade, hooaja punktid ja statistika.
// Oma tabelid (pokker_*), oma klubi-PIN (vaatamine) ja admin-PIN (juhtimine), vt routes/pokker.js.
app.use('/api/pokker', require('./routes/pokker'));
// POKKERIKELL PEREDELE — lihtne turniirikell ja blindid (ei puuduta TELJE POKKERit). Korraldaja /kell (kell_lubatud),
// TV/vaataja /kell/tv/<salajane võti>. Oma tabel pk_kellad, vt routes/kell.js.
const kell = require('./routes/kell');
app.use('/api/kell', kell);
app.get(['/kell', '/kell/:id(\\d+)', '/kell/tv/:voti([a-f0-9]{32})'], kell.leht);
// KAUBIK — sõidupäevik (algnäit/lõpunäit, AI loeb spidomeetri pildilt). Tulu = päevatasu + km × km-hind.
// Ligipääs ainult kaubik_lubatud töötajatele (algul ainult Ralf), vt routes/kaubik.js.
app.use('/api/kaubik', require('./routes/kaubik'));
// PANK — Swedbanki väljavõtte võrdlus arvetega: mis laekumised/väljaminekud on arvetes sisse kandmata.
// Ainult admin, oma tabelid (pank_*), vt routes/pank.js.
app.use('/api/pank', require('./routes/pank'));
// Arvelduse ülevaade: kliendile (Lidl) arvele minevad ümardatud tunnid/km päeva ja poe kaupa, vt routes/arveldus.js
app.use('/api/arveldus', require('./routes/arveldus'));
// REISIKULUD — Ralfi perereisi kulud ja asukohad. Reisija avab lingiga /reis/<salajane võti> (ilma PIN-ita),
// haldus adminile /reis-admin. Oma tabelid (reis_*), ei puuduta Arveid ega firma kulusid. Vt routes/reis.js.
const reis = require('./routes/reis');
app.use('/api/reis', reis);
app.get('/reis-admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'reis-admin.html')));
app.get('/reis', (req, res) => res.redirect('/reis-admin'));
app.get('/reis/:voti/manifest.json', reis.manifest);
app.get('/reis/:voti', (req, res) => {
  res.set('X-Robots-Tag', 'noindex').set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'reis.html'));
});
// SALAJANE JÕULUVANA — pere kingiloos. Korraldaja seadistab /jouluvana-admin (kaks eelvaadet: Kõik loosivad /
// Ainult lapsed loosivad), osaleja avab oma paki privaatlingiga /jouluvana/<võti> (ilma PIN-ita). Vt routes/jouluvana.js.
const jouluvana = require('./routes/jouluvana');
app.use('/api/jouluvana', jouluvana);
app.get('/jouluvana-admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'jouluvana-admin.html')));
app.get('/jouluvana/:voti', jouluvana.leht);
app.get('/j/:voti', jouluvana.leht);   // lühike link: www.royalco.ee/j/rini-liis-7kq2x
// KULUJAGAJA — jõulude, reiside ja sõprade ühiste kulude jagamine (rahakotid, kutselingid, makseplaan).
// Admin: /kulujagaja-admin ja /kulujagaja/<id>. Osaleja: isiklik või pere kutselink /kj/<võti>.
// Oma tabelid (kj_*), ei puuduta Arveid, töölauda ega tööpäevikut. Vt routes/kulujagaja.js.
const kulujagaja = require('./routes/kulujagaja');
app.use('/api/kulujagaja', kulujagaja);
app.get(['/kulujagaja-admin', '/kulujagaja'], kulujagaja.leht);
app.get('/kulujagaja/:id(\\d+)', kulujagaja.leht);
app.get('/kj/:voti([a-f0-9]{32})', kulujagaja.leht);
app.get('/k/:kood', kulujagaja.lyhilink);   // lühike kutselink: www.royalco.ee/k/raul-x7k2m9
// VIKTORIIN — live-viktoriin: koostaja (admin või lubatud töötaja) /viktoriin, mängujuht /viktoriin/juht/<id>,
// projektor /viktoriin/ekraan/<salajane võti>, mängija telefon /v (PIN) või /v/<PIN> (QR-kood).
// Mängija liitub kontota hüüdnimega; tema võti avab ainult selle mängu. Oma tabelid (vk_*), vt routes/viktoriin.js.
const viktoriin = require('./routes/viktoriin');
app.use('/api/viktoriin', viktoriin);
app.get('/viktoriin', viktoriin.lehed.koostaja);
app.get('/viktoriin/juht/:id(\\d+)', viktoriin.lehed.juht);
app.get('/viktoriin/ekraan/:voti([a-f0-9]{32})', viktoriin.lehed.ekraan);
app.get(['/v', '/v/:pin(\\d{6})'], viktoriin.lehed.mangija);
// MIS MEIL PUUDU ON? — pere poenimekiri, koduvaru (tšekist) ja „Mis täna süüa?“. Leht /pere (telefoni avakuvale
// lisatav eraldi ikoon), kutselink /pere/kutse/<võti>. Ligipääs ainult pere liikmetele (olemasolev Royal konto),
// liikmesust kontrollitakse serveris igal päringul. Oma tabelid (pere_*), vt routes/pere.js.
const pere = require('./routes/pere');
app.use('/api/pere', pere);
app.get(['/pere', '/pere/kutse/:voti([a-f0-9]{32})'], pere.leht);
// PERE KÖÖK ChatGPT-s (MCP): https://www.royalco.ee/mcp + OAuth (/oauth/*, /.well-known/*). Luba annab ligipääsu
// ainult inimese enda Pere köögi poenimekirjale, vt routes/mcp-pere.js.
app.use(require('./routes/mcp-pere'));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.get('/tootaja', (req, res) => res.sendFile(path.join(__dirname, 'public', 'tootaja.html')));
app.get('/admin-login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin-login.html')));

// Telefoni avakuva kiirlingid: iga link saab oma manifesti (nimi + avatav leht), et avakuvale lisatud
// ikoon avaks otse õige lehe (nt /admin?leht=arved), mitte töötaja lehe.
const ADMIN_KIIRLINGID = {
  arved: { name: 'Royal Arved', short_name: 'Arved' },
  lidl: { name: 'Royal Lidl', short_name: 'Lidl' }
};
app.get('/admin-manifest.json', (req, res) => {
  const leht = String(req.query.leht || '').toLowerCase();
  const k = ADMIN_KIIRLINGID[leht];
  const lisa = ['kulu', 'arve'].includes(String(req.query.lisa || '')) ? '&lisa=' + req.query.lisa : '';
  res.type('application/manifest+json').json({
    name: k ? k.name : 'Royal Admin',
    short_name: k ? k.short_name : 'Admin',
    id: k ? '/admin?leht=' + leht + lisa : '/admin',
    start_url: k ? '/admin?leht=' + leht + lisa : '/admin',
    scope: '/',
    display: 'standalone',
    background_color: '#0d0f13',
    theme_color: '#0d0f13',
    orientation: 'portrait',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-192-maskable.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
  });
});
// /admin — kiirlinkide (?leht=arved / ?leht=lidl) jaoks pannakse õige manifest ja nimi otse HTML-i sisse.
// iPhone loeb manifesti lehe laadimisel kohe sisse; JavaScriptiga hiljem vahetamine ei mõju — siis avas
// avakuva ikoon tavalise admini avalehe, mitte Arveid.
let adminHtmlMall = null;
// Versioonimärk: admin.css ja admin-pohi.js saavad aadressi lõppu ?v=<sisu räsi>. Iga deploy järel (kui fail muutus)
// laeb brauser uue faili kohe — ei jää vana skript/stiil Safari vahemällu.
let adminVersioon = null;
function adminHtml() {
  if (!adminHtmlMall) {
    const fs = require('fs');
    adminVersioon = require('crypto').createHash('md5')
      .update(fs.readFileSync(path.join(__dirname, 'public', 'admin.css')))
      .update(fs.readFileSync(path.join(__dirname, 'public', 'admin-pohi.js'))).digest('hex').slice(0, 10);
    adminHtmlMall = fs.readFileSync(path.join(__dirname, 'public', 'admin.html'), 'utf8')
      .replace('href="/admin.css"', `href="/admin.css?v=${adminVersioon}"`)
      .replace('src="/admin-pohi.js"', `src="/admin-pohi.js?v=${adminVersioon}"`);
  }
  return adminHtmlMall;
}
app.get('/admin', (req, res) => {
  const leht = String(req.query.leht || '').toLowerCase();
  const k = ADMIN_KIIRLINGID[leht];
  if (!k) {
    try { return res.set('Cache-Control', 'no-cache').type('html').send(adminHtml()); }
    catch (e) { return res.sendFile(path.join(__dirname, 'public', 'admin.html')); }
  }
  try {
    adminHtml();
    const lisa = ['kulu', 'arve'].includes(String(req.query.lisa || '')) ? '&amp;lisa=' + req.query.lisa : '';
    const html = adminHtmlMall
      .replace('href="/admin-manifest.json"', `href="/admin-manifest.json?leht=${leht}${lisa}"`)
      .replace('id="admin-app-nimi" content="Admin"', `id="admin-app-nimi" content="${k.short_name}"`)
      .replace('<title>Admin — Royal Paigaldus</title>', `<title>${k.short_name} — Royal Paigaldus</title>`);
    res.set('Cache-Control', 'no-cache').type('html').send(html);
  } catch (e) {
    res.sendFile(path.join(__dirname, 'public', 'admin.html'));
  }
});
app.get('/tootaja-tood', (req, res) => res.sendFile(path.join(__dirname, 'public', 'tootaja-tood.html')));
app.get('/graafik-admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'graafik-admin.html')));
app.get('/graafik-admin-login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'graafik-admin-login.html')));
// "Kristo" nimetati ümber "Lidl Eesti"-ks (moodul kasvas ühe töötaja isiklikust vaatest kogu Lidl Eesti
// poodide fotokorpuseks) — vana /kristo aadress jääb alles ja suunab uuele, et miski katki ei läheks.
app.get('/lidl-eesti', (req, res) => res.sendFile(path.join(__dirname, 'public', 'lidl-eesti.html')));
app.get('/kristo', (req, res) => res.redirect('/lidl-eesti'));
app.get('/kristo.html', (req, res) => res.redirect('/lidl-eesti'));
app.get(['/xseeria-admin', '/xseeria-admin.html'], (req, res) => res.redirect('/xseeria-haldus'));
// Lidl Latvia: töötaja fotode üleslaadimine ja galerii + Läti admini oma leht (oma PIN).
app.get('/lidl-latvia', (req, res) => res.sendFile(path.join(__dirname, 'public', 'lidl-latvia.html')));
app.get('/lidl-latvia-admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'lidl-latvia-admin.html')));
app.get('/xseeria', (req, res) => res.sendFile(path.join(__dirname, 'public', 'xseeria.html')));
app.get('/xseeria-haldus', (req, res) => res.sendFile(path.join(__dirname, 'public', 'xseeria-haldus.html')));
app.get('/arved-vaade', (req, res) => res.sendFile(path.join(__dirname, 'public', 'arved-vaade.html')));
app.get('/minu-arved', (req, res) => res.sendFile(path.join(__dirname, 'public', 'minu-arved.html')));
app.get('/padel', (req, res) => res.sendFile(path.join(__dirname, 'public', 'padel.html')));
app.get('/padel-americano', (req, res) => res.sendFile(path.join(__dirname, 'public', 'padel-americano.html')));
// Americano haldus adminile (sama leht admin-režiimis) + suure ekraani LIVE-vaade (salajase võtmega, nagu pokker-tv)
app.get('/padel-americano-admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'padel-americano.html')));
app.get('/padel-live', (req, res) => res.sendFile(path.join(__dirname, 'public', 'padel-live.html')));
app.get('/padel-admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'padel-admin.html')));
app.get('/remont', (req, res) => res.sendFile(path.join(__dirname, 'public', 'remont.html')));
app.get('/pokker', (req, res) => res.sendFile(path.join(__dirname, 'public', 'pokker.html')));
app.get(['/pokker-tv', '/tv'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'pokker-tv.html')));
app.get('/kaubik', (req, res) => res.sendFile(path.join(__dirname, 'public', 'kaubik.html')));
app.get('/kaubik-admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'kaubik-admin.html')));
app.get('/pank', (req, res) => res.sendFile(path.join(__dirname, 'public', 'pank.html')));
app.get('/arveldus', (req, res) => res.sendFile(path.join(__dirname, 'public', 'arveldus.html')));
app.get('/telje10-tsekk', (req, res) => res.sendFile(path.join(__dirname, 'public', 'telje10-tsekk.html')));
// Tundmatu API aadress -> selge JSON-vastus (mitte HTML-leht, mida liides ei oska lugeda)
app.use('/api', (req, res) => {
  res.status(404).json({ ok: false, veateade: 'Sellist API aadressi ei ole' });
});
// Ühine veakäsitleja — siia jõuavad kõik marsruutides püüdmata vead (vt "KOKKUJOOKSMISE KAITSE" ülal).
app.use((err, req, res, next) => {
  const failiViga = err && (err.name === 'MulterError' || /Ainult pildid|Ainult/.test(err.message || ''));
  const kliendiViga = err && (err.type === 'entity.too.large' || err.type === 'entity.parse.failed');
  if (!failiViga && !kliendiViga) console.error(`❌ Viga: ${req.method} ${req.originalUrl} —`, err && err.stack ? err.stack : err);
  // Vastus juba pooleli (nt ZIP-i allalaadimine) -> katkestame ühenduse, uut vastust saata ei saa.
  if (res.headersSent) { try { res.destroy(); } catch (e) {} return; }
  if (err && err.type === 'entity.too.large') return res.status(413).json({ ok: false, veateade: 'Päring on liiga suur — vali lühem periood' });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ ok: false, veateade: 'Vigane päring' });
  if (failiViga) {
    const tekst = err.code === 'LIMIT_FILE_SIZE' ? 'Fail on liiga suur' : (err.message || 'Faili üleslaadimine ebaõnnestus');
    return res.status(400).json({ ok: false, veateade: tekst });
  }
  res.status(500).json({ ok: false, veateade: 'Serveri viga' });
});
initDB().then(async () => {
  // Kustutame käivitumisel aegunud sessioonid, et tabelid ei kasvaks lõputult
  try {
    await pool.query(`DELETE FROM admin_sessions WHERE loodud < NOW() - INTERVAL '${ADMIN_SESSIOON_PAEVI} days'`);
    await pool.query(`DELETE FROM worker_sessions WHERE loodud < NOW() - INTERVAL '${WORKER_SESSIOON_PAEVI} days'`);
    await pool.query(`DELETE FROM graafik_admin_sessions WHERE loodud < NOW() - INTERVAL '${GRAAFIK_ADMIN_SESSIOON_PAEVI} days'`);
  } catch (e) {
    console.error('Vananenud sessioonide koristus ebaõnnestus:', e.message);
  }
  const server = app.listen(PORT, () => console.log(`🚀 Server käib pordil ${PORT}`));
  // Padeli püsimängijad kõigile tulevastele trennidele (olemasolevaid paare ei muudeta)
  require('./routes/padel').rakendaKoikPysimangijad();
  // Tööpäeviti 17:30 teavitus Lidli ja Cramo töötajatele: "PANE TÄNASED TUNNID KIRJA" (vt meeldetuletused.js)
  require('./meeldetuletused').kaivita();
  // Reisi õhtune meeldetuletus kell 21 reisija kohaliku aja järgi (vt routes/reis.js)
  reis.kaivita();
  // Kui porti ei saa avada, pole mõtet "poolikult" tööle jääda — väljume, Railway käivitab uuesti.
  server.on('error', (err) => {
    console.error('❌ Serveri käivitamine ebaõnnestus:', err.message);
    process.exit(1);
  });
}).catch((err) => {
  console.error('❌ Andmebaasi ettevalmistus ebaõnnestus — server ei käivitu:', err && err.stack ? err.stack : err);
  process.exit(1);
});
