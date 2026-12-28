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
const MAX_KYSIMUSI = 200;
const MAX_MANGIJAID = 200;
const OIGE_PUNKTID = 1000, MAX_AJABOONUS = 500;
const OOTE_MS = 25000;             // pika päringu maksimaalne ooteaeg
// Valed PIN-id ühelt IP-lt 10 min jooksul. Ühes ruumis on kõik sama WiFi (= sama IP) taga, seepärast piir on helde;
// 6-kohalist PIN-i (900 000 varianti) ei arva 150 katsega ära.
const PIN_KATSEID = 150, PIN_AKEN_MS = 10 * 60 * 1000;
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
    ALTER TABLE vk_viktoriinid ADD COLUMN IF NOT EXISTS taust TEXT;   -- suure ekraani taustapilt (jääb viktoriini külge meelde)
    ALTER TABLE vk_mangud ADD COLUMN IF NOT EXISTS taust TEXT;
    CREATE TABLE IF NOT EXISTS vk_kategooriad (            -- küsimuste valdkonnad (nimi + värv); igal koostajal oma (omanik_worker_id, vt jaotaValdkonnadOmanikele)
      id SERIAL PRIMARY KEY,
      nimi VARCHAR(40) NOT NULL,
      varv VARCHAR(7) NOT NULL DEFAULT '#2563EB',
      loodud TIMESTAMPTZ DEFAULT NOW(),
      kustutatud TIMESTAMPTZ
    );
  `);
  await jaotaValdkonnadOmanikele();
  // Unustatud (lõpetamata) mängud vabastavad oma PIN-i
  await pool.query(`UPDATE vk_mangud SET olek='lopp', lopetatud=NOW() WHERE olek <> 'lopp' AND loodud < NOW() - INTERVAL '${MANG_KEHTIB_H} hours'`);
  // Näidisviktoriin (lisatakse üks kord)
  const n = await pool.query('SELECT 1 FROM vk_viktoriinid WHERE naidis LIMIT 1');
  if (!n.rowCount) {
    await pool.query('INSERT INTO vk_viktoriinid (nimi, naidis, kysimused) VALUES ($1, true, $2)',
      ['Näidisviktoriin: Eesti', JSON.stringify(NAIDIS)]);
  }
}
// Valdkonnad on igal koostajal oma (omanik_worker_id; NULL = admin). Veerg lisatakse üks kord; siis jagatakse olemasolevad
// valdkonnad selle järgi, kelle viktoriinides neid kasutatakse: ainult töötaja omades -> töötajale; mõlemas -> töötaja saab koopia.
async function jaotaValdkonnadOmanikele() {
  const on = await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_name='vk_kategooriad' AND column_name='omanik_worker_id'`);
  if (on.rowCount) return;
  await pool.query('ALTER TABLE vk_kategooriad ADD COLUMN IF NOT EXISTS omanik_worker_id INTEGER');
  const kat = new Map((await pool.query('SELECT id, nimi, varv FROM vk_kategooriad WHERE kustutatud IS NULL')).rows.map(k => [k.id, k]));
  const vikt = (await pool.query('SELECT id, omanik_worker_id, kysimused FROM vk_viktoriinid WHERE kustutatud IS NULL AND NOT naidis')).rows;
  const kasutajad = new Map();   // valdkonna id -> Set(omanik; null = admin)
  for (const v of vikt) for (const k of (v.kysimused || [])) {
    if (!k || !kat.has(k.kategooria)) continue;
    if (!kasutajad.has(k.kategooria)) kasutajad.set(k.kategooria, new Set());
    kasutajad.get(k.kategooria).add(v.omanik_worker_id || null);
  }
  const koopia = new Map();      // 'katId:worker' -> uus id
  for (const [kid, omanikud] of kasutajad) {
    const tootajad = [...omanikud].filter(Boolean);
    if (!tootajad.length) continue;
    if (!omanikud.has(null) && tootajad.length === 1) {
      await pool.query('UPDATE vk_kategooriad SET omanik_worker_id=$1 WHERE id=$2', [tootajad[0], kid]); continue;
    }
    const k = kat.get(kid);      // kasutusel adminil ja/või mitmel töötajal: iga töötaja saab oma koopia
    const jaab = omanikud.has(null) ? null : tootajad.shift();
    if (jaab) await pool.query('UPDATE vk_kategooriad SET omanik_worker_id=$1 WHERE id=$2', [jaab, kid]);
    for (const w of tootajad) {
      const u = await pool.query('INSERT INTO vk_kategooriad (nimi, varv, omanik_worker_id) VALUES ($1,$2,$3) RETURNING id', [k.nimi, k.varv, w]);
      koopia.set(kid + ':' + w, u.rows[0].id);
    }
  }
  if (koopia.size) for (const v of vikt) {
    if (!v.omanik_worker_id) continue;
    let muutus = false;
    const uued = (v.kysimused || []).map(k => {
      const uusId = k && koopia.get(k.kategooria + ':' + v.omanik_worker_id);
      if (!uusId) return k; muutus = true; return Object.assign({}, k, { kategooria: uusId });
    });
    if (muutus) await pool.query('UPDATE vk_viktoriinid SET kysimused=$1 WHERE id=$2', [JSON.stringify(uued), v.id]);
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

// ── EXCELI IMPORT ─────────────────────────────────────────────────────────
// Loeb .xlsx või .csv faili küsimusteks ja tagastab EELVAATE (ei salvesta midagi). Toimetaja lisab need
// viktoriini alles siis, kui kasutaja vajutab "Lisa". Veerud tuntakse ära päise nime järgi (eesti/inglise),
// päiseta failis eeldatakse järjekorda: küsimus, vastus A, B, C, D, õige, aeg, valdkond.
// Kui failis on mitu lehte ja valdkonna veergu pole, saab lehe nimest valdkond.
const ExcelJS = require('exceljs');
const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const norm = s => String(s == null ? '' : s).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const lihtne = s => norm(s).toLocaleLowerCase('et').replace(/[.:()]/g, '').trim();
function lahtriTekst(c) {
  if (c == null) return '';
  if (c.value && typeof c.value === 'object' && c.value.richText) return c.value.richText.map(t => t.text).join('');
  if (c.value && typeof c.value === 'object' && 'result' in c.value) return String(c.value.result == null ? '' : c.value.result);
  if (c.value instanceof Date) return c.value.toLocaleDateString('et-EE');
  return c.text != null ? String(c.text) : String(c.value == null ? '' : c.value);
}
function loeCsv(tekst) {
  tekst = tekst.replace(/^\uFEFF/, '');
  const esimene = tekst.split(/\r?\n/)[0] || '';
  const eraldaja = [';', '\t', ','].map(e => [e, esimene.split(e).length]).sort((a, b) => b[1] - a[1])[0][0];
  const read = []; let rida = [], v = '', jutum = false;
  for (let i = 0; i < tekst.length; i++) {
    const c = tekst[i];
    if (jutum) { if (c === '"' && tekst[i + 1] === '"') { v += '"'; i++; } else if (c === '"') jutum = false; else v += c; }
    else if (c === '"') jutum = true;
    else if (c === eraldaja) { rida.push(v); v = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && tekst[i + 1] === '\n') i++; rida.push(v); read.push(rida); rida = []; v = ''; }
    else v += c;
  }
  if (v || rida.length) { rida.push(v); read.push(rida); }
  return [{ nimi: '', read }];
}
async function loeExcel(puhver) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(puhver);
  const lehed = [];
  wb.eachSheet(ws => {
    if (ws.state && ws.state !== 'visible') return;
    const read = [];
    ws.eachRow({ includeEmpty: false }, row => {
      const r = [];
      for (let i = 1; i <= Math.max(row.cellCount, 12); i++) r.push(lahtriTekst(row.getCell(i)));
      read.push(r);
    });
    lehed.push({ nimi: ws.name, read });
  });
  return lehed;
}
const MUSTRID = {
  kysimus: /^(küsimus|kysimus|küsimuse tekst|question|q)$|küsimus$/,
  nr: /^(nr|jrk|#|number|no)$/,
  pilt: /^(pilt|pildi aadress|pildi url|image|foto|picture)$/,
  valdkond: /valdkond|kategooria|teema|category|topic|rubriik|^voor$|^voor \d*$|^round$/,
  aeg: /^(aeg|aeg s|aeg sek|sekundid|sek|time|seconds|aeg sekundites)$/,
  oigeVastus: /^(õige vastus|correct answer|õige variant tekstina)$/,
  vale: /^(vale|vale vastus|wrong|wrong answer|incorrect)\s*\d*$/,
  oigeTaht: /^(õige|oige|correct|vastus|õige täht|õige a-d|õige a–d|õige nr|õige vastus a-d|õige vastus a–d|answer|key)$/,
  variant: /^([a-d]|vastus [a-d1-4]|variant [a-d1-4]|[a-d] variant|valik [a-d1-4]|answer [a-d1-4]|option [a-d1-4]|vastusevariant [a-d1-4]|[1-4])$/
};
function onTahtVeerg(read, j) {
  const v = read.map(r => norm(r[j])).filter(Boolean);
  return v.length > 0 && v.filter(x => /^([a-dA-D]|[1-4])$/.test(x)).length >= v.length * 0.7;
}
function oigeIndeks(vaartus, vastused, tekstEnne) {
  const s = norm(vaartus);
  if (!s) return null;
  // "Õige vastus" veerus on tavaliselt variandi TEKST (nt "4" küünalt) — siis otsi esmalt sama tekstiga varianti
  if (tekstEnne) {
    const l0 = s.toLocaleLowerCase('et');
    const i0 = vastused.findIndex(v => norm(v).toLocaleLowerCase('et') === l0);
    if (i0 >= 0) return i0;
  }
  if (/^[a-dA-D]$/.test(s)) return s.toUpperCase().charCodeAt(0) - 65;
  if (/^[1-4]$/.test(s)) return Number(s) - 1;
  const l = s.toLocaleLowerCase('et');
  const i = vastused.findIndex(v => norm(v).toLocaleLowerCase('et') === l);
  if (i >= 0) return i;
  if (/^(õige|tõene|jah|true|yes|t)$/.test(l)) return vastused.findIndex(v => /^(õige|tõene|jah|true)$/i.test(norm(v))) >= 0 ? vastused.findIndex(v => /^(õige|tõene|jah|true)$/i.test(norm(v))) : null;
  if (/^(vale|väär|ei|false|no|f)$/.test(l)) return vastused.findIndex(v => /^(vale|väär|ei|false)$/i.test(norm(v))) >= 0 ? vastused.findIndex(v => /^(vale|väär|ei|false)$/i.test(norm(v))) : null;
  return null;
}
function segaIndeksid(n) { const a = [...Array(n).keys()]; for (let i = n - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }

function parsiLehed(lehed) {
  const kysimused = [], hoiatused = [];
  // Juhendi/info lehed jäävad vahele (allalaaditud failis on teisel lehel "Juhend")
  lehed = lehed.filter(l => !/^(juhend|juhised|info|instructions|readme|selgitus)$/i.test(norm(l.nimi)));
  const mituLehte = lehed.filter(l => l.read.some(r => r.some(c => norm(c)))).length > 1;
  for (const leht of lehed) {
    let read = leht.read.filter(r => r.some(c => norm(c)));
    if (!read.length) continue;
    const pref = mituLehte ? `Leht „${leht.nimi}“, ` : '';
    // Päis: esimene rida, kus mõni lahter on "Küsimus"/"Question"
    let pIdx = read.findIndex((r, i) => i < 5 && r.some(c => MUSTRID.kysimus.test(lihtne(c))));
    let veerud = {};
    let algusRida = 0;
    if (pIdx >= 0) {
      const pais = read[pIdx].map(lihtne);
      algusRida = pIdx + 1;
      const andmed = read.slice(algusRida);
      pais.forEach((h, j) => {
        if (!h) return;
        if (MUSTRID.pilt.test(h)) veerud.pilt = j;
        else if (veerud.kysimus === undefined && MUSTRID.kysimus.test(h)) veerud.kysimus = j;
        else if (MUSTRID.valdkond.test(h)) veerud.valdkond = veerud.valdkond === undefined ? j : veerud.valdkond;
        else if (MUSTRID.aeg.test(h) || /^aeg/.test(h)) veerud.aeg = veerud.aeg === undefined ? j : veerud.aeg;
        else if (MUSTRID.nr.test(h)) veerud.nr = j;
        else if (MUSTRID.oigeVastus.test(h) && !onTahtVeerg(andmed, j)) veerud.oigeTekst = j;
        else if (MUSTRID.vale.test(h)) (veerud.vale = veerud.vale || []).push(j);
        else if (MUSTRID.variant.test(h)) (veerud.variandid = veerud.variandid || []).push(j);
        else if (MUSTRID.oigeTaht.test(h) || /^õige/.test(h) || MUSTRID.oigeVastus.test(h)) veerud.oige = j;
      });
      // A–D veerud + "Õige vastus" (õige variandi tekst) -> see on õige vastuse näitaja, mitte eraldi variant
      if (veerud.variandid && veerud.oigeTekst !== undefined && !veerud.vale) { veerud.oige = veerud.oigeTekst; delete veerud.oigeTekst; }
      // Õige vastuse veerg: tähed/numbrid (A–D, 1–4) või variandi tekst? Päis otsustab ("Õige (A–D)", "Õige nr"),
      // muidu loeme tähtedeks ainult siis, kui seal on ainult tähed A–D (numbrid võivad olla ka vastuse tekst, nt "4" küünalt).
      if (veerud.oige !== undefined) {
        const ph = pais[veerud.oige] || '';
        const vaartused = andmed.map(r => norm(r[veerud.oige])).filter(Boolean);
        veerud.oigeOnTaht = /a-d|a–d|täht|taht|\bnr\b|number|letter|1-4|1–4/.test(ph)
          || (vaartused.length > 0 && vaartused.every(x => /^[a-dA-D]$/.test(x)));
      }
      if (veerud.kysimus === undefined) { hoiatused.push(pref + 'küsimuse veergu ei leitud'); continue; }
      if (!veerud.variandid && !veerud.oigeTekst) {
        // päises nimetamata veerud küsimuse järel = variandid
        const vabad = [];
        for (let j = veerud.kysimus + 1; j < pais.length + 4; j++) if (![veerud.valdkond, veerud.aeg, veerud.nr, veerud.oige, veerud.pilt].includes(j)) vabad.push(j);
        veerud.variandid = vabad.filter(j => andmed.some(r => norm(r[j]))).slice(0, 4);
      }
    } else {
      // Päiseta: küsimus, A, B, C, D, õige, aeg, valdkond — õige veerg leitakse sisu järgi
      const laius = Math.max(...read.map(r => r.map(norm).filter(Boolean).length ? r.length : 0));
      veerud.kysimus = 0;
      let taht = -1;
      for (let j = 2; j < laius; j++) if (onTahtVeerg(read, j)) { taht = j; break; }
      if (taht > 0) {
        veerud.variandid = []; for (let j = 1; j < taht && veerud.variandid.length < 4; j++) veerud.variandid.push(j);
        veerud.oige = taht; veerud.oigeOnTaht = true;
        if (read.some(r => /^\d+$/.test(norm(r[taht + 1])))) veerud.aeg = taht + 1;
        const vd = veerud.aeg !== undefined ? taht + 2 : taht + 1;
        if (read.some(r => norm(r[vd]))) veerud.valdkond = vd;
      } else {
        // õige vastuse veergu pole: eeldame, et esimene vastus on õige (segame variandid)
        veerud.oigeTekst = 1; veerud.vale = [2, 3, 4].filter(j => read.some(r => norm(r[j])));
        hoiatused.push(pref + 'päist ega õige vastuse veergu ei leitud — eeldasin, et igas reas on esimene vastus õige');
      }
    }
    read.slice(algusRida).forEach((r, i) => {
      const reaNr = algusRida + i + 1 + (pIdx >= 0 ? 0 : 0);
      const koht = `${pref}rida ${reaNr}`;
      const ktekst = norm(r[veerud.kysimus]);
      if (!ktekst) return;
      let vastused, oige = null;
      if (veerud.oigeTekst !== undefined) {
        const oigeT = norm(r[veerud.oigeTekst]);
        const valed = (veerud.vale || []).map(j => norm(r[j])).filter(Boolean);
        const koik = [oigeT, ...valed].filter(Boolean).slice(0, 4);
        if (valed.length > 3) hoiatused.push(`${koht}: vastuseid oli üle 4, võtsin esimesed 4`);
        if (koik.length === 2 && koik.every(v => /^(õige|vale|tõene|väär|true|false|jah|ei)$/i.test(v))) {
          vastused = ['Õige', 'Vale']; oige = /^(õige|tõene|true|jah)$/i.test(oigeT) ? 0 : 1;
        } else {
          const jrk = segaIndeksid(koik.length);
          vastused = jrk.map(x => koik[x]); oige = oigeT ? jrk.indexOf(0) : null;
        }
      } else {
        const kandidaadid = (veerud.variandid || []).map(j => norm(r[j]));
        vastused = kandidaadid.filter(Boolean);
        if (vastused.length > 4) { hoiatused.push(`${koht}: vastuseid oli üle 4, võtsin esimesed 4`); vastused = vastused.slice(0, 4); }
        // õige indeks loetakse algsete veergude järgi (tühjad vahelt välja)
        const ov = veerud.oige !== undefined ? r[veerud.oige] : '';
        const tekstEnne = !veerud.oigeOnTaht;
        let i0 = oigeIndeks(ov, kandidaadid, tekstEnne);
        if (i0 !== null && kandidaadid[i0]) oige = vastused.indexOf(kandidaadid[i0]); else if (i0 !== null) oige = oigeIndeks(ov, vastused, tekstEnne);
        if (oige !== null && (oige < 0 || oige >= vastused.length)) oige = null;
      }
      let tyyp = 'valik';
      if (vastused.length === 2 && vastused.every(v => /^(õige|vale|tõene|väär|true|false)$/i.test(v))) {
        const oigeTekst = oige !== null ? vastused[oige] : '';
        vastused = ['Õige', 'Vale']; tyyp = 'oigevale';
        if (oige !== null) oige = /^(õige|tõene|true)$/i.test(oigeTekst) ? 0 : 1;
      }
      if (vastused.length < 2) hoiatused.push(`${koht}: vähem kui 2 vastusevarianti — täienda enne mängu`);
      if (oige === null) hoiatused.push(`${koht}: õiget vastust ei leitud — märgi see enne mängu`);
      if (ktekst.length > 300) hoiatused.push(`${koht}: küsimus lühendati 300 märgini`);
      while (vastused.length < 2) vastused.push('');
      let aeg = veerud.aeg !== undefined ? parseInt(norm(r[veerud.aeg]).replace(/\D/g, ''), 10) : NaN;
      if (Number.isNaN(aeg)) aeg = VAIKIMISI_AEG;
      const valdkond = veerud.valdkond !== undefined ? norm(r[veerud.valdkond]).slice(0, 40) : (mituLehte ? norm(leht.nimi).slice(0, 40) : '');
      // Pilt: allalaaditud Excelis on pildi aadress (Cloudinary) — üles laadides jääb pilt küsimuse juurde
      const pilt = veerud.pilt !== undefined ? norm(r[veerud.pilt]) : '';
      const k = puhastaKysimus({ tyyp, tekst: ktekst, vastused, oige, aeg, pilt });
      k.valdkond = valdkond;   // nimi; toimetaja seob selle valdkonnaga (loob vajadusel uue)
      kysimused.push(k);
    });
  }
  return { kysimused, hoiatused };
}

router.post('/viktoriinid/:id/import', koostaja, importUpload.single('fail'), async (req, res) => {
  const v = await leiaViktoriin(req, res, true); if (!v) return;
  if (!req.file) return viga(res, 400, 'Fail puudub');
  const nimi = String(req.file.originalname || '').toLowerCase();
  let lehed;
  try {
    if (/\.csv$|\.txt$/.test(nimi)) lehed = loeCsv(req.file.buffer.toString('utf8'));
    else if (/\.xlsx$|\.xlsm$/.test(nimi)) lehed = await loeExcel(req.file.buffer);
    else if (/\.xls$/.test(nimi)) return viga(res, 400, 'Vana .xls vormingut ei saa lugeda. Salvesta Excelis „Salvesta nimega → Exceli töövihik (.xlsx)“ ja proovi uuesti.');
    else return viga(res, 400, 'Vali .xlsx või .csv fail');
  } catch (e) {
    return viga(res, 400, 'Faili ei õnnestunud lugeda: ' + e.message);
  }
  const { kysimused, hoiatused } = parsiLehed(lehed);
  if (!kysimused.length) return viga(res, 400, 'Failist ei leitud ühtegi küsimust', { hoiatused });
  if (kysimused.length + v.kysimused.length > MAX_KYSIMUSI) hoiatused.unshift(`Viktoriinis saab olla kuni ${MAX_KYSIMUSI} küsimust`);
  res.json({ ok: true, kysimused: kysimused.slice(0, MAX_KYSIMUSI), hoiatused: hoiatused.slice(0, 60) });
});

// ── EXCELI ALLALAADIMINE (sama kuju, mida import loeb — saab alla laadida, Excelis täiendada ja uuesti üles laadida) ──
// Veerud: Nr | Voor | Küsimus | A | B | C | D | Õige vastus | Aeg (s). "Voor" = valdkond, "Õige vastus" = õige variandi tekst.
async function saadaExcel(res, failinimi, pealkiri, read) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Küsimused');
  const laiused = [6, 22, 52, 20, 20, 20, 20, 22, 9, 30];
  ws.columns = laiused.map(w => ({ width: w }));
  ws.addRow([pealkiri]);
  ws.mergeCells(1, 1, 1, 10);
  ws.getRow(1).font = { italic: true, color: { argb: 'FF555555' } };
  const p = ws.addRow(['Nr', 'Voor', 'Küsimus', 'A', 'B', 'C', 'D', 'Õige vastus', 'Aeg (s)', 'Pilt']);
  p.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2C4A3A' } }; c.alignment = { horizontal: 'center' }; });
  read.forEach(r => {
    const rida = ws.addRow(r);
    rida.getCell(8).font = { bold: true, color: { argb: 'FF2C4A3A' } };
    [1, 4, 5, 6, 7, 8, 9].forEach(j => { rida.getCell(j).alignment = { horizontal: 'center' }; });
  });
  ws.views = [{ state: 'frozen', ySplit: 2 }];
  const j = wb.addWorksheet('Juhend');
  j.getColumn(1).width = 100;
  ['Kuidas täita:',
   '• Üks rida = üks küsimus. Päise rida (Nr, Voor, Küsimus, ...) jäta alles.',
   '• Voor = valdkond (nt Sport, Jõulud ja popkultuur). Uus valdkond tekib importimisel ise.',
   '• A–D = vastusevariandid. Vähemalt 2, kuni 4. Õige/vale küsimusel kirjuta A = Õige, B = Vale.',
   '• Õige vastus = õige variandi TEKST täpselt nagu A–D veerus (või täht A–D).',
   '• Aeg (s) = vastamise aeg sekundites (5–240). Tühi = 20 s.',
   '• Nr veergu ei loeta — küsimused tulevad ridade järjekorras.',
   '• Pilt = küsimuse pildi aadress (tekib ise, kui lisad pildi rakenduses). Ära seda muuda — siis jääb pilt alles ka pärast uuesti üles laadimist.',
   'Üles laadimine: Royal → Viktoriin → ava viktoriin → „📥 Impordi Excelist“.'].forEach(t => j.addRow([t]));
  j.getRow(1).font = { bold: true };
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(failinimi));
  await wb.xlsx.write(res);
  res.end();
}
// Tühi põhi (näidisridadega)
router.get('/import-naidis', koostaja, async (req, res) => {
  await saadaExcel(res, 'viktoriini-pohi.xlsx', 'Viktoriini põhi. Täida read ja laadi üles: Viktoriin → ava viktoriin → „Impordi Excelist“. Juhend on teisel lehel.', [
    [1, 'Geograafia', 'Mis on Eesti pealinn?', 'Tartu', 'Tallinn', 'Pärnu', 'Narva', 'Tallinn', 20],
    [2, 'Loodus', 'Suur Munamägi on Eesti kõrgeim tipp.', 'Õige', 'Vale', '', '', 'Õige', 15],
    [3, 'Sport', 'Mitu mängijat on korvpallis ühest võistkonnast korraga väljakul?', '4', '6', '7', '5', '5', 10]]);
});
// Viktoriin Excelina
router.get('/viktoriinid/:id/eksport', koostaja, async (req, res) => {
  const v = await leiaViktoriin(req, res, false); if (!v) return;
  const kat = await pool.query('SELECT id, nimi FROM vk_kategooriad');
  const nimed = new Map(kat.rows.map(x => [x.id, x.nimi]));
  const read = v.kysimused.map(puhastaKysimus).map((k, i) => {
    const vv = k.vastused.concat(['', '', '', '']).slice(0, 4);
    return [i + 1, (k.kategooria && nimed.get(k.kategooria)) || '', k.tekst, vv[0], vv[1], vv[2], vv[3], k.oige !== null ? k.vastused[k.oige] : '', k.aeg, k.pilt || ''];
  });
  const failinimi = (v.nimi || 'viktoriin').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, ' ') + '.xlsx';
  await saadaExcel(res, failinimi, v.kysimused.length + ' küsimust — ' + v.nimi + '. Õige vastus on veerus H. Muuda ja laadi uuesti üles („Impordi Excelist“ → „Asenda kõik“).', read);
});

