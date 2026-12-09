// PADEL AMERICANO — turniirimoodul Padeli alla (sama loogika nagu TELJE POKKERil).
//   • ADMIN (/padel-americano-admin, avaneb Padeli administ): valmistab turniiri ette — väljakud, mänguaeg,
//     osalejad → süsteem genereerib voorud nii, et iga mäng on uue paarilisega (seega ka alati uus
//     vastaspaar). Admin haldab mängijaid (asenda/eemalda/lisa), voore, kella ja paneb turniiri LIVE.
//   • LIVE-EKRAAN (/padel-live?voti=...): suur ekraan — pingerida, käimasolev voor koos kellaga ja
//     järgmise vooru paarid. Salajase võtmega, ilma sisselogimiseta (nagu pokkeri TV-vaade).
//   • MÄNGIJAD (/padel-americano, Padeli lehelt): näevad LIVE ja lõpetatud turniire, saavad LIVE ajal
//     skoori sisestada.
// Staatused: 'ootel' (ettevalmistus, mängijad ei näe), 'kaimas' (LIVE), 'lopetatud'.
// Oma tabelid (padel_americano_*), luuakse automaatselt esimesel päringul.
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { pool } = require('../db');
const A = require('../americano');

// Tabelid luuakse esimese päringu ajal (siis on db.js põhitabelid, sh padel_kylalised, kindlasti olemas).
let tabelidValmis = null;
function looTabelid() {
  if (!tabelidValmis) tabelidValmis = pool.query(`
  CREATE TABLE IF NOT EXISTS padel_americano_turniirid (
    id SERIAL PRIMARY KEY,
    nimi VARCHAR(120) NOT NULL,
    kuupaev DATE NOT NULL DEFAULT CURRENT_DATE,
    valjakud INTEGER NOT NULL,
    kogu_aeg INTEGER NOT NULL,
    mangu_aeg INTEGER NOT NULL,
    staatus VARCHAR(20) NOT NULL DEFAULT 'kaimas',
    aktiivne_voor INTEGER,
    voor_algus TIMESTAMPTZ,
    loodud_worker_id INTEGER REFERENCES workers(id) ON DELETE SET NULL,
    loodud TIMESTAMP DEFAULT NOW()
  );
  CREATE TABLE IF NOT EXISTS padel_americano_mangijad (
    id SERIAL PRIMARY KEY,
    turniir_id INTEGER REFERENCES padel_americano_turniirid(id) ON DELETE CASCADE,
    nimi VARCHAR(100) NOT NULL,
    worker_id INTEGER REFERENCES workers(id) ON DELETE SET NULL,
    kylaline_id INTEGER REFERENCES padel_kylalised(id) ON DELETE SET NULL,
    jrk INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS padel_americano_mangud (
    id SERIAL PRIMARY KEY,
    turniir_id INTEGER REFERENCES padel_americano_turniirid(id) ON DELETE CASCADE,
    voor INTEGER NOT NULL,
    valjak INTEGER NOT NULL,
    a1 INTEGER REFERENCES padel_americano_mangijad(id) ON DELETE CASCADE,
    a2 INTEGER REFERENCES padel_americano_mangijad(id) ON DELETE CASCADE,
    b1 INTEGER REFERENCES padel_americano_mangijad(id) ON DELETE CASCADE,
    b2 INTEGER REFERENCES padel_americano_mangijad(id) ON DELETE CASCADE,
    skoor_a INTEGER,
    skoor_b INTEGER,
    muudetud TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS padel_americano_mangud_turniir ON padel_americano_mangud (turniir_id, voor);
  -- Mängija vahetus/eemaldamine (dets 2026): lahkunud mängija jääb alles (tema mängitud mängud ja
  -- punktid jäävad pingeritta), aga uutesse voorudesse teda enam ei panda.
  ALTER TABLE padel_americano_mangijad ADD COLUMN IF NOT EXISTS aktiivne BOOLEAN NOT NULL DEFAULT true;
  ALTER TABLE padel_americano_mangijad ADD COLUMN IF NOT EXISTS asendas_id INTEGER REFERENCES padel_americano_mangijad(id) ON DELETE SET NULL;
  -- LIVE-ekraani salajane võti (dets 2026), nagu pokkeri tv_voti.
  ALTER TABLE padel_americano_turniirid ADD COLUMN IF NOT EXISTS tv_voti VARCHAR(40);
  -- Automaatne voorude vahetus (dets 2026): kui vooru aeg saab otsa, algab järgmise vooru kell ise
  -- (pärast vahepausi sekundites), et korraldaja ei peaks ise mängides nuppu vajutama.
  ALTER TABLE padel_americano_turniirid ADD COLUMN IF NOT EXISTS auto_voor BOOLEAN NOT NULL DEFAULT false;
  ALTER TABLE padel_americano_turniirid ADD COLUMN IF NOT EXISTS vahepaus INTEGER NOT NULL DEFAULT 0;
  -- MEXICANO + punktimäng (dets 2026): formaat americano|mexicano; mäng käib aja peale (mangu_aeg) või
  -- punktideni (punkte = kahe paari punktid kokku). voore = plaanitud voorude arv (Mexicanos tekivad voorud ükshaaval).
  ALTER TABLE padel_americano_turniirid ADD COLUMN IF NOT EXISTS formaat VARCHAR(12) NOT NULL DEFAULT 'americano';
  ALTER TABLE padel_americano_turniirid ADD COLUMN IF NOT EXISTS mangu_tyyp VARCHAR(10) NOT NULL DEFAULT 'aeg';
  ALTER TABLE padel_americano_turniirid ADD COLUMN IF NOT EXISTS punkte INTEGER;
  ALTER TABLE padel_americano_turniirid ADD COLUMN IF NOT EXISTS voore INTEGER;
  ALTER TABLE padel_americano_mangud ADD COLUMN IF NOT EXISTS loodud TIMESTAMPTZ DEFAULT NOW();
  -- Mexicano puhkajad vooru kaupa — puhkaja saab selle vooru keskmised punktid.
  CREATE TABLE IF NOT EXISTS padel_americano_puhkused (
    turniir_id INTEGER REFERENCES padel_americano_turniirid(id) ON DELETE CASCADE,
    voor INTEGER NOT NULL,
    mangija_id INTEGER REFERENCES padel_americano_mangijad(id) ON DELETE CASCADE,
    PRIMARY KEY (turniir_id, voor, mangija_id)
  );
`).catch(err => { tabelidValmis = null; throw err; });
  return tabelidValmis;
}

