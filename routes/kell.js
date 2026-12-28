// routes/kell.js — POKKERIKELL PEREDELE: lihtne turniirikell ja blindid (ilma hooaegade, mängijate ja statistikata).
//
//  * EI PUUDUTA TELJE POKKERit (routes/pokker.js, tabelid pokker_*) — oma tabel pk_kellad.
//  * Õigused:
//      - korraldaja = Royal admin VÕI konto, kellele admin on lubanud (kell_lubatud; Admin → Eraelu → Inimesed ja
//        eraelu õigused). Igal kellal on omanik (pk_kellad.omanik: 'admin' | 'w<id>'). Korraldaja näeb ja juhib
//        AINULT oma kellasid — ka Royal admin ei näe teiste perede kellasid.
//      - TV/vaataja = salajane link /kell/tv/<võti> — näeb ainult seda kella, muuta ei saa.
//  * Kell elab serveris: { idx, jookseb, lopp (ms), jaak (ms) } — sama loogika mis TELJE POKKERis. Kõik seadmed
//    arvutavad aja sama "lopp" ajahetke järgi, nii et kell on igal ekraanil sama ja säilib lehe värskendamisel.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const path = require('path');
const { pool } = require('../db');

// ── TABELID ───────────────────────────────────────────────────────────────
let valmisLubadus = null;
function valmis() {
  if (!valmisLubadus) valmisLubadus = pool.query(`
    CREATE TABLE IF NOT EXISTS pk_kellad (
      id SERIAL PRIMARY KEY,
      omanik VARCHAR(20) NOT NULL,                 -- 'admin' | 'w<id>'
      nimi VARCHAR(80) NOT NULL,
      struktuur JSONB NOT NULL,                    -- [{ sb, bb, ante, min } | { paus:true, min }]
      kell JSONB,                                  -- { idx, jookseb, lopp, jaak }
      tv_voti VARCHAR(32) NOT NULL UNIQUE,
      loodud TIMESTAMPTZ DEFAULT NOW(),
      muudetud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS pk_kellad_omanik ON pk_kellad(omanik);
    CREATE TABLE IF NOT EXISTS kell_lubatud (worker_id INTEGER PRIMARY KEY, lisatud TIMESTAMPTZ DEFAULT NOW());
  `).catch(e => { valmisLubadus = null; throw e; });
  return valmisLubadus;
}
router.use((req, res, next) => { valmis().then(() => next(), next); });

// ── VALMIS STRUKTUURID ────────────────────────────────────────────────────
const BLINDID = [[25, 50], [50, 100], [75, 150], [100, 200], 'P', [150, 300], [200, 400], [300, 600], [400, 800], 'P',
  [500, 1000], [600, 1200], [800, 1600], [1000, 2000], 'P', [1500, 3000], [2000, 4000], [3000, 6000], [4000, 8000]];
function mall(levelMin, pausMin) {
  return BLINDID.map(x => x === 'P' ? { paus: true, min: pausMin } : { sb: x[0], bb: x[1], ante: 0, min: levelMin });
}
const MALLID = {
  kiire:    { nimi: 'Kiire (10 min levelid)', struktuur: mall(10, 5) },
  tavaline: { nimi: 'Tavaline (15 min levelid)', struktuur: mall(15, 10) },
  pikk:     { nimi: 'Pikk (20 min levelid)', struktuur: mall(20, 10) }
};

