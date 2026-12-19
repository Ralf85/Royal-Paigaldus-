// routes/viktoriin.js — VIKTORIIN: live-viktoriin suurel ekraanil, osalejad vastavad telefonist.
//
//  * Oma tabelid (vk_*). Ei puuduta ühtegi teist moodulit.
//  * Koostaja = Royal admin (req.session.isAdmin) VÕI töötaja, kellele admin on viktoriini lubanud (vk_lubatud).
//    Töötaja näeb ainult oma viktoriine ja mänge (+ näidisviktoriini, mida saab kopeerida ja mängida).
//  * Mängu käivitamisel kopeeritakse küsimused mängu ritta (vk_mangud.kysimused) — mustandi hilisem
//    muutmine käivat mängu ei muuda.
//  * SERVER otsustab kõik: mängu oleku, aja, vastuse kehtivuse ja punktid. Iga mängija saab ühe vastuse
//    küsimuse kohta (vk_vastused primaarvõti mangija_id + nr) — topeltvajutus/kordus lisapunkte ei anna.
//    Tähtaja järel vastuseid vastu ei võeta. Õiget vastust ei saadeta mängijale ega projektorile enne tulemusi.
//  * Mängija liitub ilma kontota: PIN (või link) + hüüdnimi -> mängija võti (päis x-vk-mangija). Võti avab
//    AINULT selle mängu mängijavaate — Royalco andmetele ega viktoriini mustandile ligipääsu ei anna.
//  * Reaalaeg: "pikk päring" (long-poll). Klient küsib olekut koos versiooniga; server vastab kohe, kui olek
//    on muutunud, muidu ootab kuni 25 s. Ühenduse katkemisel küsib klient lihtsalt uuesti.
//  * Käimasoleva mängu olek on mälus (kiire) ja iga muutus kirjutatakse andmebaasi — serveri taaskäivitusel
//    laaditakse mäng andmebaasist tagasi.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { pool } = require('../db');
const { kliendiIp } = require('../loginkaitse');

const VAIKIMISI_AEG = 20;          // sekundit küsimuse kohta
const MIN_AEG = 5, MAX_AEG = 240;
const EELAEG_MS = 3000;            // küsimus on 3 s ekraanil enne, kui vastata saab (telefonid jõuavad järele)
const MAX_KYSIMUSI = 100;
const MAX_MANGIJAID = 200;
const OIGE_PUNKTID = 1000, MAX_AJABOONUS = 500;
const OOTE_MS = 25000;             // pika päringu maksimaalne ooteaeg
const PIN_KATSEID = 20, PIN_AKEN_MS = 10 * 60 * 1000;  // valed PIN-id ühelt IP-lt 10 min jooksul
const MANG_KEHTIB_H = 24;          // lõpetamata mängu PIN kehtib kuni 24 h

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) cb(null, true);
    else cb(new Error('Ainult pildid (JPG, PNG, WEBP, GIF)!'));
  }
});
const pilvOlemas = () => !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);

