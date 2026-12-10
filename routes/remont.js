const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { pool } = require('../db');
const { lukusMinuteid, margiVale, margiOige, lukuTeade, valeTeade, turvalineVordlus } = require('../loginkaitse');
const { failiPais, onKuupaev } = require('../csvabi');
const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const { laadiPuhver } = require('../zipabi');
const { aiFailid, loeDokument, arv: aiArv, puhasKuupaev } = require('../ailugeja');

// ══════════════════════════════════════════════════════════════════════════
// TELJE 10 (koduremont) — naabriga jagatud remondi arvestus
//
// Kuidas see töötab:
//  * Töötajad panevad tunnid kirja TAVALISE töökirjena ettevõtte "TELJE 10" alla (nagu Lidl või
//    Cramo). Nii jõuab nende palk (tunnitasu määrab admin töötaja ettevõtete all) tavapärasesse
//    palgaarvestusse ja töötaja vaates ei muutu midagi.
//  * "Tööosa" on selle ettevõtte OBJEKT (nt "Ühine aed"). Igal tööosal on vaikimisi jaotus —
//    mitu protsenti sellest on naabri kanda (tabel remont_osad). Töötaja valib lihtsalt objekti.
//  * Admin saab üksiku töökirje jaotust eraldi muuta (tabel remont_too_jaotus).
//  * Materjalid (tšekid) on eraldi tabelis remont_kulud — jagatakse protsendi või summaga.
//  * Naaber logib sisse oma PIN-iga lehel /remont ja näeb kõike, aga muuta ei saa. Ta näeb ainult
//    talle esitatavat tunnihinda — töötajate tunnitasu siit moodulist üldse välja ei saadeta.
//
// Tabelid luuakse siin (mitte db.js-is), et moodul oleks iseseisev — sama muster mis routes/latvia.js.
// ══════════════════════════════════════════════════════════════════════════

const NAABRI_SESSIOON_PAEVI = 90;
const ETTEVOTTE_NIMI = 'TELJE 10';

function getCloudinary() {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
  });
  return cloudinary;
}

// Tšekk võib olla foto või PDF (nt e-poe arve).
const uploadDok = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/') || file.mimetype === 'application/pdf') cb(null, true);
    else cb(new Error('Ainult pildid või PDF-id!'));
  }
});

// ── TABELID ───────────────────────────────────────────────────────────────
// Luuakse esimesel päringul (mitte faili laadimisel), sest siis on põhitabelid (ettevotted,
// objektid, tookirjed) kindlasti juba olemas — ka täiesti tühjal andmebaasil.
let valmisLubadus = null;
function valmis() {
  if (!valmisLubadus) {
    valmisLubadus = looTabelid().catch((err) => {
      valmisLubadus = null; // järgmine päring proovib uuesti
      throw err;
    });
  }
  return valmisLubadus;
}

async function looTabelid() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS remont_seaded (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      ettevote_id INTEGER REFERENCES ettevotted(id),
      projekti_nimi VARCHAR(100) NOT NULL DEFAULT 'TELJE 10',
      minu_nimi VARCHAR(60) NOT NULL DEFAULT 'Ralf',
      naabri_nimi VARCHAR(60) NOT NULL DEFAULT 'Kerttu',
      tunnihind DECIMAL(10,2) NOT NULL DEFAULT 27,
      naabri_pin VARCHAR(20)
    );
    CREATE TABLE IF NOT EXISTS remont_osad (
      objekt_id INTEGER PRIMARY KEY REFERENCES objektid(id) ON DELETE CASCADE,
      naabri_protsent DECIMAL(5,2) NOT NULL DEFAULT 50
    );
    CREATE TABLE IF NOT EXISTS remont_too_jaotus (
      tookirje_id INTEGER PRIMARY KEY REFERENCES tookirjed(id) ON DELETE CASCADE,
      naabri_protsent DECIMAL(5,2) NOT NULL
    );
    CREATE TABLE IF NOT EXISTS remont_kulud (
      id SERIAL PRIMARY KEY,
      kuupaev DATE NOT NULL,
      kirjeldus TEXT NOT NULL,
      summa DECIMAL(10,2) NOT NULL,
      maksja VARCHAR(10) NOT NULL DEFAULT 'mina',
      jaotus VARCHAR(10) NOT NULL DEFAULT 'protsent',
      naabri_protsent DECIMAL(5,2),
      naabri_summa DECIMAL(10,2) NOT NULL DEFAULT 0,
      objekt_id INTEGER REFERENCES objektid(id) ON DELETE SET NULL,
      foto_url TEXT,
      foto_public_id TEXT,
      loodud TIMESTAMP DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS remont_maksed (
      id SERIAL PRIMARY KEY,
      kuupaev DATE NOT NULL,
      summa DECIMAL(10,2) NOT NULL,
      suund VARCHAR(10) NOT NULL DEFAULT 'naabrilt',
      kommentaar TEXT,
      loodud TIMESTAMP DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS remont_sessions (
      id SERIAL PRIMARY KEY,
      token VARCHAR(100) NOT NULL UNIQUE,
      loodud TIMESTAMP DEFAULT NOW()
    );
  `);
  // Tšeki read (tooted) ja seos Royal Paigalduse arvetega (arve_sisse).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS remont_kulu_read (
      id SERIAL PRIMARY KEY,
      kulu_id INTEGER NOT NULL REFERENCES remont_kulud(id) ON DELETE CASCADE,
      jrk INTEGER NOT NULL DEFAULT 0,
      nimetus TEXT NOT NULL,
      summa DECIMAL(10,2) NOT NULL,
      naabri_protsent DECIMAL(5,2) NOT NULL DEFAULT 0,
      naabri_summa DECIMAL(10,2) NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS remont_kulu_read_kulu_idx ON remont_kulu_read(kulu_id);
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS kaibemaks DECIMAL(10,2) NOT NULL DEFAULT 0;
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS foto_tyyp VARCHAR(10);
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS foto_arvest BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS arve_sisse_id INTEGER REFERENCES arve_sisse(id) ON DELETE SET NULL;
  `);
  // Töötajate lisatud tšekid: kes lisas, kuidas maksis (isiklik kaart -> kuluhüvitis arvetes,
  // oma ettevõtte kaart -> töötaja lisakulu), tšeki kogusumma ja read, mis olid töötaja enda ostud.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS remont_tsekk_lubatud (
      worker_id INTEGER PRIMARY KEY REFERENCES workers(id) ON DELETE CASCADE
    );
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS tootaja_id INTEGER REFERENCES workers(id) ON DELETE SET NULL;
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS tootaja_maksis VARCHAR(12);
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS tsekk_kokku DECIMAL(10,2);
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS oma_ostud JSONB;
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS lisakulu_id INTEGER REFERENCES lisakulud(id) ON DELETE SET NULL;
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS ule_vaadatud BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE remont_kulud ADD COLUMN IF NOT EXISTS arvetest_tulnud BOOLEAN NOT NULL DEFAULT false;
  `);
  // Tegevuste logi (vt logi() ja GET /logi) — Kerttu näeb, millal mida sisestati/muudeti.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS remont_logi (
      id SERIAL PRIMARY KEY,
      loodud TIMESTAMP NOT NULL DEFAULT NOW(),
      tyyp VARCHAR(20) NOT NULL,
      tegevus VARCHAR(20) NOT NULL,
      kes VARCHAR(80),
      kes_naabrile VARCHAR(80),
      pealkiri TEXT NOT NULL,
      detailid JSONB,
      summa DECIMAL(10,2),
      obj_id INTEGER,
      ainult_admin BOOLEAN NOT NULL DEFAULT false,
      admin_markus TEXT
    );
    CREATE INDEX IF NOT EXISTS remont_logi_loodud_idx ON remont_logi(loodud);
  `);
  await pool.query(`INSERT INTO remont_seaded (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
  // Ettevõte "TELJE 10" — selle alla teevad töötajad töökirjeid. Tüüp on 'muu', et ükski
  // olemasolev tüübipõhine erireegel (Lidl, Cramo lõunapaus jne) sellele ei rakenduks.
  const s = await pool.query(`SELECT ettevote_id FROM remont_seaded WHERE id=1`);
  if (!s.rows[0].ettevote_id) {
    const e = await pool.query(
      `INSERT INTO ettevotted (nimi, tyyp) VALUES ($1, 'muu')
       ON CONFLICT (nimi) DO UPDATE SET nimi = EXCLUDED.nimi RETURNING id`,
      [ETTEVOTTE_NIMI]
    );
    await pool.query(`UPDATE remont_seaded SET ettevote_id=$1 WHERE id=1`, [e.rows[0].id]);
  }
  // Ühekordne muudatus (08.10.2026): projekt ja ettevõte said nimeks "TELJE 10", teine osapool on
  // Kerttu ja tunnihind 27 €. Tehakse üks kord — hilisemad muudatused "Seaded" lehel jäävad kehtima.
  await pool.query(`ALTER TABLE remont_seaded ADD COLUMN IF NOT EXISTS versioon INTEGER NOT NULL DEFAULT 1`);
  const v = await pool.query(`SELECT versioon, ettevote_id FROM remont_seaded WHERE id=1`);
  if (v.rows[0].versioon < 2) {
    await pool.query(
      `UPDATE remont_seaded SET projekti_nimi='TELJE 10', minu_nimi='Ralf', naabri_nimi='Kerttu', tunnihind=27, versioon=2 WHERE id=1`
    );
    await pool.query(
      `UPDATE ettevotted SET nimi=$1 WHERE id=$2 AND NOT EXISTS (SELECT 1 FROM ettevotted WHERE nimi=$1)`,
      [ETTEVOTTE_NIMI, v.rows[0].ettevote_id]
    );
  }
  // Ühekordne (20.10.2026): tšekimoodul Rihole ja Vaikole. Hiljem muudetakse töötaja profiilis (Moodulid).
  if (v.rows[0].versioon < 3) {
    await pool.query(
      `INSERT INTO remont_tsekk_lubatud (worker_id)
       SELECT id FROM workers WHERE aktiivne=true AND (nimi ILIKE 'Riho%' OR nimi ILIKE 'Vaiko%')
       ON CONFLICT DO NOTHING`
    );
    await pool.query(`UPDATE remont_seaded SET versioon=3 WHERE id=1 AND versioon < 3`);
  }
  await pool.query(`DELETE FROM remont_sessions WHERE loodud < NOW() - INTERVAL '${NAABRI_SESSIOON_PAEVI} days'`);
}

router.use(async (req, res, next) => {
  try { await valmis(); next(); } catch (err) { next(err); }
});

// ── ÕIGUSED ───────────────────────────────────────────────────────────────
// Peaadmin tuvastatakse server.js-is (req.session.isAdmin). Naabri sessioon on oma tabelis.
async function leiaRoll(req) {
  if (req.session && req.session.isAdmin) return 'admin';
  const token = req.sessionToken;
  if (!token) return null;
  const r = await pool.query(
    `SELECT 1 FROM remont_sessions WHERE token=$1 AND loodud > NOW() - INTERVAL '${NAABRI_SESSIOON_PAEVI} days'`,
    [token]
  );
  return r.rows.length ? 'naaber' : null;
}

async function noudaVaatajat(req, res, next) {
  req.remontRoll = await leiaRoll(req);
  if (!req.remontRoll) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
  next();
}

function noudaAdmin(req, res, next) {
  if (!req.session || !req.session.isAdmin) return res.status(401).json({ ok: false, veateade: 'Admin õigused puuduvad' });
  next();
}

// ── ABIFUNKTSIOONID ───────────────────────────────────────────────────────
function r2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}
// "12,5" -> 12.5 ; tühi või vigane -> NaN
function loeArv(v) {
  if (v === null || v === undefined || String(v).trim() === '') return NaN;
  return parseFloat(String(v).replace(',', '.'));
}
function loeProtsent(v) {
  const p = loeArv(v);
  return Number.isFinite(p) && p >= 0 && p <= 100 ? r2(p) : null;
}
function kpEt(kp) {
  const o = String(kp || '').split('-');
  return o.length === 3 ? `${o[2]}.${o[1]}.${o[0]}` : String(kp || '');
}

// ── KERTTU EEST PEIDETUD TŠEKID ───────────────────────────────────────────
// Alates 10.12.2026 lisatud tšekke, mis on 100% Ralfi kulu, Kerttu ei näe (materjalid, logi, Excel, kogusumma).
// Kui tšekil on kasvõi üks rida Kerttu osaga või maksis Kerttu, on see tervikuna nähtav. Loeb lisamise aeg,
// mitte tšeki kuupäev; varem lisatud tšekid jäävad nähtavaks. Arvelduse saldot peitmine ei muuda.
const PEIDA_ALATES = '2026-12-10';
const PEIDUS_SQL = `(k.maksja <> 'naaber' AND COALESCE(k.naabri_summa, 0) = 0
  AND (k.loodud AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'Europe/Tallinn' >= TIMESTAMP '${PEIDA_ALATES} 00:00:00'
  AND NOT EXISTS (SELECT 1 FROM remont_kulu_read pr WHERE pr.kulu_id = k.id AND pr.naabri_summa <> 0))`;
async function onPeidus(id) {
  const r = await pool.query(`SELECT ${PEIDUS_SQL} AS peidus FROM remont_kulud k WHERE k.id=$1`, [id]);
  return !!(r.rows[0] && r.rows[0].peidus);
}
// Peidetud tšeki kustutamisel jäävad ka selle varasemad logiread ainult adminile.
async function peidaLogi(id) {
  await pool.query(`UPDATE remont_logi SET ainult_admin=true WHERE tyyp='kulu' AND obj_id=$1`, [id]);
}

// ── TEGEVUSTE LOGI ────────────────────────────────────────────────────────
// Iga muudatus TELJE 10 moodulis kirjutatakse remont_logi tabelisse. Kerttu näeb logi lehel "Logi".
// tyyp: 'kulu' | 'too' | 'makse' | 'jaotus' | 'seaded'; tegevus: 'lisas' | 'muutis' | 'kustutas' | 'kinnitas'
// kes_naabrile — kui Kerttule tuleb näidata teist nime (töötaja tšekk -> "Royal Paigaldus").
// ainult_admin — raamatupidamise sündmused (nt arvetesse lisamine), mida Kerttu ei näe.
// Logimise viga ei tohi kunagi põhitegevust katki teha.
async function logi(t) {
  try {
    await pool.query(
      `INSERT INTO remont_logi (loodud, tyyp, tegevus, kes, kes_naabrile, pealkiri, detailid, summa, obj_id, ainult_admin, admin_markus)
       VALUES (COALESCE($1, NOW()),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [t.aeg || null, t.tyyp, t.tegevus, t.kes || null, t.kes_naabrile || null, String(t.pealkiri || '').slice(0, 500),
       JSON.stringify((t.detailid || []).filter(Boolean)), Number.isFinite(t.summa) ? r2(t.summa) : null,
       t.obj_id || null, !!t.ainult_admin, t.admin_markus || null]);
  } catch (e) { console.error('TELJE 10 logi:', e.message); }
}
async function minuNimi() {
  try { const r = await pool.query(`SELECT minu_nimi, naabri_nimi FROM remont_seaded WHERE id=1`); return r.rows[0]; }
  catch (e) { return { minu_nimi: 'Ralf', naabri_nimi: 'Kerttu' }; }
}
const eur = (n) => (Number(n) || 0).toFixed(2).replace('.', ',') + ' €';
const prots = (p) => (p === null || p === undefined ? 'tööosa järgi' : String(r2(p)).replace('.', ',') + '%');
// Tšeki hetkeseis logi jaoks (enne ja pärast muutmist)
async function kuluSeis(id) {
  const k = await pool.query(
    `SELECT id, to_char(kuupaev,'YYYY-MM-DD') AS kuupaev, kirjeldus, summa, naabri_summa, maksja, tootaja_maksis,
            (SELECT COUNT(*) FROM remont_kulu_read r WHERE r.kulu_id = k.id) AS ridu
     FROM remont_kulud k WHERE id=$1`, [id]);
  if (!k.rowCount) return null;
  const x = k.rows[0];
  return { kuupaev: x.kuupaev, pood: x.kirjeldus, summa: r2(x.summa), naabri: r2(x.naabri_summa), maksja: x.maksja,
           ridu: parseInt(x.ridu, 10) || 0, tootaja: !!x.tootaja_maksis };
}
function kuluMuutused(v, u, n) {
  const d = [];
  if (!v || !u) return d;
  if (v.kuupaev !== u.kuupaev) d.push(`Kuupäev ${kpEt(v.kuupaev)} → ${kpEt(u.kuupaev)}`);
  if (v.pood !== u.pood) d.push(`Pood „${v.pood}“ → „${u.pood}“`);
  if (v.summa !== u.summa) d.push(`Summa ${eur(v.summa)} → ${eur(u.summa)}`);
  if (v.naabri !== u.naabri) d.push(`${n.naabri_nimi} osa ${eur(v.naabri)} → ${eur(u.naabri)}`);
  if (v.maksja !== u.maksja) d.push(`Maksja ${v.maksja === 'naaber' ? n.naabri_nimi : n.minu_nimi} → ${u.maksja === 'naaber' ? n.naabri_nimi : n.minu_nimi}`);
  if (v.ridu !== u.ridu) d.push(`Tooteridu ${v.ridu} → ${u.ridu}`);
  return d;
}