// ── ABID ──────────────────────────────────────────────────────────────────
const tekst = (s, n) => String(s == null ? '' : s).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const nr = (v, d) => { const x = Number(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(x) ? x : (d || 0); };
const ts = v => Math.max(0, Math.round(nr(v)));
function puhastaStruktuur(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, 60).map(x => x && x.paus
    ? { paus: true, min: Math.min(240, Math.max(0.5, nr(x.min, 10))) }
    : { sb: Math.min(1e9, ts(x && x.sb)), bb: Math.min(1e9, ts(x && x.bb)), ante: Math.min(1e9, ts(x && x.ante)), min: Math.min(240, Math.max(0.5, nr(x && x.min, 15))) })
    .filter(x => x.paus || x.bb > 0);
}
const kestus = el => Math.round(nr(el && el.min, 15) * 60000);
const algKell = st => ({ idx: 0, jookseb: false, jaak: kestus(st[0]), lopp: null });
// Kui kell on vahepeal edasi jooksnud (level läbi), viime selle õigesse kohta.
function normaliseeri(kell, st, nuud) {
  const k = Object.assign({}, kell || algKell(st));
  if (!st.length) return k;
  if (k.idx >= st.length) k.idx = st.length - 1;
  if (!k.jookseb) return k;
  let kaitse = 0;
  while (nuud >= k.lopp && kaitse++ < 200) {
    if (k.idx >= st.length - 1) { k.jookseb = false; k.jaak = 0; k.lopp = null; break; }
    k.idx += 1;
    k.lopp += kestus(st[k.idx]);
  }
  return k;
}
const jaak = (k, nuud) => k.jookseb ? Math.max(0, k.lopp - nuud) : Math.max(0, k.jaak || 0);
function seaJaak(k, ms, nuud) { if (k.jookseb) k.lopp = nuud + ms; else k.jaak = ms; }
function info(rida, nuud) {
  const st = rida.struktuur || [];
  const k = normaliseeri(rida.kell, st, nuud);
  const el = st[k.idx] || null;
  const j = jaak(k, nuud);
  let jargmine = null;
  for (let i = k.idx + 1; i < st.length; i++) if (!st[i].paus) { jargmine = st[i]; break; }
  let pausini = null;
  if (el && !el.paus) {
    let summa = j;
    for (let i = k.idx + 1; i < st.length; i++) { if (st[i].paus) { pausini = summa; break; } summa += kestus(st[i]); }
  }
  let level = 0;
  for (let i = 0; i <= k.idx && i < st.length; i++) if (!st[i].paus) level++;
  return { kell: k, jaak: j, element: el, jargmine, pausini, level, levelid: st.filter(x => !x.paus).length, viimane: k.idx >= st.length - 1, nuud };
}

// ── KORRALDAJA ────────────────────────────────────────────────────────────
async function korraldaja(req) {
  if (req.session && req.session.isAdmin) return 'admin';
  const wid = req.session && req.session.workerId;
  if (!wid) return null;
  const r = await pool.query('SELECT 1 FROM kell_lubatud l JOIN workers w ON w.id=l.worker_id WHERE l.worker_id=$1 AND w.aktiivne=true', [wid]);
  return r.rows.length ? 'w' + wid : null;
}
async function noudaKorraldaja(req, res, next) {
  try {
    const kas = await korraldaja(req);
    if (!kas) return res.status(401).json({ ok: false, veateade: 'Ligipääs puudub' });
    req.kellKas = kas;
    next();
  } catch (e) { next(e); }
}
// Ainult oma kell — võõrale vastatakse „ei leitud“.
async function omaKell(req, res) {
  const id = parseInt(req.params.id, 10);
  if (!id) { res.status(404).json({ ok: false, veateade: 'Kella ei leitud' }); return null; }
  const r = await pool.query('SELECT * FROM pk_kellad WHERE id=$1 AND omanik=$2', [id, req.kellKas]);
  if (!r.rows.length) { res.status(404).json({ ok: false, veateade: 'Kella ei leitud' }); return null; }
  return r.rows[0];
}
const avalik = (r, nuud) => ({ id: r.id, nimi: r.nimi, struktuur: r.struktuur, tv_voti: r.tv_voti, info: info(r, nuud) });

// ── TV / VAATAJA (salajane võti) ─────────────────────────────────────────
router.get('/tv/:voti([a-f0-9]{32})', async (req, res) => {
  const r = await pool.query('SELECT id, nimi, struktuur, kell FROM pk_kellad WHERE tv_voti=$1', [req.params.voti]);
  if (!r.rows.length) return res.status(404).json({ ok: false, veateade: 'Link ei kehti' });
  const nuud = Date.now();
  res.set('Cache-Control', 'no-store').json({ ok: true, nimi: r.rows[0].nimi, struktuur: r.rows[0].struktuur, info: info(r.rows[0], nuud) });
});

