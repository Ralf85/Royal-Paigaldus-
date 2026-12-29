// routes/kulujagaja.js — KULUJAGAJA: jõulude, reiside ja sõprade ühiste kulude jagamine.
//
//  * Oma tabelid (kj_*). Ei puuduta Arveid, töölauda ega tööpäevikut.
//  * Inimene ja rahakott on eri asjad: kulu maksab INIMENE, aga see läheb tema RAHAKOTI alla.
//    Leibkonna (nt Annika ja Raido) ostud lähevad ühisesse rahakotti; ajaloost on näha, kes ostis ja kes lisas.
//  * Kõik summad täisarvulistes sentides (INTEGER). Jaotuse arvutab server (public/kulujagaja-arvutus.js).
//  * Kulu salvestab maksja rahakoti ja osade rahakotid SALVESTAMISE HETKEL. Inimese hilisem ümbertõstmine
//    vanu kandeid ei muuda; ajalooliste kannete parandus on eraldi nähtav toiming.
//  * Õigused:
//      - korraldaja = Royal admin VÕI konto, kellele admin on Kulujagaja lubanud (kj_lubatud; nt pereliige Liisi).
//        Igal üritusel on omanik (kj_yritused.omanik: NULL/'admin' = Royal admin, 'w<id>' = see konto). Korraldaja näeb ja
//        haldab AINULT oma üritusi — ka Royal admin ei näe teiste perede üritusi. Kood kasutab sõna „admin“ korraldaja kohta
//        (kj.admin = selle ürituse korraldaja), et senine loogika jääks muutmata.
//      - osaleja = isiklik kutselink /kj/<võti> -> seansivõti (päis x-kj-seanss), kehtib 180 päeva.
//        Seanss avab AINULT selle ürituse. Royalco äriandmetele ligipääsu ei anna.
//      - pere kutselink: pereliige valib oma nime -> ligipääs alles pärast admini või juba tuvastatud
//        pereliikme kinnitust. Suvalise inimese nime alt tegutseda ei saa.
//  * Äpp ise raha üle ei kanna. Maksja märgib „Kandsin üle“, saaja „Kinnitan laekumise“.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { pool } = require('../db');
const KJ = require('../public/kulujagaja-arvutus');
const { aiFailid, loeDokument, arv, puhasKuupaev } = require('../ailugeja');
const { csvFail, failiPais } = require('../csvabi');

const SEANSS_PAEVI = 180;
const AI_PIIR_PAEVAS = 60;          // tšekilugemisi ühe ürituse kohta 24 h jooksul
const VARVID = ['#2F6B4F', '#B5893A', '#7A4E8C', '#2E6E8E', '#B4533C', '#5C7A2E', '#8C5A3C', '#3D5A80', '#9C3D5A', '#4F6D7A'];
const REZIIMID = { eraldi: 'Ainult eraldi', segatud: 'Ühised ja eraldi rahakotid' };
const VIISID = { koik_rahakotid: 'Võrdselt kõigi rahakottide vahel', rahakotid: 'Võrdselt valitud rahakottide vahel',
  inimesed: 'Võrdselt valitud inimeste vahel', protsendid: 'Protsentidega', summad: 'Summadega' };

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/') || file.mimetype === 'application/pdf') cb(null, true);
    else cb(new Error('Ainult pildid või PDF!'));
  }
});
const pilvOlemas = () => !!(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
function laePilv(fail, kaust) {
  cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET });
  const pdf = fail.mimetype === 'application/pdf';
  // Juhuslik nimi — tšekipildi aadressi ei saa ära arvata (pilti näidatakse ainult lisajale ja adminile).
  const opts = pdf
    ? { folder: 'royal-paigaldus/' + kaust, resource_type: 'raw', public_id: crypto.randomBytes(12).toString('hex') + '.pdf' }
    : { folder: 'royal-paigaldus/' + kaust, resource_type: 'image', quality: 'auto', public_id: crypto.randomBytes(12).toString('hex') };
  return new Promise((resolve, reject) => {
    const s = cloudinary.uploader.upload_stream(opts, (err, r) => err ? reject(err) : resolve(r));
    s.end(fail.buffer);
  });
}

