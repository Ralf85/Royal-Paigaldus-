// routes/pere.js — „MIS MEIL PUUDU ON?“: pere poenimekiri, koduvaru ja õhtusöögi soovitused.
//
//  * Oma tabelid (pere_*). Ei puuduta Arveid, töölauda ega teisi mooduleid.
//  * Kasutaja = olemasolev Royal konto: töötaja PIN-konto (kasutaja 'w<id>') või admin (kasutaja 'admin'),
//    VÕI lingiga liitunud pereliige ilma kontota (kasutaja 'k<juhuslik>'): avab kutselingi, kirjutab nime,
//    köögi omanik vajutab „Luba“ -> telefon saab oma köögi seansi (päis x-pere-seanss). Royali tööosa ta ei näe.
//  * Oma köögi saab luua admin ja töötaja, kellele admin on Kulinaaria lubanud (pere_lubatud). Admin EI näe
//    teiste köökide sisu — ainult nimekirja (köögi nimi, omanik, liikmete arv).
//  * Leibkond: admin loob, omanik kopeerib kutselingi /pere/kutse/<võti>. Teine täiskasvanu avab lingi,
//    logib oma kontoga sisse ja liitub. Link üksi ligipääsu ei anna — IGA lugemine ja muudatus kontrollib
//    serveris, kas kasutaja on selle leibkonna liige (noudaLiige). Omanik saab kutse tühistada ja liikme eemaldada.
//  * Muudatused jõuavad teise pereliikme seadmesse kohe (Server-Sent Events, /api/pere/voog).
//  * Võrguta töö: telefon saadab muudatused hiljem „toimingutena“, millel on oma id (op_id). Sama toimingut
//    ei rakendata kaks korda ja uus rida kannab telefoni loodud id-d — nii ei teki taastumisel topeltridu.
//    Muudatus puudutab ainult muudetud välju ühel real, seega eri ridade samaaegsed muudatused ei kirjuta üksteist üle.
//  * Tšekk: kasutab olemasolevat AI-lugejat (ailugeja.js). Pilti ega makseinfot ei salvestata — ainult tooted
//    ja tšeki sõrmejälg (topeltlisamise kaitse). E-poe tellimus läheb varusse alles „Kaup jõudis koju“ järel.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const multer = require('multer');
const { pool } = require('../db');
const P = require('../public/pere-loogika');
const { aiFailid, loeDokument, arv, puhasKuupaev, kysiAI, loeJson } = require('../ailugeja');
const { KATALOOG, KATALOOG_VERSIOON, LIIT_SONAD } = require('../pere-kataloog');
const dns = require('dns').promises;
const webpush = require('web-push');
const net = require('net');

const AI_PIIR_PAEVAS = 40;   // tšekilugemisi ühe pere kohta 24 h jooksul

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/') || file.mimetype === 'application/pdf') cb(null, true);
    else cb(new Error('Ainult pildid või PDF!'));
  }
});

