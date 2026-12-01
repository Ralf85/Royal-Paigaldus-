// PADEL AMERICANO — turniirimoodul Padeli alla.
// Admin/mängija sisestab väljakute arvu, mänguaja ja osalejad → süsteem genereerib voorud nii,
// et iga mäng on uue paarilisega (ja seega alati erineva vastaspaariga). Skoori saab sisestada
// iga Padeli ligipääsuga mängija; pingerida arvutatakse mängude punktidest.
// Oma tabelid (padel_americano_*), luuakse automaatselt serveri käivitumisel.
const express = require('express');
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

// Kas turniiri tohib kustutada / lõpetada: admin või looja.
async function onOmanik(req, turniirId) {
  if (req.session.isAdmin) return true;
  const r = await pool.query('SELECT loodud_worker_id FROM padel_americano_turniirid WHERE id=$1', [turniirId]);
  return r.rows.length && r.rows[0].loodud_worker_id === req.session.workerId;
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

// Ühe mängija muudatus transaktsioonis: laeb mängija + turniiri (lukustatult), kontrollib, et turniir käib.
async function mangijaTegevus(req, res, tegevus) {
  const mid = tais(req.params.mid, 1, 2147483647);
  if (!mid) return res.json({ ok: false, veateade: 'Vale päring' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const m = await client.query('SELECT * FROM padel_americano_mangijad WHERE id=$1', [mid]);
    if (!m.rows.length) throw new Error('Mängijat ei leitud');
    const t = await client.query('SELECT * FROM padel_americano_turniirid WHERE id=$1 FOR UPDATE', [m.rows[0].turniir_id]);
    if (t.rows[0].staatus === 'lopetatud') throw new Error('Turniir on lõpetatud');
    const tulemus = await tegevus(client, m.rows[0], t.rows[0]);
    await client.query('COMMIT');
    res.json(Object.assign({ ok: true }, tulemus || {}));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.json({ ok: false, veateade: err.message });
  } finally {
    client.release();
  }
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

// ── MÄNGIJATE MUUTMINE TURNIIRI AJAL ──────────────────────────────────────
// Nime parandus (nt kirjaviga) — punktid jäävad samale mängijale.
router.put('/mangijad/:mid', (req, res) => mangijaTegevus(req, res, async (client, m) => {
  const nimi = puhastaNimi(req.body.nimi);
  if (!nimi) throw new Error('Sisesta nimi');
  await client.query('UPDATE padel_americano_mangijad SET nimi=$1 WHERE id=$2', [nimi, m.id]);
}));

// ASENDA: uus inimene võtab üle kõik lahkuja veel mängimata mängud (ka pooleli vooru omad).
// Lahkuja juba mängitud mängud ja punktid jäävad talle, asendaja alustab nullist.
router.post('/mangijad/:mid/asenda', (req, res) => mangijaTegevus(req, res, async (client, m, t) => {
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
  await client.query('UPDATE padel_americano_mangijad SET aktiivne=false WHERE id=$1', [m.id]);
  return { muudetudMange: muudetud };
}));

// EEMALDA (asendajat pole): mängija jääb pingeritta oma punktidega, aga alustamata voorud
// genereeritakse ülejäänud mängijatega uuesti.
router.post('/mangijad/:mid/eemalda', (req, res) => mangijaTegevus(req, res, async (client, m, t) => {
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
router.post('/mangijad/:mid/taasta', (req, res) => mangijaTegevus(req, res, async (client, m, t) => {
  if (m.aktiivne) throw new Error(m.nimi + ' on juba mängus');
  const topelt = await client.query(
    'SELECT 1 FROM padel_americano_mangijad WHERE turniir_id=$1 AND aktiivne AND LOWER(nimi)=LOWER($2)', [t.id, m.nimi]);
  if (topelt.rows.length) throw new Error(m.nimi + ' on juba turniiris');
  await client.query('UPDATE padel_americano_mangijad SET aktiivne=true WHERE id=$1', [m.id]);
  return await genereeriTulevased(client, t);
}));

// LISA MÄNGIJA (hiljaks jäänu vms): alustamata voorud genereeritakse uuesti koos temaga.
router.post('/:id/mangijad', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const t = await client.query('SELECT * FROM padel_americano_turniirid WHERE id=$1 FOR UPDATE', [id]);
    if (!t.rows.length) throw new Error('Turniiri ei leitud');
    if (t.rows[0].staatus === 'lopetatud') throw new Error('Turniir on lõpetatud');
    const n = (await client.query('SELECT COUNT(*)::int AS n FROM padel_americano_mangijad WHERE turniir_id=$1', [id])).rows[0].n;
    if (n >= 60) throw new Error('Liiga palju mängijaid');
    const o = await uusOsaleja(client, id, req.body);
    await client.query(
      `INSERT INTO padel_americano_mangijad (turniir_id, nimi, worker_id, kylaline_id, jrk) VALUES ($1,$2,$3,$4,$5)`,
      [id, o.nimi, o.worker_id, o.kylaline_id, o.jrk]);
    const g = await genereeriTulevased(client, t.rows[0]);
    await client.query('COMMIT');
    res.json(Object.assign({ ok: true }, g));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.json({ ok: false, veateade: err.message });
  } finally {
    client.release();
  }
});

// ── VALITAVAD MÄNGIJAD (Padeli mängijad + külalised) ──────────────────────
router.get('/kandidaadid', async (req, res) => {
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
    res.json({ ok: true, kandidaadid: r.rows, mina: req.session.workerId || null });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── TURNIIRIDE NIMEKIRI ───────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const r = await pool.query(`
      SELECT t.id, t.nimi, t.kuupaev, t.valjakud, t.kogu_aeg, t.mangu_aeg, t.staatus,
        (SELECT COUNT(*) FROM padel_americano_mangijad m WHERE m.turniir_id = t.id AND m.aktiivne)::int AS mangijaid,
        (SELECT COUNT(DISTINCT voor) FROM padel_americano_mangud g WHERE g.turniir_id = t.id)::int AS voore,
        (SELECT COUNT(*) FROM padel_americano_mangud g WHERE g.turniir_id = t.id AND g.skoor_a IS NOT NULL)::int AS mangitud,
        (SELECT COUNT(*) FROM padel_americano_mangud g WHERE g.turniir_id = t.id)::int AS mangu_kokku
      FROM padel_americano_turniirid t
      ORDER BY t.kuupaev DESC, t.id DESC
      LIMIT 100`);
    res.json({ ok: true, turniirid: r.rows });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── UUS TURNIIR ───────────────────────────────────────────────────────
router.post('/', async (req, res) => {
  const valjakud = tais(req.body.valjakud, 1, 10);
  const koguAeg = tais(req.body.kogu_aeg, 5, 600);
  const manguAeg = tais(req.body.mangu_aeg, 3, 120);
  const nimi = puhastaNimi(req.body.nimi) || 'Americano';
  const kuupaev = /^\d{4}-\d{2}-\d{2}$/.test(req.body.kuupaev || '') ? req.body.kuupaev : null;
  if (!valjakud) return res.json({ ok: false, veateade: 'Sisesta väljakute arv (1–10)' });
  if (!koguAeg || !manguAeg) return res.json({ ok: false, veateade: 'Sisesta mänguaeg' });
  const voore = Math.floor(koguAeg / manguAeg);
  if (voore < 1) return res.json({ ok: false, veateade: 'Kogu mänguaeg on lühem kui üks mäng' });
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
    osalejad.push({
      nimi: n,
      worker_id: tais(o.worker_id, 1, 2147483647),
      kylaline_id: tais(o.kylaline_id, 1, 2147483647)
    });
  });
  if (osalejad.length < 4) return res.json({ ok: false, veateade: 'Vaja vähemalt 4 osalejat' });
  if (osalejad.length > 48) return res.json({ ok: false, veateade: 'Liiga palju osalejaid (max 48)' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const t = await client.query(
      `INSERT INTO padel_americano_turniirid (nimi, kuupaev, valjakud, kogu_aeg, mangu_aeg, loodud_worker_id)
       VALUES ($1, COALESCE($2::date, CURRENT_DATE), $3, $4, $5, $6) RETURNING id`,
      [nimi, kuupaev, valjakud, koguAeg, manguAeg, req.session.workerId || null]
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
    const kava = A.genereeriAjakava(ids, valjakud, voore);
    await salvestaVoorud(client, turniirId, kava.voorud, 1);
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
  try {
    const t = await pool.query('SELECT * FROM padel_americano_turniirid WHERE id=$1', [id]);
    if (!t.rows.length) return res.json({ ok: false, veateade: 'Turniiri ei leitud' });
    const m = await pool.query(`
      SELECT m.id, m.nimi, m.worker_id, m.kylaline_id, m.jrk, m.aktiivne, m.asendas_id,
        CASE WHEN m.worker_id IS NULL THEN NULL ELSE COALESCE(
          (SELECT pf.foto_url FROM padel_liikmed pf WHERE pf.worker_id = m.worker_id AND pf.foto_url IS NOT NULL ORDER BY pf.id DESC LIMIT 1),
          (SELECT af.foto_url FROM tootaja_admin_fotod af WHERE af.worker_id = m.worker_id LIMIT 1)) END AS foto_url
      FROM padel_americano_mangijad m WHERE m.turniir_id=$1 ORDER BY m.jrk, m.id`, [id]);
    const g = await pool.query(
      'SELECT id, voor, valjak, a1, a2, b1, b2, skoor_a, skoor_b FROM padel_americano_mangud WHERE turniir_id=$1 ORDER BY voor, valjak', [id]);
    res.json({
      ok: true,
      turniir: t.rows[0],
      mangijad: m.rows,
      mangud: g.rows,
      server_aeg: new Date().toISOString(),
      mina: req.session.workerId || null,
      omanik: await onOmanik(req, id)
    });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── SKOOR ─────────────────────────────────────────────────────────────
router.put('/mangud/:id', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  const tyhi = v => v === null || v === undefined || v === '';
  const a = tyhi(req.body.skoor_a) ? null : tais(req.body.skoor_a, 0, 999);
  const b = tyhi(req.body.skoor_b) ? null : tais(req.body.skoor_b, 0, 999);
  if ((!tyhi(req.body.skoor_a) && a === null) || (!tyhi(req.body.skoor_b) && b === null)) return res.json({ ok: false, veateade: 'Vale skoor' });
  try {
    const r = await pool.query(
      `UPDATE padel_americano_mangud g SET skoor_a=$1, skoor_b=$2, muudetud=NOW()
       FROM padel_americano_turniirid t
       WHERE g.id=$3 AND t.id = g.turniir_id AND t.staatus <> 'lopetatud' RETURNING g.id`,
      [a, b, id]);
    if (!r.rows.length) return res.json({ ok: false, veateade: 'Mängu ei leitud või turniir on lõpetatud' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── LISA VOOR (nt aega jäi üle) ───────────────────────────────────────────
router.post('/:id/lisa-voor', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const t = await client.query('SELECT * FROM padel_americano_turniirid WHERE id=$1 FOR UPDATE', [id]);
    if (!t.rows.length) throw new Error('Turniiri ei leitud');
    if (t.rows[0].staatus === 'lopetatud') throw new Error('Turniir on lõpetatud');
    const ids = await aktiivsedIdd(client, id);
    if (ids.length < 4) throw new Error('Mängus on alla 4 mängija');
    const mangud = (await client.query('SELECT voor, a1, a2, b1, b2 FROM padel_americano_mangud WHERE turniir_id=$1', [id])).rows;
    const viimane = mangud.reduce((mx, m) => Math.max(mx, m.voor), 0);
    if (viimane >= 40) throw new Error('Rohkem voore lisada ei saa (max 40)');
    const h = A.ajaluguMangudest(ids, mangud);
    const voor = A.genereeriVoor(ids, t.rows[0].valjakud, h, 600);
    await salvestaVoorud(client, id, [voor.mangud], viimane + 1);
    await client.query('COMMIT');
    res.json({ ok: true, voor: viimane + 1, korduvaidPaarilisi: voor.korduvaidPaarilisi });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.json({ ok: false, veateade: err.message });
  } finally {
    client.release();
  }
});

// ── EEMALDA VIIMANE VOOR (ainult kui seal pole veel skoori) ─────────────────
router.delete('/:id/viimane-voor', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  try {
    const v = await pool.query('SELECT MAX(voor) AS v, COUNT(DISTINCT voor)::int AS n FROM padel_americano_mangud WHERE turniir_id=$1', [id]);
    const viimane = v.rows[0].v;
    if (!viimane || v.rows[0].n <= 1) return res.json({ ok: false, veateade: 'Viimast vooru ei saa eemaldada' });
    const s = await pool.query('SELECT 1 FROM padel_americano_mangud WHERE turniir_id=$1 AND voor=$2 AND (skoor_a IS NOT NULL OR skoor_b IS NOT NULL)', [id, viimane]);
    if (s.rows.length) return res.json({ ok: false, veateade: 'Selles voorus on juba skoor sisestatud' });
    await pool.query('DELETE FROM padel_americano_mangud WHERE turniir_id=$1 AND voor=$2', [id, viimane]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── SEGA UUESTI (kogu ajakava uuesti, kuni ühtegi skoori pole sisestatud) ─────
router.post('/:id/sega', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const t = await client.query('SELECT * FROM padel_americano_turniirid WHERE id=$1 FOR UPDATE', [id]);
    if (!t.rows.length) throw new Error('Turniiri ei leitud');
    const s = await client.query('SELECT 1 FROM padel_americano_mangud WHERE turniir_id=$1 AND (skoor_a IS NOT NULL OR skoor_b IS NOT NULL) LIMIT 1', [id]);
    if (s.rows.length) throw new Error('Skoore on juba sisestatud — uuesti segada ei saa');
    const voore = (await client.query('SELECT COUNT(DISTINCT voor)::int AS n FROM padel_americano_mangud WHERE turniir_id=$1', [id])).rows[0].n
      || Math.floor(t.rows[0].kogu_aeg / t.rows[0].mangu_aeg);
    const ids = await aktiivsedIdd(client, id);
    if (ids.length < 4) throw new Error('Mängus on alla 4 mängija');
    const kava = A.genereeriAjakava(ids, t.rows[0].valjakud, voore);
    await client.query('DELETE FROM padel_americano_mangud WHERE turniir_id=$1', [id]);
    await salvestaVoorud(client, id, kava.voorud, 1);
    await client.query('UPDATE padel_americano_turniirid SET aktiivne_voor=NULL, voor_algus=NULL WHERE id=$1', [id]);
    await client.query('COMMIT');
    res.json({ ok: true, korduvaidPaarilisi: kava.korduvaidPaarilisi });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    res.json({ ok: false, veateade: err.message });
  } finally {
    client.release();
  }
});

// ── VOORU KELL (kõigil telefonidel sama taimer) ────────────────────────────
router.post('/:id/kell', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  const voor = req.body.voor == null ? null : tais(req.body.voor, 1, 40);
  try {
    if (voor) await pool.query('UPDATE padel_americano_turniirid SET aktiivne_voor=$1, voor_algus=NOW() WHERE id=$2', [voor, id]);
    else await pool.query('UPDATE padel_americano_turniirid SET voor_algus=NULL WHERE id=$1', [id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── LÕPETA / AVA UUESTI ───────────────────────────────────────────────
router.put('/:id/staatus', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  const staatus = req.body.staatus === 'lopetatud' ? 'lopetatud' : 'kaimas';
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  try {
    if (!(await onOmanik(req, id))) return res.status(403).json({ ok: false, veateade: 'Seda saab teha ainult turniiri looja või admin' });
    await pool.query('UPDATE padel_americano_turniirid SET staatus=$1, voor_algus=NULL WHERE id=$2', [staatus, id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/:id', async (req, res) => {
  const id = tais(req.params.id, 1, 2147483647);
  if (!id) return res.json({ ok: false, veateade: 'Vale päring' });
  try {
    if (!(await onOmanik(req, id))) return res.status(403).json({ ok: false, veateade: 'Kustutada saab ainult turniiri looja või admin' });
    await pool.query('DELETE FROM padel_americano_turniirid WHERE id=$1', [id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

module.exports = router;