// Kõik andmed ühe korraga — projekt on väike (üks remont), seega pole lehekülgedeks jagamist vaja.
// Siit EI väljastata töötajate tunnitasu ega muud palgainfot.
// naabrile=true — Kerttu pilguga: peidetud tšekid (vt PEIDUS_SQL) jäävad kõigist summadest ja nimekirjadest välja.
async function koguAndmed(naabrile) {
  const sRes = await pool.query(`SELECT * FROM remont_seaded WHERE id=1`);
  const seaded = sRes.rows[0];
  const hind = parseFloat(seaded.tunnihind) || 0;
  const eRes = await pool.query(`SELECT nimi FROM ettevotted WHERE id=$1`, [seaded.ettevote_id]);
  const ettevoteNimi = eRes.rows.length ? eRes.rows[0].nimi : ETTEVOTTE_NIMI;

  const osadRes = await pool.query(
    `SELECT o.id, o.nimi, o.aktiivne, ro.naabri_protsent
     FROM objektid o
     LEFT JOIN remont_osad ro ON ro.objekt_id = o.id
     WHERE o.ettevote_id = $1
     ORDER BY o.aktiivne DESC, o.nimi`,
    [seaded.ettevote_id]
  );
  const osad = osadRes.rows.map(o => ({
    id: o.id, nimi: o.nimi, aktiivne: o.aktiivne,
    naabri_protsent: o.naabri_protsent === null ? null : parseFloat(o.naabri_protsent)
  }));

  const toodRes = await pool.query(
    `SELECT t.id, to_char(t.kuupaev, 'YYYY-MM-DD') AS kuupaev,
            to_char(t.algus, 'HH24:MI') AS algus, to_char(t.lopp, 'HH24:MI') AS lopp,
            t.tunnid, t.kommentaar, t.objekt_id, COALESCE(t.lisakulu_summa, 0) AS lisakulu_summa,
            COALESCE(t.lisakulu_selgitus, '') AS lisakulu_selgitus,
            o.nimi AS osa_nimi, w.nimi AS tootaja,
            j.naabri_protsent AS oma_protsent, ro.naabri_protsent AS osa_protsent
     FROM tookirjed t
     JOIN workers w ON w.id = t.worker_id
     LEFT JOIN objektid o ON o.id = t.objekt_id
     LEFT JOIN remont_osad ro ON ro.objekt_id = t.objekt_id
     LEFT JOIN remont_too_jaotus j ON j.tookirje_id = t.id
     WHERE t.ettevote_id = $1
     ORDER BY t.kuupaev DESC, t.algus DESC, t.id DESC`,
    [seaded.ettevote_id]
  );
  const pildidRes = toodRes.rows.length ? await pool.query(
    `SELECT tookirje_id, url FROM tookirje_pildid WHERE tookirje_id = ANY($1) ORDER BY loodud ASC`,
    [toodRes.rows.map(t => t.id)]
  ) : { rows: [] };
  const pildid = {};
  pildidRes.rows.forEach(p => { (pildid[p.tookirje_id] = pildid[p.tookirje_id] || []).push(p.url); });

  let tunnidKokku = 0, naabriTunnid = 0, naabriToo = 0, maaramata = 0;
  const tood = toodRes.rows.map(t => {
    const tunnid = parseFloat(t.tunnid) || 0;
    const onOma = t.oma_protsent !== null;
    const p = onOma ? parseFloat(t.oma_protsent) : (t.osa_protsent !== null ? parseFloat(t.osa_protsent) : null);
    const nTunnid = p === null ? 0 : r2(tunnid * p / 100);
    const nSumma = p === null ? 0 : r2(tunnid * p / 100 * hind);
    tunnidKokku += tunnid; naabriTunnid += nTunnid; naabriToo += nSumma;
    if (p === null) maaramata++;
    return {
      id: t.id, kuupaev: t.kuupaev, algus: t.algus, lopp: t.lopp, tunnid,
      kommentaar: t.kommentaar || '', objekt_id: t.objekt_id, osa_nimi: t.osa_nimi || '',
      tootaja: t.tootaja, naabri_protsent: p, oma_jaotus: onOma,
      naabri_tunnid: nTunnid, naabri_summa: nSumma,
      lisakulu_summa: parseFloat(t.lisakulu_summa) || 0, lisakulu_selgitus: t.lisakulu_selgitus,
      pildid: pildid[t.id] || []
    };
  });

  const kuludRes = await pool.query(
    `SELECT k.id, to_char(k.kuupaev, 'YYYY-MM-DD') AS kuupaev, k.kirjeldus, k.summa, k.maksja, k.jaotus,
            k.naabri_protsent, k.naabri_summa, k.objekt_id, k.foto_url, o.nimi AS osa_nimi,
            k.kaibemaks, k.foto_tyyp, k.foto_arvest, k.arve_sisse_id,
            k.tootaja_maksis, k.tsekk_kokku, k.oma_ostud, k.ule_vaadatud, k.lisakulu_id,
            w.nimi AS tootaja_nimi, a.staatus AS arve_staatus, k.arvetest_tulnud, ${PEIDUS_SQL} AS peidus
     FROM remont_kulud k
     LEFT JOIN objektid o ON o.id = k.objekt_id
     LEFT JOIN workers w ON w.id = k.tootaja_id
     LEFT JOIN arve_sisse a ON a.id = k.arve_sisse_id
     ORDER BY k.kuupaev DESC, k.id DESC`
  );
  const readRes = await pool.query(
    `SELECT kulu_id, nimetus, summa, naabri_protsent, naabri_summa FROM remont_kulu_read ORDER BY kulu_id, jrk, id`
  );
  const kuluRead = {};
  readRes.rows.forEach(x => {
    (kuluRead[x.kulu_id] = kuluRead[x.kulu_id] || []).push({
      nimetus: x.nimetus, summa: parseFloat(x.summa) || 0,
      naabri_protsent: parseFloat(x.naabri_protsent) || 0, naabri_summa: parseFloat(x.naabri_summa) || 0
    });
  });
  let materjalKokku = 0, naabriMaterjal = 0, minuMaksisNaabriOsa = 0, naaberMaksisMinuOsa = 0, peidusMaterjal = 0;
  const kulud = kuludRes.rows.filter(k => !naabrile || !k.peidus).map(k => {
    const summa = parseFloat(k.summa) || 0;
    const nSumma = parseFloat(k.naabri_summa) || 0;
    materjalKokku += summa; naabriMaterjal += nSumma;
    if (k.peidus) peidusMaterjal += summa;
    if (k.maksja === 'naaber') naaberMaksisMinuOsa += summa - nSumma;
    else minuMaksisNaabriOsa += nSumma;
    return {
      id: k.id, kuupaev: k.kuupaev, kirjeldus: k.kirjeldus, summa, maksja: k.maksja, jaotus: k.jaotus,
      naabri_protsent: k.naabri_protsent === null ? null : parseFloat(k.naabri_protsent),
      naabri_summa: nSumma, minu_summa: r2(summa - nSumma),
      objekt_id: k.objekt_id, osa_nimi: k.osa_nimi || '',
      // Kui tšekk oli arvetes ja sealt kustutati, kustus ka fail — siis fotot enam pole.
      foto_url: (k.foto_arvest && !k.arve_sisse_id) ? '' : (k.foto_url || ''),
      foto_pdf: k.foto_tyyp === 'raw',
      kaibemaks: parseFloat(k.kaibemaks) || 0, arvetes: !!k.arve_sisse_id,
      arvetest: !!k.arvetest_tulnud,
      peidus: !!k.peidus, // Kerttu seda tšekki ei näe (ainult adminile, vt /andmed)
      // Kinnitamata = Ralf pole seda tšekki ise jaotanud/kinnitanud: tuli Arvete lehelt või töötaja lisas
      kinnitamata: !!k.arvetest_tulnud || (!!k.tootaja_maksis && !k.ule_vaadatud),
      read: kuluRead[k.id] || [],
      // Töötaja lisatud tšekk (ainult adminile, vt /andmed)
      tootaja: k.tootaja_maksis ? {
        nimi: k.tootaja_nimi || '(kustutatud töötaja)', maksis: k.tootaja_maksis,
        tsekk_kokku: k.tsekk_kokku === null ? null : parseFloat(k.tsekk_kokku),
        oma_ostud: Array.isArray(k.oma_ostud) ? k.oma_ostud : [],
        ule_vaadatud: !!k.ule_vaadatud,
        huvitis: k.tootaja_maksis === 'isiklik' ? (k.arve_staatus === 'makstud' ? 'makstud' : (k.arve_sisse_id ? 'ootel' : 'arvetest eemaldatud')) : null,
        lisakulus: !!k.lisakulu_id
      } : null
    };
  });

  const maksedRes = await pool.query(
    `SELECT id, to_char(kuupaev, 'YYYY-MM-DD') AS kuupaev, summa, suund, kommentaar
     FROM remont_maksed ORDER BY kuupaev DESC, id DESC`
  );
  let makstudNaabrilt = 0, makstudNaabrile = 0;
  const maksed = maksedRes.rows.map(m => {
    const summa = parseFloat(m.summa) || 0;
    if (m.suund === 'naabrile') makstudNaabrile += summa; else makstudNaabrilt += summa;
    return { id: m.id, kuupaev: m.kuupaev, summa, suund: m.suund, kommentaar: m.kommentaar || '' };
  });

  // Saldo > 0: naaber võlgneb mulle. Saldo < 0: mina võlgnen naabrile.
  const saldo = r2(naabriToo + minuMaksisNaabriOsa - naaberMaksisMinuOsa - makstudNaabrilt + makstudNaabrile);

  return {
    seaded: {
      projekti_nimi: seaded.projekti_nimi, minu_nimi: seaded.minu_nimi, naabri_nimi: seaded.naabri_nimi,
      tunnihind: hind
    },
    naabri_pin: seaded.naabri_pin || '',
    ettevote_id: seaded.ettevote_id,
    ettevote_nimi: ettevoteNimi,
    osad, tood, kulud, maksed,
    kokku: {
      tunnid: r2(tunnidKokku), naabri_tunnid: r2(naabriTunnid), naabri_too: r2(naabriToo),
      maaramata_toid: maaramata,
      materjal: r2(materjalKokku), materjal_naabrile: r2(materjalKokku - peidusMaterjal), naabri_materjal: r2(naabriMaterjal), minu_materjal: r2(materjalKokku - naabriMaterjal),
      minu_ostudest_naabri_osa: r2(minuMaksisNaabriOsa), naabri_ostudest_minu_osa: r2(naaberMaksisMinuOsa),
      makstud_naabrilt: r2(makstudNaabrilt), makstud_naabrile: r2(makstudNaabrile),
      saldo
    }
  };
}

// ── SISSELOGIMINE (naaber) ────────────────────────────────────────────────
router.post('/login', async (req, res) => {
  const pin = req.body && typeof req.body.pin === 'string' ? req.body.pin.trim() : '';
  const lukus = await lukusMinuteid(req, 'remont');
  if (lukus) return res.json({ ok: false, veateade: lukuTeade(lukus), lukus: true });
  if (!pin) return res.json({ ok: false, veateade: 'Sisesta PIN-kood' });
  const s = await pool.query(`SELECT naabri_pin FROM remont_seaded WHERE id=1`);
  // Kui PIN-i pole veel määratud, ei saa keegi sisse (turvalineVordlus tagastab tühja väärtuse puhul false).
  if (!turvalineVordlus(pin, s.rows[0].naabri_pin || '')) {
    const alles = await margiVale(req, 'remont');
    return res.json({ ok: false, veateade: valeTeade('Vale PIN-kood', alles) });
  }
  await margiOige(req, 'remont');
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query(`INSERT INTO remont_sessions (token) VALUES ($1)`, [token]);
  res.json({ ok: true, token });
});

router.post('/logout', async (req, res) => {
  if (req.sessionToken) await pool.query(`DELETE FROM remont_sessions WHERE token=$1`, [req.sessionToken]);
  res.json({ ok: true });
});

router.get('/sessioon', async (req, res) => {
  res.json({ ok: true, roll: await leiaRoll(req) });
});

// ── TÖÖJÕU TEGELIK KULU (ainult admin) ────────────────────────────────────
// Iga töökirje kulu = tunnid × töötaja tunnitasu (kirje muu_tunnitasu või töötaja tasu selles ettevõttes).
// Jaotus minu/naabri vahel tuleb samast protsendist, mis koguAndmed() juba arvutas (t.naabri_protsent).
async function arvutaTooKulu(d) {
  const r = await pool.query(
    `SELECT t.id, COALESCE(t.muu_tunnitasu, we.tunnitasu) AS tasu
     FROM tookirjed t
     LEFT JOIN worker_ettevotted we ON (we.worker_id = t.worker_id AND we.ettevote_id = t.ettevote_id)
     WHERE t.ettevote_id = $1`,
    [d.ettevote_id]
  );
  const tasud = {};
  r.rows.forEach(x => { tasud[x.id] = x.tasu === null ? null : parseFloat(x.tasu); });

  const k = { tunnid: 0, kulu: 0, minu_tunnid: 0, minu_kulu: 0, naabri_tunnid: 0, naabri_kulu: 0,
              maaramata_tunnid: 0, maaramata_kulu: 0, hinnata_kirjeid: 0 };
  d.tood.forEach(t => {
    const tunnid = parseFloat(t.tunnid) || 0;
    const tasu = tasud[t.id];
    if (tasu === null || tasu === undefined || !(tasu > 0)) k.hinnata_kirjeid++;
    const kulu = tunnid * (tasu > 0 ? tasu : 0);
    k.tunnid += tunnid; k.kulu += kulu;
    if (t.naabri_protsent === null) { k.maaramata_tunnid += tunnid; k.maaramata_kulu += kulu; return; }
    const p = t.naabri_protsent / 100;
    k.naabri_tunnid += tunnid * p; k.naabri_kulu += kulu * p;
    k.minu_tunnid += tunnid * (1 - p); k.minu_kulu += kulu * (1 - p);
  });
  Object.keys(k).forEach(x => { if (x !== 'hinnata_kirjeid') k[x] = r2(k[x]); });
  return k;
}