// ── KORRALDAJA ────────────────────────────────────────────────────────────
// Kas mul on Pokkerikell (töötaja/pereliikme lehe plaat)?
router.get('/kontroll', async (req, res) => {
  const kas = await korraldaja(req).catch(() => null);
  if (!kas) return res.json({ ok: true, lubatud: false });
  const n = await pool.query('SELECT COUNT(*)::int AS n FROM pk_kellad WHERE omanik=$1', [kas]);
  res.json({ ok: true, lubatud: true, kellasid: n.rows[0].n });
});
router.get('/mallid', noudaKorraldaja, (req, res) => {
  res.json({ ok: true, mallid: Object.entries(MALLID).map(([v, m]) => ({ voti: v, nimi: m.nimi, struktuur: m.struktuur })) });
});
router.get('/', noudaKorraldaja, async (req, res) => {
  const r = await pool.query('SELECT * FROM pk_kellad WHERE omanik=$1 ORDER BY muudetud DESC, id DESC', [req.kellKas]);
  const nuud = Date.now();
  res.set('Cache-Control', 'no-store').json({ ok: true, kellad: r.rows.map(x => avalik(x, nuud)) });
});
router.post('/', noudaKorraldaja, async (req, res) => {
  const nimi = tekst(req.body.nimi, 80) || 'Pokkeriõhtu';
  const m = MALLID[req.body.mall] || MALLID.tavaline;
  const st = req.body.struktuur ? puhastaStruktuur(req.body.struktuur) : m.struktuur;
  if (!st.length) return res.json({ ok: false, veateade: 'Lisa vähemalt üks level' });
  const r = await pool.query('INSERT INTO pk_kellad (omanik, nimi, struktuur, kell, tv_voti) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [req.kellKas, nimi, JSON.stringify(st), JSON.stringify(algKell(st)), crypto.randomBytes(16).toString('hex')]);
  res.json({ ok: true, kell: avalik(r.rows[0], Date.now()) });
});
router.get('/:id(\\d+)', noudaKorraldaja, async (req, res) => {
  const k = await omaKell(req, res); if (!k) return;
  res.set('Cache-Control', 'no-store').json({ ok: true, kell: avalik(k, Date.now()) });
});
// Nimi ja struktuur. Kui kell seisab algusest, alustab uue struktuuri algusest; muidu jääb level samaks (piires).
router.put('/:id(\\d+)', noudaKorraldaja, async (req, res) => {
  const k = await omaKell(req, res); if (!k) return;
  const nimi = tekst(req.body.nimi, 80) || k.nimi;
  const st = req.body.struktuur ? puhastaStruktuur(req.body.struktuur) : k.struktuur;
  if (!st.length) return res.json({ ok: false, veateade: 'Lisa vähemalt üks level' });
  const nuud = Date.now();
  let kell = normaliseeri(k.kell, st, nuud);
  if (!kell.jookseb && kell.idx === 0) kell = algKell(st);
  await pool.query('UPDATE pk_kellad SET nimi=$1, struktuur=$2, kell=$3, muudetud=NOW() WHERE id=$4', [nimi, JSON.stringify(st), JSON.stringify(kell), k.id]);
  res.json({ ok: true });
});
router.delete('/:id(\\d+)', noudaKorraldaja, async (req, res) => {
  const k = await omaKell(req, res); if (!k) return;
  await pool.query('DELETE FROM pk_kellad WHERE id=$1', [k.id]);
  res.json({ ok: true });
});
// Uus TV-link (vana lakkab töötamast)
router.post('/:id(\\d+)/uus-link', noudaKorraldaja, async (req, res) => {
  const k = await omaKell(req, res); if (!k) return;
  const v = crypto.randomBytes(16).toString('hex');
  await pool.query('UPDATE pk_kellad SET tv_voti=$1 WHERE id=$2', [v, k.id]);
  res.json({ ok: true, tv_voti: v });
});
// Kella juhtimine: start | peata | jargmine | eelmine | algusesse | lisa (sekundid, võib olla miinus) | nulli
router.post('/:id(\\d+)/kell', noudaKorraldaja, async (req, res) => {
  const t = await omaKell(req, res); if (!t) return;
  const nuud = Date.now(), st = t.struktuur;
  let k = normaliseeri(t.kell, st, nuud);
  switch (String(req.body.tegevus || '')) {
    case 'start': if (!k.jookseb) { k.lopp = nuud + Math.max(k.jaak || 0, 1000); k.jookseb = true; } break;
    case 'peata': if (k.jookseb) { k.jaak = Math.max(0, k.lopp - nuud); k.jookseb = false; k.lopp = null; } break;
    case 'jargmine': if (k.idx < st.length - 1) { k.idx++; seaJaak(k, kestus(st[k.idx]), nuud); } break;
    case 'eelmine': if (k.idx > 0) { k.idx--; seaJaak(k, kestus(st[k.idx]), nuud); } break;
    case 'algusesse': seaJaak(k, kestus(st[k.idx]), nuud); break;
    case 'lisa': seaJaak(k, Math.max(0, jaak(k, nuud) + Math.max(-3600, Math.min(3600, nr(req.body.sekundid))) * 1000), nuud); break;
    case 'nulli': k = algKell(st); break;
    default: return res.json({ ok: false, veateade: 'Tundmatu tegevus' });
  }
  await pool.query('UPDATE pk_kellad SET kell=$1, muudetud=NOW() WHERE id=$2', [JSON.stringify(k), t.id]);
  res.json({ ok: true, info: info(Object.assign({}, t, { kell: k }), nuud) });
});

// ── LEHT ──────────────────────────────────────────────────────────────────
function leht(req, res) {
  res.set('X-Robots-Tag', 'noindex').set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, '..', 'public', 'kell.html'));
}

module.exports = router;
Object.assign(module.exports, { leht, valmis, _test: { normaliseeri, puhastaStruktuur, info } });