// ── TABELID ───────────────────────────────────────────────────────────────
async function looTabelid() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vk_viktoriinid (
      id SERIAL PRIMARY KEY,
      nimi VARCHAR(120) NOT NULL DEFAULT 'Uus viktoriin',
      omanik_worker_id INTEGER,                     -- NULL = admin
      naidis BOOLEAN NOT NULL DEFAULT false,        -- näidisviktoriin: kõik koostajad näevad, kopeerivad ja mängivad
      kysimused JSONB NOT NULL DEFAULT '[]',
      versioon INTEGER NOT NULL DEFAULT 1,
      loodud TIMESTAMPTZ DEFAULT NOW(),
      muudetud TIMESTAMPTZ DEFAULT NOW(),
      kustutatud TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS vk_lubatud (
      worker_id INTEGER PRIMARY KEY,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS vk_mangud (
      id SERIAL PRIMARY KEY,
      viktoriin_id INTEGER REFERENCES vk_viktoriinid(id) ON DELETE SET NULL,
      nimi VARCHAR(120) NOT NULL,
      omanik_worker_id INTEGER,                     -- kes mängu käivitas (NULL = admin)
      pin VARCHAR(6) NOT NULL,
      ekraani_voti VARCHAR(32) NOT NULL UNIQUE,     -- projektorivaate salajane link
      kysimused JSONB NOT NULL,                     -- lukustatud koopia mängu käivitamise hetkel
      ajaboonus BOOLEAN NOT NULL DEFAULT false,
      olek VARCHAR(10) NOT NULL DEFAULT 'ootel',    -- ootel | kysimus | suletud | tulemus | edetabel | lopp
      nr INTEGER NOT NULL DEFAULT -1,               -- käesoleva küsimuse indeks (0-põhine)
      algus TIMESTAMPTZ,                            -- millal saab vastata
      tahtaeg TIMESTAMPTZ,                          -- pärast seda vastuseid vastu ei võeta
      loodud TIMESTAMPTZ DEFAULT NOW(),
      lopetatud TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vk_mangud_aktiivne_pin ON vk_mangud(pin) WHERE olek <> 'lopp';
    CREATE TABLE IF NOT EXISTS vk_mangijad (
      id SERIAL PRIMARY KEY,
      mang_id INTEGER NOT NULL REFERENCES vk_mangud(id) ON DELETE CASCADE,
      token VARCHAR(64) NOT NULL UNIQUE,
      nimi VARCHAR(20) NOT NULL,
      eemaldatud BOOLEAN NOT NULL DEFAULT false,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS vk_mangijad_mang ON vk_mangijad(mang_id);
    CREATE TABLE IF NOT EXISTS vk_vastused (
      mang_id INTEGER NOT NULL REFERENCES vk_mangud(id) ON DELETE CASCADE,
      mangija_id INTEGER NOT NULL REFERENCES vk_mangijad(id) ON DELETE CASCADE,
      nr INTEGER NOT NULL,
      valik INTEGER NOT NULL,
      oige BOOLEAN NOT NULL,
      punktid INTEGER NOT NULL,
      aeg_ms INTEGER NOT NULL,                      -- mitu ms pärast vastamise algust vastati
      loodud TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (mangija_id, nr)
    );
    CREATE INDEX IF NOT EXISTS vk_vastused_mang ON vk_vastused(mang_id);
    CREATE TABLE IF NOT EXISTS vk_kategooriad (            -- küsimuste valdkonnad (nimi + värv), ühised kõigile koostajatele
      id SERIAL PRIMARY KEY,
      nimi VARCHAR(40) NOT NULL,
      varv VARCHAR(7) NOT NULL DEFAULT '#2563EB',
      loodud TIMESTAMPTZ DEFAULT NOW(),
      kustutatud TIMESTAMPTZ
    );
  `);
  // Unustatud (lõpetamata) mängud vabastavad oma PIN-i
  await pool.query(`UPDATE vk_mangud SET olek='lopp', lopetatud=NOW() WHERE olek <> 'lopp' AND loodud < NOW() - INTERVAL '${MANG_KEHTIB_H} hours'`);
  // Näidisviktoriin (lisatakse üks kord)
  const n = await pool.query('SELECT 1 FROM vk_viktoriinid WHERE naidis LIMIT 1');
  if (!n.rowCount) {
    await pool.query('INSERT INTO vk_viktoriinid (nimi, naidis, kysimused) VALUES ($1, true, $2)',
      ['Näidisviktoriin: Eesti', JSON.stringify(NAIDIS)]);
  }
}
const NAIDIS = [
  { tyyp: 'valik', tekst: 'Mis on Eesti pealinn?', vastused: ['Tartu', 'Tallinn', 'Pärnu', 'Narva'], oige: 1, aeg: 20 },
  { tyyp: 'valik', tekst: 'Mitu maakonda on Eestis?', vastused: ['12', '13', '15', '21'], oige: 2, aeg: 20 },
  { tyyp: 'oigevale', tekst: 'Suur Munamägi on Eesti kõrgeim tipp.', vastused: ['Õige', 'Vale'], oige: 0, aeg: 15 },
  { tyyp: 'valik', tekst: 'Mis aastal taastas Eesti iseseisvuse?', vastused: ['1988', '1991', '1994', '2004'], oige: 1, aeg: 20 },
  { tyyp: 'valik', tekst: 'Mis lind on Eesti rahvuslind?', vastused: ['Rukkirääk', 'Kuldnokk', 'Suitsupääsuke', 'Sookurg'], oige: 2, aeg: 20 }
].map((k, i) => Object.assign({ id: 'n' + (i + 1), pilt: '' }, k));

let valmisLubadus = null;
function valmis() {
  if (!valmisLubadus) valmisLubadus = looTabelid().catch(e => { valmisLubadus = null; throw e; });
  return valmisLubadus;
}
router.use((req, res, next) => { valmis().then(() => next(), next); });

// ── ABID ──────────────────────────────────────────────────────────────────
const tekst = (s, n) => String(s == null ? '' : s).replace(/</g, '‹').replace(/>/g, '›').replace(/\s+/g, ' ').trim().slice(0, n);
const int = v => { if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null; const n = Number(v); return Number.isInteger(n) ? n : null; };
const id = v => { const n = int(v); return n && n > 0 ? n : null; };
const uusId = () => crypto.randomBytes(5).toString('hex');
function avalikUrl(req) {
  if (process.env.AVALIK_URL) return process.env.AVALIK_URL.replace(/\/$/, '');
  const host = req.get('host') || '';
  return /^(localhost|127\.)/.test(host) ? 'http://' + host : 'https://www.royalco.ee';
}
const viga = (res, kood, veateade, lisa) => res.status(kood).json(Object.assign({ ok: false, veateade }, lisa || {}));

// Küsimuse puhastus mustandi salvestamisel. Mustand võib olla pooleli (tühjad väljad lubatud).
function puhastaKysimus(k) {
  k = k && typeof k === 'object' ? k : {};
  const tyyp = k.tyyp === 'oigevale' ? 'oigevale' : 'valik';
  let vastused = Array.isArray(k.vastused) ? k.vastused.slice(0, 4).map(v => tekst(v, 90)) : [];
  if (tyyp === 'oigevale') vastused = ['Õige', 'Vale'];
  while (vastused.length < 2) vastused.push('');
  let oige = int(k.oige);
  if (oige === null || oige < 0 || oige >= vastused.length) oige = null;
  let aeg = int(k.aeg);
  aeg = aeg === null ? VAIKIMISI_AEG : Math.min(MAX_AEG, Math.max(MIN_AEG, aeg));
  const pilt = /^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_-]+\/image\/upload\/[A-Za-z0-9_\/.,-]+$/.test(String(k.pilt || '')) ? String(k.pilt) : '';
  const kat = id(k.kategooria);
  return { id: /^[a-z0-9]{1,12}$/.test(String(k.id || '')) ? String(k.id) : uusId(), tyyp, tekst: tekst(k.tekst, 300), vastused, oige, aeg, pilt, kategooria: kat };
}
// Mängu käivitamise eelkontroll: tagastab vigade loetelu (tühi = korras)
function puudused(kysimused) {
  const vead = [];
  if (!kysimused.length) vead.push('Lisa vähemalt üks küsimus');
  kysimused.forEach((k, i) => {
    const pref = `Küsimus ${i + 1}: `;
    if (!k.tekst) vead.push(pref + 'küsimuse tekst puudub');
    const taidetud = k.vastused.filter(v => v).length;
    if (k.vastused.length < 2 || k.vastused.length > 4) vead.push(pref + 'vastusevariante peab olema 2–4');
    else if (taidetud < k.vastused.length) vead.push(pref + 'mõni vastusevariant on tühi');
    if (k.oige === null || k.oige === undefined) vead.push(pref + 'õige vastus on märkimata');
  });
  return vead;
}

// ── KES PÄRIB? (koostaja) ─────────────────────────────────────────────────
async function onLubatud(workerId) {
  if (!workerId) return false;
  const r = await pool.query('SELECT 1 FROM vk_lubatud l JOIN workers w ON w.id=l.worker_id WHERE l.worker_id=$1 AND w.aktiivne=true', [workerId]);
  return r.rowCount > 0;
}
async function koostaja(req, res, next) {
  if (req.session && req.session.isAdmin) { req.vk = { admin: true, workerId: null, nimi: 'Admin' }; return next(); }
  if (req.session && req.session.workerId && await onLubatud(req.session.workerId)) {
    req.vk = { admin: false, workerId: req.session.workerId, nimi: req.session.workerNimi };
    return next();
  }
  return viga(res, 401, 'Ligipääs puudub');
}
function noudaAdmin(req, res, next) {
  if (!req.session || !req.session.isAdmin) return viga(res, 401, 'Admin õigused puuduvad');
  next();
}
const omanik = (req, rida) => req.vk.admin || (rida.omanik_worker_id && rida.omanik_worker_id === req.vk.workerId);

async function leiaViktoriin(req, res, muutmiseks) {
  const vid = id(req.params.id);
  const r = vid ? await pool.query('SELECT * FROM vk_viktoriinid WHERE id=$1 AND kustutatud IS NULL', [vid]) : { rows: [] };
  const v = r.rows[0];
  if (!v) { viga(res, 404, 'Viktoriini ei leitud'); return null; }
  const naeb = omanik(req, v) || v.naidis;
  if (!naeb || (muutmiseks && !omanik(req, v))) {
    viga(res, 403, v.naidis ? 'Näidisviktoriini ei saa muuta — tee sellest koopia' : 'See pole sinu viktoriin');
    return null;
  }
  return v;
}
const viktoriinJson = (req, v) => ({
  id: v.id, nimi: v.nimi, naidis: v.naidis, kysimused: v.kysimused, versioon: v.versioon,
  muudetud: v.muudetud, saab_muuta: omanik(req, v), probleemid: puudused(v.kysimused)
});

// ══════════════════════════════════════════════════════════════════════════
//  KOOSTAMINE
// ══════════════════════════════════════════════════════════════════════════
// Töötaja avalehe plaat: kas sellel töötajal on viktoriin lubatud?
router.get('/kontroll', async (req, res) => {
  res.json({ ok: true, lubatud: !!(req.session && (req.session.isAdmin || await onLubatud(req.session.workerId))) });
});

router.get('/seaded', koostaja, (req, res) => {
  res.json({ ok: true, admin: req.vk.admin, nimi: req.vk.nimi, pilt: pilvOlemas(), vaikimisi_aeg: VAIKIMISI_AEG, min_aeg: MIN_AEG, max_aeg: MAX_AEG });
});

router.get('/viktoriinid', koostaja, async (req, res) => {
  const r = await pool.query(`
    SELECT v.id, v.nimi, v.naidis, v.omanik_worker_id, w.nimi AS omanik_nimi, jsonb_array_length(v.kysimused) AS kysimusi, v.muudetud,
      (SELECT COUNT(*)::int FROM vk_mangud m WHERE m.viktoriin_id=v.id AND ($1::boolean OR m.omanik_worker_id=$2)) AS mange
    FROM vk_viktoriinid v LEFT JOIN workers w ON w.id=v.omanik_worker_id
    WHERE v.kustutatud IS NULL AND ($1::boolean OR v.omanik_worker_id=$2 OR v.naidis)
    ORDER BY v.naidis, v.muudetud DESC`, [req.vk.admin, req.vk.workerId]);
  const m = await pool.query(`
    SELECT m.id, m.nimi, m.pin, m.olek, m.loodud, m.viktoriin_id,
      (SELECT COUNT(*)::int FROM vk_mangijad p WHERE p.mang_id=m.id AND NOT p.eemaldatud) AS mangijaid
    FROM vk_mangud m WHERE m.olek <> 'lopp' AND m.loodud > NOW() - INTERVAL '${MANG_KEHTIB_H} hours'
      AND ($1::boolean OR m.omanik_worker_id=$2) ORDER BY m.loodud DESC`, [req.vk.admin, req.vk.workerId]);
  res.json({ ok: true, viktoriinid: r.rows, kaimas: m.rows });
});

router.post('/viktoriinid', koostaja, async (req, res) => {
  const nimi = tekst((req.body || {}).nimi, 120) || 'Uus viktoriin';
  const r = await pool.query('INSERT INTO vk_viktoriinid (nimi, omanik_worker_id, kysimused) VALUES ($1,$2,$3) RETURNING id',
    [nimi, req.vk.workerId, JSON.stringify([puhastaKysimus({})])]);
  res.json({ ok: true, id: r.rows[0].id });
});

router.get('/viktoriinid/:id', koostaja, async (req, res) => {
  const v = await leiaViktoriin(req, res, false); if (!v) return;
  res.json(Object.assign({ ok: true }, viktoriinJson(req, v)));
});

// Mustandi salvestamine. versioon kaitseb kahe akna üksteise üle kirjutamise eest.
router.put('/viktoriinid/:id', koostaja, async (req, res) => {
  const v = await leiaViktoriin(req, res, true); if (!v) return;
  const b = req.body || {};
  if (int(b.versioon) !== v.versioon) return viga(res, 409, 'Seda viktoriini muudeti vahepeal teises aknas. Lae leht uuesti.', { konflikt: true });
  if (!Array.isArray(b.kysimused)) return viga(res, 400, 'Küsimused puuduvad');
  if (b.kysimused.length > MAX_KYSIMUSI) return viga(res, 400, `Kuni ${MAX_KYSIMUSI} küsimust`);
  const kysimused = b.kysimused.map(puhastaKysimus);
  const nimi = tekst(b.nimi, 120) || 'Nimeta viktoriin';
  const r = await pool.query(`UPDATE vk_viktoriinid SET nimi=$1, kysimused=$2, versioon=versioon+1, muudetud=NOW()
    WHERE id=$3 AND versioon=$4 RETURNING *`, [nimi, JSON.stringify(kysimused), v.id, v.versioon]);
  if (!r.rowCount) return viga(res, 409, 'Seda viktoriini muudeti vahepeal teises aknas. Lae leht uuesti.', { konflikt: true });
  res.json(Object.assign({ ok: true }, viktoriinJson(req, r.rows[0])));
});

router.post('/viktoriinid/:id/kopeeri', koostaja, async (req, res) => {
  const v = await leiaViktoriin(req, res, false); if (!v) return;
  const nimi = (v.naidis ? v.nimi.replace(/^Näidisviktoriin:\s*/, '') : v.nimi + ' (koopia)').slice(0, 120);
  const r = await pool.query('INSERT INTO vk_viktoriinid (nimi, omanik_worker_id, kysimused) VALUES ($1,$2,$3) RETURNING id',
    [nimi, req.vk.workerId, JSON.stringify(v.kysimused)]);
  res.json({ ok: true, id: r.rows[0].id });
});

// "Kustuta" peidab viktoriini (andmed ja mängude tulemused jäävad andmebaasi alles)
router.delete('/viktoriinid/:id', koostaja, async (req, res) => {
  const v = await leiaViktoriin(req, res, true); if (!v) return;
  await pool.query('UPDATE vk_viktoriinid SET kustutatud=NOW() WHERE id=$1', [v.id]);
  res.json({ ok: true });
});

router.post('/viktoriinid/:id/pilt', koostaja, upload.single('pilt'), async (req, res) => {
  const v = await leiaViktoriin(req, res, true); if (!v) return;
  if (!pilvOlemas()) return viga(res, 400, 'Piltide üleslaadimine pole seadistatud');
  if (!req.file) return viga(res, 400, 'Pilt puudub');
  cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
  const tulemus = await new Promise((resolve, reject) => {
    const s = cloudinary.uploader.upload_stream({ folder: 'royal-paigaldus/viktoriin', resource_type: 'image', quality: 'auto',
      public_id: crypto.randomBytes(12).toString('hex'), transformation: [{ width: 1600, height: 1600, crop: 'limit' }] },
      (err, r) => err ? reject(err) : resolve(r));
    s.end(req.file.buffer);
  });
  res.json({ ok: true, url: tulemus.secure_url });
});

// Mängude ajalugu ja tulemused
router.get('/viktoriinid/:id/mangud', koostaja, async (req, res) => {
  const v = await leiaViktoriin(req, res, false); if (!v) return;
  const r = await pool.query(`
    SELECT m.id, m.olek, m.loodud, m.lopetatud, m.ajaboonus, jsonb_array_length(m.kysimused) AS kysimusi,
      (SELECT COUNT(*)::int FROM vk_mangijad p WHERE p.mang_id=m.id AND NOT p.eemaldatud) AS mangijaid
    FROM vk_mangud m WHERE m.viktoriin_id=$1 AND ($2::boolean OR m.omanik_worker_id=$3) ORDER BY m.loodud DESC LIMIT 50`,
    [v.id, req.vk.admin, req.vk.workerId]);
  res.json({ ok: true, mangud: r.rows });
});

router.get('/mangud/:id/tulemused', koostaja, async (req, res) => {
  const M = await juhiMang(req, res); if (!M) return;
  res.json({ ok: true, nimi: M.nimi, loodud: M.loodud, olek: M.olek, ajaboonus: M.ajaboonus, edetabel: edetabel(M),
    kysimused: M.kysimused.map((k, i) => {
      const vs = aktiivsedVastused(M, i);
      return { tekst: k.tekst, vastused: k.vastused, oige: k.oige, jaotus: jaotus(M, i), vastanuid: vs.length, oigeid: vs.filter(x => x.oige).length };
    }) });
});

// ── VALDKONNAD (küsimuste kategooriad: nimi + värv) ──
const VARVID = ['#2563EB', '#17915A', '#D63B2F', '#E59A16', '#7C3AED', '#0891B2', '#DB2777', '#65A30D', '#92400E', '#475569'];
const onVarv = v => /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
router.get('/kategooriad', koostaja, async (req, res) => {
  const r = await pool.query('SELECT id, nimi, varv FROM vk_kategooriad WHERE kustutatud IS NULL ORDER BY lower(nimi)');
  res.json({ ok: true, kategooriad: r.rows, varvid: VARVID });
});
router.post('/kategooriad', koostaja, async (req, res) => {
  const nimi = tekst((req.body || {}).nimi, 40);
  if (!nimi) return viga(res, 400, 'Sisesta valdkonna nimi');
  const olemas = await pool.query('SELECT id, nimi, varv FROM vk_kategooriad WHERE kustutatud IS NULL AND lower(nimi)=lower($1)', [nimi]);
  if (olemas.rowCount) return res.json(Object.assign({ ok: true, olemas: true }, olemas.rows[0]));
  const varv = onVarv(req.body.varv) ? req.body.varv : VARVID[0];
  const r = await pool.query('INSERT INTO vk_kategooriad (nimi, varv) VALUES ($1,$2) RETURNING id, nimi, varv', [nimi, varv]);
  res.json(Object.assign({ ok: true }, r.rows[0]));
});
router.put('/kategooriad/:id', koostaja, async (req, res) => {
  const kid = id(req.params.id), b = req.body || {};
  const nimi = tekst(b.nimi, 40);
  if (!kid || !nimi || !onVarv(b.varv)) return viga(res, 400, 'Vigane valdkond');
  const r = await pool.query('UPDATE vk_kategooriad SET nimi=$1, varv=$2 WHERE id=$3 AND kustutatud IS NULL RETURNING id, nimi, varv', [nimi, b.varv, kid]);
  if (!r.rowCount) return viga(res, 404, 'Valdkonda ei leitud');
  res.json(Object.assign({ ok: true }, r.rows[0]));
});
// Kustutamine peidab valdkonna; küsimused jäävad alles (valdkonnata)
router.delete('/kategooriad/:id', koostaja, async (req, res) => {
  await pool.query('UPDATE vk_kategooriad SET kustutatud=NOW() WHERE id=$1', [id(req.params.id)]);
  res.json({ ok: true });
});
// Mängu avamisel kopeeritakse valdkonna nimi ja värv küsimuse juurde (hilisem ümbernimetamine käivat mängu ei muuda)
async function lisaValdkonnad(kysimused) {
  const r = await pool.query('SELECT id, nimi, varv FROM vk_kategooriad WHERE kustutatud IS NULL');
  const m = new Map(r.rows.map(x => [x.id, { nimi: x.nimi, varv: x.varv }]));
  return kysimused.map(k => Object.assign({}, k, { kat: (k.kategooria && m.get(k.kategooria)) || null }));
}

// Admin: millised töötajad saavad viktoriine koostada ja mängida
router.get('/admin/lubatud', noudaAdmin, async (req, res) => {
  const r = await pool.query(`SELECT w.id, w.nimi, EXISTS(SELECT 1 FROM vk_lubatud l WHERE l.worker_id=w.id) AS lubatud
    FROM workers w WHERE w.aktiivne=true ORDER BY w.nimi`);
  res.json({ ok: true, tootajad: r.rows });
});
router.post('/admin/lubatud/:workerId', noudaAdmin, async (req, res) => {
  const wid = id(req.params.workerId);
  if (!wid) return viga(res, 400, 'Vigane töötaja');
  if ((req.body || {}).lubatud) await pool.query('INSERT INTO vk_lubatud (worker_id) VALUES ($1) ON CONFLICT DO NOTHING', [wid]);
  else await pool.query('DELETE FROM vk_lubatud WHERE worker_id=$1', [wid]);
  res.json({ ok: true });
});

// ══════════════════════════════════════════════════════════════════════════
//  MÄNGUMOOTOR (mälus + andmebaasis)
// ══════════════════════════════════════════════════════════════════════════
const mangud = new Map();        // mang_id -> M
const laadimised = new Map();    // mang_id -> Promise (et sama mängu ei laetaks kaks korda korraga)

async function laeMang(mid) {
  if (mangud.has(mid)) return mangud.get(mid);
  if (laadimised.has(mid)) return laadimised.get(mid);
  const p = (async () => {
    const r = await pool.query('SELECT * FROM vk_mangud WHERE id=$1', [mid]);
    if (!r.rowCount) return null;
    const g = r.rows[0];
    const M = {
      id: g.id, viktoriin_id: g.viktoriin_id, nimi: g.nimi, omanik_worker_id: g.omanik_worker_id, pin: g.pin,
      ekraani_voti: g.ekraani_voti, kysimused: g.kysimused, ajaboonus: g.ajaboonus, olek: g.olek, nr: g.nr,
      algus: g.algus ? new Date(g.algus).getTime() : null, tahtaeg: g.tahtaeg ? new Date(g.tahtaeg).getTime() : null,
      loodud: g.loodud, v: 1, mangijad: new Map(), tokenid: new Map(), vastused: new Map(), ootajad: new Set(),
      taimer: null, jada: Promise.resolve(), puudutatud: Date.now()
    };
    const p2 = await pool.query('SELECT id, token, nimi, eemaldatud FROM vk_mangijad WHERE mang_id=$1 ORDER BY id', [mid]);
    for (const x of p2.rows) {
      const P = { id: x.id, token: x.token, nimi: x.nimi, eemaldatud: x.eemaldatud, punktid: 0 };
      M.mangijad.set(P.id, P); M.tokenid.set(P.token, P);
    }
    const v2 = await pool.query('SELECT mangija_id, nr, valik, oige, punktid, aeg_ms FROM vk_vastused WHERE mang_id=$1', [mid]);
    for (const x of v2.rows) {
      if (!M.vastused.has(x.nr)) M.vastused.set(x.nr, new Map());
      M.vastused.get(x.nr).set(x.mangija_id, { valik: x.valik, oige: x.oige, punktid: x.punktid, aeg_ms: x.aeg_ms });
      const P = M.mangijad.get(x.mangija_id); if (P) P.punktid += x.punktid;
    }
    mangud.set(mid, M);
    planeeriTaimer(M);
    return M;
  })();
  laadimised.set(mid, p);
  try { return await p; } finally { laadimised.delete(mid); }
}
// Mälust vabastamine: lõppenud või ammu puutumata mängud (andmed jäävad andmebaasi)
setInterval(() => {
  const nyyd = Date.now();
  for (const [mid, M] of mangud) {
    if (M.ootajad.size) continue;
    if ((M.olek === 'lopp' && nyyd - M.puudutatud > 30 * 60000) || nyyd - M.puudutatud > 6 * 3600000) {
      if (M.taimer) clearTimeout(M.taimer);
      mangud.delete(mid);
    }
  }
}, 10 * 60000).unref();

// Andmebaasi kirjutused järjestikku (sama mängu olekumuutused ei tohi vales järjekorras kohale jõuda)
function salvestaOlek(M) {
  const andmed = [M.olek, M.nr, M.algus ? new Date(M.algus) : null, M.tahtaeg ? new Date(M.tahtaeg) : null, M.ajaboonus, M.id];
  M.jada = M.jada.then(() => pool.query(`UPDATE vk_mangud SET olek=$1::varchar, nr=$2, algus=$3, tahtaeg=$4, ajaboonus=$5,
      lopetatud=CASE WHEN $1::varchar='lopp' THEN COALESCE(lopetatud, NOW()) ELSE lopetatud END WHERE id=$6`, andmed))
    .catch(e => console.error('Viktoriin: oleku salvestus ebaõnnestus', M.id, e.message));
  return M.jada;
}
// Olek muutus -> versioon üles, ootavad päringud saavad kohe vastuse
function muutus(M) {
  M.v++;
  M.puudutatud = Date.now();
  const ootajad = [...M.ootajad];
  M.ootajad.clear();
  for (const f of ootajad) { try { f(); } catch (e) { console.error('Viktoriin: ootaja viga', e.message); } }
}
function planeeriTaimer(M) {
  if (M.taimer) { clearTimeout(M.taimer); M.taimer = null; }
  if (M.olek !== 'kysimus' || !M.tahtaeg) return;
  const ms = Math.max(0, M.tahtaeg - Date.now()) + 20;
  M.taimer = setTimeout(() => { M.taimer = null; sulgeKysimus(M); }, ms);
}

const aktiivsed = M => [...M.mangijad.values()].filter(P => !P.eemaldatud);
function aktiivsedVastused(M, nr) {
  const vs = M.vastused.get(nr);
  if (!vs) return [];
  const out = [];
  for (const [pid, x] of vs) { const P = M.mangijad.get(pid); if (P && !P.eemaldatud) out.push(x); }
  return out;
}
function jaotus(M, nr) {
  const k = M.kysimused[nr];
  const j = k.vastused.map(() => 0);
  for (const x of aktiivsedVastused(M, nr)) if (j[x.valik] !== undefined) j[x.valik]++;
  return j;
}
// Punktid, mida tohib praegu näidata: küsimuse ajal ja enne vastuste näitamist ei loeta käesoleva küsimuse punkte (muidu reedaks see õige vastuse)
function nahtavadPunktid(M, P) {
  if (M.olek !== 'kysimus' && M.olek !== 'suletud') return P.punktid;
  const x = M.vastused.get(M.nr) && M.vastused.get(M.nr).get(P.id);
  return P.punktid - (x ? x.punktid : 0);
}
// Edetabel: võrdsete punktidega mängijad jagavad sama kohta (1, 1, 3, ...)
function edetabel(M) {
  const read = aktiivsed(M).map(P => ({ id: P.id, nimi: P.nimi, punktid: nahtavadPunktid(M, P) }))
    .sort((a, b) => b.punktid - a.punktid || a.nimi.localeCompare(b.nimi, 'et'));
  let koht = 0, eelmine = null;
  read.forEach((r, i) => { if (r.punktid !== eelmine) { koht = i + 1; eelmine = r.punktid; } r.koht = koht; });
  return read;
}
function arvutaPunktid(M, k, oige, vastuseAeg) {
  if (!oige) return 0;
  let p = OIGE_PUNKTID;
  if (M.ajaboonus) {
    const kogu = k.aeg * 1000;
    const alles = Math.max(0, Math.min(kogu, M.tahtaeg - vastuseAeg));
    p += Math.round(MAX_AJABOONUS * alles / kogu);
  }
  return p;
}

// ── OLEKUMUUTUSED ──
function avaKysimus(M, nr) {
  const k = M.kysimused[nr];
  M.olek = 'kysimus'; M.nr = nr;
  M.algus = Date.now() + EELAEG_MS;
  M.tahtaeg = M.algus + k.aeg * 1000;
  planeeriTaimer(M);
  salvestaOlek(M);
  muutus(M);
}
// Vastamine lõpeb (kõik vastasid, aeg sai otsa või juht lõpetas). Õiget vastust veel EI näidata —
// selle avab mängujuht nupuga "Näita vastuseid" (olek 'suletud' -> 'tulemus').
function sulgeKysimus(M) {
  if (M.olek !== 'kysimus') return;
  M.olek = 'suletud';
  // Kui juht lõpetas vastamise enne aega, loeb see hetk tähtajaks (hilisemaid vastuseid vastu ei võeta)
  if (Date.now() < M.tahtaeg) M.tahtaeg = Date.now();
  if (M.taimer) { clearTimeout(M.taimer); M.taimer = null; }
  salvestaOlek(M);
  muutus(M);
}
function kontrolliKoikVastasid(M) {
  if (M.olek !== 'kysimus') return;
  const ak = aktiivsed(M);
  if (ak.length && aktiivsedVastused(M, M.nr).length >= ak.length) sulgeKysimus(M);
}

// ── OLEKU VAATED (iga vaataja saab ainult seda, mida tohib) ──
function yldOlek(M) {
  const o = { ok: true, v: M.v, nyyd: Date.now(), olek: M.olek, nr: M.nr, kokku: M.kysimused.length, nimi: M.nimi,
    ajaboonus: M.ajaboonus, mangijaid: aktiivsed(M).length };
  if (M.nr >= 0 && M.olek !== 'ootel') {
    const k = M.kysimused[M.nr];
    o.kysimus = { tekst: k.tekst, tyyp: k.tyyp, vastused: k.vastused, pilt: k.pilt || '', aeg: k.aeg, kat: k.kat || null };
    // Valdkonna seis: mitmes selle valdkonna küsimus see on ja mitu on kokku (nt Geograafia 3 / 8)
    if (k.kat) {
      const sama = x => x.kat && x.kat.nimi === k.kat.nimi && x.kat.varv === k.kat.varv;
      o.kysimus.kat = Object.assign({}, k.kat, { nr: M.kysimused.slice(0, M.nr + 1).filter(sama).length, kokku: M.kysimused.filter(sama).length });
    }
    o.algus = M.algus; o.tahtaeg = M.tahtaeg;
    o.vastanuid = aktiivsedVastused(M, M.nr).length;
    if (M.olek === 'tulemus' || M.olek === 'edetabel') { o.kysimus.oige = k.oige; o.jaotus = jaotus(M, M.nr); }
  }
  return o;
}
// "Kes mida vastas": iga variandi all vastanute nimed (kiireim ees) + need, kes ei vastanud
function kesMida(M, nr) {
  const k = M.kysimused[nr];
  const valikud = k.vastused.map(() => []);
  const ei = [];
  for (const P of aktiivsed(M)) {
    const x = M.vastused.get(nr) && M.vastused.get(nr).get(P.id);
    if (x && valikud[x.valik]) valikud[x.valik].push({ nimi: P.nimi, s: Math.round(x.aeg_ms / 100) / 10 });
    else ei.push(P.nimi);
  }
  valikud.forEach(l => l.sort((a, b) => a.s - b.s));
  return { valikud, ei_vastanud: ei.sort((a, b) => a.localeCompare(b, 'et')) };
}
function ekraaniOlek(M, req) {
  const o = yldOlek(M);
  if (M.olek === 'ootel' || M.olek === 'kysimus') {
    o.pin = M.pin; o.liitumislink = avalikUrl(req) + '/v/' + M.pin; o.liitumisaadress = avalikUrl(req).replace(/^https?:\/\//, '') + '/v';
  }
  if (M.olek === 'ootel') o.nimed = aktiivsed(M).map(P => P.nimi);
  // Pärast vastamist näeb suur ekraan alati, kes mida vastas (nimed tulpades, kiireim üleval)
  if (M.olek === 'tulemus') o.kes_mida = kesMida(M, M.nr);
  if (M.olek === 'tulemus' || M.olek === 'edetabel' || M.olek === 'lopp') o.edetabel = edetabel(M).slice(0, 10).map(({ koht, nimi, punktid }) => ({ koht, nimi, punktid }));
  return o;
}
function juhiOlek(M, req) {
  const o = ekraaniOlek(M, req);
  o.mang_id = M.id; o.viktoriin_id = M.viktoriin_id;
  o.pin = M.pin; o.liitumislink = avalikUrl(req) + '/v/' + M.pin;
  o.ekraan = '/viktoriin/ekraan/' + M.ekraani_voti;
  o.mangijad = aktiivsed(M).map(P => {
    const x = M.nr >= 0 && M.vastused.get(M.nr) && M.vastused.get(M.nr).get(P.id);
    return { id: P.id, nimi: P.nimi, punktid: nahtavadPunktid(M, P), vastas: !!x };
  });
  if (M.olek !== 'ootel' && M.nr >= 0) {
    o.kysimus.oige = M.kysimused[M.nr].oige;            // juht näeb õiget vastust oma ekraanil (projektor mitte)
    o.jaotus_live = jaotus(M, M.nr);
  }
  o.edetabel = edetabel(M);
  if (M.olek === 'suletud' || M.olek === 'tulemus' || M.olek === 'edetabel') o.kes_mida = kesMida(M, M.nr);   // juht näeb alati
  return o;
}
function mangijaOlek(M, P) {
  const o = yldOlek(M);
  delete o.mangijaid;
  o.mina = { nimi: P.nimi, eemaldatud: P.eemaldatud };
  if (P.eemaldatud) return o;
  const tabel = edetabel(M);
  const minu = tabel.find(r => r.id === P.id);
  o.mina.punktid = minu ? minu.punktid : 0;
  o.mina.koht = minu ? minu.koht : null;
  o.mina.mangijaid = tabel.length;
  if (M.nr >= 0 && M.olek !== 'ootel') {
    const x = M.vastused.get(M.nr) && M.vastused.get(M.nr).get(P.id);
    o.mina.vastus = x ? x.valik : null;
    // õigsus ja saadud punktid alles pärast seda, kui juht näitas vastuseid (mitte 'kysimus' ega 'suletud' ajal)
    if (M.olek === 'tulemus' || M.olek === 'edetabel' || M.olek === 'lopp') { o.mina.oige = x ? x.oige : false; o.mina.said = x ? x.punktid : 0; }
  }
  // Pingerida telefonis (kui juht vajutas "Näita pingerida"): esikümme + mängija ise, kui ta pole esikümnes
  if (M.olek === 'edetabel') {
    const r = tabel.filter((x, i) => i < 10 || x.id === P.id);
    o.pingerida = r.map(x => ({ koht: x.koht, nimi: x.nimi, punktid: x.punktid, mina: x.id === P.id }));
  }
  if (M.olek === 'lopp') o.top3 = tabel.filter(r => r.koht <= 3).map(({ koht, nimi, punktid }) => ({ koht, nimi, punktid }));
  return o;
}

// Pikk päring: vastame kohe, kui klient on vanema versiooniga, muidu ootame muutust (max 25 s)
function pikkPaering(req, res, M, koosta) {
  const kliendiV = int(req.query.v);
  res.set('Cache-Control', 'no-store');
  if (kliendiV === null || kliendiV !== M.v) return res.json(koosta());
  let tehtud = false;
  const valmis = () => {
    if (tehtud) return; tehtud = true;
    clearTimeout(t); M.ootajad.delete(valmis);
    try { res.json(koosta()); } catch (e) { console.error('Viktoriin: oleku vastus', e.message); }
  };
  const t = setTimeout(valmis, OOTE_MS);
  M.ootajad.add(valmis);
  req.on('close', () => { if (!tehtud) { tehtud = true; clearTimeout(t); M.ootajad.delete(valmis); } });
}

// ══════════════════════════════════════════════════════════════════════════
//  MÄNGUJUHT
// ══════════════════════════════════════════════════════════════════════════
async function juhiMang(req, res) {
  const mid = id(req.params.id);
  const M = mid ? await laeMang(mid) : null;
  if (!M) { viga(res, 404, 'Mängu ei leitud'); return null; }
  if (!req.vk.admin && M.omanik_worker_id !== req.vk.workerId) { viga(res, 403, 'See pole sinu mäng'); return null; }
  return M;
}

// "Alusta mängu": lukustab küsimused, loob PIN-i ja projektori lingi
router.post('/viktoriinid/:id/alusta', koostaja, async (req, res) => {
  const v = await leiaViktoriin(req, res, false); if (!v) return;
  const kysimused = await lisaValdkonnad(v.kysimused.map(puhastaKysimus));
  const vead = puudused(kysimused);
  if (vead.length) return viga(res, 400, 'Viktoriin pole veel valmis', { probleemid: vead });
  // Ajaboonus on Ralfi soovil vaikimisi SEES (ooteruumis saab välja lülitada); välja ainult siis, kui päring ütleb ajaboonus:false
  const ajaboonus = (req.body || {}).ajaboonus !== false;
  await pool.query(`UPDATE vk_mangud SET olek='lopp', lopetatud=NOW() WHERE olek <> 'lopp' AND loodud < NOW() - INTERVAL '${MANG_KEHTIB_H} hours'`);
  for (let katse = 0; katse < 15; katse++) {
    const pin = String(crypto.randomInt(100000, 1000000));
    try {
      const r = await pool.query(`INSERT INTO vk_mangud (viktoriin_id, nimi, omanik_worker_id, pin, ekraani_voti, kysimused, ajaboonus)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [v.id, v.nimi, req.vk.workerId, pin, crypto.randomBytes(16).toString('hex'), JSON.stringify(kysimused), ajaboonus]);
      return res.json({ ok: true, mang_id: r.rows[0].id, pin });
    } catch (e) {
      if (e.code !== '23505') throw e;   // PIN juba kasutusel aktiivses mängus -> proovi uut
    }
  }
  viga(res, 503, 'Vaba PIN-i ei leitud, proovi uuesti');
});