// ── TABELID (luuakse esimesel kasutamisel; olemasolevaid tabeleid ei muudeta) ──
async function looTabelid() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pere_leibkonnad (
      id SERIAL PRIMARY KEY,
      nimi VARCHAR(80) NOT NULL,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS pere_liikmed (
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      kasutaja VARCHAR(20) NOT NULL UNIQUE,                     -- 'admin' või 'w<töötaja id>'; üks pere konto kohta
      nimi VARCHAR(60) NOT NULL,
      roll VARCHAR(10) NOT NULL DEFAULT 'liige',                -- 'omanik' | 'liige'
      lisatud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS pere_kutsed (
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      voti VARCHAR(32) NOT NULL UNIQUE,
      aktiivne BOOLEAN NOT NULL DEFAULT true,
      loodud TIMESTAMPTZ DEFAULT NOW(),
      tyhistatud TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS pere_kaubad (
      id VARCHAR(40) PRIMARY KEY,                               -- telefoni loodud id (topeltridade kaitse)
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      nimi VARCHAR(80) NOT NULL,
      nimi_norm VARCHAR(80) NOT NULL,
      kogus NUMERIC(10,3),
      yhik VARCHAR(10) NOT NULL DEFAULT '',
      markus VARCHAR(120) NOT NULL DEFAULT '',
      kategooria VARCHAR(40) NOT NULL DEFAULT 'Muu',
      ostetud BOOLEAN NOT NULL DEFAULT false,
      ostetud_aeg TIMESTAMPTZ,
      ostetud_kes VARCHAR(60),
      kustutatud BOOLEAN NOT NULL DEFAULT false,
      lisas VARCHAR(60) NOT NULL DEFAULT '',
      loodud TIMESTAMPTZ DEFAULT NOW(),
      muudetud TIMESTAMPTZ DEFAULT NOW(),
      versioon INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS pere_kaubad_lk ON pere_kaubad(leibkond_id) WHERE NOT kustutatud;
    CREATE TABLE IF NOT EXISTS pere_tavalised (
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      nimi VARCHAR(80) NOT NULL,
      nimi_norm VARCHAR(80) NOT NULL,
      kogus NUMERIC(10,3),
      yhik VARCHAR(10) NOT NULL DEFAULT '',
      kategooria VARCHAR(40) NOT NULL DEFAULT 'Muu',
      UNIQUE (leibkond_id, nimi_norm)
    );
    CREATE TABLE IF NOT EXISTS pere_toimingud (
      op_id VARCHAR(60) PRIMARY KEY,                            -- sama toimingut ei rakendata kaks korda
      leibkond_id INTEGER NOT NULL,
      tulemus JSONB,
      aeg TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS pere_opitud (
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      nimi_norm VARCHAR(80) NOT NULL,
      kategooria VARCHAR(40) NOT NULL,
      PRIMARY KEY (leibkond_id, nimi_norm)
    );
    CREATE TABLE IF NOT EXISTS pere_varu (
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      nimi VARCHAR(80) NOT NULL,
      nimi_norm VARCHAR(80) NOT NULL,
      kogus NUMERIC(10,3),                                      -- NULL = kogus teadmata (näidatakse ausalt)
      yhik VARCHAR(10) NOT NULL DEFAULT '',
      olek VARCHAR(10) NOT NULL DEFAULT 'olemas',               -- 'olemas' | 'kontrolli' | 'otsas'
      kontroll_paevi INTEGER,                                   -- nt 3: kui 3 päeva pole üle vaadatud -> „Kontrolli“
      viimati_kontrollitud TIMESTAMPTZ DEFAULT NOW(),
      paki_kuupaev DATE,                                        -- vabatahtlik, ainult käsitsi (tšekist ei tuletata)
      kategooria VARCHAR(40) NOT NULL DEFAULT 'Muu',
      loodud TIMESTAMPTZ DEFAULT NOW(),
      muudetud TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (leibkond_id, nimi_norm)
    );
    CREATE TABLE IF NOT EXISTS pere_tsekid (
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      rasi VARCHAR(64) NOT NULL,                                -- faili sõrmejälg (sama fail uuesti)
      sormejalg VARCHAR(64),                                    -- pood+kuupäev+kellaaeg+summa või tellimuse nr
      tyyp VARCHAR(6) NOT NULL DEFAULT 'pood',                  -- 'pood' | 'epood'
      pood VARCHAR(80) NOT NULL DEFAULT '',
      kuupaev DATE,
      olek VARCHAR(12) NOT NULL DEFAULT 'ulevaatusel',          -- 'ulevaatusel' | 'ootab' | 'lisatud' | 'loobutud'
      read JSONB NOT NULL DEFAULT '[]',                         -- AI loetud tooted (ilma hindadeta)
      valitud JSONB,                                            -- kasutaja kinnitatud read
      lisas VARCHAR(60) NOT NULL DEFAULT '',
      loodud TIMESTAMPTZ DEFAULT NOW(),
      lisatud TIMESTAMPTZ,
      UNIQUE (leibkond_id, rasi)
    );
    CREATE TABLE IF NOT EXISTS pere_ai_logi (id SERIAL PRIMARY KEY, leibkond_id INTEGER NOT NULL, aeg TIMESTAMPTZ DEFAULT NOW());
    CREATE TABLE IF NOT EXISTS pere_inimesed (
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      nimi VARCHAR(60) NOT NULL,
      kasutaja VARCHAR(20),                                     -- täiskasvanu oma profiil; lapsel NULL (eraldi kontot pole)
      laps BOOLEAN NOT NULL DEFAULT false,
      lemmikud TEXT[] NOT NULL DEFAULT '{}',
      ei_meeldi TEXT[] NOT NULL DEFAULT '{}',
      ei_tohi TEXT[] NOT NULL DEFAULT '{}',                     -- range välistus (allergia)
      loodud TIMESTAMPTZ DEFAULT NOW(),
      muudetud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS pere_inimesed_kasutaja ON pere_inimesed(leibkond_id, kasutaja) WHERE kasutaja IS NOT NULL;
    CREATE TABLE IF NOT EXISTS pere_road (
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      nimi VARCHAR(80) NOT NULL,
      aeg_min INTEGER,
      portsjonid INTEGER NOT NULL DEFAULT 4,
      koostis JSONB NOT NULL DEFAULT '[]',
      sagedus VARCHAR(12) NOT NULL DEFAULT 'piiranguta',        -- pere ühine: 'piiranguta' | '1n' | '2n' | '1k2'
      aktiivne BOOLEAN NOT NULL DEFAULT true,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS pere_tehtud (
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      roog_id INTEGER NOT NULL REFERENCES pere_road(id) ON DELETE CASCADE,
      kuupaev DATE NOT NULL,
      kes VARCHAR(60) NOT NULL DEFAULT '',
      op_id VARCHAR(60) UNIQUE,                                 -- topeltvajutuse kaitse
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    -- Laiendus 2 (21.12.2026): roogade kategooriad, oma/lingist road, nädalamenüü, kommentaarid pärast söögitegemist
    ALTER TABLE pere_leibkonnad ADD COLUMN IF NOT EXISTS kataloog_versioon INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE pere_road ADD COLUMN IF NOT EXISTS kategooriad TEXT[] NOT NULL DEFAULT '{}';
    ALTER TABLE pere_road ADD COLUMN IF NOT EXISTS allikas VARCHAR(10) NOT NULL DEFAULT 'oma';   -- 'kataloog' | 'oma' | 'link'
    ALTER TABLE pere_road ADD COLUMN IF NOT EXISTS link TEXT;
    ALTER TABLE pere_road ADD COLUMN IF NOT EXISTS juhis TEXT;
    ALTER TABLE pere_tehtud ADD COLUMN IF NOT EXISTS kommentaar TEXT;
    ALTER TABLE pere_tehtud ADD COLUMN IF NOT EXISTS hinne SMALLINT;                             -- 1 hea, 0 ok, -1 ei meeldinud
    ALTER TABLE pere_tehtud ADD COLUMN IF NOT EXISTS analuus JSONB;
    ALTER TABLE pere_tehtud ADD COLUMN IF NOT EXISTS lahendatud BOOLEAN NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS pere_teavitused (                -- „Teavita mind, kui keegi lisab“ (iga telefon eraldi)
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      kasutaja VARCHAR(20) NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      subscription TEXT NOT NULL,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS pere_lubatud (                   -- töötajad, kes võivad luua oma köögi (nagu vk_lubatud)
      worker_id INTEGER PRIMARY KEY,
      lisatud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS pere_taotlused (                 -- lingiga liitumise soov, ootab köögi omaniku „Luba“
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      nimi VARCHAR(60) NOT NULL,
      voti_rasi VARCHAR(64) NOT NULL UNIQUE,                    -- liituja telefon küsib selle võtmega, kas lubati
      olek VARCHAR(10) NOT NULL DEFAULT 'ootel',                -- 'ootel' | 'lubatud' | 'keelatud'
      liige_id INTEGER,
      seanss TEXT,                                              -- antakse liitujale ÜKS kord kätte, siis kustutatakse
      loodud TIMESTAMPTZ DEFAULT NOW(),
      otsustatud TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS pere_seansid (                   -- lingiga liitunud pereliikme telefon
      token_rasi VARCHAR(64) PRIMARY KEY,
      liige_id INTEGER NOT NULL REFERENCES pere_liikmed(id) ON DELETE CASCADE,
      loodud TIMESTAMPTZ DEFAULT NOW(),
      viimati TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS pere_plaan (                     -- nädalamenüü: road, mida plaanime teha
      id SERIAL PRIMARY KEY,
      leibkond_id INTEGER NOT NULL REFERENCES pere_leibkonnad(id) ON DELETE CASCADE,
      roog_id INTEGER NOT NULL REFERENCES pere_road(id) ON DELETE CASCADE,
      sojaid INTEGER NOT NULL DEFAULT 4,
      kes VARCHAR(60) NOT NULL DEFAULT '',
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}
let valmisLubadus = null;
function valmis() {
  if (!valmisLubadus) valmisLubadus = looTabelid().catch(e => { valmisLubadus = null; throw e; });
  return valmisLubadus;
}
router.use((req, res, next) => { valmis().then(() => next(), next); });

// ── ABID ──────────────────────────────────────────────────────────────────
const tekst = (s, n) => String(s == null ? '' : s).replace(/</g, '‹').replace(/>/g, '›').replace(/\s+/g, ' ').trim().slice(0, n);
const uusVoti = () => crypto.randomBytes(16).toString('hex');
const idOk = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(s);
const opOk = (s) => typeof s === 'string' && /^[A-Za-z0-9_.:-]{8,60}$/.test(s);
function tana() { return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Tallinn' }); }
function kogusVoi(v) {
  if (v == null || v === '') return null;
  const n = P.arvuks(v);
  return n != null && n < 1000000 ? n : null;
}
function loendVoi(v, n) {
  return P.loend(v).map(x => tekst(x, 60)).filter(Boolean).slice(0, n || 30);
}

const SEANSS_PAEVI = 365;
const rasi = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
async function kasutaja(req) {
  if (req.session && req.session.isAdmin) return { kasutaja: 'admin', nimi: 'Admin' };
  if (req.session && req.session.workerId) return { kasutaja: 'w' + req.session.workerId, nimi: req.session.workerNimi || 'Pereliige', workerId: req.session.workerId };
  // Lingiga liitunud pereliige (ilma Royal kontota)
  const t = req.headers['x-pere-seanss'] || req.query._pere;
  if (t && /^[a-f0-9]{64}$/.test(String(t))) {
    const r = await pool.query(`SELECT s.token_rasi, l.kasutaja, l.nimi FROM pere_seansid s JOIN pere_liikmed l ON l.id=s.liige_id
      WHERE s.token_rasi=$1 AND s.viimati > NOW() - INTERVAL '${SEANSS_PAEVI} days'`, [rasi(t)]);
    if (r.rows.length) {
      pool.query(`UPDATE pere_seansid SET viimati=NOW() WHERE token_rasi=$1 AND viimati < NOW() - INTERVAL '1 day'`, [r.rows[0].token_rasi]).catch(() => {});
      return { kasutaja: r.rows[0].kasutaja, nimi: r.rows[0].nimi, kerge: true, seanss: r.rows[0].token_rasi };
    }
  }
  return null;
}
async function voibLuua(kas) {
  if (!kas || kas.kerge) return false;
  if (kas.kasutaja === 'admin') return true;
  if (!kas.workerId) return false;
  const r = await pool.query('SELECT 1 FROM pere_lubatud l JOIN workers w ON w.id=l.worker_id WHERE l.worker_id=$1 AND w.aktiivne=true', [kas.workerId]);
  return r.rows.length > 0;
}
async function liikmesus(kas) {
  if (!kas) return null;
  const r = await pool.query(
    `SELECT l.id AS liige_id, l.leibkond_id, l.nimi, l.roll, k.nimi AS leibkonna_nimi
     FROM pere_liikmed l JOIN pere_leibkonnad k ON k.id=l.leibkond_id WHERE l.kasutaja=$1`, [kas.kasutaja]);
  return r.rows[0] || null;
}
async function noudaKonto(req, res, next) {
  req.kasutaja = await kasutaja(req);
  if (!req.kasutaja) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
  next();
}
// Kontroll IGA lugemise ja muudatuse juures: kas see konto on pere liige. Kutselink üksi ei piisa.
async function noudaLiige(req, res, next) {
  req.kasutaja = await kasutaja(req);
  if (!req.kasutaja) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
  req.liige = await liikmesus(req.kasutaja);
  if (!req.liige) return res.status(403).json({ ok: false, veateade: 'Sa ei ole selle pere liige', pole_liige: true });
  req.lk = req.liige.leibkond_id;
  next();
}
function noudaOmanik(req, res, next) {
  if (!req.liige || req.liige.roll !== 'omanik') return res.status(403).json({ ok: false, veateade: 'Seda saab teha ainult pere looja' });
  next();
}

// ── REAALAJAS UUENDUSED (SSE) ───────────────────────────────────────────
const voogudes = new Map();   // leibkond_id -> Set({ res, kasutaja })
function saada(lk, syndmus, andmed) {
  const l = voogudes.get(lk);
  if (!l) return;
  const sone = `event: ${syndmus}\ndata: ${JSON.stringify(andmed || {})}\n\n`;
  for (const v of l) { try { v.res.write(sone); } catch (e) {} }
}
function sulgeKasutajaVood(kas) {
  for (const [, l] of voogudes) for (const v of l) if (v.kasutaja === kas) { try { v.res.end(); } catch (e) {} l.delete(v); }
}
router.get('/voog', noudaLiige, (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',   // no-transform: compression ei puhverda voogu
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  res.write(`retry: 3000\nevent: tere\ndata: {}\n\n`);
  const kirje = { res, kasutaja: req.kasutaja.kasutaja };
  if (!voogudes.has(req.lk)) voogudes.set(req.lk, new Set());
  voogudes.get(req.lk).add(kirje);
  const tukse = setInterval(() => { try { res.write(': tukse\n\n'); } catch (e) {} }, 25000);
  req.on('close', () => {
    clearInterval(tukse);
    const l = voogudes.get(req.lk);
    if (l) { l.delete(kirje); if (!l.size) voogudes.delete(req.lk); }
  });
});

// ── KONTO, LEIBKOND, KUTSED ─────────────────────────────────────────────
// Avalehe kaardi jaoks: kas näidata „Mis meil puudu on?“ plaati
router.get('/kontroll', async (req, res) => {
  const kas = await kasutaja(req);
  if (!kas) return res.json({ ok: true, lubatud: false });
  const l = await liikmesus(kas);
  if (!l) return res.json({ ok: true, lubatud: await voibLuua(kas), liige: false });
  const r = await pool.query('SELECT COUNT(*)::int AS n FROM pere_kaubad WHERE leibkond_id=$1 AND NOT kustutatud AND NOT ostetud', [l.leibkond_id]);
  res.json({ ok: true, lubatud: true, liige: true, osta: r.rows[0].n });
});

async function liikmedJaKutse(lk, omanik) {
  const l = await pool.query('SELECT id, nimi, roll, kasutaja, lisatud FROM pere_liikmed WHERE leibkond_id=$1 ORDER BY roll DESC, lisatud', [lk]);
  let kutse = null;
  if (omanik) {
    const k = await pool.query('SELECT voti, loodud FROM pere_kutsed WHERE leibkond_id=$1 AND aktiivne ORDER BY id DESC LIMIT 1', [lk]);
    kutse = k.rows[0] || null;
  }
  return { liikmed: l.rows, kutse };
}

router.get('/mina', noudaKonto, async (req, res) => {
  const l = await liikmesus(req.kasutaja);
  if (!l) return res.json({ ok: true, konto: { kasutaja: req.kasutaja.kasutaja, nimi: req.kasutaja.nimi, kerge: !!req.kasutaja.kerge }, liige: null, saab_luua: await voibLuua(req.kasutaja) });
  const lk = await liikmedJaKutse(l.leibkond_id, l.roll === 'omanik');
  res.json({ ok: true, konto: { kasutaja: req.kasutaja.kasutaja, nimi: req.kasutaja.nimi, kerge: !!req.kasutaja.kerge }, liige: { id: l.liige_id, nimi: l.nimi, roll: l.roll },
    leibkond: { id: l.leibkond_id, nimi: l.leibkonna_nimi }, liikmed: lk.liikmed.map(x => ({ id: x.id, nimi: x.nimi, roll: x.roll, mina: x.kasutaja === req.kasutaja.kasutaja, lingiga: x.kasutaja.charAt(0) === 'k' })), kutse: lk.kutse });
});

// Pere loomine — praegu ainult admin (Ralf). Pere saab algusest peale väikese kontrollitud pereroogade valiku.
router.post('/leibkond', noudaKonto, async (req, res) => {
  if (!(await voibLuua(req.kasutaja))) return res.status(403).json({ ok: false, veateade: 'Oma köögi loomiseks peab admin sulle Pere köögi lubama' });
  if (await liikmesus(req.kasutaja)) return res.json({ ok: false, veateade: 'Sa oled juba pere liige' });
  const nimi = tekst(req.body.nimi, 80) || 'Meie pere';
  const minuNimi = tekst(req.body.minu_nimi, 60) || tekst(req.kasutaja.nimi, 60) || 'Mina';
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const lk = (await c.query('INSERT INTO pere_leibkonnad (nimi) VALUES ($1) RETURNING id', [nimi])).rows[0].id;
    await c.query(`INSERT INTO pere_liikmed (leibkond_id, kasutaja, nimi, roll) VALUES ($1,$2,$3,'omanik')`, [lk, req.kasutaja.kasutaja, minuNimi]);
    await lisaKataloog(c, lk);
    await c.query('COMMIT');
    res.json({ ok: true, id: lk });
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
});

router.post('/kutse', noudaLiige, noudaOmanik, async (req, res) => {
  await pool.query('UPDATE pere_kutsed SET aktiivne=false, tyhistatud=NOW() WHERE leibkond_id=$1 AND aktiivne', [req.lk]);
  const voti = uusVoti();
  await pool.query('INSERT INTO pere_kutsed (leibkond_id, voti) VALUES ($1,$2)', [req.lk, voti]);
  res.json({ ok: true, voti, url: '/pere/kutse/' + voti });
});
router.delete('/kutse', noudaLiige, noudaOmanik, async (req, res) => {
  await pool.query('UPDATE pere_kutsed SET aktiivne=false, tyhistatud=NOW() WHERE leibkond_id=$1 AND aktiivne', [req.lk]);
  res.json({ ok: true });
});
// Kutse info (ainult sisseloginud kontole — pere nime ei näidata suvalisele lingi avajale)
router.get('/kutse/:voti', noudaKonto, async (req, res) => {
  const k = await pool.query(`SELECT k.leibkond_id, p.nimi FROM pere_kutsed k JOIN pere_leibkonnad p ON p.id=k.leibkond_id
    WHERE k.voti=$1 AND k.aktiivne`, [String(req.params.voti)]);
  if (!k.rows.length) return res.json({ ok: false, veateade: 'See kutse ei kehti enam. Küsi perelt uus link.', aegunud: true });
  const l = await liikmesus(req.kasutaja);
  res.json({ ok: true, pere: k.rows[0].nimi, juba_liige: !!(l && l.leibkond_id === k.rows[0].leibkond_id), teises_peres: !!(l && l.leibkond_id !== k.rows[0].leibkond_id), konto_nimi: req.kasutaja.nimi });
});
router.post('/kutse/:voti/liitu', noudaKonto, async (req, res) => {
  const k = await pool.query('SELECT leibkond_id FROM pere_kutsed WHERE voti=$1 AND aktiivne', [String(req.params.voti)]);
  if (!k.rows.length) return res.json({ ok: false, veateade: 'See kutse ei kehti enam. Küsi perelt uus link.', aegunud: true });
  const lk = k.rows[0].leibkond_id;
  const l = await liikmesus(req.kasutaja);
  if (l && l.leibkond_id === lk) return res.json({ ok: true, juba: true });
  if (l) return res.json({ ok: false, veateade: 'Sa oled juba teise pere liige' });
  const nimi = tekst(req.body.nimi, 60) || tekst(req.kasutaja.nimi, 60) || 'Pereliige';
  await pool.query(`INSERT INTO pere_liikmed (leibkond_id, kasutaja, nimi) VALUES ($1,$2,$3) ON CONFLICT (kasutaja) DO NOTHING`, [lk, req.kasutaja.kasutaja, nimi]);
  saada(lk, 'liikmed', {});
  res.json({ ok: true });
});
// ── Liitumine lingiga ILMA Royal kontota: nimi -> köögi omanik vajutab „Luba“ ──
// Link üksi ligipääsu ei anna: telefon saab seansi alles pärast omaniku kinnitust.
router.get('/kutse/:voti/info', async (req, res) => {
  const k = await pool.query(`SELECT p.nimi FROM pere_kutsed k JOIN pere_leibkonnad p ON p.id=k.leibkond_id WHERE k.voti=$1 AND k.aktiivne`, [String(req.params.voti)]);
  if (!k.rows.length) return res.json({ ok: false, aegunud: true, veateade: 'See kutse ei kehti enam. Küsi uus link.' });
  res.json({ ok: true, pere: k.rows[0].nimi });
});
router.post('/kutse/:voti/taotle', async (req, res) => {
  const k = await pool.query('SELECT leibkond_id FROM pere_kutsed WHERE voti=$1 AND aktiivne', [String(req.params.voti)]);
  if (!k.rows.length) return res.json({ ok: false, aegunud: true, veateade: 'See kutse ei kehti enam. Küsi uus link.' });
  const lk = k.rows[0].leibkond_id;
  const nimi = tekst(req.body.nimi, 60);
  if (!nimi) return res.json({ ok: false, veateade: 'Kirjuta oma nimi' });
  const n = await pool.query(`SELECT COUNT(*)::int AS n FROM pere_taotlused WHERE leibkond_id=$1 AND loodud > NOW() - INTERVAL '24 hours'`, [lk]);
  if (n.rows[0].n >= 15) return res.json({ ok: false, veateade: 'Liiga palju liitumissoove — proovi homme uuesti' });
  const voti = crypto.randomBytes(24).toString('hex');
  await pool.query('INSERT INTO pere_taotlused (leibkond_id, nimi, voti_rasi) VALUES ($1,$2,$3)', [lk, nimi, rasi(voti)]);
  saada(lk, 'taotlus', { nimi });
  teavitaOmanikku(lk, '🙋 ' + nimi + ' soovib liituda', 'Ava Pere köök → 👪 ja vajuta „Luba“ või „Keela“').catch(() => {});
  res.json({ ok: true, voti });
});
// Liituja telefon küsib, kas lubati. Seanss antakse kätte ainult üks kord.
router.get('/taotlus/:voti', async (req, res) => {
  if (!/^[a-f0-9]{48}$/.test(String(req.params.voti))) return res.json({ ok: false, olek: 'puudub' });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const t = await c.query(`SELECT t.*, p.nimi AS pere FROM pere_taotlused t JOIN pere_leibkonnad p ON p.id=t.leibkond_id WHERE t.voti_rasi=$1 FOR UPDATE`, [rasi(req.params.voti)]);
    if (!t.rows.length) { await c.query('ROLLBACK'); return res.json({ ok: false, olek: 'puudub' }); }
    const x = t.rows[0];
    if (x.olek === 'ootel' && new Date(x.loodud).getTime() < Date.now() - 24 * 3600000) { await c.query('ROLLBACK'); return res.json({ ok: true, olek: 'aegunud' }); }
    if (x.olek !== 'lubatud') { await c.query('ROLLBACK'); return res.json({ ok: true, olek: x.olek, pere: x.pere }); }
    if (!x.seanss) { await c.query('ROLLBACK'); return res.json({ ok: true, olek: 'kasutatud' }); }
    await c.query('UPDATE pere_taotlused SET seanss=NULL WHERE id=$1', [x.id]);
    await c.query('COMMIT');
    res.json({ ok: true, olek: 'lubatud', seanss: x.seanss, pere: x.pere });
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
});
router.get('/taotlused', noudaLiige, noudaOmanik, async (req, res) => {
  const [t, kerged] = await Promise.all([
    pool.query(`SELECT id, nimi, loodud FROM pere_taotlused WHERE leibkond_id=$1 AND olek='ootel' AND loodud > NOW() - INTERVAL '24 hours' ORDER BY id`, [req.lk]),
    pool.query(`SELECT id, nimi FROM pere_liikmed WHERE leibkond_id=$1 AND kasutaja LIKE 'k%' ORDER BY nimi`, [req.lk])
  ]);
  res.json({ ok: true, taotlused: t.rows, lingiga_liikmed: kerged.rows });
});
// „Luba“: uus liige või (telefoni vahetuse korral) seotakse olemasoleva lingiga liikmega — tema profiil ja lemmikud jäävad
router.post('/taotlused/:id/luba', noudaLiige, noudaOmanik, async (req, res) => {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const t = await c.query(`SELECT * FROM pere_taotlused WHERE id=$1 AND leibkond_id=$2 AND olek='ootel' FOR UPDATE`, [parseInt(req.params.id, 10) || 0, req.lk]);
    if (!t.rows.length) { await c.query('ROLLBACK'); return res.json({ ok: false, veateade: 'Seda soovi enam pole' }); }
    let liigeId = parseInt(req.body.liige_id, 10) || 0;
    if (liigeId) {
      const l = await c.query(`SELECT id FROM pere_liikmed WHERE id=$1 AND leibkond_id=$2 AND kasutaja LIKE 'k%'`, [liigeId, req.lk]);
      if (!l.rows.length) { await c.query('ROLLBACK'); return res.json({ ok: false, veateade: 'Liiget ei leitud' }); }
    } else {
      const l = await c.query(`INSERT INTO pere_liikmed (leibkond_id, kasutaja, nimi) VALUES ($1,$2,$3) RETURNING id`,
        [req.lk, 'k' + crypto.randomBytes(8).toString('hex'), t.rows[0].nimi]);
      liigeId = l.rows[0].id;
    }
    const seanss = crypto.randomBytes(32).toString('hex');
    await c.query('INSERT INTO pere_seansid (token_rasi, liige_id) VALUES ($1,$2)', [rasi(seanss), liigeId]);
    await c.query(`UPDATE pere_taotlused SET olek='lubatud', liige_id=$1, seanss=$2, otsustatud=NOW() WHERE id=$3`, [liigeId, seanss, t.rows[0].id]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  saada(req.lk, 'liikmed', {});
  res.json({ ok: true });
});
router.post('/taotlused/:id/keela', noudaLiige, noudaOmanik, async (req, res) => {
  await pool.query(`UPDATE pere_taotlused SET olek='keelatud', otsustatud=NOW() WHERE id=$1 AND leibkond_id=$2 AND olek='ootel'`, [parseInt(req.params.id, 10) || 0, req.lk]);
  saada(req.lk, 'liikmed', {});
  res.json({ ok: true });
});
// Lingiga liige logib selles telefonis välja (seanss kustutatakse)
router.delete('/seanss', noudaLiige, async (req, res) => {
  if (req.kasutaja.seanss) await pool.query('DELETE FROM pere_seansid WHERE token_rasi=$1', [req.kasutaja.seanss]);
  res.json({ ok: true });
});

// ── Admin: kes võivad luua oma köögi + köökide nimekiri (AINULT nimi, omanik ja liikmete arv — sisu admin ei näe) ──
function noudaAdmin(req, res, next) {
  if (!req.session || !req.session.isAdmin) return res.status(401).json({ ok: false, veateade: 'Admin õigused puuduvad' });
  next();
}
router.get('/admin/lubatud', noudaAdmin, async (req, res) => {
  const r = await pool.query(`SELECT w.id, w.nimi, EXISTS(SELECT 1 FROM pere_lubatud l WHERE l.worker_id=w.id) AS lubatud
    FROM workers w WHERE w.aktiivne=true ORDER BY w.nimi`);
  res.json({ ok: true, tootajad: r.rows });
});
router.post('/admin/lubatud/:workerId', noudaAdmin, async (req, res) => {
  const wid = parseInt(req.params.workerId, 10) || 0;
  if (!wid) return res.json({ ok: false, veateade: 'Vigane töötaja' });
  if ((req.body || {}).lubatud) await pool.query('INSERT INTO pere_lubatud (worker_id) VALUES ($1) ON CONFLICT DO NOTHING', [wid]);
  else await pool.query('DELETE FROM pere_lubatud WHERE worker_id=$1', [wid]);
  res.json({ ok: true });
});
router.get('/admin/koogid', noudaAdmin, async (req, res) => {
  const r = await pool.query(`SELECT p.id, p.nimi, to_char(p.loodud,'YYYY-MM-DD') AS loodud,
      (SELECT COALESCE(w.nimi, o.nimi) FROM pere_liikmed o LEFT JOIN workers w ON o.kasutaja = 'w' || w.id WHERE o.leibkond_id=p.id AND o.roll='omanik' LIMIT 1) AS omanik,
      (SELECT COUNT(*)::int FROM pere_liikmed l WHERE l.leibkond_id=p.id) AS liikmeid
    FROM pere_leibkonnad p ORDER BY p.id`);
  res.json({ ok: true, koogid: r.rows });
});

// ── ADMIN: KONTO LEIBKOND (Admin → Inimesed ja õigused) ──
// Linnuke (pere_lubatud) annab ligipääsu Pere köögile, leibkond määrab, millise pere kööki konto näeb.
// Admin määrab ainult kuuluvuse — köögi sisu (nimekiri, varu, menüü) ta ei näe.
// valik: { leibkond_id } | { uus: 'Rogovid' } | { eemalda: true }. Köögi omaniku leibkonda ei muudeta (köök jääks omanikuta).
async function adminSeaLeibkond(wid, valik) {
  await valmis();
  wid = parseInt(wid, 10);
  const w = wid ? (await pool.query('SELECT id, nimi FROM workers WHERE id=$1', [wid])).rows[0] : null;
  if (!w) return { ok: false, veateade: 'Kontot ei leitud' };
  const kas = 'w' + w.id;
  const l = await liikmesus({ kasutaja: kas });
  const sihtId = valik && valik.leibkond_id ? parseInt(valik.leibkond_id, 10) : null;
  if (l && l.roll === 'omanik') {
    if (sihtId === l.leibkond_id) return { ok: true };
    return { ok: false, veateade: `${w.nimi} on köögi „${l.leibkonna_nimi}“ omanik — omaniku köök jääb tema juurde.` };
  }
  if (sihtId && l && l.leibkond_id === sihtId) { await pool.query('INSERT INTO pere_lubatud (worker_id) VALUES ($1) ON CONFLICT DO NOTHING', [w.id]); return { ok: true }; }
  const c = await pool.connect();
  let uusLk = null;
  try {
    await c.query('BEGIN');
    if (sihtId && !(await c.query('SELECT 1 FROM pere_leibkonnad WHERE id=$1', [sihtId])).rows.length) { await c.query('ROLLBACK'); return { ok: false, veateade: 'Leibkonda ei leitud' }; }
    if (l) {
      await c.query('DELETE FROM pere_liikmed WHERE kasutaja=$1', [kas]);
      await c.query('DELETE FROM pere_teavitused WHERE kasutaja=$1 AND leibkond_id=$2', [kas, l.leibkond_id]);
    }
    if (sihtId) {
      await c.query(`INSERT INTO pere_liikmed (leibkond_id, kasutaja, nimi) VALUES ($1,$2,$3)`, [sihtId, kas, tekst(w.nimi, 60) || 'Pereliige']);
    } else if (valik && valik.uus) {
      const nimi = tekst(valik.uus, 80);
      if (!nimi) { await c.query('ROLLBACK'); return { ok: false, veateade: 'Sisesta leibkonna nimi' }; }
      uusLk = (await c.query('INSERT INTO pere_leibkonnad (nimi) VALUES ($1) RETURNING id', [nimi])).rows[0].id;
      await c.query(`INSERT INTO pere_liikmed (leibkond_id, kasutaja, nimi, roll) VALUES ($1,$2,$3,'omanik')`, [uusLk, kas, tekst(w.nimi, 60) || 'Mina']);
      await lisaKataloog(c, uusLk);
    }
    if (!(valik && valik.eemalda)) await c.query('INSERT INTO pere_lubatud (worker_id) VALUES ($1) ON CONFLICT DO NOTHING', [w.id]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  if (l) { sulgeKasutajaVood(kas); saada(l.leibkond_id, 'liikmed', {}); }
  if (sihtId) saada(sihtId, 'liikmed', {});
  return { ok: true, leibkond_id: sihtId || uusLk || null };
}
// Kõigi kontode leibkonnad adminile (ainult nimi ja roll, mitte köögi sisu)
async function adminLeibkonnad() {
  await valmis();
  const k = await pool.query(`SELECT p.id, p.nimi, (SELECT COUNT(*)::int FROM pere_liikmed l WHERE l.leibkond_id=p.id) AS liikmeid FROM pere_leibkonnad p ORDER BY p.nimi, p.id`);
  const m = await pool.query(`SELECT kasutaja, leibkond_id, roll FROM pere_liikmed WHERE kasutaja LIKE 'w%' OR kasutaja='admin'`);
  return { leibkonnad: k.rows, liikmed: m.rows };
}

router.delete('/liikmed/:id', noudaLiige, noudaOmanik, async (req, res) => {
  const r = await pool.query(`DELETE FROM pere_liikmed WHERE id=$1 AND leibkond_id=$2 AND roll<>'omanik' RETURNING kasutaja`, [parseInt(req.params.id, 10) || 0, req.lk]);
  if (!r.rows.length) return res.json({ ok: false, veateade: 'Liiget ei leitud (pere loojat eemaldada ei saa)' });
  sulgeKasutajaVood(r.rows[0].kasutaja);   // eemaldatu seade lõpetab kohe uuenduste saamise
  await pool.query('DELETE FROM pere_teavitused WHERE kasutaja=$1 AND leibkond_id=$2', [r.rows[0].kasutaja, req.lk]);
  saada(req.lk, 'liikmed', {});
  res.json({ ok: true });
});
router.patch('/mina', noudaLiige, async (req, res) => {
  const nimi = tekst(req.body.nimi, 60);
  if (!nimi) return res.json({ ok: false, veateade: 'Nimi puudub' });
  await pool.query('UPDATE pere_liikmed SET nimi=$1 WHERE id=$2', [nimi, req.liige.liige_id]);
  saada(req.lk, 'liikmed', {});
  res.json({ ok: true });
});

// ── TEAVITUSED: „Teavita mind, kui keegi lisab“ ─────────────────────────
// Saaja lülitab teavitused oma telefonis ise sisse (iPhone'is ainult avakuvale lisatud „Puudu“ rakendusest).
// Kui keegi lisab kaupu, kogume need kokku ja saadame ~2 min pärast viimast lisamist ÜHE teate kõigile teistele
// pereliikmetele, kelle telefonis teavitused on sees. Lisajale endale teadet ei saadeta. Tööteavitustest eraldi.
const TEAVITUSE_VIIVE = parseInt(process.env.PERE_TEAVITUS_VIIVE_MS, 10) || 120000;
const kogumid = new Map();   // 'lk|kasutaja' -> { nimed, taimer }
function puhastaVapid(v) { return (v || '').trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function kogunesTeavitus(lk, kasutaja, nimi, nimed) {
  const voti = lk + '|' + kasutaja;
  const k = kogumid.get(voti) || { lk, kasutaja, nimi, nimed: [], algus: Date.now() };
  nimed.forEach(n => { if (!k.nimed.includes(n)) k.nimed.push(n); });
  k.nimi = nimi;
  clearTimeout(k.taimer);
  // Ootame ~2 min vaikust, aga mitte kauem kui 3× seda aega esimesest lisamisest (pikk lisamine ei lükka teadet lõpmatult edasi)
  const viive = Math.max(0, Math.min(TEAVITUSE_VIIVE, k.algus + 3 * TEAVITUSE_VIIVE - Date.now()));
  k.taimer = setTimeout(() => { kogumid.delete(voti); saadaKogum(k).catch(e => console.error('Pere teavitus:', e.message)); }, viive);
  if (k.taimer.unref) k.taimer.unref();
  kogumid.set(voti, k);
}
async function saadaPush(sub, sisu) {
  // Ainult lokaalsetes testides: saadame teate testserverisse päris teavitusteenuse asemel
  if (process.env.PERE_PUSH_TEST_URL) {
    await fetch(process.env.PERE_PUSH_TEST_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint, sisu }) });
    return;
  }
  webpush.setVapidDetails('mailto:info@royalco.ee', puhastaVapid(process.env.VAPID_PUBLIC_KEY), puhastaVapid(process.env.VAPID_PRIVATE_KEY));
  await webpush.sendNotification(sub, JSON.stringify(sisu), { TTL: 6 * 3600 });
}
async function saadaKogum(k) {
  // Ainult praegused pereliikmed (eemaldatud liige ei saa enam midagi), lisaja ise mitte
  const r = await pool.query(`SELECT t.id, t.subscription FROM pere_teavitused t
    JOIN pere_liikmed l ON l.kasutaja=t.kasutaja AND l.leibkond_id=t.leibkond_id
    WHERE t.leibkond_id=$1 AND t.kasutaja<>$2`, [k.lk, k.kasutaja]);
  if (!r.rows.length) return;
  const naita = k.nimed.slice(0, 4).map(n => n.toLowerCase()).join(', ') + (k.nimed.length > 4 ? ' (+' + (k.nimed.length - 4) + ')' : '');
  const sisu = { title: '🛒 Poenimekiri', body: k.nimi + ' lisas: ' + naita, url: '/pere', tag: 'pere-nimekiri' };
  for (const row of r.rows) {
    let sub; try { sub = JSON.parse(row.subscription); } catch (e) { continue; }
    try { await saadaPush(sub, sisu); }
    catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await pool.query('DELETE FROM pere_teavitused WHERE id=$1', [row.id]);
      else console.error('Pere teavitus ebaõnnestus:', e.statusCode || '', e.message);
    }
  }
}
async function teavitaOmanikku(lk, pealkiri, sisu) {
  const r = await pool.query(`SELECT t.id, t.subscription FROM pere_teavitused t JOIN pere_liikmed l ON l.kasutaja=t.kasutaja AND l.leibkond_id=t.leibkond_id
    WHERE t.leibkond_id=$1 AND l.roll='omanik'`, [lk]);
  for (const row of r.rows) {
    let sub; try { sub = JSON.parse(row.subscription); } catch (e) { continue; }
    try { await saadaPush(sub, { title: pealkiri, body: sisu, url: '/pere', tag: 'pere-taotlus' }); }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) await pool.query('DELETE FROM pere_teavitused WHERE id=$1', [row.id]); }
  }
}
router.get('/teavitused/voti', noudaLiige, (req, res) => {
  const voti = puhastaVapid(process.env.VAPID_PUBLIC_KEY);
  if (!voti) return res.json({ ok: false, veateade: 'Teavitused pole serveris seadistatud' });
  res.json({ ok: true, voti });
});
router.post('/teavitused', noudaLiige, async (req, res) => {
  const sub = req.body && req.body.subscription;
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth)
    return res.json({ ok: false, veateade: 'Vigane teavituse luba' });
  const sone = JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } });
  if (sone.length > 2000) return res.json({ ok: false, veateade: 'Vigane teavituse luba' });
  await pool.query(`INSERT INTO pere_teavitused (leibkond_id, kasutaja, endpoint, subscription) VALUES ($1,$2,$3,$4)
    ON CONFLICT (endpoint) DO UPDATE SET leibkond_id=EXCLUDED.leibkond_id, kasutaja=EXCLUDED.kasutaja, subscription=EXCLUDED.subscription`,
    [req.lk, req.kasutaja.kasutaja, sub.endpoint, sone]);
  res.json({ ok: true });
});
router.post('/teavitused/olek', noudaLiige, async (req, res) => {
  const r = await pool.query('SELECT 1 FROM pere_teavitused WHERE endpoint=$1 AND kasutaja=$2 AND leibkond_id=$3', [String(req.body.endpoint || ''), req.kasutaja.kasutaja, req.lk]);
  res.json({ ok: true, sees: r.rows.length > 0 });
});
router.delete('/teavitused', noudaLiige, async (req, res) => {
  await pool.query('DELETE FROM pere_teavitused WHERE endpoint=$1 AND kasutaja=$2', [String(req.body.endpoint || ''), req.kasutaja.kasutaja]);
  res.json({ ok: true });
});

// ── 1. POENIMEKIRI ──────────────────────────────────────────────────────
function kaupJson(r) {
  return { id: r.id, nimi: r.nimi, kogus: r.kogus == null ? null : Number(r.kogus), yhik: r.yhik, markus: r.markus, kategooria: r.kategooria,
    ostetud: r.ostetud, ostetud_aeg: r.ostetud_aeg, ostetud_kes: r.ostetud_kes, kustutatud: r.kustutatud, lisas: r.lisas,
    loodud: r.loodud, muudetud: r.muudetud, versioon: r.versioon };
}
async function opitud(c, lk) {
  const r = await c.query('SELECT nimi_norm, kategooria FROM pere_opitud WHERE leibkond_id=$1', [lk]);
  const o = {}; r.rows.forEach(x => { o[x.nimi_norm] = x.kategooria; }); return o;
}
router.get('/nimekiri', noudaLiige, async (req, res) => {
  const [read, tav, op] = await Promise.all([
    pool.query(`SELECT * FROM pere_kaubad WHERE leibkond_id=$1 AND NOT kustutatud ORDER BY ostetud, kategooria, loodud`, [req.lk]),
    pool.query('SELECT id, nimi, kogus, yhik, kategooria FROM pere_tavalised WHERE leibkond_id=$1 ORDER BY nimi', [req.lk]),
    opitud(pool, req.lk)
  ]);
  res.json({ ok: true, read: read.rows.map(kaupJson), tavalised: tav.rows.map(t => Object.assign(t, { kogus: t.kogus == null ? null : Number(t.kogus) })),
    kategooriad: P.KATEGOORIAD, opitud: op, aeg: new Date().toISOString() });
});

// Üks toiming andmebaasi transaktsioonis. Tagastab tulemuse objekti; muudetud read lähevad „muutused“ massiivi.
async function rakendaToiming(c, req, t, muutused) {
  const lk = req.lk, kes = req.liige.nimi;
  const tyyp = t.tyyp;
  if (tyyp === 'lisa' || tyyp === 'tavaline_lisa') {
    if (!idOk(t.id)) return { ok: false, veateade: 'Vigane rea id' };
    let v = t.valjad || {};
    if (tyyp === 'tavaline_lisa') {
      const tv = await c.query('SELECT * FROM pere_tavalised WHERE id=$1 AND leibkond_id=$2', [parseInt(t.tavaline_id, 10) || 0, lk]);
      if (!tv.rows.length) return { ok: false, veateade: 'Tavalist kaupa ei leitud' };
      v = { nimi: tv.rows[0].nimi, kogus: tv.rows[0].kogus, yhik: tv.rows[0].yhik, kategooria: tv.rows[0].kategooria };
    }
    const nimi = tekst(v.nimi, 80);
    if (!nimi) return { ok: false, veateade: 'Kauba nimi puudub' };
    const n = P.norm(nimi);
    const olemas = await c.query('SELECT * FROM pere_kaubad WHERE id=$1', [t.id]);
    if (olemas.rows.length) {
      if (olemas.rows[0].leibkond_id !== lk) return { ok: false, veateade: 'Vigane rea id' };
      return { ok: true, juba: true, rida: kaupJson(olemas.rows[0]) };   // sama rida juba saadetud (nt võrgu taastumisel)
    }
    // „Ära liida eri variante ega ühikuid vaikimisi“: sama nimega ostmata rida -> näita olemasolevat, ära lisa uut
    if (t.kontrolli_olemas !== false) {
      const sama = await c.query('SELECT * FROM pere_kaubad WHERE leibkond_id=$1 AND nimi_norm=$2 AND NOT ostetud AND NOT kustutatud LIMIT 1', [lk, n]);
      if (sama.rows.length) return { ok: true, olemas: kaupJson(sama.rows[0]) };
    }
    const kat = P.KATEGOORIAD.includes(v.kategooria) ? v.kategooria : P.kategooria(nimi, await opitud(c, lk));
    const r = await c.query(`INSERT INTO pere_kaubad (id, leibkond_id, nimi, nimi_norm, kogus, yhik, markus, kategooria, lisas)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [t.id, lk, nimi, n, kogusVoi(v.kogus), tekst(v.yhik, 10), tekst(v.markus, 120), kat, kes]);
    muutused.push(kaupJson(r.rows[0]));
    return { ok: true, rida: kaupJson(r.rows[0]), uus: true };
  }
  if (tyyp === 'muuda' || tyyp === 'ostetud' || tyyp === 'kustuta') {
    if (!idOk(t.id)) return { ok: false, veateade: 'Vigane rea id' };
    const cur = await c.query('SELECT * FROM pere_kaubad WHERE id=$1 AND leibkond_id=$2 FOR UPDATE', [t.id, lk]);
    if (!cur.rows.length) return { ok: false, veateade: 'Rida ei leitud', puudub: true };
    const sets = [], vals = [];
    const pane = (veerg, v) => { vals.push(v); sets.push(`${veerg}=$${vals.length}`); };
    if (tyyp === 'muuda') {
      const v = t.valjad || {};
      // Ainult saadetud väljad — teise inimese samaaegne muudatus teisel väljal jääb alles
      if ('nimi' in v) { const nimi = tekst(v.nimi, 80); if (!nimi) return { ok: false, veateade: 'Kauba nimi puudub' }; pane('nimi', nimi); pane('nimi_norm', P.norm(nimi)); }
      if ('kogus' in v) pane('kogus', kogusVoi(v.kogus));
      if ('yhik' in v) pane('yhik', tekst(v.yhik, 10));
      if ('markus' in v) pane('markus', tekst(v.markus, 120));
      if ('kategooria' in v && P.KATEGOORIAD.includes(v.kategooria)) {
        pane('kategooria', v.kategooria);
        await c.query(`INSERT INTO pere_opitud (leibkond_id, nimi_norm, kategooria) VALUES ($1,$2,$3)
          ON CONFLICT (leibkond_id, nimi_norm) DO UPDATE SET kategooria=EXCLUDED.kategooria`, [lk, cur.rows[0].nimi_norm, v.kategooria]);
      }
    } else if (tyyp === 'ostetud') {
      const o = !!t.ostetud;
      pane('ostetud', o); pane('ostetud_aeg', o ? new Date() : null); pane('ostetud_kes', o ? kes : null);
    } else {
      pane('kustutatud', true);
    }
    if (!sets.length) return { ok: true, rida: kaupJson(cur.rows[0]) };
    vals.push(t.id);
    const r = await c.query(`UPDATE pere_kaubad SET ${sets.join(', ')}, muudetud=NOW(), versioon=versioon+1 WHERE id=$${vals.length} RETURNING *`, vals);
    muutused.push(kaupJson(r.rows[0]));
    return { ok: true, rida: kaupJson(r.rows[0]) };
  }
  if (tyyp === 'eemalda_ostetud') {
    // Ainult need ostetud read, mida kasutaja nägi (ids), et teise inimese äsja märgitud rida kogemata ei kaoks.
    const ids = Array.isArray(t.ids) ? t.ids.filter(idOk).slice(0, 500) : null;
    const r = ids
      ? await c.query(`UPDATE pere_kaubad SET kustutatud=true, muudetud=NOW(), versioon=versioon+1
          WHERE leibkond_id=$1 AND ostetud AND NOT kustutatud AND id = ANY($2) RETURNING *`, [lk, ids])
      : await c.query(`UPDATE pere_kaubad SET kustutatud=true, muudetud=NOW(), versioon=versioon+1
          WHERE leibkond_id=$1 AND ostetud AND NOT kustutatud RETURNING *`, [lk]);
    r.rows.forEach(x => muutused.push(kaupJson(x)));
    return { ok: true, eemaldatud: r.rows.length };
  }
  return { ok: false, veateade: 'Tundmatu toiming' };
}

// Toimingute rakendamine — ühine rakenduse (/toimingud) ja ChatGPT liidese (mcp-pere.js) jaoks, et mõlemad käiksid
// täpselt sama tee kaudu: sama topeltkaitse (op_id + sama nimega ostmata rida), reaalajas uuendus teistele seadmetele ja teavitus.
// req peab sisaldama: lk (leibkonna id), liige.nimi, kasutaja.kasutaja.
async function teeToimingud(req, toimingud) {
  const list = Array.isArray(toimingud) ? toimingud.slice(0, 100) : [];
  const tulemused = [];
  const muutused = [];
  for (const t of list) {
    if (!t || !opOk(t.op_id)) { tulemused.push({ op_id: t && t.op_id, ok: false, veateade: 'Vigane toiming' }); continue; }
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      // Üks muudatus korraga ühe pere nimekirjas (topeltridade kaitse, nt kaks telefoni lisavad sama kauba)
      await c.query('SELECT pg_advisory_xact_lock(7311, $1)', [req.lk]);
      const vana = await c.query('SELECT tulemus FROM pere_toimingud WHERE op_id=$1', [t.op_id]);
      if (vana.rows.length) {
        await c.query('ROLLBACK');
        tulemused.push(Object.assign({ op_id: t.op_id, korduv: true }, vana.rows[0].tulemus || { ok: true }));
        continue;
      }
      const omad = [];
      const tul = await rakendaToiming(c, req, t, omad);
      await c.query('INSERT INTO pere_toimingud (op_id, leibkond_id, tulemus) VALUES ($1,$2,$3)', [t.op_id, req.lk, JSON.stringify(tul)]);
      await c.query('COMMIT');
      muutused.push.apply(muutused, omad);
      tulemused.push(Object.assign({ op_id: t.op_id }, tul));
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      console.error('Pere toiming:', e.message);
      tulemused.push({ op_id: t.op_id, ok: false, veateade: 'Serveri viga', proovi_uuesti: true });
    } finally { c.release(); }
  }
  if (muutused.length) saada(req.lk, 'read', { read: muutused, kes: req.liige.nimi });
  const uued = tulemused.filter(x => x.uus && x.rida && !x.korduv).map(x => x.rida.nimi);
  if (uued.length) kogunesTeavitus(req.lk, req.kasutaja.kasutaja, req.liige.nimi, uued);
  return tulemused.map(x => { const y = Object.assign({}, x); delete y.uus; return y; });
}
router.post('/toimingud', noudaLiige, async (req, res) => {
  res.json({ ok: true, tulemused: await teeToimingud(req, req.body.toimingud) });
});

// „Meie tavalised“ — püsikaubad, mida saab ühe puudutusega lisada
router.post('/tavalised', noudaLiige, async (req, res) => {
  const nimi = tekst(req.body.nimi, 80);
  if (!nimi) return res.json({ ok: false, veateade: 'Nimi puudub' });
  const kat = P.KATEGOORIAD.includes(req.body.kategooria) ? req.body.kategooria : P.kategooria(nimi, await opitud(pool, req.lk));
  const r = await pool.query(`INSERT INTO pere_tavalised (leibkond_id, nimi, nimi_norm, kogus, yhik, kategooria) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (leibkond_id, nimi_norm) DO UPDATE SET kogus=EXCLUDED.kogus, yhik=EXCLUDED.yhik RETURNING id`,
    [req.lk, nimi, P.norm(nimi), kogusVoi(req.body.kogus), tekst(req.body.yhik, 10), kat]);
  saada(req.lk, 'tavalised', {});
  res.json({ ok: true, id: r.rows[0].id });
});
router.delete('/tavalised/:id', noudaLiige, async (req, res) => {
  await pool.query('DELETE FROM pere_tavalised WHERE id=$1 AND leibkond_id=$2', [parseInt(req.params.id, 10) || 0, req.lk]);
  saada(req.lk, 'tavalised', {});
  res.json({ ok: true });
});

// ── 2. KODUVARU ─────────────────────────────────────────────────────────
function varuJson(r, nyyd) {
  const v = { id: r.id, nimi: r.nimi, kogus: r.kogus == null ? null : Number(r.kogus), yhik: r.yhik, olek: r.olek,
    kontroll_paevi: r.kontroll_paevi, viimati_kontrollitud: r.viimati_kontrollitud,
    paki_kuupaev: r.paki_kuupaev ? new Date(r.paki_kuupaev).toISOString().slice(0, 10) : null, kategooria: r.kategooria, muudetud: r.muudetud };
  v.tegelik_olek = P.varuOlek(v, nyyd || Date.now());
  return v;
}
async function varuList(lk) {
  const r = await pool.query('SELECT * FROM pere_varu WHERE leibkond_id=$1 ORDER BY kategooria, nimi', [lk]);
  const nyyd = Date.now();
  return r.rows.map(x => varuJson(x, nyyd));
}
router.get('/varu', noudaLiige, async (req, res) => {
  const [varu, tsekid] = await Promise.all([
    varuList(req.lk),
    pool.query(`SELECT id, tyyp, pood, to_char(kuupaev,'YYYY-MM-DD') AS kuupaev, olek, valitud, loodud FROM pere_tsekid
      WHERE leibkond_id=$1 AND olek IN ('ootab','ulevaatusel') AND loodud > NOW() - INTERVAL '60 days' ORDER BY loodud DESC`, [req.lk])
  ]);
  res.json({ ok: true, varu, tellimused: tsekid.rows.map(t => ({ id: t.id, tyyp: t.tyyp, pood: t.pood, kuupaev: t.kuupaev, olek: t.olek,
    tooteid: Array.isArray(t.valitud) ? t.valitud.length : 0, tooted: (Array.isArray(t.valitud) ? t.valitud : []).map(x => x.nimi).slice(0, 8) })) });
});
// Lisab või uuendab ühe varu rea (sama nimi = sama rida, varu ei duubeldu)
async function varuLisa(c, lk, v, liida) {
  const nimi = tekst(v.nimi, 80);
  if (!nimi) return null;
  const n = P.norm(nimi);
  const kogus = kogusVoi(v.kogus), yhik = tekst(v.yhik, 10);
  const cur = await c.query('SELECT * FROM pere_varu WHERE leibkond_id=$1 AND nimi_norm=$2 FOR UPDATE', [lk, n]);
  if (cur.rows.length) {
    const r = cur.rows[0];
    let uusKogus = kogus;
    // Uus ost juurde: kui varu on olemas ja ühik sama, liidame; muidu uus kogus (või teadmata)
    if (liida && kogus != null && r.kogus != null && r.olek === 'olemas' && r.yhik === yhik) uusKogus = Number(r.kogus) + kogus;
    const u = await c.query(`UPDATE pere_varu SET kogus=$1, yhik=$2, olek='olemas', viimati_kontrollitud=NOW(), muudetud=NOW() WHERE id=$3 RETURNING *`,
      [uusKogus, kogus != null ? yhik : (uusKogus == null ? '' : r.yhik), r.id]);
    return u.rows[0];
  }
  const kat = P.KATEGOORIAD.includes(v.kategooria) ? v.kategooria : P.kategooria(nimi, await opitud(c, lk));
  const kp = v.kontroll_paevi ? Math.max(1, Math.min(365, parseInt(v.kontroll_paevi, 10) || 0)) || null : null;
  const i = await c.query(`INSERT INTO pere_varu (leibkond_id, nimi, nimi_norm, kogus, yhik, olek, kontroll_paevi, paki_kuupaev, kategooria)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [lk, nimi, n, kogus, kogus != null ? yhik : '', ['olemas', 'kontrolli', 'otsas'].includes(v.olek) ? v.olek : 'olemas', kp, puhasKuupaev(v.paki_kuupaev) || null, kat]);
  return i.rows[0];
}
router.post('/varu', noudaLiige, async (req, res) => {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await varuLisa(c, req.lk, req.body || {}, false);
    if (!r) { await c.query('ROLLBACK'); return res.json({ ok: false, veateade: 'Nimi puudub' }); }
    await c.query('COMMIT');
    saada(req.lk, 'varu', {});
    res.json({ ok: true, rida: varuJson(r) });
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
});
router.patch('/varu/:id', noudaLiige, async (req, res) => {
  const b = req.body || {};
  const sets = [], vals = [];
  const pane = (veerg, v) => { vals.push(v); sets.push(`${veerg}=$${vals.length}`); };
  if ('olek' in b) {
    if (!['olemas', 'kontrolli', 'otsas'].includes(b.olek)) return res.json({ ok: false, veateade: 'Vigane olek' });
    pane('olek', b.olek);
    if (b.olek === 'olemas') sets.push('viimati_kontrollitud=NOW()');   // „Olemas“ vajutus = keegi kontrollis
    if (b.olek === 'otsas') { pane('kogus', null); }
  }
  if ('kogus' in b) { pane('kogus', kogusVoi(b.kogus)); }
  if ('yhik' in b) pane('yhik', tekst(b.yhik, 10));
  if ('nimi' in b) { const nimi = tekst(b.nimi, 80); if (nimi) { pane('nimi', nimi); pane('nimi_norm', P.norm(nimi)); } }
  if ('kontroll_paevi' in b) pane('kontroll_paevi', b.kontroll_paevi ? Math.max(1, Math.min(365, parseInt(b.kontroll_paevi, 10) || 1)) : null);
  if ('paki_kuupaev' in b) pane('paki_kuupaev', puhasKuupaev(b.paki_kuupaev) || null);
  if ('kategooria' in b && P.KATEGOORIAD.includes(b.kategooria)) pane('kategooria', b.kategooria);
  if (!sets.length) return res.json({ ok: false, veateade: 'Midagi ei muudetud' });
  vals.push(parseInt(req.params.id, 10) || 0, req.lk);
  try {
    const r = await pool.query(`UPDATE pere_varu SET ${sets.join(', ')}, muudetud=NOW() WHERE id=$${vals.length - 1} AND leibkond_id=$${vals.length} RETURNING *`, vals);
    if (!r.rows.length) return res.json({ ok: false, veateade: 'Toodet ei leitud' });
    saada(req.lk, 'varu', {});
    res.json({ ok: true, rida: varuJson(r.rows[0]) });
  } catch (e) {
    if (e.code === '23505') return res.json({ ok: false, veateade: 'Sellise nimega toode on varus juba olemas' });
    throw e;
  }
});
router.delete('/varu/:id', noudaLiige, async (req, res) => {
  await pool.query('DELETE FROM pere_varu WHERE id=$1 AND leibkond_id=$2', [parseInt(req.params.id, 10) || 0, req.lk]);
  saada(req.lk, 'varu', {});
  res.json({ ok: true });
});

// ── Tšekk / e-poe tellimus -> koduvaru ──
const TSEKI_JUHIS = `Sa loed poe tšekki või e-poe tellimuse kinnitust ühe Eesti pere koduvaru jaoks.
Vasta AINULT JSON-objektiga, ilma muu tekstita:
{"tyyp": "pood" või "epood" (epood = e-poe tellimus/tellimuse kinnitus, mida pole veel kätte saadud),
 "pood": "<poe nimi>", "kuupaev": "AAAA-KK-PP", "kellaaeg": "TT:MM" või "", "tellimuse_nr": "<nr või tühi>", "kokku": <lõppsumma numbrina>,
 "read": [{"nimi": "<lühike tavaline tootenimi eesti keeles, nt 'Piim' või 'Hapukoor 20%'>", "kogus": <number või null>, "yhik": "l"|"ml"|"kg"|"g"|"tk"|"pk"|"",
           "toit": true/false (kas toit, jook või muu köögikaup), "kindel": true/false}]}
Reeglid:
- Kirjuta igast tšeki tootereast üks rida. Allahindlused, pandid, kilekotid, makse- ja kaardiread jäta välja.
- "kogus" ja "yhik" pane ainult siis, kui need on tšekilt või tootenimest selgelt näha (nt "Piim 2,5% 1L" -> kogus 1, yhik "l"; "Munad 10tk" -> 10, "tk"; kaalukaup 0,532 kg -> 0.532, "kg"). Kui ei tea, pane null ja "".
- Kui sama toodet osteti mitu tükki (nt "2 x Piim 1L"), siis kogus = kokku (2, "l").
- "kindel": false, kui nimi on lühendatud nii, et ei saa aru, mis toode see on, või kogus on ebaselge.
- Säilivusaega ära pane ega tuleta.`;

router.post('/tsekk/loe', noudaLiige, aiFailid(upload), async (req, res) => {
  if (!req.file) return res.json({ ok: false, veateade: 'Vali tšeki pilt või PDF' });
  const rasi = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
  const sama = await pool.query(`SELECT id, olek, to_char(loodud,'DD.MM') AS kp FROM pere_tsekid WHERE leibkond_id=$1 AND rasi=$2 AND olek<>'loobutud'`, [req.lk, rasi]);
  if (sama.rows.length) return res.json({ ok: false, duplikaat: true, veateade: `See tšekk on juba lisatud (${sama.rows[0].kp}). Koduvaru ei duubeldata.`, tsekk_id: sama.rows[0].id, olek: sama.rows[0].olek });
  const piir = await pool.query(`SELECT COUNT(*)::int AS n FROM pere_ai_logi WHERE leibkond_id=$1 AND aeg > NOW() - INTERVAL '24 hours'`, [req.lk]);
  if (piir.rows[0].n >= AI_PIIR_PAEVAS) return res.json({ ok: false, veateade: 'Tänane tšekilugemiste piir on täis — proovi homme uuesti.' });
  await pool.query('INSERT INTO pere_ai_logi (leibkond_id) VALUES ($1)', [req.lk]);
  const l = await loeDokument(req, TSEKI_JUHIS, { maxTokens: 3000 });
  if (!l.ok) return res.json({ ok: false, veateade: l.veateade });
  const v = l.valjad || {};
  const kuupaev = puhasKuupaev(v.kuupaev) || null;
  const pood = tekst(v.pood, 80);
  const tyyp = v.tyyp === 'epood' ? 'epood' : 'pood';
  // Sama ost teise pildina: poe nimi + kuupäev + kellaaeg + summa, e-poel tellimuse number
  const nr = tekst(v.tellimuse_nr, 40);
  const kokku = arv(v.kokku);
  let sormejalg = null;
  if (nr) sormejalg = crypto.createHash('sha256').update('nr|' + P.norm(pood) + '|' + nr).digest('hex');
  else if (pood && kuupaev && kokku > 0) sormejalg = crypto.createHash('sha256').update([P.norm(pood), kuupaev, tekst(v.kellaaeg, 5), kokku.toFixed(2)].join('|')).digest('hex');
  if (sormejalg) {
    const s = await pool.query(`SELECT id, olek, to_char(loodud,'DD.MM') AS kp FROM pere_tsekid WHERE leibkond_id=$1 AND sormejalg=$2 AND olek<>'loobutud'`, [req.lk, sormejalg]);
    if (s.rows.length) return res.json({ ok: false, duplikaat: true, veateade: `See ost on juba lisatud (${s.rows[0].kp}). Koduvaru ei duubeldata.`, tsekk_id: s.rows[0].id, olek: s.rows[0].olek });
  }
  const read = (Array.isArray(v.read) ? v.read : []).slice(0, 150).map(r => {
    const nimi = tekst(r && r.nimi, 80);
    const kogus = kogusVoi(r && r.kogus);
    return { nimi, kogus, yhik: kogus != null ? tekst(r && r.yhik, 10) : '', toit: r && r.toit !== false, kindel: !!(r && r.kindel !== false && nimi) };
  }).filter(r => r.nimi);
  try {
    const ins = await pool.query(`INSERT INTO pere_tsekid (leibkond_id, rasi, sormejalg, tyyp, pood, kuupaev, read, lisas)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [req.lk, rasi, sormejalg, tyyp, pood, kuupaev, JSON.stringify(read), req.liige.nimi]);
    res.json({ ok: true, tsekk: { id: ins.rows[0].id, tyyp, pood, kuupaev, read } });
  } catch (e) {
    if (e.code === '23505') return res.json({ ok: false, duplikaat: true, veateade: 'See tšekk on juba lisatud. Koduvaru ei duubeldata.' });
    throw e;
  }
});
async function kandaVarusse(c, lk, read) {
  const tulem = [];
  for (const r of read) { const x = await varuLisa(c, lk, r, true); if (x) tulem.push(x.nimi); }
  return tulem;
}
function puhastaValitud(list) {
  return (Array.isArray(list) ? list : []).slice(0, 150).map(r => {
    const kogus = kogusVoi(r && r.kogus);
    return { nimi: tekst(r && r.nimi, 80), kogus, yhik: kogus != null ? tekst(r && r.yhik, 10) : '' };
  }).filter(r => r.nimi);
}
// Kasutaja kinnitab ülevaadatud read. Poe tšekk -> kohe varusse. E-poe tellimus -> ootab, kuni „Kaup jõudis koju“.
router.post('/tsekk/:id/kinnita', noudaLiige, async (req, res) => {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const t = await c.query('SELECT * FROM pere_tsekid WHERE id=$1 AND leibkond_id=$2 FOR UPDATE', [parseInt(req.params.id, 10) || 0, req.lk]);
    if (!t.rows.length) { await c.query('ROLLBACK'); return res.json({ ok: false, veateade: 'Tšekki ei leitud' }); }
    const ts = t.rows[0];
    if (ts.olek === 'lisatud') { await c.query('ROLLBACK'); return res.json({ ok: true, juba: true, veateade: 'Need tooted on juba koduvarus.' }); }
    if (ts.olek !== 'ulevaatusel') { await c.query('ROLLBACK'); return res.json({ ok: false, veateade: 'Seda tšekki enam muuta ei saa' }); }
    const valitud = puhastaValitud(req.body.read);
    const tyyp = req.body.tyyp === 'epood' ? 'epood' : (req.body.tyyp === 'pood' ? 'pood' : ts.tyyp);
    if (tyyp === 'epood' && !req.body.kohal) {
      await c.query(`UPDATE pere_tsekid SET olek='ootab', tyyp='epood', valitud=$1 WHERE id=$2`, [JSON.stringify(valitud), ts.id]);
      await c.query('COMMIT');
      saada(req.lk, 'varu', {});
      return res.json({ ok: true, ootab: true });
    }
    const lisatud = await kandaVarusse(c, req.lk, valitud);
    await c.query(`UPDATE pere_tsekid SET olek='lisatud', tyyp=$1, valitud=$2, lisatud=NOW() WHERE id=$3`, [tyyp, JSON.stringify(valitud), ts.id]);
    await c.query('COMMIT');
    saada(req.lk, 'varu', {});
    res.json({ ok: true, lisatud });
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
});
router.post('/tsekk/:id/kohale', noudaLiige, async (req, res) => {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const t = await c.query('SELECT * FROM pere_tsekid WHERE id=$1 AND leibkond_id=$2 FOR UPDATE', [parseInt(req.params.id, 10) || 0, req.lk]);
    if (!t.rows.length) { await c.query('ROLLBACK'); return res.json({ ok: false, veateade: 'Tellimust ei leitud' }); }
    const ts = t.rows[0];
    if (ts.olek === 'lisatud') { await c.query('ROLLBACK'); return res.json({ ok: true, juba: true }); }
    if (ts.olek !== 'ootab') { await c.query('ROLLBACK'); return res.json({ ok: false, veateade: 'Tellimus pole kinnitamist ootel' }); }
    const lisatud = await kandaVarusse(c, req.lk, puhastaValitud(ts.valitud));
    await c.query(`UPDATE pere_tsekid SET olek='lisatud', lisatud=NOW() WHERE id=$1`, [ts.id]);
    await c.query('COMMIT');
    saada(req.lk, 'varu', {});
    res.json({ ok: true, lisatud });
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
});
router.post('/tsekk/:id/loobu', noudaLiige, async (req, res) => {
  await pool.query(`UPDATE pere_tsekid SET olek='loobutud' WHERE id=$1 AND leibkond_id=$2 AND olek IN ('ulevaatusel','ootab')`, [parseInt(req.params.id, 10) || 0, req.lk]);
  saada(req.lk, 'varu', {});
  res.json({ ok: true });
});

// ── 3. PERE MAITSED JA ÕHTUSÖÖK ─────────────────────────────────────────
// Kataloogi road perele. Olemasolevat (ka peidetud või ise muudetud) rooga sama nimega ei lisata ega muudeta —
// varasematele kataloogiroogadele lisatakse ainult kategooriad, kui need puudusid.
async function lisaKataloog(c, lk) {
  const olemas = await c.query('SELECT id, LOWER(nimi) AS n, kategooriad, juhis FROM pere_road WHERE leibkond_id=$1', [lk]);
  const kaart = new Map(olemas.rows.map(r => [r.n, r]));
  for (const r of KATALOOG) {
    const o = kaart.get(r.nimi.toLowerCase());
    if (o) {
      if (!o.kategooriad || !o.kategooriad.length) await c.query(`UPDATE pere_road SET kategooriad=$1, allikas='kataloog' WHERE id=$2`, [r.kategooriad, o.id]);
      // Valmistamisjuhis ainult siis, kui roal seda veel pole (pere enda kirjutatud juhist üle ei kirjutata)
      if (!o.juhis && r.juhis) await c.query('UPDATE pere_road SET juhis=$1 WHERE id=$2', [r.juhis, o.id]);
      continue;
    }
    await c.query(`INSERT INTO pere_road (leibkond_id, nimi, aeg_min, portsjonid, koostis, kategooriad, allikas, juhis) VALUES ($1,$2,$3,$4,$5,$6,'kataloog',$7)`,
      [lk, r.nimi, r.aeg_min, r.portsjonid || 4, JSON.stringify(r.koostis), r.kategooriad, r.juhis]);
  }
  await c.query('UPDATE pere_leibkonnad SET kataloog_versioon=$1 WHERE id=$2', [KATALOOG_VERSIOON, lk]);
}
async function kataloogAjakohaseks(lk) {
  const v = await pool.query('SELECT kataloog_versioon FROM pere_leibkonnad WHERE id=$1', [lk]);
  if (!v.rows.length || v.rows[0].kataloog_versioon >= KATALOOG_VERSIOON) return;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(7312, $1)', [lk]);
    const v2 = await c.query('SELECT kataloog_versioon FROM pere_leibkonnad WHERE id=$1', [lk]);
    if (v2.rows[0].kataloog_versioon < KATALOOG_VERSIOON) await lisaKataloog(c, lk);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}
function inimeneJson(r, kas) {
  return { id: r.id, nimi: r.nimi, laps: r.laps, mina: !!(kas && r.kasutaja === kas), taiskasvanu: !!r.kasutaja,
    lemmikud: r.lemmikud || [], ei_meeldi: r.ei_meeldi || [], ei_tohi: r.ei_tohi || [] };
}
async function roadJaTehtud(lk) {
  const [road, tehtud] = await Promise.all([
    pool.query('SELECT * FROM pere_road WHERE leibkond_id=$1 AND aktiivne ORDER BY nimi', [lk]),
    pool.query(`SELECT id, roog_id, to_char(kuupaev,'YYYY-MM-DD') AS kuupaev, kes, kommentaar, hinne, analuus, lahendatud FROM pere_tehtud
      WHERE leibkond_id=$1 AND (kuupaev > CURRENT_DATE - 120 OR (kommentaar IS NOT NULL AND NOT lahendatud)) ORDER BY kuupaev DESC, id DESC`, [lk])
  ]);
  return road.rows.map(r => {
    const t = tehtud.rows.filter(x => x.roog_id === r.id);
    const markused = t.filter(x => !x.lahendatud && (x.kommentaar || (x.analuus && x.analuus.probleemid && x.analuus.probleemid.length)));
    return { id: r.id, nimi: r.nimi, aeg_min: r.aeg_min, portsjonid: r.portsjonid, koostis: r.koostis || [], sagedus: r.sagedus,
      kategooriad: r.kategooriad || [], allikas: r.allikas, link: r.link, juhis: r.juhis,
      tehtud: t.filter(x => x.kuupaev).map(x => x.kuupaev), tehtud_kirjed: t.slice(0, 5), markused: markused.slice(0, 5) };
  });
}
router.get('/maitsed', noudaLiige, async (req, res) => {
  await kataloogAjakohaseks(req.lk);
  const [inim, road, plaan] = await Promise.all([
    pool.query('SELECT * FROM pere_inimesed WHERE leibkond_id=$1 ORDER BY laps, nimi', [req.lk]),
    roadJaTehtud(req.lk),
    plaanList(req.lk)
  ]);
  const t = tana();
  res.json({ ok: true, tana: t, inimesed: inim.rows.map(r => inimeneJson(r, req.kasutaja.kasutaja)),
    road: road.map(r => Object.assign(r, { seis: P.sagedusSeis(r.sagedus, r.tehtud, t), viimati: P.viimatiTehtud(r.tehtud) })),
    sagedused: P.SAGEDUSED, kategooriad: P.ROA_KATEGOORIAD, plaan });
});
// Täiskasvanu muudab oma profiili ja lasteprofiile. Teise täiskasvanu profiili muuta ei saa.
async function inimeneLubatud(req, id) {
  const r = await pool.query('SELECT * FROM pere_inimesed WHERE id=$1 AND leibkond_id=$2', [id, req.lk]);
  if (!r.rows.length) return null;
  const x = r.rows[0];
  // Kontota profiile (lapsed ja kontota täiskasvanud) muudab iga pereliige; kontoga täiskasvanu profiili ainult tema ise
  return (!x.kasutaja || x.kasutaja === req.kasutaja.kasutaja) ? x : false;
}
router.post('/inimesed', noudaLiige, async (req, res) => {
  const b = req.body || {};
  const nimi = tekst(b.nimi, 60);
  if (!nimi) return res.json({ ok: false, veateade: 'Nimi puudub' });
  const laps = !!b.laps;
  try {
    const r = await pool.query(`INSERT INTO pere_inimesed (leibkond_id, nimi, kasutaja, laps, lemmikud, ei_meeldi, ei_tohi) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.lk, nimi, (laps || b.kontota) ? null : req.kasutaja.kasutaja, laps, loendVoi(b.lemmikud), loendVoi(b.ei_meeldi), loendVoi(b.ei_tohi)]);
    saada(req.lk, 'maitsed', {});
    res.json({ ok: true, inimene: inimeneJson(r.rows[0], req.kasutaja.kasutaja) });
  } catch (e) {
    if (e.code === '23505') return res.json({ ok: false, veateade: 'Sinu profiil on juba olemas — muuda seda' });
    throw e;
  }
});
router.patch('/inimesed/:id', noudaLiige, async (req, res) => {
  const x = await inimeneLubatud(req, parseInt(req.params.id, 10) || 0);
  if (x === null) return res.json({ ok: false, veateade: 'Profiili ei leitud' });
  if (x === false) return res.status(403).json({ ok: false, veateade: 'Teise täiskasvanu profiili saab muuta ainult tema ise' });
  const b = req.body || {};
  const sets = [], vals = [];
  const pane = (veerg, v) => { vals.push(v); sets.push(`${veerg}=$${vals.length}`); };
  if ('nimi' in b && tekst(b.nimi, 60)) pane('nimi', tekst(b.nimi, 60));
  ['lemmikud', 'ei_meeldi', 'ei_tohi'].forEach(k => { if (k in b) pane(k, loendVoi(b[k])); });
  if ('laps' in b && !x.kasutaja) pane('laps', !!b.laps);   // laps <-> täiskasvanu (kontoga profiil on alati täiskasvanu)
  if (!sets.length) return res.json({ ok: false, veateade: 'Midagi ei muudetud' });
  vals.push(x.id);
  const r = await pool.query(`UPDATE pere_inimesed SET ${sets.join(', ')}, muudetud=NOW() WHERE id=$${vals.length} RETURNING *`, vals);
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true, inimene: inimeneJson(r.rows[0], req.kasutaja.kasutaja) });
});
// „See olen mina“: kontota profiil (nt Ralfi tehtud „Liisu“) seotakse liitunud pereliikme kontoga — teist profiili ei teki
router.post('/inimesed/:id/mina', noudaLiige, async (req, res) => {
  const oma = await pool.query('SELECT id FROM pere_inimesed WHERE leibkond_id=$1 AND kasutaja=$2', [req.lk, req.kasutaja.kasutaja]);
  if (oma.rows.length) return res.json({ ok: false, veateade: 'Sinu kontoga on juba seotud profiil' });
  const r = await pool.query(`UPDATE pere_inimesed SET kasutaja=$1, laps=false, muudetud=NOW() WHERE id=$2 AND leibkond_id=$3 AND kasutaja IS NULL RETURNING *`,
    [req.kasutaja.kasutaja, parseInt(req.params.id, 10) || 0, req.lk]);
  if (!r.rows.length) return res.json({ ok: false, veateade: 'Seda profiili ei saa enda omaks siduda' });
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true, inimene: inimeneJson(r.rows[0], req.kasutaja.kasutaja) });
});
router.delete('/inimesed/:id', noudaLiige, async (req, res) => {
  const x = await inimeneLubatud(req, parseInt(req.params.id, 10) || 0);
  if (!x) return res.json({ ok: false, veateade: x === false ? 'Teise täiskasvanu profiili kustutada ei saa' : 'Profiili ei leitud' });
  await pool.query('DELETE FROM pere_inimesed WHERE id=$1', [x.id]);
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true });
});

function puhastaKoostis(list) {
  return (Array.isArray(list) ? list : []).slice(0, 40).map(k => ({
    nimi: tekst(k && k.nimi, 60), kogus: kogusVoi(k && k.kogus), yhik: tekst(k && k.yhik, 10),
    vasted: loendVoi(k && k.vasted, 8), liit: !!(k && k.liit), kontrollitud: !!(k && k.kontrollitud),
    sisaldab: loendVoi(k && k.sisaldab, 15), eraldatav: !!(k && k.eraldatav), pohi: !(k && k.pohi === false)
  })).filter(k => k.nimi);
}
function puhastaKategooriad(v) {
  const lubatud = P.ROA_KATEGOORIAD.map(k => k.id).filter(k => k !== 'kiire');
  return (Array.isArray(v) ? v : String(v || '').split(',')).map(x => String(x).trim()).filter(x => lubatud.includes(x)).slice(0, 6);
}
router.post('/road', noudaLiige, async (req, res) => {
  const b = req.body || {};
  const nimi = tekst(b.nimi, 80);
  if (!nimi) return res.json({ ok: false, veateade: 'Roa nimi puudub' });
  const r = await pool.query(`INSERT INTO pere_road (leibkond_id, nimi, aeg_min, portsjonid, koostis, sagedus, kategooriad, allikas, link, juhis)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [req.lk, nimi, parseInt(b.aeg_min, 10) || null, Math.max(1, Math.min(20, parseInt(b.portsjonid, 10) || 4)), JSON.stringify(puhastaKoostis(b.koostis)),
      P.SAGEDUSED[b.sagedus] ? b.sagedus : 'piiranguta', puhastaKategooriad(b.kategooriad), b.allikas === 'link' ? 'link' : 'oma',
      /^https?:\/\//.test(String(b.link || '')) ? String(b.link).slice(0, 500) : null, b.juhis ? String(b.juhis).slice(0, 4000) : null]);
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true, id: r.rows[0].id });
});
router.patch('/road/:id', noudaLiige, async (req, res) => {
  const b = req.body || {};
  const sets = [], vals = [];
  const pane = (veerg, v) => { vals.push(v); sets.push(`${veerg}=$${vals.length}`); };
  if ('nimi' in b && tekst(b.nimi, 80)) pane('nimi', tekst(b.nimi, 80));
  if ('aeg_min' in b) pane('aeg_min', parseInt(b.aeg_min, 10) || null);
  if ('portsjonid' in b) pane('portsjonid', Math.max(1, Math.min(20, parseInt(b.portsjonid, 10) || 4)));
  if ('koostis' in b) pane('koostis', JSON.stringify(puhastaKoostis(b.koostis)));
  if ('sagedus' in b) { if (!P.SAGEDUSED[b.sagedus]) return res.json({ ok: false, veateade: 'Vigane sagedus' }); pane('sagedus', b.sagedus); }
  if ('aktiivne' in b) pane('aktiivne', !!b.aktiivne);
  if ('kategooriad' in b) pane('kategooriad', puhastaKategooriad(b.kategooriad));
  if ('juhis' in b) pane('juhis', b.juhis ? String(b.juhis).slice(0, 4000) : null);
  if ('link' in b) pane('link', /^https?:\/\//.test(String(b.link || '').trim()) ? String(b.link).trim().slice(0, 500) : null);   // „Meie retsept“, nt nami-nami link
  if (!sets.length) return res.json({ ok: false, veateade: 'Midagi ei muudetud' });
  vals.push(parseInt(req.params.id, 10) || 0, req.lk);
  const r = await pool.query(`UPDATE pere_road SET ${sets.join(', ')} WHERE id=$${vals.length - 1} AND leibkond_id=$${vals.length} RETURNING id`, vals);
  if (!r.rows.length) return res.json({ ok: false, veateade: 'Rooga ei leitud' });
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true });
});
// „Tegime seda“ — AINULT see läheb kordusena kirja (soovituse vaatamine ega ostunimekirja lisamine ei lähe)
router.post('/road/:id/tehtud', noudaLiige, async (req, res) => {
  const roog = await pool.query('SELECT id, koostis FROM pere_road WHERE id=$1 AND leibkond_id=$2', [parseInt(req.params.id, 10) || 0, req.lk]);
  if (!roog.rows.length) return res.json({ ok: false, veateade: 'Rooga ei leitud' });
  const t = tana();
  const kp = puhasKuupaev(req.body.kuupaev) || t;
  if (kp > t || P.paev(kp) < P.paev(t) - 30) return res.json({ ok: false, veateade: 'Vali kuupäev viimase 30 päeva seest' });
  const op = opOk(req.body.op_id) ? req.body.op_id : null;
  const kommentaar = tekst(req.body.kommentaar, 500) || null;
  const hinne = [1, 0, -1].includes(Number(req.body.hinne)) && req.body.hinne !== null && req.body.hinne !== '' ? Number(req.body.hinne) : null;
  const analuus = kommentaar ? P.analyysiKommentaar(kommentaar, roog.rows[0].koostis || []) : null;
  const r = await pool.query(`INSERT INTO pere_tehtud (leibkond_id, roog_id, kuupaev, kes, op_id, kommentaar, hinne, analuus) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (op_id) DO NOTHING RETURNING id`, [req.lk, roog.rows[0].id, kp, req.liige.nimi, op, kommentaar, hinne, analuus ? JSON.stringify(analuus) : null]);
  // Nädalamenüüst läheb üks selle roa rida maha (tehtud)
  if (r.rows.length) await pool.query(`DELETE FROM pere_plaan WHERE id = (SELECT id FROM pere_plaan WHERE leibkond_id=$1 AND roog_id=$2 ORDER BY id LIMIT 1)`, [req.lk, roog.rows[0].id]);
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true, id: r.rows.length ? r.rows[0].id : null, juba: !r.rows.length, analuus });
});
router.delete('/tehtud/:id', noudaLiige, async (req, res) => {
  await pool.query('DELETE FROM pere_tehtud WHERE id=$1 AND leibkond_id=$2', [parseInt(req.params.id, 10) || 0, req.lk]);
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true });
});

// Soovitused: „Kes täna söövad?“ + sööjate arv + ajapiir + koduvaru. Ainult valitud inimesed loevad.
router.post('/soovitused', noudaLiige, async (req, res) => {
  const ids = (Array.isArray(req.body.sojad) ? req.body.sojad : []).map(x => parseInt(x, 10)).filter(Boolean);
  if (!ids.length) return res.json({ ok: false, veateade: 'Vali, kes täna söövad' });
  await kataloogAjakohaseks(req.lk);
  const [inim, road, varu] = await Promise.all([
    pool.query('SELECT * FROM pere_inimesed WHERE leibkond_id=$1 AND id = ANY($2)', [req.lk, ids]),
    roadJaTehtud(req.lk),
    varuList(req.lk)
  ]);
  const sojad = inim.rows.map(r => inimeneJson(r));
  const aeg = parseInt(req.body.aeg, 10) || null;
  const t = tana();
  const valikud = { tana: t, aeg, varu: varu.map(v => Object.assign({}, v, { _olek: v.tegelik_olek })), nyyd: Date.now() };
  const kirjelda = (i) => ({ id: i.roog.id, nimi: i.roog.nimi, aeg_min: i.roog.aeg_min, silt: i.silt || null, olek: i.olek, kasitsi: i.kasitsi,
    lemmik: i.lemmik || [], kattuvus: i.kattuvus == null ? null : Math.round(i.kattuvus * 100), kohandused: i.sobivus.kohandused,
    ei_meeldi: i.sobivus.ei_meeldi, pohjused: i.sobivus.pohjused, viimati: i.viimati, sagedus: i.roog.sagedus, jargmine: i.sagedus.jargmine,
    kategooriad: i.roog.kategooriad || [], markusi: (i.roog.markused || []).length, allikas: i.roog.allikas });
  const sojaid = Math.max(1, Math.min(20, parseInt(req.body.sojaid, 10) || sojad.length));
  // „Üllata“: 3–4 sobivat rooga eri kategooriatest
  if (req.body.yllata) return res.json({ ok: true, sojaid, reziim: 'yllata', soovitused: P.yllata(road, sojad, valikud).map(kirjelda), koik: [] });
  // Kategooria (Supp, Kana, Liha …): kõik selle kategooria road, sobivad ees
  const kat = String(req.body.kategooria || '');
  if (kat && P.ROA_KATEGOORIAD.some(k => k.id === kat)) {
    return res.json({ ok: true, sojaid, reziim: 'kategooria', kategooria: kat, soovitused: [], koik: P.kategooriaValik(road, sojad, Object.assign({ kategooria: kat }, valikud)).map(kirjelda).map(x => Object.assign(x, { silt: null })) });
  }
  const s = P.soovitused(road, sojad, valikud);
  res.json({ ok: true, sojaid, reziim: 'soovitus', soovitused: s.soovitused.map(kirjelda),
    koik: s.koik.map(kirjelda).sort((a, b) => a.nimi.localeCompare(b.nimi, 'et')) });
});

// Roa vaade: valmistamisaeg ja iga koostisosa olek koduvaru järgi + kas on juba poenimekirjas
router.get('/road/:id', noudaLiige, async (req, res) => {
  const road = await roadJaTehtud(req.lk);
  const r = road.find(x => x.id === (parseInt(req.params.id, 10) || 0));
  if (!r) return res.json({ ok: false, veateade: 'Rooga ei leitud' });
  const ids = String(req.query.sojad || '').split(',').map(x => parseInt(x, 10)).filter(Boolean);
  const [varu, nimekiri, inim] = await Promise.all([
    varuList(req.lk),
    pool.query('SELECT id, nimi, nimi_norm, kogus, yhik FROM pere_kaubad WHERE leibkond_id=$1 AND NOT ostetud AND NOT kustutatud', [req.lk]),
    ids.length ? pool.query('SELECT * FROM pere_inimesed WHERE leibkond_id=$1 AND id = ANY($2)', [req.lk, ids]) : { rows: [] }
  ]);
  const sojaid = Math.max(1, Math.min(20, parseInt(req.query.sojaid, 10) || r.portsjonid));
  const v2 = varu.map(v => Object.assign({}, v, { _olek: v.tegelik_olek }));
  const nyyd = Date.now();
  const koostis = r.koostis.map(k => {
    const o = P.koostisOlek(k, v2, nyyd);
    const nimekirjas = nimekiri.rows.find(n => [k.nimi].concat(k.vasted || []).some(s => n.nimi_norm === P.norm(s) || P.sisaldabSona(n.nimi_norm, s)));
    return Object.assign({}, k, { kogus: P.skaleeri(k, r.portsjonid, sojaid), olek: o.olek, kysi: o.kysi,
      varu: o.varu ? { id: o.varu.id, nimi: o.varu.nimi, kogus: o.varu.kogus, yhik: o.varu.yhik } : null,
      nimekirjas: nimekirjas ? { id: nimekirjas.id, nimi: nimekirjas.nimi } : null });
  });
  const t = tana();
  res.json({ ok: true, roog: { id: r.id, nimi: r.nimi, aeg_min: r.aeg_min, portsjonid: r.portsjonid, sagedus: r.sagedus,
    viimati: P.viimatiTehtud(r.tehtud), seis: P.sagedusSeis(r.sagedus, r.tehtud, t), tehtud_kirjed: r.tehtud_kirjed,
    markused: r.markused, juhis: r.juhis, link: r.link, kategooriad: r.kategooriad, allikas: r.allikas },
    sojaid, koostis, sobivus: P.roaSobivus(r, inim.rows.map(x => inimeneJson(x))), tana: t });
});
// „Kas jagub?“ — Jagub: kasutaja kinnitas, et asi on kodus (varu „Olemas“, kontrollitud nüüd).
router.post('/varu-kinnita', noudaLiige, async (req, res) => {
  const nimi = tekst(req.body.nimi, 80);
  if (!nimi) return res.json({ ok: false, veateade: 'Nimi puudub' });
  const id = parseInt(req.body.varu_id, 10) || 0;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (id) {
      await c.query(`UPDATE pere_varu SET olek='olemas', viimati_kontrollitud=NOW(), muudetud=NOW() WHERE id=$1 AND leibkond_id=$2`, [id, req.lk]);
    } else {
      await varuLisa(c, req.lk, { nimi }, false);
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  saada(req.lk, 'varu', {});
  res.json({ ok: true });
});
// „Lisa puuduvad“ — kasutaja kinnitas, millised read poenimekirja lähevad. Topeltridu ei teki:
// sama nimega ostmata rida jäetakse vahele, op_id kaitseb topeltvajutuse eest.
router.post('/lisa-puuduvad', noudaLiige, async (req, res) => {
  const op = req.body.op_id;
  if (!opOk(op)) return res.json({ ok: false, veateade: 'Vigane päring' });
  const read = (Array.isArray(req.body.read) ? req.body.read : []).slice(0, 40);
  const c = await pool.connect();
  const muutused = [];
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(7311, $1)', [req.lk]);
    const vana = await c.query('SELECT tulemus FROM pere_toimingud WHERE op_id=$1', [op]);
    if (vana.rows.length) { await c.query('ROLLBACK'); return res.json(Object.assign({ korduv: true }, vana.rows[0].tulemus)); }
    const op2 = await opitud(c, req.lk);
    const lisatud = [], juba = [];
    for (const r of read) {
      const nimi = tekst(r && r.nimi, 80);
      if (!nimi) continue;
      const n = P.norm(nimi);
      const sama = await c.query('SELECT nimi FROM pere_kaubad WHERE leibkond_id=$1 AND nimi_norm=$2 AND NOT ostetud AND NOT kustutatud LIMIT 1', [req.lk, n]);
      if (sama.rows.length) { juba.push(sama.rows[0].nimi); continue; }
      const kogus = kogusVoi(r.kogus);
      const ins = await c.query(`INSERT INTO pere_kaubad (id, leibkond_id, nimi, nimi_norm, kogus, yhik, markus, kategooria, lisas)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [crypto.randomBytes(12).toString('hex'), req.lk, nimi.charAt(0).toUpperCase() + nimi.slice(1), n, kogus, kogus != null ? tekst(r.yhik, 10) : '',
          tekst(r.markus, 120), P.kategooria(nimi, op2), req.liige.nimi]);
      muutused.push(kaupJson(ins.rows[0]));
      lisatud.push(ins.rows[0].nimi);
    }
    const tul = { ok: true, lisatud, juba };
    await c.query('INSERT INTO pere_toimingud (op_id, leibkond_id, tulemus) VALUES ($1,$2,$3)', [op, req.lk, JSON.stringify(tul)]);
    await c.query('COMMIT');
    if (muutused.length) saada(req.lk, 'read', { read: muutused, kes: req.liige.nimi });
    if (lisatud.length) kogunesTeavitus(req.lk, req.kasutaja.kasutaja, req.liige.nimi, lisatud);
    res.json(tul);
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
});

