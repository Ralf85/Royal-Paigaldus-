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