router.get('/juht/:id/olek', koostaja, async (req, res) => {
  const M = await juhiMang(req, res); if (!M) return;
  pikkPaering(req, res, M, () => juhiOlek(M, req));
});

// Juhi tegevused. "nr" = küsimus, mida juht oma ekraanil nägi — topeltklõps ei hüppa üle küsimuse.
router.post('/juht/:id/tegevus', koostaja, async (req, res) => {
  const M = await juhiMang(req, res); if (!M) return;
  const b = req.body || {};
  const t = String(b.tegevus || '');
  if (M.olek === 'lopp') return viga(res, 409, 'Mäng on juba lõppenud');
  if (t !== 'lopeta' && int(b.nr) !== M.nr) return viga(res, 409, 'Mängu olek muutus vahepeal', { olek: M.olek, nr: M.nr });

  if (t === 'ajaboonus') {
    if (M.olek !== 'ootel') return viga(res, 409, 'Ajaboonust saab muuta ainult enne mängu algust');
    M.ajaboonus = !!b.sees; salvestaOlek(M); muutus(M);
  } else if (t === 'jargmine') {
    // ooteruumist esimese küsimuse juurde või edetabelist järgmise küsimuse juurde
    if (!(M.olek === 'ootel' || M.olek === 'edetabel' || M.olek === 'tulemus')) return viga(res, 409, 'Praegu ei saa järgmist küsimust avada');
    if (M.olek === 'ootel' && !aktiivsed(M).length) return viga(res, 409, 'Ükski mängija pole veel liitunud');
    const jargmine = M.nr + 1;
    if (jargmine >= M.kysimused.length) return viga(res, 409, 'Rohkem küsimusi pole — vali „Lõpptulemused“');
    avaKysimus(M, jargmine);
  } else if (t === 'lopeta_aeg') {
    if (M.olek !== 'kysimus') return viga(res, 409, 'Küsimus pole avatud');
    sulgeKysimus(M);
  } else if (t === 'vastused') {
    if (M.olek !== 'suletud') return viga(res, 409, 'Vastuseid saab näidata pärast vastamise lõppu');
    M.olek = 'tulemus'; salvestaOlek(M); muutus(M);
  } else if (t === 'edetabel') {
    if (M.olek !== 'tulemus') return viga(res, 409, 'Pingerida saab näidata pärast vastuste näitamist');
    M.olek = 'edetabel'; salvestaOlek(M); muutus(M);
  } else if (t === 'lopeta') {
    if (M.olek === 'kysimus') sulgeKysimus(M);
    M.olek = 'lopp'; if (M.taimer) { clearTimeout(M.taimer); M.taimer = null; }
    salvestaOlek(M); muutus(M);
  } else {
    return viga(res, 400, 'Tundmatu tegevus');
  }
  await M.jada;
  res.json(juhiOlek(M, req));
});