router.post('/viktoriinid/:id/pilt', koostaja, upload.single('pilt'), async (req, res) => {
  const v = await leiaViktoriin(req, res, true); if (!v) return;
  if (!pilvOlemas()) return viga(res, 400, 'Piltide üleslaadimine pole seadistatud');
  if (!req.file) return viga(res, 400, 'Pilt puudub');
  res.json({ ok: true, url: await laePilve(req.file.buffer, 1600) });
});
// Pilt Cloudinarysse (sama turvaline üleslaadimine, mida rakendus mujal kasutab); tagastab https-aadressi
async function laePilve(puhver, maxLaius) {
  cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
  const tulemus = await new Promise((resolve, reject) => {
    const s = cloudinary.uploader.upload_stream({ folder: 'royal-paigaldus/viktoriin', resource_type: 'image', quality: 'auto',
      public_id: crypto.randomBytes(12).toString('hex'), transformation: [{ width: maxLaius, height: maxLaius, crop: 'limit' }] },
      (err, r) => err ? reject(err) : resolve(r));
    s.end(puhver);
  });
  return tulemus.secure_url;
}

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
// Kelle valdkondi näidata/luua: viktoriini muutes selle viktoriini omaniku omad (admin töötaja viktoriini muutes näeb töötaja
// valdkondi), muidu enda omad. Tagastab omaniku (null = admin) või undefined, kui viktoriin pole nähtav.
async function valdkonnaOmanik(req, vid) {
  const oma = req.vk.admin ? null : req.vk.workerId;
  vid = id(vid);
  if (!vid) return oma;
  const r = await pool.query('SELECT omanik_worker_id, naidis FROM vk_viktoriinid WHERE id=$1 AND kustutatud IS NULL', [vid]);
  const v = r.rows[0];
  if (!v || v.naidis || !omanik(req, v)) return oma;
  return v.omanik_worker_id || null;
}
const saabValdkonda = (req, k) => req.vk.admin || (k.omanik_worker_id && k.omanik_worker_id === req.vk.workerId);
router.get('/kategooriad', koostaja, async (req, res) => {
  const om = await valdkonnaOmanik(req, req.query.viktoriin);
  const r = await pool.query('SELECT id, nimi, varv FROM vk_kategooriad WHERE kustutatud IS NULL AND omanik_worker_id IS NOT DISTINCT FROM $1 ORDER BY lower(nimi)', [om]);
  res.json({ ok: true, kategooriad: r.rows, varvid: VARVID });
});
router.post('/kategooriad', koostaja, async (req, res) => {
  const nimi = tekst((req.body || {}).nimi, 40);
  if (!nimi) return viga(res, 400, 'Sisesta valdkonna nimi');
  const om = await valdkonnaOmanik(req, req.body.viktoriin);
  const olemas = await pool.query('SELECT id, nimi, varv FROM vk_kategooriad WHERE kustutatud IS NULL AND lower(nimi)=lower($1) AND omanik_worker_id IS NOT DISTINCT FROM $2', [nimi, om]);
  if (olemas.rowCount) return res.json(Object.assign({ ok: true, olemas: true }, olemas.rows[0]));
  const varv = onVarv(req.body.varv) ? req.body.varv : VARVID[0];
  const r = await pool.query('INSERT INTO vk_kategooriad (nimi, varv, omanik_worker_id) VALUES ($1,$2,$3) RETURNING id, nimi, varv', [nimi, varv, om]);
  res.json(Object.assign({ ok: true }, r.rows[0]));
});
router.put('/kategooriad/:id', koostaja, async (req, res) => {
  const kid = id(req.params.id), b = req.body || {};
  const nimi = tekst(b.nimi, 40);
  if (!kid || !nimi || !onVarv(b.varv)) return viga(res, 400, 'Vigane valdkond');
  const k = (await pool.query('SELECT omanik_worker_id FROM vk_kategooriad WHERE id=$1 AND kustutatud IS NULL', [kid])).rows[0];
  if (!k) return viga(res, 404, 'Valdkonda ei leitud');
  if (!saabValdkonda(req, k)) return viga(res, 403, 'See pole sinu valdkond');
  const r = await pool.query('UPDATE vk_kategooriad SET nimi=$1, varv=$2 WHERE id=$3 AND kustutatud IS NULL RETURNING id, nimi, varv', [nimi, b.varv, kid]);
  if (!r.rowCount) return viga(res, 404, 'Valdkonda ei leitud');
  res.json(Object.assign({ ok: true }, r.rows[0]));
});
// Kustutamine peidab valdkonna; küsimused jäävad alles (valdkonnata)
router.delete('/kategooriad/:id', koostaja, async (req, res) => {
  const k = (await pool.query('SELECT omanik_worker_id FROM vk_kategooriad WHERE id=$1 AND kustutatud IS NULL', [id(req.params.id)])).rows[0];
  if (!k) return viga(res, 404, 'Valdkonda ei leitud');
  if (!saabValdkonda(req, k)) return viga(res, 403, 'See pole sinu valdkond');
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
      loodud: g.loodud, taust: g.taust || '', v: 1, mangijad: new Map(), tokenid: new Map(), vastused: new Map(), ootajad: new Set(),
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
  const o = { ok: true, v: M.v, nyyd: Date.now(), taust: M.taust || '', olek: M.olek, nr: M.nr, kokku: M.kysimused.length, nimi: M.nimi,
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
  o.pilt_lubatud = pilvOlemas();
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
      const r = await pool.query(`INSERT INTO vk_mangud (viktoriin_id, nimi, omanik_worker_id, pin, ekraani_voti, kysimused, ajaboonus, taust)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [v.id, v.nimi, req.vk.workerId, pin, crypto.randomBytes(16).toString('hex'), JSON.stringify(kysimused), ajaboonus, v.taust || null]);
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

// Suure ekraani taustapilt: laaditakse mängujuhi lehelt; jääb ka viktoriini külge järgmisteks mängudeks
router.post('/juht/:id/taust', koostaja, upload.single('pilt'), async (req, res) => {
  const M = await juhiMang(req, res); if (!M) return;
  if (!pilvOlemas()) return viga(res, 400, 'Piltide üleslaadimine pole seadistatud');
  if (!req.file) return viga(res, 400, 'Pilt puudub');
  const url = await laePilve(req.file.buffer, 2400);
  await seaTaust(M, url);
  res.json(juhiOlek(M, req));
});
router.delete('/juht/:id/taust', koostaja, async (req, res) => {
  const M = await juhiMang(req, res); if (!M) return;
  await seaTaust(M, null);
  res.json(juhiOlek(M, req));
});
async function seaTaust(M, url) {
  await pool.query('UPDATE vk_mangud SET taust=$1 WHERE id=$2', [url, M.id]);
  if (M.viktoriin_id) await pool.query('UPDATE vk_viktoriinid SET taust=$1 WHERE id=$2', [url, M.viktoriin_id]);
  M.taust = url || '';
  muutus(M);
}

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
  _test: { puhastaKysimus, puudused, edetabel, arvutaPunktid, parsiLehed, loeCsv, loeExcel }
});