// ── ARVETEST TULNUD TŠEKID ────────────────────────────────────────────────
// Kui tšekk lisatakse Arvete lehel (või kiirtšekiga) ja "Klient/projekt" on TELJE 10, tekib see ka siia
// materjalide alla: üks rida tšeki summaga, vaikimisi kõik Ralfi kanda (0% teisele osapoolele).
// Admin näeb seda sinise täpiga ja jaotab "Muuda" vaates; pärast salvestamist on see tavaline tšekk.
// Kuni tšekki pole siin muudetud, järgib see arvet (summa, kuupäev, fail); kui arve projekt muudetakse
// TELJE 10-st ära, kaob ka siinne (muutmata) koopia.
async function syncArvetest() {
  const s = await pool.query(`SELECT ettevote_id FROM remont_seaded WHERE id=1`);
  const ettevoteId = s.rows[0] && s.rows[0].ettevote_id;
  if (!ettevoteId) return;
  // 1) Muutmata koopiad, mille arve ei kuulu enam TELJE 10 alla (või kustutati) -> eemalda
  const ara = await pool.query(
    `SELECT k.id, ${PEIDUS_SQL} AS peidus FROM remont_kulud k WHERE k.arvetest_tulnud = true
       AND (k.arve_sisse_id IS NULL OR NOT EXISTS (SELECT 1 FROM arve_sisse a WHERE a.id = k.arve_sisse_id AND a.ettevote_id = $1))`,
    [ettevoteId]);
  for (const x of ara.rows) {
    if (x.peidus) await peidaLogi(x.id);
    await pool.query(`DELETE FROM remont_kulud WHERE id=$1 AND arvetest_tulnud = true`, [x.id]);
  }
  // 2) Muutmata koopiad järgivad arvet
  await pool.query(
    `UPDATE remont_kulud k SET kuupaev = a.kuupaev, kirjeldus = COALESCE(NULLIF(a.kirjeldus, ''), 'Tšekk'), summa = a.summa,
            kaibemaks = COALESCE(a.kaibemaks, 0), foto_url = a.fail_url, foto_tyyp = a.fail_resource_type
     FROM arve_sisse a WHERE k.arvetest_tulnud = true AND a.id = k.arve_sisse_id
       AND (k.summa IS DISTINCT FROM a.summa OR k.kuupaev IS DISTINCT FROM a.kuupaev OR k.kirjeldus IS DISTINCT FROM COALESCE(NULLIF(a.kirjeldus, ''), 'Tšekk')
            OR k.foto_url IS DISTINCT FROM a.fail_url OR k.kaibemaks IS DISTINCT FROM COALESCE(a.kaibemaks, 0))`);
  await pool.query(
    `UPDATE remont_kulu_read r SET nimetus = k.kirjeldus, summa = k.summa
     FROM remont_kulud k WHERE k.arvetest_tulnud = true AND r.kulu_id = k.id AND (r.summa IS DISTINCT FROM k.summa OR r.nimetus IS DISTINCT FROM k.kirjeldus)`);
  // 3) Uued TELJE 10 arved, millel siin veel tšekki pole
  const uued = await pool.query(
    `SELECT a.id, a.kuupaev, to_char(a.kuupaev,'YYYY-MM-DD') AS kp, a.loodud, COALESCE(NULLIF(a.kirjeldus, ''), 'Tšekk') AS kirjeldus, a.summa, COALESCE(a.kaibemaks, 0) AS kaibemaks,
            a.fail_url, a.fail_resource_type
     FROM arve_sisse a
     WHERE a.ettevote_id = $1 AND a.summa > 0
       AND NOT EXISTS (SELECT 1 FROM remont_kulud k WHERE k.arve_sisse_id = a.id)`,
    [ettevoteId]);
  for (const a of uued.rows) {
    const k = await pool.query(
      `INSERT INTO remont_kulud (kuupaev, kirjeldus, summa, maksja, jaotus, naabri_summa, kaibemaks,
         foto_url, foto_public_id, foto_tyyp, foto_arvest, arve_sisse_id, arvetest_tulnud)
       VALUES ($1,$2,$3,'mina','read',0,$4,$5,NULL,$6,true,$7,true) RETURNING id`,
      [a.kuupaev, a.kirjeldus, a.summa, a.kaibemaks, a.fail_url, a.fail_resource_type, a.id]);
    await pool.query(
      `INSERT INTO remont_kulu_read (kulu_id, jrk, nimetus, summa, naabri_protsent, naabri_summa) VALUES ($1,1,$2,$3,0,0)`,
      [k.rows[0].id, a.kirjeldus, a.summa]);
    const nn = await minuNimi();
    await logi({ tyyp: 'kulu', tegevus: 'lisas', kes: nn.minu_nimi, aeg: a.loodud || null,
      pealkiri: `Tšekk: ${a.kirjeldus}, ${kpEt(a.kp)}`, summa: parseFloat(a.summa) || 0, obj_id: k.rows[0].id,
      detailid: ['Lisatud Arvete lehel', 'Jaotus veel määramata'] });
  }
}

// ── VAATAMINE (admin + naaber) ────────────────────────────────────────────
router.get('/andmed', noudaVaatajat, async (req, res) => {
  try { await syncArvetest(); } catch (e) { console.error('TELJE 10 arvete sünkroonimine:', e.message); }
  const onAdmin = req.remontRoll === 'admin';
  const d = await koguAndmed(!onAdmin);
  if (onAdmin) {
    // Tööjõu tegelik kulu (töötajate tunnitasu järgi) — AINULT adminile, naabrile seda ei saadeta.
    try { d.tooKulu = await arvutaTooKulu(d); } catch (e) { d.tooKulu = null; }
  }
  if (!onAdmin) {
    delete d.naabri_pin;
    delete d.ettevote_id;
    delete d.ettevote_nimi;
    // Töötaja lisakulu on palgaarvestuse info — naabrile seda ei näidata.
    d.tood.forEach(t => { delete t.lisakulu_summa; delete t.lisakulu_selgitus; });
    // Käibemaks ja seos Royal Paigalduse arvetega on raamatupidamise info.
    // Kes töötajatest tšeki lisas, kuidas maksis ja tema enda ostud on Royal Paigalduse sisemine info.
    d.kulud.forEach(x => { delete x.kaibemaks; delete x.arvetes; delete x.tootaja; delete x.arvetest; delete x.peidus; });
    delete d.kokku.materjal_naabrile;
  }
  res.json({ ok: true, roll: req.remontRoll, ...d });
});

// ── ADMIN: SEADED ─────────────────────────────────────────────────────────
router.post('/seaded', noudaAdmin, async (req, res) => {
  const b = req.body || {};
  const projekt = String(b.projekti_nimi || '').trim().slice(0, 100);
  const mina = String(b.minu_nimi || '').trim().slice(0, 60);
  const naaber = String(b.naabri_nimi || '').trim().slice(0, 60);
  const hind = loeArv(b.tunnihind);
  const pin = String(b.naabri_pin || '').trim();
  if (!projekt || !mina || !naaber) return res.json({ ok: false, veateade: 'Täida nimed' });
  if (!Number.isFinite(hind) || hind < 0 || hind > 1000) return res.json({ ok: false, veateade: 'Kontrolli tunnihinda' });
  if (pin && (pin.length < 4 || pin.length > 20)) return res.json({ ok: false, veateade: 'PIN peab olema 4–20 märki' });
  const vana = await pool.query(`SELECT naabri_pin, projekti_nimi, minu_nimi, naabri_nimi, tunnihind FROM remont_seaded WHERE id=1`);
  {
    const v = vana.rows[0], dd = [];
    if (r2(v.tunnihind) !== r2(hind)) dd.push(`Tunnihind ${eur(v.tunnihind)}/h → ${eur(hind)}/h`);
    if (v.projekti_nimi !== projekt) dd.push(`Projekti nimi „${v.projekti_nimi}“ → „${projekt}“`);
    if (v.minu_nimi !== mina || v.naabri_nimi !== naaber) dd.push(`Osapooled ${v.minu_nimi} ja ${v.naabri_nimi} → ${mina} ja ${naaber}`);
    if (dd.length) await logi({ tyyp: 'seaded', tegevus: 'muutis', kes: mina, pealkiri: 'Seaded muudetud', detailid: dd });
  }
  await pool.query(
    `UPDATE remont_seaded SET projekti_nimi=$1, minu_nimi=$2, naabri_nimi=$3, tunnihind=$4, naabri_pin=$5 WHERE id=1`,
    [projekt, mina, naaber, r2(hind), pin || null]
  );
  // PIN-i vahetus logib naabri kõigist seadmetest välja.
  if ((vana.rows[0].naabri_pin || '') !== pin) await pool.query(`DELETE FROM remont_sessions`);
  res.json({ ok: true });
});

// ── ADMIN: TÖÖOSAD (= ettevõtte TELJE 10 objektid + jaotus) ─────────────
router.post('/osad', noudaAdmin, async (req, res) => {
  const nimi = String((req.body || {}).nimi || '').trim().slice(0, 200);
  const p = loeProtsent((req.body || {}).naabri_protsent);
  if (!nimi) return res.json({ ok: false, veateade: 'Sisesta tööosa nimi' });
  if (p === null) return res.json({ ok: false, veateade: 'Osa peab olema 0–100%' });
  const s = await pool.query(`SELECT ettevote_id FROM remont_seaded WHERE id=1`);
  const o = await pool.query(
    `INSERT INTO objektid (nimi, ettevote_id) VALUES ($1, $2) RETURNING id`, [nimi, s.rows[0].ettevote_id]
  );
  await pool.query(`INSERT INTO remont_osad (objekt_id, naabri_protsent) VALUES ($1, $2)`, [o.rows[0].id, p]);
  const nn = await minuNimi();
  await logi({ tyyp: 'jaotus', tegevus: 'lisas', kes: nn.minu_nimi, pealkiri: `Uus tööosa „${nimi}“`,
    detailid: [`${nn.naabri_nimi} osa ${prots(p)}`], obj_id: o.rows[0].id });
  res.json({ ok: true, id: o.rows[0].id });
});

router.put('/osad/:id', noudaAdmin, async (req, res) => {
  const b = req.body || {};
  const nimi = String(b.nimi || '').trim().slice(0, 200);
  const p = loeProtsent(b.naabri_protsent);
  if (!nimi) return res.json({ ok: false, veateade: 'Sisesta tööosa nimi' });
  if (p === null) return res.json({ ok: false, veateade: 'Osa peab olema 0–100%' });
  const s = await pool.query(`SELECT ettevote_id FROM remont_seaded WHERE id=1`);
  const vanaOsa = await pool.query(
    `SELECT o.nimi, o.aktiivne, ro.naabri_protsent FROM objektid o LEFT JOIN remont_osad ro ON ro.objekt_id = o.id WHERE o.id=$1`,
    [req.params.id]);
  const o = await pool.query(
    `UPDATE objektid SET nimi=$1, aktiivne=$2 WHERE id=$3 AND ettevote_id=$4 RETURNING id`,
    [nimi, b.aktiivne !== false, req.params.id, s.rows[0].ettevote_id]
  );
  if (!o.rowCount) return res.json({ ok: false, veateade: 'Tööosa ei leitud' });
  await pool.query(
    `INSERT INTO remont_osad (objekt_id, naabri_protsent) VALUES ($1, $2)
     ON CONFLICT (objekt_id) DO UPDATE SET naabri_protsent = EXCLUDED.naabri_protsent`,
    [req.params.id, p]
  );
  if (vanaOsa.rowCount) {
    const v = vanaOsa.rows[0], nn = await minuNimi(), dd = [];
    const vp = v.naabri_protsent === null ? null : r2(v.naabri_protsent);
    if (v.nimi !== nimi) dd.push(`Nimi „${v.nimi}“ → „${nimi}“`);
    if (vp !== p) dd.push(`${nn.naabri_nimi} osa ${prots(vp)} → ${prots(p)}`);
    if (!!v.aktiivne !== (b.aktiivne !== false)) dd.push(b.aktiivne !== false ? 'Tööosa taasavatud' : 'Tööosa suletud');
    if (dd.length) await logi({ tyyp: 'jaotus', tegevus: 'muutis', kes: nn.minu_nimi, pealkiri: `Tööosa „${nimi}“ muudetud`, detailid: dd, obj_id: parseInt(req.params.id, 10) });
  }
  res.json({ ok: true });
});

// ── ADMIN: TÖÖKIRJE JAOTUS ────────────────────────────────────────────────
// objekt_id — millise tööosa alla kirje kuulub; naabri_protsent tühi = võetakse tööosa jaotus.
router.put('/tood/:id/jaotus', noudaAdmin, async (req, res) => {
  const b = req.body || {};
  const s = await pool.query(`SELECT ettevote_id FROM remont_seaded WHERE id=1`);
  const ettevoteId = s.rows[0].ettevote_id;
  const kirje = await pool.query(
    `SELECT t.id, to_char(t.kuupaev,'YYYY-MM-DD') AS kuupaev, t.tunnid, t.objekt_id, w.nimi AS tootaja, o.nimi AS osa,
            j.naabri_protsent AS oma
     FROM tookirjed t JOIN workers w ON w.id = t.worker_id LEFT JOIN objektid o ON o.id = t.objekt_id
     LEFT JOIN remont_too_jaotus j ON j.tookirje_id = t.id
     WHERE t.id=$1 AND t.ettevote_id=$2`, [req.params.id, ettevoteId]);
  if (!kirje.rowCount) return res.json({ ok: false, veateade: 'Töökirjet ei leitud' });
  const vanaK = kirje.rows[0];

  let objektId = null;
  if (b.objekt_id) {
    const o = await pool.query(`SELECT id FROM objektid WHERE id=$1 AND ettevote_id=$2`, [b.objekt_id, ettevoteId]);
    if (!o.rowCount) return res.json({ ok: false, veateade: 'Tööosa ei leitud' });
    objektId = o.rows[0].id;
  }
  const tyhi = b.naabri_protsent === null || b.naabri_protsent === undefined || String(b.naabri_protsent).trim() === '';
  const p = tyhi ? null : loeProtsent(b.naabri_protsent);
  if (!tyhi && p === null) return res.json({ ok: false, veateade: 'Osa peab olema 0–100%' });

  await pool.query(`UPDATE tookirjed SET objekt_id=$1 WHERE id=$2`, [objektId, req.params.id]);
  if (p === null) {
    await pool.query(`DELETE FROM remont_too_jaotus WHERE tookirje_id=$1`, [req.params.id]);
  } else {
    await pool.query(
      `INSERT INTO remont_too_jaotus (tookirje_id, naabri_protsent) VALUES ($1, $2)
       ON CONFLICT (tookirje_id) DO UPDATE SET naabri_protsent = EXCLUDED.naabri_protsent`,
      [req.params.id, p]
    );
  }
  {
    const nn = await minuNimi(), dd = [];
    const vp = vanaK.oma === null ? null : r2(vanaK.oma);
    if ((vanaK.objekt_id || null) !== objektId) {
      const uo = objektId ? (await pool.query(`SELECT nimi FROM objektid WHERE id=$1`, [objektId])).rows[0] : null;
      dd.push(`Tööosa „${vanaK.osa || '—'}“ → „${uo ? uo.nimi : '—'}“`);
    }
    if (vp !== p) dd.push(`${nn.naabri_nimi} osa ${prots(vp)} → ${prots(p)}`);
    if (dd.length) await logi({ tyyp: 'too', tegevus: 'muutis', kes: nn.minu_nimi,
      pealkiri: `Töö jaotus: ${vanaK.tootaja}, ${kpEt(vanaK.kuupaev)} (${String(r2(vanaK.tunnid)).replace('.', ',')} h)`, detailid: dd, obj_id: vanaK.id });
  }
  res.json({ ok: true });
});

// ── ADMIN: MATERJALID (TŠEKID) ────────────────────────────────────────────
// Tšekk sisestatakse TOODETE KAUPA: igal real on oma summa ja oma jaotus (mitu % on teise osapoole
// kanda). Tšeki foto/PDF loeb AI (sama lugeja mis Arvete lehel, vt ailugeja.js) ja pakub read ette.
// Soovi korral läheb sama tšekk ka Royal Paigalduse raamatupidamisse (Arved → sissetulevad, tabel
// arve_sisse) — siis on fail arve_sisse kirje oma ja remont_kulud viitab sellele (arve_sisse_id).