// Ooteruumis: kas viktoriini mustandit on pärast mängu avamist muudetud? (Küsimused lukustuvad mängu avamisel.)
async function mustandiInfo(M) {
  if (!M.viktoriin_id) return null;
  const r = await pool.query('SELECT kysimused FROM vk_viktoriinid WHERE id=$1 AND kustutatud IS NULL', [M.viktoriin_id]);
  if (!r.rowCount) return null;
  const uued = await lisaValdkonnad(r.rows[0].kysimused.map(puhastaKysimus));
  const kuju = l => JSON.stringify(l.map(k => [k.tyyp, k.tekst, k.vastused, k.oige, k.aeg, k.pilt, k.kat ? k.kat.nimi + k.kat.varv : '']));
  return { uued, erineb: kuju(uued) !== kuju(M.kysimused), kysimusi: uued.length, probleemid: puudused(uued) };
}
router.get('/juht/:id/mustand', koostaja, async (req, res) => {
  const M = await juhiMang(req, res); if (!M) return;
  const info = M.olek === 'ootel' ? await mustandiInfo(M) : null;
  res.json({ ok: true, erineb: !!(info && info.erineb), kysimusi: info ? info.kysimusi : null, mangus: M.kysimused.length, probleemid: info ? info.probleemid : [] });
});
// "Võta uued küsimused": ainult ooteruumis, enne esimest küsimust (keegi pole veel vastanud)
router.post('/juht/:id/uuenda-kysimused', koostaja, async (req, res) => {
  const M = await juhiMang(req, res); if (!M) return;
  if (M.olek !== 'ootel') return viga(res, 409, 'Küsimusi saab uuendada ainult ooteruumis, enne esimest küsimust');
  const info = await mustandiInfo(M);
  if (!info) return viga(res, 404, 'Viktoriini ei leitud');
  if (info.probleemid.length) return viga(res, 400, 'Viktoriinis on puudusi', { probleemid: info.probleemid });
  if (M.olek !== 'ootel') return viga(res, 409, 'Mäng juba algas');
  await pool.query('UPDATE vk_mangud SET kysimused=$1 WHERE id=$2', [JSON.stringify(info.uued), M.id]);
  M.kysimused = info.uued;
  muutus(M);
  res.json(juhiOlek(M, req));
});

