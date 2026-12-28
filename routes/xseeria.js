const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const cloudinary = require('cloudinary').v2;
const multer = require('multer');
const { saadaTeavitus } = require('./push');
const { onKuuSuletud, SULETUD_TEADE } = require('../kuulukk');

function getCloudinary() {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
  });
  return cloudinary;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Ainult pildifailid!'));
  }
});

function noudaSisslogimist(req, res, next) {
  if (!req.session || !req.session.workerId) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
  next();
}

function noudaAdmin(req, res, next) {
  if (!req.session || !req.session.isAdmin) return res.status(401).json({ ok: false, veateade: 'Admin õigused puuduvad' });
  next();
}

// Admin pääseb alati ligi; töötaja peab olema eraldi lubatud (xseeria_lubatud)
async function noudaLubatud(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  if (!req.session || !req.session.workerId) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
  try {
    const r = await pool.query('SELECT 1 FROM xseeria_lubatud WHERE worker_id=$1', [req.session.workerId]);
    if (!r.rows.length) return res.status(403).json({ ok: false, veateade: 'Sul pole X-seeria ligipääsu' });
    next();
  } catch (err) {
    res.status(500).json({ ok: false, veateade: 'Serveri viga' });
  }
}

// ── MOODULIPÕHISED ÕIGUSED (nt "poolenisti admin" — töötaja, kes tohib hallata KONKREETSET
// X-seeria alammoodulit nagu sponsorid või tegevused, aga mitte kõike muud) ──────────────
// Admin pääseb alati läbi. Töötaja puhul kontrollitakse worker_moodul_oigused tabelist,
// kas tal on selle mooduli kohta vähemalt nõutud tase ('vaata' või 'muuda').
function noudaOigus(mooduliKood, minTase) {
  return async function(req, res, next) {
    if (req.session && req.session.isAdmin) return next();
    if (!req.session || !req.session.workerId) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
    try {
      const r = await pool.query(
        'SELECT tase FROM worker_moodul_oigused WHERE worker_id=$1 AND moodul_kood=$2',
        [req.session.workerId, mooduliKood]
      );
      if (!r.rows.length) return res.status(403).json({ ok: false, veateade: 'Sul pole selle mooduli ligipääsu' });
      const tase = r.rows[0].tase;
      if (minTase === 'muuda' && tase !== 'muuda') {
        return res.status(403).json({ ok: false, veateade: 'Sul on ainult vaatamisõigus — muutmiseks pole luba' });
      }
      next();
    } catch (err) {
      res.status(500).json({ ok: false, veateade: 'Serveri viga' });
    }
  };
}

// Lubab läbi, kui admin VÕI töötajal on nõutud tase VÄHEMALT ÜHE loetletud mooduli koodi kohta —
// kasutusel kohtades, mida vajavad nii sponsori- kui tegevuse-haldajad (nt event'ide nimekiri).
function noudaMoneMoodulOigus(mooduliKoodid, minTase) {
  return async function(req, res, next) {
    if (req.session && req.session.isAdmin) return next();
    if (!req.session || !req.session.workerId) return res.status(401).json({ ok: false, veateade: 'Palun logi sisse' });
    try {
      const r = await pool.query(
        'SELECT moodul_kood, tase FROM worker_moodul_oigused WHERE worker_id=$1 AND moodul_kood = ANY($2)',
        [req.session.workerId, mooduliKoodid]
      );
      const sobib = r.rows.some(row => minTase !== 'muuda' || row.tase === 'muuda');
      if (!sobib) return res.status(403).json({ ok: false, veateade: 'Sul pole ligipääsu' });
      next();
    } catch (err) {
      res.status(500).json({ ok: false, veateade: 'Serveri viga' });
    }
  };
}

function kirjutajaNimi(req) {
  return req.session.isAdmin ? 'Admin' : req.session.workerNimi;
}

// Töötaja: kas mul on X-seeria ligipääs?
router.get('/kontroll', noudaSisslogimist, async (req, res) => {
  try {
    const r = await pool.query('SELECT 1 FROM xseeria_lubatud WHERE worker_id=$1', [req.session.workerId]);
    res.json({ ok: true, lubatud: r.rows.length > 0 });
  } catch (err) {
    res.json({ ok: false, lubatud: false });
  }
});

// Töötaja: milliseid X-seeria HALDUSMOODULEID (sponsorid/tegevused) ma näen ja millisel
// tasemel? Kasutab xseeria-haldus.html, et otsustada, mida kuvada ja kas nuppe muutmiseks näidata.
router.get('/minu-oigused', noudaSisslogimist, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT moodul_kood, tase FROM worker_moodul_oigused WHERE worker_id=$1 AND moodul_kood IN ('xseeria_sponsorid','xseeria_tegevused')`,
      [req.session.workerId]
    );
    const oigused = {};
    r.rows.forEach(row => { oigused[row.moodul_kood] = row.tase; });
    res.json({ ok: true, oigused });
  } catch (err) {
    res.json({ ok: true, oigused: {} });
  }
});

// Sponsorite/tegevuste vastutaja valikuks vajalik töötajate nimekiri (ainult need, kellel on
// baasne X-seeria ligipääs) — kättesaadav ka moodulipõhise õigusega töötajale, mitte ainult adminile.
router.get('/tootajad-valikuks', noudaMoneMoodulOigus(['xseeria_sponsorid', 'xseeria_tegevused'], 'vaata'), async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT w.id, w.nimi FROM workers w JOIN xseeria_lubatud xl ON xl.worker_id = w.id WHERE w.aktiivne = true ORDER BY w.nimi`
    );
    res.json(r.rows);
  } catch (err) {
    res.json([]);
  }
});

// ---------- WORKER + ADMIN: drill-down Võistlus → Park → Korv ----------

// Kõik võistlused (töötaja valib ise, mitte automaatne "aktiivne")
router.get('/events', noudaLubatud, async (req, res) => {
  const r = await pool.query('SELECT * FROM xseeria_events WHERE arhiveeritud IS NOT TRUE ORDER BY aktiivne DESC, kuupaev DESC');
  res.json({ ok: true, events: r.rows });
});

// Pargi vastutajad selle ürituse kõigi parkide peale korraga — eraldi lihtne päring (mitte json_agg),
// et see töötaks nii pg-mem'iga testimisel kui päris Postgres'es identselt.
async function laadiAsukohaVastutajad(eventId) {
  const r = await pool.query(
    `SELECT av.asukoht_id, w.id AS worker_id, w.nimi
     FROM xseeria_asukoha_vastutajad av
     JOIN workers w ON w.id = av.worker_id
     JOIN xseeria_asukohad a ON a.id = av.asukoht_id
     WHERE a.event_id = $1`,
    [eventId]
  );
  const map = {};
  r.rows.forEach(row => {
    (map[row.asukoht_id] = map[row.asukoht_id] || []).push({ id: row.worker_id, nimi: row.nimi });
  });
  return map;
}