// ── TABELID (migratsioon: luuakse esimesel kasutamisel, olemasolevaid tabeleid ei muudeta) ──
async function looTabelid() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS kj_yritused (
      id SERIAL PRIMARY KEY,
      nimi VARCHAR(80) NOT NULL,
      algus DATE, lopp DATE,
      reziim VARCHAR(10) NOT NULL DEFAULT 'eraldi',          -- 'eraldi' | 'segatud'
      teema VARCHAR(12) NOT NULL DEFAULT 'mets',
      kaas_url TEXT, kaas_public_id TEXT,
      valuuta VARCHAR(3) NOT NULL DEFAULT 'EUR',               -- 1. versioonis ainult EUR
      olek VARCHAR(10) NOT NULL DEFAULT 'avatud',              -- 'avatud' | 'lopetatud'
      admin_inimene_id INTEGER,                                -- admin ise osalejana ("Sinu rahakott" admini vaates)
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS kj_rahakotid (
      id SERIAL PRIMARY KEY,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      nimi VARCHAR(80) NOT NULL,
      tyyp VARCHAR(10) NOT NULL DEFAULT 'isiklik',             -- 'isiklik' | 'leibkond'
      lubab_liitumist BOOLEAN NOT NULL DEFAULT false,          -- segarežiimis: kutse avaja võib paluda liituda
      varv VARCHAR(9) NOT NULL DEFAULT '#2F6B4F',
      jarjekord INTEGER NOT NULL DEFAULT 0,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS kj_inimesed (
      id SERIAL PRIMARY KEY,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      nimi VARCHAR(60) NOT NULL,
      rahakott_id INTEGER REFERENCES kj_rahakotid(id) ON DELETE SET NULL,   -- NULL = valib kutset avades ise
      email VARCHAR(120) NOT NULL DEFAULT '',
      iban VARCHAR(40) NOT NULL DEFAULT '',
      iban_saaja VARCHAR(80) NOT NULL DEFAULT '',
      jarjekord INTEGER NOT NULL DEFAULT 0,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS kj_kutsed (
      id SERIAL PRIMARY KEY,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      tyyp VARCHAR(5) NOT NULL,                                -- 'isik' | 'pere'
      inimene_id INTEGER REFERENCES kj_inimesed(id) ON DELETE CASCADE,
      rahakott_id INTEGER REFERENCES kj_rahakotid(id) ON DELETE CASCADE,
      voti VARCHAR(32) NOT NULL UNIQUE,
      aktiivne BOOLEAN NOT NULL DEFAULT true,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS kj_seansid (
      id SERIAL PRIMARY KEY,
      token VARCHAR(64) NOT NULL UNIQUE,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      inimene_id INTEGER NOT NULL REFERENCES kj_inimesed(id) ON DELETE CASCADE,
      kutse_id INTEGER REFERENCES kj_kutsed(id) ON DELETE CASCADE,
      kinnitatud BOOLEAN NOT NULL DEFAULT true,                -- pere lingiga: false kuni kinnitamiseni
      tagasi_lykatud BOOLEAN NOT NULL DEFAULT false,
      loodud TIMESTAMPTZ DEFAULT NOW(),
      viimati TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS kj_liitumised (
      id SERIAL PRIMARY KEY,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      inimene_id INTEGER NOT NULL REFERENCES kj_inimesed(id) ON DELETE CASCADE,
      rahakott_id INTEGER NOT NULL REFERENCES kj_rahakotid(id) ON DELETE CASCADE,
      olek VARCHAR(10) NOT NULL DEFAULT 'ootel',               -- 'ootel' | 'kinnitatud' | 'tagasi'
      otsustas VARCHAR(80),
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS kj_kulud (
      id SERIAL PRIMARY KEY,
      kid VARCHAR(40) NOT NULL UNIQUE,                         -- topeltsalvestuse kaitse (telefon genereerib)
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      nimetus VARCHAR(120) NOT NULL,
      summa INTEGER NOT NULL CHECK (summa > 0),                -- sentides
      valuuta VARCHAR(3) NOT NULL DEFAULT 'EUR',
      kuupaev DATE NOT NULL,
      maksja_inimene_id INTEGER NOT NULL REFERENCES kj_inimesed(id),
      maksja_rahakott_id INTEGER NOT NULL REFERENCES kj_rahakotid(id),
      lisaja_inimene_id INTEGER REFERENCES kj_inimesed(id),
      lisaja_admin BOOLEAN NOT NULL DEFAULT false,
      viis VARCHAR(16) NOT NULL,
      kaupmees VARCHAR(80) NOT NULL DEFAULT '',
      tsekk_url TEXT, tsekk_public_id TEXT, tsekk_rasi VARCHAR(64),
      tyhistatud BOOLEAN NOT NULL DEFAULT false,
      loodud TIMESTAMPTZ DEFAULT NOW(),
      muudetud TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS kj_kulud_yritus ON kj_kulud(yritus_id);
    CREATE TABLE IF NOT EXISTS kj_osad (
      id SERIAL PRIMARY KEY,
      kulu_id INTEGER NOT NULL REFERENCES kj_kulud(id) ON DELETE CASCADE,
      rahakott_id INTEGER NOT NULL REFERENCES kj_rahakotid(id),
      inimene_id INTEGER REFERENCES kj_inimesed(id),
      summa INTEGER NOT NULL CHECK (summa >= 0),
      protsent INTEGER                                          -- sajandikprotsent, ainult protsendijaotusel
    );
    CREATE INDEX IF NOT EXISTS kj_osad_kulu ON kj_osad(kulu_id);
    CREATE TABLE IF NOT EXISTS kj_plaanid (
      id SERIAL PRIMARY KEY,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      versioon INTEGER NOT NULL,
      read JSONB NOT NULL,                                      -- [{ kellelt, kellele, summa }] rahakottide id-d
      saldod JSONB NOT NULL,
      loodud TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (yritus_id, versioon)
    );
    CREATE TABLE IF NOT EXISTS kj_maksed (
      id SERIAL PRIMARY KEY,
      kid VARCHAR(40) NOT NULL UNIQUE,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      plaan_id INTEGER NOT NULL REFERENCES kj_plaanid(id),
      rida INTEGER NOT NULL,
      kellelt INTEGER NOT NULL REFERENCES kj_rahakotid(id),
      kellele INTEGER NOT NULL REFERENCES kj_rahakotid(id),
      summa INTEGER NOT NULL CHECK (summa > 0),
      olek VARCHAR(10) NOT NULL DEFAULT 'kandsin',             -- 'kandsin' | 'kinnitatud' | 'tyhistatud'
      markis VARCHAR(80) NOT NULL DEFAULT '',
      kinnitas VARCHAR(80),
      loodud TIMESTAMPTZ DEFAULT NOW(),
      kinnitatud_aeg TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS kj_teated (
      id SERIAL PRIMARY KEY,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      plaan_id INTEGER NOT NULL REFERENCES kj_plaanid(id) ON DELETE CASCADE,
      inimene_id INTEGER NOT NULL REFERENCES kj_inimesed(id) ON DELETE CASCADE,
      pealkiri VARCHAR(200) NOT NULL,
      tekst TEXT NOT NULL,
      epost VARCHAR(20) NOT NULL DEFAULT 'pole_seadistatud',   -- 'saadetud' | 'viga' | 'pole_aadressi' | 'pole_seadistatud' | 'saatmisel'
      loetud TIMESTAMPTZ,
      loodud TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (plaan_id, inimene_id)                            -- sama lõpetamine ei tekita topeltteateid
    );
    CREATE TABLE IF NOT EXISTS kj_ajalugu (
      id SERIAL PRIMARY KEY,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      kulu_id INTEGER,
      kes VARCHAR(80) NOT NULL,
      tegevus VARCHAR(40) NOT NULL,
      tekst TEXT NOT NULL DEFAULT '',
      andmed JSONB,
      aeg TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS kj_ajalugu_yritus ON kj_ajalugu(yritus_id);
    CREATE TABLE IF NOT EXISTS kj_ai_logi (id SERIAL PRIMARY KEY, yritus_id INTEGER NOT NULL, aeg TIMESTAMPTZ DEFAULT NOW());
    -- Kustutamine on pehme: üritus kaob nimekirjast ja lingid lakkavad töötamast, aga andmed jäävad ja selle saab taastada.
    ALTER TABLE kj_yritused ADD COLUMN IF NOT EXISTS kustutatud TIMESTAMPTZ;
    ALTER TABLE kj_rahakotid ADD COLUMN IF NOT EXISTS pilt_url TEXT;
    ALTER TABLE kj_kulud ADD COLUMN IF NOT EXISTS kategooria VARCHAR(12);   -- NULL = valimata, siis arvatakse nimetuse järgi
    -- KES MIDA TOOB: ühine nimekiri (laud, tarvikud), et asjad ei kattuks ega jääks puudu. Raha ei mõjuta.
    CREATE TABLE IF NOT EXISTS kj_laud (
      id SERIAL PRIMARY KEY,
      yritus_id INTEGER NOT NULL REFERENCES kj_yritused(id) ON DELETE CASCADE,
      nimi VARCHAR(100) NOT NULL,
      markus VARCHAR(200) NOT NULL DEFAULT '',
      lisaja_inimene_id INTEGER,
      lisaja_admin BOOLEAN NOT NULL DEFAULT false,
      jarjekord INTEGER NOT NULL DEFAULT 0,
      kustutatud BOOLEAN NOT NULL DEFAULT false,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS kj_laud_yritus ON kj_laud(yritus_id);
    ALTER TABLE kj_kutsed ADD COLUMN IF NOT EXISTS kood VARCHAR(40) UNIQUE;   -- lühike link /k/<kood>, nt raul-x7k2m9
    ALTER TABLE kj_laud ADD COLUMN IF NOT EXISTS muu_tooja VARCHAR(60) NOT NULL DEFAULT '';   -- tooja, kes pole osaleja (nt vanaema)
    CREATE TABLE IF NOT EXISTS kj_laud_toojad (
      id SERIAL PRIMARY KEY,
      asi_id INTEGER NOT NULL REFERENCES kj_laud(id) ON DELETE CASCADE,
      inimene_id INTEGER NOT NULL REFERENCES kj_inimesed(id) ON DELETE CASCADE,
      markus VARCHAR(120) NOT NULL DEFAULT '',
      loodud TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (asi_id, inimene_id)
    );
    ALTER TABLE kj_yritused ADD COLUMN IF NOT EXISTS kaas_y INTEGER NOT NULL DEFAULT 55;   -- kaanepildi fookus ülalt alla, %
    -- Vanad isikliku rahakoti osad (ilma inimeseta) seotakse rahakoti ainsa liikmega
    UPDATE kj_osad o SET inimene_id = x.inimene_id FROM (
      SELECT r.id AS rahakott_id, MIN(i.id) AS inimene_id FROM kj_rahakotid r JOIN kj_inimesed i ON i.rahakott_id = r.id
      WHERE r.tyyp = 'isiklik' GROUP BY r.id HAVING COUNT(*) = 1) x
    WHERE o.inimene_id IS NULL AND o.rahakott_id = x.rahakott_id;
    ALTER TABLE kj_rahakotid ADD COLUMN IF NOT EXISTS pilt_public_id TEXT;
    -- Tšeki tooteread (24.12.2026): lisaja märgib linnukesega, mis tooted lähevad jagamisse.
    -- Märgitud read (valitud) näevad kõik, märkimata read ja tšekipilti ainult lisaja ja admin.
    CREATE TABLE IF NOT EXISTS kj_tsekiread (
      id SERIAL PRIMARY KEY,
      kulu_id INTEGER NOT NULL REFERENCES kj_kulud(id) ON DELETE CASCADE,
      jrk INTEGER NOT NULL DEFAULT 0,
      nimetus VARCHAR(120) NOT NULL,
      summa INTEGER NOT NULL,                                  -- sentides (allahindlusega rida võib olla ka negatiivne)
      valitud BOOLEAN NOT NULL DEFAULT false
    );
    CREATE INDEX IF NOT EXISTS kj_tsekiread_kulu ON kj_tsekiread(kulu_id);
    -- Inimene, kes ei saanud tulla (24.12.2026): jääb andmetesse (tema maksed ja vajadusel osad), aga uutest jagamistest välja
    ALTER TABLE kj_inimesed ADD COLUMN IF NOT EXISTS lahkunud TIMESTAMPTZ;
    -- Perede jagamine (28.12.2026): ürituse omanik. NULL = Royal admin (kõik senised üritused jäävad adminile).
    ALTER TABLE kj_yritused ADD COLUMN IF NOT EXISTS omanik VARCHAR(20);
    CREATE INDEX IF NOT EXISTS kj_yritused_omanik ON kj_yritused(omanik);
    -- Kontod, kes võivad ise üritusi luua (admin lubab: Admin → Eraelu → Inimesed ja eraelu õigused)
    CREATE TABLE IF NOT EXISTS kj_lubatud (worker_id INTEGER PRIMARY KEY, lisatud TIMESTAMPTZ DEFAULT NOW());
    -- AJALUGU (29.12.2026): korraldaja viib lõppenud ürituse ajalukku — kaob põhinimekirjast, osalejad näevad oma lingilt
    -- ainult teadet „üritus on lõppenud“. Andmed jäävad, korraldaja saab avada ja tagasi tuua.
    ALTER TABLE kj_yritused ADD COLUMN IF NOT EXISTS arhiveeritud TIMESTAMPTZ;
  `);
}
// Lühikood: nimi (ilma täpitähtedeta) + 6 juhuslikku märki. Ära arvata ei saa (~2 miljardit varianti nime kohta).
function uusKood(nimi) {
  const t = String(nimi || 'kutse').toLowerCase().replace(/õ/g, 'o').replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/š/g, 's').replace(/ž/g, 'z')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'kutse';
  const tahed = 'abcdefghjkmnpqrstuvwxyz23456789';
  let x = ''; const b = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) x += tahed[b[i] % tahed.length];
  return t + '-' + x;
}
async function lisaKoodid() {
  const r = await pool.query(`SELECT k.id, COALESCE(i.nimi, rr.nimi) AS nimi FROM kj_kutsed k LEFT JOIN kj_inimesed i ON i.id=k.inimene_id LEFT JOIN kj_rahakotid rr ON rr.id=k.rahakott_id WHERE k.kood IS NULL AND k.aktiivne`);
  for (const k of r.rows) await pool.query('UPDATE kj_kutsed SET kood=$1 WHERE id=$2', [uusKood(k.nimi), k.id]);
}
let valmisLubadus = null;
function valmis() {
  if (!valmisLubadus) valmisLubadus = looTabelid().then(lisaKoodid).catch(e => { valmisLubadus = null; throw e; });
  return valmisLubadus;
}
router.use((req, res, next) => { valmis().then(() => next(), next); });

// ── ABID ──────────────────────────────────────────────────────────────────
const tekst = (s, n) => String(s == null ? '' : s).replace(/</g, '‹').replace(/>/g, '›').replace(/\s+/g, ' ').trim().slice(0, n);
const uusVoti = () => crypto.randomBytes(16).toString('hex');
const onVoti = s => /^[a-f0-9]{32}$/.test(String(s || ''));
const onKid = s => /^[a-z0-9-]{8,40}$/i.test(String(s || ''));
const int = v => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };
const jah = v => v === true || v === 'true' || v === '1' || v === 1;
const onKp = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(new Date(s + 'T00:00:00Z'));
const eurT = s => KJ.eur(s) + ' €';
function puhasIban(s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 34); }
function onIban(s) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false;
  const r = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
  let jaak = 0;
  for (const c of r) jaak = (jaak * 10 + Number(c)) % 97;
  return jaak === 1;
}
async function logi(db, yid, kes, tegevus, tekstV, andmed, kuluId) {
  await db.query('INSERT INTO kj_ajalugu (yritus_id, kulu_id, kes, tegevus, tekst, andmed) VALUES ($1,$2,$3,$4,$5,$6)',
    [yid, kuluId || null, kes, tegevus, tekstV || '', andmed ? JSON.stringify(andmed) : null]);
}
async function tehing(f) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await f(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  finally { c.release(); }
}
function avalikUrl(req) {
  if (process.env.AVALIK_URL) return process.env.AVALIK_URL.replace(/\/$/, '');
  // Kutselingid on alati royalco.ee kujul, ka siis, kui admin avas lehe Railway aadressilt. Ainult arendusarvutis localhost.
  const host = req.get('host') || '';
  return /^(localhost|127\.)/.test(host) ? 'http://' + host : 'https://www.royalco.ee';
}

// ── KORRALDAJA (admin või lubatud konto) ja ürituse omanik ────────────────
// Tagastab 'admin' | 'w<id>' | null. Lubatud konto peab olema aktiivne.
async function korraldaja(req) {
  if (req.session && req.session.isAdmin) return 'admin';
  const wid = req.session && req.session.workerId;
  if (!wid) return null;
  const r = await pool.query('SELECT w.nimi FROM kj_lubatud l JOIN workers w ON w.id=l.worker_id WHERE l.worker_id=$1 AND w.aktiivne=true', [wid]);
  if (!r.rows.length) return null;
  req.kjKorraldajaNimi = r.rows[0].nimi;
  return 'w' + wid;
}
const OMANIK_SQL = "COALESCE(omanik,'admin')";
async function onOmanik(yid, kas) {
  if (!yid || !kas) return false;
  const r = await pool.query(`SELECT 1 FROM kj_yritused WHERE id=$1 AND ${OMANIK_SQL}=$2`, [yid, kas]);
  return r.rows.length > 0;
}
const kesNimi = req => req.kjKas === 'admin' || !req.kjKas ? 'Admin' : (req.kjKorraldajaNimi || 'Korraldaja');

// ── KES PÄRIB? ────────────────────────────────────────────────────────────
// req.kj = { admin, yid, inimene (või null), nimi (ajaloo jaoks) }
async function tuvasta(req, res, next) {
  const tok = String(req.headers['x-kj-seanss'] || '');
  if (/^[a-f0-9]{64}$/.test(tok)) {
    const r = await pool.query(`SELECT s.id AS seanss_id, s.kinnitatud, s.tagasi_lykatud, s.yritus_id, i.id, i.nimi, i.rahakott_id, yy.arhiveeritud, yy.nimi AS yritus_nimi
      FROM kj_seansid s JOIN kj_inimesed i ON i.id=s.inimene_id
      LEFT JOIN kj_kutsed k ON k.id=s.kutse_id
      JOIN kj_yritused yy ON yy.id=s.yritus_id AND yy.kustutatud IS NULL
      WHERE s.token=$1 AND s.loodud > NOW() - INTERVAL '${SEANSS_PAEVI} days' AND (s.kutse_id IS NULL OR k.aktiivne)`, [tok]);
    if (!r.rows.length) return res.status(401).json({ ok: false, aegunud: true, veateade: 'See ligipääs ei kehti enam. Küsi korraldajalt uus kutse.' });
    const s = r.rows[0];
    if (s.arhiveeritud) return res.status(403).json({ ok: false, arhiiv: true, nimi: s.yritus_nimi, veateade: 'See üritus on lõppenud ja viidud ajalukku.' });
    if (s.tagasi_lykatud) return res.status(403).json({ ok: false, tagasi: true, veateade: 'Liitumise taotlus lükati tagasi.' });
    if (!s.kinnitatud) return res.status(403).json({ ok: false, ootel: true, nimi: s.nimi, veateade: 'Ootab kinnitust.' });
    pool.query(`UPDATE kj_seansid SET viimati=NOW() WHERE id=$1 AND viimati < NOW() - INTERVAL '10 minutes'`, [s.seanss_id]).catch(() => {});
    req.kj = { admin: false, yid: s.yritus_id, inimene: { id: s.id, nimi: s.nimi, rahakott_id: s.rahakott_id }, nimi: s.nimi };
    return next();
  }
  const kas = await korraldaja(req);
  if (kas) {
    req.kjKas = kas;
    const yid = int(req.query.yritus || (req.body && req.body.yritus_id));
    if (!yid) return res.status(400).json({ ok: false, veateade: 'Üritus puudub' });
    // Ainult oma üritus — teise pere (või Royal admini) üritusele vastab server nagu seda poleks olemas.
    const y = await pool.query(`SELECT admin_inimene_id FROM kj_yritused WHERE id=$1 AND kustutatud IS NULL AND ${OMANIK_SQL}=$2`, [yid, kas]);
    if (!y.rows.length) return res.status(404).json({ ok: false, veateade: 'Üritust ei leitud' });
    let inimene = null;
    if (y.rows[0].admin_inimene_id) {
      const i = await pool.query('SELECT id, nimi, rahakott_id FROM kj_inimesed WHERE id=$1 AND yritus_id=$2', [y.rows[0].admin_inimene_id, yid]);
      inimene = i.rows[0] || null;
    }
    const roll = kas === 'admin' ? 'admin' : 'korraldaja';
    req.kj = { admin: true, yid, inimene, nimi: inimene ? inimene.nimi + ' (' + roll + ')' : kesNimi(req) };
    return next();
  }
  return res.status(401).json({ ok: false, veateade: 'Ligipääs puudub' });
}
// Enne tuvasta(): korraldaja + (kui aadressis on objekt) see objekt peab kuuluma tema üritusele.
// Pärast tuvasta(): req.kj on juba kontrollitud — korraldaja ja oma üritus.
const OBJEKTI_TABEL = { yritused: null, inimesed: 'kj_inimesed', rahakotid: 'kj_rahakotid', kutsed: 'kj_kutsed' };
async function noudaAdmin(req, res, next) {
  try {
    if (req.kj) return req.kj.admin ? next() : res.status(401).json({ ok: false, veateade: 'Ainult korraldaja' });
    const kas = await korraldaja(req);
    if (!kas) return res.status(401).json({ ok: false, veateade: 'Admin õigused puuduvad' });
    req.kjKas = kas;
    const m = req.path.match(/^\/admin\/(yritused|inimesed|rahakotid|kutsed)\/(\d+)/);
    if (m) {
      const id = Number(m[2]);
      let yid = id;
      if (OBJEKTI_TABEL[m[1]]) {
        const o = await pool.query(`SELECT yritus_id FROM ${OBJEKTI_TABEL[m[1]]} WHERE id=$1`, [id]);
        yid = o.rows.length ? o.rows[0].yritus_id : null;
      }
      if (!(await onOmanik(yid, kas))) return res.status(404).json({ ok: false, veateade: 'Ei leitud' });
      req.kjYid = yid;
    }
    next();
  } catch (e) { next(e); }
}

// ── ANDMED ÜHE ÜRITUSE KOHTA (filtreeritud vaataja järgi) ─────────────────
async function laeToorandmed(yid, db) {
  db = db || pool;
  const [y, rk, inim, kulud, osad, plaanid, maksed, tsekiread] = await Promise.all([
    db.query(`SELECT id, nimi, to_char(algus,'YYYY-MM-DD') AS algus, to_char(lopp,'YYYY-MM-DD') AS lopp, reziim, teema, kaas_url, kaas_y, valuuta, olek, admin_inimene_id, omanik, arhiveeritud FROM kj_yritused WHERE id=$1`, [yid]),
    db.query('SELECT id, nimi, tyyp, lubab_liitumist, varv, jarjekord, pilt_url FROM kj_rahakotid WHERE yritus_id=$1 ORDER BY jarjekord, id', [yid]),
    db.query('SELECT id, nimi, rahakott_id, email, iban, iban_saaja, jarjekord, lahkunud FROM kj_inimesed WHERE yritus_id=$1 ORDER BY jarjekord, id', [yid]),
    db.query(`SELECT k.id, k.kid, k.nimetus, k.summa, k.valuuta, to_char(k.kuupaev,'YYYY-MM-DD') AS kuupaev, k.maksja_inimene_id, k.maksja_rahakott_id,
        k.lisaja_inimene_id, k.lisaja_admin, k.viis, k.kaupmees, k.kategooria, k.tsekk_url, k.tyhistatud, k.loodud, k.muudetud
      FROM kj_kulud k WHERE k.yritus_id=$1 ORDER BY k.kuupaev DESC, k.id DESC`, [yid]),
    db.query('SELECT o.kulu_id, o.rahakott_id, o.inimene_id, o.summa, o.protsent FROM kj_osad o JOIN kj_kulud k ON k.id=o.kulu_id WHERE k.yritus_id=$1 ORDER BY o.id', [yid]),
    db.query('SELECT id, versioon, read, saldod, loodud FROM kj_plaanid WHERE yritus_id=$1 ORDER BY versioon', [yid]),
    db.query(`SELECT id, kid, plaan_id, rida, kellelt, kellele, summa, olek, markis, kinnitas, loodud, kinnitatud_aeg FROM kj_maksed WHERE yritus_id=$1 AND olek<>'tyhistatud' ORDER BY id`, [yid]),
    db.query('SELECT t.kulu_id, t.nimetus, t.summa, t.valitud FROM kj_tsekiread t JOIN kj_kulud k ON k.id=t.kulu_id WHERE k.yritus_id=$1 ORDER BY t.kulu_id, t.jrk, t.id', [yid])
  ]);
  if (!y.rows.length) return null;
  const osadK = {};
  osad.rows.forEach(o => { (osadK[o.kulu_id] = osadK[o.kulu_id] || []).push(o); });
  const readK = {};
  tsekiread.rows.forEach(t => { (readK[t.kulu_id] = readK[t.kulu_id] || []).push(t); });
  kulud.rows.forEach(k => { k.osad = osadK[k.id] || []; k.tsekiread = readK[k.id] || []; });
  return { yritus: y.rows[0], rahakotid: rk.rows, inimesed: inim.rows, kulud: kulud.rows, plaanid: plaanid.rows, maksed: maksed.rows };
}
function arvutaSeis(t) {
  const aktiivsed = t.kulud.filter(k => !k.tyhistatud);
  const kinnitatud = t.maksed.filter(m => m.olek === 'kinnitatud');
  const saldod = KJ.saldod(t.rahakotid, aktiivsed, kinnitatud);
  const jrk = t.rahakotid.map(r => r.id);
  return { saldod, eelvaadePlaan: KJ.makseplaan(saldod, jrk), kogukulu: aktiivsed.reduce((a, k) => a + k.summa, 0) };
}
// Andmete sõrmejälg: lõpetamise kinnitus peab käima täpselt selle seisu kohta, mida admin eelvaates nägi.
function sorm(t) {
  const s = JSON.stringify([t.kulud.map(k => [k.id, k.summa, k.tyhistatud, k.maksja_rahakott_id, k.osad.map(o => [o.rahakott_id, o.summa])]),
    t.maksed.map(m => [m.id, m.olek, m.summa]), t.rahakotid.map(r => r.id)]);
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
}

async function vaade(yid, kj, req) {
  const t = await laeToorandmed(yid);
  if (!t) return null;
  const seis = arvutaSeis(t);
  const y = t.yritus;
  const minu = kj.inimene ? t.inimesed.find(i => i.id === kj.inimene.id) : null;
  const minuRk = minu ? minu.rahakott_id : null;
  const nimi = id => { const i = t.inimesed.find(x => x.id === id); return i ? i.nimi : '?'; };
  const rkNimi = id => { const r = t.rahakotid.find(x => x.id === id); return r ? r.nimi : '?'; };
  const avatud = y.olek === 'avatud';
  const viimane = t.plaanid[t.plaanid.length - 1] || null;
  const rollNimi = y.omanik ? 'korraldaja' : 'admin';

  // Makseplaan: lõpetatud üritusel salvestatud versioon, avatud üritusel esialgne (ainult info).
  let plaan;
  const ibanid = (rkId) => t.inimesed.filter(i => i.rahakott_id === rkId && i.iban).map(i => ({ nimi: i.iban_saaja || i.nimi, iban: i.iban }));
  const rida = (r, idx, plaanId) => {
    const m = t.maksed.filter(x => x.plaan_id === plaanId && x.rida === idx);
    const kinn = m.filter(x => x.olek === 'kinnitatud').reduce((a, x) => a + x.summa, 0);
    const ootel = m.filter(x => x.olek === 'kandsin');
    const osaline = kj.inimene && (minuRk === r.kellelt || minuRk === r.kellele);
    return {
      idx, kellelt: r.kellelt, kellele: r.kellele, summa: r.summa, kinnitatud: kinn, jaak: Math.max(0, r.summa - kinn),
      ootel: ootel.map(x => ({ id: x.id, summa: x.summa, markis: x.markis, loodud: x.loodud })),
      minu: osaline ? (minuRk === r.kellelt ? 'maksan' : 'saan') : null,
      selgitus: `${y.nimi} – ${rkNimi(r.kellelt)} → ${rkNimi(r.kellele)}`,
      // IBAN on nähtav AINULT selle makse tegijale ja saajale (ka adminile mitte, kui ta pole ise osaline).
      iban: osaline ? ibanid(r.kellele) : [],
      iban_olemas: ibanid(r.kellele).length > 0
    };
  };
  if (!avatud && viimane) plaan = { lopplik: true, versioon: viimane.versioon, plaan_id: viimane.id, loodud: viimane.loodud, read: viimane.read.map((r, i) => rida(r, i, viimane.id)) };
  else plaan = { lopplik: false, versioon: viimane ? viimane.versioon : 0, read: seis.eelvaadePlaan.map((r, i) => Object.assign(rida(r, i, -1), { ootel: [], kinnitatud: 0, jaak: r.summa })) };

  // Tühistatud kulusid näeb ainult admin (raha need ei mõjuta)
  const tyhistatudIds = t.kulud.filter(k => k.tyhistatud).map(k => k.id);
  const kulud = t.kulud.filter(k => kj.admin || !k.tyhistatud).map(k => {
    const oma = kj.admin || (kj.inimene && k.lisaja_inimene_id === kj.inimene.id);
    return {
      id: k.id, kid: k.kid, nimetus: k.nimetus, summa: k.summa, kuupaev: k.kuupaev, viis: k.viis, kaupmees: k.kaupmees,
      kategooria: k.kategooria || KJ.arvaKategooria(k.nimetus + ' ' + k.kaupmees), kategooria_auto: !k.kategooria,
      maksja_inimene_id: k.maksja_inimene_id, maksja_rahakott_id: k.maksja_rahakott_id,
      lisaja: k.lisaja_admin ? (k.lisaja_inimene_id ? nimi(k.lisaja_inimene_id) + ' (' + rollNimi + ')' : (rollNimi === 'admin' ? 'Admin' : 'Korraldaja')) : nimi(k.lisaja_inimene_id),
      lisaja_inimene_id: k.lisaja_inimene_id,
      osad: k.osad.map(o => ({ rahakott_id: o.rahakott_id, inimene_id: o.inimene_id, summa: o.summa, protsent: o.protsent })),
      tyhistatud: k.tyhistatud, muudetud: k.muudetud, loodud: k.loodud,
      tsekk: !!k.tsekk_url, tsekk_url: oma && k.tsekk_url ? k.tsekk_url : null,     // tšekipilt: ainult lisaja ja admin
      // Tšeki tooted: märgitud (jagatavad) näevad kõik; kõiki ridu koos märkimata ridadega näeb ainult lisaja ja admin
      tooted: k.tsekiread.filter(t => t.valitud).map(t => ({ nimetus: t.nimetus, summa: t.summa })),
      tsekiread: oma && k.tsekiread.length ? k.tsekiread.map(t => ({ nimetus: t.nimetus, summa: t.summa, valitud: t.valitud })) : null,
      saab_muuta: avatud && !k.tyhistatud && !!oma,
      saab_kategooriat: !k.tyhistatud && !!oma
    };
  });
  // „Kes mida toob“ eemaldamisi ja taastamisi näeb ajaloos ainult admin
  const ajalugu = (await pool.query(`SELECT kulu_id, kes, tegevus, tekst, aeg FROM kj_ajalugu WHERE yritus_id=$1
    ${kj.admin ? '' : `AND tegevus <> 'laud_eemaldus' AND NOT (tegevus = 'laud' AND (tekst LIKE '%nimekirjast eemaldati%' OR tekst LIKE '%nimekirja taastati%'))`}
    ORDER BY id DESC LIMIT 300`, [yid])).rows.filter(a => kj.admin || !a.kulu_id || tyhistatudIds.indexOf(a.kulu_id) < 0);
  const teated = kj.inimene ? (await pool.query(`SELECT t.id, t.pealkiri, t.tekst, t.loetud, t.loodud, p.versioon FROM kj_teated t JOIN kj_plaanid p ON p.id=t.plaan_id
    WHERE t.inimene_id=$1 ORDER BY t.id DESC LIMIT 5`, [kj.inimene.id])).rows : [];

  // Ootel kinnitused, mida see vaataja saab otsustada (admin: kõik; pereliige: oma rahakoti omad)
  const ootel = [];
  const lt = await pool.query(`SELECT l.id, l.inimene_id, l.rahakott_id, i.nimi FROM kj_liitumised l JOIN kj_inimesed i ON i.id=l.inimene_id
    WHERE l.yritus_id=$1 AND l.olek='ootel' ORDER BY l.id`, [yid]);
  lt.rows.forEach(l => { if (kj.admin || (minuRk && l.rahakott_id === minuRk)) ootel.push({ tyyp: 'liitumine', id: l.id, tekst: `${l.nimi} soovib liituda rahakotiga „${rkNimi(l.rahakott_id)}“` }); });
  const st = await pool.query(`SELECT s.id, i.nimi, i.rahakott_id FROM kj_seansid s JOIN kj_inimesed i ON i.id=s.inimene_id JOIN kj_kutsed k ON k.id=s.kutse_id
    WHERE s.yritus_id=$1 AND NOT s.kinnitatud AND NOT s.tagasi_lykatud AND k.aktiivne ORDER BY s.id`, [yid]);
  st.rows.forEach(s => { if (kj.admin || (minuRk && s.rahakott_id === minuRk)) ootel.push({ tyyp: 'seanss', id: s.id, tekst: `Keegi avas pere kutselingi ja ütleb, et on ${s.nimi}` }); });

  const v = {
    ok: true, admin: kj.admin, avalik_url: avalikUrl(req),
    yritus: { id: y.id, nimi: y.nimi, algus: y.algus, lopp: y.lopp, reziim: y.reziim, reziim_nimi: REZIIMID[y.reziim], teema: y.teema, kaas_url: y.kaas_url, kaas_y: y.kaas_y, olek: y.olek, valuuta: y.valuuta, admin_inimene_id: kj.admin ? y.admin_inimene_id : undefined, arhiveeritud: kj.admin ? y.arhiveeritud : undefined },
    mina: minu ? { id: minu.id, nimi: minu.nimi, rahakott_id: minuRk, email: minu.email, iban: minu.iban, iban_saaja: minu.iban_saaja } : null,
    rahakotid: t.rahakotid.map(r => Object.assign({}, r, { liikmed: t.inimesed.filter(i => i.rahakott_id === r.id && !i.lahkunud).map(i => i.id), saldo: seis.saldod[r.id] })),
    inimesed: t.inimesed.map(i => ({ id: i.id, nimi: i.nimi, rahakott_id: i.rahakott_id, iban_jagatud: !!i.iban, lahkunud: !!i.lahkunud })),
    kulud, kogukulu: seis.kogukulu, plaan, teated, ootel,
    maksed: t.maksed.map(m => ({ id: m.id, kellelt: m.kellelt, kellele: m.kellele, summa: m.summa, olek: m.olek, markis: m.markis, kinnitas: m.kinnitas, loodud: m.loodud, kinnitatud_aeg: m.kinnitatud_aeg,
      saab_kinnitada: m.olek === 'kandsin' && (kj.admin || minuRk === m.kellele), saab_tyhistada: m.olek === 'kandsin' && (kj.admin || minuRk === m.kellelt) })),
    ajalugu, viisid: VIISID,
    laud: await laeLaud(yid, kj),
    laud_eemaldatud: kj.admin ? await laeEemaldatud(yid) : []
  };
  if (kj.admin) {
    const k = await pool.query('SELECT id, tyyp, inimene_id, rahakott_id, voti, kood, aktiivne FROM kj_kutsed WHERE yritus_id=$1 AND aktiivne ORDER BY id', [yid]);
    const s = await pool.query(`SELECT inimene_id, COUNT(*)::int AS n, MAX(viimati) AS viimati FROM kj_seansid WHERE yritus_id=$1 AND kinnitatud GROUP BY 1`, [yid]);
    v.haldus = {
      kutsed: k.rows,
      emailid: Object.fromEntries(t.inimesed.map(i => [i.id, i.email])),
      seansid: Object.fromEntries(s.rows.map(x => [x.inimene_id, { n: x.n, viimati: x.viimati }])),
      epost_seadistatud: !!(process.env.RESEND_API_KEY && process.env.RESEND_FROM),
      pilv_seadistatud: pilvOlemas(),
      sorm: sorm(t)
    };
  }
  return v;
}

// ══ AVALIK: KUTSE AVAMINE ═════════════════════════════════════════════════
router.get('/kutse/:voti', async (req, res) => {
  if (!onVoti(req.params.voti)) return res.json({ ok: false, aegunud: true });
  const k = (await pool.query(`SELECT k.*, y.nimi AS yritus_nimi, y.kaas_url, y.kaas_y, y.teema, y.reziim, y.olek, y.arhiveeritud FROM kj_kutsed k JOIN kj_yritused y ON y.id=k.yritus_id AND y.kustutatud IS NULL WHERE k.voti=$1`, [req.params.voti])).rows[0];
  if (!k || !k.aktiivne) return res.json({ ok: false, aegunud: true });
  if (k.arhiveeritud) return res.json({ ok: false, arhiiv: true, nimi: k.yritus_nimi });
  const v = { ok: true, tyyp: k.tyyp, yritus: { nimi: k.yritus_nimi, kaas_url: k.kaas_url, kaas_y: k.kaas_y, teema: k.teema, olek: k.olek } };
  if (k.tyyp === 'isik') {
    const i = (await pool.query('SELECT id, nimi, rahakott_id FROM kj_inimesed WHERE id=$1', [k.inimene_id])).rows[0];
    if (!i) return res.json({ ok: false, aegunud: true });
    v.nimi = i.nimi;
    // Segarežiimis, kui admin pole rahakotti ette määranud: inimene valib ise
    if (!i.rahakott_id && k.reziim === 'segatud') {
      const lk = await pool.query(`SELECT r.id, r.nimi, (SELECT string_agg(nimi, ', ' ORDER BY id) FROM kj_inimesed WHERE rahakott_id=r.id) AS liikmed
        FROM kj_rahakotid r WHERE r.yritus_id=$1 AND r.tyyp='leibkond' AND r.lubab_liitumist ORDER BY r.jarjekord, r.id`, [k.yritus_id]);
      const ootel = (await pool.query(`SELECT rahakott_id FROM kj_liitumised WHERE inimene_id=$1 AND olek='ootel'`, [i.id])).rows[0];
      v.vali_rahakott = { leibkonnad: lk.rows, ootel: ootel ? ootel.rahakott_id : null };
    }
  } else {
    const r = (await pool.query('SELECT id, nimi FROM kj_rahakotid WHERE id=$1', [k.rahakott_id])).rows[0];
    if (!r) return res.json({ ok: false, aegunud: true });
    v.rahakott = r.nimi;
    v.liikmed = (await pool.query('SELECT id, nimi FROM kj_inimesed WHERE rahakott_id=$1 ORDER BY jarjekord, id', [r.id])).rows;
  }
  res.set('Cache-Control', 'no-store').json(v);
});

router.post('/kutse/:voti/ava', async (req, res) => {
  if (!onVoti(req.params.voti)) return res.json({ ok: false, aegunud: true, veateade: 'Kutse ei kehti' });
  const tulemus = await tehing(async (c) => {
    const k = (await c.query(`SELECT k.*, y.reziim, y.nimi AS yritus_nimi, y.arhiveeritud FROM kj_kutsed k JOIN kj_yritused y ON y.id=k.yritus_id AND y.kustutatud IS NULL WHERE k.voti=$1 FOR UPDATE OF k`, [req.params.voti])).rows[0];
    if (!k || !k.aktiivne) return { ok: false, aegunud: true, veateade: 'See kutse on aegunud või tühistatud. Küsi korraldajalt uus.' };
    if (k.arhiveeritud) return { ok: false, arhiiv: true, nimi: k.yritus_nimi, veateade: 'See üritus on lõppenud ja viidud ajalukku.' };
    const token = crypto.randomBytes(32).toString('hex');
    if (k.tyyp === 'pere') {
      // Pere link: nime valik ei anna kohe ligipääsu — kinnitab admin või juba tuvastatud pereliige.
      const iid = int(req.body.inimene_id);
      const i = (await c.query('SELECT id, nimi FROM kj_inimesed WHERE id=$1 AND rahakott_id=$2', [iid, k.rahakott_id])).rows[0];
      if (!i) return { ok: false, veateade: 'Vali oma nimi nimekirjast' };
      const ootel = await c.query('SELECT COUNT(*)::int AS n FROM kj_seansid WHERE kutse_id=$1 AND NOT kinnitatud AND NOT tagasi_lykatud', [k.id]);
      if (ootel.rows[0].n >= 10) return { ok: false, veateade: 'Liiga palju ootel taotlusi — palu korraldajal need üle vaadata.' };
      await c.query('INSERT INTO kj_seansid (token, yritus_id, inimene_id, kutse_id, kinnitatud) VALUES ($1,$2,$3,$4,false)', [token, k.yritus_id, i.id, k.id]);
      await logi(c, k.yritus_id, i.nimi + ' (pere link, kinnitamata)', 'pere_taotlus', `${i.nimi} avas pere kutselingi — ootab kinnitust`);
      return { ok: true, token, ootel: true };
    }
    const i = (await c.query('SELECT id, nimi, rahakott_id FROM kj_inimesed WHERE id=$1 FOR UPDATE', [k.inimene_id])).rows[0];
    if (!i) return { ok: false, aegunud: true, veateade: 'Kutse ei kehti' };
    if (!i.rahakott_id && k.reziim === 'segatud') {
      const valik = String(req.body.rahakott || '');
      if (valik === 'oma') {
        const r = await uusRahakott(c, k.yritus_id, i.nimi, 'isiklik');
        await c.query('UPDATE kj_inimesed SET rahakott_id=$1 WHERE id=$2', [r, i.id]);
        await c.query(`UPDATE kj_liitumised SET olek='tagasi', otsustas=$2 WHERE inimene_id=$1 AND olek='ootel'`, [i.id, i.nimi + ' (valis oma rahakoti)']);
        await logi(c, k.yritus_id, i.nimi, 'rahakott', `${i.nimi} valis oma rahakoti`);
      } else if (/^liitu:\d+$/.test(valik)) {
        const rid = Number(valik.slice(6));
        const r = (await c.query(`SELECT id, nimi FROM kj_rahakotid WHERE id=$1 AND yritus_id=$2 AND tyyp='leibkond' AND lubab_liitumist`, [rid, k.yritus_id])).rows[0];
        if (!r) return { ok: false, veateade: 'Sellega liitumine pole lubatud' };
        await c.query(`UPDATE kj_liitumised SET olek='tagasi', otsustas='asendatud' WHERE inimene_id=$1 AND olek='ootel'`, [i.id]);
        await c.query('INSERT INTO kj_liitumised (yritus_id, inimene_id, rahakott_id) VALUES ($1,$2,$3)', [k.yritus_id, i.id, r.id]);
        await logi(c, k.yritus_id, i.nimi, 'liitumise_taotlus', `${i.nimi} palus liituda rahakotiga „${r.nimi}“ — ootab kinnitust`);
      } else if (valik !== 'hiljem') {
        return { ok: false, veateade: 'Vali rahakott' };
      }
    }
    await c.query('INSERT INTO kj_seansid (token, yritus_id, inimene_id, kutse_id, kinnitatud) VALUES ($1,$2,$3,$4,true)', [token, k.yritus_id, i.id, k.id]);
    return { ok: true, token };
  });
  res.json(tulemus);
});

// Seansi olek (ootel pereliikme leht küsib seda iga paari sekundi tagant)
router.get('/seanss', async (req, res) => {
  const tok = String(req.headers['x-kj-seanss'] || '');
  if (!/^[a-f0-9]{64}$/.test(tok)) return res.json({ ok: false, aegunud: true });
  const s = (await pool.query(`SELECT s.kinnitatud, s.tagasi_lykatud, k.aktiivne, i.nimi FROM kj_seansid s JOIN kj_inimesed i ON i.id=s.inimene_id
    LEFT JOIN kj_kutsed k ON k.id=s.kutse_id JOIN kj_yritused y ON y.id=s.yritus_id AND y.kustutatud IS NULL WHERE s.token=$1`, [tok])).rows[0];
  if (!s || s.aktiivne === false) return res.json({ ok: false, aegunud: true });
  res.json({ ok: true, kinnitatud: s.kinnitatud, tagasi: s.tagasi_lykatud, nimi: s.nimi });
});

async function uusRahakott(c, yid, nimi, tyyp, lubab) {
  const n = (await c.query('SELECT COUNT(*)::int AS n FROM kj_rahakotid WHERE yritus_id=$1', [yid])).rows[0].n;
  const r = await c.query('INSERT INTO kj_rahakotid (yritus_id, nimi, tyyp, lubab_liitumist, varv, jarjekord) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [yid, tekst(nimi, 80) || 'Rahakott', tyyp, !!lubab, VARVID[n % VARVID.length], n + 1]);
  return r.rows[0].id;
}

// Kas mul on Kulujagaja (töötaja/pereliikme lehe plaat)? Admin on alati korraldaja.
router.get('/kontroll', async (req, res) => {
  const kas = await korraldaja(req).catch(() => null);
  if (!kas) return res.json({ ok: true, lubatud: false });
  const n = await pool.query(`SELECT COUNT(*)::int AS n FROM kj_yritused WHERE kustutatud IS NULL AND ${OMANIK_SQL}=$1`, [kas]);
  res.json({ ok: true, lubatud: true, yritusi: n.rows[0].n });
});

// ══ ADMIN: ÜRITUSED, INIMESED, RAHAKOTID, KUTSED ══════════════════════════
router.get('/admin/yritused', noudaAdmin, async (req, res) => {
  const r = await pool.query(`SELECT y.id, y.nimi, to_char(y.algus,'YYYY-MM-DD') AS algus, to_char(y.lopp,'YYYY-MM-DD') AS lopp, y.reziim, y.olek, y.kaas_url, y.kaas_y, y.teema,
      (SELECT COUNT(*)::int FROM kj_inimesed WHERE yritus_id=y.id) AS inimesi,
      (SELECT COALESCE(SUM(summa),0)::int FROM kj_kulud WHERE yritus_id=y.id AND NOT tyhistatud) AS kokku
    FROM kj_yritused y WHERE y.kustutatud IS NULL AND y.arhiveeritud IS NULL AND ${OMANIK_SQL}=$1 ORDER BY y.id DESC`, [req.kjKas]);
  const arhiiv = await pool.query(`SELECT y.id, y.nimi, to_char(y.algus,'YYYY-MM-DD') AS algus, to_char(y.lopp,'YYYY-MM-DD') AS lopp, y.olek, y.arhiveeritud,
      (SELECT COALESCE(SUM(summa),0)::int FROM kj_kulud WHERE yritus_id=y.id AND NOT tyhistatud) AS kokku
    FROM kj_yritused y WHERE y.kustutatud IS NULL AND y.arhiveeritud IS NOT NULL AND ${OMANIK_SQL}=$1 ORDER BY y.arhiveeritud DESC`, [req.kjKas]);
  const k = await pool.query(`SELECT id, nimi, kustutatud FROM kj_yritused WHERE kustutatud IS NOT NULL AND ${OMANIK_SQL}=$1 ORDER BY kustutatud DESC`, [req.kjKas]);
  res.json({ ok: true, yritused: r.rows, ajalugu: arhiiv.rows, kustutatud: k.rows, reziimid: REZIIMID, korraldaja: req.kjKas === 'admin' ? 'admin' : 'konto', nimi: kesNimi(req) });
});
// Ürituse kustutamine (pehme). Kinnituseks tuleb saata ürituse täpne nimi.
router.delete('/admin/yritused/:id(\\d+)', noudaAdmin, async (req, res) => {
  const yid = Number(req.params.id);
  const y = (await pool.query('SELECT nimi FROM kj_yritused WHERE id=$1 AND kustutatud IS NULL', [yid])).rows[0];
  if (!y) return res.status(404).json({ ok: false, veateade: 'Üritust ei leitud' });
  if (String(req.body && req.body.nimi || '').trim() !== y.nimi) return res.json({ ok: false, veateade: 'Kirjuta kinnituseks ürituse nimi täpselt: ' + y.nimi });
  await pool.query('UPDATE kj_yritused SET kustutatud=NOW() WHERE id=$1', [yid]);
  await logi(pool, yid, kesNimi(req), 'kustutatud', `Üritus „${y.nimi}“ kustutati (lingid ei tööta, andmed jäid alles)`);
  res.json({ ok: true });
});
// Vii ajalukku / too ajaloost tagasi. { arhiiv: true|false }
router.post('/admin/yritused/:id(\\d+)/ajalugu', noudaAdmin, async (req, res) => {
  const yid = Number(req.params.id), viia = jah(req.body && req.body.arhiiv);
  const r0 = await pool.query(`UPDATE kj_yritused SET arhiveeritud=${viia ? 'NOW()' : 'NULL'} WHERE id=$1 AND kustutatud IS NULL RETURNING nimi`, [yid]);
  if (!r0.rowCount) return res.status(404).json({ ok: false, veateade: 'Üritust ei leitud' });
  await logi(pool, yid, kesNimi(req), viia ? 'ajalukku' : 'ajaloost', viia ? `Üritus viidi ajalukku (osalejad lingilt enam ei näe)` : `Üritus toodi ajaloost tagasi`);
  res.json({ ok: true });
});
router.post('/admin/yritused/:id(\\d+)/taasta', noudaAdmin, async (req, res) => {
  const r = await pool.query('UPDATE kj_yritused SET kustutatud=NULL WHERE id=$1 AND kustutatud IS NOT NULL RETURNING id, nimi', [Number(req.params.id)]);
  if (r.rowCount) await logi(pool, r.rows[0].id, kesNimi(req), 'taastatud', `Üritus „${r.rows[0].nimi}“ taastati`);
  res.json({ ok: !!r.rowCount });
});
function yrituseVorm(b) {
  const nimi = tekst(b.nimi, 80);
  if (!nimi) return { viga: 'Sisesta ürituse nimi' };
  const algus = onKp(b.algus) ? b.algus : null, lopp = onKp(b.lopp) ? b.lopp : null;
  if (algus && lopp && lopp < algus) return { viga: 'Lõpp ei saa olla enne algust' };
  const reziim = REZIIMID[b.reziim] ? b.reziim : 'eraldi';
  const teema = ['mets', 'meri', 'liiv', 'oo'].includes(b.teema) ? b.teema : 'mets';
  return { nimi, algus, lopp, reziim, teema };
}
router.post('/admin/yritused', noudaAdmin, async (req, res) => {
  const v = yrituseVorm(req.body);
  if (v.viga) return res.json({ ok: false, veateade: v.viga });
  const nimed = (Array.isArray(req.body.nimed) ? req.body.nimed : String(req.body.nimed || '').split(/[\n,]/)).map(s => tekst(s, 60)).filter(Boolean);
  const mina = tekst(req.body.mina, 60);
  const id = await tehing(async (c) => {
    const y = (await c.query('INSERT INTO kj_yritused (nimi, algus, lopp, reziim, teema, omanik) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [v.nimi, v.algus, v.lopp, v.reziim, v.teema, req.kjKas === 'admin' ? null : req.kjKas])).rows[0].id;
    const koik = mina && !nimed.some(n => n.toLowerCase() === mina.toLowerCase()) ? [mina].concat(nimed) : nimed;
    let j = 0;
    for (const n of [...new Set(koik)]) {
      // "Ainult eraldi": igaüks saab kohe oma rahakoti. Segarežiimis valib inimene kutset avades (või admin määrab hiljem).
      // Vaikimisi saab igaüks kohe oma rahakoti (ka segarežiimis) — muidu jääks ta kuludest välja.
      // Ainult märkega „lase valida“ jääb rahakott tühjaks ja inimene valib kutset avades ise.
      const rk = v.reziim === 'eraldi' || !jah(req.body.lase_valida) ? await uusRahakott(c, y, n, 'isiklik') : null;
      const i = (await c.query('INSERT INTO kj_inimesed (yritus_id, nimi, rahakott_id, jarjekord) VALUES ($1,$2,$3,$4) RETURNING id', [y, n, rk, ++j])).rows[0].id;
      if (mina && n.toLowerCase() === mina.toLowerCase()) await c.query('UPDATE kj_yritused SET admin_inimene_id=$1 WHERE id=$2', [i, y]);
    }
    await logi(c, y, kesNimi(req), 'yritus_loodud', `Üritus „${v.nimi}“ loodud (${REZIIMID[v.reziim]})`);
    return y;
  });
  res.json({ ok: true, id });
});
router.put('/admin/yritused/:id(\\d+)', noudaAdmin, async (req, res) => {
  const yid = Number(req.params.id);
  const v = yrituseVorm(req.body);
  if (v.viga) return res.json({ ok: false, veateade: v.viga });
  const vana = (await pool.query('SELECT reziim FROM kj_yritused WHERE id=$1', [yid])).rows[0];
  if (!vana) return res.status(404).json({ ok: false, veateade: 'Üritust ei leitud' });
  if (vana.reziim === 'segatud' && v.reziim === 'eraldi') {
    const lk = await pool.query(`SELECT 1 FROM kj_rahakotid WHERE yritus_id=$1 AND tyyp='leibkond' LIMIT 1`, [yid]);
    const ilma = await pool.query('SELECT 1 FROM kj_inimesed WHERE yritus_id=$1 AND rahakott_id IS NULL LIMIT 1', [yid]);
    if (lk.rowCount || ilma.rowCount) return res.json({ ok: false, veateade: 'Režiimi „Ainult eraldi“ ei saa tagasi minna, kui on ühiseid rahakotte või rahakotita inimesi.' });
  }
  const mina = req.body.admin_inimene_id === null || req.body.admin_inimene_id === '' ? null : int(req.body.admin_inimene_id);
  if (mina) { const ok = await pool.query('SELECT 1 FROM kj_inimesed WHERE id=$1 AND yritus_id=$2', [mina, yid]); if (!ok.rowCount) return res.json({ ok: false, veateade: 'Vale inimene' }); }
  await pool.query('UPDATE kj_yritused SET nimi=$1, algus=$2, lopp=$3, reziim=$4, teema=$5, admin_inimene_id=$6 WHERE id=$7', [v.nimi, v.algus, v.lopp, v.reziim, v.teema, mina, yid]);
  res.json({ ok: true });
});
router.put('/admin/yritused/:id(\\d+)/kaas-fookus', noudaAdmin, async (req, res) => {
  const y = Math.max(0, Math.min(100, Math.round(Number(req.body.y))));
  if (!Number.isFinite(y)) return res.json({ ok: false });
  await pool.query('UPDATE kj_yritused SET kaas_y=$1 WHERE id=$2', [y, Number(req.params.id)]);
  res.json({ ok: true });
});
router.delete('/admin/yritused/:id(\\d+)/kaas', noudaAdmin, async (req, res) => {
  await pool.query('UPDATE kj_yritused SET kaas_url=NULL, kaas_public_id=NULL WHERE id=$1', [Number(req.params.id)]);
  res.json({ ok: true });
});
router.post('/admin/yritused/:id(\\d+)/kaas', noudaAdmin, upload.single('foto'), async (req, res) => {
  if (!req.file || !req.file.mimetype.startsWith('image/')) return res.json({ ok: false, veateade: 'Vali pilt' });
  if (!pilvOlemas()) return res.json({ ok: false, veateade: 'Pildihoidla (Cloudinary) pole seadistatud — kaanepilti ei saa salvestada.' });
  const p = await laePilv(req.file, 'kulujagaja');
  await pool.query('UPDATE kj_yritused SET kaas_url=$1, kaas_public_id=$2 WHERE id=$3', [p.secure_url, p.public_id, Number(req.params.id)]);
  res.json({ ok: true, url: p.secure_url });
});

// Inimese lisamine. rahakott: 'oma' | 'vali_ise' | '<rahakoti id>' | 'uus:<leibkonna nimi>'
router.post('/admin/yritused/:id(\\d+)/inimesed', noudaAdmin, async (req, res) => {
  const yid = Number(req.params.id);
  const nimi = tekst(req.body.nimi, 60);
  if (!nimi) return res.json({ ok: false, veateade: 'Sisesta nimi' });
  const y = (await pool.query('SELECT reziim FROM kj_yritused WHERE id=$1', [yid])).rows[0];
  if (!y) return res.status(404).json({ ok: false, veateade: 'Üritust ei leitud' });
  const email = tekst(req.body.email, 120);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.json({ ok: false, veateade: 'E-posti aadress pole korrektne' });
  const r = await tehing(async (c) => {
    const valik = String(req.body.rahakott || 'oma');
    let rk = null;
    if (y.reziim === 'eraldi' || valik === 'oma') rk = await uusRahakott(c, yid, nimi, 'isiklik');
    else if (valik.startsWith('uus:')) rk = await uusRahakott(c, yid, valik.slice(4) || nimi, 'leibkond', true);
    else if (/^\d+$/.test(valik)) {
      const ok = await c.query('SELECT id FROM kj_rahakotid WHERE id=$1 AND yritus_id=$2', [Number(valik), yid]);
      if (!ok.rowCount) return { ok: false, veateade: 'Vale rahakott' };
      rk = Number(valik);
    }
    const j = (await c.query('SELECT COALESCE(MAX(jarjekord),0)+1 AS j FROM kj_inimesed WHERE yritus_id=$1', [yid])).rows[0].j;
    const i = (await c.query('INSERT INTO kj_inimesed (yritus_id, nimi, rahakott_id, email, jarjekord) VALUES ($1,$2,$3,$4,$5) RETURNING id', [yid, nimi, rk, email, j])).rows[0].id;
    await logi(c, yid, kesNimi(req), 'inimene_lisatud', `${nimi} lisatud`);
    return { ok: true, id: i };
  });
  res.json(r);
});
router.put('/admin/inimesed/:id(\\d+)', noudaAdmin, async (req, res) => {
  const nimi = tekst(req.body.nimi, 60), email = tekst(req.body.email, 120);
  if (!nimi) return res.json({ ok: false, veateade: 'Sisesta nimi' });
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.json({ ok: false, veateade: 'E-posti aadress pole korrektne' });
  const r = await pool.query('UPDATE kj_inimesed SET nimi=$1, email=$2 WHERE id=$3 RETURNING id', [nimi, email, Number(req.params.id)]);
  res.json({ ok: !!r.rowCount });
});
// Inimese ümbertõstmine teise rahakotti. Vaikimisi kehtib AINULT edaspidi.
// paranda_ajalugu=true -> eraldi nähtav toiming: tema varasemad maksed ja inimesepõhised osad tõstetakse samuti üle.
router.post('/admin/inimesed/:id(\\d+)/tosta', noudaAdmin, async (req, res) => {
  const iid = Number(req.params.id);
  const r = await tehing(async (c) => {
    const i = (await c.query('SELECT i.*, y.olek, y.reziim FROM kj_inimesed i JOIN kj_yritused y ON y.id=i.yritus_id WHERE i.id=$1 FOR UPDATE OF i', [iid])).rows[0];
    if (!i) return { ok: false, veateade: 'Inimest ei leitud' };
    const valik = String(req.body.rahakott || '');
    let uus;
    if (valik === 'oma') uus = await uusRahakott(c, i.yritus_id, i.nimi, 'isiklik');
    else if (valik.startsWith('uus:')) uus = await uusRahakott(c, i.yritus_id, valik.slice(4) || i.nimi, 'leibkond', true);
    else {
      uus = int(valik);
      const ok = uus && (await c.query('SELECT 1 FROM kj_rahakotid WHERE id=$1 AND yritus_id=$2', [uus, i.yritus_id])).rowCount;
      if (!ok) return { ok: false, veateade: 'Vali rahakott' };
    }
    if (i.reziim === 'eraldi' && valik !== 'oma') {
      const t = (await c.query('SELECT tyyp FROM kj_rahakotid WHERE id=$1', [uus])).rows[0];
      if (t && t.tyyp === 'leibkond') return { ok: false, veateade: 'Režiimis „Ainult eraldi“ ühiseid rahakotte pole' };
    }
    const vana = i.rahakott_id;
    if (vana === uus) return { ok: true };
    await c.query('UPDATE kj_inimesed SET rahakott_id=$1 WHERE id=$2', [uus, iid]);
    await c.query(`UPDATE kj_liitumised SET olek='tagasi', otsustas='admin tõstis' WHERE inimene_id=$1 AND olek='ootel'`, [iid]);
    const nimed = (await c.query('SELECT id, nimi FROM kj_rahakotid WHERE id = ANY($1::int[])', [[vana, uus].filter(Boolean)])).rows;
    const nm = id => (nimed.find(x => x.id === id) || {}).nimi || '—';
    await logi(c, i.yritus_id, kesNimi(req), 'inimene_tostetud', vana ? `${i.nimi} tõsteti rahakotist „${nm(vana)}“ rahakotti „${nm(uus)}“ (kehtib edaspidi)` : `${i.nimi} määrati rahakotti „${nm(uus)}“`, { vana, uus, inimene: iid });
    let parandatud = 0;
    if (jah(req.body.paranda_ajalugu) && vana) {
      if (i.olek !== 'avatud') return { ok: false, veateade: 'Ajalooliste kannete parandamiseks ava üritus uuesti' };
      const k1 = await c.query(`UPDATE kj_kulud SET maksja_rahakott_id=$1, muudetud=NOW() WHERE maksja_inimene_id=$2 AND maksja_rahakott_id=$3 AND NOT tyhistatud RETURNING id`, [uus, iid, vana]);
      const k2 = await c.query(`UPDATE kj_osad SET rahakott_id=$1 WHERE inimene_id=$2 AND rahakott_id=$3 RETURNING kulu_id`, [uus, iid, vana]);
      const kulud = [...new Set(k1.rows.map(x => x.id).concat(k2.rows.map(x => x.kulu_id)))];
      parandatud = kulud.length;
      for (const kid of kulud) await logi(c, i.yritus_id, kesNimi(req), 'ajalugu_parandatud', `Ajalooline parandus: ${i.nimi} kanne tõsteti „${nm(vana)}“ → „${nm(uus)}“`, { vana, uus }, kid);
      await logi(c, i.yritus_id, kesNimi(req), 'ajalugu_parandatud', `Ajalooline parandus: ${i.nimi} ${parandatud} varasemat kannet tõsteti rahakotti „${nm(uus)}“`, { vana, uus, kulud });
    }
    return { ok: true, parandatud };
  });
  res.json(r);
});
// ── INIMENE EI SAANUD TULLA ──
// Inimene märgitakse „ei osale“: uutest jagamistest jääb ta välja. Varasemate kulude kohta otsustab admin:
//   'jaga_umber' — tema osa jagatakse võrdsete jaotustega kuludel teiste vahel ümber (ta ei maksa midagi);
//                  protsentide/summadega kulud tuleb käsitsi üle vaadata (need näidatakse eelvaates)
//   'jata'       — varasemad osad jäävad (nt juba ostetud toit) ja ta maksab need lõpparvestuses
// Kulud, mille ta ise maksis, jäävad alati alles — need saab ta lõpparvestuses tagasi. Toiming on ajaloos nähtav.
async function lahkumiseAnalyys(c, iid) {
  const i = (await c.query('SELECT i.*, y.olek FROM kj_inimesed i JOIN kj_yritused y ON y.id=i.yritus_id WHERE i.id=$1', [iid])).rows[0];
  if (!i) return null;
  const rk = i.rahakott_id ? (await c.query('SELECT id, tyyp FROM kj_rahakotid WHERE id=$1', [i.rahakott_id])).rows[0] : null;
  const teisi = rk ? (await c.query('SELECT COUNT(*)::int AS n FROM kj_inimesed WHERE rahakott_id=$1 AND id<>$2 AND lahkunud IS NULL', [rk.id, iid])).rows[0].n : 0;
  const yksRahakott = rk && !teisi;   // tema rahakotis pole teisi osalejaid -> rahakoti osa kuulub talle
  const kulud = (await c.query(`SELECT id, nimetus, summa, viis, maksja_inimene_id FROM kj_kulud WHERE yritus_id=$1 AND NOT tyhistatud ORDER BY kuupaev, id`, [i.yritus_id])).rows;
  const osad = (await c.query('SELECT o.kulu_id, o.rahakott_id, o.inimene_id, o.summa, o.protsent FROM kj_osad o JOIN kj_kulud k ON k.id=o.kulu_id WHERE k.yritus_id=$1 AND NOT k.tyhistatud ORDER BY o.id', [i.yritus_id])).rows;
  const tema = o => o.inimene_id === iid || (yksRahakott && o.rahakott_id === i.rahakott_id && !o.inimene_id);
  const arvutatav = [], kasitsi = [];
  let osaKokku = 0;
  for (const k of kulud) {
    const ko = osad.filter(o => o.kulu_id === k.id), minu = ko.filter(tema);
    if (!minu.length) continue;
    const osa = minu.reduce((a, o) => a + o.summa, 0);
    osaKokku += osa;
    let osalised = null;
    if (k.viis === 'koik_rahakotid' || k.viis === 'rahakotid') {
      if (yksRahakott) osalised = [...new Set(ko.map(o => o.rahakott_id).filter(x => x !== i.rahakott_id))].map(x => ({ rahakott_id: x }));
    } else if (k.viis === 'inimesed') osalised = ko.filter(o => !tema(o)).map(o => ({ inimene_id: o.inimene_id, rahakott_id: o.rahakott_id }));
    const rida = { id: k.id, nimetus: k.nimetus, summa: k.summa, osa, viis: k.viis };
    if (osalised && osalised.length) arvutatav.push(Object.assign(rida, { osalised }));
    else kasitsi.push(Object.assign(rida, { pohjus: osalised ? 'ainult tema oli jaotuses' : (k.viis === 'protsendid' ? 'protsentidega jaotus' : k.viis === 'summad' ? 'summadega jaotus' : 'ühine rahakott') }));
  }
  const maksis = kulud.filter(k => k.maksja_inimene_id === iid);
  return { i, arvutatav, kasitsi, osaKokku, maksis: { n: maksis.length, summa: maksis.reduce((a, k) => a + k.summa, 0) } };
}
router.get('/admin/inimesed/:id(\\d+)/lahkumine', noudaAdmin, async (req, res) => {
  const a = await lahkumiseAnalyys(pool, Number(req.params.id));
  if (!a) return res.json({ ok: false, veateade: 'Inimest ei leitud' });
  res.json({ ok: true, nimi: a.i.nimi, avatud: a.i.olek === 'avatud', osa_kokku: a.osaKokku, maksis: a.maksis,
    arvutatav: a.arvutatav.map(k => ({ id: k.id, nimetus: k.nimetus, summa: k.summa, osa: k.osa })),
    kasitsi: a.kasitsi.map(k => ({ id: k.id, nimetus: k.nimetus, summa: k.summa, osa: k.osa, pohjus: k.pohjus })) });
});
router.post('/admin/inimesed/:id(\\d+)/lahkumine', noudaAdmin, async (req, res) => {
  const iid = Number(req.params.id), valik = req.body && req.body.vanad;
  if (!['jaga_umber', 'jata'].includes(valik)) return res.json({ ok: false, veateade: 'Vali, mis saab varasematest kuludest' });
  const r = await tehing(async (c) => {
    const lukk = (await c.query('SELECT yritus_id, lahkunud FROM kj_inimesed WHERE id=$1 FOR UPDATE', [iid])).rows[0];
    if (!lukk) return { ok: false, veateade: 'Inimest ei leitud' };
    if (lukk.lahkunud) return { ok: false, veateade: 'See inimene on juba märgitud „ei osale“' };
    if (!(await onAvatud(c, lukk.yritus_id, true))) return { ok: false, veateade: 'Üritus on lõpetatud — ava see enne uuesti' };
    const a = await lahkumiseAnalyys(c, iid);
    await c.query('UPDATE kj_inimesed SET lahkunud=NOW() WHERE id=$1', [iid]);
    let umber = 0;
    if (valik === 'jaga_umber') {
      const inim = (await c.query('SELECT id, rahakott_id, lahkunud FROM kj_inimesed WHERE yritus_id=$1', [a.i.yritus_id])).rows;
      const rkd = (await c.query('SELECT id, nimi, tyyp FROM kj_rahakotid WHERE yritus_id=$1', [a.i.yritus_id])).rows;
      for (const k of a.arvutatav) {
        const j = KJ.arvutaJaotus({ summa: k.summa, viis: k.viis, osalised: k.osalised });
        if (!j.ok) { a.kasitsi.push(Object.assign(k, { pohjus: j.viga })); continue; }
        j.osad.forEach(o => {
          if (o.inimene_id) return;
          const r0 = rkd.find(x => x.id === o.rahakott_id), liikmed = inim.filter(x => x.rahakott_id === o.rahakott_id && !x.lahkunud);
          if (r0 && r0.tyyp === 'isiklik' && liikmed.length === 1) o.inimene_id = liikmed[0].id;
        });
        await c.query('DELETE FROM kj_osad WHERE kulu_id=$1', [k.id]);
        for (const o of j.osad) await c.query('INSERT INTO kj_osad (kulu_id, rahakott_id, inimene_id, summa, protsent) VALUES ($1,$2,$3,$4,NULL)', [k.id, o.rahakott_id, o.inimene_id || null, o.summa]);
        await c.query('UPDATE kj_kulud SET muudetud=NOW() WHERE id=$1', [k.id]);
        const nm = id => (rkd.find(x => x.id === id) || {}).nimi;
        await logi(c, a.i.yritus_id, kesNimi(req), 'kulu_muudetud', `${a.i.nimi} ei tulnud — tema osa ${eurT(k.osa)} jagati ümber: ` +
          Object.entries(j.osad.reduce((s0, o) => { s0[o.rahakott_id] = (s0[o.rahakott_id] || 0) + o.summa; return s0; }, {})).map(([id, x]) => `${nm(Number(id))} ${eurT(x)}`).join(', '), null, k.id);
        umber++;
      }
    }
    await logi(c, a.i.yritus_id, kesNimi(req), 'inimene_lahkus', valik === 'jaga_umber'
      ? `${a.i.nimi} ei osale — ${umber} varasema kulu jaotus arvutati ilma temata ümber` + (a.kasitsi.length ? `, ${a.kasitsi.length} kulu vajab käsitsi ülevaatust` : '')
      : `${a.i.nimi} ei osale uutes kuludes — varasemad osad (${eurT(a.osaKokku)}) jäid alles`, { valik, inimene: iid });
    return { ok: true, umber, kasitsi: a.kasitsi.map(k => ({ id: k.id, nimetus: k.nimetus })) };
  });
  res.json(r);
});
router.post('/admin/inimesed/:id(\\d+)/tagasi', noudaAdmin, async (req, res) => {
  const r0 = await pool.query('UPDATE kj_inimesed SET lahkunud=NULL WHERE id=$1 AND lahkunud IS NOT NULL RETURNING yritus_id, nimi', [Number(req.params.id)]);
  if (!r0.rowCount) return res.json({ ok: false, veateade: 'Inimest ei leitud' });
  await logi(pool, r0.rows[0].yritus_id, kesNimi(req), 'inimene_tagasi', `${r0.rows[0].nimi} osaleb jälle (ümber jagatud varasemad kulud jäid muutmata)`);
  res.json({ ok: true });
});
// Kõigile rahakotita inimestele oma rahakott korraga
// ── LEIBKONNAD ARVELDUSEKS ──
// Ürituse ajal võib igaüks olla eraldi (kulud jagatakse inimeste kaupa). Enne lõpetamist paneb admin pered kokku:
// iga liikme maksed ja osad tõstetakse leibkonna rahakotti, nii et leibkond maksab/saab ühe maksena.
// Summad ei muutu: leibkonna saldo = liikmete saldode summa. Toiming on ajaloos nähtav ja selle saab tagasi võtta.
async function tostaKoosAjalooga(c, yid, i, uus, kes) {
  const vana = i.rahakott_id;
  await c.query('UPDATE kj_inimesed SET rahakott_id=$1 WHERE id=$2', [uus, i.id]);
  if (!vana || vana === uus) return 0;
  const k1 = await c.query(`UPDATE kj_kulud SET maksja_rahakott_id=$1 WHERE maksja_inimene_id=$2 AND maksja_rahakott_id=$3 RETURNING id`, [uus, i.id, vana]);
  const k2 = await c.query(`UPDATE kj_osad SET rahakott_id=$1 WHERE inimene_id=$2 AND rahakott_id=$3 RETURNING kulu_id`, [uus, i.id, vana]);
  return new Set(k1.rows.map(x => x.id).concat(k2.rows.map(x => x.kulu_id))).size;
}
router.post('/admin/yritused/:id(\\d+)/leibkond', noudaAdmin, async (req, res) => {
  const yid = Number(req.params.id);
  const ids = [...new Set((Array.isArray(req.body.inimesed) ? req.body.inimesed : []).map(int).filter(Boolean))];
  if (ids.length < 2) return res.json({ ok: false, veateade: 'Vali vähemalt 2 inimest' });
  const r = await tehing(async (c) => {
    const y = (await c.query('SELECT olek FROM kj_yritused WHERE id=$1 FOR UPDATE', [yid])).rows[0];
    if (!y) return { ok: false, veateade: 'Üritust ei leitud' };
    if (y.olek !== 'avatud') return { ok: false, veateade: 'Leibkondi saab moodustada avatud üritusel — ava üritus uuesti' };
    const inim = (await c.query('SELECT id, nimi, rahakott_id FROM kj_inimesed WHERE yritus_id=$1 AND id = ANY($2::int[]) ORDER BY jarjekord, id', [yid, ids])).rows;
    if (inim.length !== ids.length) return { ok: false, veateade: 'Vale inimene' };
    const nimi = tekst(req.body.nimi, 80) || inim.map(i => i.nimi).join(' ja ');
    await c.query(`UPDATE kj_yritused SET reziim='segatud' WHERE id=$1`, [yid]);
    const uus = await uusRahakott(c, yid, nimi, 'leibkond', false);
    let kulusid = 0;
    for (const i of inim) kulusid += await tostaKoosAjalooga(c, yid, i, uus);
    await logi(c, yid, kesNimi(req), 'leibkond', `Leibkond „${nimi}“ moodustati: ${inim.map(i => i.nimi).join(', ')}. Nende maksed ja osad (${kulusid} kulu) arvestatakse nüüd koos — summad ei muutunud.`);
    return { ok: true, id: uus };
  });
  res.json(r);
});
router.post('/admin/rahakotid/:id(\\d+)/lahuta', noudaAdmin, async (req, res) => {
  const r = await tehing(async (c) => {
    const rk0 = (await c.query(`SELECT r.*, y.olek FROM kj_rahakotid r JOIN kj_yritused y ON y.id=r.yritus_id WHERE r.id=$1 FOR UPDATE OF y`, [Number(req.params.id)])).rows[0];
    if (!rk0 || rk0.tyyp !== 'leibkond') return { ok: false, veateade: 'Leibkonda ei leitud' };
    if (rk0.olek !== 'avatud') return { ok: false, veateade: 'Ava üritus enne uuesti' };
    const yhine = await c.query(`SELECT 1 FROM kj_osad o JOIN kj_kulud k ON k.id=o.kulu_id WHERE o.rahakott_id=$1 AND o.inimene_id IS NULL AND NOT k.tyhistatud LIMIT 1`, [rk0.id]);
    if (yhine.rowCount) return { ok: false, veateade: 'Leibkonnal on kulusid, mis on jagatud tervele leibkonnale (mitte inimestele) — neid ei saa liikmete vahel ära jagada. Muuda need kulud enne ära.' };
    const inim = (await c.query('SELECT id, nimi, rahakott_id FROM kj_inimesed WHERE rahakott_id=$1 ORDER BY jarjekord, id', [rk0.id])).rows;
    for (const i of inim) await tostaKoosAjalooga(c, rk0.yritus_id, i, await uusRahakott(c, rk0.yritus_id, i.nimi, 'isiklik'));
    await logi(c, rk0.yritus_id, kesNimi(req), 'leibkond', `Leibkond „${rk0.nimi}“ lahutati — ${inim.map(i => i.nimi).join(', ')} arvestatakse jälle eraldi`);
    return { ok: true };
  });
  res.json(r);
});
router.post('/admin/yritused/:id(\\d+)/anna-rahakotid', noudaAdmin, async (req, res) => {
  const yid = Number(req.params.id);
  const n = await tehing(async (c) => {
    const ilma = (await c.query('SELECT id, nimi FROM kj_inimesed WHERE yritus_id=$1 AND rahakott_id IS NULL ORDER BY jarjekord, id FOR UPDATE', [yid])).rows;
    for (const i of ilma) {
      const r = await uusRahakott(c, yid, i.nimi, 'isiklik');
      await c.query('UPDATE kj_inimesed SET rahakott_id=$1 WHERE id=$2', [r, i.id]);
      await c.query(`UPDATE kj_liitumised SET olek='tagasi', otsustas='admin andis oma rahakoti' WHERE inimene_id=$1 AND olek='ootel'`, [i.id]);
    }
    if (ilma.length) await logi(c, yid, kesNimi(req), 'rahakott', 'Oma rahakoti said: ' + ilma.map(i => i.nimi).join(', '));
    return ilma.length;
  });
  res.json({ ok: true, n });
});
router.post('/admin/yritused/:id(\\d+)/rahakotid', noudaAdmin, async (req, res) => {
  const yid = Number(req.params.id);
  const y = (await pool.query('SELECT reziim FROM kj_yritused WHERE id=$1', [yid])).rows[0];
  if (!y) return res.status(404).json({ ok: false });
  if (y.reziim !== 'segatud') return res.json({ ok: false, veateade: 'Ühiseid rahakotte saab luua ainult režiimis „Ühised ja eraldi rahakotid“' });
  const nimi = tekst(req.body.nimi, 80);
  if (!nimi) return res.json({ ok: false, veateade: 'Sisesta nimi' });
  const id = await tehing(c => uusRahakott(c, yid, nimi, 'leibkond', req.body.lubab_liitumist !== false));
  res.json({ ok: true, id });
});
// Rahakoti (leibkonna) pilt — näidatakse ringis nime kõrval kõikjal ürituse lehel
router.post('/admin/rahakotid/:id(\\d+)/pilt', noudaAdmin, upload.single('foto'), async (req, res) => {
  if (!req.file || !req.file.mimetype.startsWith('image/')) return res.json({ ok: false, veateade: 'Vali pilt' });
  if (!pilvOlemas()) return res.json({ ok: false, veateade: 'Pildihoidla (Cloudinary) pole seadistatud — pilti ei saa salvestada.' });
  const r0 = (await pool.query('SELECT id, yritus_id, nimi FROM kj_rahakotid WHERE id=$1', [Number(req.params.id)])).rows[0];
  if (!r0) return res.status(404).json({ ok: false, veateade: 'Rahakotti ei leitud' });
  const p = await laePilv(req.file, 'kulujagaja');
  await pool.query('UPDATE kj_rahakotid SET pilt_url=$1, pilt_public_id=$2 WHERE id=$3', [p.secure_url, p.public_id, r0.id]);
  res.json({ ok: true, url: p.secure_url });
});
router.delete('/admin/rahakotid/:id(\\d+)/pilt', noudaAdmin, async (req, res) => {
  await pool.query('UPDATE kj_rahakotid SET pilt_url=NULL, pilt_public_id=NULL WHERE id=$1', [Number(req.params.id)]);
  res.json({ ok: true });
});
router.put('/admin/rahakotid/:id(\\d+)', noudaAdmin, async (req, res) => {
  const nimi = tekst(req.body.nimi, 80);
  if (!nimi) return res.json({ ok: false, veateade: 'Sisesta nimi' });
  await pool.query('UPDATE kj_rahakotid SET nimi=$1, lubab_liitumist=$2 WHERE id=$3', [nimi, jah(req.body.lubab_liitumist), Number(req.params.id)]);
  res.json({ ok: true });
});
// Kutse loomine / uuesti loomine. Vana kutse ja kõik sellega avatud seansid lõpetatakse.
async function looKutse(c, yid, tyyp, inimeneId, rahakottId) {
  const vanad = await c.query(`UPDATE kj_kutsed SET aktiivne=false WHERE yritus_id=$1 AND tyyp=$2 AND aktiivne AND ${tyyp === 'isik' ? 'inimene_id' : 'rahakott_id'}=$3 RETURNING id`,
    [yid, tyyp, tyyp === 'isik' ? inimeneId : rahakottId]);
  const voti = uusVoti();
  const nimi = (await c.query(tyyp === 'isik' ? 'SELECT nimi FROM kj_inimesed WHERE id=$1' : 'SELECT nimi FROM kj_rahakotid WHERE id=$1', [tyyp === 'isik' ? inimeneId : rahakottId])).rows[0];
  const kood = uusKood(nimi && nimi.nimi);
  await c.query('INSERT INTO kj_kutsed (yritus_id, tyyp, inimene_id, rahakott_id, voti, kood) VALUES ($1,$2,$3,$4,$5,$6)', [yid, tyyp, inimeneId || null, rahakottId || null, voti, kood]);
  return { voti, kood, asendas: vanad.rowCount };
}
router.post('/admin/inimesed/:id(\\d+)/kutse', noudaAdmin, async (req, res) => {
  const i = (await pool.query('SELECT id, nimi, yritus_id FROM kj_inimesed WHERE id=$1', [Number(req.params.id)])).rows[0];
  if (!i) return res.status(404).json({ ok: false });
  const r = await tehing(async (c) => {
    const k = await looKutse(c, i.yritus_id, 'isik', i.id);
    await logi(c, i.yritus_id, kesNimi(req), 'kutse', k.asendas ? `${i.nimi}: uus kutselink (vana tühistati)` : `${i.nimi}: kutselink loodud`);
    return k;
  });
  res.json({ ok: true, voti: r.voti, kood: r.kood });
});
router.post('/admin/rahakotid/:id(\\d+)/kutse', noudaAdmin, async (req, res) => {
  const r0 = (await pool.query('SELECT id, nimi, yritus_id, tyyp FROM kj_rahakotid WHERE id=$1', [Number(req.params.id)])).rows[0];
  if (!r0) return res.status(404).json({ ok: false });
  if (r0.tyyp !== 'leibkond') return res.json({ ok: false, veateade: 'Pere kutselink on ainult ühisele rahakotile' });
  const r = await tehing(async (c) => {
    const k = await looKutse(c, r0.yritus_id, 'pere', null, r0.id);
    await logi(c, r0.yritus_id, kesNimi(req), 'kutse', `„${r0.nimi}“: pere kutselink ${k.asendas ? 'uuendatud' : 'loodud'}`);
    return k;
  });
  res.json({ ok: true, voti: r.voti, kood: r.kood });
});
router.delete('/admin/kutsed/:id(\\d+)', noudaAdmin, async (req, res) => {
  const r = await pool.query('UPDATE kj_kutsed SET aktiivne=false WHERE id=$1 RETURNING yritus_id', [Number(req.params.id)]);
  if (r.rowCount) await logi(pool, r.rows[0].yritus_id, kesNimi(req), 'kutse', 'Kutselink tühistati (selle kaudu avatud seadmed logiti välja)');
  res.json({ ok: !!r.rowCount });
});

// ══ OSALEJA JA ADMIN (ühe ürituse piires) ═════════════════════════════════
router.use(tuvasta);

router.get('/yritus', async (req, res) => {
  const v = await vaade(req.kj.yid, req.kj, req);
  if (!v) return res.status(404).json({ ok: false, veateade: 'Üritust ei leitud' });
  res.set('Cache-Control', 'no-store').json(v);
});

// Minu andmed: IBAN (näeb ainult see, kes peab mulle maksma), e-post teadete jaoks
// ── KES MIDA TOOB ─────────────────────────────────────────────────────────
async function laeLaud(yid, kj) {
  const a = (await pool.query(`SELECT l.id, l.nimi, l.markus, l.muu_tooja, l.lisaja_inimene_id, l.lisaja_admin, i.nimi AS lisaja_nimi FROM kj_laud l LEFT JOIN kj_inimesed i ON i.id=l.lisaja_inimene_id
    WHERE l.yritus_id=$1 AND NOT l.kustutatud ORDER BY l.jarjekord, l.id`, [yid])).rows;
  const t = (await pool.query(`SELECT t.asi_id, t.inimene_id, t.markus, i.nimi FROM kj_laud_toojad t JOIN kj_inimesed i ON i.id=t.inimene_id JOIN kj_laud l ON l.id=t.asi_id
    WHERE l.yritus_id=$1 ORDER BY t.id`, [yid])).rows;
  return a.map(x => {
    const toojad = t.filter(y => y.asi_id === x.id).map(y => ({ inimene_id: y.inimene_id, nimi: y.nimi, markus: y.markus }));
    if (x.muu_tooja) toojad.unshift({ inimene_id: null, nimi: x.muu_tooja, markus: '', muu: true });
    // Iga osaleja võib eemaldada asja, mis tema arvates ei sobi — kui keegi teine pole seda veel enda nimele võtnud.
    // Eemaldamine on ajaloos nähtav ja admin saab selle taastada.
    return { id: x.id, nimi: x.nimi, markus: x.markus, toojad, soovitas: x.lisaja_admin ? null : x.lisaja_nimi,
      saab_kustutada: kj.admin || (!!kj.inimene && !toojad.some(y => y.inimene_id !== kj.inimene.id)) };
  });
}
async function laeEemaldatud(yid) {
  return (await pool.query('SELECT id, nimi FROM kj_laud WHERE yritus_id=$1 AND kustutatud ORDER BY id DESC LIMIT 50', [yid])).rows;
}
router.post('/laud/:id(\\d+)/taasta', noudaAdmin, async (req, res) => {
  const r0 = await pool.query('UPDATE kj_laud SET kustutatud=false WHERE id=$1 AND yritus_id=$2 RETURNING nimi', [Number(req.params.id), req.kj.yid]);
  if (r0.rowCount) await logi(pool, req.kj.yid, req.kj.nimi, 'laud_eemaldus', `„Kes mida toob“ nimekirja taastati: ${r0.rows[0].nimi}`);
  res.json({ ok: !!r0.rowCount });
});
// Admin: eemaldatud asjade jäädav kustutamine (asi, selle toojad ja eemaldamise/taastamise ajalookirjed). Tagasi ei saa.
router.delete('/laud/eemaldatud', noudaAdmin, async (req, res) => {
  const id = int(req.query.id);
  const n = await tehing(async (c) => {
    const asjad = (await c.query(`SELECT id, nimi FROM kj_laud WHERE yritus_id=$1 AND kustutatud ${id ? 'AND id=$2' : ''}`, id ? [req.kj.yid, id] : [req.kj.yid])).rows;
    for (const a of asjad) {
      await c.query(`DELETE FROM kj_ajalugu WHERE yritus_id=$1 AND (tegevus='laud_eemaldus' OR tegevus='laud') AND tekst IN ($2, $3)`,
        [req.kj.yid, `„Kes mida toob“ nimekirjast eemaldati: ${a.nimi}`, `„Kes mida toob“ nimekirja taastati: ${a.nimi}`]);
      await c.query('DELETE FROM kj_laud WHERE id=$1', [a.id]);
    }
    return asjad.length;
  });
  res.json({ ok: true, n });
});
router.post('/laud', async (req, res) => {
  const kj = req.kj;
  const read = (Array.isArray(req.body.nimed) ? req.body.nimed : String(req.body.nimed || req.body.nimi || '').split('\n'))
    .map(x => tekst(x, 100)).filter(Boolean).slice(0, 60);
  if (!read.length) return res.json({ ok: false, veateade: 'Kirjuta, mida on vaja' });
  if (!kj.admin && read.length > 5) return res.json({ ok: false, veateade: 'Lisa korraga kuni 5 asja' });
  const markus = read.length === 1 ? tekst(req.body.markus, 200) : '';
  await tehing(async (c) => {
    let j = (await c.query('SELECT COALESCE(MAX(jarjekord),0) AS j FROM kj_laud WHERE yritus_id=$1', [kj.yid])).rows[0].j;
    for (const nimi of read) await c.query('INSERT INTO kj_laud (yritus_id, nimi, markus, lisaja_inimene_id, lisaja_admin, jarjekord) VALUES ($1,$2,$3,$4,$5,$6)',
      [kj.yid, nimi, markus, kj.inimene ? kj.inimene.id : null, kj.admin, ++j]);
    await logi(c, kj.yid, kj.nimi, 'laud', read.length > 5 ? `„Kes mida toob“ nimekirja lisati ${read.length} asja (${read.slice(0, 3).join(', ')} …)` : `„Kes mida toob“ nimekirja lisati: ${read.join(', ')}`);
  });
  res.json({ ok: true, n: read.length });
});
// Admin: tooja, kes pole ürituse osaleja (nt vanaema). Tühi tekst eemaldab.
router.put('/laud/:id(\\d+)/muu-tooja', noudaAdmin, async (req, res) => {
  const nimi = tekst(req.body.nimi, 60);
  const r0 = await pool.query('UPDATE kj_laud SET muu_tooja=$1 WHERE id=$2 AND yritus_id=$3 RETURNING nimi', [nimi, Number(req.params.id), req.kj.yid]);
  if (r0.rowCount) await logi(pool, req.kj.yid, req.kj.nimi, 'laud', nimi ? `${nimi} toob: ${r0.rows[0].nimi}` : `„${r0.rows[0].nimi}“: muu tooja eemaldati`);
  res.json({ ok: !!r0.rowCount });
});
// Nimetuse muutmine (nt „Seapraad“ -> „Hani“): admin või see, kes asja toob.
router.put('/laud/:id(\\d+)', async (req, res) => {
  const kj = req.kj, nimi = tekst(req.body.nimi, 100);
  if (!nimi) return res.json({ ok: false, veateade: 'Sisesta nimetus' });
  const a = (await pool.query('SELECT id, nimi, markus FROM kj_laud WHERE id=$1 AND yritus_id=$2 AND NOT kustutatud', [Number(req.params.id), kj.yid])).rows[0];
  if (!a) return res.json({ ok: false, veateade: 'Ei leitud' });
  if (!kj.admin) {
    const toob = kj.inimene && (await pool.query('SELECT 1 FROM kj_laud_toojad WHERE asi_id=$1 AND inimene_id=$2', [a.id, kj.inimene.id])).rowCount;
    if (!toob) return res.json({ ok: false, veateade: 'Nimetust saab muuta see, kes asja toob, või admin' });
  }
  const markus = req.body.markus === undefined ? a.markus : tekst(req.body.markus, 200);
  await pool.query('UPDATE kj_laud SET nimi=$1, markus=$2 WHERE id=$3', [nimi, markus, a.id]);
  if (nimi !== a.nimi) await logi(pool, kj.yid, kj.nimi, 'laud', `„Kes mida toob“: ${a.nimi} → ${nimi}`);
  res.json({ ok: true });
});
router.delete('/laud/:id(\\d+)', async (req, res) => {
  const kj = req.kj;
  const laud = await laeLaud(kj.yid, kj), a = laud.find(x => x.id === Number(req.params.id));
  if (!a) return res.json({ ok: false, veateade: 'Ei leitud' });
  if (!a.saab_kustutada) return res.json({ ok: false, veateade: 'Seda on keegi juba enda nimele võtnud — räägi temaga või korraldajaga' });
  await pool.query('UPDATE kj_laud SET kustutatud=true WHERE id=$1', [a.id]);
  await logi(pool, kj.yid, kj.nimi, 'laud_eemaldus', `„Kes mida toob“ nimekirjast eemaldati: ${a.nimi}`);
  res.json({ ok: true });
});
// "Mina toon" / "Ma ei too". Admin võib panna ka kellegi teise nime (inimene_id).
router.post('/laud/:id(\\d+)/toon', async (req, res) => {
  const kj = req.kj;
  const iid = kj.admin && int(req.body.inimene_id) ? int(req.body.inimene_id) : (kj.inimene && kj.inimene.id);
  if (!iid) return res.json({ ok: false, veateade: 'Vali ürituse seadetes, kes sa ise oled' });
  const a = (await pool.query('SELECT l.id, l.nimi, i.nimi AS kes FROM kj_laud l JOIN kj_inimesed i ON i.id=$3 AND i.yritus_id=l.yritus_id WHERE l.id=$1 AND l.yritus_id=$2 AND NOT l.kustutatud', [Number(req.params.id), kj.yid, iid])).rows[0];
  if (!a) return res.json({ ok: false, veateade: 'Ei leitud' });
  if (req.body.ei === true) {
    const d = await pool.query('DELETE FROM kj_laud_toojad WHERE asi_id=$1 AND inimene_id=$2', [a.id, iid]);
    if (d.rowCount) await logi(pool, kj.yid, kj.nimi, 'laud', `${a.kes} ei too enam: ${a.nimi}`);
  } else {
    const ins = await pool.query(`INSERT INTO kj_laud_toojad (asi_id, inimene_id, markus) VALUES ($1,$2,$3)
      ON CONFLICT (asi_id, inimene_id) DO UPDATE SET markus=EXCLUDED.markus RETURNING (xmax = 0) AS uus`, [a.id, iid, tekst(req.body.markus, 120)]);
    if (ins.rows[0].uus) await logi(pool, kj.yid, kj.nimi, 'laud', `${a.kes} toob: ${a.nimi}`);
  }
  res.json({ ok: true });
});

router.put('/mina', async (req, res) => {
  if (!req.kj.inimene) return res.json({ ok: false, veateade: 'Vali ürituse seadetes, kes sa ise oled' });
  const iban = puhasIban(req.body.iban);
  if (iban && !onIban(iban)) return res.json({ ok: false, veateade: 'IBAN ei tundu õige — kontrolli üle' });
  const email = tekst(req.body.email, 120);
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.json({ ok: false, veateade: 'E-posti aadress pole korrektne' });
  await pool.query('UPDATE kj_inimesed SET iban=$1, iban_saaja=$2, email=$3 WHERE id=$4', [iban, iban ? tekst(req.body.iban_saaja, 80) : '', email, req.kj.inimene.id]);
  res.json({ ok: true });
});

// Ootel kinnituste otsustamine: admin kõiki, pereliige oma rahakoti omi.
router.post('/ootel/:tyyp(liitumine|seanss)/:id(\\d+)', async (req, res) => {
  const kj = req.kj, id = Number(req.params.id), luba = jah(req.body.luba);
  const r = await tehing(async (c) => {
    if (req.params.tyyp === 'liitumine') {
      const l = (await c.query(`SELECT l.*, i.nimi, r.nimi AS rk_nimi FROM kj_liitumised l JOIN kj_inimesed i ON i.id=l.inimene_id JOIN kj_rahakotid r ON r.id=l.rahakott_id
        WHERE l.id=$1 AND l.yritus_id=$2 AND l.olek='ootel' FOR UPDATE OF l`, [id, kj.yid])).rows[0];
      if (!l) return { ok: false, veateade: 'Taotlust ei leitud või see on juba otsustatud' };
      if (!kj.admin && !(kj.inimene && kj.inimene.rahakott_id === l.rahakott_id)) return { ok: false, veateade: 'Seda saab kinnitada ainult selle rahakoti liige või admin' };
      await c.query(`UPDATE kj_liitumised SET olek=$1, otsustas=$2 WHERE id=$3`, [luba ? 'kinnitatud' : 'tagasi', kj.nimi, id]);
      if (luba) await c.query('UPDATE kj_inimesed SET rahakott_id=$1 WHERE id=$2 AND rahakott_id IS NULL', [l.rahakott_id, l.inimene_id]);
      await logi(c, kj.yid, kj.nimi, 'liitumine', `${l.nimi} liitumine rahakotiga „${l.rk_nimi}“ ${luba ? 'kinnitati' : 'lükati tagasi'}`);
      return { ok: true };
    }
    const s = (await c.query(`SELECT s.*, i.nimi, i.rahakott_id FROM kj_seansid s JOIN kj_inimesed i ON i.id=s.inimene_id
      WHERE s.id=$1 AND s.yritus_id=$2 AND NOT s.kinnitatud AND NOT s.tagasi_lykatud FOR UPDATE OF s`, [id, kj.yid])).rows[0];
    if (!s) return { ok: false, veateade: 'Taotlust ei leitud või see on juba otsustatud' };
    if (!kj.admin && !(kj.inimene && kj.inimene.rahakott_id === s.rahakott_id)) return { ok: false, veateade: 'Seda saab kinnitada ainult pereliige või admin' };
    if (!kj.admin && kj.inimene.id === s.inimene_id) return { ok: false, veateade: 'Oma taotlust ei saa ise kinnitada' };
    await c.query(luba ? 'UPDATE kj_seansid SET kinnitatud=true WHERE id=$1' : 'UPDATE kj_seansid SET tagasi_lykatud=true WHERE id=$1', [id]);
    await logi(c, kj.yid, kj.nimi, 'pere_kinnitus', `${s.nimi} pere lingi kaudu ${luba ? 'kinnitati' : 'lükati tagasi'}`);
    return { ok: true };
  });
  res.json(r);
});

// ── KULUD ─────────────────────────────────────────────────────────────────
// Kontrollib sisendi, leiab rahakotid ja arvutab lõpliku jaotuse. Tagastab { viga } või { andmed, osad }.
async function kuluVorm(c, kj, b, olemasolev) {
  const nimetus = tekst(b.nimetus, 120);
  if (!nimetus) return { viga: 'Sisesta nimetus' };
  const summa = Number.isInteger(b.summa) ? b.summa : KJ.sentideks(b.summa);
  if (summa == null || summa <= 0) return { viga: 'Sisesta summa (nt 12,50)' };
  if (summa > 10000000) return { viga: 'Summa on liiga suur' };
  const kuupaev = onKp(b.kuupaev) ? b.kuupaev : new Date().toISOString().slice(0, 10);
  const inim = (await c.query('SELECT id, nimi, rahakott_id, lahkunud FROM kj_inimesed WHERE yritus_id=$1', [kj.yid])).rows;
  const rk = (await c.query('SELECT id, nimi, tyyp FROM kj_rahakotid WHERE yritus_id=$1 ORDER BY jarjekord, id', [kj.yid])).rows;
  const maksja = inim.find(i => i.id === int(b.maksja_inimene_id));
  if (!maksja) return { viga: 'Vali, kes maksis' };
  // Maksja rahakott: uuel kulul maksja praegune rahakott; muutmisel jääb salvestatu (kui maksja ei muutu).
  let maksjaRk = maksja.rahakott_id;
  if (olemasolev && olemasolev.maksja_inimene_id === maksja.id) maksjaRk = olemasolev.maksja_rahakott_id;
  if (!maksjaRk) return { viga: `${maksja.nimi} pole veel rahakotti valinud` };
  const viis = VIISID[b.viis] ? b.viis : null;
  if (!viis) return { viga: 'Vali, kuidas jagada' };
  const rkOlemas = id => rk.some(r => r.id === id);
  const sisse = Array.isArray(b.osalised) ? b.osalised : [];
  let osalised;
  if (viis === 'koik_rahakotid') {
    // Uuel kulul: kõik praegused rahakotid (millel on liikmeid). Muutmisel: salvestamise hetke rahakotid jäävad.
    // Muutmisel jäävad salvestamise hetke rahakotid — kui kasutaja just ei vali uuesti „kõigi praeguste vahel“.
    if (olemasolev && olemasolev.viis === 'koik_rahakotid' && !jah(b.uuesti_koik)) osalised = olemasolev.osad.map(o => ({ rahakott_id: o.rahakott_id }));
    else {
      const liikmetega = new Set(inim.filter(i => !i.lahkunud).map(i => i.rahakott_id).filter(Boolean));   // kes ei tulnud, jääb välja
      osalised = rk.filter(r => liikmetega.has(r.id)).map(r => ({ rahakott_id: r.id }));
      const naeb = sisse.map(o => int(o.rahakott_id)).filter(Boolean).sort().join(',');
      if (naeb && naeb !== osalised.map(o => o.rahakott_id).sort().join(',')) return { viga: 'Rahakottide nimekiri muutus vahepeal — kontrolli jaotust uuesti', muutus: true };
    }
  } else if (viis === 'rahakotid') {
    osalised = sisse.map(o => ({ rahakott_id: int(o.rahakott_id) }));
    if (osalised.some(o => !rkOlemas(o.rahakott_id))) return { viga: 'Vale rahakott' };
  } else if (viis === 'inimesed') {
    osalised = [];
    for (const o of sisse) {
      const i = inim.find(x => x.id === int(o.inimene_id));
      if (!i) return { viga: 'Vale inimene' };
      // Muutmisel jääb inimese osa salvestamise hetke rahakotti
      const vana = olemasolev && olemasolev.osad.find(x => x.inimene_id === i.id);
      const r = vana ? vana.rahakott_id : i.rahakott_id;
      if (!r) return { viga: `${i.nimi} pole veel rahakotti valinud` };
      osalised.push({ inimene_id: i.id, rahakott_id: r });
    }
  } else {
    osalised = [];
    for (const o of sisse) {
      let r = int(o.rahakott_id), iid = null;
      if (o.inimene_id) {
        const i = inim.find(x => x.id === int(o.inimene_id));
        if (!i) return { viga: 'Vale inimene' };
        const vana = olemasolev && olemasolev.osad.find(x => x.inimene_id === i.id);
        r = vana ? vana.rahakott_id : i.rahakott_id; iid = i.id;
        if (!r) return { viga: `${i.nimi} pole veel rahakotti valinud` };
      }
      if (!rkOlemas(r)) return { viga: 'Vale rahakott' };
      const x = { rahakott_id: r, inimene_id: iid };
      if (viis === 'protsendid') x.protsent = Number.isInteger(o.protsent) ? o.protsent : KJ.protsendiks(o.protsent);
      else x.summa = Number.isInteger(o.summa) ? o.summa : KJ.sentideks(o.summa == null || o.summa === '' ? '0' : o.summa);
      osalised.push(x);
    }
  }
  const j = KJ.arvutaJaotus({ summa, viis, osalised });
  if (!j.ok) return { viga: j.viga };
  // Isikliku rahakoti osa märgitakse ka inimesega — siis saab admin hiljem inimesi leibkondadeks kokku panna
  // nii, et tema varasemad osad liiguvad kaasa (vt leibkonnaks()).
  j.osad.forEach(o => {
    if (o.inimene_id) return;
    const r0 = rk.find(x => x.id === o.rahakott_id), liikmed = inim.filter(i => i.rahakott_id === o.rahakott_id);
    if (r0 && r0.tyyp === 'isiklik' && liikmed.length === 1) o.inimene_id = liikmed[0].id;
  });
  return {
    andmed: { nimetus, summa, kuupaev, maksja_inimene_id: maksja.id, maksja_rahakott_id: maksjaRk, viis, kaupmees: tekst(b.kaupmees, 80),
      kategooria: KJ.KATEGOORIAD.some(x => x.id === b.kategooria) ? b.kategooria : null },
    osad: j.osad.map((o, i) => Object.assign(o, { protsent: viis === 'protsendid' ? osalised[i].protsent : null })),
    nimed: { maksja: maksja.nimi, rk: Object.fromEntries(rk.map(r => [r.id, r.nimi])) }
  };
}
async function onAvatud(c, yid, lukk) {
  const y = (await c.query(`SELECT olek FROM kj_yritused WHERE id=$1 ${lukk ? 'FOR UPDATE' : ''}`, [yid])).rows[0];
  return y && y.olek === 'avatud';
}
// Võimalikud duplikaadid: sama tšekifail või sama summa + kuupäev.
async function sarnased(c, yid, summa, kuupaev, rasi, valjaArvatud) {
  const r = await c.query(`SELECT k.id, k.nimetus, k.summa, to_char(k.kuupaev,'YYYY-MM-DD') AS kuupaev, i.nimi AS maksja, (k.tsekk_rasi = $4) AS sama_tsekk
    FROM kj_kulud k JOIN kj_inimesed i ON i.id=k.maksja_inimene_id
    WHERE k.yritus_id=$1 AND NOT k.tyhistatud AND k.id <> $5 AND ((k.summa=$2 AND k.kuupaev=$3) OR ($4::text IS NOT NULL AND k.tsekk_rasi=$4))
    ORDER BY k.id DESC LIMIT 3`, [yid, summa, kuupaev, rasi || null, valjaArvatud || 0]);
  return r.rows;
}
// Tšeki tooteread vormist: [{nimetus, summa (sentides), valitud}]. undefined = ära muuda, [] = eemalda.
// Kui mõni rida on märgitud, peab kulu summa võrduma märgitud ridade summaga.
function tsekiRead(b, summa) {
  if (b.tsekiread === undefined) return { read: undefined };
  if (b.tsekiread === null || !Array.isArray(b.tsekiread)) return { read: [] };
  const read = b.tsekiread.slice(0, 150).map(x => ({ nimetus: tekst(x && x.nimetus, 120), summa: Number.isInteger(x && x.summa) ? x.summa : KJ.sentideks(String(x && x.summa)), valitud: !!(x && x.valitud) }))
    .filter(x => x.nimetus && Number.isInteger(x.summa) && Math.abs(x.summa) < 10000000);
  const valitud = read.filter(x => x.valitud);
  if (valitud.length) {
    const kokku = valitud.reduce((a, x) => a + x.summa, 0);
    if (kokku !== summa) return { viga: `Summa (${eurT(summa)}) ei klapi märgitud toodetega (${eurT(kokku)}) — kontrolli tooteid uuesti` };
  }
  return { read };
}
async function salvestaTsekiRead(c, kuluId, read) {
  if (read === undefined) return;
  await c.query('DELETE FROM kj_tsekiread WHERE kulu_id=$1', [kuluId]);
  let jrk = 0;
  for (const x of read) await c.query('INSERT INTO kj_tsekiread (kulu_id, jrk, nimetus, summa, valitud) VALUES ($1,$2,$3,$4,$5)', [kuluId, ++jrk, x.nimetus, x.summa, x.valitud]);
}
function loeAndmed(req) {
  if (req.body && typeof req.body.andmed === 'string') { try { return JSON.parse(req.body.andmed); } catch (e) { return {}; } }
  return req.body || {};
}
function kuluKirjeldus(a, nimed, osad) {
  return `${a.nimetus} ${eurT(a.summa)} — maksis ${nimed.maksja} (${nimed.rk[a.maksja_rahakott_id]}); jaotus: ` +
    Object.entries(osad.reduce((a, o) => { a[o.rahakott_id] = (a[o.rahakott_id] || 0) + o.summa; return a; }, {}))
      .map(([id, summa]) => `${nimed.rk[id]} ${eurT(summa)}`).join(', ');
}

router.post('/kulud', upload.single('tsekk'), async (req, res) => {
  const kj = req.kj, b = loeAndmed(req);
  if (!onKid(b.kid)) return res.json({ ok: false, veateade: 'Vigane päring — laadi leht uuesti' });
  // Topeltklikk / kordus: sama kid on juba salvestatud -> vastame sama tulemusega, teist kirjet ei teki.
  const juba = await pool.query('SELECT id FROM kj_kulud WHERE kid=$1 AND yritus_id=$2', [b.kid, kj.yid]);
  if (juba.rowCount) return res.json({ ok: true, id: juba.rows[0].id, korduv: true });
  if (!kj.admin && !kj.inimene.rahakott_id && int(b.maksja_inimene_id) === kj.inimene.id) return res.json({ ok: false, veateade: 'Sinu rahakott pole veel kinnitatud' });
  if (!kj.admin && !kj.inimene) return res.json({ ok: false });
  const rasi = req.file ? crypto.createHash('sha256').update(req.file.buffer).digest('hex') : (/^[a-f0-9]{64}$/.test(b.tsekk_rasi || '') ? b.tsekk_rasi : null);

  const r = await tehing(async (c) => {
    if (!(await onAvatud(c, kj.yid, true))) return { ok: false, veateade: 'Üritus on lõpetatud — kulusid ei saa enam lisada' };
    // Samaaegne kordus ootas ürituse lukku — kui sama kid jõudis vahepeal salvestuda, on see sama kulu, mitte duplikaat.
    const vahepeal = await c.query('SELECT id FROM kj_kulud WHERE kid=$1', [b.kid]);
    if (vahepeal.rowCount) return { ok: true, korduv: true, id: vahepeal.rows[0].id };
    const v = await kuluVorm(c, kj, b);
    if (v.viga) return { ok: false, veateade: v.viga, muutus: v.muutus };
    if (!jah(b.kinnita_duplikaat)) {
      const s = await sarnased(c, kj.yid, v.andmed.summa, v.andmed.kuupaev, rasi);
      if (s.length) return { ok: false, duplikaat: true, sarnased: s };
    }
    const a = v.andmed;
    const tr = tsekiRead(b, a.summa);
    if (tr.viga) return { ok: false, veateade: tr.viga };
    const ins = await c.query(`INSERT INTO kj_kulud (kid, yritus_id, nimetus, summa, kuupaev, maksja_inimene_id, maksja_rahakott_id, lisaja_inimene_id, lisaja_admin, viis, kaupmees, tsekk_rasi, kategooria)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (kid) DO NOTHING RETURNING id`,
      [b.kid, kj.yid, a.nimetus, a.summa, a.kuupaev, a.maksja_inimene_id, a.maksja_rahakott_id, kj.inimene ? kj.inimene.id : null, kj.admin, a.viis, a.kaupmees, rasi, a.kategooria]);
    if (!ins.rowCount) return { ok: true, korduv: true, id: (await c.query('SELECT id FROM kj_kulud WHERE kid=$1', [b.kid])).rows[0].id };
    const id = ins.rows[0].id;
    for (const o of v.osad) await c.query('INSERT INTO kj_osad (kulu_id, rahakott_id, inimene_id, summa, protsent) VALUES ($1,$2,$3,$4,$5)', [id, o.rahakott_id, o.inimene_id, o.summa, o.protsent]);
    await salvestaTsekiRead(c, id, tr.read);
    await logi(c, kj.yid, kj.nimi, 'kulu_lisatud', 'Lisas: ' + kuluKirjeldus(a, v.nimed, v.osad), { andmed: a, osad: v.osad }, id);
    return { ok: true, id };
  });
  if (!r.ok || r.korduv || !req.file) return res.json(r);
  // Tšekipilt pärast salvestamist — kui pildi üleslaadimine ebaõnnestub, jääb kulu ikkagi alles.
  if (!pilvOlemas()) return res.json(Object.assign(r, { hoiatus: 'Kulu salvestati, aga tšekipilti ei saanud hoiustada (pildihoidla pole seadistatud).' }));
  try {
    const p = await laePilv(req.file, 'kulujagaja-tsekid');
    await pool.query('UPDATE kj_kulud SET tsekk_url=$1, tsekk_public_id=$2 WHERE id=$3', [p.secure_url, p.public_id, r.id]);
    res.json(r);
  } catch (e) {
    console.error('Kulujagaja: tšeki üleslaadimine:', e.message);
    res.json(Object.assign(r, { hoiatus: 'Kulu salvestati, aga tšekipilti ei õnnestunud üles laadida.' }));
  }
});

// Tšekipilt eraldi päringuga PÄRAST kulu salvestamist: aeglase mobiilse ühenduse korral ei jää kulu pildi taha ootama.
router.post('/kulud/:id(\\d+)/tsekk', upload.single('tsekk'), async (req, res) => {
  const kj = req.kj;
  if (!req.file) return res.json({ ok: false, veateade: 'Pilti ei leitud' });
  const k = (await pool.query('SELECT id, lisaja_inimene_id, tsekk_public_id FROM kj_kulud WHERE id=$1 AND yritus_id=$2', [Number(req.params.id), kj.yid])).rows[0];
  if (!k) return res.status(404).json({ ok: false, veateade: 'Kulu ei leitud' });
  if (!kj.admin && !(kj.inimene && k.lisaja_inimene_id === kj.inimene.id)) return res.json({ ok: false, veateade: 'Tšeki saab lisada ainult kulu lisaja' });
  const rasi = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  await pool.query('UPDATE kj_kulud SET tsekk_rasi=$1 WHERE id=$2', [rasi, k.id]);
  if (!pilvOlemas()) return res.json({ ok: false, veateade: 'Pildihoidla pole seadistatud — tšekipilti ei saanud hoiustada.' });
  try {
    const p = await laePilv(req.file, 'kulujagaja-tsekid');
    await pool.query('UPDATE kj_kulud SET tsekk_url=$1, tsekk_public_id=$2 WHERE id=$3', [p.secure_url, p.public_id, k.id]);
    await logi(pool, kj.yid, kj.nimi, 'tsekk', 'Lisas tšekipildi', null, k.id);
    res.json({ ok: true });
  } catch (e) {
    console.error('Kulujagaja: tšeki üleslaadimine:', e.message);
    res.json({ ok: false, veateade: 'Tšekipilti ei õnnestunud üles laadida — proovi kulu juurest uuesti.' });
  }
});

async function kuluMuutmiseks(c, kj, id) {
  const k = (await c.query(`SELECT *, to_char(kuupaev,'YYYY-MM-DD') AS kp FROM kj_kulud WHERE id=$1 AND yritus_id=$2 FOR UPDATE`, [id, kj.yid])).rows[0];
  if (!k) return { viga: 'Kulu ei leitud' };
  if (k.tyhistatud) return { viga: 'Kulu on tühistatud' };
  if (!kj.admin && !(kj.inimene && k.lisaja_inimene_id === kj.inimene.id)) return { viga: 'Saad muuta ainult enda lisatud kulusid' };
  if (!(await onAvatud(c, kj.yid, true))) return { viga: 'Üritus on lõpetatud — muutmiseks peab admin selle uuesti avama' };
  k.osad = (await c.query('SELECT rahakott_id, inimene_id, summa, protsent FROM kj_osad WHERE kulu_id=$1 ORDER BY id', [id])).rows;
  return { k };
}
router.put('/kulud/:id(\\d+)', async (req, res) => {
  const kj = req.kj, b = req.body || {};
  const r = await tehing(async (c) => {
    const m = await kuluMuutmiseks(c, kj, Number(req.params.id));
    if (m.viga) return { ok: false, veateade: m.viga };
    const v = await kuluVorm(c, kj, b, m.k);
    if (v.viga) return { ok: false, veateade: v.viga };
    const a = v.andmed;
    const tr = tsekiRead(b, a.summa);
    if (tr.viga) return { ok: false, veateade: tr.viga };
    // Summa muutus käsitsi, aga tooteid ei saadetud: vanad märgitud read ei klapi enam -> märge maha (read jäävad lisajale alles)
    if (tr.read === undefined && a.summa !== m.k.summa) await c.query('UPDATE kj_tsekiread SET valitud=false WHERE kulu_id=$1', [m.k.id]);
    if (!jah(b.kinnita_duplikaat) && (a.summa !== m.k.summa || a.kuupaev !== m.k.kp)) {
      const s = await sarnased(c, kj.yid, a.summa, a.kuupaev, null, m.k.id);
      if (s.length) return { ok: false, duplikaat: true, sarnased: s };
    }
    await c.query(`UPDATE kj_kulud SET nimetus=$1, summa=$2, kuupaev=$3, maksja_inimene_id=$4, maksja_rahakott_id=$5, viis=$6, kaupmees=$7, kategooria=$8, muudetud=NOW() WHERE id=$9`,
      [a.nimetus, a.summa, a.kuupaev, a.maksja_inimene_id, a.maksja_rahakott_id, a.viis, a.kaupmees, a.kategooria, m.k.id]);
    await c.query('DELETE FROM kj_osad WHERE kulu_id=$1', [m.k.id]);
    for (const o of v.osad) await c.query('INSERT INTO kj_osad (kulu_id, rahakott_id, inimene_id, summa, protsent) VALUES ($1,$2,$3,$4,$5)', [m.k.id, o.rahakott_id, o.inimene_id, o.summa, o.protsent]);
    await salvestaTsekiRead(c, m.k.id, tr.read);
    await logi(c, kj.yid, kj.nimi, 'kulu_muudetud', 'Muutis: ' + kuluKirjeldus(a, v.nimed, v.osad) + ` (enne ${eurT(m.k.summa)})`,
      { enne: { nimetus: m.k.nimetus, summa: m.k.summa, maksja_inimene_id: m.k.maksja_inimene_id, viis: m.k.viis, osad: m.k.osad }, parast: { andmed: a, osad: v.osad } }, m.k.id);
    return { ok: true };
  });
  res.json(r);
});
router.put('/kulud/:id(\\d+)/kategooria', async (req, res) => {
  const kj = req.kj, kat = req.body && req.body.kategooria;
  if (kat !== null && !KJ.KATEGOORIAD.some(x => x.id === kat)) return res.json({ ok: false, veateade: 'Vale kategooria' });
  const k = (await pool.query('SELECT id, nimetus, lisaja_inimene_id FROM kj_kulud WHERE id=$1 AND yritus_id=$2 AND NOT tyhistatud', [Number(req.params.id), kj.yid])).rows[0];
  if (!k) return res.json({ ok: false, veateade: 'Kulu ei leitud' });
  if (!kj.admin && !(kj.inimene && k.lisaja_inimene_id === kj.inimene.id)) return res.json({ ok: false, veateade: 'Kategooriat saab muuta lisaja või admin' });
  await pool.query('UPDATE kj_kulud SET kategooria=$1 WHERE id=$2', [kat, k.id]);
  await logi(pool, kj.yid, kj.nimi, 'kategooria', `„${k.nimetus}“ kategooria: ${kat ? KJ.kategooria(kat).nimi : 'automaatne'}`, null, k.id);
  res.json({ ok: true });
});
// Admin: tühistatud kulu jäädav kustutamine (koos osade ja selle kulu ajalooga). Aktiivset kulu kustutada ei saa.
router.delete('/kulud/:id(\\d+)', noudaAdmin, async (req, res) => {
  const r0 = await tehing(async (c) => {
    const k = (await c.query('SELECT id, tyhistatud FROM kj_kulud WHERE id=$1 AND yritus_id=$2 FOR UPDATE', [Number(req.params.id), req.kj.yid])).rows[0];
    if (!k) return { ok: false, veateade: 'Kulu ei leitud' };
    if (!k.tyhistatud) return { ok: false, veateade: 'Jäädavalt saab kustutada ainult tühistatud kulu — tühista see enne' };
    await c.query('DELETE FROM kj_ajalugu WHERE yritus_id=$1 AND kulu_id=$2', [req.kj.yid, k.id]);
    await c.query('DELETE FROM kj_kulud WHERE id=$1', [k.id]);   // osad kustuvad kaasa (ON DELETE CASCADE)
    return { ok: true };
  });
  res.json(r0);
});
router.post('/kulud/:id(\\d+)/tyhista', async (req, res) => {
  const kj = req.kj;
  const r = await tehing(async (c) => {
    const m = await kuluMuutmiseks(c, kj, Number(req.params.id));
    if (m.viga) return { ok: false, veateade: m.viga };
    await c.query('UPDATE kj_kulud SET tyhistatud=true, muudetud=NOW() WHERE id=$1', [m.k.id]);
    await logi(c, kj.yid, kj.nimi, 'kulu_tyhistatud', `Tühistas: ${m.k.nimetus} ${eurT(m.k.summa)}` + (tekst(req.body.pohjus, 200) ? ` — ${tekst(req.body.pohjus, 200)}` : ''), { osad: m.k.osad }, m.k.id);
    return { ok: true };
  });
  res.json(r);
});

// ── TŠEKI LUGEMINE (olemasolev AI-lugeja) ─────────────────────────────────
const JUHIS = `Loe sellelt tšekilt või arvelt andmed ja vasta AINULT JSON-objektiga, ilma muu tekstita:
{"kaupmees": "<poe või ettevõtte nimi, lühidalt, nt Rimi, Selver, Bolt>", "kuupaev": "<AAAA-KK-PP>", "kokku": <lõppsumma koos käibemaksuga, number>,
 "read": [{"nimetus": "<toote nimi nagu tšekil, lühidalt>", "summa": <selle rea lõpphind eurodes, number>}]}
- "kokku" on summa, mis tegelikult maksti ("Kokku", "Tasuda", "Maksta", "Summa"). Allahindlus, sularaha ega tagasiraha ei ole lõppsumma.
- "read": iga ostetud toode eraldi reana, tšekil olevas järjekorras. "summa" on rea lõpphind (kogus × hind), mitte ühiku hind.
  Kui toote all on allahindlus või soodustus (nt "Allahindlus -0,50", "Säästukaart"), lahuta see SELLE toote summast ja ära tee sellest eraldi rida.
  Pandi (taara) võid jätta eraldi reaks nimega "Pant". Kokkuvõtte read (Kokku, KM, Makstud, Kaart, Tagasi) ei ole tooted.
- ÄRA ARVUTA lõppsummat. Kirjuta numbrid tšekilt maha, märk-märgilt.
- Kui midagi ei leia: tekst tühjaks, kokku 0, read [].`;
router.post('/loe', aiFailid(upload), async (req, res) => {
  const kj = req.kj;
  if (!req.file) return res.json({ ok: false, veateade: 'Pilti ei leitud — sisesta summa käsitsi.' });
  const rasi = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  const sama = await pool.query(`SELECT k.nimetus, k.summa, to_char(k.kuupaev,'YYYY-MM-DD') AS kuupaev FROM kj_kulud k WHERE k.yritus_id=$1 AND NOT k.tyhistatud AND k.tsekk_rasi=$2 LIMIT 1`, [kj.yid, rasi]);
  const n = await pool.query(`SELECT COUNT(*)::int AS n FROM kj_ai_logi WHERE yritus_id=$1 AND aeg > NOW() - INTERVAL '24 hours'`, [kj.yid]);
  const yld = { rasi, sama_tsekk: sama.rows[0] || null };
  if (n.rows[0].n >= AI_PIIR_PAEVAS) return res.json(Object.assign(yld, { ok: false, veateade: 'Tänane tšekilugemise piir on täis — sisesta summa käsitsi.' }));
  await pool.query('INSERT INTO kj_ai_logi (yritus_id) VALUES ($1)', [kj.yid]);
  let v;
  try { v = await loeDokument(req, JUHIS, { maxTokens: 5000 }); }
  catch (e) { v = { ok: false, veateade: 'Tšeki lugemine ebaõnnestus — sisesta summa käsitsi.' }; }
  if (!v.ok) return res.json(Object.assign(yld, { ok: false, veateade: v.veateade || 'Tšeki lugemine ebaõnnestus — sisesta summa käsitsi.' }));
  const x = v.valjad || {};
  const summa = KJ.sentideks(Math.round(arv(x.kokku) * 100) / 100);
  let kp = puhasKuupaev(x.kuupaev);
  if (kp && Math.abs(new Date(kp) - Date.now()) > 400 * 864e5) kp = '';
  const toorRead = Array.isArray(x.read) ? x.read : Array.isArray(x.tooted) ? x.tooted : [];
  const read = toorRead.slice(0, 150)
    .map(t => ({ nimetus: tekst(t && (t.nimetus || t.nimi || t.toode || t.name), 120),
      summa: KJ.sentideks(Math.round(arv(t && (t.summa != null ? t.summa : t.hind != null ? t.hind : t.price)) * 100) / 100) }))
    .filter(t => t.nimetus && Number.isInteger(t.summa) && t.summa !== 0);
  const readKokku = read.reduce((a, t) => a + t.summa, 0);
  console.log(`Kulujagaja tšekk: pilte ${(req.aiPildid || []).length || 1}, ridu ${read.length}, ridade summa ${readKokku}, kokku ${summa}`);
  res.json(Object.assign(yld, { ok: true, kaupmees: tekst(x.kaupmees, 80), kuupaev: kp, summa: summa > 0 ? summa : null,
    read, read_klapib: !!(read.length && summa > 0 && readKokku === summa) }));
});

// ── LÕPETAMINE ────────────────────────────────────────────────────────────
// Rahakoti juhised plaanis (võrdlemiseks: kas juhis muutus võrreldes eelmise versiooniga)
function juhised(read, rkId) {
  return read.filter(r => r.kellelt === rkId || r.kellele === rkId).map(r => `${r.kellelt}>${r.kellele}:${r.summa}`).sort().join('|');
}
function teateTekst(y, rk, read, rkNimi, liikmeid, link, versioon) {
  const meie = liikmeid > 1;
  const minu = read.filter(r => r.kellelt === rk.id || r.kellele === rk.id);
  const pea = `${y.nimi}: ${versioon > 1 ? 'lõpparvestus uuenes' : 'lõpparvestus on valmis'}`;
  let t = `${y.nimi} on lõpetatud${versioon > 1 ? ' (uuendatud arvestus, versioon ' + versioon + ')' : ''}.\n\n`;
  t += meie ? `Teie ühine rahakott „${rk.nimi}“:\n` : 'Sinu rahakott:\n';
  if (!minu.length) t += (meie ? 'Te olete' : 'Sa oled') + ' tasakaalus — keegi ei pea kellelegi maksma.\n';
  minu.forEach(r => {
    if (r.kellelt === rk.id) t += `• ${meie ? 'Maksate' : 'Maksad'} ${rkNimi(r.kellele)}: ${eurT(r.summa)}${meie ? ' (üks makse kogu rahakoti eest, mitte kummagi eraldi võlg)' : ''}\n  Makseselgitus: ${y.nimi} – ${rk.nimi} → ${rkNimi(r.kellele)}\n`;
    else t += `• ${meie ? 'Saate' : 'Saad'} tagasi ${rkNimi(r.kellelt)} käest: ${eurT(r.summa)}${meie ? ' (üks makse kogu rahakotile)' : ''}\n`;
  });
  t += `\nVaata detaile ja märgi makse tehtuks: ${link || '(küsi korraldajalt oma link)'}`;
  return { pea, t };
}
async function lopetamiseEelvaade(yid) {
  const t = await laeToorandmed(yid);
  const seis = arvutaSeis(t);
  const nm = id => (t.rahakotid.find(r => r.id === id) || {}).nimi;
  return { t, seis, read: seis.eelvaadePlaan.map(r => Object.assign({}, r, { kellelt_nimi: nm(r.kellelt), kellele_nimi: nm(r.kellele) })), sorm: sorm(t) };
}
router.get('/lopeta/eelvaade', noudaAdmin, async (req, res) => {
  const e = await lopetamiseEelvaade(req.kj.yid);
  const ootel = e.t.maksed.filter(m => m.olek === 'kandsin').length;
  const ilmaRk = e.t.inimesed.filter(i => !i.rahakott_id).map(i => i.nimi);
  res.json({ ok: true, read: e.read, sorm: e.sorm, kogukulu: e.seis.kogukulu, ootel_makseid: ootel, ilma_rahakotita: ilmaRk,
    saldod: e.t.rahakotid.map(r => ({ id: r.id, nimi: r.nimi, saldo: e.seis.saldod[r.id].saldo })) });
});
router.post('/lopeta', noudaAdmin, async (req, res) => {
  const kj = req.kj, base = avalikUrl(req);
  const r = await tehing(async (c) => {
    const y = (await c.query('SELECT * FROM kj_yritused WHERE id=$1 FOR UPDATE', [kj.yid])).rows[0];
    if (y.olek !== 'avatud') return { ok: true, juba: true };   // topeltklikk / kordus: midagi uut ei teki
    const t = await laeToorandmed(kj.yid, c);
    if (sorm(t) !== String(req.body.sorm || '')) return { ok: false, muutus: true, veateade: 'Andmed muutusid pärast eelvaadet — vaata eelvaade uuesti üle.' };
    if (t.maksed.some(m => m.olek === 'kandsin')) return { ok: false, veateade: 'Enne lõpetamist kinnita või tühista ootel ülekanded.' };
    const seis = arvutaSeis(t);
    const eel = t.plaanid[t.plaanid.length - 1];
    const versioon = (eel ? eel.versioon : 0) + 1;
    const saldod = Object.fromEntries(Object.entries(seis.saldod).map(([id, s]) => [id, s.saldo]));
    const p = (await c.query('INSERT INTO kj_plaanid (yritus_id, versioon, read, saldod) VALUES ($1,$2,$3,$4) RETURNING id',
      [kj.yid, versioon, JSON.stringify(seis.eelvaadePlaan), JSON.stringify(saldod)])).rows[0].id;
    await c.query(`UPDATE kj_yritused SET olek='lopetatud' WHERE id=$1`, [kj.yid]);
    const rkNimi = id => (t.rahakotid.find(x => x.id === id) || {}).nimi;
    // Eelmise versiooni juhised pärast kinnitatud makseid: kes on oma osa juba tasunud, sellel juhis ei muutunud.
    const eelJaak = eel ? eel.read.map((r, idx) => Object.assign({}, r, {
      summa: r.summa - t.maksed.filter(m => m.plaan_id === eel.id && m.rida === idx && m.olek === 'kinnitatud').reduce((a, m) => a + m.summa, 0)
    })).filter(r => r.summa > 0) : [];
    const kutsed = (await c.query(`SELECT inimene_id, voti, kood FROM kj_kutsed WHERE yritus_id=$1 AND tyyp='isik' AND aktiivne`, [kj.yid])).rows;
    let teateid = 0;
    for (const i of t.inimesed) {
      if (!i.rahakott_id) continue;
      // Taasavamise järel teavitatakse ainult neid, kelle juhised muutusid.
      if (eel && juhised(eelJaak, i.rahakott_id) === juhised(seis.eelvaadePlaan, i.rahakott_id)) continue;
      const rk = t.rahakotid.find(x => x.id === i.rahakott_id);
      const kutse = kutsed.find(k => k.inimene_id === i.id);
      const liikmeid = t.inimesed.filter(x => x.rahakott_id === rk.id).length;
      const tt = teateTekst(y, rk, seis.eelvaadePlaan, rkNimi, liikmeid, kutse ? (kutse.kood ? `${base}/k/${kutse.kood}` : `${base}/kj/${kutse.voti}`) : '', versioon);
      const epost = !i.email ? 'pole_aadressi' : (process.env.RESEND_API_KEY && process.env.RESEND_FROM ? 'saatmisel' : 'pole_seadistatud');
      const ins = await c.query(`INSERT INTO kj_teated (yritus_id, plaan_id, inimene_id, pealkiri, tekst, epost) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (plaan_id, inimene_id) DO NOTHING`,
        [kj.yid, p, i.id, tt.pea, tt.t, epost]);
      teateid += ins.rowCount;
    }
    await logi(c, kj.yid, kj.nimi, 'lopetatud', `Üritus lõpetati — makseplaan v${versioon}: ` +
      (seis.eelvaadePlaan.map(x => `${rkNimi(x.kellelt)} → ${rkNimi(x.kellele)} ${eurT(x.summa)}`).join('; ') || 'kõik tasakaalus'));
    return { ok: true, versioon, plaan_id: p, teateid };
  });
  if (r.ok && r.plaan_id) await saadaEpostid(r.plaan_id);
  res.json(r);
});
// E-post ainult siis, kui Resend on seadistatud ja inimesel on aadress. Muul juhul jääb teade äppi
// ja admin saab teksti kopeerida — saatmata teadet ei näidata saadetuna.
async function saadaEpostid(plaanId) {
  const r = await pool.query(`SELECT t.id, t.pealkiri, t.tekst, i.email FROM kj_teated t JOIN kj_inimesed i ON i.id=t.inimene_id WHERE t.plaan_id=$1 AND t.epost='saatmisel'`, [plaanId]);
  if (!r.rows.length) return;
  const { Resend } = require('resend');
  const resend = new Resend(process.env.RESEND_API_KEY);
  for (const t of r.rows) {
    let olek = 'viga';
    try {
      const v = await resend.emails.send({ from: `Kulujagaja <${process.env.RESEND_FROM}>`, to: t.email, subject: t.pealkiri, text: t.tekst });
      olek = v && v.error ? 'viga' : 'saadetud';
      if (v && v.error) console.error('Kulujagaja e-post:', v.error.message || v.error);
    } catch (e) { console.error('Kulujagaja e-post:', e.message); }
    await pool.query('UPDATE kj_teated SET epost=$1 WHERE id=$2', [olek, t.id]);
  }
}
router.get('/teated', noudaAdmin, async (req, res) => {
  const r = await pool.query(`SELECT t.id, t.pealkiri, t.tekst, t.epost, t.loetud, i.nimi, i.email, p.versioon FROM kj_teated t
    JOIN kj_inimesed i ON i.id=t.inimene_id JOIN kj_plaanid p ON p.id=t.plaan_id WHERE t.yritus_id=$1 ORDER BY p.versioon DESC, i.jarjekord, i.id`, [req.kj.yid]);
  res.json({ ok: true, teated: r.rows });
});
router.post('/teated/:id(\\d+)/loetud', async (req, res) => {
  if (!req.kj.inimene) return res.json({ ok: false });
  await pool.query('UPDATE kj_teated SET loetud=NOW() WHERE id=$1 AND inimene_id=$2 AND loetud IS NULL', [Number(req.params.id), req.kj.inimene.id]);
  res.json({ ok: true });
});
router.post('/taasava', noudaAdmin, async (req, res) => {
  const kj = req.kj, pohjus = tekst(req.body.pohjus, 300);
  if (pohjus.length < 3) return res.json({ ok: false, veateade: 'Kirjuta põhjendus' });
  const r = await pool.query(`UPDATE kj_yritused SET olek='avatud' WHERE id=$1 AND olek='lopetatud' RETURNING id`, [kj.yid]);
  if (r.rowCount) await logi(pool, kj.yid, kj.nimi, 'taasavatud', `Üritus avati uuesti: ${pohjus}. Kinnitatud maksed jäävad alles.`);
  res.json({ ok: true });
});

// ── MAKSED ────────────────────────────────────────────────────────────────
router.post('/maksed', async (req, res) => {
  const kj = req.kj, b = req.body || {};
  if (!onKid(b.kid)) return res.json({ ok: false, veateade: 'Vigane päring' });
  const juba = await pool.query('SELECT id FROM kj_maksed WHERE kid=$1', [b.kid]);
  if (juba.rowCount) return res.json({ ok: true, korduv: true });
  const r = await tehing(async (c) => {
    const y = (await c.query('SELECT olek FROM kj_yritused WHERE id=$1 FOR UPDATE', [kj.yid])).rows[0];
    if ((await c.query('SELECT 1 FROM kj_maksed WHERE kid=$1', [b.kid])).rowCount) return { ok: true, korduv: true };   // samaaegne kordus
    if (y.olek !== 'lopetatud') return { ok: false, veateade: 'Makseid saab märkida pärast ürituse lõpetamist' };
    const p = (await c.query('SELECT id, read FROM kj_plaanid WHERE yritus_id=$1 ORDER BY versioon DESC LIMIT 1', [kj.yid])).rows[0];
    const idx = Number(b.rida);
    const rida = p && Number.isInteger(idx) ? p.read[idx] : null;
    if (!rida) return { ok: false, veateade: 'Makset ei leitud — laadi leht uuesti' };
    if (!kj.admin && !(kj.inimene && kj.inimene.rahakott_id === rida.kellelt)) return { ok: false, veateade: 'Ülekande saab märkida ainult maksja' };
    const tehtud = (await c.query(`SELECT COALESCE(SUM(summa),0)::int AS s FROM kj_maksed WHERE plaan_id=$1 AND rida=$2 AND olek<>'tyhistatud'`, [p.id, idx])).rows[0].s;
    const jaak = rida.summa - tehtud;
    const summa = b.summa == null || b.summa === '' ? jaak : (Number.isInteger(b.summa) ? b.summa : KJ.sentideks(b.summa));
    if (!(summa > 0)) return { ok: false, veateade: 'Sisesta summa' };
    if (summa > jaak) return { ok: false, veateade: `Selle makse järelejäänud summa on ${eurT(jaak)}` };
    await c.query(`INSERT INTO kj_maksed (kid, yritus_id, plaan_id, rida, kellelt, kellele, summa, markis) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (kid) DO NOTHING`,
      [b.kid, kj.yid, p.id, idx, rida.kellelt, rida.kellele, summa, kj.nimi]);
    const nm = (await c.query('SELECT id, nimi FROM kj_rahakotid WHERE id = ANY($1::int[])', [[rida.kellelt, rida.kellele]])).rows;
    const n = id => (nm.find(x => x.id === id) || {}).nimi;
    await logi(c, kj.yid, kj.nimi, 'makse_kandsin', `„Kandsin üle“: ${n(rida.kellelt)} → ${n(rida.kellele)} ${eurT(summa)}`);
    return { ok: true };
  });
  res.json(r);
});
router.post('/maksed/:id(\\d+)/:tegevus(kinnita|tyhista)', async (req, res) => {
  const kj = req.kj, kinnita = req.params.tegevus === 'kinnita';
  const r = await tehing(async (c) => {
    const m = (await c.query(`SELECT m.*, a.nimi AS kellelt_nimi, b.nimi AS kellele_nimi FROM kj_maksed m JOIN kj_rahakotid a ON a.id=m.kellelt JOIN kj_rahakotid b ON b.id=m.kellele
      WHERE m.id=$1 AND m.yritus_id=$2 FOR UPDATE OF m`, [Number(req.params.id), kj.yid])).rows[0];
    if (!m || m.olek !== 'kandsin') return { ok: false, veateade: 'Makset ei leitud või see on juba otsustatud' };
    const minuRk = kj.inimene && kj.inimene.rahakott_id;
    if (kinnita && !kj.admin && minuRk !== m.kellele) return { ok: false, veateade: 'Laekumise saab kinnitada ainult saaja' };
    if (!kinnita && !kj.admin && minuRk !== m.kellelt && minuRk !== m.kellele) return { ok: false, veateade: 'Ei saa tühistada' };
    await c.query(kinnita ? `UPDATE kj_maksed SET olek='kinnitatud', kinnitas=$2, kinnitatud_aeg=NOW() WHERE id=$1` : `UPDATE kj_maksed SET olek='tyhistatud', kinnitas=$2 WHERE id=$1`, [m.id, kj.nimi]);
    await logi(c, kj.yid, kj.nimi, kinnita ? 'makse_kinnitatud' : 'makse_tyhistatud', `${kinnita ? 'Kinnitas laekumise' : 'Tühistas ülekande märke'}: ${m.kellelt_nimi} → ${m.kellele_nimi} ${eurT(m.summa)}`);
    return { ok: true };
  });
  res.json(r);
});

// ── CSV (adminile) ────────────────────────────────────────────────────────
router.get('/csv', noudaAdmin, async (req, res) => {
  const t = await laeToorandmed(req.kj.yid);
  const seis = arvutaSeis(t);
  const nm = id => (t.inimesed.find(i => i.id === id) || {}).nimi || '';
  const rk = id => (t.rahakotid.find(r => r.id === id) || {}).nimi || '';
  const e = s => KJ.eur(s).replace(/\u00a0/g, '');
  const kp = s => s ? s.split('-').reverse().join('.') : '';
  const read = [[t.yritus.nimi], [], ['KULUD'],
    ['Kuupäev', 'Nimetus', 'Kategooria', 'Kaupmees', 'Maksis', 'Maksja rahakott', 'Lisas', 'Summa €', 'Jagamine', 'Olek'].concat(t.rahakotid.map(r => 'Osa: ' + r.nimi))];
  t.kulud.slice().reverse().forEach(k => {
    const osa = {}; k.osad.forEach(o => { osa[o.rahakott_id] = (osa[o.rahakott_id] || 0) + o.summa; });
    read.push([kp(k.kuupaev), k.nimetus, KJ.kategooria(k.kategooria || KJ.arvaKategooria(k.nimetus + ' ' + k.kaupmees)).nimi, k.kaupmees, nm(k.maksja_inimene_id), rk(k.maksja_rahakott_id),
      k.lisaja_admin ? (k.lisaja_inimene_id ? nm(k.lisaja_inimene_id) + ' (admin)' : 'Admin') : nm(k.lisaja_inimene_id),
      e(k.summa), VIISID[k.viis] || k.viis, k.tyhistatud ? 'Tühistatud' : ''].concat(t.rahakotid.map(r => osa[r.id] ? e(osa[r.id]) : '')));
  });
  const kat = {};
  t.kulud.filter(k => !k.tyhistatud).forEach(k => { const id = k.kategooria || KJ.arvaKategooria(k.nimetus + ' ' + k.kaupmees); kat[id] = (kat[id] || 0) + k.summa; });
  read.push([], ['KATEGOORIAD'], ['Kategooria', 'Summa €']);
  KJ.KATEGOORIAD.filter(x => kat[x.id]).forEach(x => read.push([x.nimi, e(kat[x.id])]));
  read.push([], ['RAHAKOTID'], ['Rahakott', 'Liikmed', 'Makstud kulud €', 'Kuluosad €', 'Saadetud ülekanded €', 'Saadud ülekanded €', 'Saldo €', 'Seis']);
  t.rahakotid.forEach(r => {
    const s = seis.saldod[r.id];
    read.push([r.nimi, t.inimesed.filter(i => i.rahakott_id === r.id).map(i => i.nimi).join(', '), e(s.makstud), e(s.osa), e(s.saadetud), e(s.saadud), e(s.saldo),
      s.saldo > 0 ? 'Saab tagasi' : s.saldo < 0 ? 'Maksab' : 'Tasakaalus']);
  });
  const p = t.plaanid[t.plaanid.length - 1];
  read.push([], [t.yritus.olek === 'lopetatud' && p ? `MAKSEPLAAN (versioon ${p.versioon})` : 'MAKSEPLAAN (esialgne — üritus pole lõpetatud)'], ['Kes maksab', 'Kellele', 'Summa €']);
  (t.yritus.olek === 'lopetatud' && p ? p.read : seis.eelvaadePlaan).forEach(x => read.push([rk(x.kellelt), rk(x.kellele), e(x.summa)]));
  read.push([], ['ÜLEKANDED'], ['Kellelt', 'Kellele', 'Summa €', 'Olek', 'Märkis', 'Kinnitas']);
  t.maksed.forEach(m => read.push([rk(m.kellelt), rk(m.kellele), e(m.summa), m.olek === 'kinnitatud' ? 'Kinnitatud' : 'Ootab kinnitust', m.markis, m.kinnitas || '']));
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', failiPais(`${t.yritus.nimi} kulud.csv`)).send(csvFail(read));
});

// Lühike link /k/<kood> -> suunab isikliku/pere kutse lehele. Tundmatu või tühistatud -> „Kutse ei kehti“.
async function lyhilink(req, res) {
  await valmis();
  const kood = String(req.params.kood || '').toLowerCase();
  const k = /^[a-z0-9-]{3,40}$/.test(kood) ? (await pool.query(`SELECT k.voti FROM kj_kutsed k JOIN kj_yritused y ON y.id=k.yritus_id AND y.kustutatud IS NULL WHERE k.kood=$1 AND k.aktiivne`, [kood])).rows[0] : null;
  res.set('X-Robots-Tag', 'noindex').set('Cache-Control', 'no-store');
  res.redirect(302, '/kj/' + (k ? k.voti : '0'.repeat(32)));
}
// Lehe serveerimine: /kj/<võti> (isiklik või pere kutse) ja /kulujagaja/<id> (admin)
function leht(req, res) {
  res.set('X-Robots-Tag', 'noindex').set('Cache-Control', 'no-cache');
  res.sendFile(require('path').join(__dirname, '..', 'public', 'kulujagaja.html'));
}

module.exports = router;
Object.assign(module.exports, { leht, lyhilink, valmis, _test: { onIban, juhised, teateTekst } });