// Sobimatu hüüdnime eemaldamine (mängija telefon näeb „Mängujuht eemaldas sind“; uue nimega saab uuesti liituda)
router.post('/juht/:id/eemalda/:mangija', koostaja, async (req, res) => {
  const M = await juhiMang(req, res); if (!M) return;
  const P = M.mangijad.get(id(req.params.mangija));
  if (!P) return viga(res, 404, 'Mängijat ei leitud');
  if (!P.eemaldatud) {
    await pool.query('UPDATE vk_mangijad SET eemaldatud=true WHERE id=$1', [P.id]);
    P.eemaldatud = true;
    muutus(M);
    kontrolliKoikVastasid(M);
  }
  res.json({ ok: true });
});

// ══════════════════════════════════════════════════════════════════════════
//  PROJEKTOR (salajase lingiga, ilma sisselogimiseta — näitab ainult seda, mis on niikuinii suurel ekraanil)
// ══════════════════════════════════════════════════════════════════════════
router.get('/ekraan/:voti/olek', async (req, res) => {
  const voti = String(req.params.voti || '');
  if (!/^[a-f0-9]{32}$/.test(voti)) return viga(res, 404, 'Mängu ei leitud');
  const r = await pool.query('SELECT id FROM vk_mangud WHERE ekraani_voti=$1', [voti]);
  const M = r.rowCount ? await laeMang(r.rows[0].id) : null;
  if (!M) return viga(res, 404, 'Mängu ei leitud');
  pikkPaering(req, res, M, () => ekraaniOlek(M, req));
});