router.get('/event/:eventId/asukohad', noudaLubatud, async (req, res) => {
  const ev = await pool.query('SELECT * FROM xseeria_events WHERE id=$1', [req.params.eventId]);
  if (!ev.rows.length) return res.json({ ok: false, veateade: 'Võistlust ei leitud' });
  const asukohad = await pool.query(
    `SELECT a.id, a.event_id, a.nimi, a.korvide_arv, a.viskekohtade_arv, a.jrk_nr,
       a.markused, a.foto_url, a.foto_public_id, a.loodud,
       COUNT(k.id)::int AS korvide_koguarv,
       COUNT(CASE WHEN k.paigaldus_staatus='tehtud' THEN 1 END)::int AS paigaldatud_arv,
       COUNT(CASE WHEN k.puhastus_staatus='tehtud' THEN 1 END)::int AS puhastatud_arv,
       MIN(k.number::int) AS min_nr,
       MAX(k.number::int) AS max_nr
     FROM xseeria_asukohad a
     LEFT JOIN xseeria_korvid k ON k.asukoht_id = a.id
     WHERE a.event_id = $1
     GROUP BY a.id, a.event_id, a.nimi, a.korvide_arv, a.viskekohtade_arv, a.jrk_nr,
       a.markused, a.foto_url, a.foto_public_id, a.loodud
     ORDER BY a.jrk_nr, a.nimi`,
    [req.params.eventId]
  );
  const vastutajaMap = await laadiAsukohaVastutajad(req.params.eventId);
  const rows = asukohad.rows.map(a => ({ ...a, vastutajad: vastutajaMap[a.id] || [] }));
  res.json({ ok: true, event: ev.rows[0], asukohad: rows });
});

router.get('/asukoht/:asukohtId/korvid', noudaLubatud, async (req, res) => {
  const asukoht = await pool.query('SELECT * FROM xseeria_asukohad WHERE id=$1', [req.params.asukohtId]);
  if (!asukoht.rows.length) return res.json({ ok: false, veateade: 'Punkti ei leitud' });
  const korvid = await pool.query(
    'SELECT * FROM xseeria_korvid WHERE asukoht_id=$1 ORDER BY jrk_nr, number::int',
    [req.params.asukohtId]
  );
  res.json({ ok: true, asukoht: asukoht.rows[0], korvid: korvid.rows });
});

router.post('/korvid/:id/paigaldatud', noudaLubatud, async (req, res) => {
  await pool.query(
    `UPDATE xseeria_korvid SET paigaldus_staatus='tehtud', paigaldas_id=$1, paigaldas_nimi=$2, paigaldatud_kell=NOW() WHERE id=$3`,
    [req.session.workerId || null, kirjutajaNimi(req), req.params.id]
  );
  res.json({ ok: true });
});

router.post('/korvid/:id/paigaldus-tagasi', noudaLubatud, async (req, res) => {
  await pool.query(
    `UPDATE xseeria_korvid SET paigaldus_staatus='ootel', paigaldas_id=NULL, paigaldas_nimi=NULL, paigaldatud_kell=NULL WHERE id=$1`,
    [req.params.id]
  );
  res.json({ ok: true });
});

router.post('/korvid/:id/puhas', noudaLubatud, async (req, res) => {
  await pool.query(
    `UPDATE xseeria_korvid SET puhastus_staatus='tehtud', puhastas_id=$1, puhastas_nimi=$2, puhastatud_kell=NOW() WHERE id=$3`,
    [req.session.workerId || null, kirjutajaNimi(req), req.params.id]
  );
  res.json({ ok: true });
});

router.post('/korvid/:id/puhastus-tagasi', noudaLubatud, async (req, res) => {
  await pool.query(
    `UPDATE xseeria_korvid SET puhastus_staatus='ootel', puhastas_id=NULL, puhastas_nimi=NULL, puhastatud_kell=NULL WHERE id=$1`,
    [req.params.id]
  );
  res.json({ ok: true });
});