function puhastaNimi(nimi) {
  return String(nimi == null ? '' : nimi).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
}
function tais(v, min, max) {
  const n = parseInt(v, 10);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}
function uusVoti() { return crypto.randomBytes(16).toString('hex'); }
function turvalineVordlus(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

// Mängijate andmed koos pildiga (Padeli pilt → töötaja admini pilt)
const MANGIJAD_SQL = `
  SELECT m.id, m.nimi, m.worker_id, m.kylaline_id, m.jrk, m.aktiivne, m.asendas_id,
    CASE WHEN m.worker_id IS NULL THEN NULL ELSE COALESCE(
      (SELECT pf.foto_url FROM padel_liikmed pf WHERE pf.worker_id = m.worker_id AND pf.foto_url IS NOT NULL ORDER BY pf.id DESC LIMIT 1),
      (SELECT af.foto_url FROM tootaja_admin_fotod af WHERE af.worker_id = m.worker_id LIMIT 1)) END AS foto_url
  FROM padel_americano_mangijad m WHERE m.turniir_id=$1 ORDER BY m.jrk, m.id`;
const MANGUD_SQL = 'SELECT id, voor, valjak, a1, a2, b1, b2, skoor_a, skoor_b FROM padel_americano_mangud WHERE turniir_id=$1 ORDER BY voor, valjak';

// Mexicano puhkajad koos punktidega: vooru keskmine mängija kohta (null, kuni voor pole lõpuni mängitud)
async function puhkusedPunktidega(db, turniirId, mangud) {
  const r = await db.query('SELECT voor, mangija_id FROM padel_americano_puhkused WHERE turniir_id=$1 ORDER BY voor', [turniirId]);
  return r.rows.map(p => {
    const g = mangud.filter(x => x.voor === p.voor);
    const valmis = g.length && g.every(x => x.skoor_a != null && x.skoor_b != null);
    return { ...p, punktid: valmis ? Math.round(g.reduce((s, x) => s + x.skoor_a + x.skoor_b, 0) / (2 * g.length)) : null };
  });
}

// MEXICANO: teeb vooru nr (kustutab selle ja hilisemad enne ära). 1. voor loositakse, edasi pingerea järgi.
async function teeMexicanoVoor(client, t, nr) {
  const ids = await aktiivsedIdd(client, t.id);
  if (ids.length < 4) throw new Error('Alles jääks alla 4 mängija — nii ei saa mängida');
  await kustutaVooridAlates(client, t.id, nr);
  const mangud = (await client.query(MANGUD_SQL, [t.id])).rows;
  const h = A.ajaluguMangudest(ids, mangud);
  const voor = nr === 1
    ? A.genereeriVoor(ids, t.valjakud, h, 300)
    : A.mexicanoVoor(A.pingereaJarjestus(ids, mangud, await puhkusedPunktidega(client, t.id, mangud)), t.valjakud, h);
  await salvestaVoorud(client, t.id, [voor.mangud], nr);
  for (const p of voor.puhkavad) {
    await client.query('INSERT INTO padel_americano_puhkused (turniir_id, voor, mangija_id) VALUES ($1,$2,$3)', [t.id, nr, p]);
  }
}
async function kustutaVooridAlates(client, turniirId, nr) {
  await client.query('DELETE FROM padel_americano_mangud WHERE turniir_id=$1 AND voor>=$2', [turniirId, nr]);
  await client.query('DELETE FROM padel_americano_puhkused WHERE turniir_id=$1 AND voor>=$2', [turniirId, nr]);
}
// Viimased kaks vooru: { voor, n: mänge, valmis: mõlema skooriga mänge, alustatud: mõne skooriga mänge }
async function viimasedVoorud(client, turniirId) {
  return (await client.query(
    `SELECT voor, COUNT(*)::int AS n, COUNT(*) FILTER (WHERE skoor_a IS NOT NULL AND skoor_b IS NOT NULL)::int AS valmis,
            COUNT(*) FILTER (WHERE skoor_a IS NOT NULL OR skoor_b IS NOT NULL)::int AS alustatud, MAX(loodud) AS loodud
     FROM padel_americano_mangud WHERE turniir_id=$1 GROUP BY voor ORDER BY voor DESC LIMIT 2`, [turniirId])).rows;
}
// Pärast skoori sisestamist: kui viimane voor sai täis, tehakse järgmine. Kui kohe (2 min jooksul) parandatakse
// eelmise vooru skoori ja uut vooru pole veel alustatud, tehakse uus voor parandatud seisu järgi ümber.
async function mexicanoEdasi(client, t, muudetudVoor) {
  const [viimane, eelmine] = await viimasedVoorud(client, t.id);
  if (!viimane) return false;
  const kaib = t.voor_algus && t.aktiivne_voor === viimane.voor && new Date(t.voor_algus).getTime() <= Date.now();
  if (eelmine && muudetudVoor === eelmine.voor && !viimane.alustatud && !kaib && Date.now() - new Date(viimane.loodud).getTime() < 120000) {
    if (eelmine.valmis < eelmine.n) {
      await kustutaVooridAlates(client, t.id, viimane.voor);
      await client.query('UPDATE padel_americano_turniirid SET aktiivne_voor=NULL, voor_algus=NULL WHERE id=$1 AND aktiivne_voor=$2', [t.id, viimane.voor]);
    } else await teeMexicanoVoor(client, t, viimane.voor);
    return true;
  }
  if (viimane.valmis === viimane.n && viimane.voor < (t.voore || 0)) {
    await teeMexicanoVoor(client, t, viimane.voor + 1);
    return true;
  }
  return false;
}

// AUTOMAATNE VOORU VAHETUS: kui vooru aeg on läbi ja järgmine voor olemas, nihutatakse kell järgmisele voorule.
// Järgmine voor algab täpselt eelmise lõpu + vahepausi hetkel (mitte siis, kui keegi lehe avab), nii et kõik
// ekraanid on sünkroonis. Kui vahepeal on mitu vooru läbi saanud, liigutakse mitu sammu edasi.
// Kutsutakse iga kord, kui turniiri andmeid loetakse (leht/suur ekraan uuenevad iga paari sekundi järel).
async function autoVoor(turniir) {
  if (turniir.mangu_tyyp === 'punktid' || !turniir.auto_voor || turniir.staatus !== 'kaimas' || !turniir.voor_algus || !turniir.aktiivne_voor) return turniir;
  const kestus = turniir.mangu_aeg * 60 * 1000;
  const paus = Math.max(0, turniir.vahepaus || 0) * 1000;
  const nyyd = Date.now();
  let algus = new Date(turniir.voor_algus).getTime();
  let voor = turniir.aktiivne_voor;
  if (nyyd < algus + kestus) return turniir;
  const mx = (await pool.query('SELECT COALESCE(MAX(voor),0) AS v FROM padel_americano_mangud WHERE turniir_id=$1', [turniir.id])).rows[0].v;
  if (turniir.formaat === 'mexicano') {
    // Järgmine voor tekib alles siis, kui skoorid on sees — kell hakkab lugema sellest hetkest (vahepaus vähemalt 30 s,
    // sest keegi ei tea oma paarilist ette).
    if (voor < mx) {
      const l = (await pool.query('SELECT MAX(loodud) AS l FROM padel_americano_mangud WHERE turniir_id=$1 AND voor=$2', [turniir.id, voor + 1])).rows[0].l;
      algus = Math.max(algus + kestus, l ? new Date(l).getTime() : 0) + Math.max(paus, 30000);
      voor++;
    }
  } else while (voor < mx && nyyd >= algus + kestus) { algus += kestus + paus; voor++; }
  if (voor === turniir.aktiivne_voor) return turniir;
  const r = await pool.query(
    `UPDATE padel_americano_turniirid SET aktiivne_voor=$1, voor_algus=$2
     WHERE id=$3 AND aktiivne_voor=$4 AND date_trunc('milliseconds', voor_algus) = date_trunc('milliseconds', $5::timestamptz) RETURNING aktiivne_voor, voor_algus`,
    [voor, new Date(algus), turniir.id, turniir.aktiivne_voor, turniir.voor_algus]);
  if (r.rows.length) { turniir.aktiivne_voor = r.rows[0].aktiivne_voor; turniir.voor_algus = r.rows[0].voor_algus; }
  else {
    // Keegi teine jõudis samal hetkel ette — loeme uue seisu
    const u = await pool.query('SELECT aktiivne_voor, voor_algus FROM padel_americano_turniirid WHERE id=$1', [turniir.id]);
    if (u.rows.length) { turniir.aktiivne_voor = u.rows[0].aktiivne_voor; turniir.voor_algus = u.rows[0].voor_algus; }
  }
  return turniir;
}

// ── LIVE-EKRAAN (enne sisselogimise kontrolli — pääseb ligi salajase võtmega) ─────────
router.get('/live', async (req, res) => {
  const voti = typeof req.query.voti === 'string' ? req.query.voti.slice(0, 64) : '';
  if (!voti) return res.status(403).json({ ok: false, veateade: 'Võti puudub' });
  try {
    await looTabelid();
    const t = await pool.query(
      `SELECT id, nimi, kuupaev, valjakud, mangu_aeg, staatus, aktiivne_voor, voor_algus, auto_voor, vahepaus, tv_voti, formaat, mangu_tyyp, punkte, voore
       FROM padel_americano_turniirid WHERE tv_voti=$1`, [voti]);
    if (!t.rows.length || !turvalineVordlus(voti, t.rows[0].tv_voti)) return res.status(403).json({ ok: false, veateade: 'Vale võti' });
    const turniir = await autoVoor(t.rows[0]);
    delete turniir.tv_voti;
    const m = await pool.query(MANGIJAD_SQL, [turniir.id]);
    const g = await pool.query(MANGUD_SQL, [turniir.id]);
    res.set('Cache-Control', 'no-store');
    res.json({
      ok: true, turniir,
      mangijad: m.rows.map(x => ({ id: x.id, nimi: x.nimi, aktiivne: x.aktiivne, asendas_id: x.asendas_id, foto_url: x.foto_url })),
      mangud: g.rows, puhkused: await puhkusedPunktidega(pool, turniir.id, g.rows), server_aeg: new Date().toISOString()
    });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: 'Serveri viga' });
  }
});