// ══════════════════════════════════════════════════════════════════════════
//  MÄNGIJA (avalik, ilma kontota)
// ══════════════════════════════════════════════════════════════════════════
// PIN-i äraarvamise piirang: liiga palju valesid PIN-e ühelt IP-lt -> paus. (Ühes ruumis on palju inimesi sama
// WiFi/IP taga, seepärast piir on helde; ainult VALED katsed loevad.)
const valedPinid = new Map();   // ip -> [ajatemplid]
function pinLukus(req) {
  const ip = kliendiIp(req), nyyd = Date.now();
  const l = (valedPinid.get(ip) || []).filter(t => nyyd - t < PIN_AKEN_MS);
  valedPinid.set(ip, l);
  if (l.length < PIN_KATSEID) return 0;
  return Math.ceil((PIN_AKEN_MS - (nyyd - l[0])) / 60000);
}
function margiValePin(req) {
  const ip = kliendiIp(req);
  const l = valedPinid.get(ip) || [];
  l.push(Date.now()); valedPinid.set(ip, l);
}
setInterval(() => {
  const nyyd = Date.now();
  for (const [ip, l] of valedPinid) if (!l.some(t => nyyd - t < PIN_AKEN_MS)) valedPinid.delete(ip);
}, 15 * 60000).unref();