async function laeDokument(fail) {
  const tyyp = fail.mimetype === 'application/pdf' ? 'raw' : 'image';
  const seaded = { folder: 'royal-paigaldus/telje10', resource_type: tyyp };
  if (tyyp === 'raw') {
    // PDF vajab laiendiga nime, muidu ei ava brauser seda õigesti (sama lahendus mis routes/arved.js-is).
    seaded.public_id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.pdf`;
  } else {
    seaded.quality = 'auto';
  }
  const tulemus = await new Promise((resolve, reject) => {
    const stream = getCloudinary().uploader.upload_stream(seaded, (err, result) => err ? reject(err) : resolve(result));
    stream.end(fail.buffer);
  });
  return { url: tulemus.secure_url, public_id: tulemus.public_id, tyyp };
}
async function kustutaFail(fail) {
  if (!fail || !fail.public_id) return;
  try { await getCloudinary().uploader.destroy(fail.public_id, { resource_type: fail.tyyp || 'image' }); } catch (e) {}
}

// AI loeb tšekilt müüja, kuupäeva, summad ja tooteread. Midagi ei salvestata — admin vaatab üle.
// req — päring, millel on req.file (ja soovi korral req.aiPildid); tagastab vastuse objekti.
async function loeTsekk(req) {
  const juhis = `Sa vaatad ühte ehitusmaterjalide OSTUTŠEKKI või ostuarvet. Loe sellelt välja müüja, kuupäev ja KÕIK ostetud tooted.
Vasta AINULT ühe JSON-objektiga, ilma muu tekstita, koodiplokkideta. Väljad:
"ettevote": "müüja (poe) nimi, nt Bauhof, Espak, K-Rauta; mitte ostja nimi",
"kuupaev": "YYYY-MM-DD (tšeki/arve kuupäev)",
"read": [{"nimetus": "toote nimetus nii nagu tšekil, lühidalt ja loetavalt", "kogus": "kogus koos ühikuga, nt 12 tk või 3,5 m (tühi, kui pole kirjas)", "summa": <selle rea LÕPPSUMMA numbrina — kogus korda hind, pärast allahindlust>}]
ning allpool kirjeldatud summaväljad.
Ridade reeglid:
- Iga ostetud toode on eraldi rida. Ära jäta ühtegi toodet vahele ja ära liida tooteid kokku.
- "summa" on rea kogusumma (mitte ühiku hind). Loe number tšekilt, ära arvuta.
- Kui allahindlus, pandipakend, transport või muu tasu on tšekil eraldi real, pane see ka eraldi reana (allahindlus negatiivse summaga).
- Ära pane ridade hulka vahesummat, käibemaksu, lõppsummat, makseviisi ega tagasiraha.
Kui mõnda tekstivälja ei leia, kasuta tühja stringi; kui summat ei leia, kasuta 0.`;
  const t = await loeDokument(req, juhis, { summad: true, maxTokens: 4000 });
  if (!t.ok) return { ok: false, veateade: t.veateade };
  const kokku = t.summad.kokku, kmTa = t.summad.summa_km_ta;
  let read = (Array.isArray(t.valjad.read) ? t.valjad.read : [])
    .map(x => {
      const nimetus = String((x && x.nimetus) || '').trim();
      const kogus = String((x && x.kogus) || '').trim();
      return { nimetus: (nimetus + (kogus ? ` (${kogus})` : '')).slice(0, 200), summa: r2(aiArv(x && x.summa)) };
    })
    .filter(x => x.nimetus && x.summa !== 0)
    .slice(0, 80);
  // Arvetel on read sageli ILMA käibemaksuta, tšekkidel koos käibemaksuga. Jagamiseks on vaja summat,
  // mis tegelikult maksti — kui read annavad kokku käibemaksuta summa, lisame igale reale käibemaksu.
  const ridadeSumma = r2(read.reduce((s, x) => s + x.summa, 0));
  let ridadeMarkus = '';
  if (read.length && kokku > 0 && Math.abs(ridadeSumma - kokku) > 0.02 && kmTa > 0 && Math.abs(ridadeSumma - kmTa) <= 0.05) {
    const kordaja = kokku / ridadeSumma;
    let jaak = kokku;
    read = read.map((x, i) => {
      const s = i === read.length - 1 ? r2(jaak) : r2(x.summa * kordaja);
      jaak = r2(jaak - s);
      return { nimetus: x.nimetus, summa: s };
    });
    ridadeMarkus = 'Arvel olid read käibemaksuta — lisasin igale reale käibemaksu, et summa klapiks makstuga.';
  }
  return {
    ok: true,
    ettevote: String(t.valjad.ettevote || '').trim().slice(0, 200),
    kuupaev: puhasKuupaev(t.valjad.kuupaev),
    summa: kokku, kaibemaks: t.summad.kaibemaks, km_kontroll: t.summad.km_kontroll,
    read, ridade_markus: ridadeMarkus
  };
}

router.post('/kulud/loe', noudaAdmin, aiFailid(uploadDok), async (req, res) => {
  if (!req.file) return res.json({ ok: false, veateade: 'Faili ei leitud' });
  res.json(await loeTsekk(req));
});

// "Detailne jagamine" juba salvestatud tšekile: loeb tooted varem üles laetud failist.
function failiTyyp(puhver) {
  const algus = puhver.slice(0, 12);
  if (algus.slice(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  if (algus[0] === 0xFF && algus[1] === 0xD8) return 'image/jpeg';
  if (algus.slice(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (algus.slice(0, 4).toString('latin1') === 'RIFF' && algus.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (algus.slice(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  return null;
}
router.post('/kulud/:id/loe', noudaAdmin, async (req, res) => {
  const v = await pool.query(`SELECT foto_url, foto_arvest, arve_sisse_id FROM remont_kulud WHERE id=$1`, [req.params.id]);
  if (!v.rowCount) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
  const k = v.rows[0];
  if (!k.foto_url || (k.foto_arvest && !k.arve_sisse_id)) return res.json({ ok: false, veateade: 'Sellel tšekil pole faili — lisa foto või PDF' });
  let puhver;
  try { puhver = await laadiPuhver(k.foto_url, 20000); } catch (e) {
    return res.json({ ok: false, veateade: 'Tšeki faili ei saanud avada' });
  }
  const tyyp = failiTyyp(puhver);
  if (!tyyp) return res.json({ ok: false, veateade: 'Tšeki faili vormingut ei tuntud ära' });
  res.json(await loeTsekk({ file: { buffer: puhver, mimetype: tyyp }, aiPildid: [] }));
});

// Kontrollib vormi ja arvutab jaotuse. Tagastab { viga } või valmis väljad.
function loeKulu(b) {
  const kirjeldus = String(b.kirjeldus || '').trim().slice(0, 500);
  const summa = loeArv(b.summa);
  const kaibemaks = loeArv(b.kaibemaks);
  const maksja = b.maksja === 'naaber' ? 'naaber' : 'mina';
  if (!onKuupaev(b.kuupaev)) return { viga: 'Vali kuupäev' };
  if (!kirjeldus) return { viga: 'Kirjuta, kust osteti' };
  if (!Number.isFinite(summa) || summa <= 0) return { viga: 'Tšeki summa peab olema positiivne arv' };
  let sisend;
  try { sisend = typeof b.read === 'string' ? JSON.parse(b.read) : b.read; } catch (e) { sisend = null; }
  if (!Array.isArray(sisend) || !sisend.length) return { viga: 'Lisa vähemalt üks toode' };
  if (sisend.length > 200) return { viga: 'Liiga palju ridu' };
  const read = [];
  for (const x of sisend) {
    const nimetus = String((x && x.nimetus) || '').trim().slice(0, 200);
    const rs = loeArv(x && x.summa);
    const p = loeProtsent(x && x.naabri_protsent);
    if (!nimetus) return { viga: 'Igal real peab olema nimetus' };
    if (!Number.isFinite(rs) || rs === 0) return { viga: `Kontrolli rea „${nimetus}" summat` };
    if (p === null) return { viga: `Rea „${nimetus}" jaotus peab olema 0–100%` };
    read.push({ nimetus, summa: r2(rs), protsent: p, naabriSumma: r2(rs * p / 100) });
  }
  const ridadeSumma = r2(read.reduce((s, x) => s + x.summa, 0));
  if (Math.abs(ridadeSumma - r2(summa)) > 0.02) {
    return { viga: `Read annavad kokku ${ridadeSumma.toFixed(2)} €, aga tšeki summa on ${r2(summa).toFixed(2)} € — paranda read või summa` };
  }
  const naabriSumma = Math.max(0, Math.min(r2(summa), r2(read.reduce((s, x) => s + x.naabriSumma, 0))));
  return {
    kuupaev: b.kuupaev, kirjeldus, summa: r2(summa), maksja, read, naabriSumma,
    kaibemaks: Number.isFinite(kaibemaks) && kaibemaks >= 0 && kaibemaks < summa ? r2(kaibemaks) : 0,
    arvetesse: b.arvetesse === '1' || b.arvetesse === true || b.arvetesse === 'true'
  };
}

// Salvestab tšeki (uue või olemasoleva), selle read ja vajadusel kirje Royal Paigalduse arvetes.
// Kuluhüvitise kirje nimi Royal Paigalduse arvetes — raamatupidaja näeb, kellele raha tagasi maksta.
function huvitiseKirjeldus(tootajaNimi, pood) {
  return `Kuluhüvitis ${tootajaNimi}: ${pood} (Telje 10)`.slice(0, 500);
}

