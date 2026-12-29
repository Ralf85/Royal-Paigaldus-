const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { Parser } = require('json2csv');
const { csvFail, csvArv, csvKuupaev, onKuupaev, loeAastaKuu, failiPais } = require('../csvabi');
const { saadaTeavitus } = require('./push');
const { kogTeenitudSql, kogMakstudSql, tunnidKellaajast, cramoLounapaus } = require('../saldo');
const { Resend } = require('resend');
const cloudinary = require('cloudinary').v2;
const multer = require('multer');
function getCloudinary() {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
  });
  return cloudinary;
}
const fotoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Ainult pildifailid!'));
  }
});
// Tulevase töö manused: PDF (tööde kirjeldus, plaanid) või pilt.
const tulevaneFailUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf' || file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Lubatud on ainult PDF või pilt'));
  }
});
// Puhastab kliendilt tulnud failide nimekirja — lubame ainult meie Cloudinary aadresse.
function puhastaTulevaseFailid(failid) {
  if (!Array.isArray(failid)) return [];
  return failid
    .filter(f => f && typeof f.url === 'string' && /^https:\/\/res\.cloudinary\.com\//.test(f.url))
    .slice(0, 10)
    .map(f => ({
      url: f.url,
      public_id: String(f.public_id || '').slice(0, 300),
      nimi: String(f.nimi || 'fail.pdf').slice(0, 200),
      tyyp: f.tyyp === 'image' ? 'image' : 'raw'
    }));
}
function getResend() {
  console.log('RESEND_API_KEY:', process.env.RESEND_API_KEY ? 'OK' : 'PUUDUB');
  return new Resend(process.env.RESEND_API_KEY);
}

function noudaAdmin(req, res, next) {
  if (!req.session || !req.session.isAdmin) {
    return res.status(401).json({ ok: false, veateade: 'Admin õigused puuduvad' });
  }
  next();
}

// ── TÖÖTAJAD ──────────────────────────────────────────────────────

router.get('/tootajad', noudaAdmin, async (req, res) => {
  // ettevote_ids — millistesse ettevõtetesse töötaja on määratud (nt Tulevaste tööde valikus näidatakse ainult neid)
  const r = await pool.query(
    `SELECT w.id, w.nimi, w.pin, w.aktiivne, w.email, COALESCE(w.arhiveeritud,false) as arhiveeritud,
            COALESCE((SELECT array_agg(we.ettevote_id) FROM worker_ettevotted we WHERE we.worker_id = w.id), '{}') AS ettevote_ids
     FROM workers w WHERE COALESCE(w.konto_tyyp,'too') = 'too' ORDER BY w.nimi`   // pereliikmed (konto_tyyp='pere') on eraldi: /inimesed
  );
  res.json(r.rows);
});

// ── INIMESED JA ÕIGUSED (TÖÖ | ERAELU) ───────────────────────────
// Üks konto inimese kohta (workers rida, üks PIN). Tööõigused = ettevõtted (worker_ettevotted, haldus Töötajate all).
// Eraelu õigused = moodulite lubade tabelid, mida moodulid ise kontrollivad (samad tabelid mis enne — midagi ei kolitud):
//   padel → padel_lubatud, viktoriin → vk_lubatud, pere (Pere köök) → pere_lubatud, kulujagaja → kj_lubatud
//   reis (Reisiplaan) → reis_lubatud, kell (Pokkerikell peredele, /kell) → kell_lubatud. Kulujagaja ja Reisiplaan: lubatud konto loob oma üritused/reisid; admin teiste
//   perede omi ei näe — vt routes/kulujagaja.js ja routes/reis.js.
// Pereliikme konto (konto_tyyp='pere') ei ole töötajate nimekirjas, kokkuvõttes ega raportites ning server ei lase teda
// tööandmete API-dele (server.js tooKaitse). Admin näeb siin ainult lube, mitte perede andmeid.
const ERAELU_OIGUSED = {
  padel:     { tabel: 'padel_lubatud', loo: null },
  viktoriin: { tabel: 'vk_lubatud',    loo: 'CREATE TABLE IF NOT EXISTS vk_lubatud (worker_id INTEGER PRIMARY KEY, loodud TIMESTAMPTZ DEFAULT NOW())' },
  pere:      { tabel: 'pere_lubatud',  loo: 'CREATE TABLE IF NOT EXISTS pere_lubatud (worker_id INTEGER PRIMARY KEY, lisatud TIMESTAMPTZ DEFAULT NOW())' },
  kulujagaja:{ tabel: 'kj_lubatud',    loo: 'CREATE TABLE IF NOT EXISTS kj_lubatud (worker_id INTEGER PRIMARY KEY, lisatud TIMESTAMPTZ DEFAULT NOW())' },
  reis:      { tabel: 'reis_lubatud',  loo: 'CREATE TABLE IF NOT EXISTS reis_lubatud (worker_id INTEGER PRIMARY KEY, lisatud TIMESTAMPTZ DEFAULT NOW())' },
  kell:      { tabel: 'kell_lubatud',  loo: 'CREATE TABLE IF NOT EXISTS kell_lubatud (worker_id INTEGER PRIMARY KEY, lisatud TIMESTAMPTZ DEFAULT NOW())' }
};
async function eraeluTabelid() {
  for (const m of Object.values(ERAELU_OIGUSED)) if (m.loo) await pool.query(m.loo);
}

router.get('/inimesed', noudaAdmin, async (req, res) => {
  try {
    await eraeluTabelid();
    await require('./pere').valmis();   // pere_liikmed peab olemas olema (leibkonnad)
    const r = await pool.query(
      `SELECT w.id, w.nimi, w.pin, COALESCE(w.konto_tyyp,'too') AS konto_tyyp,
              (SELECT COUNT(*)::int FROM worker_ettevotted we WHERE we.worker_id = w.id) AS ettevotteid,
              EXISTS(SELECT 1 FROM padel_lubatud x WHERE x.worker_id = w.id) AS padel,
              EXISTS(SELECT 1 FROM vk_lubatud x WHERE x.worker_id = w.id) AS viktoriin,
              (EXISTS(SELECT 1 FROM pere_lubatud x WHERE x.worker_id = w.id) OR EXISTS(SELECT 1 FROM pere_liikmed x WHERE x.kasutaja = 'w' || w.id)) AS pere,
              EXISTS(SELECT 1 FROM kj_lubatud x WHERE x.worker_id = w.id) AS kulujagaja,
              EXISTS(SELECT 1 FROM reis_lubatud x WHERE x.worker_id = w.id) AS reis,
              EXISTS(SELECT 1 FROM kell_lubatud x WHERE x.worker_id = w.id) AS kell,
              (SELECT COUNT(*)::int FROM tookirjed t WHERE t.worker_id = w.id) AS tookirjeid,
              EXISTS(SELECT 1 FROM maksed x WHERE x.worker_id = w.id) AS maksed
       FROM workers w
       WHERE w.aktiivne = true AND COALESCE(w.arhiveeritud,false) = false AND w.id <> 17
       ORDER BY (COALESCE(w.konto_tyyp,'too') = 'pere') DESC, w.nimi`
    );
    // Pere köögi leibkond (ainult nimi ja roll — admin köögi sisu ei näe)
    const pl = await require('./pere').adminLeibkonnad();
    const liige = {}; pl.liikmed.forEach(x => { liige[x.kasutaja] = x; });
    const lkNimi = {}; pl.leibkonnad.forEach(x => { lkNimi[x.id] = x.nimi; });
    r.rows.forEach(p => {
      const x = liige['w' + p.id];
      p.leibkond_id = x ? x.leibkond_id : null;
      p.leibkond = x ? lkNimi[x.leibkond_id] : null;
      p.leibkonna_omanik = !!(x && x.roll === 'omanik');
      p.too_ajalugu = p.tookirjeid > 0 || p.maksed;
    });
    const admin = liige['admin'];
    res.json({ ok: true, inimesed: r.rows, leibkonnad: pl.leibkonnad, minu_leibkond_id: admin ? admin.leibkond_id : null });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Konto leibkond (milline Pere köök): { leibkond_id } | { uus: 'nimi' } | { eemalda: true }
router.put('/inimesed/:id/leibkond', noudaAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const valik = b.uus ? { uus: b.uus } : b.leibkond_id ? { leibkond_id: b.leibkond_id } : { eemalda: true };
    res.json(await require('./pere').adminSeaLeibkond(req.params.id, valik));
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Uus pereliikme konto (ei ole töötaja). PIN peab olema unikaalne kõigi kontode peale.
router.post('/inimesed', noudaAdmin, async (req, res) => {
  const nimi = String((req.body || {}).nimi || '').trim();
  const pin = String((req.body || {}).pin || '').trim();
  if (!nimi) return res.json({ ok: false, veateade: 'Sisesta nimi' });
  if (!/^\d{4,10}$/.test(pin)) return res.json({ ok: false, veateade: 'PIN peab olema 4–10 numbrit' });
  try {
    const r = await pool.query(`INSERT INTO workers (nimi, pin, konto_tyyp) VALUES ($1,$2,'pere') RETURNING id`, [nimi.slice(0, 100), pin]);
    res.json({ ok: true, id: r.rows[0].id });
  } catch (err) {
    if (err.code === '23505') return res.json({ ok: false, veateade: 'See PIN on juba kasutusel' });
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Konto tüübi muutmine. Pereliikmeks saab teha ainult konto, millel pole ühtegi ettevõtet — tööandmed jäävad alles
// ja tüübi saab alati tagasi muuta.
router.put('/inimesed/:id/tyyp', noudaAdmin, async (req, res) => {
  const tyyp = (req.body || {}).konto_tyyp;
  if (tyyp !== 'pere' && tyyp !== 'too') return res.json({ ok: false, veateade: 'Vale konto tüüp' });
  try {
    if (tyyp === 'pere') {
      const e = await pool.query('SELECT COUNT(*)::int AS n FROM worker_ettevotted WHERE worker_id=$1', [req.params.id]);
      if (e.rows[0].n > 0) return res.json({ ok: false, veateade: 'Sellel kontol on ettevõtted. Eemalda need enne Töötajate all — siis saab teha pereliikmeks.' });
      // Üks konto, mitu rolli: töötaja, kellel on tööajalugu, jääb töötajaks (tunnid, maksed, raportid säilivad).
      // Pereliikme õigused annab talle lihtsalt linnuke — konto tüüpi pole vaja muuta.
      const a = await pool.query(`SELECT (SELECT COUNT(*) FROM tookirjed WHERE worker_id=$1) + (SELECT COUNT(*) FROM maksed WHERE worker_id=$1) AS n`, [req.params.id]);
      if (Number(a.rows[0].n) > 0) return res.json({ ok: false, veateade: 'Sellel kontol on tööajalugu (tunnid või maksed). Ta jääb töötajaks, et ajalugu säiliks — pereliikme õigused annavad talle linnukesed.' });
    }
    const r = await pool.query('UPDATE workers SET konto_tyyp=$1 WHERE id=$2 AND id <> 17', [tyyp, req.params.id]);
    if (!r.rowCount) return res.json({ ok: false, veateade: 'Kontot ei leitud' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Eraelu mooduli luba sisse/välja (sama tabel, mida moodul ise kontrollib).
router.put('/inimesed/:id/oigus', noudaAdmin, async (req, res) => {
  const m = ERAELU_OIGUSED[(req.body || {}).moodul];
  if (!m) return res.json({ ok: false, veateade: 'Tundmatu moodul' });
  const wid = parseInt(req.params.id, 10);
  if (!wid) return res.json({ ok: false, veateade: 'Vale konto' });
  try {
    await eraeluTabelid();
    const w = await pool.query('SELECT 1 FROM workers WHERE id=$1', [wid]);
    if (!w.rows.length) return res.json({ ok: false, veateade: 'Kontot ei leitud' });
    if (!(req.body || {}).lubatud && req.body.moodul === 'pere') {
      // Pere köögi linnuke maha = ligipääs kööki kaob (konto eemaldatakse leibkonnast). Köögi omanikku ei eemaldata.
      const e = await require('./pere').adminSeaLeibkond(wid, { eemalda: true });
      if (!e.ok) return res.json(e);
    }
    if ((req.body || {}).lubatud) await pool.query(`INSERT INTO ${m.tabel} (worker_id) VALUES ($1) ON CONFLICT DO NOTHING`, [wid]);
    else await pool.query(`DELETE FROM ${m.tabel} WHERE worker_id=$1`, [wid]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── TÖÖTAJATE PILDID (ainult admin näeb) ─────────────────────────
// Tagastab iga töötaja pildi: esmalt admini enda üles laetud pilt, selle puudumisel
// Padeli profiilipilt (kui töötaja on Padelis pildi lisanud). allikas = 'admin' | 'padel'.
router.get('/tootaja-fotod', noudaAdmin, async (req, res) => {
  try {
    const adm = await pool.query(
      `SELECT f.worker_id, w.nimi, f.foto_url FROM tootaja_admin_fotod f JOIN workers w ON w.id=f.worker_id`
    );
    let padel = { rows: [] };
    try {
      padel = await pool.query(
        `SELECT DISTINCT ON (pl.worker_id) pl.worker_id, w.nimi, pl.foto_url
         FROM padel_liikmed pl JOIN workers w ON w.id=pl.worker_id
         WHERE pl.foto_url IS NOT NULL AND pl.worker_id IS NOT NULL
         ORDER BY pl.worker_id, pl.id DESC`
      );
    } catch (e) { /* Padeli tabelit pole — pole hullu */ }
    const tulemus = {};
    padel.rows.forEach(r => { tulemus[r.worker_id] = { worker_id: r.worker_id, nimi: r.nimi, foto_url: r.foto_url, allikas: 'padel' }; });
    adm.rows.forEach(r => { tulemus[r.worker_id] = { worker_id: r.worker_id, nimi: r.nimi, foto_url: r.foto_url, allikas: 'admin' }; });
    res.json({ ok: true, fotod: Object.values(tulemus) });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.post('/tootajad/:id/foto', noudaAdmin, fotoUpload.single('foto'), async (req, res) => {
  if (!req.file) return res.json({ ok: false, veateade: 'Pilti ei leitud' });
  try {
    const w = await pool.query('SELECT id FROM workers WHERE id=$1', [req.params.id]);
    if (!w.rows.length) return res.json({ ok: false, veateade: 'Töötajat ei leitud' });
    const vana = await pool.query('SELECT foto_public_id FROM tootaja_admin_fotod WHERE worker_id=$1', [req.params.id]);
    if (vana.rows.length && vana.rows[0].foto_public_id) {
      try { await getCloudinary().uploader.destroy(vana.rows[0].foto_public_id); } catch (e) {}
    }
    const result = await new Promise((resolve, reject) => {
      const stream = getCloudinary().uploader.upload_stream(
        { folder: 'royal-paigaldus/tootajad', resource_type: 'image', quality: 'auto', transformation: [{ width: 300, height: 300, crop: 'fill', gravity: 'face' }] },
        (err, result) => err ? reject(err) : resolve(result)
      );
      stream.end(req.file.buffer);
    });
    await pool.query(
      `INSERT INTO tootaja_admin_fotod (worker_id, foto_url, foto_public_id, muudetud) VALUES ($1,$2,$3,NOW())
       ON CONFLICT (worker_id) DO UPDATE SET foto_url=EXCLUDED.foto_url, foto_public_id=EXCLUDED.foto_public_id, muudetud=NOW()`,
      [req.params.id, result.secure_url, result.public_id]
    );
    res.json({ ok: true, foto_url: result.secure_url });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/tootajad/:id/foto', noudaAdmin, async (req, res) => {
  try {
    const vana = await pool.query('DELETE FROM tootaja_admin_fotod WHERE worker_id=$1 RETURNING foto_public_id', [req.params.id]);
    if (vana.rows.length && vana.rows[0].foto_public_id) {
      try { await getCloudinary().uploader.destroy(vana.rows[0].foto_public_id); } catch (e) {}
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.post('/tootajad', noudaAdmin, async (req, res) => {
  const { nimi, pin, email } = req.body;
  try {
    await pool.query('INSERT INTO workers (nimi, pin, email) VALUES ($1, $2, $3)', [nimi, pin, email || null]);
    res.json({ ok: true });
  } catch (err) {
    if (err.code === '23505') return res.json({ ok: false, veateade: 'See PIN on juba kasutusel' });
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.put('/tootajad/:id', noudaAdmin, async (req, res) => {
  const { nimi, pin, aktiivne, email } = req.body;
  try {
    const enne = await pool.query('SELECT pin, aktiivne FROM workers WHERE id=$1', [req.params.id]);
    await pool.query('UPDATE workers SET nimi=$1, pin=$2, aktiivne=$3, email=$4 WHERE id=$5', [nimi, pin, aktiivne, email || null, req.params.id]);
    // Deaktiveerimisel või PIN-i vahetamisel lõpetame töötaja kõik sisselogimised — muidu pääseks ta
    // (või lekkinud PIN-i kasutaja) vana sisselogimisega edasi kuni 180 päeva.
    if (enne.rows.length && (aktiivne === false || String(enne.rows[0].pin) !== String(pin))) {
      await pool.query('DELETE FROM worker_sessions WHERE worker_id=$1', [req.params.id]);
      await pool.query('DELETE FROM avakuva_votmed WHERE worker_id=$1', [req.params.id]).catch(() => {});   // avakuva ikoonid logivad ka välja
      await pool.query("DELETE FROM mcp_lubad WHERE kasutaja=$1", ['w' + req.params.id]).catch(() => {});   // ChatGPT ühendus samuti
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/tootajad/:id', noudaAdmin, async (req, res) => {
  // Kõik ühes tehingus: kui töötajat ei saa kustutada (nt tal on Merekohviku vahetusi või X-seeria
  // korvide märkeid, mis viitavad talle), ei kustu ka tema tunnid ega maksed poolikult ära.
  const klient = await pool.connect();
  try {
    await klient.query('BEGIN');
    await klient.query('DELETE FROM tookirjed WHERE worker_id=$1', [req.params.id]);
    await klient.query('DELETE FROM tulevased_tood WHERE worker_id=$1', [req.params.id]);
    await klient.query('DELETE FROM maksed WHERE worker_id=$1', [req.params.id]);
    await klient.query('DELETE FROM worker_ettevotted WHERE worker_id=$1', [req.params.id]);
    await klient.query('DELETE FROM worker_sessions WHERE worker_id=$1', [req.params.id]);
    await klient.query('DELETE FROM workers WHERE id=$1', [req.params.id]);
    await klient.query('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    await klient.query('ROLLBACK').catch(() => {});
    if (err.code === '23503') {
      return res.json({ ok: false, veateade: 'Seda töötajat ei saa kustutada, sest tema nimel on muid andmeid (nt Merekohviku graafik või X-seeria). Arhiveeri ta selle asemel — midagi ei kustutatud.' });
    }
    res.status(500).json({ ok: false, veateade: err.message });
  } finally {
    klient.release();
  }
});

// ── TÖÖTAJA ARHIVEERIMINE (endised töötajad — peidus, ilma andmeid kustutamata) ──

router.put('/tootajad/:id/arhiveeri', noudaAdmin, async (req, res) => {
  const { arhiveeritud } = req.body;
  try {
    if (arhiveeritud) {
      // Arhiveerimisel keelame kohe ka sisselogimise (endine töötaja ei saa enam tootaja.html-i)
      await pool.query('UPDATE workers SET arhiveeritud=true, aktiivne=false WHERE id=$1', [req.params.id]);
      await pool.query('DELETE FROM worker_sessions WHERE worker_id=$1', [req.params.id]);
      await pool.query('DELETE FROM avakuva_votmed WHERE worker_id=$1', [req.params.id]).catch(() => {});   // avakuva ikoonid logivad ka välja
      await pool.query("DELETE FROM mcp_lubad WHERE kasutaja=$1", ['w' + req.params.id]).catch(() => {});   // ChatGPT ühendus samuti
    } else {
      // Taastamisel muutub töötaja kohe aktiivseks (ilmub tavalisse nimekirja ja saab sisse logida).
      // Varem jäi ta mitteaktiivseks ja "kadus": arhiivist läinud, aga aktiivsete all teda polnud.
      await pool.query('UPDATE workers SET arhiveeritud=false, aktiivne=true WHERE id=$1', [req.params.id]);
    }
    await pool.query(
      `INSERT INTO audit_log (worker_id, tegevus, details, ip_aadress) VALUES ($1, $2, $3, $4)`,
      [req.params.id, arhiveeritud ? 'ADMIN_ARHIVEERIS_TOOTAJA' : 'ADMIN_TAASTAS_TOOTAJA', JSON.stringify({}), req.ip]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── VAHETA ROLL (admin logib end kiirelt töötaja vaatesse ilma PIN-koodita) ──

router.post('/vaheta-roll/:id', noudaAdmin, async (req, res) => {
  try {
    const w = await pool.query('SELECT * FROM workers WHERE id=$1', [req.params.id]);
    if (!w.rows.length) return res.status(404).json({ ok: false, veateade: 'Töötajat ei leitud' });
    const worker = w.rows[0];
    if (!worker.aktiivne || worker.arhiveeritud) {
      return res.status(400).json({ ok: false, veateade: 'Ainult aktiivsete, arhiveerimata töötajate vahel saab rolli vahetada' });
    }
    const token = await req.saveSession({ workerId: worker.id, workerNimi: worker.nimi });
    // Rollivahetuse sessioon kehtib 12 tundi. Sessiooni kehtivust kontrollitakse server.js-is kujul
    // "loodud > NOW() - 180 päeva" (WORKER_SESSIOON_PAEVI) — loomise aeg nihutatakse nii, et alles jääb 12 h.
    await pool.query(
      `UPDATE worker_sessions SET loodud = NOW() - INTERVAL '180 days' + INTERVAL '12 hours' WHERE token=$1`,
      [token]
    );
    await pool.query(
      `INSERT INTO audit_log (worker_id, tegevus, details, ip_aadress) VALUES ($1, $2, $3, $4)`,
      [worker.id, 'ADMIN_VAHETAS_ROLLI', JSON.stringify({ nimi: worker.nimi }), req.ip]
    );
    res.json({ ok: true, token, nimi: worker.nimi, workerId: worker.id });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── TÖÖTAJA ETTEVÕTTED ────────────────────────────────────────────

router.get('/tootaja-ettevotted/:workerId', noudaAdmin, async (req, res) => {
  const r = await pool.query(
    `SELECT we.*, e.nimi as ettevote_nimi, e.tyyp
     FROM worker_ettevotted we
     JOIN ettevotted e ON we.ettevote_id = e.id
     WHERE we.worker_id = $1`,
    [req.params.workerId]
  );
  res.json(r.rows);
});

router.post('/tootaja-ettevotted', noudaAdmin, async (req, res) => {
  const { worker_id, ettevote_id, tunnitasu } = req.body;
  try {
    await pool.query(
      `INSERT INTO worker_ettevotted (worker_id, ettevote_id, tunnitasu)
       VALUES ($1, $2, $3)
       ON CONFLICT (worker_id, ettevote_id) DO UPDATE SET tunnitasu = $3`,
      [worker_id, ettevote_id, tunnitasu]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/tootaja-ettevotted/:workerId/:ettevoteId', noudaAdmin, async (req, res) => {
  await pool.query(
    'DELETE FROM worker_ettevotted WHERE worker_id=$1 AND ettevote_id=$2',
    [req.params.workerId, req.params.ettevoteId]
  );
  res.json({ ok: true });
});

// ── ETTEVÕTTED ────────────────────────────────────────────────────

router.get('/ettevotted', noudaAdmin, async (req, res) => {
  const r = await pool.query('SELECT * FROM ettevotted ORDER BY id');
  res.json(r.rows);
});

// ── OBJEKTID ──────────────────────────────────────────────────────

router.get('/objektid', async (req, res) => {
  // Objektide/klientide nimekiri ainult sisseloginud kasutajale (varem oli avalik)
  if (!req.session || (!req.session.isAdmin && !req.session.workerId)) return res.status(401).json([]);
  try {
    const { ettevote_id } = req.query;
    let q = `SELECT o.*, e.nimi as ettevote_nimi FROM objektid o
       JOIN ettevotted e ON o.ettevote_id = e.id`;
    const params = [];
    if (ettevote_id) { params.push(ettevote_id); q += ` WHERE o.ettevote_id = $${params.length}`; }
    q += ` ORDER BY e.id, o.nimi`;
    const r = await pool.query(q, params);
    res.json(r.rows);
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.post('/objektid', noudaAdmin, async (req, res) => {
  const { nimi, ettevote_id, pood_number } = req.body;
  try {
    await pool.query('INSERT INTO objektid (nimi, ettevote_id, pood_number) VALUES ($1, $2, $3)', [nimi, ettevote_id, pood_number || null]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.put('/objektid/:id', noudaAdmin, async (req, res) => {
  const { nimi, aktiivne, pood_number } = req.body;
  // pood_number muudetakse ainult siis, kui see päringus kaasas on — muidu jääb alles (admini objektide tabel saadab ainult nime ja aktiivsuse)
  if (Object.prototype.hasOwnProperty.call(req.body, 'pood_number')) {
    await pool.query('UPDATE objektid SET nimi=$1, aktiivne=$2, pood_number=$3 WHERE id=$4', [nimi, aktiivne, pood_number || null, req.params.id]);
  } else {
    await pool.query('UPDATE objektid SET nimi=$1, aktiivne=$2 WHERE id=$3', [nimi, aktiivne, req.params.id]);
  }
  res.json({ ok: true });
});

// ── MAKSED ────────────────────────────────────────────────────────

router.get('/maksed', async (req, res) => {
  const isAdmin = req.session && req.session.isAdmin;
  let { worker_id, aasta, kuu } = req.query;
  if (worker_id === 'self') {
    if (!req.session || !req.session.workerId) return res.status(401).json([]);
    worker_id = req.session.workerId;
  } else if (!isAdmin) {
    return res.status(401).json([]);
  }
  let q = `SELECT m.*, w.nimi as worker_nimi, e.nimi as ettevote_nimi FROM maksed m JOIN workers w ON m.worker_id=w.id LEFT JOIN ettevotted e ON m.ettevote_id=e.id WHERE 1=1`;
  const params = [];
  if (worker_id) { params.push(worker_id); q += ` AND m.worker_id=$${params.length}`; }
  if (aasta) { params.push(aasta); q += ` AND EXTRACT(YEAR FROM m.kuupaev)=$${params.length}`; }
  if (kuu) { params.push(kuu); q += ` AND EXTRACT(MONTH FROM m.kuupaev)=$${params.length}`; }
  q += ' ORDER BY m.kuupaev DESC';
  const r = await pool.query(q, params);
  res.json(r.rows);
});

// Maksete muudatused lähevad tegevuste logisse (worker_id = töötaja, kellele maksti), et oleks jälg.
async function makseLogi(db, req, workerId, tegevus, details) {
  try {
    await db.query(
      `INSERT INTO audit_log (worker_id, tegevus, details, ip_aadress) VALUES ($1, $2, $3, $4)`,
      [workerId || null, tegevus, JSON.stringify(details), req.ip || null]
    );
  } catch (e) { console.warn('Makse logimine ebaõnnestus:', e.message); }
}
function makseKokkuvote(m) {
  if (!m) return null;
  const kp = m.kuupaev instanceof Date
    ? m.kuupaev.getFullYear() + '-' + String(m.kuupaev.getMonth() + 1).padStart(2, '0') + '-' + String(m.kuupaev.getDate()).padStart(2, '0')
    : String(m.kuupaev || '').slice(0, 10);
  return { makse_id: m.id, worker_id: m.worker_id, summa: parseFloat(m.summa).toFixed(2), kuupaev: kp, kommentaar: m.kommentaar || '', ettevote_id: m.ettevote_id || null };
}

router.post('/maksed', noudaAdmin, async (req, res) => {
  const { worker_id, summa, kuupaev, kommentaar, ettevote_id } = req.body;
  const r = await pool.query(
    'INSERT INTO maksed (worker_id, summa, kuupaev, kommentaar, ettevote_id) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [worker_id, summa, kuupaev, kommentaar || '', ettevote_id || null]
  );
  await makseLogi(pool, req, worker_id, 'MAKSE_LISATUD', makseKokkuvote(r.rows[0]));
  res.json({ ok: true });
});

// "Maksa kõik": mitu makset korraga, kõik või mitte ükski (tehing)
router.post('/maksed/mitu', noudaAdmin, async (req, res) => {
  const { kuupaev, kommentaar, maksed } = req.body || {};
  if (!onKuupaev(kuupaev)) return res.status(400).json({ ok: false, veateade: 'Vali kuupäev' });
  if (!Array.isArray(maksed) || !maksed.length) return res.status(400).json({ ok: false, veateade: 'Ühtegi makset pole valitud' });
  const read = [];
  for (const m of maksed) {
    const wid = parseInt(m.worker_id, 10);
    const summa = Math.round(parseFloat(m.summa) * 100) / 100;
    if (!wid || !isFinite(summa) || summa <= 0) return res.status(400).json({ ok: false, veateade: 'Vigane summa' });
    read.push({ wid, summa, ettevote_id: m.ettevote_id ? parseInt(m.ettevote_id, 10) || null : null });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const r of read) {
      const ins = await client.query(
        'INSERT INTO maksed (worker_id, summa, kuupaev, kommentaar, ettevote_id) VALUES ($1,$2,$3,$4,$5) RETURNING *',
        [r.wid, r.summa, kuupaev, kommentaar || '', r.ettevote_id]
      );
      await makseLogi(client, req, r.wid, 'MAKSE_LISATUD', { ...makseKokkuvote(ins.rows[0]), korraga: true });
    }
    await client.query('COMMIT');
    res.json({ ok: true, lisatud: read.length, kokku: read.reduce((s, r) => s + r.summa, 0).toFixed(2) });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Maksa kõik viga:', e.message);
    res.status(500).json({ ok: false, veateade: 'Makseid ei salvestatud (ükski makse ei läinud kirja). Proovi uuesti.' });
  } finally {
    client.release();
  }
});

router.patch('/maksed/:id', noudaAdmin, async (req, res) => {
  const { worker_id, summa, kuupaev, kommentaar, ettevote_id } = req.body;
  const vana = await pool.query('SELECT * FROM maksed WHERE id=$1', [req.params.id]);
  const r = await pool.query(
    'UPDATE maksed SET worker_id=$1, summa=$2, kuupaev=$3, kommentaar=$4, ettevote_id=$5 WHERE id=$6 RETURNING *',
    [worker_id, summa, kuupaev, kommentaar || '', ettevote_id || null, req.params.id]
  );
  if (r.rows.length) await makseLogi(pool, req, worker_id, 'MAKSE_MUUDETUD', { vana: makseKokkuvote(vana.rows[0]), uus: makseKokkuvote(r.rows[0]) });
  res.json({ ok: true });
});

router.delete('/maksed/:id', noudaAdmin, async (req, res) => {
  const r = await pool.query('DELETE FROM maksed WHERE id=$1 RETURNING *', [req.params.id]);
  if (r.rows.length) await makseLogi(pool, req, r.rows[0].worker_id, 'MAKSE_KUSTUTATUD', makseKokkuvote(r.rows[0]));
  res.json({ ok: true });
});

// ── KATE KLIENTIDE KAUPA ───────────────────────────────────────────
// Valitud kuu tunnid ettevõtte (kliendi) kaupa: arvele = tunnid × kliendi tunnihind (ettevotted.arve_tunnihind),
// töötajate tasu = tunnid × töötaja tunnitasu (sama reegel mis kokkuvõttes). Km-hüvitis ja kulud eraldi veerus.
router.get('/kate', noudaAdmin, async (req, res) => {
  const ak = loeAastaKuu(req.query.aasta, req.query.kuu);
  if (!ak) return res.status(400).json({ ok: false, veateade: 'Vigane kuu' });
  const algus = `${ak.aasta}-${String(ak.kuu).padStart(2, '0')}-01`;
  const r = await pool.query(
    `SELECT e.id, e.nimi, e.tyyp, e.arve_tunnihind,
            COALESCE(SUM(t.tunnid), 0) AS tunnid,
            COALESCE(SUM(t.tunnid * COALESCE(t.muu_tunnitasu, we.tunnitasu, 0)), 0) AS tasu,
            COALESCE(SUM(COALESCE(t.km_raha, 0) + COALESCE(t.lisakulu_summa, 0)), 0) AS kulud,
            COUNT(t.id)::int AS kirjeid
     FROM ettevotted e
     JOIN tookirjed t ON t.ettevote_id = e.id AND t.kuupaev >= $1::date AND t.kuupaev < $1::date + INTERVAL '1 month'
     LEFT JOIN worker_ettevotted we ON we.worker_id = t.worker_id AND we.ettevote_id = t.ettevote_id
     GROUP BY e.id ORDER BY SUM(t.tunnid) DESC`,
    [algus]
  );
  res.json({ ok: true, read: r.rows.map(x => {
    const tunnid = parseFloat(x.tunnid) || 0;
    const hind = x.arve_tunnihind == null ? null : parseFloat(x.arve_tunnihind);
    const tasu = parseFloat(x.tasu) || 0;
    const kulud = parseFloat(x.kulud) || 0;
    const arvele = hind == null ? null : tunnid * hind;
    return {
      id: x.id, nimi: x.nimi, tyyp: x.tyyp, kirjeid: x.kirjeid,
      tunnid: tunnid.toFixed(2), hind: hind == null ? null : hind.toFixed(2),
      arvele: arvele == null ? null : arvele.toFixed(2), tasu: tasu.toFixed(2), kulud: kulud.toFixed(2),
      kate: arvele == null ? null : (arvele - tasu - kulud).toFixed(2)
    };
  }) });
});

router.put('/ettevotted/:id/tunnihind', noudaAdmin, async (req, res) => {
  const raw = req.body && req.body.hind;
  const hind = raw === '' || raw == null ? null : parseFloat(String(raw).replace(',', '.'));
  if (hind !== null && !(hind >= 0 && hind < 1000)) return res.status(400).json({ ok: false, veateade: 'Kontrolli tunnihinda' });
  await pool.query('UPDATE ettevotted SET arve_tunnihind=$1 WHERE id=$2', [hind, req.params.id]);
  res.json({ ok: true });
});

// ── KUU SULGEMINE ──────────────────────────────────────────────────
router.get('/kuu-lukud', noudaAdmin, async (req, res) => {
  const r = await pool.query('SELECT aasta, kuu, lukustatud FROM kuu_lukud ORDER BY aasta DESC, kuu DESC');
  res.json({ ok: true, lukud: r.rows });
});

router.post('/kuu-lukk', noudaAdmin, async (req, res) => {
  const aasta = parseInt(req.body && req.body.aasta, 10);
  const kuu = parseInt(req.body && req.body.kuu, 10);
  const lukus = !!(req.body && req.body.lukus);
  if (!(aasta >= 2020 && aasta <= 2100) || !(kuu >= 1 && kuu <= 12)) return res.status(400).json({ ok: false, veateade: 'Vigane kuu' });
  if (lukus) await pool.query('INSERT INTO kuu_lukud (aasta, kuu) VALUES ($1, $2) ON CONFLICT DO NOTHING', [aasta, kuu]);
  else await pool.query('DELETE FROM kuu_lukud WHERE aasta=$1 AND kuu=$2', [aasta, kuu]);
  await makseLogi(pool, req, null, lukus ? 'KUU_SULETUD' : 'KUU_AVATUD', { aasta, kuu });
  res.json({ ok: true, lukus });
});

// ── TULEVASED TÖÖD ────────────────────────────────────────────────

router.get('/tulevased', noudaAdmin, async (req, res) => {
  const { ettevote_id } = req.query;
  let q = `SELECT t.*, w.nimi as worker_nimi, w.email as worker_email, e.nimi as ettevote_nimi,
            COALESCE(o.nimi,'') as objekt_nimi
     FROM tulevased_tood t
     JOIN workers w ON t.worker_id=w.id
     JOIN ettevotted e ON t.ettevote_id=e.id
     LEFT JOIN objektid o ON t.objekt_id=o.id
     WHERE t.kuupaev >= CURRENT_DATE`;
  const params = [];
  if (ettevote_id) { params.push(ettevote_id); q += ` AND t.ettevote_id = $${params.length}`; }
  q += ` ORDER BY t.kuupaev, t.algus_kell`;
  const r = await pool.query(q, params);
  res.json(r.rows);
});

// Faili üleslaadimine tulevase töö juurde. Fail laetakse üles ÜKS kord ja sama viide pannakse
// kõigile valitud töötajatele (POST /tulevased väli "failid").
router.post('/tulevased/fail', noudaAdmin, (req, res) => {
  tulevaneFailUpload.single('fail')(req, res, async (uploadErr) => {
    if (uploadErr) {
      const tekst = uploadErr.code === 'LIMIT_FILE_SIZE' ? 'Fail on liiga suur (max 20 MB)' : uploadErr.message;
      return res.json({ ok: false, veateade: tekst });
    }
    if (!req.file) return res.json({ ok: false, veateade: 'Faili ei leitud' });
    try {
      const onPdf = req.file.mimetype === 'application/pdf';
      const seaded = { folder: 'royal-paigaldus/tulevased-tood', resource_type: onPdf ? 'raw' : 'image' };
      // PDF vajab laiendiga nime, muidu ei ava brauser seda õigesti (sama lahendus mis routes/arved.js-is).
      if (onPdf) seaded.public_id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}.pdf`;
      else seaded.quality = 'auto';
      const tulemus = await new Promise((resolve, reject) => {
        const stream = getCloudinary().uploader.upload_stream(seaded, (err, result) => err ? reject(err) : resolve(result));
        stream.end(req.file.buffer);
      });
      // multer annab nime latin1-na — teisendame tagasi, et täpitähed (ä, õ, ü) jääksid õigeks
      let nimi = req.file.originalname || (onPdf ? 'fail.pdf' : 'pilt.jpg');
      try { nimi = Buffer.from(nimi, 'latin1').toString('utf8'); } catch (e) {}
      res.json({ ok: true, fail: { url: tulemus.secure_url, public_id: tulemus.public_id, nimi, tyyp: onPdf ? 'raw' : 'image' } });
    } catch (err) {
      console.error('Tulevase töö faili üleslaadimine:', err.message);
      res.status(500).json({ ok: false, veateade: 'Faili üleslaadimine ebaõnnestus' });
    }
  });
});

router.post('/tulevased', noudaAdmin, async (req, res) => {
  const { worker_id, ettevote_id, objekt_id, kuupaev, algus_kell, lopp_kell, kirjeldus } = req.body;
  const failid = puhastaTulevaseFailid(req.body.failid);
  // Ühele päevale võib valida mitu objekti — iga objekti kohta tekib eraldi rida (sama töötaja, kuupäev, failid).
  // Vanem klient saadab ühe objekt_id; uus saadab massiivi objekt_ids.
  let objektIds = Array.isArray(req.body.objekt_ids)
    ? [...new Set(req.body.objekt_ids.map(x => parseInt(x, 10)).filter(x => x > 0))].slice(0, 100)
    : [];
  if (!objektIds.length && parseInt(objekt_id, 10) > 0) objektIds = [parseInt(objekt_id, 10)];
  const sisestatavad = objektIds.length ? objektIds : [null];
  for (const oid of sisestatavad) {
    await pool.query(
      `INSERT INTO tulevased_tood (worker_id, ettevote_id, objekt_id, kuupaev, algus_kell, lopp_kell, kirjeldus, failid)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [worker_id, ettevote_id, oid, kuupaev, algus_kell, lopp_kell, kirjeldus || '', JSON.stringify(failid)]
    );
  }
  // Töötaja saab ühe teavituse, kus on kõik objektid koos.
  try {
    const ettevoteInfo = await pool.query('SELECT nimi FROM ettevotted WHERE id=$1', [ettevote_id]);
    const objektInfo = objektIds.length
      ? await pool.query('SELECT nimi FROM objektid WHERE id = ANY($1::int[]) ORDER BY nimi', [objektIds])
      : null;
    const ettevoteNimi = ettevoteInfo.rows[0]?.nimi || '';
    const objektNimi = objektInfo ? objektInfo.rows.map(o => o.nimi).join(', ') : '';
    const kp = new Date(kuupaev);
    const kuupaevTekst = `${kp.getDate()}.${kp.getMonth()+1}.${kp.getFullYear()}`;
    const body = `${kuupaevTekst} ${algus_kell||''}${lopp_kell?'-'+lopp_kell:''} · ${ettevoteNimi}${objektNimi?' '+objektNimi:''}${kirjeldus?' · '+kirjeldus:''}${failid.length?` · 📄 ${failid.length} fail${failid.length>1?'i':''}`:''}`;
    await saadaTeavitus(worker_id, '📅 Uus töö lisatud!', body, '/tootaja');
    const workerInfo = await pool.query('SELECT email, nimi FROM workers WHERE id=$1', [worker_id]);
    const workerEmail = workerInfo.rows[0]?.email;
    if (workerEmail) {
      try {
        await getResend().emails.send({
          from: `Royal Paigaldus <${process.env.RESEND_FROM || 'onboarding@resend.dev'}>`,
          to: workerEmail,
          subject: '📅 Uus töö lisatud!',
          html: `<div style="font-family:sans-serif;max-width:500px;margin:0 auto">
            <h2 style="color:#c9a84c">📅 Uus töö lisatud!</h2>
            <p>Tere ${workerInfo.rows[0].nimi}!</p>
            <p style="font-size:16px;background:#f5f5f5;padding:16px;border-radius:8px">${body}</p>
            ${failid.length ? `<p><b>Failid:</b><br>${failid.map(f => `📄 <a href="${f.url}">${String(f.nimi).replace(/[<>&"]/g, '')}</a>`).join('<br>')}</p>` : ''}
            <p><a href="https://royal-paigaldus-production.up.railway.app/tootaja" style="background:#c9a84c;color:#000;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold">Vaata tööpäevikus</a></p>
            <p style="color:#888;font-size:12px">Royal Paigaldus Tööpäevik</p>
          </div>`
        });
      } catch(emailErr) { console.error('Email ebaõnnestus:', emailErr.message); }
    }
  } catch(e) { console.error('Teavitus ebaõnnestus:', e.message); }
  res.json({ ok: true });
});

router.put('/tulevased/:id', noudaAdmin, async (req, res) => {
  const { kuupaev, algus_kell, lopp_kell, kirjeldus } = req.body;
  try {
    await pool.query(
      'UPDATE tulevased_tood SET kuupaev=$1, algus_kell=$2, lopp_kell=$3, kirjeldus=$4 WHERE id=$5',
      [kuupaev, algus_kell, lopp_kell, kirjeldus||'', req.params.id]
    );
    // Failid uuendatakse ainult siis, kui muutmise aken need kaasa saatis (vanemad kliendid ei kustuta neid kogemata).
    if (Array.isArray(req.body.failid)) {
      await pool.query('UPDATE tulevased_tood SET failid=$1 WHERE id=$2',
        [JSON.stringify(puhastaTulevaseFailid(req.body.failid)), req.params.id]);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/tulevased/:id', noudaAdmin, async (req, res) => {
  await pool.query('DELETE FROM tulevased_tood WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// ── TÖÖKIRJED (admin muuda/kustuta) ──────────────────────────────

router.put('/tookirjed/:id', noudaAdmin, async (req, res) => {
  const { kuupaev, algus, lopp, kommentaar, lisakulu_summa, lisakulu_selgitus } = req.body;
  try {
    let { tunnid } = tunnidKellaajast(algus, lopp);
    if (tunnid <= 0) return res.json({ ok: false, veateade: 'Kontrolli kellaaegu' });
    const vana = await pool.query('SELECT * FROM tookirjed WHERE id=$1', [req.params.id]);
    if (!vana.rows.length) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
    // Cramo lõunapaus — sama reegel mis töötaja lisamisel/muutmisel (routes/tood.js)
    const et = await pool.query('SELECT tyyp FROM ettevotted WHERE id=$1', [vana.rows[0].ettevote_id]);
    tunnid = cramoLounapaus(tunnid, et.rows[0]?.tyyp || '');
    await pool.query(
      `UPDATE tookirjed SET kuupaev=$1, algus=$2, lopp=$3, tunnid=$4, kommentaar=$5, lisakulu_summa=$6, lisakulu_selgitus=$7 WHERE id=$8`,
      [kuupaev, algus, lopp, tunnid, kommentaar||'', parseFloat(lisakulu_summa)||0, lisakulu_selgitus||'', req.params.id]
    );
    await pool.query(
      `INSERT INTO audit_log (worker_id, tegevus, details, ip_aadress) VALUES ($1, $2, $3, $4)`,
      [vana.rows[0].worker_id || null, 'ADMIN_MUUTIS_TOOKIRJET', JSON.stringify({
        kirje_id: req.params.id,
        vana: { kuupaev: vana.rows[0]?.kuupaev, algus: vana.rows[0]?.algus, lopp: vana.rows[0]?.lopp, tunnid: vana.rows[0]?.tunnid },
        uus: { kuupaev, algus, lopp, tunnid: tunnid.toFixed(2) }
      }), req.ip]
    );
    res.json({ ok: true, tunnid: tunnid.toFixed(2) });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ── TÖÖKIRJE MUUDATUSTE AJALUGU (ainult admin) ─────────────────────
// Tagastab ühe töökirje kõik muudatused (töötaja ja admini tehtud) audit_log tabelist:
// iga muudatuse kohta aeg, kes muutis ja millised väljad muutusid (vana → uus).
router.get('/tookirje-ajalugu/:id', noudaAdmin, async (req, res) => {
  const kirjeId = String(parseInt(req.params.id, 10) || '');
  if (!kirjeId) return res.json({ ok: false, veateade: 'Vigane kirje' });
  // Kuupäeva normaliseerimine: vanemates logides on kuupäev ISO-kujul ("2026-11-13T22:00:00.000Z")
  const kp = (x) => {
    if (!x) return '';
    const s = String(x);
    if (s.length > 10 && s.includes('T')) {
      const d = new Date(s);
      if (!isNaN(d)) return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }
    return s.slice(0, 10);
  };
  const kell = (x) => (x == null ? '' : String(x).slice(0, 5));
  const arv = (x) => { const n = parseFloat(x); return isNaN(n) ? 0 : n; };
  try {
    const kirjeRes = await pool.query(
      `SELECT t.id, t.loodud, t.muudetud_tootaja, w.nimi AS tootaja_nimi
       FROM tookirjed t LEFT JOIN workers w ON w.id = t.worker_id WHERE t.id = $1`,
      [kirjeId]
    );
    const lidlRes = await pool.query('SELECT id, nimi FROM lidl_projektid').catch(() => ({ rows: [] }));
    const lidlNimi = {};
    lidlRes.rows.forEach(p => { lidlNimi[String(p.id)] = p.nimi; });
    const projNimi = (id) => (id ? (lidlNimi[String(id)] || ('#' + id)) : '—');

    const logRes = await pool.query(
      `SELECT a.tegevus, a.details, a.loodud, w.nimi AS kes_nimi
       FROM audit_log a LEFT JOIN workers w ON w.id = a.worker_id
       WHERE a.tegevus IN ('MUUDA_TOOKIRJE', 'ADMIN_MUUTIS_TOOKIRJET') AND (a.details LIKE $1 OR a.details LIKE $2)
       ORDER BY a.loodud ASC`,
      ['%"kirje_id":"' + kirjeId + '"%', '%"kirje_id":' + kirjeId + ',%']
    );

    const muudatused = [];
    logRes.rows.forEach(row => {
      let d;
      try { d = typeof row.details === 'string' ? JSON.parse(row.details) : row.details; } catch (e) { return; }
      if (!d || String(d.kirje_id) !== kirjeId) return;
      const valjad = [];
      const lisa = (nimi, vana, uus) => { if (String(vana) !== String(uus)) valjad.push({ vali: nimi, vana, uus }); };

      if (row.tegevus === 'ADMIN_MUUTIS_TOOKIRJET') {
        const v = d.vana || {}, u = d.uus || {};
        lisa('Kuupäev', kp(v.kuupaev), kp(u.kuupaev));
        lisa('Algus', kell(v.algus), kell(u.algus));
        lisa('Lõpp', kell(v.lopp), kell(u.lopp));
        lisa('Tunnid', arv(v.tunnid).toFixed(2) + 'h', arv(u.tunnid).toFixed(2) + 'h');
        muudatused.push({ aeg: row.loodud, kes: 'Admin', admin: true, valjad });
        return;
      }

      lisa('Kuupäev', kp(d.vana_kuupaev), kp(d.kuupaev));
      lisa('Algus', kell(d.vana_algus), kell(d.algus));
      lisa('Lõpp', kell(d.vana_lopp), kell(d.lopp));
      lisa('Tunnid', arv(d.vana_tunnid).toFixed(2) + 'h', arv(d.tunnid).toFixed(2) + 'h');
      // Need väljad on logis alates 19.11.2026 — vanematel muudatustel neid pole
      if (d.vana_kommentaar !== undefined) lisa('Kommentaar', d.vana_kommentaar || '—', d.kommentaar || '—');
      if (d.vana_kilomeetrid !== undefined) lisa('Kilomeetrid', arv(d.vana_kilomeetrid) + ' km', arv(d.kilomeetrid) + ' km');
      if (d.vana_lisakulu_summa !== undefined) lisa('Lisakulu', arv(d.vana_lisakulu_summa).toFixed(2) + ' €', arv(d.lisakulu_summa).toFixed(2) + ' €');
      if (d.vana_lisakulu_selgitus !== undefined) lisa('Lisakulu selgitus', d.vana_lisakulu_selgitus || '—', d.lisakulu_selgitus || '—');
      const soidukNimi = { isiklik: 'Isiklik auto', kaubik: 'Kaubik', puudub: 'Ei kasutanud' };
      if (d.vana_km_soiduk !== undefined) lisa('Sõiduk', soidukNimi[d.vana_km_soiduk] || d.vana_km_soiduk, soidukNimi[d.km_soiduk] || d.km_soiduk);
      if (d.vana_lidl_projekt_id !== undefined) lisa('Lidl projekt', projNimi(d.vana_lidl_projekt_id), projNimi(d.lidl_projekt_id));
      muudatused.push({ aeg: row.loodud, kes: row.kes_nimi || 'Töötaja', admin: false, taielik: d.vana_kommentaar !== undefined, valjad });
    });

    const k = kirjeRes.rows[0] || null;
    res.json({
      ok: true,
      kirje: k ? { id: k.id, loodud: k.loodud, muudetud_tootaja: k.muudetud_tootaja, tootaja_nimi: k.tootaja_nimi } : null,
      muudatused
    });
  } catch (err) {
    console.error('Töökirje ajaloo viga:', err.message);
    res.status(500).json({ ok: false, veateade: 'Serveri viga' });
  }
});

router.delete('/tookirjed/:id', noudaAdmin, async (req, res) => {
  try {
    const kirje = await pool.query('SELECT * FROM tookirjed WHERE id=$1', [req.params.id]);
    if (!kirje.rows.length) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
    await pool.query('DELETE FROM tookirjed WHERE id=$1', [req.params.id]);
    const k = kirje.rows[0];

    // Lidli poe seis (valmis / puudu) märgiti koos töökirjega — kui selle projekti + poe kohta
    // ühtegi kirjet enam pole, eemaldame ka märke, et fotovaade ei näitaks kustutatud tööd valmis/puudu.
    if (k.lidl_projekt_id && k.objekt_id) {
      try {
        await pool.query(
          `DELETE FROM lidl_poe_seis s WHERE s.projekt_id=$1 AND s.objekt_id=$2
             AND NOT EXISTS (SELECT 1 FROM tookirjed t WHERE t.lidl_projekt_id=$1 AND t.objekt_id=$2)`,
          [k.lidl_projekt_id, k.objekt_id]);
      } catch (e) { /* tabelit pole veel */ }
    }
    await pool.query(
      `INSERT INTO audit_log (worker_id, tegevus, details, ip_aadress) VALUES ($1, $2, $3, $4)`,
      [k.worker_id || null, 'ADMIN_KUSTUTAS_TOOKIRJE', JSON.stringify({ kirje_id: req.params.id, kuupaev: k.kuupaev, algus: k.algus, lopp: k.lopp, tunnid: k.tunnid }), req.ip]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Üksiku töökirje erihind (muu_tunnitasu). Admini Kokkuvõte vaade (admin-pohi.js → salvestaMuuTasu)
// kutsub aadressi /kirjed/:id/muu-tasu — varem seda teed polnud ja salvestus kukkus vaikselt läbi.
// Mõlemad aadressid kasutavad nüüd sama loogikat.
async function salvestaKirjeTunnitasu(req, res) {
  const { tunnitasu } = req.body;
  try {
    const kirje = await pool.query('SELECT worker_id, ettevote_id FROM tookirjed WHERE id=$1', [req.params.id]);
    if (!kirje.rows.length) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
    await pool.query('UPDATE tookirjed SET muu_tunnitasu=$1 WHERE id=$2', [tunnitasu, req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
}
router.put('/tookirjed/:id/tunnitasu', noudaAdmin, salvestaKirjeTunnitasu);
router.put('/kirjed/:id/muu-tasu', noudaAdmin, salvestaKirjeTunnitasu);

// ── KOKKUVÕTE ─────────────────────────────────────────────────────

router.get('/kokkuvote', noudaAdmin, async (req, res) => {
  const { aasta, kuu } = req.query;
  const kuupaevPiir = `${aasta}-${String(kuu).padStart(2, '0')}-01`;

  // Varem tehti iga töötaja kohta 9 päringut järjest (10 töötajaga ~90). Nüüd on päringuid kokku 4,
  // kõik töötajad korraga (GROUP BY worker_id); arvutusreeglid on samad mis enne.
  // Kuu filter: kuupaev >= kuu 1. päev ja < järgmise kuu 1. päev (sama mis EXTRACT(YEAR/MONTH), aga kasutab indeksit).
  const workers = await pool.query("SELECT * FROM workers WHERE aktiivne=true AND COALESCE(konto_tyyp,'too')='too' ORDER BY nimi");
  const ids = workers.rows.map(w => w.id);
  if (!ids.length) return res.json([]);

  const [kirjedRes, kuuRes, kogRes] = await Promise.all([
    // Jooksva kuu kirjed (kuvamiseks)
    pool.query(
      `SELECT t.worker_id, t.id, t.tunnid, t.kuupaev, t.algus, t.lopp, t.kommentaar,
              e.nimi as ettevote_nimi, e.tyyp as ettevote_tyyp, COALESCE(o.nimi,'') as objekt_nimi,
              COALESCE(t.muu_tunnitasu, we.tunnitasu, 0) as tunnitasu,
              COALESCE(we.tunnitasu, 0) as vaikimisi_tunnitasu,
              t.muu_tunnitasu,
              COALESCE(t.km_raha, 0) as km_raha,
              COALESCE(t.lisakulu_summa, 0) as lisakulu_summa,
              COALESCE(t.lisakulu_selgitus, '') as lisakulu_selgitus,
              t.muudetud_tootaja
       FROM tookirjed t
       JOIN ettevotted e ON t.ettevote_id=e.id
       LEFT JOIN objektid o ON t.objekt_id=o.id
       LEFT JOIN worker_ettevotted we ON (we.worker_id=t.worker_id AND we.ettevote_id=t.ettevote_id)
       WHERE t.worker_id = ANY($1::int[]) AND t.kuupaev >= $2::date AND t.kuupaev < $2::date + INTERVAL '1 month'
       ORDER BY t.kuupaev, t.id`,
      [ids, kuupaevPiir]
    ),
    // Jooksva kuu kulud ja maksed töötaja kaupa
    pool.query(
      `SELECT w.id AS worker_id,
         COALESCE((SELECT SUM(summa) FROM edgf_kulud x WHERE x.worker_id=w.id AND x.kuupaev >= $2::date AND x.kuupaev < $2::date + INTERVAL '1 month'), 0) AS edgf,
         COALESCE((SELECT SUM(summa) FROM xseeria_omakulud x WHERE x.worker_id=w.id AND x.kuupaev >= $2::date AND x.kuupaev < $2::date + INTERVAL '1 month'), 0) AS xseeria,
         COALESCE((SELECT SUM(summa) FROM lisakulud x WHERE x.worker_id=w.id AND x.kuupaev >= $2::date AND x.kuupaev < $2::date + INTERVAL '1 month'), 0) AS vabad,
         COALESCE((SELECT SUM(summa) FROM re_kulud x WHERE x.worker_id=w.id AND x.kuupaev >= $2::date AND x.kuupaev < $2::date + INTERVAL '1 month'), 0) AS re,
         COALESCE((SELECT SUM(summa) FROM maksed x WHERE x.worker_id=w.id AND x.kuupaev >= $2::date AND x.kuupaev < $2::date + INTERVAL '1 month'), 0) AS makstud
       FROM workers w WHERE w.id = ANY($1::int[])`,
      [ids, kuupaevPiir]
    ),
    // KUMULATIIVNE SAADA VEEL: kõik teenitud ja makstud kuni selle kuu lõpuni (kaasa arvatud)
    pool.query(
      `SELECT w.id AS worker_id,
         ${kogTeenitudSql('w.id', v => `${v} < $2::date + INTERVAL '1 month'`)} AS teenitud,
         ${kogMakstudSql('w.id', v => `${v} < $2::date + INTERVAL '1 month'`)} AS makstud
       FROM workers w WHERE w.id = ANY($1::int[])`,
      [ids, kuupaevPiir]
    )
  ]);

  const kirjedW = {}, kuuW = {}, kogW = {};
  kirjedRes.rows.forEach(r => { (kirjedW[r.worker_id] = kirjedW[r.worker_id] || []).push(r); });
  kuuRes.rows.forEach(r => { kuuW[r.worker_id] = r; });
  kogRes.rows.forEach(r => { kogW[r.worker_id] = r; });

  const andmed = workers.rows.map(w => {
    const kirjed = kirjedW[w.id] || [];
    const k = kuuW[w.id] || {};
    const g = kogW[w.id] || {};
    const tunnid = kirjed.reduce((s, r) => s + parseFloat(r.tunnid), 0);
    const teenitud = kirjed.reduce((s, r) => s + parseFloat(r.tunnid) * parseFloat(r.tunnitasu), 0);
    const km_raha_kokku = kirjed.reduce((s, r) => s + parseFloat(r.km_raha || 0), 0);
    const lisakulu_kokku = kirjed.reduce((s, r) => s + parseFloat(r.lisakulu_summa || 0), 0);
    const edgf_kokku = parseFloat(k.edgf) || 0;
    const xseeria_kokku = parseFloat(k.xseeria) || 0;
    const vabad_lisakulud = parseFloat(k.vabad) || 0;
    const re_kokku = parseFloat(k.re) || 0;
    const makstud = parseFloat(k.makstud) || 0;
    const kogusumma = teenitud + km_raha_kokku + lisakulu_kokku + edgf_kokku + re_kokku + xseeria_kokku + vabad_lisakulud;
    const kogTeenitud = parseFloat(g.teenitud) || 0;
    const kogMakstud = parseFloat(g.makstud) || 0;
    return {
      id: w.id,
      nimi: w.nimi,
      tunnid: tunnid.toFixed(2),
      teenitud: teenitud.toFixed(2),
      km_raha: km_raha_kokku.toFixed(2),
      lisakulu: lisakulu_kokku.toFixed(2),
      edgf: edgf_kokku.toFixed(2),
      re: re_kokku.toFixed(2),
      xseeria: xseeria_kokku.toFixed(2),
      vabad_lisakulud: vabad_lisakulud.toFixed(2),
      kogusumma: kogusumma.toFixed(2),
      makstud: makstud.toFixed(2),
      saadaVeel: (kogTeenitud - kogMakstud).toFixed(2),
      kirjed: kirjed.map(r => { const { worker_id, ...rest } = r; return rest; })
    };
  });
  res.json(andmed);
});

// ── TÖÖTAJA KUU DETAIL (dashboardi töötaja-modaal) ───────────────
// Valitud kuu kulud detailselt (liik, kirjeldus, summa), maksed kuupäevadega,
// saldo jooksev liikumine (algsaldo → töö/kulud/maksed → lõppsaldo) ning kuude kaupa ajalugu.
// Saldo loogika on sama mis /kokkuvote "saadaVeel" (töö + km + lisakulud + EDGF + RE + X-seeria + vabad lisakulud − maksed).

router.get('/tootaja-kuu', noudaAdmin, async (req, res) => {
  try {
    const workerId = parseInt(req.query.worker_id, 10);
    const aasta = parseInt(req.query.aasta, 10);
    const kuu = parseInt(req.query.kuu, 10);
    if (!workerId || !aasta || !kuu) return res.status(400).json({ viga: 'worker_id, aasta ja kuu on kohustuslikud' });
    const kuuAlgus = `${aasta}-${String(kuu).padStart(2, '0')}-01`;
    const kuuVoti = kuuAlgus.slice(0, 7);
    const KUU_FILTER = `>= $2::date AND %COL% < $2::date + INTERVAL '1 month'`;
    const f = (col) => `${col} ${KUU_FILTER.replace('%COL%', col)}`;

    // 1) Valitud kuu kulud detailselt
    const kuludRes = await pool.query(
      `SELECT * FROM (
         SELECT 'Lisakulu' AS liik, to_char(t.kuupaev,'YYYY-MM-DD') AS kuupaev, COALESCE(t.lisakulu_summa,0)::numeric AS summa,
                COALESCE(NULLIF(t.lisakulu_selgitus,''), 'Töökirje lisakulu')::text AS selgitus,
                (e.nimi || COALESCE(' · ' || NULLIF(o.nimi,''), ''))::text AS lisainfo
         FROM tookirjed t JOIN ettevotted e ON e.id=t.ettevote_id LEFT JOIN objektid o ON o.id=t.objekt_id
         WHERE t.worker_id=$1 AND ${f('t.kuupaev')} AND COALESCE(t.lisakulu_summa,0) <> 0
         UNION ALL
         SELECT 'Kilometraaž', to_char(t.kuupaev,'YYYY-MM-DD'), COALESCE(t.km_raha,0)::numeric,
                (COALESCE(t.kilomeetrid,0)::text || ' km')::text,
                (e.nimi || COALESCE(' · ' || NULLIF(o.nimi,''), ''))::text
         FROM tookirjed t JOIN ettevotted e ON e.id=t.ettevote_id LEFT JOIN objektid o ON o.id=t.objekt_id
         WHERE t.worker_id=$1 AND ${f('t.kuupaev')} AND COALESCE(t.km_raha,0) <> 0
         UNION ALL
         SELECT 'EDGF', to_char(kuupaev,'YYYY-MM-DD'), summa::numeric, COALESCE(selgitus,'')::text, ''::text
         FROM edgf_kulud WHERE worker_id=$1 AND ${f('kuupaev')}
         UNION ALL
         SELECT 'Rally Estonia', to_char(kuupaev,'YYYY-MM-DD'), summa::numeric, COALESCE(selgitus,'')::text, ''::text
         FROM re_kulud WHERE worker_id=$1 AND ${f('kuupaev')}
         UNION ALL
         SELECT 'X-seeria', to_char(ok.kuupaev,'YYYY-MM-DD'), ok.summa::numeric, COALESCE(ok.selgitus,'')::text, COALESCE(ev.nimi,'')::text
         FROM xseeria_omakulud ok LEFT JOIN xseeria_events ev ON ev.id=ok.event_id
         WHERE ok.worker_id=$1 AND ${f('ok.kuupaev')}
         UNION ALL
         SELECT 'Vaba lisakulu', to_char(kuupaev,'YYYY-MM-DD'), summa::numeric, COALESCE(selgitus,'')::text, ''::text
         FROM lisakulud WHERE worker_id=$1 AND ${f('kuupaev')}
       ) k ORDER BY kuupaev, liik`,
      [workerId, kuuAlgus]
    );
    const kulud = kuludRes.rows.map(r => ({ ...r, summa: parseFloat(r.summa) || 0 }));

    // 2) Valitud kuu maksed
    const maksedRes = await pool.query(
      `SELECT m.id, to_char(m.kuupaev,'YYYY-MM-DD') AS kuupaev, m.summa::numeric AS summa,
              COALESCE(m.kommentaar,'') AS kommentaar, COALESCE(e.nimi,'') AS ettevote_nimi
       FROM maksed m LEFT JOIN ettevotted e ON e.id=m.ettevote_id
       WHERE m.worker_id=$1 AND ${f('m.kuupaev')}
       ORDER BY m.kuupaev, m.id`,
      [workerId, kuuAlgus]
    );
    const maksed = maksedRes.rows.map(r => ({ ...r, summa: parseFloat(r.summa) || 0 }));

    // 3) Valitud kuu töötasu päevade kaupa
    const tooRes = await pool.query(
      `SELECT to_char(t.kuupaev,'YYYY-MM-DD') AS kuupaev,
              SUM(t.tunnid)::numeric AS tunnid,
              SUM(t.tunnid * COALESCE(t.muu_tunnitasu, we.tunnitasu, 0))::numeric AS summa,
              string_agg(DISTINCT e.nimi, ', ') AS ettevotted
       FROM tookirjed t
       JOIN ettevotted e ON e.id=t.ettevote_id
       LEFT JOIN worker_ettevotted we ON (we.worker_id=t.worker_id AND we.ettevote_id=t.ettevote_id)
       WHERE t.worker_id=$1 AND ${f('t.kuupaev')}
       GROUP BY 1 ORDER BY 1`,
      [workerId, kuuAlgus]
    );

    // 4) Kogu aja ajalugu kuude kaupa
    const ajaluguRes = await pool.query(
      `SELECT kuu, SUM(too)::numeric AS too, SUM(kulud)::numeric AS kulud, SUM(makstud)::numeric AS makstud FROM (
         SELECT to_char(tk.kuupaev,'YYYY-MM') AS kuu, SUM(tk.tunnid * COALESCE(tk.muu_tunnitasu, we.tunnitasu, 0))::numeric AS too, 0::numeric AS kulud, 0::numeric AS makstud
         FROM tookirjed tk LEFT JOIN worker_ettevotted we ON (we.worker_id=tk.worker_id AND we.ettevote_id=tk.ettevote_id)
         WHERE tk.worker_id=$1 GROUP BY 1
         UNION ALL
         SELECT to_char(kuupaev,'YYYY-MM'), 0, SUM(COALESCE(km_raha,0) + COALESCE(lisakulu_summa,0))::numeric, 0 FROM tookirjed WHERE worker_id=$1 GROUP BY 1
         UNION ALL
         SELECT to_char(kuupaev,'YYYY-MM'), 0, SUM(summa)::numeric, 0 FROM lisakulud WHERE worker_id=$1 GROUP BY 1
         UNION ALL
         SELECT to_char(kuupaev,'YYYY-MM'), 0, SUM(summa)::numeric, 0 FROM edgf_kulud WHERE worker_id=$1 GROUP BY 1
         UNION ALL
         SELECT to_char(kuupaev,'YYYY-MM'), 0, SUM(summa)::numeric, 0 FROM re_kulud WHERE worker_id=$1 GROUP BY 1
         UNION ALL
         SELECT to_char(kuupaev,'YYYY-MM'), 0, SUM(summa)::numeric, 0 FROM xseeria_omakulud WHERE worker_id=$1 GROUP BY 1
         UNION ALL
         SELECT to_char(kuupaev,'YYYY-MM'), 0, 0, SUM(summa)::numeric FROM maksed WHERE worker_id=$1 GROUP BY 1
       ) x GROUP BY kuu ORDER BY kuu`,
      [workerId]
    );

    let jooksev = 0, algsaldo = 0;
    const ajalugu = [];
    ajaluguRes.rows.forEach(r => {
      const too = parseFloat(r.too) || 0, kuluSumma = parseFloat(r.kulud) || 0, makstud = parseFloat(r.makstud) || 0;
      const algus = jooksev;
      jooksev = Math.round((jooksev + too + kuluSumma - makstud) * 100) / 100;
      if (r.kuu < kuuVoti) algsaldo = jooksev;
      if (r.kuu <= kuuVoti) ajalugu.push({ kuu: r.kuu, algsaldo: algus, too, kulud: kuluSumma, makstud, saldo: jooksev });
    });

    // 5) Saldo liikumine valitud kuus (kronoloogiliselt: töö → kulud → maksed samal päeval)
    const syndmused = [];
    tooRes.rows.forEach(r => syndmused.push({
      kuupaev: r.kuupaev, jrk: 1, tyyp: 'too',
      kirjeldus: `Töö ${parseFloat(r.tunnid).toFixed(1)} h` + (r.ettevotted ? ` · ${r.ettevotted}` : ''),
      summa: parseFloat(r.summa) || 0
    }));
    kulud.forEach(k => syndmused.push({
      kuupaev: k.kuupaev, jrk: 2, tyyp: 'kulu',
      kirjeldus: `${k.liik}${k.selgitus ? ': ' + k.selgitus : ''}`,
      summa: k.summa
    }));
    maksed.forEach(m => syndmused.push({
      kuupaev: m.kuupaev, jrk: 3, tyyp: 'makse',
      kirjeldus: 'Makse' + (m.kommentaar ? ': ' + m.kommentaar : ''),
      summa: -m.summa
    }));
    syndmused.sort((a, b) => a.kuupaev < b.kuupaev ? -1 : a.kuupaev > b.kuupaev ? 1 : a.jrk - b.jrk);
    let saldo = algsaldo;
    const liikumine = syndmused.map(s => {
      saldo = Math.round((saldo + s.summa) * 100) / 100;
      return { kuupaev: s.kuupaev, tyyp: s.tyyp, kirjeldus: s.kirjeldus, summa: s.summa, saldo };
    });

    const kuuToo = tooRes.rows.reduce((s, r) => s + (parseFloat(r.summa) || 0), 0);
    const kuuKulud = kulud.reduce((s, k) => s + k.summa, 0);
    const kuuMakstud = maksed.reduce((s, m) => s + m.summa, 0);

    res.json({
      algsaldo,
      too: Math.round(kuuToo * 100) / 100,
      kulud_kokku: Math.round(kuuKulud * 100) / 100,
      makstud: Math.round(kuuMakstud * 100) / 100,
      loppsaldo: Math.round((algsaldo + kuuToo + kuuKulud - kuuMakstud) * 100) / 100,
      kulud,
      maksed,
      liikumine,
      ajalugu: ajalugu.slice(-12).reverse()
    });
  } catch (err) {
    console.error('tootaja-kuu viga:', err);
    res.status(500).json({ viga: 'Serveri viga: ' + err.message });
  }
});

// ── CSV RAPORT ────────────────────────────────────────────────────

router.get('/raport-csv', noudaAdmin, async (req, res) => {
  const ak = loeAastaKuu(req.query.aasta, req.query.kuu);
  if (!ak) return res.status(400).json({ ok: false, veateade: 'Vali korrektne aasta ja kuu' });
  const { aasta, kuu } = ak;
  try {

  // Tookirjed
  const r = await pool.query(
    `SELECT w.nimi as tootaja, e.nimi as ettevote, COALESCE(o.nimi,'') as objekt,
            TO_CHAR(t.kuupaev, 'DD.MM.YYYY') as kuupaev,
            TO_CHAR(t.algus, 'HH24:MI') as algus,
            TO_CHAR(t.lopp, 'HH24:MI') as lopp,
            t.tunnid::numeric as tunnid,
            COALESCE(t.muu_tunnitasu, we.tunnitasu, 0)::numeric as tunnitasu,
            ROUND(t.tunnid * COALESCE(t.muu_tunnitasu, we.tunnitasu, 0), 2)::numeric as summa,
            COALESCE(t.kilomeetrid, 0)::numeric as km,
            COALESCE(t.km_raha, 0)::numeric as km_raha,
            COALESCE(t.lisakulu_summa, 0)::numeric as lisakulu_summa,
            COALESCE(t.lisakulu_selgitus, '') as lisakulu_selgitus,
            t.kommentaar
     FROM tookirjed t
     JOIN workers w ON t.worker_id=w.id
     JOIN ettevotted e ON t.ettevote_id=e.id
     LEFT JOIN objektid o ON t.objekt_id=o.id
     LEFT JOIN worker_ettevotted we ON (we.worker_id=t.worker_id AND we.ettevote_id=t.ettevote_id)
     WHERE EXTRACT(YEAR FROM t.kuupaev)=$1 AND EXTRACT(MONTH FROM t.kuupaev)=$2
     ORDER BY w.nimi, t.kuupaev`,
    [aasta, kuu]
  );

  // EDGF kulud
  const edgf = await pool.query(
    `SELECT w.nimi as tootaja, TO_CHAR(e.kuupaev, 'DD.MM.YYYY') as kuupaev,
            e.summa, e.selgitus
     FROM edgf_kulud e
     JOIN workers w ON e.worker_id = w.id
     WHERE EXTRACT(YEAR FROM e.kuupaev)=$1 AND EXTRACT(MONTH FROM e.kuupaev)=$2
     ORDER BY w.nimi, e.kuupaev`,
    [aasta, kuu]
  );

  const PAIS = ['tootaja','ettevote','objekt','kuupaev','algus','lopp','tunnid','tunnitasu','summa','km','km_raha','lisakulu','lisakulu_selgitus','kommentaar'];

  const tookirjeRead = r.rows.map(k => [
    k.tootaja, k.ettevote, k.objekt, k.kuupaev, k.algus, k.lopp,
    csvArv(k.tunnid), csvArv(k.tunnitasu), csvArv(k.summa), csvArv(k.km), csvArv(k.km_raha), csvArv(k.lisakulu_summa),
    k.lisakulu_selgitus || '',
    k.kommentaar || ''
  ]);

  // EDGF read — summa läheb "lisakulu" veergu
  const edgfRead = edgf.rows.map(e => [
    e.tootaja, 'EDGF 2026', '', e.kuupaev, '', '',
    '0', '0', '0', '0', '0',
    csvArv(e.summa),
    e.selgitus || '',
    ''
  ]);

  const kuu2 = `${aasta}-${String(kuu).padStart(2,'0')}`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="raport-${kuu2}.csv"`);
  res.send(csvFail([PAIS, ...tookirjeRead, ...edgfRead]));
  } catch (err) {
    console.error('raport-csv viga:', err);
    res.status(500).json({ ok: false, veateade: 'Raporti koostamine ebaõnnestus' });
  }
});


router.post('/raport-excel', noudaAdmin, async (req, res) => {
  const { andmed, algus, lopp } = req.body;
  if (!Array.isArray(andmed) || !andmed.length) return res.status(400).json({ ok: false, veateade: 'Andmed puuduvad' });
  // Puuduv tüüp või hind ei tohi raportit katki teha (varem tekkis viga, kui ettevõttel tüüp puudus).
  const tyyp = String(req.body.tyyp || 'muu').toLowerCase();
  const esitus_hind = parseFloat(req.body.esitus_hind) || 0;

  try {
    const ExcelJS = require('exceljs');
    const km_maar = 0.24;
    const km_hind = 0.5; // €/km, käibemaksuta — Lidli arve kilometraaži hind
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Raport');

    const headers = ['Töötaja','Kuupäev','Objekt','Algus','Lõpp','Tunnid','Esitushind (km-ta)','KM 24%','Summa (km-ga)'];
    if (tyyp === 'lidl') {
      headers.push('Km','Km hind (km-ta)','KM 24%','Km summa (km-ga)','Lisakulu (km-ta)','KM 24%','Lisakulu summa (km-ga)','Selgitus','Rea KOKKU (km-ga)','Kommentaar');
    }
    const ncols = headers.length;
    // Numbriveerud (0-indeksiga, vastavalt rida-massiivile) — paremjoondus + numFmt
    const numCols = tyyp === 'lidl'
      ? [5,6,7,8,9,10,11,12,13,14,15,17]
      : [5,6,7,8];

    // Rida 1 - pealkiri
    ws.mergeCells(1, 1, 1, ncols);
    const titleCell = ws.getCell('A1');
    titleCell.value = `${tyyp.toUpperCase()} RAPORT  |  ${algus} - ${lopp}  |  ${esitus_hind}€/h + KM${tyyp === 'lidl' ? `  |  Km ${km_hind}€/km + KM` : ''}`;
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    titleCell.font = { name: 'Arial', bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(1).height = 40;

    // Rida 2 - firma
    ws.mergeCells(2, 1, 2, ncols);
    const subCell = ws.getCell('A2');
    subCell.value = 'Royal Paigaldus OÜ';
    subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E4057' } };
    subCell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFA8C4E0' } };
    subCell.alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getRow(2).height = 22;

    // Lidli puhul jätame rea 3 arve kokkuvõtte jaoks (täidetakse pärast andmete läbimist)
    const hdrRowIdx = tyyp === 'lidl' ? 4 : 3;
    const dataStartIdx = hdrRowIdx + 1;

    // Päis
    const hdrRow = ws.getRow(hdrRowIdx);
    hdrRow.height = 55;
    headers.forEach((h, i) => {
      const cell = hdrRow.getCell(i + 1);
      cell.value = h;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0504D' } };
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = { top: {style:'thin',color:{argb:'FFB8CCE4'}}, bottom: {style:'thin',color:{argb:'FFB8CCE4'}}, left: {style:'thin',color:{argb:'FFB8CCE4'}}, right: {style:'thin',color:{argb:'FFB8CCE4'}} };
    });

    // Andmed
    let kokku_tunnid = 0;
    let kokku_km_vahemaa = 0, kokku_km_ilm = 0, kokku_km_km = 0, kokku_km_kogu = 0;
    let kokku_lisakulu_ilm = 0, kokku_lisakulu_km = 0, kokku_lisakulu_kogu = 0;
    andmed.forEach((k, i) => {
      const row = ws.getRow(dataStartIdx + i);
      const tunnid = parseFloat(k.tunnid || 0);
      const summa_ilm = Math.round(tunnid * esitus_hind * 100) / 100;
      const tunni_km = Math.round(summa_ilm * km_maar * 100) / 100;
      const summa_km = Math.round((summa_ilm + tunni_km) * 100) / 100;
      kokku_tunnid += tunnid;

      const kp = String(k.kuupaev || '').split('T')[0];
      const parts = kp.split('-');
      const kp_str = parts.length === 3 ? `${parts[2]}.${parts[1]}.${parts[0]}` : kp;

      const bgColor = i % 2 === 0 ? 'FFFFFFFF' : 'FFDCE6F1';
      const rida = [k.worker_nimi||'', kp_str, k.objekt_nimi||'',
        (k.algus||'').slice(0,5), (k.lopp||'').slice(0,5),
        tunnid, summa_ilm, tunni_km, summa_km];

      if (tyyp === 'lidl') {
        const kmVahemaa = parseFloat(k.kilomeetrid || 0);
        const km_ilm = Math.round(kmVahemaa * km_hind * 100) / 100;
        const km_km = Math.round(km_ilm * km_maar * 100) / 100;
        const km_kogu = Math.round((km_ilm + km_km) * 100) / 100;

        const lisakulu_ilm = parseFloat(k.lisakulu_summa || 0);
        const lisakulu_km = Math.round(lisakulu_ilm * km_maar * 100) / 100;
        const lisakulu_kogu = Math.round((lisakulu_ilm + lisakulu_km) * 100) / 100;

        const rea_kokku = Math.round((summa_km + km_kogu + lisakulu_kogu) * 100) / 100;

        kokku_km_vahemaa += kmVahemaa;
        kokku_km_ilm += km_ilm; kokku_km_km += km_km; kokku_km_kogu += km_kogu;
        kokku_lisakulu_ilm += lisakulu_ilm; kokku_lisakulu_km += lisakulu_km; kokku_lisakulu_kogu += lisakulu_kogu;

        rida.push(kmVahemaa, km_ilm, km_km, km_kogu, lisakulu_ilm, lisakulu_km, lisakulu_kogu, k.lisakulu_selgitus || '', rea_kokku, k.kommentaar || '');
      }

      rida.forEach((val, j) => {
        const cell = row.getCell(j + 1);
        cell.value = val;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgColor } };
        cell.font = { name: 'Arial', size: 10, bold: j === 0 };
        cell.border = { top: {style:'thin',color:{argb:'FFB8CCE4'}}, bottom: {style:'thin',color:{argb:'FFB8CCE4'}}, left: {style:'thin',color:{argb:'FFB8CCE4'}}, right: {style:'thin',color:{argb:'FFB8CCE4'}} };
        if (numCols.includes(j)) {
          cell.alignment = { horizontal: 'right', vertical: 'middle' };
          if (typeof val === 'number') cell.numFmt = '#,##0.00';
        } else {
          cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
        }
        row.height = 20;
      });
    });

    // KOKKU rida
    const kokku_row_idx = dataStartIdx + andmed.length;
    const kokku_ilm = Math.round(kokku_tunnid * esitus_hind * 100) / 100;
    const kokku_km24_tunnid = Math.round(kokku_ilm * km_maar * 100) / 100;
    const kokku_tunnid_kogu = Math.round((kokku_ilm + kokku_km24_tunnid) * 100) / 100;
    const kokku_vals = ['KOKKU','','','','', kokku_tunnid, kokku_ilm, kokku_km24_tunnid, kokku_tunnid_kogu];

    let arve_kokku = kokku_tunnid_kogu;
    if (tyyp === 'lidl') {
      arve_kokku = Math.round((kokku_tunnid_kogu + kokku_km_kogu + kokku_lisakulu_kogu) * 100) / 100;
      kokku_vals.push(
        Math.round(kokku_km_vahemaa * 10) / 10, kokku_km_ilm, kokku_km_km, kokku_km_kogu,
        kokku_lisakulu_ilm, kokku_lisakulu_km, kokku_lisakulu_kogu, '',
        arve_kokku, ''
      );
    }

    const kokku_row = ws.getRow(kokku_row_idx);
    kokku_row.height = 26;
    // Paks joon KOKKU rea kohale
    for (let c = 1; c <= ncols; c++) {
      const cell = kokku_row.getCell(c);
      cell.border = {
        top: {style:'medium', color:{argb:'FF1F3864'}},
        bottom: {style:'thin', color:{argb:'FFB8CCE4'}},
        left: {style:'thin', color:{argb:'FFB8CCE4'}},
        right: {style:'thin', color:{argb:'FFB8CCE4'}}
      };
    }
    kokku_vals.forEach((val, j) => {
      const cell = kokku_row.getCell(j + 1);
      cell.value = val;
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E75B6' } };
      cell.font = { name: 'Arial', bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
      cell.border = { top: {style:'thin',color:{argb:'FFB8CCE4'}}, bottom: {style:'thin',color:{argb:'FFB8CCE4'}}, left: {style:'thin',color:{argb:'FFB8CCE4'}}, right: {style:'thin',color:{argb:'FFB8CCE4'}} };
      if (j === 0) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else if (numCols.includes(j)) {
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
        if (typeof val === 'number') cell.numFmt = '#,##0.00';
      } else {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
    });

    // Rida 3 - arve kokkuvõte (ainult Lidl)
    if (tyyp === 'lidl') {
      ws.mergeCells(3, 1, 3, ncols);
      const summaryCell = ws.getCell('A3');
      summaryCell.value = `ARVE KOKKU:  Tööd ${kokku_tunnid_kogu.toFixed(2)}€  +  Kilometraaž ${kokku_km_kogu.toFixed(2)}€  +  Lisakulud ${kokku_lisakulu_kogu.toFixed(2)}€  =  ${arve_kokku.toFixed(2)}€ (km-ga)`;
      summaryCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A7431' } };
      summaryCell.font = { name: 'Arial', bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
      summaryCell.alignment = { horizontal: 'center', vertical: 'middle' };
      ws.getRow(3).height = 26;
    }

    // Veeru laiused
    const colWidths = [16, 13, 30, 8, 8, 10, 22, 10, 16];
    if (tyyp === 'lidl') colWidths.push(9, 14, 10, 14, 14, 10, 16, 26, 14, 40);
    colWidths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

    // AutoFilter
    ws.autoFilter = { from: { row: hdrRowIdx, column: 1 }, to: { row: hdrRowIdx, column: ncols } };
    ws.views = [{ state: 'frozen', xSplit: 0, ySplit: hdrRowIdx }];

    const failiNimi = `${tyyp}_raport_${algus}_${lopp}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${failiNimi}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('Excel viga:', err.message);
    res.status(500).json({ ok: false, veateade: 'Excel viga: ' + err.message });
  }
});

// ── TÖÖTAJA DETAILRAPORT (Excel) ────────────────────────────────
// Üks töötaja, vabalt valitav periood — kõik töötunnid (koos tunnitasu ja summaga), kõik kululiigid
// (EDGF/Rally Estonia/X-seeria/vabad lisakulud), maksed ning perioodi + kogu aja saldo ("palju veel võlgu").
// Töökirjete lehel hoiatatakse, kui sama päeva kirjed eri objektidel ajaliselt kattuvad (võimalik viga/pettus).
// Andmete laadimine on eraldi funktsioonis, et sama loogikat saaks kasutada nii ühe töötaja kui
// KÕIGI töötajate koondraportis (vt /koik-tootajad-raport-excel allpool).

async function laeTootajaAndmed(worker_id, algus, lopp) {
  const workerRes = await pool.query('SELECT * FROM workers WHERE id=$1', [worker_id]);
  if (!workerRes.rows.length) return null;
  const worker = workerRes.rows[0];

  const tookirjedRes = await pool.query(
    `SELECT t.id, t.kuupaev, t.algus, t.lopp, t.tunnid, t.kommentaar,
            COALESCE(t.kilomeetrid,0) AS kilomeetrid, COALESCE(t.km_raha,0) AS km_raha,
            COALESCE(t.lisakulu_summa,0) AS lisakulu_summa, COALESCE(t.lisakulu_selgitus,'') AS lisakulu_selgitus,
            t.muudetud_tootaja,
            e.nimi AS ettevote_nimi, COALESCE(o.nimi,'') AS objekt_nimi,
            COALESCE(t.muu_tunnitasu, we.tunnitasu, 0) AS tunnitasu
     FROM tookirjed t
     JOIN ettevotted e ON t.ettevote_id=e.id
     LEFT JOIN objektid o ON t.objekt_id=o.id
     LEFT JOIN worker_ettevotted we ON (we.worker_id=t.worker_id AND we.ettevote_id=t.ettevote_id)
     WHERE t.worker_id=$1 AND t.kuupaev BETWEEN $2 AND $3
     ORDER BY t.kuupaev, t.algus`,
    [worker_id, algus, lopp]
  );

  // Töötaja enda tehtud töökirje-muudatuste ajalugu (auditiks) — igale kirjele leiame
  // KÕIGE ESIMESE muudatuse, et näidata algselt sisestatud vs praegused tunnid ühel real.
  const auditRes = await pool.query(
    `SELECT details, loodud FROM audit_log WHERE worker_id=$1 AND tegevus='MUUDA_TOOKIRJE' ORDER BY loodud ASC`,
    [worker_id]
  );
  const esimeneMuutus = {};
  auditRes.rows.forEach(row => {
    try {
      const d = typeof row.details === 'string' ? JSON.parse(row.details) : row.details;
      const kid = String(d.kirje_id);
      if (d.vana_tunnid !== undefined && !esimeneMuutus[kid]) {
        esimeneMuutus[kid] = { vana_tunnid: d.vana_tunnid, vana_algus: d.vana_algus, vana_lopp: d.vana_lopp };
      }
    } catch (e) { /* ignore vigased kirjed */ }
  });

  const edgfRes = await pool.query(
    `SELECT kuupaev, summa, selgitus FROM edgf_kulud WHERE worker_id=$1 AND kuupaev BETWEEN $2 AND $3 ORDER BY kuupaev`,
    [worker_id, algus, lopp]
  );
  const reRes = await pool.query(
    `SELECT kuupaev, summa, selgitus FROM re_kulud WHERE worker_id=$1 AND kuupaev BETWEEN $2 AND $3 ORDER BY kuupaev`,
    [worker_id, algus, lopp]
  );
  const xseeriaRes = await pool.query(
    `SELECT ok.kuupaev, ok.summa, ok.selgitus, ev.nimi AS event_nimi
     FROM xseeria_omakulud ok
     LEFT JOIN xseeria_events ev ON ev.id = ok.event_id
     WHERE ok.worker_id=$1 AND ok.kuupaev BETWEEN $2 AND $3 ORDER BY ok.kuupaev`,
    [worker_id, algus, lopp]
  );
  const lisakuludRes = await pool.query(
    `SELECT kuupaev, summa, selgitus FROM lisakulud WHERE worker_id=$1 AND kuupaev BETWEEN $2 AND $3 ORDER BY kuupaev`,
    [worker_id, algus, lopp]
  );
  const maksedRes = await pool.query(
    `SELECT kuupaev, summa, kommentaar FROM maksed WHERE worker_id=$1 AND kuupaev BETWEEN $2 AND $3 ORDER BY kuupaev`,
    [worker_id, algus, lopp]
  );

  // Kogu aja seis kuni lõppkuupäevani (sama loogika, mis /kokkuvote kasutab kumulatiivse saldo jaoks)
  const kogTeenitudRes = await pool.query(
    `SELECT ${kogTeenitudSql('$1', v => `${v} <= $2`)} AS kokku`,
    [worker_id, lopp]
  );
  const kogMakstudRes = await pool.query(
    `SELECT ${kogMakstudSql('$1', v => `${v} <= $2`)} AS kokku`,
    [worker_id, lopp]
  );
  const kogTeenitud = parseFloat(kogTeenitudRes.rows[0].kokku) || 0;
  const kogMakstud = parseFloat(kogMakstudRes.rows[0].kokku) || 0;
  const kogSaldo = kogTeenitud - kogMakstud;

  // ── Kattuvate tööaegade tuvastamine (sama päev, kattuvad kellaajad, erinevad kirjed) ──
  function toMin(t) { const p = String(t).slice(0,5).split(':').map(Number); return p[0]*60+(p[1]||0); }
  function kpStr(v) { return v && v.toISOString ? v.toISOString().slice(0,10) : String(v).slice(0,10); }
  const paevaGrupid = {};
  tookirjedRes.rows.forEach(r => {
    const kp = kpStr(r.kuupaev);
    (paevaGrupid[kp] = paevaGrupid[kp] || []).push(r);
  });
  const kattuvad = new Set();
  Object.values(paevaGrupid).forEach(grupp => {
    for (let i = 0; i < grupp.length; i++) {
      for (let j = i + 1; j < grupp.length; j++) {
        const a = grupp[i], b = grupp[j];
        const a1 = toMin(a.algus); let a2 = toMin(a.lopp); if (a2 <= a1) a2 += 1440;
        const b1 = toMin(b.algus); let b2 = toMin(b.lopp); if (b2 <= b1) b2 += 1440;
        if (a1 < b2 && b1 < a2) { kattuvad.add(a.id); kattuvad.add(b.id); }
      }
    }
  });

  return { worker, tookirjedRes, esimeneMuutus, edgfRes, reRes, xseeriaRes, lisakuludRes, maksedRes, kogTeenitud, kogMakstud, kogSaldo, kattuvad, kpStr };
}

router.get('/tootaja-raport-excel', noudaAdmin, async (req, res) => {
  const { worker_id, algus, lopp } = req.query;
  if (!worker_id || !algus || !lopp) {
    return res.status(400).json({ ok: false, veateade: 'Vali töötaja ja periood' });
  }
  const perioodiViga = kontrolliRaportiPerioodi(req.query);
  if (perioodiViga) return res.status(400).json({ ok: false, veateade: perioodiViga });
  try {
    const ExcelJS = require('exceljs');

    const d = await laeTootajaAndmed(worker_id, algus, lopp);
    if (!d) return res.status(404).json({ ok: false, veateade: 'Töötajat ei leitud' });
    const { worker, tookirjedRes, esimeneMuutus, edgfRes, reRes, xseeriaRes, lisakuludRes, maksedRes, kogTeenitud, kogMakstud, kogSaldo, kattuvad, kpStr } = d;

    // ── EXCEL ──
    const wb = new ExcelJS.Workbook();

    // Sheet 1: Kokkuvõte
    const wsK = wb.addWorksheet('Kokkuvõte');
    wsK.mergeCells('A1:B1');
    wsK.getCell('A1').value = `Töötaja detailraport — ${worker.nimi}`;
    wsK.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    wsK.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
    wsK.getCell('A1').alignment = { vertical: 'middle' };
    wsK.getRow(1).height = 28;
    wsK.mergeCells('A2:B2');
    wsK.getCell('A2').value = `Periood: ${algus} — ${lopp}`;
    wsK.getCell('A2').font = { italic: true, color: { argb: 'FF666666' } };

    let row = 4;
    function kvRidaText(label, val, opts) {
      opts = opts || {};
      wsK.getCell('A' + row).value = label;
      wsK.getCell('A' + row).font = { bold: !!opts.bold };
      wsK.getCell('B' + row).value = val;
      wsK.getCell('B' + row).font = { bold: !!opts.bold, color: opts.color ? { argb: opts.color } : undefined };
      row++;
    }
    function kvRida(label, val, opts) {
      opts = opts || {};
      wsK.getCell('A' + row).value = label;
      wsK.getCell('A' + row).font = { bold: !!opts.bold };
      const cell = wsK.getCell('B' + row);
      cell.value = val;
      cell.numFmt = '#,##0.00 "€"';
      cell.font = { bold: !!opts.bold, color: opts.color ? { argb: opts.color } : undefined };
      row++;
    }

    const kokkuTunnid = tookirjedRes.rows.reduce((s, r) => s + parseFloat(r.tunnid), 0);
    const kokkuTeenitud = tookirjedRes.rows.reduce((s, r) => s + parseFloat(r.tunnid) * parseFloat(r.tunnitasu), 0);
    const kokkuKmRaha = tookirjedRes.rows.reduce((s, r) => s + parseFloat(r.km_raha), 0);
    const kokkuLisakuluTookirjetel = tookirjedRes.rows.reduce((s, r) => s + parseFloat(r.lisakulu_summa), 0);
    const kokkuEdgf = edgfRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
    const kokkuRe = reRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
    const kokkuXseeria = xseeriaRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
    const kokkuVabadLisakulud = lisakuludRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
    const kokkuKulud = kokkuKmRaha + kokkuLisakuluTookirjetel + kokkuEdgf + kokkuRe + kokkuXseeria + kokkuVabadLisakulud;
    const kokkuKohustus = kokkuTeenitud + kokkuKulud;
    const kokkuMakstudPerioodis = maksedRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
    const perioodiSaldo = kokkuKohustus - kokkuMakstudPerioodis;

    wsK.getCell('A' + row).value = 'SELLE PERIOODI KOHTA'; wsK.getCell('A' + row).font = { bold: true, color: { argb: 'FFC0504D' } }; row++;
    kvRidaText('Kokku tunnid', kokkuTunnid.toFixed(2) + ' h');
    kvRida('Teenitud tunnitööst', kokkuTeenitud);
    kvRida('Km/sõidukulu', kokkuKmRaha);
    kvRida('Lisakulud (töökirje juures)', kokkuLisakuluTookirjetel);
    kvRida('EDGF 2026 kulud', kokkuEdgf);
    kvRida('Rally Estonia kulud', kokkuRe);
    kvRida('X-seeria kulud', kokkuXseeria);
    kvRida('Vabad lisakulud', kokkuVabadLisakulud);
    kvRida('KOKKU KOHUSTUS selles perioodis', kokkuKohustus, { bold: true });
    kvRida('Makstud selles perioodis', kokkuMakstudPerioodis);
    kvRida('Perioodi saldo (kohustus − makstud)', perioodiSaldo, { bold: true, color: perioodiSaldo > 0 ? 'FFEF4444' : 'FF16A34A' });
    row++;
    wsK.getCell('A' + row).value = `KOGU AJA SEIS (kuni ${lopp})`; wsK.getCell('A' + row).font = { bold: true, color: { argb: 'FFC0504D' } }; row++;
    kvRida('Kokku teenitud + kulud ajaloos', kogTeenitud);
    kvRida('Kokku makstud ajaloos', kogMakstud);
    kvRida('VÕLGU TÖÖTAJALE (+) / ETTEMAKSTUD (−)', kogSaldo, { bold: true, color: kogSaldo > 0 ? 'FFEF4444' : 'FF16A34A' });
    wsK.getColumn('A').width = 40;
    wsK.getColumn('B').width = 18;

    // Sheet 2: Töökirjed
    const wsT = wb.addWorksheet('Töökirjed');
    const tHeaders = ['Kuupäev', 'Ettevõte', 'Objekt', 'Algus', 'Lõpp', 'Tunnid', 'Tunnitasu €/h', 'Summa €', 'Km', 'Km-raha €', 'Lisakulu €', 'Lisakulu selgitus', 'Kommentaar', '⚠ Kattub teise kirjega', '✏️ Töötaja muutis'];
    const tHdrRow = wsT.addRow(tHeaders);
    tHdrRow.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0504D' } }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; });
    tHdrRow.height = 32;
    let trTunnid = 0, trSumma = 0;
    tookirjedRes.rows.forEach((r, i) => {
      const summa = parseFloat(r.tunnid) * parseFloat(r.tunnitasu);
      trTunnid += parseFloat(r.tunnid); trSumma += summa;
      let muudetudStr = '';
      if (r.muudetud_tootaja) {
        const aeg = kpStr(r.muudetud_tootaja) + ' ' + new Date(r.muudetud_tootaja).toTimeString().slice(0, 5);
        const orig = esimeneMuutus[String(r.id)];
        if (orig && orig.vana_tunnid !== undefined) {
          const vanaTunnid = parseFloat(orig.vana_tunnid);
          const uusTunnid = parseFloat(r.tunnid);
          const ajaMuutus = String(orig.vana_algus).slice(0,5) !== String(r.algus).slice(0,5) || String(orig.vana_lopp).slice(0,5) !== String(r.lopp).slice(0,5);
          muudetudStr = `${aeg}: ${vanaTunnid.toFixed(2)}h${ajaMuutus ? ' (' + String(orig.vana_algus).slice(0,5) + '–' + String(orig.vana_lopp).slice(0,5) + ')' : ''} → ${uusTunnid.toFixed(2)}h${ajaMuutus ? ' (' + String(r.algus).slice(0,5) + '–' + String(r.lopp).slice(0,5) + ')' : ''}`;
        } else {
          muudetudStr = aeg;
        }
      }
      const rr = wsT.addRow([
        kpStr(r.kuupaev), r.ettevote_nimi, r.objekt_nimi, String(r.algus).slice(0, 5), String(r.lopp).slice(0, 5),
        parseFloat(r.tunnid), parseFloat(r.tunnitasu), summa,
        parseFloat(r.kilomeetrid), parseFloat(r.km_raha), parseFloat(r.lisakulu_summa), r.lisakulu_selgitus, r.kommentaar || '',
        kattuvad.has(r.id) ? '⚠ JAH' : '',
        muudetudStr
      ]);
      if (i % 2 === 1) rr.eachCell(c => { if (!c.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F5F5' } }; });
      if (r.muudetud_tootaja) {
        rr.getCell(15).font = { bold: true, color: { argb: 'FF9A6B00' } };
        rr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }; });
      }
      if (kattuvad.has(r.id)) {
        rr.getCell(14).font = { bold: true, color: { argb: 'FFEF4444' } };
        rr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE8E8' } }; });
      }
    });
    const tTot = wsT.addRow(['KOKKU', '', '', '', '', trTunnid, '', trSumma, '', '', '', '', '', '', '']);
    tTot.font = { bold: true };
    wsT.columns.forEach((c, i) => { c.width = [12, 16, 20, 8, 8, 9, 12, 11, 7, 10, 10, 22, 24, 18, 42][i] || 14; });
    wsT.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: tHeaders.length } };
    wsT.views = [{ state: 'frozen', ySplit: 1 }];

    // Sheet 3: Kulud
    const wsKu = wb.addWorksheet('Kulud');
    const kuHdr = wsKu.addRow(['Tüüp', 'Kuupäev', 'Summa €', 'Selgitus', 'Sündmus']);
    kuHdr.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0504D' } }; });
    const kuluRead = [
      ...edgfRes.rows.map(r => ['EDGF 2026', r.kuupaev, parseFloat(r.summa), r.selgitus, '']),
      ...reRes.rows.map(r => ['Rally Estonia', r.kuupaev, parseFloat(r.summa), r.selgitus, '']),
      ...xseeriaRes.rows.map(r => ['X-seeria', r.kuupaev, parseFloat(r.summa), r.selgitus, r.event_nimi || '']),
      ...lisakuludRes.rows.map(r => ['Vaba lisakulu', r.kuupaev, parseFloat(r.summa), r.selgitus, ''])
    ].sort((a, b) => new Date(a[1]) - new Date(b[1]));
    let kuluKokku = 0;
    kuluRead.forEach(r => {
      kuluKokku += r[2];
      wsKu.addRow([r[0], kpStr(r[1]), r[2], r[3], r[4]]);
    });
    const kuTot = wsKu.addRow(['KOKKU', '', kuluKokku, '', '']); kuTot.font = { bold: true };
    wsKu.getColumn(3).numFmt = '#,##0.00 "€"';
    wsKu.columns.forEach((c, i) => { c.width = [16, 12, 12, 32, 20][i] || 14; });

    // Sheet 4: Maksed
    const wsM = wb.addWorksheet('Maksed');
    const mHdr = wsM.addRow(['Kuupäev', 'Summa €', 'Kommentaar']);
    mHdr.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0504D' } }; });
    let maksedKokku = 0;
    maksedRes.rows.forEach(r => {
      maksedKokku += parseFloat(r.summa);
      wsM.addRow([kpStr(r.kuupaev), parseFloat(r.summa), r.kommentaar || '']);
    });
    const mTot = wsM.addRow(['KOKKU', maksedKokku, '']); mTot.font = { bold: true };
    wsM.getColumn(2).numFmt = '#,##0.00 "€"';
    wsM.columns.forEach((c, i) => { c.width = [12, 12, 32][i] || 14; });

    const failiNimi = `tootaja_raport_${worker.nimi.replace(/\s+/g, '_')}_${algus}_${lopp}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', failiPais(failiNimi));
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('Töötaja raporti viga:', err.message);
    res.status(500).json({ ok: false, veateade: 'Viga: ' + err.message });
  }
});

// ── KÕIKIDE TÖÖTAJATE DETAILRAPORT (Excel) ──────────────────────
// Sama sisu, mis /tootaja-raport-excel, aga KÕIGI aktiivsete töötajate kohta korraga —
// igaüks saab failis oma eraldi Exceli lehe (üks koondatud leht: kokkuvõte + töökirjed + kulud + maksed).

function lisaTootajaKoondLeht(wb, d, algus, lopp, kasutatudNimed) {
  const { worker, tookirjedRes, esimeneMuutus, edgfRes, reRes, xseeriaRes, lisakuludRes, maksedRes, kogTeenitud, kogMakstud, kogSaldo, kattuvad, kpStr } = d;
  const NCOLS = 15;

  // Lehe nimi: Exceli piirang 31 tähemärki, keelatud märgid : \ / ? * [ ], peab olema unikaalne
  let baasNimi = worker.nimi.replace(/[:\\/?*\[\]]/g, '').trim().slice(0, 31) || `Töötaja ${worker.id}`;
  let lehNimi = baasNimi, n = 2;
  while (kasutatudNimed.has(lehNimi.toLowerCase())) { lehNimi = (baasNimi.slice(0, 28) + '_' + n).slice(0, 31); n++; }
  kasutatudNimed.add(lehNimi.toLowerCase());

  const ws = wb.addWorksheet(lehNimi);

  ws.mergeCells(1, 1, 1, NCOLS);
  ws.getCell('A1').value = `Töötaja detailraport — ${worker.nimi}`;
  ws.getCell('A1').font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  ws.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
  ws.getCell('A1').alignment = { vertical: 'middle' };
  ws.getRow(1).height = 28;
  ws.mergeCells(2, 1, 2, NCOLS);
  ws.getCell('A2').value = `Periood: ${algus} — ${lopp}`;
  ws.getCell('A2').font = { italic: true, color: { argb: 'FF666666' } };

  let row = 4;
  function kvRidaText(label, val, opts) {
    opts = opts || {};
    ws.mergeCells(row, 1, row, 3);
    ws.getCell(row, 1).value = label;
    ws.getCell(row, 1).font = { bold: !!opts.bold };
    ws.mergeCells(row, 4, row, 5);
    ws.getCell(row, 4).value = val;
    ws.getCell(row, 4).font = { bold: !!opts.bold, color: opts.color ? { argb: opts.color } : undefined };
    row++;
  }
  function kvRida(label, val, opts) {
    opts = opts || {};
    ws.mergeCells(row, 1, row, 3);
    ws.getCell(row, 1).value = label;
    ws.getCell(row, 1).font = { bold: !!opts.bold };
    ws.mergeCells(row, 4, row, 5);
    const cell = ws.getCell(row, 4);
    cell.value = val;
    cell.numFmt = '#,##0.00 "€"';
    cell.font = { bold: !!opts.bold, color: opts.color ? { argb: opts.color } : undefined };
    row++;
  }

  const kokkuTunnid = tookirjedRes.rows.reduce((s, r) => s + parseFloat(r.tunnid), 0);
  const kokkuTeenitud = tookirjedRes.rows.reduce((s, r) => s + parseFloat(r.tunnid) * parseFloat(r.tunnitasu), 0);
  const kokkuKmRaha = tookirjedRes.rows.reduce((s, r) => s + parseFloat(r.km_raha), 0);
  const kokkuLisakuluTookirjetel = tookirjedRes.rows.reduce((s, r) => s + parseFloat(r.lisakulu_summa), 0);
  const kokkuEdgf = edgfRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
  const kokkuRe = reRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
  const kokkuXseeria = xseeriaRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
  const kokkuVabadLisakulud = lisakuludRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
  const kokkuKulud = kokkuKmRaha + kokkuLisakuluTookirjetel + kokkuEdgf + kokkuRe + kokkuXseeria + kokkuVabadLisakulud;
  const kokkuKohustus = kokkuTeenitud + kokkuKulud;
  const kokkuMakstudPerioodis = maksedRes.rows.reduce((s, r) => s + parseFloat(r.summa), 0);
  const perioodiSaldo = kokkuKohustus - kokkuMakstudPerioodis;

  ws.getCell('A' + row).value = 'SELLE PERIOODI KOHTA'; ws.getCell('A' + row).font = { bold: true, color: { argb: 'FFC0504D' } }; row++;
  kvRidaText('Kokku tunnid', kokkuTunnid.toFixed(2) + ' h');
  kvRida('Teenitud tunnitööst', kokkuTeenitud);
  kvRida('Km/sõidukulu', kokkuKmRaha);
  kvRida('Lisakulud (töökirje juures)', kokkuLisakuluTookirjetel);
  kvRida('EDGF 2026 kulud', kokkuEdgf);
  kvRida('Rally Estonia kulud', kokkuRe);
  kvRida('X-seeria kulud', kokkuXseeria);
  kvRida('Vabad lisakulud', kokkuVabadLisakulud);
  kvRida('KOKKU KOHUSTUS selles perioodis', kokkuKohustus, { bold: true });
  kvRida('Makstud selles perioodis', kokkuMakstudPerioodis);
  kvRida('Perioodi saldo (kohustus − makstud)', perioodiSaldo, { bold: true, color: perioodiSaldo > 0 ? 'FFEF4444' : 'FF16A34A' });
  row++;
  ws.getCell('A' + row).value = `KOGU AJA SEIS (kuni ${lopp})`; ws.getCell('A' + row).font = { bold: true, color: { argb: 'FFC0504D' } }; row++;
  kvRida('Kokku teenitud + kulud ajaloos', kogTeenitud);
  kvRida('Kokku makstud ajaloos', kogMakstud);
  kvRida('VÕLGU TÖÖTAJALE (+) / ETTEMAKSTUD (−)', kogSaldo, { bold: true, color: kogSaldo > 0 ? 'FFEF4444' : 'FF16A34A' });
  row += 2;

  // TÖÖKIRJED
  ws.mergeCells(row, 1, row, NCOLS);
  ws.getCell(row, 1).value = '📋 TÖÖKIRJED';
  ws.getCell(row, 1).font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
  ws.getCell(row, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E4057' } };
  row++;
  const tHeaders = ['Kuupäev', 'Ettevõte', 'Objekt', 'Algus', 'Lõpp', 'Tunnid', 'Tunnitasu €/h', 'Summa €', 'Km', 'Km-raha €', 'Lisakulu €', 'Lisakulu selgitus', 'Kommentaar', '⚠ Kattub teise kirjega', '✏️ Töötaja muutis'];
  const tHdrRow = ws.getRow(row);
  tHeaders.forEach((h, i) => {
    const c = tHdrRow.getCell(i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0504D' } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
  tHdrRow.height = 32;
  row++;
  let trTunnid = 0, trSumma = 0;
  tookirjedRes.rows.forEach((r, i) => {
    const summa = parseFloat(r.tunnid) * parseFloat(r.tunnitasu);
    trTunnid += parseFloat(r.tunnid); trSumma += summa;
    let muudetudStr = '';
    if (r.muudetud_tootaja) {
      const aeg = kpStr(r.muudetud_tootaja) + ' ' + new Date(r.muudetud_tootaja).toTimeString().slice(0, 5);
      const orig = esimeneMuutus[String(r.id)];
      if (orig && orig.vana_tunnid !== undefined) {
        const vanaTunnid = parseFloat(orig.vana_tunnid);
        const uusTunnid = parseFloat(r.tunnid);
        const ajaMuutus = String(orig.vana_algus).slice(0, 5) !== String(r.algus).slice(0, 5) || String(orig.vana_lopp).slice(0, 5) !== String(r.lopp).slice(0, 5);
        muudetudStr = `${aeg}: ${vanaTunnid.toFixed(2)}h${ajaMuutus ? ' (' + String(orig.vana_algus).slice(0, 5) + '–' + String(orig.vana_lopp).slice(0, 5) + ')' : ''} → ${uusTunnid.toFixed(2)}h${ajaMuutus ? ' (' + String(r.algus).slice(0, 5) + '–' + String(r.lopp).slice(0, 5) + ')' : ''}`;
      } else {
        muudetudStr = aeg;
      }
    }
    const rr = ws.getRow(row);
    const vals = [
      kpStr(r.kuupaev), r.ettevote_nimi, r.objekt_nimi, String(r.algus).slice(0, 5), String(r.lopp).slice(0, 5),
      parseFloat(r.tunnid), parseFloat(r.tunnitasu), summa,
      parseFloat(r.kilomeetrid), parseFloat(r.km_raha), parseFloat(r.lisakulu_summa), r.lisakulu_selgitus, r.kommentaar || '',
      kattuvad.has(r.id) ? '⚠ JAH' : '',
      muudetudStr
    ];
    vals.forEach((v, ci) => { rr.getCell(ci + 1).value = v; });
    if (i % 2 === 1) rr.eachCell(c => { if (!c.fill) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F5F5' } }; });
    if (r.muudetud_tootaja) {
      rr.getCell(15).font = { bold: true, color: { argb: 'FF9A6B00' } };
      rr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }; });
    }
    if (kattuvad.has(r.id)) {
      rr.getCell(14).font = { bold: true, color: { argb: 'FFEF4444' } };
      rr.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE8E8' } }; });
    }
    row++;
  });
  const tTotRow = ws.getRow(row);
  ['KOKKU', '', '', '', '', trTunnid, '', trSumma, '', '', '', '', '', '', ''].forEach((v, ci) => { tTotRow.getCell(ci + 1).value = v; });
  tTotRow.font = { bold: true };
  row += 2;

  // KULUD
  ws.mergeCells(row, 1, row, NCOLS);
  ws.getCell(row, 1).value = '💶 KULUD (EDGF / Rally Estonia / X-seeria / vabad lisakulud)';
  ws.getCell(row, 1).font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
  ws.getCell(row, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E4057' } };
  row++;
  const kuHdrRow = ws.getRow(row);
  ['Tüüp', 'Kuupäev', 'Summa €', 'Selgitus', 'Sündmus'].forEach((h, ci) => {
    const c = kuHdrRow.getCell(ci + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0504D' } };
  });
  row++;
  const kuluRead = [
    ...edgfRes.rows.map(r => ['EDGF 2026', r.kuupaev, parseFloat(r.summa), r.selgitus, '']),
    ...reRes.rows.map(r => ['Rally Estonia', r.kuupaev, parseFloat(r.summa), r.selgitus, '']),
    ...xseeriaRes.rows.map(r => ['X-seeria', r.kuupaev, parseFloat(r.summa), r.selgitus, r.event_nimi || '']),
    ...lisakuludRes.rows.map(r => ['Vaba lisakulu', r.kuupaev, parseFloat(r.summa), r.selgitus, ''])
  ].sort((a, b) => new Date(a[1]) - new Date(b[1]));
  let kuluKokku = 0;
  kuluRead.forEach(r => {
    kuluKokku += r[2];
    const rr = ws.getRow(row);
    [r[0], kpStr(r[1]), r[2], r[3], r[4]].forEach((v, ci) => { rr.getCell(ci + 1).value = v; });
    row++;
  });
  const kuTotRow = ws.getRow(row);
  ['KOKKU', '', kuluKokku, '', ''].forEach((v, ci) => { kuTotRow.getCell(ci + 1).value = v; });
  kuTotRow.font = { bold: true };
  row += 2;

  // MAKSED
  ws.mergeCells(row, 1, row, NCOLS);
  ws.getCell(row, 1).value = '💰 MAKSED';
  ws.getCell(row, 1).font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
  ws.getCell(row, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2E4057' } };
  row++;
  const mHdrRow = ws.getRow(row);
  ['Kuupäev', 'Summa €', 'Kommentaar'].forEach((h, ci) => {
    const c = mHdrRow.getCell(ci + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC0504D' } };
  });
  row++;
  let maksedKokku = 0;
  maksedRes.rows.forEach(r => {
    maksedKokku += parseFloat(r.summa);
    const rr = ws.getRow(row);
    [kpStr(r.kuupaev), parseFloat(r.summa), r.kommentaar || ''].forEach((v, ci) => { rr.getCell(ci + 1).value = v; });
    row++;
  });
  const mTotRow = ws.getRow(row);
  ['KOKKU', maksedKokku, ''].forEach((v, ci) => { mTotRow.getCell(ci + 1).value = v; });
  mTotRow.font = { bold: true };

  ws.columns.forEach((c, i) => { c.width = [14, 18, 20, 8, 8, 9, 12, 11, 7, 10, 10, 22, 24, 18, 42][i] || 14; });
  ws.views = [{ state: 'frozen', ySplit: 2 }];
}

router.get('/koik-tootajad-raport-excel', noudaAdmin, async (req, res) => {
  const { algus, lopp } = req.query;
  if (!algus || !lopp) {
    return res.status(400).json({ ok: false, veateade: 'Vali periood' });
  }
  const perioodiViga = kontrolliRaportiPerioodi(req.query);
  if (perioodiViga) return res.status(400).json({ ok: false, veateade: perioodiViga });
  try {
    const ExcelJS = require('exceljs');
    const workersRes = await pool.query("SELECT * FROM workers WHERE aktiivne=true AND COALESCE(konto_tyyp,'too')='too' ORDER BY nimi");
    const wb = new ExcelJS.Workbook();
    const kasutatudNimed = new Set();

    for (const w of workersRes.rows) {
      const d = await laeTootajaAndmed(w.id, algus, lopp);
      if (!d) continue;
      lisaTootajaKoondLeht(wb, d, algus, lopp, kasutatudNimed);
    }

    if (!wb.worksheets.length) {
      return res.status(400).json({ ok: false, veateade: 'Aktiivseid töötajaid ei leitud' });
    }

    const failiNimi = `koik_tootajad_raport_${algus}_${lopp}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${failiNimi}"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('Kõikide töötajate raporti viga:', err.message);
    res.status(500).json({ ok: false, veateade: 'Viga: ' + err.message });
  }
});

module.exports = router;

// ── AUDIT LOG ─────────────────────────────────────────────────────

router.get('/audit-log', noudaAdmin, async (req, res) => {
  // ?worker_id=5 — ainult selle töötaja tegevused; ?limit=500 (vaikimisi 500, max 3000)
  const params = [];
  let kus = '';
  if (req.query.worker_id && /^\d+$/.test(String(req.query.worker_id))) { params.push(parseInt(req.query.worker_id, 10)); kus = 'WHERE a.worker_id = $1'; }
  const piir = Math.min(3000, Math.max(1, parseInt(req.query.limit, 10) || 500));
  const r = await pool.query(
    `SELECT a.*, w.nimi as worker_nimi
     FROM audit_log a
     LEFT JOIN workers w ON a.worker_id=w.id
     ${kus}
     ORDER BY a.loodud DESC
     LIMIT ${piir}`,
    params
  );
  res.json(r.rows);
});

// ── ANDMETE ALLALAADIMINE (varukoopia) ─────────────────────────────
// Kõik andmebaasi tabelid ühe ZIP-failina, iga tabel eraldi JSON-failina.
// Sisselogimise sessioonid, FaceID võtmed, push-tellimused ja sisselogimiskatsed jäetakse välja
// (need ei ole äriandmed ja failis oleksid need turvarisk). Pilte ZIP-i ei panda — need on Cloudinarys, failis on nende aadressid.
router.get('/varukoopia', noudaAdmin, async (req, res) => {
  const archiver = require('archiver');
  const valja = /(_sessions|_webauthn)$|^login_katsed$|^push_subscriptions$|^session$/;
  const tabelid = (await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`
  )).rows.map(r => r.table_name).filter(t => !valja.test(t));

  const d = new Date();
  const kp = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="Royal_paigaldus_andmed_${kp}.zip"`);
  const zip = archiver('zip', { zlib: { level: 6 } });
  zip.on('error', e => { console.error('Varukoopia ZIP viga:', e.message); res.destroy(e); });
  zip.pipe(res);

  const kokkuvote = { loodud: d.toISOString(), tabelid: {} };
  for (const t of tabelid) {
    // Tabelinimi tuleb andmebaasi enda nimekirjast, mitte kasutajalt; jutumärgid igaks juhuks.
    const r = await pool.query(`SELECT * FROM "${t.replace(/"/g, '""')}"`);
    kokkuvote.tabelid[t] = r.rows.length;
    zip.append(JSON.stringify(r.rows, null, 1), { name: `${t}.json` });
  }
  zip.append(JSON.stringify(kokkuvote, null, 2), { name: '_sisukord.json' });
  await zip.finalize();
  try {
    await pool.query(
      `INSERT INTO audit_log (worker_id, tegevus, details, ip_aadress) VALUES ($1, $2, $3, $4)`,
      [null, 'ANDMED_ALLA_LAETUD', `${tabelid.length} tabelit`, req.ip || null]
    );
  } catch (e) { /* logi puudumine ei takista allalaadimist */ }
});

// ── FILTER RAPORT ─────────────────────────────────────────────────

// Raporti perioodi kontroll: vigane kuupäev või ID andis varem andmebaasi vea (HTTP 500).
function kontrolliRaportiPerioodi(q) {
  if (q.algus && !onKuupaev(q.algus)) return 'Alguskuupäev on vigane';
  if (q.lopp && !onKuupaev(q.lopp)) return 'Lõppkuupäev on vigane';
  if (q.algus && q.lopp && q.algus > q.lopp) return 'Alguskuupäev peab olema enne lõppkuupäeva';
  for (const voti of ['ettevote_id', 'objekt_id', 'worker_id']) {
    if (q[voti] && !/^\d+$/.test(String(q[voti]))) return 'Vigane päring';
  }
  if (q.workers && !/^\d+(,\d+)*$/.test(String(q.workers))) return 'Vigane töötajate valik';
  return null;
}

async function filterPäring(req) {
  const { ettevote_id, objekt_id, algus, lopp, workers } = req.query;
  const workerList = workers ? workers.split(',').filter(Boolean) : [];

    let q = `SELECT t.id, t.tunnid, t.kuupaev, t.algus, t.lopp, t.kommentaar,
            t.kilomeetrid, t.km_raha, t.lisakulu_summa, t.lisakulu_selgitus,
            t.objekt_id,
            w.nimi as worker_nimi, e.nimi as ettevote_nimi,
            COALESCE(o.nimi,'') as objekt_nimi,
            COALESCE(lp.nimi,'') as lidl_projekt_nimi,
            COALESCE(t.muu_tunnitasu, we.tunnitasu, 0) as tunnitasu
     FROM tookirjed t
     JOIN workers w ON t.worker_id=w.id
     JOIN ettevotted e ON t.ettevote_id=e.id
     LEFT JOIN objektid o ON t.objekt_id=o.id
     LEFT JOIN lidl_projektid lp ON t.lidl_projekt_id=lp.id
     LEFT JOIN worker_ettevotted we ON (we.worker_id=t.worker_id AND we.ettevote_id=t.ettevote_id)
     WHERE 1=1`;

  const params = [];
  if (ettevote_id) { params.push(ettevote_id); q += ` AND t.ettevote_id=$${params.length}`; }
  if (objekt_id) { params.push(objekt_id); q += ` AND t.objekt_id=$${params.length}`; }
  if (algus) { params.push(algus); q += ` AND t.kuupaev>=$${params.length}`; }
  if (lopp) { params.push(lopp); q += ` AND t.kuupaev<=$${params.length}`; }
  if (workerList.length) { q += ` AND t.worker_id = ANY($${params.length+1}::int[])`; params.push(workerList); }
  q += ' ORDER BY w.nimi, t.kuupaev, t.algus';

  const pool2 = require('../db').pool;
  const r = await pool2.query(q, params);
  return r.rows;
}

router.get('/raport-filter', noudaAdmin, async (req, res) => {
  const viga = kontrolliRaportiPerioodi(req.query);
  if (viga) return res.status(400).json({ ok: false, veateade: viga });
  try {
    const rows = await filterPäring(req);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.get('/raport-filter-csv', noudaAdmin, async (req, res) => {
  const viga = kontrolliRaportiPerioodi(req.query);
  if (viga) return res.status(400).json({ ok: false, veateade: viga });
  try {
    const rows = await filterPäring(req);
    const { algus, lopp } = req.query;

    const PAIS = ['tootaja','ettevote','objekt','kuupaev','algus','lopp','tunnid','tunnitasu','summa','km','km_raha','lisakulu','lisakulu_selgitus','kommentaar'];

    let kokku_tunnid = 0, kokku_summa = 0, kokku_km = 0, kokku_lisakulu = 0;
    const dataRows = rows.map(k => {
      const tunnid = parseFloat(k.tunnid) || 0;
      const tunnitasu = parseFloat(k.tunnitasu || 0) || 0;
      const summa = tunnid * tunnitasu;
      const km_raha = parseFloat(k.km_raha || 0) || 0;
      const lisakulu = parseFloat(k.lisakulu_summa || 0) || 0;
      kokku_tunnid += tunnid; kokku_summa += summa; kokku_km += km_raha; kokku_lisakulu += lisakulu;
      const kp = new Date(k.kuupaev);
      return [
        k.worker_nimi, k.ettevote_nimi, k.objekt_nimi,
        `${kp.getDate()}.${kp.getMonth()+1}.${kp.getFullYear()}`,
        k.algus?.slice(0,5)||'', k.lopp?.slice(0,5)||'',
        csvArv(tunnid), csvArv(tunnitasu), csvArv(summa, 2),
        csvArv(k.kilomeetrid || 0), csvArv(km_raha, 2), csvArv(lisakulu, 2),
        k.lisakulu_selgitus||'',
        k.kommentaar||''
      ];
    });

    // Kokkuvõtterida: summad on samades veergudes, kus vastavad üksikread (tunnid, summa, km_raha, lisakulu);
    // kogusumma (töö + km + lisakulu) on viimases veerus.
    const kogusumma = kokku_summa + kokku_km + kokku_lisakulu;
    dataRows.push(['KOKKU', '', '', '', '', '', csvArv(kokku_tunnid, 1), '', csvArv(kokku_summa, 2), '', csvArv(kokku_km, 2), csvArv(kokku_lisakulu, 2), 'KÕIK KOKKU', csvArv(kogusumma, 2)]);

    const failiNimi = `raport_${algus||''}${lopp?'_'+lopp:''}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${failiNimi}"`);
    res.send(csvFail([PAIS, ...dataRows]));
  } catch (err) {
    console.error('raport-filter-csv viga:', err);
    res.status(500).json({ ok: false, veateade: 'Raporti koostamine ebaõnnestus' });
  }
});