async function leiaPin(req, res) {
  const lukus = pinLukus(req);
  if (lukus) { viga(res, 429, `Liiga palju valesid PIN-e. Proovi uuesti ${lukus} min pärast.`, { lukus: true }); return null; }
  const pin = String((req.body && req.body.pin) || req.params.pin || '').replace(/\D/g, '');
  let M = null;
  if (/^\d{6}$/.test(pin)) {
    const r = await pool.query(`SELECT id FROM vk_mangud WHERE pin=$1 AND olek <> 'lopp' AND loodud > NOW() - INTERVAL '${MANG_KEHTIB_H} hours'`, [pin]);
    if (r.rowCount) M = await laeMang(r.rows[0].id);
  }
  if (!M || M.olek === 'lopp') {
    margiValePin(req);
    viga(res, 404, 'Sellise PIN-iga mängu ei leitud. Kontrolli numbrit suurelt ekraanilt.', { vale_pin: true });
    return null;
  }
  return M;
}

router.get('/pin/:pin', async (req, res) => {
  const M = await leiaPin(req, res); if (!M) return;
  res.json({ ok: true, nimi: M.nimi, olek: M.olek });
});

router.post('/liitu', async (req, res) => {
  const b = req.body || {};
  // Sama telefon (salvestatud võti) -> sama mängija, uut ei teki
  const vanaToken = String(b.token || '');
  if (/^[a-f0-9]{64}$/.test(vanaToken)) {
    const r = await pool.query('SELECT mang_id FROM vk_mangijad WHERE token=$1', [vanaToken]);
    if (r.rowCount) {
      const M0 = await laeMang(r.rows[0].mang_id);
      const P0 = M0 && M0.tokenid.get(vanaToken);
      if (M0 && P0 && !P0.eemaldatud && M0.olek !== 'lopp' && String(b.pin || '') === M0.pin) {
        return res.json({ ok: true, token: vanaToken, nimi: P0.nimi, taastatud: true });
      }
    }
  }
  const M = await leiaPin(req, res); if (!M) return;
  const nimi = tekst(b.nimi, 20);
  if (!nimi) return viga(res, 400, 'Vali hüüdnimi');
  if ([...M.mangijad.values()].some(P => P.nimi.toLocaleLowerCase('et') === nimi.toLocaleLowerCase('et'))) {
    return viga(res, 409, 'See hüüdnimi on juba võetud — vali teine', { nimi_voetud: true });
  }
  if (aktiivsed(M).length >= MAX_MANGIJAID) return viga(res, 409, 'Mäng on täis');
  const token = crypto.randomBytes(32).toString('hex');
  const r = await pool.query('INSERT INTO vk_mangijad (mang_id, token, nimi) VALUES ($1,$2,$3) RETURNING id', [M.id, token, nimi]);
  const P = { id: r.rows[0].id, token, nimi, eemaldatud: false, punktid: 0 };
  M.mangijad.set(P.id, P); M.tokenid.set(token, P);
  muutus(M);
  res.json({ ok: true, token, nimi });
});

