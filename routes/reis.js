// routes/reis.js — REISIKULUD: Ralfi perereisi kulude ja asukohtade päevik.
//
//  * EI OLE seotud Royal Paigalduse raamatupidamisega — oma tabelid (reis_*), midagi ei lähe Arvetesse.
//  * Õigused:
//      - reisija (Ralf, Liis) = salajane võti lingis /reis/<võti> (päis x-reis-voti). PIN-i pole.
//        Võti avab AINULT selle reisi; mitte midagi muud rakenduses.
//      - korraldaja = Royal admin VÕI konto, kellele admin on Reisiplaani lubanud (reis_lubatud; nt pereliige):
//        reisid, reisijad ja lingid lehel /reis-admin. Igal reisil on omanik (reis_reisid.omanik: NULL = Royal admin,
//        'w<id>' = see konto). Korraldaja näeb ja haldab AINULT oma reise — ka Royal admin ei näe teiste perede reise.
//  * Telefon töötab ka võrguta: iga kirje saab telefonis kordumatu koodi (kid). Kui sama kirje jõuab
//    siia kaks korda (halb ühendus), salvestatakse see ikkagi üks kord.
//  * Kustutamine on "pehme" (kustutatud=true) — kogemata kustutatu saab andmebaasist taastada.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { pool } = require('../db');
const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const webpush = require('web-push');
const FAKTID = require('../reisifaktid');
const { aiFailid, loeDokument, arv, puhasKuupaev } = require('../ailugeja');

const KATEGOORIAD = {
  sook: 'Söök väljas', pood: 'Toidupood', transport: 'Transport', majutus: 'Majutus',
  elamused: 'Elamused', ostud: 'Ostud', lennud: 'Lennud', muu: 'Muu'
};
// Lehe versioon: telefonis lahti olev leht laeb end ise uuesti, kui see muutub.
const VERSIOON = crypto.createHash('md5').update(require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'reis.html'))).digest('hex').slice(0, 10);
const PILTE_KIRJES = 10;           // reisipilte ühe kulu, koha või mälestuse kohta (tšekk on eraldi)
const AI_PIIR_PAEVAS = 100;       // tšekke ühe reisi kohta 24 h jooksul (kaitse, kui link lekib)
const MEELDETULETUS_KELL = 21;    // õhtune teade, reisija enda kohaliku aja järgi
const FAKTI_KELL = 8;              // hommikune reisifakt enne reisi, Eesti aja järgi
const KURSI_URL = process.env.KURSI_URL || 'https://open.er-api.com/v6/latest/EUR';
const KOHANIME_URL = process.env.KOHANIME_URL || 'https://nominatim.openstreetmap.org/reverse';
// Varukursid (09.12.2026), kui kursiteenus ei vasta. 1 EUR = x.
const VARUKURSID = { EUR: 1, THB: 36.76, MYR: 4.5 };

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/') || file.mimetype === 'application/pdf') cb(null, true);
    else cb(new Error('Ainult pildid või PDF!'));
  }
});
// Hetke pildid ja lühivideod (kuni ~60 s). Cloudinary tasuta paketis on ühe video piir 100 MB.
const VIDEO_MB = 95;
const uploadMeedia = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: VIDEO_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/') || file.mimetype.startsWith('video/')) cb(null, true);
    else cb(new Error('Ainult pildid või videod!'));
  }
});
function getCloudinary() {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
  });
  return cloudinary;
}
// PDF läheb 'raw' tüübina, sest muidu avaneb Cloudinary PDF tühja lehena (sama mis routes/arved.js).
// Video: telefoni .mov (HEVC) ei mängi igas brauseris — Cloudinary teeb sellest taustal H.264 mp4 koopia
// (leht küsib videot kujul /video/upload/vc_h264,q_auto/<id>.mp4).
function laePilv(fail) {
  const pdf = fail.mimetype === 'application/pdf', video = fail.mimetype.startsWith('video/');
  const opts = pdf
    ? { folder: 'royal-paigaldus/reis', resource_type: 'raw', public_id: crypto.randomBytes(10).toString('hex') + '.pdf' }
    : video
      ? { folder: 'royal-paigaldus/reis', resource_type: 'video', eager: [{ video_codec: 'h264', quality: 'auto', format: 'mp4' }], eager_async: true }
      : { folder: 'royal-paigaldus/reis', resource_type: 'image', quality: 'auto' };
  return new Promise((resolve, reject) => {
    const s = getCloudinary().uploader.upload_stream(opts, (err, r) => err ? reject(err) : resolve(r));
    s.end(fail.buffer);
  });
}