// ── Kommentaarid: märkus lahendatud / retsepti muudatus ──
router.patch('/tehtud/:id', noudaLiige, async (req, res) => {
  const r = await pool.query('UPDATE pere_tehtud SET lahendatud=$1 WHERE id=$2 AND leibkond_id=$3 RETURNING id', [req.body.lahendatud !== false, parseInt(req.params.id, 10) || 0, req.lk]);
  if (!r.rows.length) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true });
});
// Kokk muudab retsepti kommentaari põhjal (nt sibul 1 tk -> 0,5 tk) ja märge loetakse lahendatuks
router.post('/road/:id/muudatus', noudaLiige, async (req, res) => {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await c.query('SELECT koostis FROM pere_road WHERE id=$1 AND leibkond_id=$2 FOR UPDATE', [parseInt(req.params.id, 10) || 0, req.lk]);
    if (!r.rows.length) { await c.query('ROLLBACK'); return res.json({ ok: false, veateade: 'Rooga ei leitud' }); }
    const koostis = r.rows[0].koostis || [];
    const k = koostis.find(x => P.norm(x.nimi) === P.norm(req.body.koostis));
    const uus = kogusVoi(req.body.uus);
    if (!k || uus == null) { await c.query('ROLLBACK'); return res.json({ ok: false, veateade: 'Koostisosa ei leitud' }); }
    k.kogus = uus;
    await c.query('UPDATE pere_road SET koostis=$1 WHERE id=$2', [JSON.stringify(koostis), parseInt(req.params.id, 10)]);
    if (req.body.tehtud_id) await c.query('UPDATE pere_tehtud SET lahendatud=true WHERE id=$1 AND leibkond_id=$2', [parseInt(req.body.tehtud_id, 10) || 0, req.lk]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true });
});
// Meie tehtud road (ajalugu) — kes tegi, millal, mida arvati
router.get('/ajalugu', noudaLiige, async (req, res) => {
  const r = await pool.query(`SELECT t.id, t.roog_id, r.nimi, to_char(t.kuupaev,'YYYY-MM-DD') AS kuupaev, t.kes, t.kommentaar, t.hinne, t.analuus, t.lahendatud
    FROM pere_tehtud t JOIN pere_road r ON r.id=t.roog_id WHERE t.leibkond_id=$1 ORDER BY t.kuupaev DESC, t.id DESC LIMIT 60`, [req.lk]);
  res.json({ ok: true, ajalugu: r.rows });
});