async function mangija(req, res) {
  const tok = String(req.headers['x-vk-mangija'] || '');
  if (!/^[a-f0-9]{64}$/.test(tok)) { viga(res, 401, 'Liitu mänguga uuesti', { aegunud: true }); return null; }
  const r = await pool.query('SELECT mang_id FROM vk_mangijad WHERE token=$1', [tok]);
  const M = r.rowCount ? await laeMang(r.rows[0].mang_id) : null;
  const P = M && M.tokenid.get(tok);
  if (!M || !P) { viga(res, 401, 'Liitu mänguga uuesti', { aegunud: true }); return null; }
  return { M, P };
}

router.get('/mina/olek', async (req, res) => {
  const s = await mangija(req, res); if (!s) return;
  pikkPaering(req, res, s.M, () => mangijaOlek(s.M, s.P));
});

router.post('/mina/vasta', async (req, res) => {
  const s = await mangija(req, res); if (!s) return;
  const { M, P } = s;
  const saabus = Date.now();
  const nr = int((req.body || {}).nr), valik = int((req.body || {}).valik);
  if (P.eemaldatud) return viga(res, 403, 'Mängujuht eemaldas sind mängust');
  // Sama vastus uuesti (topeltvajutus, korduv päring pärast ühenduse katkemist) -> sama tulemus, lisapunkte ei anna
  const olemas = nr !== null && M.vastused.get(nr) && M.vastused.get(nr).get(P.id);
  if (olemas) return res.json({ ok: true, juba: true, valik: olemas.valik });
  if (M.olek !== 'kysimus' || nr !== M.nr) return viga(res, 409, 'Vastamise aeg on läbi', { hilja: true });
  if (saabus < M.algus) return viga(res, 409, 'Vastamine pole veel alanud', { vara: true });
  if (saabus > M.tahtaeg) return viga(res, 409, 'Vastamise aeg on läbi', { hilja: true });
  const k = M.kysimused[nr];
  if (valik === null || valik < 0 || valik >= k.vastused.length) return viga(res, 400, 'Vigane vastus');
  const oige = valik === k.oige;
  const x = { valik, oige, punktid: arvutaPunktid(M, k, oige, saabus), aeg_ms: saabus - M.algus };
  // Mälus kohe "lukku" (enne andmebaasi ootamist), et samaaegne teine päring ei saaks ka vastata
  if (!M.vastused.has(nr)) M.vastused.set(nr, new Map());
  M.vastused.get(nr).set(P.id, x);
  try {
    await pool.query(`INSERT INTO vk_vastused (mang_id, mangija_id, nr, valik, oige, punktid, aeg_ms) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (mangija_id, nr) DO NOTHING`, [M.id, P.id, nr, valik, oige, x.punktid, x.aeg_ms]);
  } catch (e) {
    M.vastused.get(nr).delete(P.id);
    throw e;
  }
  P.punktid += x.punktid;
  muutus(M);
  kontrolliKoikVastasid(M);
  res.json({ ok: true, valik });   // õigsust ei saadeta enne tulemuste avaldamist
});

// ── LEHED ──
const leht = fail => (req, res) => {
  res.set('X-Robots-Tag', 'noindex').set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, '..', 'public', fail));
};

module.exports = router;
Object.assign(module.exports, {
  valmis,
  lehed: { koostaja: leht('viktoriin.html'), juht: leht('viktoriin-juht.html'), ekraan: leht('viktoriin-ekraan.html'), mangija: leht('viktoriin-mang.html') },
  _test: { puhastaKysimus, puudused, edetabel, arvutaPunktid }
});