// k.tootaja (ainult töötaja lisatud uuel tšekil): { id, nimi, maksis: 'isiklik'|'ettevote', tsekkKokku, omaOstud }
async function salvestaKulu(k, uusFail, id) {
  // Praegune seis: kulu ise ja sellega seotud arve (kui on). Fail kuulub kas arvele või kulule.
  let vana = null, arve = null, fail = null;
  if (id) {
    const v = await pool.query(`SELECT * FROM remont_kulud WHERE id=$1`, [id]);
    if (!v.rowCount) return { viga: 'Kirjet ei leitud' };
    vana = v.rows[0];
    if (vana.arve_sisse_id) {
      const a = await pool.query(`SELECT id, fail_url, fail_public_id, fail_resource_type FROM arve_sisse WHERE id=$1`, [vana.arve_sisse_id]);
      arve = a.rows[0] || null;
    }
    if (arve) {
      if (arve.fail_url) fail = { url: arve.fail_url, public_id: arve.fail_public_id, tyyp: arve.fail_resource_type || 'image' };
    } else if (vana.foto_url && !vana.foto_arvest) {
      fail = { url: vana.foto_url, public_id: vana.foto_public_id, tyyp: vana.foto_tyyp || 'image' };
    }
  }
  if (uusFail) {
    const laetud = await laeDokument(uusFail);
    await kustutaFail(fail);
    fail = laetud;
  }

  const klient = await pool.connect();
  try {
    await klient.query('BEGIN');
    let arveId = arve ? arve.id : null;
    // Töötaja isikliku kaardiga makstud tšekk on arvetes kuluhüvitisena — see nimi jääb ka muutmisel alles.
    let arveKirjeldus = k.kirjeldus;
    if (k.tootaja && k.tootaja.maksis === 'isiklik') arveKirjeldus = huvitiseKirjeldus(k.tootaja.nimi, k.kirjeldus);
    else if (vana && vana.tootaja_maksis === 'isiklik') {
      const w = await klient.query(`SELECT nimi FROM workers WHERE id=$1`, [vana.tootaja_id]);
      arveKirjeldus = huvitiseKirjeldus(w.rows.length ? w.rows[0].nimi : 'töötaja', k.kirjeldus);
    }
    if (k.arvetesse) {
      const s = await klient.query(`SELECT ettevote_id FROM remont_seaded WHERE id=1`);
      const vaartused = [k.kuupaev, s.rows[0].ettevote_id, arveKirjeldus, k.summa, k.kaibemaks,
        fail ? fail.url : null, fail ? fail.public_id : null, fail ? fail.tyyp : null];
      if (arveId) {
        await klient.query(
          `UPDATE arve_sisse SET kuupaev=$1, ettevote_id=$2, kirjeldus=$3, summa=$4, kaibemaks=$5,
             fail_url=$6, fail_public_id=$7, fail_resource_type=$8 WHERE id=$9`, vaartused.concat([arveId]));
      } else {
        // Sama mis kiirtšekil Arvete lehel: kulu läheb vaikimisi müüja (Royal Paigaldus) alla, staatus makstud.
        const m = await klient.query(`SELECT id FROM arve_muujad WHERE vaikimisi=true LIMIT 1`);
        const a = await klient.query(
          `INSERT INTO arve_sisse (kuupaev, ettevote_id, kirjeldus, summa, kaibemaks, fail_url, fail_public_id, fail_resource_type, staatus, muuja_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          // Töötaja isikliku kaardiga ostetud tšekk on kuluhüvitis (staatus ootel = maksa töötajale) ka admini muutmisel
          vaartused.concat([(k.tootaja && k.tootaja.maksis === 'isiklik') || (vana && vana.tootaja_maksis === 'isiklik') ? 'ootel' : 'makstud', m.rows.length ? m.rows[0].id : null]));
        arveId = a.rows[0].id;
      }
    } else if (arveId) {
      // Võeti arvetest välja — arve kirje kustub, fail jääb alles ja kuulub edasi tšekile.
      await klient.query(`DELETE FROM arve_sisse WHERE id=$1`, [arveId]);
      arveId = null;
    }
    const valjad = [k.kuupaev, k.kirjeldus, k.summa, k.maksja, k.naabriSumma, k.kaibemaks,
      fail ? fail.url : null, arveId ? null : (fail ? fail.public_id : null), fail ? fail.tyyp : null, !!arveId, arveId];
    let kuluId = id;
    if (id) {
      await klient.query(
        `UPDATE remont_kulud SET kuupaev=$1, kirjeldus=$2, summa=$3, maksja=$4, jaotus='read', naabri_protsent=NULL,
           naabri_summa=$5, kaibemaks=$6, foto_url=$7, foto_public_id=$8, foto_tyyp=$9, foto_arvest=$10, arve_sisse_id=$11,
           objekt_id=NULL, arvetest_tulnud=false WHERE id=$12`, valjad.concat([id]));
      await klient.query(`DELETE FROM remont_kulu_read WHERE kulu_id=$1`, [id]);
    } else {
      const r = await klient.query(
        `INSERT INTO remont_kulud (kuupaev, kirjeldus, summa, maksja, jaotus, naabri_summa, kaibemaks,
           foto_url, foto_public_id, foto_tyyp, foto_arvest, arve_sisse_id)
         VALUES ($1,$2,$3,$4,'read',$5,$6,$7,$8,$9,$10,$11) RETURNING id`, valjad);
      kuluId = r.rows[0].id;
    }
    for (let i = 0; i < k.read.length; i++) {
      const x = k.read[i];
      await klient.query(
        `INSERT INTO remont_kulu_read (kulu_id, jrk, nimetus, summa, naabri_protsent, naabri_summa) VALUES ($1,$2,$3,$4,$5,$6)`,
        [kuluId, i + 1, x.nimetus, x.summa, x.protsent, x.naabriSumma]
      );
    }
    if (k.tootaja) {
      // Oma ettevõtte kaardiga makstud -> summa läheb töötaja lisakuludesse (makstakse koos tema arvega).
      let lisakuluId = null;
      if (k.tootaja.maksis === 'ettevote') {
        const l = await klient.query(
          `INSERT INTO lisakulud (worker_id, kuupaev, summa, selgitus) VALUES ($1,$2,$3,$4) RETURNING id`,
          [k.tootaja.id, k.kuupaev, k.summa, `Telje 10 tšekk: ${k.kirjeldus}`.slice(0, 300)]
        );
        lisakuluId = l.rows[0].id;
      }
      await klient.query(
        `UPDATE remont_kulud SET tootaja_id=$1, tootaja_maksis=$2, tsekk_kokku=$3, oma_ostud=$4, lisakulu_id=$5, ule_vaadatud=false WHERE id=$6`,
        [k.tootaja.id, k.tootaja.maksis, k.tootaja.tsekkKokku, JSON.stringify(k.tootaja.omaOstud || []), lisakuluId, kuluId]
      );
    } else if (vana) {
      // Admin vaatas töötaja tšeki üle / muutis seda: lisakulu summa järgib tšeki (märgitud ridade) summat.
      if (vana.lisakulu_id) {
        await klient.query(`UPDATE lisakulud SET summa=$1, kuupaev=$2 WHERE id=$3`, [k.summa, k.kuupaev, vana.lisakulu_id]);
      }
      if (vana.tootaja_maksis) await klient.query(`UPDATE remont_kulud SET ule_vaadatud=true WHERE id=$1`, [kuluId]);
    }
    await klient.query('COMMIT');
    return { id: kuluId, arvetes: !!arveId };
  } catch (err) {
    await klient.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    klient.release();
  }
}

router.post('/kulud', noudaAdmin, uploadDok.single('fail'), async (req, res) => {
  const k = loeKulu(req.body || {});
  if (k.viga) return res.json({ ok: false, veateade: k.viga });
  const t = await salvestaKulu(k, req.file, null);
  if (t.viga) return res.json({ ok: false, veateade: t.viga });
  const nn = await minuNimi();
  await logi({ tyyp: 'kulu', tegevus: 'lisas', kes: nn.minu_nimi, pealkiri: `Tšekk: ${k.kirjeldus}, ${kpEt(k.kuupaev)}`,
    summa: k.summa, obj_id: t.id,
    detailid: [`${k.read.length} tooterida`, `${nn.naabri_nimi} osa ${eur(k.naabriSumma)}`,
      k.maksja === 'naaber' ? `Maksis ${nn.naabri_nimi}` : null] });
  res.json({ ok: true, id: t.id, arvetes: t.arvetes });
});

// Olemasoleva tšeki lisamine Royal Paigalduse arvetesse või sealt eemaldamine (Materjalid → linnuke "Royali arvetes").
// body: { arvetesse: true, kaibemaks } või { arvetesse: false }
// Tšeki read, jaotus ja fail jäävad samaks; muutub ainult käibemaks ja arvetes olek.
router.post('/kulud/:id/arvetesse', noudaAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
  const v = await pool.query(`SELECT *, to_char(kuupaev, 'YYYY-MM-DD') AS kp FROM remont_kulud WHERE id=$1`, [id]);
  if (!v.rowCount) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
  const vana = v.rows[0];
  const b = req.body || {};
  const lisa = !(b.arvetesse === false || b.arvetesse === '0' || b.arvetesse === 'false');
  if (lisa && vana.arve_sisse_id) return res.json({ ok: true, id, arvetes: true });
  if (!lisa && !vana.arve_sisse_id) return res.json({ ok: true, id, arvetes: false });
  // Töötaja isikliku kaardiga makstud tšekk on arvetes kuluhüvitisena (töötajale tagasimaksmiseks) — seda siit ei eemalda.
  if (!lisa && vana.tootaja_maksis === 'isiklik') {
    return res.json({ ok: false, veateade: 'See on töötaja kuluhüvitis — muuda seda tšeki „Muuda" vaates' });
  }
  const summa = parseFloat(vana.summa) || 0;
  const km = lisa ? loeArv(b.kaibemaks) : (parseFloat(vana.kaibemaks) || 0);
  if (lisa && (!Number.isFinite(km) || km < 0 || km >= summa)) {
    return res.json({ ok: false, veateade: `Käibemaks peab olema 0 ja ${summa.toFixed(2)} € vahel` });
  }
  const readRes = await pool.query(
    `SELECT nimetus, summa, naabri_protsent, naabri_summa FROM remont_kulu_read WHERE kulu_id=$1 ORDER BY jrk, id`, [id]
  );
  let read = readRes.rows.map(x => ({
    nimetus: x.nimetus, summa: parseFloat(x.summa) || 0,
    protsent: parseFloat(x.naabri_protsent) || 0, naabriSumma: parseFloat(x.naabri_summa) || 0
  }));
  // Vanadel tšekkidel ridu pole — teeme ühe rea, mis säilitab praeguse jaotuse.
  if (!read.length) {
    const nS = parseFloat(vana.naabri_summa) || 0;
    read = [{ nimetus: vana.kirjeldus || 'Materjal', summa: r2(summa), protsent: summa > 0 ? r2(nS / summa * 100) : 0, naabriSumma: r2(nS) }];
  }
  const k = {
    kuupaev: vana.kp,
    kirjeldus: vana.kirjeldus, summa: r2(summa), maksja: vana.maksja, read,
    naabriSumma: r2(parseFloat(vana.naabri_summa) || 0), kaibemaks: r2(km), arvetesse: lisa
  };
  try {
    const t = await salvestaKulu(k, null, id);
    if (t.viga) return res.json({ ok: false, veateade: t.viga });
    // Linnukese vahetamine ei tähenda, et töötaja tšekk on üle vaadatud — taastame endise oleku.
    if (vana.tootaja_maksis) await pool.query(`UPDATE remont_kulud SET ule_vaadatud=$1 WHERE id=$2`, [!!vana.ule_vaadatud, id]);
    const nn = await minuNimi();
    await logi({ tyyp: 'kulu', tegevus: 'muutis', kes: nn.minu_nimi, ainult_admin: true, obj_id: id, summa: r2(summa),
      pealkiri: `Tšekk: ${vana.kirjeldus}, ${kpEt(vana.kp)}`,
      detailid: [lisa ? `Lisatud Royali arvetesse (käibemaks ${eur(km)})` : 'Eemaldatud Royali arvetest'] });
    res.json({ ok: true, id: t.id, arvetes: t.arvetes });
  } catch (e) {
    console.error('Tšeki arvetesse lisamine:', e);
    res.json({ ok: false, veateade: 'Arvetesse lisamine ebaõnnestus' });
  }
});

router.post('/kulud/:id/uuenda', noudaAdmin, uploadDok.single('fail'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
  const k = loeKulu(req.body || {});
  if (k.viga) return res.json({ ok: false, veateade: k.viga });
  // Töötaja kuluhüvitist (isiklik kaart, arvetes "ootel") ei tohi muutmisel arvetest välja võtta —
  // siis kaoks info, et töötajale on raha tagasi maksta.
  const v0 = await pool.query(`SELECT tootaja_maksis, arve_sisse_id FROM remont_kulud WHERE id=$1`, [id]);
  if (v0.rows.length && v0.rows[0].tootaja_maksis === 'isiklik' && v0.rows[0].arve_sisse_id && !k.arvetesse) {
    return res.json({ ok: false, veateade: 'See on töötaja kuluhüvitis — see peab jääma Royali arvetesse (märgi seal makstuks, kui töötajale on tagasi makstud)' });
  }
  const enne = await kuluSeis(id);
  const t = await salvestaKulu(k, req.file, id);
  if (t.viga) return res.json({ ok: false, veateade: t.viga });
  const parast = await kuluSeis(id);
  const nn = await minuNimi();
  const dd = kuluMuutused(enne, parast, nn);
  if (req.file) dd.push('Uus tšeki fail');
  await logi({ tyyp: 'kulu', tegevus: 'muutis', kes: nn.minu_nimi, pealkiri: `Tšekk: ${k.kirjeldus}, ${kpEt(k.kuupaev)}`,
    summa: k.summa, obj_id: id, detailid: dd.length ? dd : ['Tšekk üle vaadatud ja salvestatud (summad samad)'] });
  res.json({ ok: true, id: t.id, arvetes: t.arvetes });
});

// Kustutab tšeki. Kui see oli ka Royal Paigalduse arvetes, kustub ka sealne kirje koos failiga.
async function kustutaKuluKirje(k) {
  if (k.lisakulu_id) await pool.query(`DELETE FROM lisakulud WHERE id=$1`, [k.lisakulu_id]);
  if (k.arve_sisse_id) {
    const a = await pool.query(`DELETE FROM arve_sisse WHERE id=$1 RETURNING fail_public_id, fail_resource_type`, [k.arve_sisse_id]);
    if (a.rowCount) await kustutaFail({ public_id: a.rows[0].fail_public_id, tyyp: a.rows[0].fail_resource_type });
  } else if (!k.foto_arvest) {
    await kustutaFail({ public_id: k.foto_public_id, tyyp: k.foto_tyyp });
  }
  await pool.query(`DELETE FROM remont_kulud WHERE id=$1`, [k.id]);
}
// Kinnita tšekk ilma muutmata (praegune jaotus on õige) — kaob "kinnitamata" märge
router.post('/kulud/:id/kinnita', noudaAdmin, async (req, res) => {
  const r = await pool.query(
    `UPDATE remont_kulud SET arvetest_tulnud=false, ule_vaadatud=true WHERE id=$1 RETURNING id`, [req.params.id]);
  if (!r.rowCount) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
  const ks = await kuluSeis(req.params.id), nn = await minuNimi();
  if (ks) await logi({ tyyp: 'kulu', tegevus: 'kinnitas', kes: nn.minu_nimi, pealkiri: `Tšekk: ${ks.pood}, ${kpEt(ks.kuupaev)}`,
    summa: ks.summa, obj_id: parseInt(req.params.id, 10), detailid: [`Jaotus kinnitatud — ${nn.naabri_nimi} osa ${eur(ks.naabri)}`] });
  res.json({ ok: true });
});
router.delete('/kulud/:id', noudaAdmin, async (req, res) => {
  const v = await pool.query(`SELECT * FROM remont_kulud WHERE id=$1`, [req.params.id]);
  if (!v.rowCount) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
  const ks = await kuluSeis(req.params.id), nn = await minuNimi();
  const peidus = await onPeidus(req.params.id);
  if (peidus) await peidaLogi(req.params.id);
  await kustutaKuluKirje(v.rows[0]);
  if (ks) await logi({ tyyp: 'kulu', tegevus: 'kustutas', ainult_admin: peidus, kes: nn.minu_nimi, pealkiri: `Tšekk: ${ks.pood}, ${kpEt(ks.kuupaev)}`,
    summa: ks.summa, obj_id: parseInt(req.params.id, 10), detailid: [`${nn.naabri_nimi} osa oli ${eur(ks.naabri)}`, ks.ridu ? `${ks.ridu} tooterida` : null] });
  res.json({ ok: true });
});

// ── TÖÖTAJA: TŠEKI LISAMINE (moodul "Telje 10 tšekid", leht /telje10-tsekk) ──────────────
// Töötaja pildistab tšeki, AI loeb read, töötaja märgib read, mis on Ralfi kulu (ülejäänud on tema
// enda ostud, nt energiajook), ja valib, kuidas maksis:
//   isiklik  — tšekk läheb Royal Paigalduse arvetesse kuluhüvitisena (staatus "ootel" = maksa töötajale)
//   ettevote — märgitud ridade summa läheb töötaja lisakuludesse (makstakse koos tema arvega)
// Jaotuse Kerttuga määrab admin hiljem ("Detailne jagamine"), töötaja seda ei näe.
async function onTsekiLubatud(workerId) {
  if (!workerId) return false;
  const r = await pool.query(
    `SELECT 1 FROM remont_tsekk_lubatud l JOIN workers w ON w.id = l.worker_id WHERE l.worker_id=$1 AND w.aktiivne=true`,
    [workerId]
  );
  return r.rows.length > 0;
}
async function noudaTsekiTootajat(req, res, next) {
  if (!req.session || !req.session.workerId) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
  if (!(await onTsekiLubatud(req.session.workerId))) return res.status(403).json({ ok: false, veateade: 'Sul pole Telje 10 tšekkide ligipääsu. Palun küsi adminilt.' });
  next();
}
// AI lugemine maksab — üks töötaja võib päevas lugeda kuni 40 tšekki.
const aiLugemised = new Map();
function aiLimiitTais(workerId) {
  const paev = new Date().toISOString().slice(0, 10);
  const v = aiLugemised.get(workerId);
  if (!v || v.paev !== paev) { aiLugemised.set(workerId, { paev, arv: 1 }); return false; }
  v.arv++;
  return v.arv > 40;
}
const puhas = (t, max) => String(t == null ? '' : t).replace(/[<>]/g, '').trim().slice(0, max);

router.get('/tootaja/kontroll', async (req, res) => {
  res.json({ ok: true, lubatud: await onTsekiLubatud(req.session && req.session.workerId) });
});

router.post('/tootaja/loe', noudaTsekiTootajat, aiFailid(uploadDok), async (req, res) => {
  if (!req.file) return res.json({ ok: false, veateade: 'Faili ei leitud' });
  if (aiLimiitTais(req.session.workerId)) return res.json({ ok: false, veateade: 'Tänane AI lugemiste piir on täis — sisesta read käsitsi.' });
  res.json(await loeTsekk(req));
});

router.post('/tootaja/tsekk', noudaTsekiTootajat, uploadDok.single('fail'), async (req, res) => {
  const b = req.body || {};
  if (!req.file) return res.json({ ok: false, veateade: 'Lisa tšeki pilt' });
  if (!onKuupaev(b.kuupaev)) return res.json({ ok: false, veateade: 'Vali kuupäev' });
  const pood = puhas(b.pood, 200);
  if (!pood) return res.json({ ok: false, veateade: 'Kirjuta, kust osteti' });
  const maksis = b.maksis === 'isiklik' ? 'isiklik' : (b.maksis === 'ettevote' ? 'ettevote' : null);
  if (!maksis) return res.json({ ok: false, veateade: 'Vali, kuidas maksid' });
  let sisend;
  try { sisend = JSON.parse(b.read || '[]'); } catch (e) { sisend = null; }
  if (!Array.isArray(sisend) || !sisend.length || sisend.length > 200) return res.json({ ok: false, veateade: 'Tšekil pole ridu' });
  const minu = [], oma = [];
  for (const x of sisend) {
    const nimetus = puhas(x && x.nimetus, 200);
    const summa = loeArv(x && x.summa);
    if (!nimetus || !Number.isFinite(summa) || summa === 0) return res.json({ ok: false, veateade: 'Igal real peab olema nimetus ja summa' });
    (x.ralfile ? minu : oma).push({ nimetus, summa: r2(summa) });
  }
  if (!minu.length) return res.json({ ok: false, veateade: 'Märgi vähemalt üks rida, mis on Telje 10 kulu' });
  const summa = r2(minu.reduce((s, x) => s + x.summa, 0));
  const ridadeKokku = r2(summa + oma.reduce((s, x) => s + x.summa, 0));
  let kokku = loeArv(b.tsekk_kokku);
  if (!Number.isFinite(kokku) || kokku <= 0) kokku = ridadeKokku;
  if (summa <= 0) return res.json({ ok: false, veateade: 'Märgitud ridade summa peab olema positiivne' });
  if (summa > r2(kokku) + 0.02) return res.json({ ok: false, veateade: 'Märgitud read on suuremad kui tšeki summa — kontrolli summasid' });
  // Käibemaks proportsionaalselt märgitud osale (tšekil on käibemaks kogu ostu kohta).
  const kmKokku = loeArv(b.kaibemaks);
  const kaibemaks = Number.isFinite(kmKokku) && kmKokku > 0 && kmKokku < kokku ? r2(kmKokku * summa / kokku) : 0;
  const w = await pool.query(`SELECT nimi FROM workers WHERE id=$1`, [req.session.workerId]);
  const k = {
    kuupaev: b.kuupaev, kirjeldus: pood, summa, maksja: 'mina', naabriSumma: 0, kaibemaks,
    read: minu.map(x => ({ nimetus: x.nimetus, summa: x.summa, protsent: 0, naabriSumma: 0 })),
    arvetesse: maksis === 'isiklik',
    tootaja: { id: req.session.workerId, nimi: w.rows.length ? w.rows[0].nimi : 'töötaja', maksis, tsekkKokku: r2(kokku), omaOstud: oma }
  };
  const t = await salvestaKulu(k, req.file, null);
  if (t.viga) return res.json({ ok: false, veateade: t.viga });
  await logi({ tyyp: 'kulu', tegevus: 'lisas', kes: k.tootaja.nimi, kes_naabrile: 'Royal Paigaldus',
    pealkiri: `Tšekk: ${pood}, ${kpEt(b.kuupaev)}`, summa, obj_id: t.id,
    detailid: [`${minu.length} tooterida`, 'Jaotus veel määramata'],
    admin_markus: `${k.tootaja.nimi} maksis ${maksis === 'isiklik' ? 'isikliku kaardiga (kuluhüvitis)' : 'oma ettevõtte kaardiga (lisakulu)'}` });
  res.json({ ok: true, id: t.id, summa, maksis });
});

// Töötaja enda lisatud tšekid (viimased 50).
router.get('/tootaja/minu', noudaTsekiTootajat, async (req, res) => {
  const r = await pool.query(
    `SELECT k.id, to_char(k.kuupaev, 'YYYY-MM-DD') AS kuupaev, k.kirjeldus, k.summa, k.tsekk_kokku, k.tootaja_maksis,
            k.ule_vaadatud, k.loodud > NOW() - INTERVAL '24 hours' AS varske, a.staatus AS arve_staatus, k.arve_sisse_id
     FROM remont_kulud k LEFT JOIN arve_sisse a ON a.id = k.arve_sisse_id
     WHERE k.tootaja_id=$1 ORDER BY k.loodud DESC LIMIT 50`,
    [req.session.workerId]
  );
  res.json({ ok: true, tsekid: r.rows.map(x => ({
    id: x.id, kuupaev: x.kuupaev, pood: x.kirjeldus, summa: parseFloat(x.summa) || 0,
    tsekk_kokku: x.tsekk_kokku === null ? null : parseFloat(x.tsekk_kokku), maksis: x.tootaja_maksis,
    huvitis: x.tootaja_maksis === 'isiklik' ? (x.arve_staatus === 'makstud' ? 'makstud' : 'ootel') : null,
    saab_kustutada: x.varske && !x.ule_vaadatud && x.arve_staatus !== 'makstud'
  })) });
});

// Töötaja saab oma tšeki kustutada 24 tunni jooksul, kuni admin pole seda üle vaadanud ega välja maksnud.
router.delete('/tootaja/tsekk/:id', noudaTsekiTootajat, async (req, res) => {
  const v = await pool.query(
    `SELECT k.*, a.staatus AS arve_staatus FROM remont_kulud k LEFT JOIN arve_sisse a ON a.id = k.arve_sisse_id
     WHERE k.id=$1 AND k.tootaja_id=$2`,
    [parseInt(req.params.id, 10) || 0, req.session.workerId]
  );
  if (!v.rowCount) return res.json({ ok: false, veateade: 'Tšekki ei leitud' });
  const k = v.rows[0];
  const varske = (Date.now() - new Date(k.loodud).getTime()) < 24 * 3600 * 1000;
  if (!varske || !!k.ule_vaadatud === true || k.arve_staatus === 'makstud') {
    return res.json({ ok: false, veateade: 'Seda tšekki ei saa enam kustutada — palun ütle Ralfile.' });
  }
  const peidus = await onPeidus(k.id);
  if (peidus) await peidaLogi(k.id);
  await kustutaKuluKirje(k);
  {
    const w = await pool.query(`SELECT nimi FROM workers WHERE id=$1`, [req.session.workerId]);
    await logi({ tyyp: 'kulu', tegevus: 'kustutas', ainult_admin: peidus, kes: w.rows.length ? w.rows[0].nimi : 'töötaja', kes_naabrile: 'Royal Paigaldus',
      pealkiri: `Tšekk: ${k.kirjeldus}, ${kpEt(new Date(k.kuupaev).toLocaleDateString('sv-SE', { timeZone: 'Europe/Tallinn' }))}`,
      summa: parseFloat(k.summa) || 0, obj_id: k.id, detailid: ['Lisaja kustutas oma tšeki 24 h jooksul'] });
  }
  res.json({ ok: true });
});

// ── ADMIN: kes saab Telje 10 tšekke lisada (töötaja profiil → Moodulid) ──
router.get('/admin/lubatud', noudaAdmin, async (req, res) => {
  const r = await pool.query(
    `SELECT w.id, w.nimi, EXISTS(SELECT 1 FROM remont_tsekk_lubatud l WHERE l.worker_id=w.id) AS lubatud
     FROM workers w WHERE w.aktiivne=true ORDER BY w.nimi`
  );
  res.json(r.rows);
});
router.post('/admin/lubatud/:workerId', noudaAdmin, async (req, res) => {
  const id = parseInt(req.params.workerId, 10);
  if (!Number.isInteger(id)) return res.json({ ok: false, veateade: 'Töötajat ei leitud' });
  if ((req.body || {}).lubatud) {
    await pool.query(`INSERT INTO remont_tsekk_lubatud (worker_id) VALUES ($1) ON CONFLICT DO NOTHING`, [id]);
  } else {
    await pool.query(`DELETE FROM remont_tsekk_lubatud WHERE worker_id=$1`, [id]);
  }
  res.json({ ok: true });
});

// ── ADMIN: MAKSED ─────────────────────────────────────────────────────────
router.post('/maksed', noudaAdmin, async (req, res) => {
  const b = req.body || {};
  const summa = loeArv(b.summa);
  if (!onKuupaev(b.kuupaev)) return res.json({ ok: false, veateade: 'Vali kuupäev' });
  if (!Number.isFinite(summa) || summa <= 0) return res.json({ ok: false, veateade: 'Summa peab olema positiivne arv' });
  await pool.query(
    `INSERT INTO remont_maksed (kuupaev, summa, suund, kommentaar) VALUES ($1,$2,$3,$4)`,
    [b.kuupaev, r2(summa), b.suund === 'naabrile' ? 'naabrile' : 'naabrilt', String(b.kommentaar || '').trim().slice(0, 300)]
  );
  {
    const nn = await minuNimi(), uusId = (await pool.query(`SELECT MAX(id) AS id FROM remont_maksed`)).rows[0].id;
    const kom = String(b.kommentaar || '').trim();
    await logi({ tyyp: 'makse', tegevus: 'lisas', kes: nn.minu_nimi, obj_id: uusId, summa: r2(summa),
      pealkiri: `Makse ${b.suund === 'naabrile' ? nn.minu_nimi + ' → ' + nn.naabri_nimi : nn.naabri_nimi + ' → ' + nn.minu_nimi}, ${kpEt(b.kuupaev)}`,
      detailid: kom ? [kom.slice(0, 300)] : [] });
  }
  res.json({ ok: true });
});

router.delete('/maksed/:id', noudaAdmin, async (req, res) => {
  const r = await pool.query(`DELETE FROM remont_maksed WHERE id=$1 RETURNING id, to_char(kuupaev,'YYYY-MM-DD') AS kp, summa, suund`, [req.params.id]);
  if (!r.rowCount) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
  const m = r.rows[0], nn = await minuNimi();
  await logi({ tyyp: 'makse', tegevus: 'kustutas', kes: nn.minu_nimi, obj_id: m.id, summa: parseFloat(m.summa) || 0,
    pealkiri: `Makse ${m.suund === 'naabrile' ? nn.minu_nimi + ' → ' + nn.naabri_nimi : nn.naabri_nimi + ' → ' + nn.minu_nimi}, ${kpEt(m.kp)}` });
  res.json({ ok: true });
});

// ── LOGI (admin + naaber) ─────────────────────────────────────────────────
// Kõik sündmused ajalises järjekorras: millal ja kes mida sisestas, muutis või kustutas.
// Allikad:
//  * remont_logi — selle mooduli tegevused (tšekid, maksed, jaotus, seaded), kirjutatakse alates logi loomisest
//  * audit_log — töötajate töökirjete lisamine/muutmine/kustutamine (rakendus on seda alati salvestanud)
//  * TAGANTJÄRELE: tšekid, maksed ja töökirjed, mille kohta logirida pole, saavad sündmuse oma loomise ajast
// Kerttule ei näidata: raamatupidamise sündmusi (ainult_admin), kes töötajatest tšeki lisas ja kuidas maksis,
// km-e, lisakulusid ega tunnitasusid.
const TLN = (col) => `to_char((${col} AT TIME ZONE current_setting('TimeZone')) AT TIME ZONE 'Europe/Tallinn', 'YYYY-MM-DD HH24:MI:SS')`;
const LOGI_ALGUS = '2026-09-15'; // TELJE 10 algas oktoobris 2026 — varasemaid audit_log ridu pole vaja lugeda
function audKp(x) {
  if (!x) return '';
  const s = String(x);
  if (s.length > 10 && s.includes('T')) {
    const d = new Date(s);
    if (!isNaN(d)) return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Tallinn' });
  }
  return s.slice(0, 10);
}
const kell = (x) => (x == null ? '' : String(x).slice(0, 5));
const tundi = (x) => String(r2(parseFloat(x) || 0)).replace('.', ',') + ' h';
function paevaVahe(aeg, kp) {
  const a = new Date(String(aeg).slice(0, 10) + 'T12:00:00Z'), b = new Date(String(kp).slice(0, 10) + 'T12:00:00Z');
  return isNaN(a) || isNaN(b) ? 0 : Math.round((a - b) / 86400000);
}

router.get('/logi', noudaVaatajat, async (req, res) => {
  try { await syncArvetest(); } catch (e) { console.error('TELJE 10 arvete sünkroonimine:', e.message); }
  // ?eelvaade=1 — admin vaatab logi Kerttu pilguga (sama mis "Kerttu vaade" nupp)
  const onAdmin = req.remontRoll === 'admin' && req.query.eelvaade !== '1';
  const sR = await pool.query(`SELECT * FROM remont_seaded WHERE id=1`);
  const seaded = sR.rows[0];
  const M = seaded.minu_nimi, N = seaded.naabri_nimi, ettevoteId = seaded.ettevote_id;
  const eR = await pool.query(`SELECT nimi FROM ettevotted WHERE id=$1`, [ettevoteId]);
  const ettevoteNimi = eR.rows.length ? eR.rows[0].nimi : ETTEVOTTE_NIMI;
  const syndmused = [];
  const lisa = (e) => syndmused.push(Object.assign({ detailid: [], summa: null, markus: '', taastatud: false, jrk: syndmused.length }, e));

  // Tšekid, mida Kerttu ei näe — tema logis pole neist ka ühtegi rida
  const pR = await pool.query(`SELECT k.id FROM remont_kulud k WHERE ${PEIDUS_SQL}`);
  const peidus = new Set(pR.rows.map(x => x.id));

  // 1) Mooduli enda logi
  const lR = await pool.query(
    `SELECT id, ${TLN('loodud')} AS aeg, tyyp, tegevus, kes, kes_naabrile, pealkiri, detailid, summa, obj_id, ainult_admin, admin_markus
     FROM remont_logi ${onAdmin ? '' : 'WHERE ainult_admin = false'} ORDER BY loodud, id`);
  const logitudKulud = new Set(), logitudMaksed = new Set();
  lR.rows.forEach(x => {
    if (x.tegevus === 'lisas' && x.tyyp === 'kulu' && x.obj_id) logitudKulud.add(x.obj_id);
    if (x.tegevus === 'lisas' && x.tyyp === 'makse' && x.obj_id) logitudMaksed.add(x.obj_id);
    const peidetud = x.tyyp === 'kulu' && peidus.has(x.obj_id);
    if (peidetud && !onAdmin) return;
    lisa({
      aeg: x.aeg, tyyp: x.tyyp, tegevus: x.tegevus,
      kes: onAdmin ? (x.kes || '') : (x.kes_naabrile || x.kes || ''),
      pealkiri: x.pealkiri, detailid: Array.isArray(x.detailid) ? x.detailid : [],
      summa: x.summa === null ? null : parseFloat(x.summa),
      markus: onAdmin ? (x.admin_markus || '') + (x.ainult_admin || peidetud ? (x.admin_markus ? ' · ' : '') + 'nähtav ainult sulle' : '') : ''
    });
  });

  // 2) Tšekid, mille lisamise kohta logirida pole (lisatud enne logi loomist) — aeg tšeki loomisest
  const kR = await pool.query(
    `SELECT k.id, ${TLN('LEAST(k.loodud, COALESCE(a.loodud, k.loodud))')} AS aeg, to_char(k.kuupaev,'YYYY-MM-DD') AS kp,
            k.kirjeldus, k.summa, k.naabri_summa, k.maksja, k.tootaja_maksis, k.arvetest_tulnud, k.ule_vaadatud, w.nimi AS tootaja,
            (SELECT COUNT(*) FROM remont_kulu_read r WHERE r.kulu_id = k.id) AS ridu
     FROM remont_kulud k LEFT JOIN arve_sisse a ON a.id = k.arve_sisse_id LEFT JOIN workers w ON w.id = k.tootaja_id`);
  kR.rows.forEach(k => {
    if (logitudKulud.has(k.id)) return;
    if (peidus.has(k.id) && !onAdmin) return;
    const kinnitamata = k.arvetest_tulnud || (k.tootaja_maksis && !k.ule_vaadatud);
    lisa({
      aeg: k.aeg, tyyp: 'kulu', tegevus: 'lisas', taastatud: true,
      kes: k.tootaja_maksis ? (onAdmin ? (k.tootaja || 'töötaja') : 'Royal Paigaldus') : M,
      pealkiri: `Tšekk: ${k.kirjeldus}, ${kpEt(k.kp)}`, summa: parseFloat(k.summa) || 0,
      detailid: [parseInt(k.ridu, 10) ? `${parseInt(k.ridu, 10)} tooterida` : null,
        kinnitamata ? 'Jaotus veel kinnitamata' : `${N} osa praegu ${eur(k.naabri_summa)}`,
        k.maksja === 'naaber' ? `Maksis ${N}` : null, k.arvetest_tulnud ? 'Lisatud Arvete lehel' : null].filter(Boolean),
      markus: onAdmin && k.tootaja_maksis ? `${k.tootaja || 'töötaja'} maksis ${k.tootaja_maksis === 'isiklik' ? 'isikliku kaardiga' : 'oma ettevõtte kaardiga'}` : (onAdmin && peidus.has(k.id) ? 'nähtav ainult sulle' : '')
    });
  });

  // 3) Maksed ilma logireata
  const mR = await pool.query(`SELECT id, ${TLN('loodud')} AS aeg, to_char(kuupaev,'YYYY-MM-DD') AS kp, summa, suund, kommentaar FROM remont_maksed`);
  mR.rows.forEach(m => {
    if (logitudMaksed.has(m.id)) return;
    lisa({ aeg: m.aeg, tyyp: 'makse', tegevus: 'lisas', taastatud: true, kes: M, summa: parseFloat(m.summa) || 0,
      pealkiri: `Makse ${m.suund === 'naabrile' ? M + ' → ' + N : N + ' → ' + M}, ${kpEt(m.kp)}`,
      detailid: m.kommentaar ? [m.kommentaar] : [] });
  });

  // 4) Töökirjed: audit_log + praegused kirjed
  const osadR = await pool.query(`SELECT id, nimi FROM objektid WHERE ettevote_id=$1`, [ettevoteId]);
  const osaNimi = {};
  osadR.rows.forEach(o => { osaNimi[String(o.id)] = o.nimi; });
  const tR = await pool.query(
    `SELECT t.id, ${TLN('t.loodud')} AS aeg, to_char(t.kuupaev,'YYYY-MM-DD') AS kp, to_char(t.algus,'HH24:MI') AS algus,
            to_char(t.lopp,'HH24:MI') AS lopp, t.tunnid, t.kommentaar, t.objekt_id, w.nimi AS tootaja
     FROM tookirjed t JOIN workers w ON w.id = t.worker_id WHERE t.ettevote_id=$1`, [ettevoteId]);
  const kirjed = new Set(tR.rows.map(t => String(t.id)));
  const tootajaKirjel = {};
  tR.rows.forEach(t => { tootajaKirjel[String(t.id)] = t.tootaja; });

  const aR = await pool.query(
    `SELECT a.tegevus, a.details, ${TLN('a.loodud')} AS aeg, w.nimi AS kes
     FROM audit_log a LEFT JOIN workers w ON w.id = a.worker_id
     WHERE a.tegevus IN ('LISA_TOOKIRJE','LISA_TOOKIRJE_KAASLASELE','MUUDA_TOOKIRJE','KUSTUTA_TOOKIRJE','ADMIN_MUUTIS_TOOKIRJET','ADMIN_KUSTUTAS_TOOKIRJE')
       AND a.loodud >= $1
     ORDER BY a.loodud, a.id`, [LOGI_ALGUS]);
  const audit = [];
  aR.rows.forEach(r => {
    let d;
    try { d = typeof r.details === 'string' ? JSON.parse(r.details) : r.details; } catch (e) { return; }
    if (!d || d.kirje_id === undefined || d.kirje_id === null) return;
    audit.push({ tegevus: r.tegevus, d, aeg: r.aeg, kes: r.kes || '', id: String(d.kirje_id) });
    // Ka kustutatud TELJE 10 kirjed tunneb ära lisamise logirea järgi
    if ((r.tegevus === 'LISA_TOOKIRJE' || r.tegevus === 'LISA_TOOKIRJE_KAASLASELE') && String(d.ettevote_id) === String(ettevoteId)) {
      kirjed.add(String(d.kirje_id));
      if (r.tegevus === 'LISA_TOOKIRJE' && !tootajaKirjel[String(d.kirje_id)]) tootajaKirjel[String(d.kirje_id)] = r.kes;
      if (r.tegevus === 'LISA_TOOKIRJE_KAASLASELE' && !tootajaKirjel[String(d.kirje_id)]) tootajaKirjel[String(d.kirje_id)] = d.kaaslane;
    }
  });
  const lisatudLogiga = new Set();
  const hiline = (aeg, kp) => {
    const v = paevaVahe(aeg, kp);
    return v >= 2 ? `Kirja pandud ${v} päeva pärast tööd` : null;
  };
  audit.forEach(a => {
    const d = a.d;
    if (a.tegevus === 'KUSTUTA_TOOKIRJE') {
      if (!kirjed.has(a.id) && d.ettevote !== ettevoteNimi) return;
    } else if (!kirjed.has(a.id)) return;
    const kp = audKp(d.kuupaev);
    if (a.tegevus === 'LISA_TOOKIRJE' || a.tegevus === 'LISA_TOOKIRJE_KAASLASELE') {
      lisatudLogiga.add(a.id);
      const kaaslasele = a.tegevus === 'LISA_TOOKIRJE_KAASLASELE';
      lisa({ aeg: a.aeg, tyyp: 'too', tegevus: 'lisas', kes: a.kes,
        pealkiri: `Tunnid${kaaslasele ? ' töötajale ' + (d.kaaslane || '') : ''}: ${kpEt(kp)} ${kell(d.algus)}–${kell(d.lopp)} (${tundi(d.tunnid)})`,
        detailid: [d.objekt_id && osaNimi[String(d.objekt_id)] ? 'Tööosa: ' + osaNimi[String(d.objekt_id)] : null,
          d.kommentaar ? String(d.kommentaar).slice(0, 300) : null, hiline(a.aeg, kp)] });
    } else if (a.tegevus === 'MUUDA_TOOKIRJE') {
      const dd = [];
      const vkp = audKp(d.vana_kuupaev);
      if (vkp && kp && vkp !== kp) dd.push(`Kuupäev ${kpEt(vkp)} → ${kpEt(kp)}`);
      if (d.vana_algus !== undefined && (kell(d.vana_algus) !== kell(d.algus) || kell(d.vana_lopp) !== kell(d.lopp)))
        dd.push(`Kellaaeg ${kell(d.vana_algus)}–${kell(d.vana_lopp)} → ${kell(d.algus)}–${kell(d.lopp)}`);
      if (d.vana_tunnid !== undefined && r2(d.vana_tunnid) !== r2(d.tunnid)) dd.push(`Tunnid ${tundi(d.vana_tunnid)} → ${tundi(d.tunnid)}`);
      if (d.vana_kommentaar !== undefined && String(d.vana_kommentaar || '') !== String(d.kommentaar || ''))
        dd.push(`Kirjeldus „${String(d.vana_kommentaar || '—').slice(0, 120)}“ → „${String(d.kommentaar || '—').slice(0, 120)}“`);
      if (!dd.length) return; // muutus ainult km/lisakulu vms — see pole jagamise osa
      lisa({ aeg: a.aeg, tyyp: 'too', tegevus: 'muutis', kes: a.kes, pealkiri: `Tunnid muudetud: ${kpEt(kp)}`, detailid: dd });
    } else if (a.tegevus === 'ADMIN_MUUTIS_TOOKIRJET') {
      const v = d.vana || {}, u = d.uus || {}, dd = [];
      if (audKp(v.kuupaev) !== audKp(u.kuupaev)) dd.push(`Kuupäev ${kpEt(audKp(v.kuupaev))} → ${kpEt(audKp(u.kuupaev))}`);
      if (kell(v.algus) !== kell(u.algus) || kell(v.lopp) !== kell(u.lopp)) dd.push(`Kellaaeg ${kell(v.algus)}–${kell(v.lopp)} → ${kell(u.algus)}–${kell(u.lopp)}`);
      if (r2(v.tunnid) !== r2(u.tunnid)) dd.push(`Tunnid ${tundi(v.tunnid)} → ${tundi(u.tunnid)}`);
      if (!dd.length) dd.push('Kirjeldus või muu info muudetud');
      lisa({ aeg: a.aeg, tyyp: 'too', tegevus: 'muutis', kes: M,
        pealkiri: `Tunnid muudetud (${a.kes || tootajaKirjel[a.id] || 'töötaja'}): ${kpEt(audKp(u.kuupaev || v.kuupaev))}`, detailid: dd });
    } else if (a.tegevus === 'KUSTUTA_TOOKIRJE' || a.tegevus === 'ADMIN_KUSTUTAS_TOOKIRJE') {
      const admin = a.tegevus === 'ADMIN_KUSTUTAS_TOOKIRJE';
      lisa({ aeg: a.aeg, tyyp: 'too', tegevus: 'kustutas', kes: admin ? M : a.kes,
        pealkiri: `Tunnid kustutatud${admin ? ' (' + (a.kes || tootajaKirjel[a.id] || 'töötaja') + ')' : ''}: ${kpEt(kp)} ${kell(d.algus)}–${kell(d.lopp)} (${tundi(d.tunnid)})`,
        detailid: d.objekt ? ['Tööosa: ' + d.objekt] : [] });
    }
  });
  // Töökirjed, mille lisamise logirida pole — aeg kirje loomisest
  tR.rows.forEach(t => {
    if (lisatudLogiga.has(String(t.id))) return;
    lisa({ aeg: t.aeg, tyyp: 'too', tegevus: 'lisas', kes: t.tootaja, taastatud: true,
      pealkiri: `Tunnid: ${kpEt(t.kp)} ${t.algus}–${t.lopp} (${tundi(t.tunnid)})`,
      detailid: [t.objekt_id && osaNimi[String(t.objekt_id)] ? 'Tööosa: ' + osaNimi[String(t.objekt_id)] : null,
        t.kommentaar ? String(t.kommentaar).slice(0, 300) : null, hiline(t.aeg, t.kp)].filter(Boolean) });
  });

  syndmused.forEach(e => { e.detailid = (e.detailid || []).filter(Boolean); });
  // Uuemad eespool; sama sekundi sündmustest hiljem lisatu eespool
  syndmused.sort((a, b) => String(b.aeg).localeCompare(String(a.aeg)) || b.jrk - a.jrk);
  syndmused.forEach(e => { e.aeg = String(e.aeg).slice(0, 16); delete e.jrk; });
  res.json({ ok: true, syndmused });
});

// ── EXCEL (admin + naaber) ────────────────────────────────────────────────
// Sama kujundus mis admini raportil: tumesinine pealkiri, punane päis, vahelduvad read, sinine KOKKU-rida.
router.get('/excel', noudaVaatajat, async (req, res) => {
  const ExcelJS = require('exceljs');
  // Kerttu (ja admini "Kerttu vaade", ?eelvaade=1) saab faili ilma peidetud tšekkideta
  const d = await koguAndmed(req.remontRoll !== 'admin' || req.query.eelvaade === '1');
  const s = d.seaded, k = d.kokku;
  const wb = new ExcelJS.Workbook();
  const RAHA = '#,##0.00 "€"';
  const piir = { style: 'thin', color: { argb: 'FFB8CCE4' } };
  const raam = { top: piir, bottom: piir, left: piir, right: piir };

  // Üks tabelileht. veerud: [{ pealkiri, laius, fmt }], read: massiivid, kokku: massiiv (või null).
  function leht(nimi, pealkiri, veerud, read, kokku) {
    const ws = wb.addWorksheet(nimi);
    const n = veerud.length;
    ws.mergeCells(1, 1, 1, n);
    const t = ws.getCell(1, 1);
    t.value = pealkiri;
    t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    t.font = { name: 'Arial', bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    t.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(1).height = 34;
    const hdr = ws.getRow(2);
    hdr.height = 32;
    veerud.forEach((v, i) => {
      const c = hdr.getCell(i + 1);
      c.value = v.pealkiri;
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0504D' } };
      c.font = { name: 'Arial', bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      c.border = raam;
      ws.getColumn(i + 1).width = v.laius;
    });
    function kirjuta(rida, vaartused, taust, paks, fondiVarv) {
      vaartused.forEach((val, i) => {
        const c = rida.getCell(i + 1);
        c.value = val === undefined ? null : val;
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: taust } };
        c.font = { name: 'Arial', size: 10, bold: paks, color: { argb: fondiVarv } };
        c.border = raam;
        c.alignment = { vertical: 'middle', wrapText: !veerud[i].fmt, horizontal: typeof val === 'number' ? 'right' : 'left' };
        if (veerud[i].fmt && typeof val === 'number') c.numFmt = veerud[i].fmt;
      });
    }
    read.forEach((r, i) => kirjuta(ws.getRow(3 + i), r, i % 2 === 0 ? 'FFFFFFFF' : 'FFDCE6F1', false, 'FF000000'));
    if (kokku) kirjuta(ws.getRow(3 + read.length), kokku, 'FF1F3864', true, 'FFFFFFFF');
    if (read.length) ws.autoFilter = { from: { row: 2, column: 1 }, to: { row: 2, column: n } };
    ws.views = [{ state: 'frozen', ySplit: 2 }];
    return ws;
  }

  // Leht 1: kokkuvõte
  const wsK = wb.addWorksheet('Kokkuvõte');
  wsK.getColumn(1).width = 52; wsK.getColumn(2).width = 18;
  wsK.mergeCells('A1:B1');
  wsK.getCell('A1').value = `${s.projekti_nimi} — ${s.minu_nimi} ja ${s.naabri_nimi}`;
  wsK.getCell('A1').font = { name: 'Arial', bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  wsK.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
  wsK.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' };
  wsK.getRow(1).height = 32;
  wsK.mergeCells('A2:B2');
  const tana = new Date().toISOString().slice(0, 10);
  wsK.getCell('A2').value = `Seis ${kpEt(tana)} · tunnihind ${s.tunnihind.toFixed(2)} €/h (käibemaksuta)`;
  wsK.getCell('A2').font = { name: 'Arial', italic: true, color: { argb: 'FF666666' } };
  let rida = 4;
  function kv(silt, vaartus, fmt, paks) {
    wsK.getCell('A' + rida).value = silt;
    wsK.getCell('A' + rida).font = { name: 'Arial', bold: !!paks };
    const c = wsK.getCell('B' + rida);
    c.value = vaartus;
    c.font = { name: 'Arial', bold: !!paks };
    if (fmt) c.numFmt = fmt;
    rida++;
  }
  kv('TÖÖ', null, null, true);
  kv('Töötunde kokku', k.tunnid, '0.00 "h"');
  kv(`${s.naabri_nimi} osa tundidest`, k.naabri_tunnid, '0.00 "h"');
  kv(`${s.naabri_nimi} töö eest (${s.tunnihind.toFixed(2)} €/h)`, k.naabri_too, RAHA, true);
  rida++;
  kv('MATERJALID', null, null, true);
  kv('Materjale ostetud kokku', k.materjal, RAHA);
  kv(`${s.naabri_nimi} osa materjalidest`, k.naabri_materjal, RAHA);
  kv(`${s.minu_nimi} osa materjalidest`, k.minu_materjal, RAHA);
  rida++;
  kv('ARVELDUS', null, null, true);
  kv(`${s.naabri_nimi} töö eest`, k.naabri_too, RAHA);
  kv(`+ ${s.naabri_nimi} osa ${s.minu_nimi} ostudest`, k.minu_ostudest_naabri_osa, RAHA);
  kv(`− ${s.minu_nimi} osa ${s.naabri_nimi} ostudest`, -k.naabri_ostudest_minu_osa, RAHA);
  kv(`− ${s.naabri_nimi} on tasunud`, -k.makstud_naabrilt, RAHA);
  if (k.makstud_naabrile) kv(`+ ${s.minu_nimi} on tagasi maksnud`, k.makstud_naabrile, RAHA);
  kv(k.saldo >= 0 ? `${s.naabri_nimi} tasuda jäänud` : `${s.minu_nimi} tasuda jäänud`, Math.abs(k.saldo), RAHA, true);
  if (k.maaramata_toid) {
    rida++;
    kv(`NB! ${k.maaramata_toid} töökirjel on jaotus veel määramata — need pole summades sees.`, null, null, true);
  }

  // Leht 2: tööd
  const vanimEes = (a, b) => a.kuupaev.localeCompare(b.kuupaev) || a.id - b.id;
  const tood = d.tood.slice().sort(vanimEes);
  leht('Tööd', `Tehtud tööd — ${s.tunnihind.toFixed(2)} €/h`, [
    { pealkiri: 'Kuupäev', laius: 12 }, { pealkiri: 'Tööosa', laius: 26 }, { pealkiri: 'Töötaja', laius: 20 },
    { pealkiri: 'Kirjeldus', laius: 44 }, { pealkiri: 'Tunnid', laius: 10, fmt: '0.00' },
    { pealkiri: `${s.naabri_nimi} osa %`, laius: 12, fmt: '0.##"%"' },
    { pealkiri: `${s.naabri_nimi} tunnid`, laius: 12, fmt: '0.00' },
    { pealkiri: `${s.naabri_nimi} summa`, laius: 14, fmt: RAHA }
  ], tood.map(t => [
    kpEt(t.kuupaev), t.osa_nimi || '—', t.tootaja, t.kommentaar, t.tunnid,
    t.naabri_protsent === null ? 'määramata' : t.naabri_protsent, t.naabri_tunnid, t.naabri_summa
  ]), ['KOKKU', '', '', '', k.tunnid, '', k.naabri_tunnid, k.naabri_too]);

  // Leht 3: materjalid
  const kulud = d.kulud.slice().sort(vanimEes);
  leht('Materjalid', 'Materjalid ja tšekid', [
    { pealkiri: 'Kuupäev', laius: 12 }, { pealkiri: 'Mis osteti', laius: 40 }, { pealkiri: 'Tööosa', laius: 24 },
    { pealkiri: 'Kes maksis', laius: 14 }, { pealkiri: 'Summa', laius: 14, fmt: RAHA },
    { pealkiri: `${s.minu_nimi} osa`, laius: 14, fmt: RAHA }, { pealkiri: `${s.naabri_nimi} osa`, laius: 14, fmt: RAHA },
    { pealkiri: 'Tšeki foto', laius: 50 }
  ], kulud.map(x => [
    kpEt(x.kuupaev), x.kirjeldus, x.osa_nimi || '—', x.maksja === 'naaber' ? s.naabri_nimi : s.minu_nimi,
    x.summa, x.minu_summa, x.naabri_summa, x.foto_url || 'puudub'
  ]), ['KOKKU', '', '', '', k.materjal, k.minu_materjal, k.naabri_materjal, '']);

  // Leht: tooted (tšekkide read)
  const tooteRead = [];
  kulud.forEach(x => (x.read || []).forEach(rd => tooteRead.push([
    kpEt(x.kuupaev), x.kirjeldus, rd.nimetus, rd.summa, rd.naabri_protsent, r2(rd.summa - rd.naabri_summa), rd.naabri_summa
  ])));
  if (tooteRead.length) {
    leht('Tooted', 'Tooted tšekkide kaupa', [
      { pealkiri: 'Kuupäev', laius: 12 }, { pealkiri: 'Tšekk', laius: 30 }, { pealkiri: 'Toode', laius: 46 },
      { pealkiri: 'Summa', laius: 13, fmt: RAHA }, { pealkiri: `${s.naabri_nimi} osa %`, laius: 12, fmt: '0.##"%"' },
      { pealkiri: `${s.minu_nimi} osa`, laius: 13, fmt: RAHA }, { pealkiri: `${s.naabri_nimi} osa`, laius: 13, fmt: RAHA }
    ], tooteRead, null);
  }

  // Leht 4: maksed
  const maksed = d.maksed.slice().sort(vanimEes);
  leht('Maksed', 'Omavahelised maksed', [
    { pealkiri: 'Kuupäev', laius: 12 }, { pealkiri: 'Kes kellele', laius: 30 },
    { pealkiri: 'Summa', laius: 14, fmt: RAHA }, { pealkiri: 'Selgitus', laius: 44 }
  ], maksed.map(m => [
    kpEt(m.kuupaev),
    m.suund === 'naabrile' ? `${s.minu_nimi} → ${s.naabri_nimi}` : `${s.naabri_nimi} → ${s.minu_nimi}`,
    m.summa, m.kommentaar
  ]), null);

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', failiPais(`${s.projekti_nimi}_${tana}.xlsx`));
  await wb.xlsx.write(res);
  res.end();
});

// ── MATERJALIDE EXCEL (AINULT ADMIN) ──────────────────────────────────────
// Kõik tšekkide tooteread ühes failis: kogus, ühik, ühikuhind, kategooria (kruvid, OSB/plaadid, puit ...)
// ja kui palju kogusest/summast on Ralfi ning kui palju Kerttu kanda.
// Kogus tuleb toote nimest: AI kirjutab selle nime lõppu sulgudesse, nt "OSB 12mm 2500x1250 (10 tk)".
// Kui kogust pole, jääb kogus ja ühikuhind tühjaks (summa ja jaotus on alati olemas).

// Ühikute ühtlustamine, et "tk", "tk." ja "tükki" läheksid koondis kokku.
function normYhik(y) {
  const u = String(y || '').toLowerCase().replace(/\./g, '').trim();
  if (!u) return 'tk';
  if (['tk', 'tükk', 'tükki', 'tykk', 'pcs', 'pc', 'st', 'h'].includes(u)) return u === 'h' ? 'h' : 'tk';
  if (['m2', 'm²', 'ruutm', 'ruutmeetrit'].includes(u)) return 'm²';
  if (['m3', 'm³', 'tm'].includes(u)) return 'm³';
  if (['m', 'jm', 'meetrit'].includes(u)) return 'm';
  if (['pk', 'pakk', 'pakki', 'pkt'].includes(u)) return 'pk';
  if (['l', 'ltr', 'liitrit'].includes(u)) return 'l';
  if (['kg', 'kilo'].includes(u)) return 'kg';
  if (['rl', 'rull', 'rulli'].includes(u)) return 'rull';
  if (['kmpl', 'kompl', 'komplekt', 'kpl'].includes(u)) return 'kmpl';
  if (['leht', 'lehte'].includes(u)) return 'leht';
  if (['kott', 'kotti'].includes(u)) return 'kott';
  return u;
}

// "Kruvi 4,2x50 (200 tk)" -> { nimi: 'Kruvi 4,2x50', kogus: 200, yhik: 'tk' }
// Sulgudes mõõdud ("(5x50)") EI ole kogus — ühik tohib sisaldada ainult tähti (ja m2/m3).
function lahutaKogus(nimetus) {
  const t = String(nimetus || '').trim();
  const m = t.match(/^(.*?)\s*\(\s*(-?\d+(?:[.,]\d+)?)\s*([a-zA-ZõäöüšžÕÄÖÜŠŽ²³.]{0,12}[23]?)\s*\)\s*$/);
  if (!m) return { nimi: t, kogus: null, yhik: '' };
  const kogus = parseFloat(m[2].replace(',', '.'));
  if (!Number.isFinite(kogus) || kogus === 0) return { nimi: m[1].trim() || t, kogus: null, yhik: '' };
  return { nimi: m[1].trim() || t, kogus, yhik: normYhik(m[3]) };
}

// Kategooria toote nime järgi. Järjekord on oluline: "kipsikruvi" on kruvi, "plaadiliim" on liim.
const MATERJALI_KATEGOORIAD = [
  ['Transport ja teenused', /transport|kohaletoim|veoteenus|tarnetasu|saatmine|kättetoim|\brent|pant|tõsteteenus|lõiketeenus|lõikamine/],
  ['Kruvid ja kinnitusvahendid', /kruv|nael|tüübel|tyybel|ankru|ankur|polt|mutter|seib|klamb|kinnitus|nurgik|naast|keermelatt|tõmbeneet|needid|neet|riputi|tala ?king/],
  ['Segud, liimid, vahud', /segu|liim|vaht|hermeetik|silikoon|krohv|betoon|tsement|tasandus|mört|morter|vuugi/],
  ['Värvid ja viimistlus', /värv|varv|krunt|lakk|pahtel|peits|immutus|puiduõli|õlivaha/],
  ['OSB ja plaadid', /osb|kips|vineer|plaat|mdf|puitlaast|fibo|tsementkiud|tuuletõkkeplaat/],
  ['Puit ja saematerjal', /prus|laud|liist|saemat|höövel|hoovel|puit|sarik|latt|roov|terrass|voodri|kant/],
  ['Isolatsioon ja kiled', /vill|isolats|penoplast|\beps\b|\bxps\b|kile|aurutõke|tuuletõke|membraan|soojustus/],
  ['Elekter', /kaabel|juhe|pistik|lüliti|harukarp|valgusti|lamp|led|kaitselüliti|gofreer/],
  ['Torutööd', /toru|liitmik|kraan|segisti|sifoon|äravool|trapp|ventiil/],
  ['Tööriistad ja tarvikud', /tera|otsak|puur|teip|\blint|kinda|kindad|pintsel|rull|lõikeketas|ketas|liivapaber|lihv|mõõdu|pliiats|kott|prügi|nuga|kruvikeeraja|haamer|aku|patarei|tolm|kaitse/]
];
function materjaliKategooria(nimi, summa) {
  const n = String(nimi || '').toLowerCase();
  if (summa < 0 && /allahind|soodus|discount|kupong|boonus/.test(n)) return 'Allahindlused';
  for (const [kat, re] of MATERJALI_KATEGOORIAD) if (re.test(n)) return kat;
  return 'Muu';
}

router.get('/materjalid-excel', noudaAdmin, async (req, res) => {
  try { await syncArvetest(); } catch (e) { console.error('TELJE 10 arvete sünkroonimine:', e.message); }
  const ExcelJS = require('exceljs');
  const d = await koguAndmed();
  const s = d.seaded;
  const M = s.minu_nimi, N = s.naabri_nimi;
  const wb = new ExcelJS.Workbook();
  const RAHA = '#,##0.00 "€"';
  const YHIKUHIND = '#,##0.00## "€"';
  const KOGUS = 'General';
  const piir = { style: 'thin', color: { argb: 'FFB8CCE4' } };
  const raam = { top: piir, bottom: piir, left: piir, right: piir };
  const r4 = (n) => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;

  // Sama kujundus mis /excel lehel: tumesinine pealkiri, punane päis, vahelduvad read, sinine KOKKU-rida.
  function leht(nimi, pealkiri, veerud, read, kokku, markus) {
    const ws = wb.addWorksheet(nimi);
    const n = veerud.length;
    ws.mergeCells(1, 1, 1, n);
    const t = ws.getCell(1, 1);
    t.value = pealkiri;
    t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    t.font = { name: 'Arial', bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    t.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(1).height = 34;
    let algus = 2;
    if (markus) {
      ws.mergeCells(2, 1, 2, n);
      const mc = ws.getCell(2, 1);
      mc.value = markus;
      mc.font = { name: 'Arial', italic: true, size: 9, color: { argb: 'FF666666' } };
      mc.alignment = { wrapText: true, vertical: 'middle' };
      ws.getRow(2).height = 30;
      algus = 3;
    }
    const hdr = ws.getRow(algus);
    hdr.height = 32;
    veerud.forEach((v, i) => {
      const c = hdr.getCell(i + 1);
      c.value = v.pealkiri;
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0504D' } };
      c.font = { name: 'Arial', bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      c.border = raam;
      ws.getColumn(i + 1).width = v.laius;
    });
    function kirjuta(rida, vaartused, taust, paks, fondiVarv) {
      vaartused.forEach((val, i) => {
        const c = rida.getCell(i + 1);
        const onLink = val && typeof val === 'object' && val.hyperlink;
        c.value = val === undefined || val === '' ? (val === '' ? '' : null) : val;
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: taust } };
        c.font = { name: 'Arial', size: 10, bold: paks, color: { argb: onLink && !paks ? 'FF0563C1' : fondiVarv }, underline: onLink ? true : undefined };
        c.border = raam;
        c.alignment = { vertical: 'middle', wrapText: !veerud[i].fmt && !onLink, horizontal: typeof val === 'number' ? 'right' : 'left' };
        if (veerud[i].fmt && typeof val === 'number') c.numFmt = veerud[i].fmt;
      });
    }
    read.forEach((r, i) => kirjuta(ws.getRow(algus + 1 + i), r, i % 2 === 0 ? 'FFFFFFFF' : 'FFDCE6F1', false, 'FF000000'));
    if (kokku) kirjuta(ws.getRow(algus + 1 + read.length), kokku, 'FF1F3864', true, 'FFFFFFFF');
    if (read.length) ws.autoFilter = { from: { row: algus, column: 1 }, to: { row: algus, column: n } };
    ws.views = [{ state: 'frozen', ySplit: algus }];
    return ws;
  }

  // ── Kõik tooteread ühte nimekirja ──
  const vanimEes = (a, b) => a.kuupaev.localeCompare(b.kuupaev) || a.id - b.id;
  const kulud = d.kulud.slice().sort(vanimEes);
  const read = [];
  const ilmaRidadeta = [];
  kulud.forEach(x => {
    const rr = x.read && x.read.length ? x.read
      : [{ nimetus: x.kirjeldus, summa: x.summa, naabri_protsent: x.summa ? r2(x.naabri_summa / x.summa * 100) : 0, naabri_summa: x.naabri_summa }];
    // Tšekk ilma tooteridadeta = üks rida, mille nimi on sama mis tšeki nimi (nt Arvete lehelt tulnud).
    if (rr.length === 1 && String(rr[0].nimetus).trim() === String(x.kirjeldus).trim()) ilmaRidadeta.push(x);
    rr.forEach(rd => {
      const l = lahutaKogus(rd.nimetus);
      const summa = r2(rd.summa);
      const p = Number(rd.naabri_protsent) || 0;
      const nSumma = r2(rd.naabri_summa);
      read.push({
        kuupaev: x.kuupaev, pood: x.kirjeldus, nimi: l.nimi, kogus: l.kogus, yhik: l.yhik,
        yhikuhind: l.kogus ? r4(summa / l.kogus) : null,
        summa, protsent: p, nSumma, mSumma: r2(summa - nSumma),
        nKogus: l.kogus ? r4(l.kogus * p / 100) : null,
        mKogus: l.kogus ? r4(l.kogus * (100 - p) / 100) : null,
        kategooria: materjaliKategooria(l.nimi, summa),
        maksja: x.maksja === 'naaber' ? N : M,
        kinnitamata: !!x.kinnitamata,
        tootaja: x.tootaja ? x.tootaja.nimi : '',
        foto: x.foto_url || ''
      });
    });
  });

  // ── Koond toodete kaupa (sama nimi + sama ühik = sama toode) ──
  const koond = new Map();
  read.forEach(r => {
    const voti = r.kategooria + '|' + r.nimi.toLowerCase().replace(/\s+/g, ' ') + '|' + (r.kogus ? r.yhik : '');
    let k = koond.get(voti);
    if (!k) {
      k = { kategooria: r.kategooria, nimi: r.nimi, yhik: r.kogus ? r.yhik : '', kordi: 0, kogus: 0, kogusegaSumma: 0,
            min: null, max: null, summa: 0, mKogus: 0, mSumma: 0, nKogus: 0, nSumma: 0, onKogus: false };
      koond.set(voti, k);
    }
    k.kordi++;
    k.summa += r.summa; k.mSumma += r.mSumma; k.nSumma += r.nSumma;
    if (r.kogus) {
      k.onKogus = true;
      k.kogus += r.kogus; k.kogusegaSumma += r.summa;
      k.mKogus += r.mKogus; k.nKogus += r.nKogus;
      if (r.yhikuhind > 0) {
        k.min = k.min === null ? r.yhikuhind : Math.min(k.min, r.yhikuhind);
        k.max = k.max === null ? r.yhikuhind : Math.max(k.max, r.yhikuhind);
      }
    }
  });
  const katJrk = MATERJALI_KATEGOORIAD.map(x => x[0]).concat(['Muu', 'Allahindlused']);
  const koondRead = Array.from(koond.values()).sort((a, b) =>
    katJrk.indexOf(a.kategooria) - katJrk.indexOf(b.kategooria) || b.summa - a.summa);

  // ── Kategooriate koond ──
  const kat = new Map();
  read.forEach(r => {
    let k = kat.get(r.kategooria);
    if (!k) { k = { ridu: 0, summa: 0, mSumma: 0, nSumma: 0 }; kat.set(r.kategooria, k); }
    k.ridu++; k.summa += r.summa; k.mSumma += r.mSumma; k.nSumma += r.nSumma;
  });
  const katRead = katJrk.filter(x => kat.has(x)).map(x => ({ nimi: x, ...kat.get(x) }));

  const kokku = read.reduce((a, r) => { a.summa += r.summa; a.m += r.mSumma; a.n += r.nSumma; return a; }, { summa: 0, m: 0, n: 0 });
  const tana = new Date().toISOString().slice(0, 10);
  const ilmaKoguseta = read.filter(r => !r.kogus && r.summa > 0).length;
  const kinnitamataTsekke = kulud.filter(x => x.kinnitamata).length;

  // Leht 1: kokkuvõte kategooriate kaupa
  leht('Kokkuvõte', `${s.projekti_nimi} — materjalid kategooriate kaupa (seis ${kpEt(tana)})`, [
    { pealkiri: 'Kategooria', laius: 32 }, { pealkiri: 'Ridu', laius: 9, fmt: '0' },
    { pealkiri: 'Summa kokku', laius: 15, fmt: RAHA },
    { pealkiri: `${M} osa`, laius: 15, fmt: RAHA }, { pealkiri: `${N} osa`, laius: 15, fmt: RAHA },
    { pealkiri: `${N} osa %`, laius: 11, fmt: '0.0"%"' }
  ], katRead.map(k => [k.nimi, k.ridu, r2(k.summa), r2(k.mSumma), r2(k.nSumma), k.summa ? r2(k.nSumma / k.summa * 100) : 0]),
  ['KOKKU', read.length, r2(kokku.summa), r2(kokku.m), r2(kokku.n), kokku.summa ? r2(kokku.n / kokku.summa * 100) : 0],
  `Tšekke ${kulud.length}, tooteridu ${read.length}. ` +
  (ilmaRidadeta.length ? `${ilmaRidadeta.length} tšekil pole tooteridu (vt leht „Ilma tooteridadeta“) — need on kategoorias „Muu“. ` : '') +
  (kinnitamataTsekke ? `${kinnitamataTsekke} tšekki on kinnitamata. ` : '') +
  'Kategooria määratakse toote nime järgi automaatselt.');

  // Leht 2: koond toodete kaupa
  leht('Toodete koond', 'Mida ja kui palju osteti — toodete kaupa', [
    { pealkiri: 'Kategooria', laius: 24 }, { pealkiri: 'Toode', laius: 44 }, { pealkiri: 'Ostukordi', laius: 9, fmt: '0' },
    { pealkiri: 'Kogus kokku', laius: 11, fmt: KOGUS }, { pealkiri: 'Ühik', laius: 7 },
    { pealkiri: 'Keskm. ühikuhind', laius: 13, fmt: YHIKUHIND },
    { pealkiri: 'Min hind', laius: 11, fmt: YHIKUHIND }, { pealkiri: 'Max hind', laius: 11, fmt: YHIKUHIND },
    { pealkiri: 'Summa kokku', laius: 14, fmt: RAHA },
    { pealkiri: `${M} kogus`, laius: 11, fmt: KOGUS }, { pealkiri: `${M} summa`, laius: 13, fmt: RAHA },
    { pealkiri: `${N} kogus`, laius: 11, fmt: KOGUS }, { pealkiri: `${N} summa`, laius: 13, fmt: RAHA }
  ], koondRead.map(k => [
    k.kategooria, k.nimi, k.kordi,
    k.onKogus ? r4(k.kogus) : '', k.yhik,
    k.onKogus && k.kogus ? r4(k.kogusegaSumma / k.kogus) : '',
    k.min === null ? '' : k.min, k.max === null ? '' : k.max,
    r2(k.summa),
    k.onKogus ? r4(k.mKogus) : '', r2(k.mSumma),
    k.onKogus ? r4(k.nKogus) : '', r2(k.nSumma)
  ]), ['KOKKU', '', read.length, '', '', '', '', '', r2(kokku.summa), '', r2(kokku.m), '', r2(kokku.n)],
  'Sama nimi ja ühik loetakse üheks tooteks. Ühikuhind = rea summa ÷ kogus (koos käibemaksuga, nagu tšekil makstud). ' +
  (ilmaKoguseta ? `${ilmaKoguseta} real polnud kogust kirjas — neil on ainult summa.` : ''));

  // Leht 3: kõik ostud ridade kaupa
  leht('Kõik ostud', 'Kõik tooted tšekkide kaupa', [
    { pealkiri: 'Kuupäev', laius: 11 }, { pealkiri: 'Pood / tšekk', laius: 22 }, { pealkiri: 'Kategooria', laius: 22 },
    { pealkiri: 'Toode', laius: 40 }, { pealkiri: 'Kogus', laius: 9, fmt: KOGUS }, { pealkiri: 'Ühik', laius: 7 },
    { pealkiri: 'Ühikuhind', laius: 11, fmt: YHIKUHIND }, { pealkiri: 'Summa', laius: 12, fmt: RAHA },
    { pealkiri: `${N} %`, laius: 9, fmt: 'General' },
    { pealkiri: `${M} kogus`, laius: 10, fmt: KOGUS }, { pealkiri: `${M} summa`, laius: 12, fmt: RAHA },
    { pealkiri: `${N} kogus`, laius: 10, fmt: KOGUS }, { pealkiri: `${N} summa`, laius: 12, fmt: RAHA },
    { pealkiri: 'Kes maksis', laius: 11 }, { pealkiri: 'Lisas töötaja', laius: 14 },
    { pealkiri: 'Olek', laius: 12 }, { pealkiri: 'Tšekk', laius: 10 }
  ], read.map(r => [
    kpEt(r.kuupaev), r.pood, r.kategooria, r.nimi,
    r.kogus === null ? '' : r.kogus, r.kogus === null ? '' : r.yhik, r.yhikuhind === null ? '' : r.yhikuhind,
    r.summa, r.protsent,
    r.mKogus === null ? '' : r.mKogus, r.mSumma, r.nKogus === null ? '' : r.nKogus, r.nSumma,
    r.maksja, r.tootaja, r.kinnitamata ? 'kinnitamata' : 'kinnitatud',
    r.foto ? { text: 'Ava', hyperlink: r.foto } : 'puudub'
  ]), ['KOKKU', '', '', '', '', '', '', r2(kokku.summa), '', '', r2(kokku.m), '', r2(kokku.n), '', '', '', '']);

  // Leht 4: ainult read, kus Kerttul on osa
  const nRead = read.filter(r => r.nSumma !== 0);
  leht(`${N} osa`.slice(0, 31), `Materjalid, millest osa on ${N} kanda`, [
    { pealkiri: 'Kuupäev', laius: 11 }, { pealkiri: 'Pood / tšekk', laius: 22 }, { pealkiri: 'Kategooria', laius: 22 },
    { pealkiri: 'Toode', laius: 40 }, { pealkiri: 'Kogus kokku', laius: 10, fmt: KOGUS }, { pealkiri: 'Ühik', laius: 7 },
    { pealkiri: 'Ühikuhind', laius: 11, fmt: YHIKUHIND }, { pealkiri: 'Rea summa', laius: 12, fmt: RAHA },
    { pealkiri: `${N} %`, laius: 9, fmt: 'General' },
    { pealkiri: `${N} kogus`, laius: 10, fmt: KOGUS }, { pealkiri: `${N} summa`, laius: 12, fmt: RAHA }
  ], nRead.map(r => [
    kpEt(r.kuupaev), r.pood, r.kategooria, r.nimi,
    r.kogus === null ? '' : r.kogus, r.kogus === null ? '' : r.yhik, r.yhikuhind === null ? '' : r.yhikuhind,
    r.summa, r.protsent, r.nKogus === null ? '' : r.nKogus, r.nSumma
  ]), ['KOKKU', '', '', '', '', '', '', r2(nRead.reduce((a, r) => a + r.summa, 0)), '', '', r2(nRead.reduce((a, r) => a + r.nSumma, 0))]);

  // Leht 5: tšekid, mille tooted on veel lahti võtmata
  if (ilmaRidadeta.length) {
    leht('Ilma tooteridadeta', 'Tšekid, millel pole tooteridu — tee neile „Detailne jagamine“', [
      { pealkiri: 'Kuupäev', laius: 11 }, { pealkiri: 'Pood / tšekk', laius: 34 }, { pealkiri: 'Summa', laius: 13, fmt: RAHA },
      { pealkiri: `${N} osa`, laius: 13, fmt: RAHA }, { pealkiri: 'Olek', laius: 12 }, { pealkiri: 'Tšekk', laius: 10 }
    ], ilmaRidadeta.map(x => [
      kpEt(x.kuupaev), x.kirjeldus, x.summa, x.naabri_summa, x.kinnitamata ? 'kinnitamata' : 'kinnitatud',
      x.foto_url ? { text: 'Ava', hyperlink: x.foto_url } : 'puudub'
    ]), ['KOKKU', '', r2(ilmaRidadeta.reduce((a, x) => a + x.summa, 0)), r2(ilmaRidadeta.reduce((a, x) => a + x.naabri_summa, 0)), '', '']);
  }

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', failiPais(`${s.projekti_nimi}_materjalid_${tana}.xlsx`));
  await wb.xlsx.write(res);
  res.end();
});

module.exports = router;