// ── Nädalamenüü ──
async function plaanList(lk) {
  const r = await pool.query(`SELECT p.id, p.roog_id, p.sojaid, p.kes, r.nimi, r.aeg_min FROM pere_plaan p JOIN pere_road r ON r.id=p.roog_id
    WHERE p.leibkond_id=$1 ORDER BY p.id`, [lk]);
  return r.rows;
}
router.get('/plaan', noudaLiige, async (req, res) => res.json({ ok: true, plaan: await plaanList(req.lk) }));
router.post('/plaan', noudaLiige, async (req, res) => {
  const roog = await pool.query('SELECT id, portsjonid FROM pere_road WHERE id=$1 AND leibkond_id=$2', [parseInt(req.body.roog_id, 10) || 0, req.lk]);
  if (!roog.rows.length) return res.json({ ok: false, veateade: 'Rooga ei leitud' });
  const n = await pool.query('SELECT COUNT(*)::int AS n FROM pere_plaan WHERE leibkond_id=$1', [req.lk]);
  if (n.rows[0].n >= 21) return res.json({ ok: false, veateade: 'Menüüs on juba 21 rooga' });
  const r = await pool.query('INSERT INTO pere_plaan (leibkond_id, roog_id, sojaid, kes) VALUES ($1,$2,$3,$4) RETURNING id',
    [req.lk, roog.rows[0].id, Math.max(1, Math.min(20, parseInt(req.body.sojaid, 10) || roog.rows[0].portsjonid)), req.liige.nimi]);
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true, id: r.rows[0].id });
});
router.delete('/plaan/:id', noudaLiige, async (req, res) => {
  await pool.query('DELETE FROM pere_plaan WHERE id=$1 AND leibkond_id=$2', [parseInt(req.params.id, 10) || 0, req.lk]);
  saada(req.lk, 'maitsed', {});
  res.json({ ok: true });
});
// Kõigi menüü roogade koostisosad üheks nimekirjaks: olemas/kontrolli/puudu + kas juba poenimekirjas
router.get('/plaan/ostunimekiri', noudaLiige, async (req, res) => {
  const [plaan, road, varu, nimekiri] = await Promise.all([
    plaanList(req.lk), roadJaTehtud(req.lk), varuList(req.lk),
    pool.query('SELECT id, nimi, nimi_norm FROM pere_kaubad WHERE leibkond_id=$1 AND NOT ostetud AND NOT kustutatud', [req.lk])
  ]);
  const p2 = plaan.map(p => ({ roog: road.find(r => r.id === p.roog_id), sojaid: p.sojaid })).filter(p => p.roog);
  const read = P.koondaOstunimekiri(p2, varu.map(v => Object.assign({}, v, { _olek: v.tegelik_olek })), Date.now()).map(r => {
    const n = nimekiri.rows.find(x => [r.nimi].concat(r.vasted || []).some(s => x.nimi_norm === P.norm(s) || P.sisaldabSona(x.nimi_norm, s)));
    return Object.assign(r, { nimekirjas: n ? { id: n.id, nimi: n.nimi } : null });
  });
  res.json({ ok: true, road: p2.map(p => p.roog.nimi), read });
});

