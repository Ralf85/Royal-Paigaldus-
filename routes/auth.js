const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { kliendiIp, alustaKatse, margiVale, margiOige, lukuTeade, valeTeade, turvalineVordlus } = require('../loginkaitse');

router.post('/login', async (req, res) => {
  const { pin } = req.body;
  try {
    if (typeof pin !== 'string' || !pin.trim()) return res.json({ ok: false, veateade: 'Sisesta PIN-kood' });
    const lukus = await alustaKatse(req, 'tootaja');
    if (lukus) return res.json({ ok: false, veateade: lukuTeade(lukus), lukus: true });
    const result = await pool.query(
      'SELECT * FROM workers WHERE pin = $1 AND aktiivne = true', [pin]
    );
    if (result.rows.length === 0) {
      const alles = await margiVale(req, 'tootaja');
      return res.json({ ok: false, veateade: valeTeade('Vale PIN-kood', alles) });
    }
    await margiOige(req, 'tootaja');
    const worker = result.rows[0];
    const token = await req.saveSession({ workerId: worker.id, workerNimi: worker.nimi });
    await pool.query(
      `INSERT INTO audit_log (worker_id, tegevus, details, ip_aadress) VALUES ($1, $2, $3, $4)`,
      [worker.id, 'SISSELOGIMINE', JSON.stringify({ nimi: worker.nimi }), req.ip]
    );
    res.json({ ok: true, nimi: worker.nimi, token });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, veateade: 'Serveri viga' });
  }
});

router.post('/admin-login', async (req, res) => {
  const { pin } = req.body;
  try {
    const lukus = await alustaKatse(req, 'admin');
    if (lukus) return res.json({ ok: false, veateade: lukuTeade(lukus), lukus: true });
    // NB: kui ADMIN_PIN keskkonnamuutuja puudub, ei tohi keegi sisse saada (varem pääses tühja PIN-iga).
    if (turvalineVordlus(pin, process.env.ADMIN_PIN)) {
      await margiOige(req, 'admin');
      const token = await req.saveSession({ isAdmin: true });
      return res.json({ ok: true, token });
    }
    const alles = await margiVale(req, 'admin');
    console.warn(`⚠️ Vale admin PIN (IP ${kliendiIp(req)})`);
    res.json({ ok: false, veateade: valeTeade('Vale admin PIN', alles) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, veateade: 'Serveri viga' });
  }
});

router.post('/graafik-admin-login', async (req, res) => {
  const { pin } = req.body;
  try {
    if (typeof pin !== 'string' || !pin.trim()) return res.json({ ok: false, veateade: 'Sisesta PIN-kood' });
    const lukus = await alustaKatse(req, 'graafik');
    if (lukus) return res.json({ ok: false, veateade: lukuTeade(lukus), lukus: true });
    const r = await pool.query(
      'SELECT * FROM graafik_adminid WHERE pin = $1 AND aktiivne = true', [pin]
    );
    if (r.rows.length === 0) {
      const alles = await margiVale(req, 'graafik');
      return res.json({ ok: false, veateade: valeTeade('Vale PIN-kood', alles) });
    }
    await margiOige(req, 'graafik');
    const ga = r.rows[0];
    const token = await req.saveSession({ isGraafikAdmin: true, graafikAdminNimi: ga.nimi });
    res.json({ ok: true, nimi: ga.nimi, token });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, veateade: 'Serveri viga' });
  }
});

router.post('/logout', async (req, res) => {
  const token = req.sessionToken;
  try {
    if (token) {
      // Ei tea, mis liiki sessioon see on — kustutame kõigist kolmest tabelist,
      // token leidub ainult ühes, teistes ei toimu midagi.
      await pool.query('DELETE FROM admin_sessions WHERE token=$1', [token]);
      await pool.query('DELETE FROM worker_sessions WHERE token=$1', [token]);
      await pool.query('DELETE FROM graafik_admin_sessions WHERE token=$1', [token]);
    }
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, veateade: 'Serveri viga' });
  }
});