// ── TABELID ───────────────────────────────────────────────────────────────
async function looTabelid() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reis_reisid (
      id SERIAL PRIMARY KEY,
      nimi VARCHAR(100) NOT NULL,
      algus DATE NOT NULL,
      lopp DATE NOT NULL,
      valuutad VARCHAR(60) NOT NULL DEFAULT 'EUR',
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS reis_inimesed (
      id SERIAL PRIMARY KEY,
      reis_id INTEGER NOT NULL REFERENCES reis_reisid(id) ON DELETE CASCADE,
      nimi VARCHAR(60) NOT NULL,
      voti VARCHAR(64) NOT NULL UNIQUE,
      aktiivne BOOLEAN NOT NULL DEFAULT true,
      ajavoond VARCHAR(60) NOT NULL DEFAULT 'Europe/Tallinn',
      push JSONB,
      viimane_teade DATE,
      viimati TIMESTAMPTZ,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS reis_kulud (
      id SERIAL PRIMARY KEY,
      kid VARCHAR(40) NOT NULL UNIQUE,
      reis_id INTEGER NOT NULL REFERENCES reis_reisid(id) ON DELETE CASCADE,
      inimene_id INTEGER NOT NULL REFERENCES reis_inimesed(id) ON DELETE CASCADE,
      kuupaev DATE NOT NULL,
      aeg TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      summa NUMERIC(14,2) NOT NULL,
      valuuta VARCHAR(3) NOT NULL DEFAULT 'EUR',
      summa_eur NUMERIC(12,2) NOT NULL,
      eur_kasitsi BOOLEAN NOT NULL DEFAULT false,
      kategooria VARCHAR(20) NOT NULL DEFAULT 'muu',
      kirjeldus VARCHAR(300) NOT NULL DEFAULT '',
      ettemaks BOOLEAN NOT NULL DEFAULT false,
      lat DOUBLE PRECISION, lng DOUBLE PRECISION, koht VARCHAR(200) NOT NULL DEFAULT '',
      foto_url TEXT, foto_public_id TEXT,
      kustutatud BOOLEAN NOT NULL DEFAULT false,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS reis_kulud_reis_idx ON reis_kulud(reis_id);
    CREATE TABLE IF NOT EXISTS reis_kohad (
      id SERIAL PRIMARY KEY,
      kid VARCHAR(40) NOT NULL UNIQUE,
      reis_id INTEGER NOT NULL REFERENCES reis_reisid(id) ON DELETE CASCADE,
      inimene_id INTEGER NOT NULL REFERENCES reis_inimesed(id) ON DELETE CASCADE,
      kuupaev DATE NOT NULL,
      aeg TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
      koht VARCHAR(200) NOT NULL DEFAULT '',
      kommentaar VARCHAR(500) NOT NULL DEFAULT '',
      foto_url TEXT, foto_public_id TEXT,
      kustutatud BOOLEAN NOT NULL DEFAULT false,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS reis_kohad_reis_idx ON reis_kohad(reis_id);
    ALTER TABLE reis_kulud ADD COLUMN IF NOT EXISTS lennud JSONB;
    ALTER TABLE reis_inimesed ADD COLUMN IF NOT EXISTS faktid BOOLEAN;
    ALTER TABLE reis_inimesed ADD COLUMN IF NOT EXISTS viimane_fakt DATE;
    ALTER TABLE reis_kohad ALTER COLUMN lat DROP NOT NULL;
    ALTER TABLE reis_kohad ALTER COLUMN lng DROP NOT NULL;
    ALTER TABLE reis_reisid ADD COLUMN IF NOT EXISTS kaas_url TEXT;
    ALTER TABLE reis_reisid ADD COLUMN IF NOT EXISTS kaas_public_id TEXT;
    CREATE TABLE IF NOT EXISTS reis_pildid (
      id SERIAL PRIMARY KEY,
      kid VARCHAR(40) NOT NULL UNIQUE,
      reis_id INTEGER NOT NULL REFERENCES reis_reisid(id) ON DELETE CASCADE,
      inimene_id INTEGER NOT NULL REFERENCES reis_inimesed(id) ON DELETE CASCADE,
      kirje_kid VARCHAR(40) NOT NULL,
      url TEXT NOT NULL, public_id TEXT, laius INTEGER, korgus INTEGER,
      tehtud VARCHAR(16) NOT NULL DEFAULT '',
      tarn BOOLEAN NOT NULL DEFAULT false,
      kustutatud BOOLEAN NOT NULL DEFAULT false,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS reis_pildid_kirje_idx ON reis_pildid(kirje_kid);
    ALTER TABLE reis_pildid ADD COLUMN IF NOT EXISTS tyyp VARCHAR(10) NOT NULL DEFAULT 'pilt';
    ALTER TABLE reis_pildid ADD COLUMN IF NOT EXISTS kestus REAL;
    CREATE TABLE IF NOT EXISTS reis_kursid (kuupaev DATE PRIMARY KEY, kursid JSONB NOT NULL);
    CREATE TABLE IF NOT EXISTS reis_ai_logi (id SERIAL PRIMARY KEY, reis_id INTEGER NOT NULL, aeg TIMESTAMPTZ DEFAULT NOW());
    -- Perede jagamine (28.12.2026): reisi omanik. NULL = Royal admin (kõik senised reisid jäävad adminile).
    ALTER TABLE reis_reisid ADD COLUMN IF NOT EXISTS omanik VARCHAR(20);
    CREATE TABLE IF NOT EXISTS reis_lubatud (worker_id INTEGER PRIMARY KEY, lisatud TIMESTAMPTZ DEFAULT NOW());
    -- Reisija seotud Royal kontoga (29.12.2026): siis näeb inimene reisi oma Reisiplaanis jaotises „Reisid, kus oled reisija“.
    ALTER TABLE reis_inimesed ADD COLUMN IF NOT EXISTS worker_id INTEGER REFERENCES workers(id) ON DELETE SET NULL;
    -- Infonurk (01.01.2027): reisijate ühised infokillud (pühad, hinnad, ilm, dokumendid …), valikulise kuupäevavahemikuga.
    CREATE TABLE IF NOT EXISTS reis_info (
      id SERIAL PRIMARY KEY,
      reis_id INTEGER NOT NULL REFERENCES reis_reisid(id) ON DELETE CASCADE,
      inimene_id INTEGER REFERENCES reis_inimesed(id) ON DELETE SET NULL,
      tekst VARCHAR(1000) NOT NULL,
      kategooria VARCHAR(20) NOT NULL DEFAULT 'muu',
      algus DATE, lopp DATE,
      link VARCHAR(300) NOT NULL DEFAULT '',
      tahtis BOOLEAN NOT NULL DEFAULT false,
      kustutatud BOOLEAN NOT NULL DEFAULT false,
      loodud TIMESTAMPTZ DEFAULT NOW(),
      muudetud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS reis_info_reis_idx ON reis_info(reis_id);
  `);
  // Esimene reis kohe valmis (ainult siis, kui ühtegi reisi veel pole).
  const n = await pool.query('SELECT COUNT(*)::int AS n FROM reis_reisid');
  if (!n.rows[0].n) {
    const r = await pool.query(`INSERT INTO reis_reisid (nimi, algus, lopp, valuutad)
      VALUES ('Tai ja Malaisia', '2027-01-17', '2027-02-18', 'THB,MYR,EUR') RETURNING id`);
    for (const nimi of ['Ralf', 'Liis']) await lisaInimene(r.rows[0].id, nimi);
  }
  // Hommikused faktid on vaikimisi ainult Liisil; edaspidi saab seda adminis muuta.
  await pool.query(`UPDATE reis_inimesed SET faktid = (nimi ILIKE 'Liis%') WHERE faktid IS NULL`);
  // Lennupiletite järgi (13.12.2026): välja 18.01, tagasi 17.02. Muudab ainult algselt loodud kuupäevi.
  await pool.query(`UPDATE reis_reisid SET algus='2027-01-18', lopp='2027-02-17' WHERE nimi='Tai ja Malaisia' AND algus='2027-01-17' AND lopp='2027-02-18'`);
}
const uusVoti = () => crypto.randomBytes(16).toString('hex');
async function lisaInimene(reisId, nimi) {
  await pool.query('INSERT INTO reis_inimesed (reis_id, nimi, voti) VALUES ($1,$2,$3)', [reisId, nimi, uusVoti()]);
}
let valmisLubadus = null;
function valmis() {
  if (!valmisLubadus) valmisLubadus = looTabelid().catch(e => { valmisLubadus = null; throw e; });
  return valmisLubadus;
}
router.use((req, res, next) => { valmis().then(() => next(), next); });

// ── ABID ──────────────────────────────────────────────────────────────────
const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100;
const tekst = (s, n) => String(s == null ? '' : s).replace(/</g, '‹').replace(/>/g, '›').trim().slice(0, n);
const onKid = s => /^[a-z0-9-]{8,40}$/i.test(String(s || ''));
const onVoti = s => /^[a-f0-9]{32}$/.test(String(s || ''));
const jah = v => v === true || v === 'true' || v === '1';
function koord(lat, lng) {
  if (lat == null || lng == null || lat === '' || lng === '') return null;
  const a = Number(lat), b = Number(lng);
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 ? { lat: a, lng: b } : null;
}
function ajaks(s) { const d = new Date(s); return s && !isNaN(d) ? d : new Date(); }
function onAjavoond(tz) { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return !!tz && tz.length <= 60; } catch (e) { return false; } }
// Reisija kohalik kuupäev ja tund
function kohalik(tz) {
  const o = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).forEach(x => { o[x.type] = x.value; });
  return { kuupaev: `${o.year}-${o.month}-${o.day}`, tund: parseInt(o.hour, 10) };
}

// ── VALUUTAKURSID (1 EUR = x). Iga päeva kursid jäävad andmebaasi alles. ───
let kursiKatse = 0;
async function uuendaKursid() {
  const olemas = await pool.query('SELECT 1 FROM reis_kursid WHERE kuupaev = CURRENT_DATE');
  if (olemas.rows.length || Date.now() - kursiKatse < 10 * 60 * 1000) return;
  kursiKatse = Date.now();
  try {
    const r = await fetch(KURSI_URL, { signal: AbortSignal.timeout(5000) });
    const d = await r.json();
    if (!r.ok || !d.rates || !(d.rates.THB > 0)) throw new Error('vigane vastus');
    await pool.query('INSERT INTO reis_kursid (kuupaev, kursid) VALUES (CURRENT_DATE, $1) ON CONFLICT DO NOTHING', [JSON.stringify(d.rates)]);
  } catch (e) { console.error('Reis: kursse ei saanud uuendada:', e.message); }
}
// Kursid antud kuupäeval: lähim varasem, selle puudumisel esimene hilisem, muidu varukursid.
async function kursid(kuupaev) {
  await uuendaKursid();
  const r = await pool.query(`SELECT kursid FROM reis_kursid
    ORDER BY (kuupaev > $1::date), ABS(kuupaev - $1::date) LIMIT 1`, [kuupaev]);
  return r.rows[0] ? Object.assign({}, r.rows[0].kursid, { EUR: 1 }) : VARUKURSID;
}

// ── KOHANIMI koordinaatide järgi (OpenStreetMap). Taustal — kirje salvestamine ei oota selle järel. ──
async function kohanimi(lat, lng) {
  try {
    const u = `${KOHANIME_URL}?format=jsonv2&zoom=16&accept-language=en&lat=${lat.toFixed(4)}&lon=${lng.toFixed(4)}`;
    const r = await fetch(u, { headers: { 'User-Agent': 'RoyalReis/1.0 (info@royalco.ee)' }, signal: AbortSignal.timeout(6000) });
    const a = (await r.json()).address || {};
    const lahem = a.beach || a.tourism || a.neighbourhood || a.suburb || a.quarter || a.village || a.hamlet;
    const linn = a.city || a.town || a.municipality || a.county || a.state;
    return tekst([lahem, linn].filter((x, i, m) => x && m.indexOf(x) === i).join(', '), 200);
  } catch (e) { return ''; }
}
let kohaJarjekord = Promise.resolve(); // teenus lubab 1 päringu sekundis
function taidaKoht(tabel, id, lat, lng) {
  kohaJarjekord = kohaJarjekord.then(async () => {
    const nimi = await kohanimi(lat, lng);
    if (nimi) await pool.query(`UPDATE ${tabel} SET koht=$1 WHERE id=$2 AND koht=''`, [nimi, id]);
    await new Promise(r => setTimeout(r, 1100));
  }).catch(e => console.error('Reis: kohanimi:', e.message));
}

// ══ ADMIN ═════════════════════════════════════════════════════════════════
// Korraldaja: 'admin' | 'w<id>' (reis_lubatud, aktiivne konto) | null
async function korraldaja(req) {
  if (req.session && req.session.isAdmin) return 'admin';
  const wid = req.session && req.session.workerId;
  if (!wid) return null;
  const r = await pool.query('SELECT 1 FROM reis_lubatud l JOIN workers w ON w.id=l.worker_id WHERE l.worker_id=$1 AND w.aktiivne=true', [wid]);
  return r.rows.length ? 'w' + wid : null;
}
const OMANIK_SQL = "COALESCE(r.omanik,'admin')";
// Korraldaja + aadressis olev reis/reisija peab kuuluma tema reisile (võõrale vastatakse „ei leitud“).
async function noudaAdmin(req, res, next) {
  try {
    const kas = await korraldaja(req);
    if (!kas) return res.status(401).json({ ok: false, veateade: 'Admin õigused puuduvad' });
    req.reisKas = kas;
    const m = req.path.match(/^\/admin\/(reisid|inimesed)\/(\d+)/);
    if (m) {
      const sql = m[1] === 'reisid'
        ? `SELECT 1 FROM reis_reisid r WHERE r.id=$1 AND ${OMANIK_SQL}=$2`
        : `SELECT 1 FROM reis_inimesed i JOIN reis_reisid r ON r.id=i.reis_id WHERE i.id=$1 AND ${OMANIK_SQL}=$2`;
      if (!(await pool.query(sql, [Number(m[2]), kas])).rows.length) return res.status(404).json({ ok: false, veateade: 'Ei leitud' });
    }
    next();
  } catch (e) { next(e); }
}
function reisiVorm(b) {
  const nimi = tekst(b.nimi, 100), algus = puhasKuupaev(b.algus), lopp = puhasKuupaev(b.lopp);
  const valuutad = [...new Set(String(b.valuutad || '').toUpperCase().split(/[^A-Z]+/).filter(v => v.length === 3))].slice(0, 8);
  if (!valuutad.includes('EUR')) valuutad.push('EUR');
  if (!nimi || !algus || !lopp || lopp < algus) return null;
  return [nimi, algus, lopp, valuutad.join(',')];
}
const VORMI_VIGA = { ok: false, veateade: 'Kontrolli nime ja kuupäevi (lõpp ei saa olla enne algust).' };

router.get('/admin/reisid', noudaAdmin, async (req, res) => {
  const r = await pool.query(`SELECT r.id, r.nimi, to_char(r.algus,'YYYY-MM-DD') AS algus, to_char(r.lopp,'YYYY-MM-DD') AS lopp, r.valuutad,
      (SELECT COALESCE(SUM(summa_eur),0)::float FROM reis_kulud k WHERE k.reis_id=r.id AND NOT kustutatud) AS kokku,
      (SELECT COUNT(*)::int FROM reis_kulud k WHERE k.reis_id=r.id AND NOT kustutatud) AS kulusid
    FROM reis_reisid r WHERE ${OMANIK_SQL}=$1 ORDER BY r.algus DESC`, [req.reisKas]);
  const ids = r.rows.map(x => x.id);
  const i = await pool.query(`SELECT i.id, i.reis_id, i.nimi, i.voti, i.aktiivne, i.viimati, i.push IS NOT NULL AS teavitused, COALESCE(i.faktid,false) AS faktid,
      i.worker_id, w.nimi AS konto_nimi
    FROM reis_inimesed i LEFT JOIN workers w ON w.id=i.worker_id WHERE i.reis_id = ANY($1::int[]) ORDER BY i.id`, [ids]);
  res.json({ ok: true, korraldaja: req.reisKas === 'admin' ? 'admin' : 'konto', reisid: r.rows.map(x => ({ ...x, inimesed: i.rows.filter(y => y.reis_id === x.id) })) });
});
router.post('/admin/reisid', noudaAdmin, async (req, res) => {
  const v = reisiVorm(req.body);
  if (!v) return res.status(400).json(VORMI_VIGA);
  const nimed = String(req.body.inimesed || '').split(',').map(s => tekst(s, 60)).filter(Boolean).slice(0, 10);
  if (!nimed.length) return res.status(400).json({ ok: false, veateade: 'Lisa vähemalt üks reisija nimi.' });
  const r = await pool.query('INSERT INTO reis_reisid (nimi, algus, lopp, valuutad, omanik) VALUES ($1,$2,$3,$4,$5) RETURNING id', [...v, req.reisKas === 'admin' ? null : req.reisKas]);
  for (const n of nimed) await lisaInimene(r.rows[0].id, n);
  res.json({ ok: true });
});
router.put('/admin/reisid/:id(\\d+)', noudaAdmin, async (req, res) => {
  const v = reisiVorm(req.body);
  if (!v) return res.status(400).json(VORMI_VIGA);
  await pool.query('UPDATE reis_reisid SET nimi=$1, algus=$2, lopp=$3, valuutad=$4 WHERE id=$5', [...v, req.params.id]);
  res.json({ ok: true });
});
router.post('/admin/reisid/:id(\\d+)/inimesed', noudaAdmin, async (req, res) => {
  const nimi = tekst(req.body.nimi, 60);
  if (!nimi) return res.status(400).json({ ok: false, veateade: 'Nimi puudub' });
  await lisaInimene(req.params.id, nimi);
  res.json({ ok: true });
});
// Uus link: vana lakkab kohe töötamast (nt telefon kadus). Teavituste tellimus kustub samuti.
router.post('/admin/inimesed/:id(\\d+)/uus-link', noudaAdmin, async (req, res) => {
  await pool.query('UPDATE reis_inimesed SET voti=$1, push=NULL, aktiivne=true WHERE id=$2', [uusVoti(), req.params.id]);
  res.json({ ok: true });
});
router.post('/admin/inimesed/:id(\\d+)/aktiivne', noudaAdmin, async (req, res) => {
  await pool.query('UPDATE reis_inimesed SET aktiivne=$1 WHERE id=$2', [jah(req.body.aktiivne), req.params.id]);
  res.json({ ok: true });
});

router.post('/admin/inimesed/:id(\\d+)/faktid', noudaAdmin, async (req, res) => {
  await pool.query('UPDATE reis_inimesed SET faktid=$1 WHERE id=$2', [jah(req.body.faktid), req.params.id]);
  res.json({ ok: true });
});
// Prooviteade: saadab järgmise fakti kohe (et näha, kas teavitus telefoni jõuab). Päevast saatmist ei mõjuta.
router.post('/admin/inimesed/:id(\\d+)/fakti-proov', noudaAdmin, async (req, res) => {
  const i = (await pool.query(`SELECT i.*, to_char(r.algus,'YYYY-MM-DD') AS algus FROM reis_inimesed i JOIN reis_reisid r ON r.id=i.reis_id WHERE i.id=$1 AND i.aktiivne`, [req.params.id])).rows[0];
  if (!i || !i.push) return res.json({ ok: false, veateade: 'Selles telefonis pole teavitusi veel lubatud.' });
  const f = faktPaevaks(i.algus, Object.keys(FAKTID).sort().find(k => k >= kohalik('Europe/Tallinn').kuupaev));
  if (!f) return res.json({ ok: false, veateade: 'Fakte rohkem ei ole.' });
  res.json(await saadaPush(i, f.pealkiri, f.tekst) ? { ok: true } : { ok: false, veateade: 'Teadet ei saanud saata.' });
});

// ── REISIJA SIDUMINE KONTOGA (ainult Royal admin — pere korraldaja ei näe Royal kontode nimekirja) ──
router.get('/admin/kontod', noudaAdmin, async (req, res) => {
  if (req.reisKas !== 'admin') return res.status(403).json({ ok: false, veateade: 'Ainult admin saab reisijaid kontodega siduda' });
  const r = await pool.query(`SELECT id, nimi, COALESCE(konto_tyyp,'too') AS konto_tyyp FROM workers
    WHERE aktiivne=true AND COALESCE(arhiveeritud,false)=false AND id <> 17 ORDER BY nimi`);
  res.json({ ok: true, kontod: r.rows });
});
router.post('/admin/inimesed/:id(\\d+)/konto', noudaAdmin, async (req, res) => {
  if (req.reisKas !== 'admin') return res.status(403).json({ ok: false, veateade: 'Ainult admin saab reisijaid kontodega siduda' });
  const wid = req.body && req.body.worker_id ? parseInt(req.body.worker_id, 10) : null;
  const i = (await pool.query('SELECT id, reis_id FROM reis_inimesed WHERE id=$1', [req.params.id])).rows[0];
  if (!i) return res.status(404).json({ ok: false, veateade: 'Reisijat ei leitud' });
  if (wid) {
    const w = await pool.query('SELECT 1 FROM workers WHERE id=$1 AND aktiivne=true', [wid]);
    if (!w.rows.length) return res.json({ ok: false, veateade: 'Kontot ei leitud' });
    // üks konto = üks reisija sama reisi piires
    await pool.query('UPDATE reis_inimesed SET worker_id=NULL WHERE reis_id=$1 AND worker_id=$2 AND id<>$3', [i.reis_id, wid, i.id]);
  }
  await pool.query('UPDATE reis_inimesed SET worker_id=$1 WHERE id=$2', [wid, i.id]);
  res.json({ ok: true });
});

// Reisid, kus mina (sisse loginud konto) olen reisija — Reisiplaani lehel jaotis „Reisid, kus oled reisija“.
// Tagastab reisija oma võtme (seda linki näeb ainult see konto ise).
async function minuReisid(wid) {
  const r = await pool.query(`SELECT i.voti, i.nimi AS mina, r.id, r.nimi, to_char(r.algus,'YYYY-MM-DD') AS algus, to_char(r.lopp,'YYYY-MM-DD') AS lopp, r.kaas_url
    FROM reis_inimesed i JOIN reis_reisid r ON r.id=i.reis_id WHERE i.worker_id=$1 AND i.aktiivne ORDER BY r.algus DESC`, [wid]);
  return r.rows;
}
router.get('/minu-reisid', async (req, res) => {
  if (!req.session || !req.session.workerId) return res.status(401).json({ ok: false, veateade: 'Logi sisse' });
  res.set('Cache-Control', 'no-store').json({ ok: true, reisid: await minuReisid(req.session.workerId) });
});

// Kas mul on Reisiplaan (töötaja/pereliikme lehe plaat)? Korraldaja ja/või reisija. Enne reisija võtme kontrolli.
router.get('/kontroll', async (req, res) => {
  const kas = await korraldaja(req).catch(() => null);
  const reisija = req.session && req.session.workerId ? (await minuReisid(req.session.workerId).catch(() => [])).length : 0;
  if (!kas) return res.json({ ok: true, lubatud: reisija > 0, korraldaja: false, reisija });
  const n = await pool.query(`SELECT COUNT(*)::int AS n FROM reis_reisid r WHERE ${OMANIK_SQL}=$1`, [kas]);
  res.json({ ok: true, lubatud: true, korraldaja: true, reise: n.rows[0].n, reisija });
});

// ══ REISIJA ═══════════════════════════════════════════════════════════════
router.use(async (req, res, next) => {
  const voti = req.headers['x-reis-voti'];
  const keeld = () => res.status(403).json({ ok: false, lukus: true, veateade: 'See link ei kehti enam. Küsi korraldajalt uus link.' });
  if (!onVoti(voti)) return keeld();
  try {
    const r = await pool.query(`SELECT i.id, i.nimi, i.ajavoond, i.push IS NOT NULL AS teavitused, i.faktid, r.id AS reis_id, r.nimi AS reis_nimi,
        to_char(r.algus,'YYYY-MM-DD') AS algus, to_char(r.lopp,'YYYY-MM-DD') AS lopp, r.valuutad, r.kaas_url
      FROM reis_inimesed i JOIN reis_reisid r ON r.id=i.reis_id WHERE i.voti=$1 AND i.aktiivne`, [voti]);
    if (!r.rows.length) return keeld();
    req.mina = r.rows[0];
    next();
  } catch (e) { next(e); }
});

const KULU_VALJAD = `k.kid, to_char(k.kuupaev,'YYYY-MM-DD') AS kuupaev, k.aeg, k.summa::float AS summa, k.valuuta, k.summa_eur::float AS summa_eur,
  k.eur_kasitsi, k.kategooria, k.kirjeldus, k.ettemaks, k.lat, k.lng, k.koht, k.foto_url, k.lennud, i.nimi AS kes`;
const KOHA_VALJAD = `k.kid, to_char(k.kuupaev,'YYYY-MM-DD') AS kuupaev, k.aeg, k.lat, k.lng, k.koht, k.kommentaar, k.foto_url, i.nimi AS kes`;
async function laeAndmed(reisId) {
  const [kulud, kohad, pildid] = await Promise.all([
    pool.query(`SELECT ${KULU_VALJAD} FROM reis_kulud k JOIN reis_inimesed i ON i.id=k.inimene_id
      WHERE k.reis_id=$1 AND NOT k.kustutatud ORDER BY k.kuupaev, k.aeg`, [reisId]),
    pool.query(`SELECT ${KOHA_VALJAD} FROM reis_kohad k JOIN reis_inimesed i ON i.id=k.inimene_id
      WHERE k.reis_id=$1 AND NOT k.kustutatud ORDER BY k.kuupaev, k.aeg`, [reisId]),
    pool.query(`SELECT p.kid, p.kirje_kid, p.url, p.laius, p.korgus, p.tehtud, p.tarn, p.tyyp, p.kestus, i.nimi AS kes FROM reis_pildid p JOIN reis_inimesed i ON i.id=p.inimene_id
      WHERE p.reis_id=$1 AND NOT p.kustutatud ORDER BY p.id`, [reisId])
  ]);
  const olemas = new Set(kulud.rows.concat(kohad.rows).map(x => x.kid)); // kustutatud kirje pilte ei näidata
  return { kulud: kulud.rows, kohad: kohad.rows, pildid: pildid.rows.filter(x => olemas.has(x.kirje_kid)), info: await laeInfo(reisId) };
}

// ── INFONURK ─────────────────────────────────────────────────────────────
const INFO_KAT = ['tahtis', 'pyhad', 'hinnad', 'ilm', 'tervis', 'dokumendid', 'transport', 'soovitus', 'muu'];
const INFO_VALJAD = `x.id, x.tekst, x.kategooria, to_char(x.algus,'YYYY-MM-DD') AS algus, to_char(x.lopp,'YYYY-MM-DD') AS lopp, x.link, x.tahtis, x.loodud, i.nimi AS kes`;
async function laeInfo(reisId) {
  const r = await pool.query(`SELECT ${INFO_VALJAD} FROM reis_info x LEFT JOIN reis_inimesed i ON i.id=x.inimene_id
    WHERE x.reis_id=$1 AND NOT x.kustutatud ORDER BY x.tahtis DESC, x.algus NULLS LAST, x.loodud DESC`, [reisId]);
  return r.rows;
}
function infoVorm(b) {
  const t = tekst(b.tekst, 1000);
  if (!t) return { viga: 'Kirjuta infokild' };
  let algus = b.algus ? puhasKuupaev(b.algus) : null, lopp = b.lopp ? puhasKuupaev(b.lopp) : null;
  if (!algus && lopp) { algus = lopp; }
  if (algus && lopp && lopp < algus) [algus, lopp] = [lopp, algus];
  let link = String(b.link || '').trim().slice(0, 300);
  if (link && !/^https:\/\/[^\s<>"']+$/i.test(link)) { if (/^[a-z0-9.-]+\.[a-z]{2,}(\/[^\s<>"']*)?$/i.test(link)) link = 'https://' + link; else return { viga: 'Link peab algama https://' }; }
  return { tekst: t, kategooria: INFO_KAT.includes(b.kategooria) ? b.kategooria : 'muu', algus, lopp: lopp || null, link, tahtis: jah(b.tahtis) };
}
router.get('/info', async (req, res) => res.json({ ok: true, info: await laeInfo(req.mina.reis_id) }));
router.post('/info', async (req, res) => {
  const v = infoVorm(req.body || {});
  if (v.viga) return res.json({ ok: false, veateade: v.viga });
  const n = await pool.query('SELECT COUNT(*)::int AS n FROM reis_info WHERE reis_id=$1 AND NOT kustutatud', [req.mina.reis_id]);
  if (n.rows[0].n >= 300) return res.json({ ok: false, veateade: 'Infonurk on täis (300 kirjet)' });
  await pool.query(`INSERT INTO reis_info (reis_id, inimene_id, tekst, kategooria, algus, lopp, link, tahtis) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [req.mina.reis_id, req.mina.id, v.tekst, v.kategooria, v.algus, v.lopp, v.link, v.tahtis]);
  res.json({ ok: true, info: await laeInfo(req.mina.reis_id) });
});
router.put('/info/:id(\\d+)', async (req, res) => {
  const b = req.body || {};
  const r = await pool.query('SELECT * FROM reis_info WHERE id=$1 AND reis_id=$2 AND NOT kustutatud', [req.params.id, req.mina.reis_id]);
  if (!r.rows.length) return res.status(404).json({ ok: false, veateade: 'Ei leitud' });
  if (Object.keys(b).length === 1 && 'tahtis' in b) {
    await pool.query('UPDATE reis_info SET tahtis=$1, muudetud=NOW() WHERE id=$2', [jah(b.tahtis), req.params.id]);
  } else {
    const v = infoVorm(b);
    if (v.viga) return res.json({ ok: false, veateade: v.viga });
    await pool.query('UPDATE reis_info SET tekst=$1, kategooria=$2, algus=$3, lopp=$4, link=$5, tahtis=$6, muudetud=NOW() WHERE id=$7',
      [v.tekst, v.kategooria, v.algus, v.lopp, v.link, v.tahtis, req.params.id]);
  }
  res.json({ ok: true, info: await laeInfo(req.mina.reis_id) });
});
router.delete('/info/:id(\\d+)', async (req, res) => {
  await pool.query('UPDATE reis_info SET kustutatud=true, muudetud=NOW() WHERE id=$1 AND reis_id=$2', [req.params.id, req.mina.reis_id]);
  res.json({ ok: true, info: await laeInfo(req.mina.reis_id) });
});

router.get('/andmed', async (req, res) => {
  const m = req.mina, tz = String(req.query.tz || '');
  pool.query('UPDATE reis_inimesed SET viimati=NOW(), ajavoond=$1 WHERE id=$2', [onAjavoond(tz) ? tz : m.ajavoond, m.id]).catch(() => {});
  const a = await laeAndmed(m.reis_id);
  const tana = kohalik(onAjavoond(tz) ? tz : m.ajavoond).kuupaev;
  const reisijad = (await pool.query('SELECT nimi FROM reis_inimesed WHERE reis_id=$1 AND aktiivne ORDER BY id', [m.reis_id])).rows.map(x => x.nimi);
  res.set('Cache-Control', 'no-store').json({
    ok: true, versioon: VERSIOON, mina: m.nimi, teavitused: m.teavitused,
    fakt: m.faktid ? faktPaevaks(m.algus, kohalik('Europe/Tallinn').kuupaev) : null,
    reis: { nimi: m.reis_nimi, algus: m.algus, lopp: m.lopp, valuutad: m.valuutad.split(','), kaas: m.kaas_url || '' },
    reisijad,
    kursid: await kursid(tana), ...a
  });
});

// Kontrollib kulu välju. Tagastab { viga } või väljad.
async function kuluVorm(b, m) {
  const summa = r2(arv(b.summa));
  if (!(summa > 0) || summa > 1e9) return { viga: 'Summa peab olema suurem kui 0.' };
  const kuupaev = puhasKuupaev(b.kuupaev);
  if (!kuupaev) return { viga: 'Kuupäev puudub.' };
  const valuuta = String(b.valuuta || 'EUR').toUpperCase().slice(0, 3);
  const k = await kursid(kuupaev);
  let eur = r2(arv(b.summa_eur));
  const kasitsi = valuuta !== 'EUR' && eur > 0;
  if (!kasitsi) {
    if (!(k[valuuta] > 0)) return { viga: `Valuuta ${valuuta} kurssi ei leitud — kirjuta eurosumma käsitsi.` };
    eur = r2(summa / k[valuuta]);
  }
  return {
    summa, kuupaev, valuuta, eur, kasitsi,
    kategooria: KATEGOORIAD[b.kategooria] ? b.kategooria : 'muu',
    kirjeldus: tekst(b.kirjeldus, 300), ettemaks: jah(b.ettemaks), lennud: lennuVorm(b.lennud)
  };
}
// Lennuplaan: [{ kp:'YYYY-MM-DD', a:'TLL', v:'10:05', b:'HEL', s:'10:40', p:0, nr:'AY1016' }], p = mitu päeva hiljem saabub
function lennuVorm(x) {
  if (typeof x === 'string') { try { x = JSON.parse(x); } catch (e) { return null; } }
  if (!Array.isArray(x)) return null;
  const aeg = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '') ? t : null;
  const l = x.slice(0, 12).map(y => y && {
    kp: puhasKuupaev(y.kp), a: String(y.a || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3), b: String(y.b || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3),
    v: aeg(y.v), s: aeg(y.s), p: Math.max(0, Math.min(2, parseInt(y.p, 10) || 0)), nr: String(y.nr || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').slice(0, 8)
  }).filter(y => y && y.kp && y.a.length === 3 && y.b.length === 3 && y.v && y.s);
  l.sort((a, b) => (a.kp + a.v) < (b.kp + b.v) ? -1 : 1);
  return l.length ? JSON.stringify(l) : null;
}

async function juba(tabel, kid, reisId) {
  const r = await pool.query(`SELECT reis_id FROM ${tabel} WHERE kid=$1`, [kid]);
  if (!r.rows.length) return null;
  return r.rows[0].reis_id === reisId ? 'olemas' : 'voora';
}

router.post('/kulud', upload.single('foto'), async (req, res) => {
  const b = req.body, m = req.mina;
  if (!onKid(b.kid)) return res.status(400).json({ ok: false, veateade: 'Vigane kirje' });
  const on = await juba('reis_kulud', b.kid, m.reis_id);
  if (on === 'olemas') return res.json({ ok: true, juba: true });
  if (on) return res.status(400).json({ ok: false, veateade: 'Vigane kirje' });
  const v = await kuluVorm(b, m);
  if (v.viga) return res.status(400).json({ ok: false, veateade: v.viga });
  // Pilt ei tohi kulu salvestamist nurjata: kui pilditeenus ei vasta, jääb kulu ikka alles.
  let pilt = null, piltViga = false;
  if (req.file) { try { pilt = await laePilv(req.file); } catch (e) { piltViga = true; console.error('Reis: pilt:', (e && e.message) || e); } }
  const g = koord(b.lat, b.lng);
  const r = await pool.query(`INSERT INTO reis_kulud
      (kid, reis_id, inimene_id, kuupaev, aeg, summa, valuuta, summa_eur, eur_kasitsi, kategooria, kirjeldus, ettemaks, lat, lng, foto_url, foto_public_id, lennud)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (kid) DO NOTHING RETURNING id`,
    [b.kid, m.reis_id, m.id, v.kuupaev, ajaks(b.aeg), v.summa, v.valuuta, v.eur, v.kasitsi, v.kategooria, v.kirjeldus, v.ettemaks,
      g && g.lat, g && g.lng, pilt && pilt.secure_url, pilt && pilt.public_id, v.lennud]);
  if (r.rows[0] && g) taidaKoht('reis_kulud', r.rows[0].id, g.lat, g.lng);
  res.json({ ok: true, piltViga });
});
router.put('/kulud/:kid', async (req, res) => {
  const v = await kuluVorm(req.body, req.mina);
  if (v.viga) return res.status(400).json({ ok: false, veateade: v.viga });
  const r = await pool.query(`UPDATE reis_kulud SET summa=$1, valuuta=$2, summa_eur=$3, eur_kasitsi=$4, kategooria=$5, kirjeldus=$6, ettemaks=$7, kuupaev=$8, koht=$9, lennud=$12
    WHERE kid=$10 AND reis_id=$11 AND NOT kustutatud`,
    [v.summa, v.valuuta, v.eur, v.kasitsi, v.kategooria, v.kirjeldus, v.ettemaks, v.kuupaev, tekst(req.body.koht, 200), req.params.kid, req.mina.reis_id, v.lennud]);
  if (!r.rowCount) return res.status(404).json({ ok: false, veateade: 'Kulu ei leitud' });
  res.json({ ok: true });
});
router.delete('/kulud/:kid', async (req, res) => {
  await pool.query('UPDATE reis_kulud SET kustutatud=true WHERE kid=$1 AND reis_id=$2', [req.params.kid, req.mina.reis_id]);
  res.json({ ok: true });
});

router.post('/kohad', upload.single('foto'), async (req, res) => {
  const b = req.body, m = req.mina, g = koord(b.lat, b.lng), kuupaev = puhasKuupaev(b.kuupaev);
  if (!onKid(b.kid) || !kuupaev) return res.status(400).json({ ok: false, veateade: 'Vigane kirje' });
  // Mälestus (pildid ja lause) võib olla ilma asukohata, "Olen siin" mitte.
  if (!g && !jah(b.malestus)) return res.status(400).json({ ok: false, veateade: 'Asukoht puudub' });
  const on = await juba('reis_kohad', b.kid, m.reis_id);
  if (on === 'olemas') return res.json({ ok: true, juba: true });
  if (on) return res.status(400).json({ ok: false, veateade: 'Vigane kirje' });
  let pilt = null, piltViga = false;
  if (req.file) { try { pilt = await laePilv(req.file); } catch (e) { piltViga = true; console.error('Reis: pilt:', (e && e.message) || e); } }
  const r = await pool.query(`INSERT INTO reis_kohad (kid, reis_id, inimene_id, kuupaev, aeg, lat, lng, kommentaar, foto_url, foto_public_id, koht)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (kid) DO NOTHING RETURNING id`,
    [b.kid, m.reis_id, m.id, kuupaev, ajaks(b.aeg), g && g.lat, g && g.lng, tekst(b.kommentaar, 500), pilt && pilt.secure_url, pilt && pilt.public_id, tekst(b.koht, 200)]);
  if (r.rows[0] && g) taidaKoht('reis_kohad', r.rows[0].id, g.lat, g.lng);
  res.json({ ok: true, piltViga });
});
router.put('/kohad/:kid', async (req, res) => {
  const r = await pool.query('UPDATE reis_kohad SET kommentaar=$1 WHERE kid=$2 AND reis_id=$3 AND NOT kustutatud', [tekst(req.body.kommentaar, 500), req.params.kid, req.mina.reis_id]);
  if (!r.rowCount) return res.status(404).json({ ok: false, veateade: 'Kohta ei leitud' });
  res.json({ ok: true });
});
router.delete('/kohad/:kid', async (req, res) => {
  await pool.query('UPDATE reis_kohad SET kustutatud=true WHERE kid=$1 AND reis_id=$2', [req.params.kid, req.mina.reis_id]);
  res.json({ ok: true });
});

// ── REISIPILDID: kuni 10 iga kulu, koha või mälestuse kohta. Tšekk on kulu enda küljes (foto_url). ──
// Video tuleb ainult hetkele (reis_kohad). Tärn = "Lisa reisifilmi" — ka ainult hetke piltidele ja videotele,
// nii ei satu kulu tšekk ega kulu juurde lisatud pilt kunagi reisifilmi.
router.post('/pildid', (req, res, next) => uploadMeedia.single('foto')(req, res, e => {
  if (!e) return next();
  res.status(e.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ ok: false, veateade: e.code === 'LIMIT_FILE_SIZE' ? `Fail on liiga suur (kuni ${VIDEO_MB} MB). Lõika video lühemaks.` : 'Ainult pildid või videod' });
}), async (req, res) => {
  const b = req.body, m = req.mina;
  if (!onKid(b.kid) || !onKid(b.kirje_kid) || !req.file) return res.status(400).json({ ok: false, veateade: 'Vigane pilt' });
  const video = req.file.mimetype.startsWith('video/');
  const on = await juba('reis_pildid', b.kid, m.reis_id);
  if (on === 'olemas') return res.json({ ok: true, juba: true });
  if (on) return res.status(400).json({ ok: false, veateade: 'Vigane pilt' });
  const k = await pool.query(`SELECT kustutatud, 'kulu' AS t FROM reis_kulud WHERE kid=$1 AND reis_id=$2
    UNION ALL SELECT kustutatud, 'hetk' FROM reis_kohad WHERE kid=$1 AND reis_id=$2`, [b.kirje_kid, m.reis_id]);
  if (!k.rows.length || k.rows[0].kustutatud) return res.status(404).json({ ok: false, kadunud: true, veateade: 'Pildi kirjet ei leitud' });
  const hetk = k.rows[0].t === 'hetk';
  if (video && !hetk) return res.status(400).json({ ok: false, veateade: 'Video saab lisada ainult hetkele' });
  const n = await pool.query('SELECT COUNT(*)::int AS n FROM reis_pildid WHERE kirje_kid=$1 AND NOT kustutatud', [b.kirje_kid]);
  if (n.rows[0].n >= PILTE_KIRJES) return res.status(400).json({ ok: false, veateade: `Ühel sisestusel saab olla kuni ${PILTE_KIRJES} pilti.` });
  let pilt;
  try { pilt = await laePilv(req.file); } catch (e) {
    console.error('Reis: pilt:', (e && e.message) || e);
    return res.status(502).json({ ok: false, veateade: 'Pilti ei saanud praegu salvestada' });
  }
  const tehtud = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(b.tehtud || '') ? b.tehtud : '';
  await pool.query(`INSERT INTO reis_pildid (kid, reis_id, inimene_id, kirje_kid, url, public_id, laius, korgus, tehtud, tyyp, kestus, tarn)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (kid) DO NOTHING`,
    [b.kid, m.reis_id, m.id, b.kirje_kid, pilt.secure_url, pilt.public_id, pilt.width || null, pilt.height || null, tehtud,
      video ? 'video' : 'pilt', video && pilt.duration ? pilt.duration : null, hetk && jah(b.tarn)]);
  res.json({ ok: true });
});
// Tärn = "Lisa reisifilmi" (filmi teeb teine etapp). Ainult hetke pildil/videol, mitte kulu juures.
router.put('/pildid/:kid', async (req, res) => {
  const r = await pool.query(`UPDATE reis_pildid p SET tarn=$1 WHERE p.kid=$2 AND p.reis_id=$3
      AND EXISTS (SELECT 1 FROM reis_kohad k WHERE k.kid=p.kirje_kid AND k.reis_id=p.reis_id)`, [jah(req.body.tarn), req.params.kid, req.mina.reis_id]);
  if (!r.rowCount) return res.status(400).json({ ok: false, veateade: 'Reisifilmi saab lisada ainult hetke pilte ja videoid' });
  res.json({ ok: true });
});
// Kaanepilt avalehel (iga reisija saab vahetada)
router.post('/kaas', upload.single('foto'), async (req, res) => {
  if (!req.file || !req.file.mimetype.startsWith('image/')) return res.status(400).json({ ok: false, veateade: 'Vali pilt' });
  let pilt;
  try { pilt = await laePilv(req.file); } catch (e) { return res.status(502).json({ ok: false, veateade: 'Pilti ei saanud praegu salvestada' }); }
  const vana = await pool.query('SELECT kaas_public_id FROM reis_reisid WHERE id=$1', [req.mina.reis_id]);
  await pool.query('UPDATE reis_reisid SET kaas_url=$1, kaas_public_id=$2 WHERE id=$3', [pilt.secure_url, pilt.public_id, req.mina.reis_id]);
  const vid = vana.rows[0] && vana.rows[0].kaas_public_id;
  if (vid) getCloudinary().uploader.destroy(vid).catch(() => {});
  res.json({ ok: true, url: pilt.secure_url });
});
router.delete('/pildid/:kid', async (req, res) => {
  await pool.query('UPDATE reis_pildid SET kustutatud=true WHERE kid=$1 AND reis_id=$2', [req.params.kid, req.mina.reis_id]);
  res.json({ ok: true });
});

// ── AI loeb tšeki või pileti ──
const JUHIS = (m) => `Sa vaatad reisil tehtud kulu tõendit: poe- või restoranitšekk, arve, hotelli broneering või lennupilet. See võib olla tai, malai, inglise või muus keeles. Reis: ${m.reis_nimi}, ${m.algus} kuni ${m.lopp}.
Vasta AINULT JSON-objektiga, ilma muu tekstita:
{"summa": <tegelikult makstud LÕPPSUMMA, number>, "valuuta": "<3-täheline kood, nt THB, MYR, EUR>", "kuupaev": "YYYY-MM-DD", "kirjeldus": "<lühike eesti keeles: mis ja kus, kuni 60 märki, nt 'Lõuna, Kata Seafood'>", "kategooria": "<üks: sook, pood, transport, majutus, elamused, ostud, lennud, muu>", "lennud": [{"kp": "YYYY-MM-DD väljumise päev", "a": "väljumise lennujaama 3-täheline kood", "v": "HH:MM väljumine kohaliku aja järgi", "b": "saabumise lennujaama kood", "s": "HH:MM saabumine kohaliku aja järgi", "p": <0, või 1 kui saabub järgmisel päeval (+1)>, "nr": "lennunumber kui on, nt AY141"}]}
Reeglid:
- summa on see, mis päriselt maksti (koos maksude ja teenustasuga). Antud sularaha ja tagasiraha EI OLE summa.
- Loe numbrid märk-märgilt. Ära arvuta ümber teise valuutasse.
- Tai numbrid ๐๑๒๓๔๕๖๗๘๙ kirjuta tavaliste numbritena.
- Tai tšekil on aasta sageli budistlik (nt 2570 või 70). Lahuta sellest 543, nii et 2570 = 2027.
- sook = restoran, kohvik, tänavatoit; pood = supermarket, 7-Eleven; transport = takso, Grab, buss, praam, rendiauto, kütus; elamused = piletid, ekskursioonid, massaaž; lennud = lennupiletid.
- lennupileti või broneeringu puhul on kuupaev MAKSMISE päev, kui see on kirjas, muidu tühi.
- lennud täida AINULT lennupileti, broneeringu või lennuplaani puhul: iga lennulõik eraldi rida, ka ümberistumised ja tagasilend. Muidu tühi massiiv [].
- Kui midagi ei leia: tekst tühjaks, summa 0.`;

router.post('/loe', aiFailid(upload), async (req, res) => {
  const m = req.mina;
  const n = await pool.query(`SELECT COUNT(*)::int AS n FROM reis_ai_logi WHERE reis_id=$1 AND aeg > NOW() - INTERVAL '24 hours'`, [m.reis_id]);
  if (n.rows[0].n >= AI_PIIR_PAEVAS) return res.json({ ok: false, veateade: 'Tänane tšekkide lugemise piir on täis — sisesta summa käsitsi.' });
  await pool.query('INSERT INTO reis_ai_logi (reis_id) VALUES ($1)', [m.reis_id]);
  const v = await loeDokument(req, JUHIS(m), { maxTokens: 1200 });
  if (!v.ok) return res.json(v);
  const x = v.valjad;
  let kp = String(x.kuupaev || '');
  const aasta = parseInt(kp.slice(0, 4), 10);
  if (aasta > 2400) kp = (aasta - 543) + kp.slice(4);
  kp = puhasKuupaev(kp);
  // Valesti loetud kuupäev (üle 2 aasta vana või tulevikus) jäetakse tühjaks — siis jääb vormi tänane päev.
  if (kp && Math.abs(new Date(kp) - Date.now()) > 730 * 864e5) kp = '';
  if (kp && new Date(kp) - Date.now() > 2 * 864e5) kp = '';
  const summa = r2(arv(x.summa)), lennud = JSON.parse(lennuVorm(x.lennud) || '[]');
  if (req.query.lennud && lennud.length) return res.json({ ok: true, lennud });   // ainult lennuplaan olemasolevale piletile
  if (!(summa > 0)) return res.json({ ok: false, veateade: 'Summat ei õnnestunud lugeda — sisesta käsitsi.' });
  const val = String(x.valuuta || '').toUpperCase();
  res.json({
    ok: true, summa, valuuta: /^[A-Z]{3}$/.test(val) ? val : '', kuupaev: kp,
    kirjeldus: tekst(x.kirjeldus, 100), kategooria: KATEGOORIAD[x.kategooria] ? x.kategooria : '', lennud
  });
});

// ── Excel ──
router.get('/excel', async (req, res) => {
  const ExcelJS = require('exceljs');
  const m = req.mina, a = await laeAndmed(m.reis_id);
  const kp = s => new Date(s + 'T00:00:00Z');
  const t = s => s || '';
  const wb = new ExcelJS.Workbook();
  const pais = (ws) => {
    const r = ws.getRow(1);
    r.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B4F55' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  };
  const k = wb.addWorksheet('Kulud');
  k.columns = [
    { header: 'Kuupäev', key: 'kuupaev', width: 12, style: { numFmt: 'dd.mm.yyyy' } }, { header: 'Kategooria', key: 'kat', width: 16 },
    { header: 'Kirjeldus', key: 'kirj', width: 34 }, { header: 'Koht', key: 'koht', width: 28 }, { header: 'Kes', key: 'kes', width: 10 },
    { header: 'Summa', key: 'summa', width: 12, style: { numFmt: '#,##0.00' } }, { header: 'Valuuta', key: 'val', width: 9 },
    { header: 'EUR', key: 'eur', width: 12, style: { numFmt: '#,##0.00 "€"' } }, { header: 'Ettemaks', key: 'ette', width: 10 }, { header: 'Tšekk', key: 'foto', width: 12 }
  ];
  a.kulud.forEach(x => k.addRow({
    kuupaev: kp(x.kuupaev), kat: KATEGOORIAD[x.kategooria] || x.kategooria, kirj: t(x.kirjeldus), koht: t(x.koht), kes: x.kes, summa: x.summa, val: x.valuuta,
    eur: x.summa_eur, ette: x.ettemaks ? 'jah' : '', foto: x.foto_url ? { text: 'Ava', hyperlink: x.foto_url } : ''
  }));
  pais(k);
  const viim = a.kulud.length + 1;
  k.autoFilter = { from: 'A1', to: { row: viim, column: 10 } };
  const kokkuEur = r2(a.kulud.reduce((s, x) => s + x.summa_eur, 0));
  const rk = k.addRow({ kat: 'KOKKU', eur: a.kulud.length ? { formula: `SUBTOTAL(9,H2:H${viim})`, result: kokkuEur } : 0 });
  rk.font = { bold: true };

  const s = wb.addWorksheet('Kokkuvõte');
  s.columns = [{ header: m.reis_nimi, key: 'n', width: 28 }, { header: 'EUR', key: 'e', width: 14, style: { numFmt: '#,##0.00 "€"' } }];
  const grupp = f => { const o = {}; a.kulud.forEach(x => { const v = f(x); o[v] = r2((o[v] || 0) + x.summa_eur); }); return o; };
  const plokk = (nimi, o) => { s.addRow({}); s.addRow({ n: nimi }).font = { bold: true }; Object.entries(o).forEach(([n, e]) => s.addRow({ n, e })); };
  s.addRow({ n: 'KOKKU', e: kokkuEur }).font = { bold: true };
  plokk('Kategooriad', Object.fromEntries(Object.entries(grupp(x => KATEGOORIAD[x.kategooria] || x.kategooria)).sort((x, y) => y[1] - x[1])));
  plokk('Ettemaksud ja kohapeal', grupp(x => x.ettemaks ? 'Ettemaksud' : 'Kohapeal'));
  plokk('Päevad (ilma ettemaksudeta)', (() => { const o = {}; a.kulud.filter(x => !x.ettemaks).forEach(x => { const d = x.kuupaev.split('-').reverse().join('.'); o[d] = r2((o[d] || 0) + x.summa_eur); }); return o; })());
  plokk('Kes sisestas', grupp(x => x.kes));
  pais(s);

  const h = wb.addWorksheet('Kohad');
  h.columns = [
    { header: 'Kuupäev', key: 'kuupaev', width: 12, style: { numFmt: 'dd.mm.yyyy' } }, { header: 'Koht', key: 'koht', width: 34 }, { header: 'Kommentaar', key: 'kom', width: 40 },
    { header: 'Kes', key: 'kes', width: 10 }, { header: 'Kaart', key: 'kaart', width: 10 }, { header: 'Pilt', key: 'foto', width: 10 }
  ];
  a.kohad.forEach(x => h.addRow({
    kuupaev: kp(x.kuupaev), koht: t(x.koht), kom: t(x.kommentaar), kes: x.kes,
    kaart: x.lat != null ? { text: 'Ava', hyperlink: `https://www.google.com/maps?q=${x.lat},${x.lng}` } : '', foto: x.foto_url ? { text: 'Ava', hyperlink: x.foto_url } : ''
  }));
  pais(h);

  const pl = wb.addWorksheet('Pildid');
  pl.columns = [
    { header: 'Kuupäev', key: 'kuupaev', width: 12, style: { numFmt: 'dd.mm.yyyy' } }, { header: 'Mis', key: 'mis', width: 34 }, { header: 'Koht', key: 'koht', width: 30 },
    { header: 'Kes', key: 'kes', width: 10 }, { header: 'Parim', key: 'tarn', width: 8 }, { header: 'Pilt', key: 'pilt', width: 8 }
  ];
  const kirjed = {};
  a.kulud.concat(a.kohad).forEach(x => { kirjed[x.kid] = x; });
  a.pildid.forEach(x => {
    const y = kirjed[x.kirje_kid];
    pl.addRow({ kuupaev: kp(y.kuupaev), mis: y.kommentaar || y.kirjeldus || KATEGOORIAD[y.kategooria] || '', koht: y.koht, kes: x.kes, tarn: x.tarn ? '★' : '', pilt: { text: 'Ava', hyperlink: x.url } });
  });
  pais(pl);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', 'attachment; filename="reis.xlsx"');
  await wb.xlsx.write(res);
  res.end();
});

// ── Hommikune fakt enne reisi ──
function faktPaevaks(algus, kuupaev) {
  if (!kuupaev || !FAKTID[kuupaev] || kuupaev > algus) return null;
  const n = Math.round((Date.parse(algus) - Date.parse(kuupaev)) / 864e5);
  return { kuupaev, pealkiri: n === 0 ? '✈️ Täna on see päev!' : n === 1 ? '☀️ Homme lendame!' : `☀️ ${n} päeva reisini`, tekst: FAKTID[kuupaev] };
}
async function saadaFaktid(saada, nyyd) {
  const k = nyyd || kohalik('Europe/Tallinn');
  if (k.tund !== FAKTI_KELL || !FAKTID[k.kuupaev]) return;
  const r = await pool.query(`SELECT i.*, to_char(r.algus,'YYYY-MM-DD') AS algus FROM reis_inimesed i JOIN reis_reisid r ON r.id=i.reis_id
    WHERE i.aktiivne AND i.faktid AND i.push IS NOT NULL AND r.algus >= $1::date`, [k.kuupaev]);
  for (const i of r.rows) {
    const f = faktPaevaks(i.algus, k.kuupaev);
    if (!f) continue;
    const b = await pool.query(`UPDATE reis_inimesed SET viimane_fakt=$1 WHERE id=$2 AND (viimane_fakt IS NULL OR viimane_fakt < $1) RETURNING id`, [k.kuupaev, i.id]);
    if (b.rowCount) await (saada || saadaPush)(i, f.pealkiri, f.tekst);
  }
}

// ── Õhtune meeldetuletus ──
router.post('/push', async (req, res) => {
  const s = req.body.subscription;
  if (!s || !/^https:\/\//.test(s.endpoint || '')) return res.status(400).json({ ok: false, veateade: 'Teavitusi ei saanud lubada' });
  await pool.query('UPDATE reis_inimesed SET push=$1 WHERE id=$2', [JSON.stringify(s), req.mina.id]);
  res.json({ ok: true });
});
const puhas = v => (v || '').trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function saadaPush(inimene, title, body) {
  try {
    webpush.setVapidDetails('mailto:info@royalco.ee', puhas(process.env.VAPID_PUBLIC_KEY), puhas(process.env.VAPID_PRIVATE_KEY));
    await webpush.sendNotification(inimene.push, JSON.stringify({ title, body, url: '/reis/' + inimene.voti }));
    return true;
  } catch (e) {
    console.error('Reis: teavitus:', e.message);
    if (e.statusCode === 410 || e.statusCode === 404) await pool.query('UPDATE reis_inimesed SET push=NULL WHERE id=$1', [inimene.id]);
  }
}
// Kord minutis: kellel on kohalik kell 21 ja reis käib, saab teate (üks kord päevas).
async function kontrolli(saada) {
  try {
    await valmis();
    await saadaFaktid(saada);
    const r = await pool.query(`SELECT i.*, to_char(r.algus,'YYYY-MM-DD') AS algus, to_char(r.lopp,'YYYY-MM-DD') AS lopp
      FROM reis_inimesed i JOIN reis_reisid r ON r.id=i.reis_id WHERE i.aktiivne AND i.push IS NOT NULL
        AND CURRENT_DATE BETWEEN r.algus - 1 AND r.lopp + 1`);
    for (const i of r.rows) {
      const k = kohalik(i.ajavoond);
      if (k.tund !== MEELDETULETUS_KELL || k.kuupaev < i.algus || k.kuupaev > i.lopp) continue;
      const b = await pool.query(`UPDATE reis_inimesed SET viimane_teade=$1 WHERE id=$2 AND (viimane_teade IS NULL OR viimane_teade < $1) RETURNING id`, [k.kuupaev, i.id]);
      if (!b.rowCount) continue;
      const s = (await pool.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(summa_eur),0)::float AS eur FROM reis_kulud
        WHERE reis_id=$1 AND kuupaev=$2 AND NOT kustutatud AND NOT ettemaks`, [i.reis_id, k.kuupaev])).rows[0];
      const eur = s.eur.toFixed(2).replace('.', ',');
      await (saada || saadaPush)(i, '🌴 Kas tänased kulud on kirjas?',
        s.n ? `Täna kirjas ${s.n} kulu, kokku ${eur} €. Kas midagi jäi puudu?` : 'Täna pole veel ühtegi kulu kirjas.');
    }
  } catch (e) { console.error('Reis: meeldetuletus:', e.message); }
}
function kaivita() { setInterval(() => kontrolli(), 60 * 1000); }

// Avakuva ikooni kirjeldus — start_url sisaldab võtit, et ikoon avaks kohe õige inimese vaate.
function manifest(req, res) {
  if (!onVoti(req.params.voti)) return res.status(404).end();
  res.type('application/manifest+json').json({
    id: '/reis/', name: 'Reis', short_name: 'Reis', start_url: '/reis/' + req.params.voti, scope: '/reis/', display: 'standalone',
    background_color: '#0B3A42', theme_color: '#0B3A42', orientation: 'portrait',
    icons: [{ src: '/icons/reis-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icons/reis-512.png', sizes: '512x512', type: 'image/png' }]
  });
}

module.exports = router;
Object.assign(module.exports, { kaivita, kontrolli, saadaFaktid, manifest, valmis, onVoti });