// Sama ligipääs nagu Padeli moodulil: admin või padel_lubatud töötaja.
async function noudaPadelLigipaas(req, res, next) {
  if (!req.session) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
  try {
    await looTabelid();
    if (req.session.isAdmin) return next();
    if (!req.session.workerId) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
    const r = await pool.query('SELECT 1 FROM padel_lubatud WHERE worker_id=$1', [req.session.workerId]);
    if (!r.rows.length) return res.status(403).json({ ok: false, veateade: 'Padel ligipääs puudub' });
    next();
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
}
router.use(noudaPadelLigipaas);

// Turniiri ettevalmistus ja haldus — ainult admin (nagu pokkeris).
function noudaAdmin(req, res, next) {
  if (!req.session || !req.session.isAdmin) return res.status(403).json({ ok: false, veateade: 'Seda saab teha ainult admin' });
  next();
}

async function salvestaVoorud(client, turniirId, voorud, algusVoor) {
  for (let v = 0; v < voorud.length; v++) {
    for (const m of voorud[v]) {
      await client.query(
        `INSERT INTO padel_americano_mangud (turniir_id, voor, valjak, a1, a2, b1, b2) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [turniirId, algusVoor + v, m.valjak, m.a1, m.a2, m.b1, m.b2]
      );
    }
  }
}

async function aktiivsedIdd(client, turniirId) {
  return (await client.query('SELECT id FROM padel_americano_mangijad WHERE turniir_id=$1 AND aktiivne ORDER BY jrk, id', [turniirId])).rows.map(r => r.id);
}

// Genereerib uuesti kõik voorud, mida pole veel alustatud: need, mis tulevad PÄRAST viimast vooru,
// kus on mõni skoor sisestatud. Juba mängitud voorud (ja pooleli voor) jäävad puutumata.
// Voorude arv jääb samaks. Kasutatakse pärast mängija lisamist/eemaldamist/tagasitoomist.
async function genereeriTulevased(client, turniir) {
  const id = turniir.id;
  if (turniir.formaat === 'mexicano') {
    // Mexicanos pole tulevasi voore ette tehtud — uuesti tehakse ainult viimane, kui seal pole veel skoore.
    const [viimane] = await viimasedVoorud(client, id);
    if (!viimane || viimane.alustatud) return { uuesti: 0, alates: null, korduvaidPaarilisi: 0, mexicano: true };
    await teeMexicanoVoor(client, turniir, viimane.voor);
    return { uuesti: 1, alates: viimane.voor, korduvaidPaarilisi: 0, mexicano: true };
  }
  const ids = await aktiivsedIdd(client, id);
  if (ids.length < 4) throw new Error('Alles jääks alla 4 mängija — nii ei saa mängida');
  const v = await client.query(
    `SELECT COALESCE(MAX(voor) FILTER (WHERE skoor_a IS NOT NULL OR skoor_b IS NOT NULL), 0) AS mangitud,
            COALESCE(MAX(voor), 0) AS viimane
     FROM padel_americano_mangud WHERE turniir_id=$1`, [id]);
  const mangitud = v.rows[0].mangitud;
  const tulevasi = v.rows[0].viimane - mangitud;
  if (tulevasi <= 0) return { uuesti: 0, alates: null, korduvaidPaarilisi: 0 };
  await client.query('DELETE FROM padel_americano_mangud WHERE turniir_id=$1 AND voor > $2', [id, mangitud]);
  const alles = (await client.query('SELECT voor, a1, a2, b1, b2 FROM padel_americano_mangud WHERE turniir_id=$1', [id])).rows;
  const h = A.ajaluguMangudest(ids, alles);
  const kava = A.genereeriAjakava(ids, turniir.valjakud, tulevasi, 1000, h);
  await salvestaVoorud(client, id, kava.voorud, mangitud + 1);
  return { uuesti: tulevasi, alates: mangitud + 1, korduvaidPaarilisi: kava.korduvaidPaarilisi };
}

// Turniiri muudatus transaktsioonis (turniir lukustatakse, lõpetatud turniiri ei muudeta).
async function turniiriTegevus(req, res, turniirId, tegevus) {
  if (!turniirId) return res.json({ ok: false, veateade: 'Vale päring' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const t = await client.query('SELECT * FROM padel_americano_turniirid WHERE id=$1 FOR UPDATE', [turniirId]);
    if (!t.rows.length) throw new Error('Turniiri ei leitud');
    if (t.rows[0].staatus === 'lopetatud') throw new Error('Turniir on lõpetatud — ava see enne uuesti');
    const tulemus = await tegevus(client, t.rows[0]);
    await client.query('COMMIT');
    res.json(Object.assign({ ok: true }, tulemus || {}));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.json({ ok: false, veateade: err.message });
  } finally {
    client.release();
  }
}
// Sama ühe mängija kohta (:mid)
async function mangijaTegevus(req, res, tegevus) {
  const mid = tais(req.params.mid, 1, 2147483647);
  if (!mid) return res.json({ ok: false, veateade: 'Vale päring' });
  const m = await pool.query('SELECT * FROM padel_americano_mangijad WHERE id=$1', [mid]);
  if (!m.rows.length) return res.json({ ok: false, veateade: 'Mängijat ei leitud' });
  return turniiriTegevus(req, res, m.rows[0].turniir_id, (client, t) => tegevus(client, m.rows[0], t));
}

// Uue osaleja andmed päringust; kontrollib, et sama nimega aktiivset mängijat turniiris juba pole.
async function uusOsaleja(client, turniirId, body) {
  const nimi = puhastaNimi(body.nimi);
  if (!nimi) throw new Error('Sisesta nimi');
  const olemas = await client.query(
    'SELECT 1 FROM padel_americano_mangijad WHERE turniir_id=$1 AND aktiivne AND LOWER(nimi)=LOWER($2)', [turniirId, nimi]);
  if (olemas.rows.length) throw new Error(nimi + ' on juba turniiris');
  const jrk = (await client.query('SELECT COALESCE(MAX(jrk),-1)+1 AS j FROM padel_americano_mangijad WHERE turniir_id=$1', [turniirId])).rows[0].j;
  return { nimi, worker_id: tais(body.worker_id, 1, 2147483647), kylaline_id: tais(body.kylaline_id, 1, 2147483647), jrk };
}

// ── VALITAVAD MÄNGIJAD (Padeli mängijad + külalised) ──────────────────────
router.get('/kandidaadid', noudaAdmin, async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT w.id AS worker_id, NULL::int AS kylaline_id, w.nimi,
        COALESCE(
          (SELECT pf.foto_url FROM padel_liikmed pf WHERE pf.worker_id = w.id AND pf.foto_url IS NOT NULL ORDER BY pf.id DESC LIMIT 1),
          (SELECT af.foto_url FROM tootaja_admin_fotod af WHERE af.worker_id = w.id LIMIT 1)) AS foto_url
      FROM workers w JOIN padel_lubatud pl ON pl.worker_id = w.id
      WHERE w.aktiivne = true
      UNION ALL
      SELECT NULL::int, ky.id, ky.nimi, NULL FROM padel_kylalised ky
      ORDER BY nimi`);
    res.json({ ok: true, kandidaadid: r.rows });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── TURNIIRIDE NIMEKIRI (mängijad ei näe ettevalmistuses olevaid) ───────────
router.get('/', async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT t.id, t.nimi, t.kuupaev, t.valjakud, t.kogu_aeg, t.mangu_aeg, t.staatus, t.formaat, t.mangu_tyyp, t.punkte, t.voore AS plaanitud_voore,
        (SELECT COUNT(*) FROM padel_americano_mangijad m WHERE m.turniir_id = t.id AND m.aktiivne)::int AS mangijaid,
        (SELECT COUNT(DISTINCT voor) FROM padel_americano_mangud g WHERE g.turniir_id = t.id)::int AS voore,
        (SELECT COUNT(*) FROM padel_americano_mangud g WHERE g.turniir_id = t.id AND g.skoor_a IS NOT NULL)::int AS mangitud,
        (SELECT COUNT(*) FROM padel_americano_mangud g WHERE g.turniir_id = t.id)::int AS mangu_kokku
      FROM padel_americano_turniirid t
      WHERE $1 OR t.staatus <> 'ootel'
      ORDER BY (t.staatus = 'kaimas') DESC, t.kuupaev DESC, t.id DESC
      LIMIT 100`, [!!req.session.isAdmin]);
    res.json({ ok: true, turniirid: r.rows, admin: !!req.session.isAdmin });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── UUS TURNIIR (ettevalmistus) ─────────────────────────────────────────
router.post('/', noudaAdmin, async (req, res) => {
  const valjakud = tais(req.body.valjakud, 1, 10);
  const formaat = req.body.formaat === 'mexicano' ? 'mexicano' : 'americano';
  const punktimang = req.body.mangu_tyyp === 'punktid';
  const punkte = punktimang ? tais(req.body.punkte, 4, 200) : null;
  const koguAeg = punktimang ? 0 : tais(req.body.kogu_aeg, 5, 600);
  const manguAeg = punktimang ? 0 : tais(req.body.mangu_aeg, 3, 120);
  const nimi = puhastaNimi(req.body.nimi) || (formaat === 'mexicano' ? 'Mexicano' : 'Americano');
  const kuupaev = /^\d{4}-\d{2}-\d{2}$/.test(req.body.kuupaev || '') ? req.body.kuupaev : null;
  if (!valjakud) return res.json({ ok: false, veateade: 'Sisesta väljakute arv (1–10)' });
  if (punktimang && !punkte) return res.json({ ok: false, veateade: 'Sisesta punktide arv (4–200)' });
  if (!punktimang && (!koguAeg || !manguAeg)) return res.json({ ok: false, veateade: 'Sisesta mänguaeg' });
  const voore = punktimang ? tais(req.body.voore, 1, 40) : Math.floor(koguAeg / manguAeg);
  if (!voore) return res.json({ ok: false, veateade: punktimang ? 'Sisesta voorude arv (1–40)' : 'Kogu mänguaeg on lühem kui üks mäng' });
  if (voore > 40) return res.json({ ok: false, veateade: 'Liiga palju voore (max 40)' });

  // Osalejad — topeltnimed välja
  const nahtud = new Set();
  const osalejad = [];
  (Array.isArray(req.body.osalejad) ? req.body.osalejad : []).forEach(o => {
    const n = puhastaNimi(o && o.nimi);
    if (n.length < 1) return;
    const k = n.toLowerCase();
    if (nahtud.has(k)) return;
    nahtud.add(k);
    osalejad.push({ nimi: n, worker_id: tais(o.worker_id, 1, 2147483647), kylaline_id: tais(o.kylaline_id, 1, 2147483647) });
  });
  if (osalejad.length < 4) return res.json({ ok: false, veateade: 'Vaja vähemalt 4 osalejat' });
  if (osalejad.length > 48) return res.json({ ok: false, veateade: 'Liiga palju osalejaid (max 48)' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const t = await client.query(
      `INSERT INTO padel_americano_turniirid (nimi, kuupaev, valjakud, kogu_aeg, mangu_aeg, staatus, tv_voti, loodud_worker_id, auto_voor, vahepaus, formaat, mangu_tyyp, punkte, voore)
       VALUES ($1, COALESCE($2::date, CURRENT_DATE), $3, $4, $5, 'ootel', $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [nimi, kuupaev, valjakud, koguAeg, manguAeg, uusVoti(), req.session.workerId || null, !punktimang && !!req.body.auto_voor, tais(req.body.vahepaus, 0, 600) || 0,
        formaat, punktimang ? 'punktid' : 'aeg', punkte, voore]
    );
    const turniirId = t.rows[0].id;
    const ids = [];
    for (let i = 0; i < osalejad.length; i++) {
      const o = osalejad[i];
      const r = await client.query(
        `INSERT INTO padel_americano_mangijad (turniir_id, nimi, worker_id, kylaline_id, jrk) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [turniirId, o.nimi, o.worker_id, o.kylaline_id, i]
      );
      ids.push(r.rows[0].id);
    }
    let kava = { korduvaidPaarilisi: 0 };
    if (formaat === 'mexicano') await teeMexicanoVoor(client, t.rows[0], 1);
    else {
      kava = A.genereeriAjakava(ids, valjakud, voore);
      await salvestaVoorud(client, turniirId, kava.voorud, 1);
    }
    await client.query('COMMIT');
    res.json({ ok: true, id: turniirId, korduvaidPaarilisi: kava.korduvaidPaarilisi });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ ok: false, veateade: err.message });
  } finally {
    client.release();
  }
});

// ── ÜKS TURNIIR (kõik andmed) ──────────────────────────────────────────
router.get('/:id', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  const admin = !!req.session.isAdmin;
  try {
    // Vanadel (enne LIVE-ekraani loodud) turniiridel pole võtit — admin saab selle esimesel avamisel.
    if (admin) await pool.query('UPDATE padel_americano_turniirid SET tv_voti=$1 WHERE id=$2 AND tv_voti IS NULL', [uusVoti(), id]);
    const t = await pool.query('SELECT * FROM padel_americano_turniirid WHERE id=$1', [id]);
    if (!t.rows.length) return res.json({ ok: false, veateade: 'Turniiri ei leitud' });
    const turniir = await autoVoor(t.rows[0]);
    if (!admin && turniir.staatus === 'ootel') return res.json({ ok: false, veateade: 'Turniir pole veel alanud' });
    if (!admin) delete turniir.tv_voti;
    const m = await pool.query(MANGIJAD_SQL, [id]);
    const g = await pool.query(MANGUD_SQL, [id]);
    res.json({
      ok: true, turniir, mangijad: m.rows, mangud: g.rows, puhkused: await puhkusedPunktidega(pool, id, g.rows),
      server_aeg: new Date().toISOString(),
      mina: req.session.workerId || null,
      admin
    });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── SKOOR (admin alati, mängijad ainult LIVE ajal) ─────────────────────────
router.put('/mangud/:id', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  const tyhi = v => v === null || v === undefined || v === '';
  const a = tyhi(req.body.skoor_a) ? null : tais(req.body.skoor_a, 0, 999);
  const b = tyhi(req.body.skoor_b) ? null : tais(req.body.skoor_b, 0, 999);
  if ((!tyhi(req.body.skoor_a) && a === null) || (!tyhi(req.body.skoor_b) && b === null)) return res.json({ ok: false, veateade: 'Vale skoor' });
  if ((a === null) !== (b === null)) return res.json({ ok: false, veateade: 'Sisesta mõlema paari skoor' });
  const client = await pool.connect();
  const loobu = async (veateade) => { await client.query('ROLLBACK'); return res.json({ ok: false, veateade }); };
  try {
    await client.query('BEGIN');
    const tR = await client.query(
      `SELECT t.*, g.voor AS mangu_voor FROM padel_americano_mangud g JOIN padel_americano_turniirid t ON t.id = g.turniir_id
       WHERE g.id=$1 FOR UPDATE OF t`, [id]);
    if (!tR.rows.length) return await loobu('Mängu enam ei ole — värskenda lehte');
    const t = tR.rows[0];
    const lubatud = req.session.isAdmin ? ['ootel', 'kaimas'] : ['kaimas'];
    if (!lubatud.includes(t.staatus)) return await loobu('Skoori ei saa praegu muuta (turniir pole LIVE)');
    if (t.mangu_tyyp === 'punktid' && a !== null && a + b !== t.punkte) return await loobu('Punkte peab kokku olema ' + t.punkte);
    // Kui mäng kadus ootamise ajal (voor tehti ümber), ei tohi vaikselt "salvestatud" öelda
    const u = await client.query('UPDATE padel_americano_mangud SET skoor_a=$1, skoor_b=$2, muudetud=NOW() WHERE id=$3', [a, b, id]);
    if (!u.rowCount) return await loobu('Mängu enam ei ole — värskenda lehte');
    const voorudMuutusid = t.formaat === 'mexicano' ? await mexicanoEdasi(client, t, t.mangu_voor) : false;
    await client.query('COMMIT');
    res.json({ ok: true, voorudMuutusid });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ ok: false, veateade: err.message });
  } finally {
    client.release();
  }
});

// ── MÄNGIJATE MUUTMINE (ka turniiri ajal: vigastus, hiljaks jäänu, kirjaviga) ──────
// Nime parandus — punktid jäävad samale mängijale.
router.put('/mangijad/:mid', noudaAdmin, (req, res) => mangijaTegevus(req, res, async (client, m) => {
  const nimi = puhastaNimi(req.body.nimi);
  if (!nimi) throw new Error('Sisesta nimi');
  await client.query('UPDATE padel_americano_mangijad SET nimi=$1 WHERE id=$2', [nimi, m.id]);
}));

// ASENDA: uus inimene võtab üle kõik lahkuja veel mängimata mängud (ka pooleli vooru omad).
// Lahkuja juba mängitud mängud ja punktid jäävad talle, asendaja alustab nullist.
router.post('/mangijad/:mid/asenda', noudaAdmin, (req, res) => mangijaTegevus(req, res, async (client, m, t) => {
  if (!m.aktiivne) throw new Error(m.nimi + ' on juba turniirist lahkunud');
  const o = await uusOsaleja(client, t.id, req.body);
  const uus = await client.query(
    `INSERT INTO padel_americano_mangijad (turniir_id, nimi, worker_id, kylaline_id, jrk, asendas_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [t.id, o.nimi, o.worker_id, o.kylaline_id, o.jrk, m.id]);
  const uid = uus.rows[0].id;
  let muudetud = 0;
  for (const veerg of ['a1', 'a2', 'b1', 'b2']) {
    const r = await client.query(
      `UPDATE padel_americano_mangud SET ${veerg}=$1 WHERE turniir_id=$2 AND ${veerg}=$3 AND skoor_a IS NULL AND skoor_b IS NULL`,
      [uid, t.id, m.id]);
    muudetud += r.rowCount;
  }
  // Mexicano: kui lahkuja pidi pooleli voorus puhkama, puhkab tema asemel asendaja
  await client.query(
    `UPDATE padel_americano_puhkused p SET mangija_id=$1 WHERE p.turniir_id=$2 AND p.mangija_id=$3
       AND EXISTS (SELECT 1 FROM padel_americano_mangud g WHERE g.turniir_id=p.turniir_id AND g.voor=p.voor AND g.skoor_a IS NULL)`,
    [uid, t.id, m.id]);
  await client.query('UPDATE padel_americano_mangijad SET aktiivne=false WHERE id=$1', [m.id]);
  return { muudetudMange: muudetud };
}));

// EEMALDA (asendajat pole): mängija jääb pingeritta oma punktidega, aga alustamata voorud
// genereeritakse ülejäänud mängijatega uuesti.
router.post('/mangijad/:mid/eemalda', noudaAdmin, (req, res) => mangijaTegevus(req, res, async (client, m, t) => {
  if (!m.aktiivne) throw new Error(m.nimi + ' on juba eemaldatud');
  await client.query('UPDATE padel_americano_mangijad SET aktiivne=false WHERE id=$1', [m.id]);
  const g = await genereeriTulevased(client, t);
  // Pooleli voorus võib ta veel mõnes mängimata mängus kirjas olla
  const pooleli = await client.query(
    `SELECT COUNT(*)::int AS n FROM padel_americano_mangud WHERE turniir_id=$1 AND skoor_a IS NULL AND skoor_b IS NULL AND $2 IN (a1,a2,b1,b2)`,
    [t.id, m.id]);
  return Object.assign(g, { poolelijaanud: pooleli.rows[0].n });
}));

// TAASTA: eemaldatud mängija tuleb tagasi (nt sai siiski edasi mängida).
router.post('/mangijad/:mid/taasta', noudaAdmin, (req, res) => mangijaTegevus(req, res, async (client, m, t) => {
  if (m.aktiivne) throw new Error(m.nimi + ' on juba mängus');
  const topelt = await client.query(
    'SELECT 1 FROM padel_americano_mangijad WHERE turniir_id=$1 AND aktiivne AND LOWER(nimi)=LOWER($2)', [t.id, m.nimi]);
  if (topelt.rows.length) throw new Error(m.nimi + ' on juba turniiris');
  await client.query('UPDATE padel_americano_mangijad SET aktiivne=true WHERE id=$1', [m.id]);
  return await genereeriTulevased(client, t);
}));

// LISA MÄNGIJA (hiljaks jäänu vms): alustamata voorud genereeritakse uuesti koos temaga.
router.post('/:id/mangijad', noudaAdmin, (req, res) => turniiriTegevus(req, res, tais(req.params.id, 1, 2147483647), async (client, t) => {
  const n = (await client.query('SELECT COUNT(*)::int AS n FROM padel_americano_mangijad WHERE turniir_id=$1', [t.id])).rows[0].n;
  if (n >= 60) throw new Error('Liiga palju mängijaid');
  const o = await uusOsaleja(client, t.id, req.body);
  await client.query(
    `INSERT INTO padel_americano_mangijad (turniir_id, nimi, worker_id, kylaline_id, jrk) VALUES ($1,$2,$3,$4,$5)`,
    [t.id, o.nimi, o.worker_id, o.kylaline_id, o.jrk]);
  return await genereeriTulevased(client, t);
}));

// ── VOORUD ───────────────────────────────────────────────────────────────
// Lisa voor (nt aega jäi üle)
router.post('/:id/lisa-voor', noudaAdmin, (req, res) => turniiriTegevus(req, res, tais(req.params.id, 1, 2147483647), async (client, t) => {
  if (t.formaat === 'mexicano') {
    if ((t.voore || 0) >= 40) throw new Error('Rohkem voore lisada ei saa (max 40)');
    await client.query('UPDATE padel_americano_turniirid SET voore=COALESCE(voore,0)+1 WHERE id=$1', [t.id]);
    t.voore = (t.voore || 0) + 1;
    await mexicanoEdasi(client, t, null);
    return { voore: t.voore };
  }
  const ids = await aktiivsedIdd(client, t.id);
  if (ids.length < 4) throw new Error('Mängus on alla 4 mängija');
  const mangud = (await client.query('SELECT voor, a1, a2, b1, b2 FROM padel_americano_mangud WHERE turniir_id=$1', [t.id])).rows;
  const viimane = mangud.reduce((mx, m) => Math.max(mx, m.voor), 0);
  if (viimane >= 40) throw new Error('Rohkem voore lisada ei saa (max 40)');
  const h = A.ajaluguMangudest(ids, mangud);
  const voor = A.genereeriVoor(ids, t.valjakud, h, 600);
  await salvestaVoorud(client, t.id, [voor.mangud], viimane + 1);
  return { voor: viimane + 1, korduvaidPaarilisi: voor.korduvaidPaarilisi };
}));

// Eemalda viimane voor (ainult kui seal pole veel skoori)
router.delete('/:id/viimane-voor', noudaAdmin, (req, res) => turniiriTegevus(req, res, tais(req.params.id, 1, 2147483647), async (client, t) => {
  if (t.formaat === 'mexicano') {
    const [viimaneM] = await viimasedVoorud(client, t.id);
    if (viimaneM && viimaneM.voor >= t.voore) {
      if (viimaneM.voor <= 1) throw new Error('Viimast vooru ei saa eemaldada');
      if (viimaneM.alustatud) throw new Error('Selles voorus on juba skoor sisestatud');
      await kustutaVooridAlates(client, t.id, viimaneM.voor);
      await client.query('UPDATE padel_americano_turniirid SET aktiivne_voor=NULL, voor_algus=NULL WHERE id=$1 AND aktiivne_voor=$2', [t.id, viimaneM.voor]);
    }
    await client.query('UPDATE padel_americano_turniirid SET voore=voore-1 WHERE id=$1', [t.id]);
    return;
  }
  const v = await client.query('SELECT MAX(voor) AS v, COUNT(DISTINCT voor)::int AS n FROM padel_americano_mangud WHERE turniir_id=$1', [t.id]);
  const viimane = v.rows[0].v;
  if (!viimane || v.rows[0].n <= 1) throw new Error('Viimast vooru ei saa eemaldada');
  const s = await client.query('SELECT 1 FROM padel_americano_mangud WHERE turniir_id=$1 AND voor=$2 AND (skoor_a IS NOT NULL OR skoor_b IS NOT NULL)', [t.id, viimane]);
  if (s.rows.length) throw new Error('Selles voorus on juba skoor sisestatud');
  await client.query('DELETE FROM padel_americano_mangud WHERE turniir_id=$1 AND voor=$2', [t.id, viimane]);
}));

// Sega uuesti (kogu ajakava uuesti, kuni ühtegi skoori pole sisestatud)
router.post('/:id/sega', noudaAdmin, (req, res) => turniiriTegevus(req, res, tais(req.params.id, 1, 2147483647), async (client, t) => {
  if (t.formaat === 'mexicano') {
    // Mexicanos tehakse uuesti ainult viimane (skoorideta) voor: 1. voor loositakse, teised praeguse pingerea järgi
    const [viimaneM] = await viimasedVoorud(client, t.id);
    if (viimaneM && viimaneM.alustatud) throw new Error('Selles voorus on juba skoor sisestatud');
    await teeMexicanoVoor(client, t, viimaneM ? viimaneM.voor : 1);
    await client.query('UPDATE padel_americano_turniirid SET aktiivne_voor=NULL, voor_algus=NULL WHERE id=$1 AND aktiivne_voor=$2', [t.id, viimaneM ? viimaneM.voor : 1]);
    return { korduvaidPaarilisi: 0 };
  }
  const s = await client.query('SELECT 1 FROM padel_americano_mangud WHERE turniir_id=$1 AND (skoor_a IS NOT NULL OR skoor_b IS NOT NULL) LIMIT 1', [t.id]);
  if (s.rows.length) throw new Error('Skoore on juba sisestatud — uuesti segada ei saa');
  const voore = (await client.query('SELECT COUNT(DISTINCT voor)::int AS n FROM padel_americano_mangud WHERE turniir_id=$1', [t.id])).rows[0].n
    || t.voore || Math.floor(t.kogu_aeg / t.mangu_aeg);
  const ids = await aktiivsedIdd(client, t.id);
  if (ids.length < 4) throw new Error('Mängus on alla 4 mängija');
  const kava = A.genereeriAjakava(ids, t.valjakud, voore);
  await client.query('DELETE FROM padel_americano_mangud WHERE turniir_id=$1', [t.id]);
  await salvestaVoorud(client, t.id, kava.voorud, 1);
  await client.query('UPDATE padel_americano_turniirid SET aktiivne_voor=NULL, voor_algus=NULL WHERE id=$1', [t.id]);
  return { korduvaidPaarilisi: kava.korduvaidPaarilisi };
}));

// Mexicano: järgmine voor kohe, ka siis kui mõni skoor on puudu (nt mäng jäi vigastuse tõttu pooleli)
router.post('/:id/jargmine-voor', noudaAdmin, (req, res) => turniiriTegevus(req, res, tais(req.params.id, 1, 2147483647), async (client, t) => {
  if (t.formaat !== 'mexicano') throw new Error('Ainult Mexicano turniiril');
  const [viimane] = await viimasedVoorud(client, t.id);
  const nr = viimane ? viimane.voor + 1 : 1;
  if (nr > 40) throw new Error('Rohkem voore lisada ei saa (max 40)');
  await teeMexicanoVoor(client, t, nr);
  await client.query('UPDATE padel_americano_turniirid SET voore=GREATEST(COALESCE(voore,0),$1) WHERE id=$2', [nr, t.id]);
}));

// ── VOORU KELL (kõigil ekraanidel sama taimer) ───────────────────────────────
// Admin saab kella juhtida alati, mängijad LIVE turniiril (et väljaku ääres saaks lihtsalt PLAY vajutada).
router.post('/:id/kell', (req, res) => turniiriTegevus(req, res, tais(req.params.id, 1, 2147483647), async (client, t) => {
  if (!req.session.isAdmin && t.staatus !== 'kaimas') throw new Error('Kella saab käivitada, kui turniir on LIVE');
  if (t.mangu_tyyp === 'punktid') throw new Error('Punktimängus kella ei ole');
  const voor = req.body.voor == null ? null : tais(req.body.voor, 1, 40);
  if (voor && !(await client.query('SELECT 1 FROM padel_americano_mangud WHERE turniir_id=$1 AND voor=$2 LIMIT 1', [t.id, voor])).rows.length) throw new Error('Seda vooru veel pole');
  if (voor) await client.query('UPDATE padel_americano_turniirid SET aktiivne_voor=$1, voor_algus=NOW() WHERE id=$2', [voor, t.id]);
  else await client.query('UPDATE padel_americano_turniirid SET voor_algus=NULL WHERE id=$1', [t.id]);
}));

// ── STAATUS: ootel (ettevalmistus) → kaimas (LIVE) → lopetatud ──────────────────
router.put('/:id/staatus', noudaAdmin, async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  const staatus = ['ootel', 'kaimas', 'lopetatud'].includes(req.body.staatus) ? req.body.staatus : null;
  if (!id || !staatus) return res.json({ ok: false, veateade: 'Vale päring' });
  try {
    const r = await pool.query(
      `UPDATE padel_americano_turniirid SET staatus=$1::varchar, voor_algus = CASE WHEN $1::varchar='kaimas' THEN voor_algus ELSE NULL END
       WHERE id=$2 RETURNING id`, [staatus, id]);
    if (!r.rows.length) return res.json({ ok: false, veateade: 'Turniiri ei leitud' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Voorude vahetuse seaded: käsitsi / automaatselt + vahepaus (sek). Admin alati, mängijad LIVE ajal ei muuda.
router.put('/:id/seaded', noudaAdmin, async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  const paus = tais(req.body.vahepaus, 0, 600);
  try {
    await pool.query('UPDATE padel_americano_turniirid SET auto_voor=$1, vahepaus=COALESCE($2, vahepaus) WHERE id=$3', [!!req.body.auto_voor, paus, id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Uus LIVE-ekraani võti (vana link lakkab töötamast)
router.post('/:id/uus-voti', noudaAdmin, async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  const v = uusVoti();
  await pool.query('UPDATE padel_americano_turniirid SET tv_voti=$1 WHERE id=$2', [v, id]);
  res.json({ ok: true, tv_voti: v });
});

router.delete('/:id', noudaAdmin, async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  try {
    await pool.query('DELETE FROM padel_americano_turniirid WHERE id=$1', [id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

module.exports = router;