// Rajakaart — üks foto ÜKSIKU raja (korvi) kohta — üleslaadimine/asendamine
router.post('/korvid/:id/rajakaart', noudaLubatud, upload.single('foto'), async (req, res) => {
  if (!req.file) return res.json({ ok: false, veateade: 'Pilti ei leitud' });
  try {
    const vana = await pool.query('SELECT foto_public_id FROM xseeria_korvid WHERE id=$1', [req.params.id]);
    if (!vana.rows.length) return res.json({ ok: false, veateade: 'Rada ei leitud' });
    if (vana.rows[0].foto_public_id) {
      try { await getCloudinary().uploader.destroy(vana.rows[0].foto_public_id); } catch (e) {}
    }
    const result = await new Promise((resolve, reject) => {
      const stream = getCloudinary().uploader.upload_stream(
        { folder: 'royal-paigaldus/xseeria', resource_type: 'image', quality: 'auto' },
        (err, result) => err ? reject(err) : resolve(result)
      );
      stream.end(req.file.buffer);
    });
    await pool.query('UPDATE xseeria_korvid SET foto_url=$1, foto_public_id=$2 WHERE id=$3', [result.secure_url, result.public_id, req.params.id]);
    res.json({ ok: true, foto_url: result.secure_url });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/korvid/:id/rajakaart', noudaLubatud, async (req, res) => {
  try {
    const vana = await pool.query('SELECT foto_public_id FROM xseeria_korvid WHERE id=$1', [req.params.id]);
    if (!vana.rows.length) return res.json({ ok: false, veateade: 'Rada ei leitud' });
    if (vana.rows[0].foto_public_id) {
      try { await getCloudinary().uploader.destroy(vana.rows[0].foto_public_id); } catch (e) {}
    }
    await pool.query('UPDATE xseeria_korvid SET foto_url=NULL, foto_public_id=NULL WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ---------- ADMIN: võistlused ----------
// Event'ide nimekirja tohivad lugeda ka moodulipõhise õigusega töötajad (sponsori/tegevuste
// haldajad), kuna nad peavad enne saama valida, millise võistluse alla midagi lisada.
router.get('/admin/events', noudaMoneMoodulOigus(['xseeria_sponsorid', 'xseeria_tegevused'], 'vaata'), async (req, res) => {
  // Admin näeb ka arhiveeritud võistlusi (lõpus, hallina), et neid saaks taastada
  const r = await pool.query('SELECT * FROM xseeria_events ORDER BY arhiveeritud IS TRUE, kuupaev DESC');
  res.json({ ok: true, events: r.rows });
});

router.post('/admin/events', noudaAdmin, async (req, res) => {
  const { nimi, kuupaev, hooaeg, rajakaart_url } = req.body;
  if (!nimi || !kuupaev) return res.json({ ok: false, veateade: 'Nimi ja kuupäev on kohustuslikud' });
  await pool.query('UPDATE xseeria_events SET aktiivne = false');
  const r = await pool.query(
    'INSERT INTO xseeria_events (nimi, kuupaev, hooaeg, aktiivne, rajakaart_url) VALUES ($1,$2,$3,true,$4) RETURNING *',
    [nimi, kuupaev, hooaeg || 'suvi', rajakaart_url || null]
  );
  res.json({ ok: true, event: r.rows[0] });
});

router.post('/admin/events/:id/aktiveeri', noudaAdmin, async (req, res) => {
  await pool.query('UPDATE xseeria_events SET aktiivne = false');
  await pool.query('UPDATE xseeria_events SET aktiivne = true WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
});

router.put('/admin/events/:id', noudaAdmin, async (req, res) => {
  const { nimi, kuupaev, hooaeg, rajakaart_url } = req.body;
  if (!nimi || !kuupaev) return res.json({ ok: false, veateade: 'Nimi ja kuupäev on kohustuslikud' });
  await pool.query(
    'UPDATE xseeria_events SET nimi=$1, kuupaev=$2, hooaeg=$3, rajakaart_url=$4 WHERE id=$5',
    [nimi, kuupaev, hooaeg || 'suvi', rajakaart_url || null, req.params.id]
  );
  res.json({ ok: true });
});

// "Kustuta" = arhiveeri: andmed (pargid, korvid, kulud, töötajate omakulud) jäävad alles, töötajad võistlust enam ei näe.
router.delete('/admin/events/:id', noudaAdmin, async (req, res) => {
  await pool.query('UPDATE xseeria_events SET arhiveeritud = true, aktiivne = false WHERE id=$1', [req.params.id]);
  res.json({ ok: true, arhiveeritud: true });
});
router.post('/admin/events/:id/taasta', noudaAdmin, async (req, res) => {
  await pool.query('UPDATE xseeria_events SET arhiveeritud = false WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// Võistluse kaanepilt (suur ruuduline pilt valiku juures) — üleslaadimine/asendamine
router.post('/admin/events/:id/kaas-foto', noudaAdmin, upload.single('foto'), async (req, res) => {
  if (!req.file) return res.json({ ok: false, veateade: 'Pilti ei leitud' });
  try {
    const vana = await pool.query('SELECT kaas_foto_public_id FROM xseeria_events WHERE id=$1', [req.params.id]);
    if (!vana.rows.length) return res.json({ ok: false, veateade: 'Võistlust ei leitud' });
    if (vana.rows[0].kaas_foto_public_id) {
      try { await getCloudinary().uploader.destroy(vana.rows[0].kaas_foto_public_id); } catch (e) {}
    }
    const result = await new Promise((resolve, reject) => {
      const stream = getCloudinary().uploader.upload_stream(
        { folder: 'royal-paigaldus/xseeria-kaanepildid', resource_type: 'image', quality: 'auto',
          transformation: [{ width: 500, height: 500, crop: 'fill', gravity: 'auto' }] },
        (err, result) => err ? reject(err) : resolve(result)
      );
      stream.end(req.file.buffer);
    });
    await pool.query('UPDATE xseeria_events SET kaas_foto_url=$1, kaas_foto_public_id=$2 WHERE id=$3', [result.secure_url, result.public_id, req.params.id]);
    res.json({ ok: true, kaas_foto_url: result.secure_url });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/admin/events/:id/kaas-foto', noudaAdmin, async (req, res) => {
  try {
    const vana = await pool.query('SELECT kaas_foto_public_id FROM xseeria_events WHERE id=$1', [req.params.id]);
    if (!vana.rows.length) return res.json({ ok: false, veateade: 'Võistlust ei leitud' });
    if (vana.rows[0].kaas_foto_public_id) {
      try { await getCloudinary().uploader.destroy(vana.rows[0].kaas_foto_public_id); } catch (e) {}
    }
    await pool.query('UPDATE xseeria_events SET kaas_foto_url=NULL, kaas_foto_public_id=NULL WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ---------- ADMIN: pargid (asukohad) — otse võistluse alla, ilma vahetasemeta ----------

// Kiirlisamine: "Nimi, korvide arv, viskekohtade arv" — korvide numbrid jätkuvad
// automaatselt terve võistluse peale (nt kui Annakanalil oli 1-13, siis järgmine park saab 14st edasi)
router.post('/admin/asukohad/bulk', noudaAdmin, async (req, res) => {
  const { event_id, tekst } = req.body;
  if (!event_id || !tekst) return res.json({ ok: false, veateade: 'event_id ja tekst on kohustuslikud' });
  const ev = await pool.query('SELECT * FROM xseeria_events WHERE id=$1', [event_id]);
  if (!ev.rows.length) return res.json({ ok: false, veateade: 'Võistlust ei leitud' });

  const read = tekst.split('\n').map((l) => l.trim()).filter(Boolean);
  const maxRow = await pool.query('SELECT COALESCE(MAX(jrk_nr),0) AS m FROM xseeria_asukohad WHERE event_id=$1', [event_id]);
  let jrk = maxRow.rows[0].m;

  const maxKorv = await pool.query(
    `SELECT COALESCE(MAX(k.number::int), 0) AS m
     FROM xseeria_korvid k
     JOIN xseeria_asukohad a ON a.id = k.asukoht_id
     WHERE a.event_id = $1`,
    [event_id]
  );
  let jooksevNr = maxKorv.rows[0].m;

  const lisatud = [];
  for (const line of read) {
    const parts = line.split(',').map((p) => p.trim());
    const nimi = parts[0];
    if (!nimi) continue;
    const korvid = parseInt(parts[1], 10) || 0;
    const viske = parseInt(parts[2], 10) || 0;
    jrk++;
    const r = await pool.query(
      'INSERT INTO xseeria_asukohad (event_id, nimi, korvide_arv, viskekohtade_arv, jrk_nr) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [event_id, nimi, korvid, viske, jrk]
    );
    const asukohtId = r.rows[0].id;
    for (let i = 1; i <= korvid; i++) {
      jooksevNr++;
      await pool.query('INSERT INTO xseeria_korvid (asukoht_id, number, jrk_nr) VALUES ($1,$2,$3)', [asukohtId, String(jooksevNr), i]);
    }
    lisatud.push(r.rows[0]);
  }
  res.json({ ok: true, lisatud });
});

// Kattuvuse kontroll: kas mõni neist numbritest on selles võistluses juba kasutusel (valikuliselt välja arvatud üks asukoht - muutmise puhul)
async function leiaKattuvusedEventis(eventId, algus, lopp, valjaArvatudAsukohtId) {
  const params = [eventId, algus, lopp];
  let query = `
    SELECT k.number, a.nimi
    FROM xseeria_korvid k
    JOIN xseeria_asukohad a ON a.id = k.asukoht_id
    WHERE a.event_id = $1 AND k.number::int BETWEEN $2 AND $3
  `;
  if (valjaArvatudAsukohtId) {
    query += ' AND a.id != $4';
    params.push(valjaArvatudAsukohtId);
  }
  const r = await pool.query(query, params);
  return r.rows;
}

// Kirjutab üle pargi vastutajate nimekirja (kustutab vanad, lisab uued) — kasutatakse nii loomisel kui muutmisel.
// Teavitust saadetakse ainult UUTELE vastutajatele (kes polnud varem nimekirjas), et vältida
// kordusteateid iga korra, kui admin pargi muid andmeid (nimi, rajad) muudab ja sama nimekirja uuesti saadab.
async function salvestaAsukohaVastutajad(asukohtId, vastutajad, parkNimi) {
  const vanad = await pool.query('SELECT worker_id FROM xseeria_asukoha_vastutajad WHERE asukoht_id=$1', [asukohtId]);
  const vanaSet = new Set(vanad.rows.map(r => String(r.worker_id)));
  await pool.query('DELETE FROM xseeria_asukoha_vastutajad WHERE asukoht_id=$1', [asukohtId]);
  const valitud = Array.isArray(vastutajad) ? vastutajad : [];
  for (const workerId of valitud) {
    await pool.query('INSERT INTO xseeria_asukoha_vastutajad (asukoht_id, worker_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [asukohtId, workerId]);
    if (!vanaSet.has(String(workerId))) {
      saadaTeavitus(workerId, '🎯 Sind määrati pargi vastutajaks', parkNimi ? `Park: ${parkNimi}` : 'X-seeria park', '/xseeria');
    }
  }
}

// Lisa üks park käsitsi valitud rajanumbrite vahemikuga (dropdown 1-150)
router.post('/admin/asukohad', noudaAdmin, async (req, res) => {
  const { event_id, nimi, algus_nr, lopp_nr, viskekohtade_arv, vastutajad } = req.body;
  const algus = parseInt(algus_nr, 10);
  const lopp = parseInt(lopp_nr, 10);
  if (!event_id || !nimi || !algus || !lopp) return res.json({ ok: false, veateade: 'Täida kõik väljad' });
  if (lopp < algus) return res.json({ ok: false, veateade: 'Lõppnumber peab olema ≥ algusnumber' });

  const kattuvused = await leiaKattuvusedEventis(event_id, algus, lopp, null);
  if (kattuvused.length) {
    const nimed = [...new Set(kattuvused.map(k => k.nimi))].join(', ');
    return res.json({ ok: false, veateade: `Rajanumbrid on juba kasutusel (${nimed}): ${kattuvused.map(k=>k.number).join(', ')}` });
  }

  const maxRow = await pool.query('SELECT COALESCE(MAX(jrk_nr),0) AS m FROM xseeria_asukohad WHERE event_id=$1', [event_id]);
  const jrk = maxRow.rows[0].m + 1;
  const korvideArv = lopp - algus + 1;
  const r = await pool.query(
    'INSERT INTO xseeria_asukohad (event_id, nimi, korvide_arv, viskekohtade_arv, jrk_nr) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [event_id, nimi, korvideArv, parseInt(viskekohtade_arv, 10) || 0, jrk]
  );
  const asukohtId = r.rows[0].id;
  let i = 1;
  for (let n = algus; n <= lopp; n++) {
    await pool.query('INSERT INTO xseeria_korvid (asukoht_id, number, jrk_nr) VALUES ($1,$2,$3)', [asukohtId, String(n), i]);
    i++;
  }
  await salvestaAsukohaVastutajad(asukohtId, vastutajad, nimi);
  res.json({ ok: true, asukoht: r.rows[0] });
});

router.put('/admin/asukohad/:id', noudaAdmin, async (req, res) => {
  const { nimi, markused } = req.body;
  await pool.query('UPDATE xseeria_asukohad SET nimi=$1, markused=$2 WHERE id=$3', [nimi, markused || null, req.params.id]);
  res.json({ ok: true });
});

// Muuda pargi nime ja/või rajanumbrite vahemikku (kirjutab üle olemasolevad korvid selle pargi all) + vastutajad
router.put('/admin/asukohad/:id/tapsed', noudaAdmin, async (req, res) => {
  const { nimi, algus_nr, lopp_nr, viskekohtade_arv, vastutajad } = req.body;
  const algus = parseInt(algus_nr, 10);
  const lopp = parseInt(lopp_nr, 10);
  if (!nimi || !algus || !lopp) return res.json({ ok: false, veateade: 'Täida kõik väljad' });
  if (lopp < algus) return res.json({ ok: false, veateade: 'Lõppnumber peab olema ≥ algusnumber' });

  const asukoht = await pool.query('SELECT * FROM xseeria_asukohad WHERE id=$1', [req.params.id]);
  if (!asukoht.rows.length) return res.json({ ok: false, veateade: 'Parki ei leitud' });

  const kattuvused = await leiaKattuvusedEventis(asukoht.rows[0].event_id, algus, lopp, req.params.id);
  if (kattuvused.length) {
    const nimed = [...new Set(kattuvused.map(k => k.nimi))].join(', ');
    return res.json({ ok: false, veateade: `Rajanumbrid on juba kasutusel (${nimed}): ${kattuvused.map(k=>k.number).join(', ')}` });
  }

  const korvideArv = lopp - algus + 1;
  await pool.query('UPDATE xseeria_asukohad SET nimi=$1, korvide_arv=$2, viskekohtade_arv=$3 WHERE id=$4', [nimi, korvideArv, parseInt(viskekohtade_arv, 10) || 0, req.params.id]);
  await pool.query('DELETE FROM xseeria_korvid WHERE asukoht_id=$1', [req.params.id]);
  let i = 1;
  for (let n = algus; n <= lopp; n++) {
    await pool.query('INSERT INTO xseeria_korvid (asukoht_id, number, jrk_nr) VALUES ($1,$2,$3)', [req.params.id, String(n), i]);
    i++;
  }
  await salvestaAsukohaVastutajad(req.params.id, vastutajad, nimi);
  res.json({ ok: true });
});

router.delete('/admin/asukohad/:id', noudaAdmin, async (req, res) => {
  await pool.query('DELETE FROM xseeria_asukohad WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// ---------- ADMIN: töötajate ligipääs (nagu EDGF/Rally Estonia) ----------

router.get('/admin/lubatud', noudaAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT w.id, w.nimi, (xl.worker_id IS NOT NULL) AS lubatud
       FROM workers w
       LEFT JOIN xseeria_lubatud xl ON xl.worker_id = w.id
       WHERE w.aktiivne = true
       ORDER BY w.nimi`
    );
    res.json(r.rows);
  } catch (err) {
    res.status(500).json({ ok: false });
  }
});

router.post('/admin/lubatud/:workerId', noudaAdmin, async (req, res) => {
  const { lubatud } = req.body;
  try {
    if (lubatud) {
      await pool.query('INSERT INTO xseeria_lubatud (worker_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.params.workerId]);
    } else {
      await pool.query('DELETE FROM xseeria_lubatud WHERE worker_id=$1', [req.params.workerId]);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false });
  }
});

// ---------- ADMIN: organisatoorne pool — ülesanded (checklist) ----------
// Admin näeb ja haldab kõiki. Vastutajale määratud töötaja näeb SEDA ÜLESANNET ka ise (vt allpool worker-otspunkte)
// ja saab selle ise valmis märkida — teised (ilma vastutajata või teisele määratud) ülesanded jäävad talle nähtamatuks.

router.get('/admin/events/:eventId/ulesanded', noudaAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT u.*, w.nimi AS vastutaja_nimi
       FROM xseeria_ulesanded u
       LEFT JOIN workers w ON w.id = u.vastutaja_id
       WHERE u.event_id = $1
       ORDER BY u.tehtud ASC, u.tahtaeg ASC NULLS LAST, u.loodud ASC`,
      [req.params.eventId]
    );
    res.json({ ok: true, ulesanded: r.rows });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.post('/admin/events/:eventId/ulesanded', noudaAdmin, async (req, res) => {
  const { tekst, kategooria, tahtaeg, vastutaja_id } = req.body;
  if (!tekst || !tekst.trim()) return res.json({ ok: false, veateade: 'Kirjuta ülesande tekst' });
  try {
    const r = await pool.query(
      `INSERT INTO xseeria_ulesanded (event_id, tekst, kategooria, tahtaeg, vastutaja_id)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [req.params.eventId, tekst.trim(), kategooria || null, tahtaeg || null, vastutaja_id || null]
    );
    if (vastutaja_id) {
      const ev = await pool.query('SELECT nimi FROM xseeria_events WHERE id=$1', [req.params.eventId]);
      const eventNimi = ev.rows[0] ? ev.rows[0].nimi : 'X-seeria';
      saadaTeavitus(vastutaja_id, '📋 Uus ülesanne', `${eventNimi}: ${tekst.trim()}`, '/xseeria');
    }
    res.json({ ok: true, ulesanne: r.rows[0] });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.put('/admin/ulesanded/:id', noudaAdmin, async (req, res) => {
  const { tekst, kategooria, tahtaeg, vastutaja_id } = req.body;
  if (!tekst || !tekst.trim()) return res.json({ ok: false, veateade: 'Kirjuta ülesande tekst' });
  try {
    const vana = await pool.query('SELECT vastutaja_id, event_id FROM xseeria_ulesanded WHERE id=$1', [req.params.id]);
    await pool.query(
      `UPDATE xseeria_ulesanded SET tekst=$1, kategooria=$2, tahtaeg=$3, vastutaja_id=$4 WHERE id=$5`,
      [tekst.trim(), kategooria || null, tahtaeg || null, vastutaja_id || null, req.params.id]
    );
    // Teavita ainult siis, kui vastutaja on UUS/muutunud — mitte iga tavalise teksti-muudatuse peale.
    if (vastutaja_id && vana.rows.length && String(vana.rows[0].vastutaja_id) !== String(vastutaja_id)) {
      const ev = await pool.query('SELECT nimi FROM xseeria_events WHERE id=$1', [vana.rows[0].event_id]);
      const eventNimi = ev.rows[0] ? ev.rows[0].nimi : 'X-seeria';
      saadaTeavitus(vastutaja_id, '📋 Sulle määrati ülesanne', `${eventNimi}: ${tekst.trim()}`, '/xseeria');
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.post('/admin/ulesanded/:id/toggle', noudaAdmin, async (req, res) => {
  try {
    const praegu = await pool.query('SELECT tehtud FROM xseeria_ulesanded WHERE id=$1', [req.params.id]);
    if (!praegu.rows.length) return res.json({ ok: false, veateade: 'Ülesannet ei leitud' });
    const uusTehtud = !praegu.rows[0].tehtud;
    await pool.query(
      'UPDATE xseeria_ulesanded SET tehtud=$1, tehtud_kell=$2 WHERE id=$3',
      [uusTehtud, uusTehtud ? new Date() : null, req.params.id]
    );
    res.json({ ok: true, tehtud: uusTehtud });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/admin/ulesanded/:id', noudaAdmin, async (req, res) => {
  await pool.query('DELETE FROM xseeria_ulesanded WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// Töötaja näeb ainult neid ülesandeid, kus TEMA on vastutaja (ülesanded ilma vastutajata või
// mõne teise vastutajaga jäävad talle nähtamatuks — need on adminni enda organisatoorne pool).
router.get('/event/:eventId/ulesanded', noudaLubatud, async (req, res) => {
  try {
    const workerId = req.session.workerId || null;
    const r = await pool.query(
      `SELECT u.*, w.nimi AS vastutaja_nimi
       FROM xseeria_ulesanded u
       LEFT JOIN workers w ON w.id = u.vastutaja_id
       WHERE u.event_id = $1
       ORDER BY u.tehtud ASC, u.tahtaeg ASC NULLS LAST, u.loodud ASC`,
      [req.params.eventId]
    );
    const ulesanded = workerId
      ? r.rows.filter(u => String(u.vastutaja_id) === String(workerId))
      : r.rows;
    res.json({ ok: true, ulesanded });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Töötaja saab ise oma ülesande valmis/pooleli märkida — ainult SIIS, kui tema on selle vastutaja.
router.post('/event/:eventId/ulesanded/:id/toggle', noudaLubatud, async (req, res) => {
  try {
    const praegu = await pool.query('SELECT tehtud, vastutaja_id FROM xseeria_ulesanded WHERE id=$1', [req.params.id]);
    if (!praegu.rows.length) return res.json({ ok: false, veateade: 'Ülesannet ei leitud' });
    if (!req.session.isAdmin && String(praegu.rows[0].vastutaja_id) !== String(req.session.workerId)) {
      return res.status(403).json({ ok: false, veateade: 'See ülesanne pole sulle määratud' });
    }
    const uusTehtud = !praegu.rows[0].tehtud;
    await pool.query(
      'UPDATE xseeria_ulesanded SET tehtud=$1, tehtud_kell=$2 WHERE id=$3',
      [uusTehtud, uusTehtud ? new Date() : null, req.params.id]
    );
    res.json({ ok: true, tehtud: uusTehtud });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ---------- ADMIN (VÕI moodulipõhine "xseeria_sponsorid" õigus): sponsorid ----------
// Sponsorid on ÜKS ühine nimekiri (mitte võistluse külge seotud) — kuna sponsorid ei kao, vaid lisanduvad
// etapp-etapilt, kandub iga sponsor automaatselt kõigi (ka juba loodud ja tulevaste) võistluste alla.
// Pickup/tagastuse staatus ja kuupäevad on aga võistluse-põhised (xseeria_event_sponsorid).

router.get('/admin/sponsorid', noudaOigus('xseeria_sponsorid', 'vaata'), async (req, res) => {
  const r = await pool.query('SELECT * FROM xseeria_sponsorid ORDER BY nimi');
  res.json({ ok: true, sponsorid: r.rows });
});

router.post('/admin/sponsorid', noudaOigus('xseeria_sponsorid', 'muuda'), async (req, res) => {
  const { nimi, kontakt, tooted, markused } = req.body;
  if (!nimi || !nimi.trim()) return res.json({ ok: false, veateade: 'Sponsori nimi on kohustuslik' });
  const r = await pool.query(
    'INSERT INTO xseeria_sponsorid (nimi, kontakt, tooted, markused) VALUES ($1,$2,$3,$4) RETURNING *',
    [nimi.trim(), kontakt || null, tooted || null, markused || null]
  );
  res.json({ ok: true, sponsor: r.rows[0] });
});

router.put('/admin/sponsorid/:id', noudaOigus('xseeria_sponsorid', 'muuda'), async (req, res) => {
  const { nimi, kontakt, tooted, markused } = req.body;
  if (!nimi || !nimi.trim()) return res.json({ ok: false, veateade: 'Sponsori nimi on kohustuslik' });
  await pool.query(
    'UPDATE xseeria_sponsorid SET nimi=$1, kontakt=$2, tooted=$3, markused=$4 WHERE id=$5',
    [nimi.trim(), kontakt || null, tooted || null, markused || null, req.params.id]
  );
  res.json({ ok: true });
});

router.delete('/admin/sponsorid/:id', noudaOigus('xseeria_sponsorid', 'muuda'), async (req, res) => {
  await pool.query('DELETE FROM xseeria_sponsorid WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// Kõik sponsorid + selle KONKREETSE võistluse pickup/tagastuse staatus (LEFT JOIN — sponsor võib olla
// veel märkimata selle võistluse jaoks, siis staatuseväljad tulevad NULL/vaikeväärtustena)
router.get('/admin/events/:eventId/sponsorid', noudaOigus('xseeria_sponsorid', 'vaata'), async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT s.id AS sponsor_id, s.nimi, s.kontakt, s.tooted,
         es.id AS staatuse_id, COALESCE(es.staatus, 'ootel') AS staatus,
         es.jargi_kp, es.tagastatud_kp, es.markused, es.vastutaja_id, w.nimi AS vastutaja_nimi
       FROM xseeria_sponsorid s
       LEFT JOIN xseeria_event_sponsorid es ON es.sponsor_id = s.id AND es.event_id = $1
       LEFT JOIN workers w ON w.id = es.vastutaja_id
       ORDER BY s.nimi`,
      [req.params.eventId]
    );
    res.json({ ok: true, sponsorid: r.rows });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Uuenda/loo selle võistluse+sponsori staatuse rida (upsert) — admin saab muuta kõike, sh vastutajat ja kommentaari
router.put('/admin/events/:eventId/sponsorid/:sponsorId', noudaOigus('xseeria_sponsorid', 'muuda'), async (req, res) => {
  const { staatus, jargi_kp, tagastatud_kp, markused, vastutaja_id } = req.body;
  try {
    const vana = await pool.query(
      'SELECT vastutaja_id FROM xseeria_event_sponsorid WHERE event_id=$1 AND sponsor_id=$2',
      [req.params.eventId, req.params.sponsorId]
    );
    await pool.query(
      `INSERT INTO xseeria_event_sponsorid (event_id, sponsor_id, staatus, jargi_kp, tagastatud_kp, markused, vastutaja_id, uuendatud)
       VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
       ON CONFLICT (event_id, sponsor_id) DO UPDATE SET
         staatus=EXCLUDED.staatus, jargi_kp=EXCLUDED.jargi_kp, tagastatud_kp=EXCLUDED.tagastatud_kp,
         markused=EXCLUDED.markused, vastutaja_id=EXCLUDED.vastutaja_id, uuendatud=NOW()`,
      [req.params.eventId, req.params.sponsorId, staatus || 'ootel', jargi_kp || null, tagastatud_kp || null, markused || null, vastutaja_id || null]
    );
    const oliUus = !vana.rows.length || String(vana.rows[0].vastutaja_id) !== String(vastutaja_id);
    if (vastutaja_id && oliUus) {
      const [ev, sp] = await Promise.all([
        pool.query('SELECT nimi FROM xseeria_events WHERE id=$1', [req.params.eventId]),
        pool.query('SELECT nimi FROM xseeria_sponsorid WHERE id=$1', [req.params.sponsorId])
      ]);
      const eventNimi = ev.rows[0] ? ev.rows[0].nimi : 'X-seeria';
      const sponsorNimi = sp.rows[0] ? sp.rows[0].nimi : 'Sponsor';
      saadaTeavitus(vastutaja_id, '🤝 Sind määrati sponsori vastutajaks', `${eventNimi}: ${sponsorNimi}`, '/xseeria');
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ---------- WORKER: sponsori "käsklus" (nimi, vastutaja, kommentaar) + kiire staatuse muutmine ----------
// Töötajale näidatakse ainult neid sponsoreid, kelle vastutajaks admin on TEMA määranud — mitte kogu nimekirja.
// (Admin ise, kui peaks seda otspunkti kasutama, näeb ikka kõiki — tema jaoks pole vastutaja-filtrit vaja.)

router.get('/event/:eventId/sponsorid', noudaLubatud, async (req, res) => {
  try {
    const workerId = req.session.workerId || null;
    const r = await pool.query(
      `SELECT s.id AS sponsor_id, s.nimi, s.kontakt, s.tooted,
         COALESCE(es.staatus, 'ootel') AS staatus, es.jargi_kp, es.tagastatud_kp, es.markused,
         w.nimi AS vastutaja_nimi
       FROM xseeria_sponsorid s
       LEFT JOIN xseeria_event_sponsorid es ON es.sponsor_id = s.id AND es.event_id = $1
       LEFT JOIN workers w ON w.id = es.vastutaja_id
       WHERE $2::int IS NULL OR es.vastutaja_id = $2
       ORDER BY s.nimi`,
      [req.params.eventId, workerId]
    );
    res.json({ ok: true, sponsorid: r.rows });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Töötaja saab kiirelt märkida staatuse (ootel/käes/tagastatud) — ei puuduta vastutajat ega kommentaari,
// neid haldab ainult admin. Kuupäev täidetakse automaatselt, kui seda pole veel varem pandud.
// Ainult SELLE sponsori vastutajaks määratud töötaja tohib staatust muuta (admin tohib alati).
router.post('/event/:eventId/sponsorid/:sponsorId/staatus', noudaLubatud, async (req, res) => {
  const { staatus } = req.body;
  if (!['ootel', 'kaes', 'tagastatud'].includes(staatus)) {
    return res.json({ ok: false, veateade: 'Vigane staatus' });
  }
  try {
    const olemasolev = await pool.query(
      'SELECT jargi_kp, tagastatud_kp, vastutaja_id FROM xseeria_event_sponsorid WHERE event_id=$1 AND sponsor_id=$2',
      [req.params.eventId, req.params.sponsorId]
    );
    if (!req.session.isAdmin) {
      const vastutajaId = olemasolev.rows[0]?.vastutaja_id ?? null;
      // String() võrdlus, mitte ===, sest workerId võib tulla sessioonist stringina, aga DB-st numbrina —
      // range võrdlus jätaks siis igal juhul vahele, isegi kui tegelikult sama töötaja.
      if (String(vastutajaId) !== String(req.session.workerId)) {
        return res.status(403).json({ ok: false, veateade: 'See sponsor pole sulle määratud' });
      }
    }
    let jargi_kp = olemasolev.rows[0]?.jargi_kp || null;
    let tagastatud_kp = olemasolev.rows[0]?.tagastatud_kp || null;
    const tana = new Date().toISOString().slice(0, 10);
    if (staatus === 'kaes' && !jargi_kp) jargi_kp = tana;
    if (staatus === 'tagastatud' && !tagastatud_kp) tagastatud_kp = tana;
    await pool.query(
      `INSERT INTO xseeria_event_sponsorid (event_id, sponsor_id, staatus, jargi_kp, tagastatud_kp, uuendatud)
       VALUES ($1,$2,$3,$4,$5,NOW())
       ON CONFLICT (event_id, sponsor_id) DO UPDATE SET
         staatus=EXCLUDED.staatus, jargi_kp=EXCLUDED.jargi_kp, tagastatud_kp=EXCLUDED.tagastatud_kp, uuendatud=NOW()`,
      [req.params.eventId, req.params.sponsorId, staatus, jargi_kp, tagastatud_kp]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ---------- TEGEVUSED: logistika (korvide pealelaadimine, bussi toomine, tankimine jne) ----------
// Kuupäev + kellaaeg + mitu inimest korraga. Ilma valmis/pooleli märkimiseta — puhas ajakava.
// Kombineerib tegevused + neile määratud inimesed ilma json_agg/ANY() kasutamata (lihtsam, kindlam SQL).

async function laadiTegevusedJaInimesed(eventId) {
  const tegevused = await pool.query(
    'SELECT id, tegevus, kuupaev, kellaaeg FROM xseeria_tegevused WHERE event_id=$1 ORDER BY kuupaev, kellaaeg, id',
    [eventId]
  );
  const inimesed = await pool.query(
    `SELECT ti.tegevus_id, w.id AS worker_id, w.nimi
     FROM xseeria_tegevuse_inimesed ti
     JOIN workers w ON w.id = ti.worker_id
     JOIN xseeria_tegevused t ON t.id = ti.tegevus_id
     WHERE t.event_id = $1`,
    [eventId]
  );
  const map = {};
  inimesed.rows.forEach(r => {
    (map[r.tegevus_id] = map[r.tegevus_id] || []).push({ id: r.worker_id, nimi: r.nimi });
  });
  return tegevused.rows.map(t => ({ ...t, inimesed: map[t.id] || [] }));
}

router.get('/admin/events/:eventId/tegevused', noudaOigus('xseeria_tegevused', 'vaata'), async (req, res) => {
  try {
    const tegevused = await laadiTegevusedJaInimesed(req.params.eventId);
    res.json({ ok: true, tegevused });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.post('/admin/events/:eventId/tegevused', noudaOigus('xseeria_tegevused', 'muuda'), async (req, res) => {
  const { tegevus, kuupaev, kellaaeg, inimesed } = req.body;
  if (!tegevus || !tegevus.trim()) return res.json({ ok: false, veateade: 'Tegevuse nimetus on kohustuslik' });
  try {
    const r = await pool.query(
      'INSERT INTO xseeria_tegevused (event_id, tegevus, kuupaev, kellaaeg) VALUES ($1,$2,$3,$4) RETURNING id',
      [req.params.eventId, tegevus.trim(), kuupaev || null, kellaaeg || null]
    );
    const tegevusId = r.rows[0].id;
    const valitud = Array.isArray(inimesed) ? inimesed : [];
    for (const workerId of valitud) {
      await pool.query('INSERT INTO xseeria_tegevuse_inimesed (tegevus_id, worker_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [tegevusId, workerId]);
      saadaTeavitus(workerId, '🚚 Sind määrati tegevusele', tegevus.trim(), '/xseeria');
    }
    res.json({ ok: true, id: tegevusId });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.put('/admin/tegevused/:id', noudaOigus('xseeria_tegevused', 'muuda'), async (req, res) => {
  const { tegevus, kuupaev, kellaaeg, inimesed } = req.body;
  if (!tegevus || !tegevus.trim()) return res.json({ ok: false, veateade: 'Tegevuse nimetus on kohustuslik' });
  try {
    await pool.query(
      'UPDATE xseeria_tegevused SET tegevus=$1, kuupaev=$2, kellaaeg=$3 WHERE id=$4',
      [tegevus.trim(), kuupaev || null, kellaaeg || null, req.params.id]
    );
    // Teavitame ainult UUTELE inimestele (kes polnud varem sellel tegevusel), mitte kogu nimekirjale iga muudatuse peale.
    const vanad = await pool.query('SELECT worker_id FROM xseeria_tegevuse_inimesed WHERE tegevus_id=$1', [req.params.id]);
    const vanaSet = new Set(vanad.rows.map(r => String(r.worker_id)));
    await pool.query('DELETE FROM xseeria_tegevuse_inimesed WHERE tegevus_id=$1', [req.params.id]);
    const valitud = Array.isArray(inimesed) ? inimesed : [];
    for (const workerId of valitud) {
      await pool.query('INSERT INTO xseeria_tegevuse_inimesed (tegevus_id, worker_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.params.id, workerId]);
      if (!vanaSet.has(String(workerId))) {
        saadaTeavitus(workerId, '🚚 Sind määrati tegevusele', tegevus.trim(), '/xseeria');
      }
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/admin/tegevused/:id', noudaOigus('xseeria_tegevused', 'muuda'), async (req, res) => {
  await pool.query('DELETE FROM xseeria_tegevused WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// Töötaja näeb ainult neid tegevusi, kuhu ta ise on määratud (võib olla ka mitu inimest samal tegevusel —
// siis näidatakse ka kaastöötajate nimesid, et oleks selge, kellega koos see tegevus tehakse).
router.get('/event/:eventId/tegevused', noudaLubatud, async (req, res) => {
  try {
    const workerId = req.session.workerId || null;
    const koik = await laadiTegevusedJaInimesed(req.params.eventId);
    // String() võrdlus, sest workerId võib sessioonis olla string, samal ajal kui DB-st tuleb worker_id numbrina —
    // range === võrdlus (p.id === workerId) jätaks siis KÕIK tegevused vahele, isegi õigesti määratutel.
    const tegevused = workerId
      ? koik.filter(t => t.inimesed.some(p => String(p.id) === String(workerId)))
      : koik;
    res.json({ ok: true, tegevused });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ---------- WORKER: MINU KULUD (isiklikud kulud selle konkreetse võistluse kohta — kütus, toit, tööriistad jne) ----------
// Sama põhimõte, mis Rally Estonia / EDGF "Minu kulud", aga siia lisandub event_id, kuna X-seerias
// on mitu eraldi võistlust ja iga võistluse kulud tahetakse eraldi hoida.
//
// MAKSTUD: kui admin paneb kulureale "Makstud" linnukese (vt /admin/omakulud/:id/makstud allpool),
// näeb töötaja seda kohe oma X-seeria vaates ("✅ Tasutud"). Makstud kulu on lukus — töötaja ei saa
// seda enam muuta ega kustutada, sest siis muutuks tagantjärele summa, mis on juba välja makstud.
// Admin saab sellist kirjet endiselt parandada (nt kui linnuke sai kogemata pandud).

router.get('/event/:eventId/minu-kulud', noudaLubatud, async (req, res) => {
  try {
    const workerId = req.session.workerId || null;
    if (!workerId) return res.json({ ok: true, kulud: [] });
    const r = await pool.query(
      `SELECT *, COALESCE(makstud, false) AS makstud
       FROM xseeria_omakulud
       WHERE event_id=$1 AND worker_id=$2
       ORDER BY COALESCE(makstud, false) ASC, kuupaev DESC`,
      [req.params.eventId, workerId]
    );
    res.json({ ok: true, kulud: r.rows });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.post('/event/:eventId/minu-kulud', noudaLubatud, upload.single('foto'), async (req, res) => {
  const { kuupaev, summa, selgitus } = req.body;
  if (!req.session.workerId) return res.json({ ok: false, veateade: 'Ainult töötaja saab kulu lisada' });
  if (!kuupaev || !summa || !selgitus) return res.json({ ok: false, veateade: 'Täida kõik väljad' });
  const s = parseFloat(summa);
  if (isNaN(s) || s <= 0) return res.json({ ok: false, veateade: 'Summa peab olema positiivne arv' });
  try {
    if (await onKuuSuletud(kuupaev)) return res.json({ ok: false, veateade: SULETUD_TEADE });
    let foto_url = null, foto_public_id = null;
    if (req.file) {
      const result = await new Promise((resolve, reject) => {
        const stream = getCloudinary().uploader.upload_stream(
          { folder: 'royal-paigaldus/xseeria-kulud', resource_type: 'image', quality: 'auto' },
          (err, result) => err ? reject(err) : resolve(result)
        );
        stream.end(req.file.buffer);
      });
      foto_url = result.secure_url;
      foto_public_id = result.public_id;
    }
    const r = await pool.query(
      `INSERT INTO xseeria_omakulud (event_id, worker_id, kuupaev, summa, selgitus, foto_url, foto_public_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [req.params.eventId, req.session.workerId, kuupaev, s, selgitus, foto_url, foto_public_id]
    );
    res.json({ ok: true, id: r.rows[0].id });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.post('/minu-kulud/:id/uuenda', noudaLubatud, upload.single('foto'), async (req, res) => {
  const { kuupaev, summa, selgitus } = req.body;
  if (!kuupaev || !summa || !selgitus) return res.json({ ok: false, veateade: 'Täida kõik väljad' });
  const s = parseFloat(summa);
  if (isNaN(s) || s <= 0) return res.json({ ok: false, veateade: 'Summa peab olema positiivne arv' });
  try {
    const omanikTingimus = req.session.isAdmin ? '' : ' AND worker_id=$2';
    const params = req.session.isAdmin ? [req.params.id] : [req.params.id, req.session.workerId];
    const vana = await pool.query(`SELECT * FROM xseeria_omakulud WHERE id=$1${omanikTingimus}`, params);
    if (!vana.rows.length) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
    // Juba tasutud kulu on töötaja jaoks lukus — vastasel juhul muutuks tagantjärele summa,
    // mille admin on juba välja maksnud. Admin saab vajadusel ikka parandada.
    if (!req.session.isAdmin && vana.rows[0].makstud) {
      return res.json({ ok: false, veateade: 'See kulu on juba tasutud — muutmiseks võta ühendust adminiga' });
    }
    // Suletud kuu: töötaja ei saa muuta selle kuu kulu ega tõsta kulu suletud kuusse (admin saab)
    if (!req.session.isAdmin && (await onKuuSuletud(vana.rows[0].kuupaev) || await onKuuSuletud(kuupaev))) return res.json({ ok: false, veateade: SULETUD_TEADE });
    let foto_url = vana.rows[0].foto_url;
    let foto_public_id = vana.rows[0].foto_public_id;
    if (req.file) {
      if (foto_public_id) {
        try { await getCloudinary().uploader.destroy(foto_public_id); } catch(e) {}
      }
      const result = await new Promise((resolve, reject) => {
        const stream = getCloudinary().uploader.upload_stream(
          { folder: 'royal-paigaldus/xseeria-kulud', resource_type: 'image', quality: 'auto' },
          (err, result) => err ? reject(err) : resolve(result)
        );
        stream.end(req.file.buffer);
      });
      foto_url = result.secure_url;
      foto_public_id = result.public_id;
    }
    await pool.query(
      'UPDATE xseeria_omakulud SET kuupaev=$1, summa=$2, selgitus=$3, foto_url=$4, foto_public_id=$5 WHERE id=$6',
      [kuupaev, s, selgitus, foto_url, foto_public_id, req.params.id]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/minu-kulud/:id', noudaLubatud, async (req, res) => {
  try {
    const omanikTingimus = req.session.isAdmin ? '' : ' AND worker_id=$2';
    const params = req.session.isAdmin ? [req.params.id] : [req.params.id, req.session.workerId];
    const kulu = await pool.query(`SELECT * FROM xseeria_omakulud WHERE id=$1${omanikTingimus}`, params);
    if (!kulu.rows.length) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
    if (!req.session.isAdmin && kulu.rows[0].makstud) {
      return res.json({ ok: false, veateade: 'See kulu on juba tasutud — kustutamiseks võta ühendust adminiga' });
    }
    if (!req.session.isAdmin && await onKuuSuletud(kulu.rows[0].kuupaev)) return res.json({ ok: false, veateade: SULETUD_TEADE });
    if (kulu.rows[0].foto_public_id) {
      try { await getCloudinary().uploader.destroy(kulu.rows[0].foto_public_id); } catch(e) {}
    }
    await pool.query('DELETE FROM xseeria_omakulud WHERE id=$1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// ---------- ADMIN: KULUDE RAPORT (toode, kogus, hind) ----------
// Ainult adminnile — päris kulude ülevaade selle võistluse kohta, et pärast üritust näha, mis maksma läks.

router.get('/admin/events/:eventId/kulud', noudaAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      'SELECT id, toode, kogus, hind, makstud FROM xseeria_kulud WHERE event_id=$1 ORDER BY loodud',
      [req.params.eventId]
    );
    const kulud = r.rows.map(k => ({ ...k, kokku: Number(k.kogus) * Number(k.hind) }));
    const kokkuSumma = kulud.reduce((sum, k) => sum + k.kokku, 0);
    const kokkuMakstud = kulud.filter(k => k.makstud).reduce((sum, k) => sum + k.kokku, 0);
    res.json({ ok: true, kulud, kokkuSumma, kokkuMakstud, kokkuMaksmata: kokkuSumma - kokkuMakstud });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.post('/admin/events/:eventId/kulud', noudaAdmin, async (req, res) => {
  const { toode, kogus, hind, makstud } = req.body;
  if (!toode || !toode.trim()) return res.json({ ok: false, veateade: 'Toote nimi on kohustuslik' });
  try {
    const r = await pool.query(
      'INSERT INTO xseeria_kulud (event_id, toode, kogus, hind, makstud) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [req.params.eventId, toode.trim(), kogus || 1, hind || 0, !!makstud]
    );
    res.json({ ok: true, id: r.rows[0].id });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.put('/admin/kulud/:id', noudaAdmin, async (req, res) => {
  const { toode, kogus, hind, makstud } = req.body;
  if (!toode || !toode.trim()) return res.json({ ok: false, veateade: 'Toote nimi on kohustuslik' });
  try {
    await pool.query(
      'UPDATE xseeria_kulud SET toode=$1, kogus=$2, hind=$3, makstud=$4 WHERE id=$5',
      [toode.trim(), kogus || 1, hind || 0, !!makstud, req.params.id]
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Kiire "Makstud" linnukese lülitamine tabelis, ilma et peaks kogu rida uuesti täitma/salvestama.
router.put('/admin/kulud/:id/makstud', noudaAdmin, async (req, res) => {
  const { makstud } = req.body;
  try {
    await pool.query('UPDATE xseeria_kulud SET makstud=$1 WHERE id=$2', [!!makstud, req.params.id]);
    res.json({ ok: true, makstud: !!makstud });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

router.delete('/admin/kulud/:id', noudaAdmin, async (req, res) => {
  await pool.query('DELETE FROM xseeria_kulud WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// Admin: ülevaade KÕIGI töötajate isiklikest "Minu kulud" kirjetest selle võistluse kohta
router.get('/admin/events/:eventId/minu-kulud', noudaAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT ok.*, COALESCE(ok.makstud, false) AS makstud, w.nimi AS worker_nimi
       FROM xseeria_omakulud ok
       JOIN workers w ON w.id = ok.worker_id
       WHERE ok.event_id=$1
       ORDER BY ok.kuupaev DESC`,
      [req.params.eventId]
    );
    res.json({ ok: true, kulud: r.rows });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

// Admin: märgi töötaja isiklik kulu (Minu kulud) talle tagasi makstuks/mittemakstuks.
// Linnuke on kohe nähtav ka töötajale endale X-seeria moodulis ("✅ Tasutud").
router.put('/admin/omakulud/:id/makstud', noudaAdmin, async (req, res) => {
  const { makstud } = req.body;
  try {
    const r = await pool.query(
      'UPDATE xseeria_omakulud SET makstud=$1 WHERE id=$2 RETURNING id',
      [!!makstud, req.params.id]
    );
    if (!r.rowCount) return res.json({ ok: false, veateade: 'Kirjet ei leitud' });
    res.json({ ok: true, makstud: !!makstud });
  } catch (err) {
    res.status(500).json({ ok: false, veateade: err.message });
  }
});

module.exports = router;