// ── Retsept lingist ──
// Turvalisus: ainult avalikud http(s) aadressid. Sisevõrgu, localhost'i ja pilve metaandmete aadresse ei loeta
// (muidu saaks lingiga serveri seest midagi pärida). Iga ümbersuunamine kontrollitakse uuesti.
function privaatneIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const x = ip.toLowerCase();
  if (x.startsWith('::ffff:')) return privaatneIp(x.slice(7));
  return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80');
}
async function kontrolliAadress(url) {
  let u;
  try { u = new URL(url); } catch (e) { throw new Error('Vigane aadress'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Ainult http/https lingid');
  if (u.username || u.password) throw new Error('Vigane aadress');
  if (u.port && !['80', '443'].includes(u.port) && !process.env.PERE_LUBA_LOKAALNE) throw new Error('Vigane aadress');
  if (process.env.PERE_LUBA_LOKAALNE && /^(localhost|127\.0\.0\.1)$/.test(u.hostname)) return u;   // ainult testides
  const ipd = await dns.lookup(u.hostname, { all: true }).catch(() => []);
  if (!ipd.length) throw new Error('Sellist lehte ei leitud');
  if (ipd.some(a => privaatneIp(a.address))) throw new Error('Seda aadressi ei saa lugeda');
  return u;
}
async function tooLeht(url) {
  let praegune = url;
  for (let i = 0; i < 4; i++) {
    const u = await kontrolliAadress(praegune);
    const r = await fetch(u.href, { redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { 'user-agent': 'Mozilla/5.0 (RoyalPere retseptilugeja)', accept: 'text/html,application/xhtml+xml' } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { praegune = new URL(r.headers.get('location'), u).href; continue; }
    if (!r.ok) throw new Error('Leht ei avanenud (' + r.status + ')');
    if (!/html|text/i.test(r.headers.get('content-type') || '')) throw new Error('See pole veebileht');
    // Kuni 2 MB
    const lugeja = r.body.getReader(); const tykid = []; let kokku = 0;
    for (;;) { const { value, done } = await lugeja.read(); if (done) break; kokku += value.length; if (kokku > 2 * 1024 * 1024) { try { lugeja.cancel(); } catch (e) {} break; } tykid.push(value); }
    return { html: Buffer.concat(tykid.map(t => Buffer.from(t))).toString('utf8'), url: u.href };
  }
  throw new Error('Liiga palju ümbersuunamisi');
}
function minutid(iso) {
  const m = String(iso || '').match(/P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!m) return null;
  const v = (parseInt(m[1] || 0, 10) * 60) + parseInt(m[2] || 0, 10);
  return v > 0 ? v : null;
}
function tekstiks(v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(tekstiks).filter(Boolean).join('\n');
  if (typeof v === 'object') return tekstiks(v.text || v.itemListElement || v.name || '');
  return String(v);
}
function puhasHtml(s) { return String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim(); }
// Paljud retseptilehed (nt nami-nami, toidutare, BBC) kirjeldavad retsepti masinloetavalt (schema.org Recipe) — siis AI-d pole vaja.
function leiaRecipe(html) {
  const re = /<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  const otsi = (o) => {
    if (!o || typeof o !== 'object') return null;
    if (Array.isArray(o)) { for (const x of o) { const y = otsi(x); if (y) return y; } return null; }
    const t = [].concat(o['@type'] || []);
    if (t.some(x => /recipe/i.test(x))) return o;
    return otsi(o['@graph']) || otsi(o.mainEntity);
  };
  while ((m = re.exec(html))) {
    try { const r = otsi(JSON.parse(m[1].trim())); if (r) return r; } catch (e) {}
  }
  return null;
}
const MAITSEAINED = ['sool', 'pipar', 'suhkur', 'õli', 'vesi', 'maitseaine', 'ürdi', 'loorber', 'köömn', 'kaneel', 'paprikapulber', 'basiilik', 'till', 'petersell', 'oregano', 'tüümian', 'muskaat', 'vürts', 'salt', 'pepper', 'oil', 'water'];
function koostisRidadest(read) {
  return (read || []).slice(0, 40).map(rida => {
    const r = P.loeRida(puhasHtml(rida));
    if (!r) return null;
    const nimi = r.nimi.charAt(0).toLowerCase() + r.nimi.slice(1);
    const n = P.norm(nimi);
    return { nimi: nimi.slice(0, 60), kogus: r.kogus, yhik: r.yhik, vasted: [], liit: LIIT_SONAD.some(w => n.includes(w)), eraldatav: false,
      kontrollitud: false, sisaldab: [], pohi: !MAITSEAINED.some(w => n.includes(w)) };
  }).filter(Boolean);
}
const RETSEPTI_JUHIS = `Sa loed veebilehe teksti ja leiad sealt ühe toiduretsepti. Vasta AINULT JSON-objektiga:
{"leitud": true/false, "nimi": "<roa nimi eesti keeles>", "aeg_min": <kokku minutites või null>, "portsjonid": <number või null>,
 "koostis": ["<kogus ühik koostisosa eesti keeles, nt '500 g hakkliha', '2 tk sibul', '1 tl sool'>", ...],
 "juhis": "<valmistamise sammud lühidalt eesti keeles, kuni 1200 tähemärki>"}
Kui retsept on teises keeles, tõlgi koostisosad eesti keelde. Ära lisa koostisosi, mida tekstis pole.`;
router.post('/retsept-link', noudaLiige, async (req, res) => {
  const url = String(req.body.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return res.json({ ok: false, veateade: 'Kleebi retsepti veebiaadress (algab https://)' });
  let leht;
  try { leht = await tooLeht(url); } catch (e) { return res.json({ ok: false, veateade: e.name === 'TimeoutError' ? 'Leht ei vastanud õigeks ajaks' : (e.message || 'Lehte ei saanud avada') }); }
  const rec = leiaRecipe(leht.html);
  if (rec && rec.recipeIngredient) {
    const yld = parseInt(String(tekstiks(rec.recipeYield)).match(/\d+/) || '', 10);
    return res.json({ ok: true, allikas: 'leht', retsept: { nimi: puhasHtml(tekstiks(rec.name)).slice(0, 80), aeg_min: minutid(rec.totalTime) || minutid(rec.cookTime),
      portsjonid: yld > 0 && yld <= 20 ? yld : 4, koostis: koostisRidadest([].concat(rec.recipeIngredient)), juhis: puhasHtml(tekstiks(rec.recipeInstructions)).slice(0, 3000), link: leht.url } });
  }
  // Masinloetavat retsepti polnud -> AI loeb lehe tekstist (sama AI mis tšekilugejal, päevapiir kehtib)
  const piir = await pool.query(`SELECT COUNT(*)::int AS n FROM pere_ai_logi WHERE leibkond_id=$1 AND aeg > NOW() - INTERVAL '24 hours'`, [req.lk]);
  if (piir.rows[0].n >= AI_PIIR_PAEVAS) return res.json({ ok: false, veateade: 'Tänane AI-lugemiste piir on täis — proovi homme uuesti.' });
  await pool.query('INSERT INTO pere_ai_logi (leibkond_id) VALUES ($1)', [req.lk]);
  const tekstLehelt = puhasHtml(leht.html.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')).slice(0, 15000);
  const v = await kysiAI([{ role: 'user', content: RETSEPTI_JUHIS + '\n\nLEHE TEKST:\n' + tekstLehelt }], 2000);
  if (!v.ok) return res.json({ ok: false, veateade: v.veateade });
  const j = loeJson(v.tekst);
  if (!j || j.leitud === false || !Array.isArray(j.koostis) || !j.koostis.length) return res.json({ ok: false, veateade: 'Sellelt lehelt retsepti ei leitud' });
  res.json({ ok: true, allikas: 'ai', retsept: { nimi: tekst(j.nimi, 80), aeg_min: parseInt(j.aeg_min, 10) || null, portsjonid: Math.max(1, Math.min(20, parseInt(j.portsjonid, 10) || 4)),
    koostis: koostisRidadest(j.koostis), juhis: String(j.juhis || '').slice(0, 3000), link: leht.url } });
});

// ── Leht ──
const path = require('path');
function leht(req, res) {
  res.set('X-Robots-Tag', 'noindex').set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, '..', 'public', 'pere.html'));
}

module.exports = router;
Object.assign(module.exports, { leht, valmis, adminSeaLeibkond, adminLeibkonnad, teeToimingud, liikmesus, kaupJson, _test: { voogudes, privaatneIp, leiaRecipe, koostisRidadest } });