// Lõpeta admini sisselogimine KÕIGIS seadmetes (nt kaotatud telefon või võõrasse seadmesse unustatud admin).
// Töötajate ja pereliikmete sisselogimised jäävad alles; „Vaheta roll“ ajutised (kuni 12 h) vaated lõpevad samuti.
router.post('/admin-koik-valja', async (req, res) => {
  if (!req.session || !req.session.isAdmin) return res.status(403).json({ ok: false, veateade: 'Ainult admin' });
  try {
    const r = await pool.query('DELETE FROM admin_sessions');
    await pool.query(`DELETE FROM worker_sessions WHERE loodud < NOW() - INTERVAL '179 days'`);
    await pool.query(`INSERT INTO audit_log (worker_id, tegevus, details, ip_aadress) VALUES (NULL, $1, $2, $3)`,
      ['ADMIN_KOIK_VALJA', JSON.stringify({ seansse: r.rowCount }), req.ip]).catch(() => {});
    res.json({ ok: true, seansse: r.rowCount });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, veateade: 'Serveri viga' });
  }
});

// ── AVAKUVA VÕTI (telefoni avakuva ikoon ilma PIN-ita) ──
// Sisse loginud töötaja/pereliige saab mooduli avakuvale lisamisel isikliku võtme, mis läheb ikooni aadressi.
// iPhone'i avakuva äpil on Safarist eraldi mälu — esimesel avamisel vahetatakse võti sessiooniks (POST /avakuva-sisene).
// Admini kontole võtit ei anta. Rollivahetuse (12 h) sessioonist ka mitte — see ei tohi muutuda püsivaks sisselogimiseks.
const crypto = require('crypto');
const rasi = v => crypto.createHash('sha256').update(String(v)).digest('hex');
router.post('/avakuva-voti', async (req, res) => {
  try {
    if (!req.session.workerId) return res.status(401).json({ ok: false, veateade: 'Logi sisse' });
    const s = await pool.query(`SELECT loodud > NOW() - INTERVAL '178 days' AS pikk FROM worker_sessions WHERE token=$1`, [req.sessionToken]);
    if (!s.rows.length || !s.rows[0].pikk) return res.json({ ok: false, veateade: 'Lühiajaline sisselogimine (nt rollivahetus) — avakuva võtit ei looda' });
    const moodul = String((req.body || {}).moodul || '').replace(/[^a-z]/g, '').slice(0, 20);
    const voti = crypto.randomBytes(20).toString('hex');
    await pool.query('INSERT INTO avakuva_votmed (worker_id, rasi, moodul) VALUES ($1,$2,$3)', [req.session.workerId, rasi(voti), moodul]);
    // kuni 30 võtit konto kohta (vanemad kustuvad)
    await pool.query(`DELETE FROM avakuva_votmed WHERE worker_id=$1 AND id NOT IN (SELECT id FROM avakuva_votmed WHERE worker_id=$1 ORDER BY id DESC LIMIT 30)`, [req.session.workerId]);
    res.json({ ok: true, voti });
  } catch (err) { console.error(err); res.status(500).json({ ok: false, veateade: 'Serveri viga' }); }
});
router.post('/avakuva-sisene', async (req, res) => {
  try {
    const voti = String((req.body || {}).voti || '');
    if (!/^[a-f0-9]{40}$/.test(voti)) return res.json({ ok: false });
    const lukus = await alustaKatse(req, 'avakuva');
    if (lukus) return res.json({ ok: false, lukus: true });
    const r = await pool.query(`SELECT v.id, w.id AS worker_id, w.nimi FROM avakuva_votmed v JOIN workers w ON w.id=v.worker_id
      WHERE v.rasi=$1 AND w.aktiivne=true AND COALESCE(w.arhiveeritud,false)=false`, [rasi(voti)]);
    if (!r.rows.length) { await margiVale(req, 'avakuva'); return res.json({ ok: false }); }
    await margiOige(req, 'avakuva');
    const w = r.rows[0];
    const token = await req.saveSession({ workerId: w.worker_id, workerNimi: w.nimi });
    await pool.query('UPDATE avakuva_votmed SET kasutatud=NOW() WHERE id=$1', [w.id]);
    res.json({ ok: true, token });
  } catch (err) { console.error(err); res.status(500).json({ ok: false }); }
});

router.get('/sessioon', (req, res) => {
  if (req.session.workerId) {
    res.json({ sisselogitud: true, nimi: req.session.workerNimi, workerId: req.session.workerId, isAdmin: false, isGraafikAdmin: false, konto_tyyp: req.session.ainultPere ? 'pere' : 'too' });
  } else if (req.session.isAdmin) {
    res.json({ sisselogitud: true, nimi: 'Admin', isAdmin: true, isGraafikAdmin: false });
  } else if (req.session.isGraafikAdmin) {
    res.json({ sisselogitud: true, nimi: req.session.graafikAdminNimi, isAdmin: false, isGraafikAdmin: true });
  } else {
    res.json({ sisselogitud: false });
  }
});

module.exports = router;
