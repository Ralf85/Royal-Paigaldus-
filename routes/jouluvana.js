// routes/jouluvana.js — SALAJANE JÕULUVANA: pere kingiloos (jõulud 2026).
//
//  * Korraldaja (admin) sisestab pered ja osalejad ÜHE korra (2026. aasta nimekiri on juba sees).
//    Igal osalejal on märge „Osaleb ka lasteloosis“, vanus ja lingi saaja (lapse link läheb vanemale).
//  * Enne otsust näeb kahte eelvaadet kõrvuti:
//      - „Kõik loosivad“          — kõik osalejad
//      - „Ainult lapsed loosivad“ — ainult märkega osalejad
//    Eelvaade AINULT loeb osalejad ja pakid ning kontrollib, kas loos on võimalik.
//    Paare ei loosita ja linke ei looda.
//  * „Kinnita“ valib ühe variandi ja loosib ainult selle osalejad: iga osaleja teeb ühe paki ja saab ühe;
//    iseennast ei saa; „Välista oma pere“ töötab mõlemas režiimis.
//  * Pärast loosi on igal loosis osalejal salajane link /jouluvana/<võti> (PIN-i pole). Lingil on pere
//    luuletus ja „Ava pakk“ etendus. NIME SAAB AVADA ÜKS KORD (avamine on eraldi POST — WhatsAppi
//    lingi-eelvaade ega lehe laadimine nime ära ei kuluta). Korraldaja saab adminis lubada uuesti avada.
//  * Vaade sõltub vanusest: väikese lapse (alla loosi „ise avab alates“ vanuse) lehte loeb vanem,
//    suurem laps ja täiskasvanu avab ise.
//  * Admin ei näe paare (korraldaja on ise ka loosis) — ainult kas link on avatud.
//  * Oma tabelid (jv_*), ei puuduta muud rakendust.
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pool } = require('../db');

const REZIIMID = { koik: 'Kõik loosivad', lapsed: 'Ainult lapsed loosivad' };

// ── 2026. AASTA NIMEKIRI (pannakse sisse ainult siis, kui ühtegi loosi veel pole) ──
// vanus kuudes (null = täiskasvanu), laps = osaleb lasteloosis, saaja = kellele lapse link saadetakse (puudub = laps saab ise)
const ALGNIMEKIRI = [
  { pere: 'Raigo ja Liisi pere', luuletus: 'Kuusel säravad juba tuled,\nakna taga krõbiseb lumi.\nPaki põhjas peidus nimi —\nkeda sina rõõmustama tuled?',
    osalejad: [['Raigo'], ['Liisi'], ['Regon', 120, true, 'Raigo'], ['Lucas', 18, true, 'Raigo']] },
  { pere: 'Raido ja Annika pere', luuletus: 'Kõik peab käima salaja,\njust nii, nagu päkapikkudel vaja.\nÜks nimi, üks kink, üks hea meel —\nkes see on, ei tea keegi veel.',
    osalejad: [['Raido'], ['Annika'], ['Rini-Liis', 180, true], ['Anette-Liis', 216, true]] },
  { pere: 'Riho ja Merilyn pere', luuletus: 'Kuuse all on pakike,\npeidus nimi pisike.\nKeda teie rõõmustate —\nselle kohe teada saate!',
    osalejad: [['Riho'], ['Merilyn'], ['Chris', 36, true, 'Riho'], ['Chätriin', 8, true, 'Riho']] },
  { pere: 'Ralf ja Liisu pere', luuletus: 'Valgus aknal, lumi õues,\nsaladus on paki põues.\nRaputa, kuula, ava siis —\nja ära ütle kellelegi, mis!',
    osalejad: [['Liisu'], ['Ralf'], ['Gren', 84, true, 'Ralf'], ['Lauren', 60, true, 'Ralf'], ['Carmel', 180, true]] },
  { pere: 'Ulvi ja Jan', luuletus: 'Piparkook on ahjus, küünal säras,\njõulurõõm ei lähe kunagi ära.\nÜks nimi ootab paki sees —\nnüüd on see sinu käes.',
    osalejad: [['Ulvi'], ['Jan']] }
];

// Kuidas pered on omavahel seotud (Ralfi sõnul): Liisu, Raigo ja Raido on õed-vennad; Ulvi on Raigo ja Raido ema;
// Riho ja Ralf on vennad; Jan on naaber. Carmel on Ralfi ja Liisu peres.
const SUGUPUU_2026 = {
  vanemad: [{ nimi: 'Ulvi', lapsed: ['Raigo', 'Raido'] }],
  pered: [
    { vasak: 'Raigo', parem: 'Liisi', lapsed: ['Regon', 'Lucas'] },
    { vasak: 'Raido', parem: 'Annika', lapsed: ['Rini-Liis', 'Anette-Liis'] },
    { vasak: 'Liisu', parem: 'Ralf', lapsed: ['Gren', 'Lauren', 'Carmel'] },
    { vasak: 'Merilyn', parem: 'Riho', lapsed: ['Chris', 'Chätriin'] }
  ],
  vasakud_oed_vennad: ['Raigo', 'Raido', 'Liisu'],
  paremad_oed_vennad: ['Ralf', 'Riho'],
  muud: [{ nimi: 'Jan', silt: 'naaber' }]
};

// ── TABELID ───────────────────────────────────────────────────────────────
async function looTabelid() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS jv_loosid (
      id SERIAL PRIMARY KEY,
      nimi VARCHAR(100) NOT NULL,
      valista_pere BOOLEAN NOT NULL DEFAULT true,
      eelarve VARCHAR(60) NOT NULL DEFAULT '',
      reziim VARCHAR(10),                -- NULL = otsus tegemata; 'koik' | 'lapsed' pärast kinnitust
      loositud TIMESTAMPTZ,
      loodud TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS jv_pered (
      id SERIAL PRIMARY KEY,
      loos_id INTEGER NOT NULL REFERENCES jv_loosid(id) ON DELETE CASCADE,
      nimi VARCHAR(60) NOT NULL,
      jarjekord INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS jv_osalejad (
      id SERIAL PRIMARY KEY,
      loos_id INTEGER NOT NULL REFERENCES jv_loosid(id) ON DELETE CASCADE,
      pere_id INTEGER NOT NULL REFERENCES jv_pered(id) ON DELETE CASCADE,
      nimi VARCHAR(60) NOT NULL,
      lasteloosis BOOLEAN NOT NULL DEFAULT false,
      jarjekord INTEGER NOT NULL DEFAULT 0,
      saaja_id INTEGER,                  -- kellele see osaleja paki teeb (täidetakse ainult loosiga)
      voti VARCHAR(32) UNIQUE,           -- privaatlink (luuakse ainult loosiga)
      avatud TIMESTAMPTZ                 -- millal nimi avati (üks kord)
    );
    CREATE INDEX IF NOT EXISTS jv_osalejad_loos ON jv_osalejad(loos_id);
    ALTER TABLE jv_loosid ADD COLUMN IF NOT EXISTS ise_vanus INTEGER NOT NULL DEFAULT 7;   -- laps avab ise alates (aastat)
    ALTER TABLE jv_pered ADD COLUMN IF NOT EXISTS luuletus TEXT NOT NULL DEFAULT '';
    ALTER TABLE jv_osalejad ADD COLUMN IF NOT EXISTS vanus_kuud INTEGER;                   -- NULL = täiskasvanu
    ALTER TABLE jv_osalejad ADD COLUMN IF NOT EXISTS lingi_saaja_id INTEGER;               -- NULL = link osalejale endale
    ALTER TABLE jv_osalejad ADD COLUMN IF NOT EXISTS avamisi INTEGER NOT NULL DEFAULT 0;   -- mitu korda nimi avati (koos lubatud kordustega)
    ALTER TABLE jv_osalejad ADD COLUMN IF NOT EXISTS kood VARCHAR(60) UNIQUE;               -- lühike link /j/<kood>, nt rini-liis-7kq2x
    ALTER TABLE jv_loosid ADD COLUMN IF NOT EXISTS sugupuu JSONB;                           -- vt public/jouluvana-sugupuu.js
  `);
  const n = await pool.query('SELECT COUNT(*)::int AS n FROM jv_loosid');
  if (!n.rows[0].n) await lisaAlgnimekiri();
  // Nimeparandused (11.12.2026, Ralfi soovil) — kehtivad ka siis, kui nimekiri oli juba sees või loos tehtud.
  // Lingid ja paarid jäävad samaks, muutub ainult nimi.
  for (const [vana, uus] of [['Merka', 'Merilyn'], ['Rini', 'Rini-Liis'], ['Anette', 'Anette-Liis']]) {
    await pool.query(`UPDATE jv_osalejad o SET nimi=$2 FROM jv_loosid l WHERE l.id=o.loos_id AND l.nimi='Jõulud 2026' AND o.nimi=$1`, [vana, uus]);
  }
  // Lühikoodid neile, kellel on juba loosi link, aga koodi veel pole (vanad pikad lingid jäävad ka tööle)
  const ilma = await pool.query('SELECT id, nimi FROM jv_osalejad WHERE voti IS NOT NULL AND kood IS NULL');
  for (const o of ilma.rows) await pool.query('UPDATE jv_osalejad SET kood=$1 WHERE id=$2', [uusKood(o.nimi), o.id]);
  await pool.query(`UPDATE jv_pered p SET nimi='Riho ja Merilyn pere' FROM jv_loosid l WHERE l.id=p.loos_id AND l.nimi='Jõulud 2026' AND p.nimi='Riho ja Merka pere'`);
  // 2026. aasta sugupuu (Ralfi kirjeldus 12.12.2026) — ainult siis, kui seda veel pole
  await pool.query(`UPDATE jv_loosid SET sugupuu=$1 WHERE nimi='Jõulud 2026' AND sugupuu IS NULL`, [JSON.stringify(SUGUPUU_2026)]);
}
async function lisaAlgnimekiri() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const l = await client.query(`INSERT INTO jv_loosid (nimi) VALUES ('Jõulud 2026') RETURNING id`);
    const loosId = l.rows[0].id;
    let pj = 0;
    for (const p of ALGNIMEKIRI) {
      const pr = await client.query('INSERT INTO jv_pered (loos_id, nimi, jarjekord, luuletus) VALUES ($1,$2,$3,$4) RETURNING id', [loosId, p.pere, ++pj, p.luuletus]);
      const ids = {};
      let oj = 0;
      for (const [nimi, kuud, laps] of p.osalejad) {
        const r = await client.query('INSERT INTO jv_osalejad (loos_id, pere_id, nimi, vanus_kuud, lasteloosis, jarjekord) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
          [loosId, pr.rows[0].id, nimi, kuud == null ? null : kuud, !!laps, ++oj]);
        ids[nimi] = r.rows[0].id;
      }
      for (const [nimi, , , saaja] of p.osalejad) {
        if (saaja && ids[saaja]) await client.query('UPDATE jv_osalejad SET lingi_saaja_id=$1 WHERE id=$2', [ids[saaja], ids[nimi]]);
      }
    }
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}
let valmisLubadus = null;
function valmis() {
  if (!valmisLubadus) valmisLubadus = looTabelid().catch(e => { valmisLubadus = null; throw e; });
  return valmisLubadus;
}
router.use((req, res, next) => { valmis().then(() => next(), next); });

// ── ABID ──────────────────────────────────────────────────────────────────
const tekst = (s, n) => String(s == null ? '' : s).replace(/</g, '‹').replace(/>/g, '›').replace(/\s+/g, ' ').trim().slice(0, n);
const mitmerealine = (s, n) => String(s == null ? '' : s).replace(/</g, '‹').replace(/>/g, '›').replace(/\r/g, '').split('\n').map(r => r.replace(/[ \t]+/g, ' ').trim()).join('\n').trim().slice(0, n);
const jah = v => v === true || v === 'true' || v === '1' || v === 1;
// Link: kas vana pikk võti (32 hex) või lühikood (nimi + 5 juhuslikku märki, nt rini-liis-7kq2x).
const onVoti = s => /^[a-z0-9-]{8,60}$/.test(String(s || ''));
const KOODI_MARGID = 'abcdefghjkmnpqrstuvwxyz23456789';   // ilma segadust tekitavate i, l, o, 0, 1
function uusKood(nimi) {
  const alus = String(nimi || 'pakk').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'pakk';
  let lopp = '';
  for (let i = 0; i < 5; i++) lopp += KOODI_MARGID[crypto.randomInt(KOODI_MARGID.length)];
  return alus + '-' + lopp;
}
const uusVoti = () => crypto.randomBytes(16).toString('hex');
const htmlEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Vanus tekstist kuudeks: "8 kuud", "8k" -> 8; "1,5", "1.5a", "10" -> aastad × 12; tühi -> null (täiskasvanu)
function vanusKuudeks(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  const s = String(v).toLowerCase().replace(',', '.').trim();
  if (!s) return null;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(k|kuu|kuud|kuused|kuune)?/);
  if (!m) return null;
  const arv = parseFloat(m[1]);
  if (!(arv >= 0) || arv > 120) return null;
  return m[2] ? Math.round(arv) : Math.round(arv * 12);
}
function vanusTekst(kuud) {
  if (kuud == null) return '';
  if (kuud < 12) return kuud + ' kuud';
  const a = kuud / 12;
  return (Number.isInteger(a) ? a : (Math.round(a * 10) / 10).toString().replace('.', ',')) + ' a';
}
// 'ise' = täiskasvanu, 'laps' = laps avab ise (koos vanemaga), 'vanem' = väike laps, lehte loeb vanem
function vaade(o, iseVanus) {
  if (o.vanus_kuud == null) return 'ise';
  return o.vanus_kuud >= iseVanus * 12 ? 'laps' : 'vanem';
}

function noudaAdmin(req, res, next) {
  if (!req.session || !req.session.isAdmin) return res.status(401).json({ ok: false, veateade: 'Admin õigused puuduvad' });
  next();
}

// Režiimi osalejad: 'koik' = kõik, 'lapsed' = ainult märkega „Osaleb ka lasteloosis“.
const reziimiOsalejad = (osalejad, reziim) => reziim === 'lapsed' ? osalejad.filter(o => o.lasteloosis) : osalejad.slice();

// Kas loos on võimalik? (Iga osaleja teeb ühe paki ja saab ühe, iseennast ei saa.)
// Kui oma pere on välistatud, on loos võimalik täpselt siis, kui ükski pere pole suurem kui pool osalejatest.
function kontroll(osalejad, valistaPere) {
  const n = osalejad.length;
  if (n < 2) return { voimalik: false, pohjus: n ? 'Loosiks on vaja vähemalt 2 osalejat.' : 'Selles variandis pole ühtegi osalejat.' };
  if (!valistaPere) return { voimalik: true };
  const pered = {};
  osalejad.forEach(o => { pered[o.pere_id] = (pered[o.pere_id] || 0) + 1; });
  const suurim = Math.max(...Object.values(pered));
  if (suurim * 2 > n) {
    const pereId = Object.keys(pered).find(k => pered[k] === suurim);
    const nimi = (osalejad.find(o => String(o.pere_id) === pereId) || {}).pere_nimi || 'Üks pere';
    return { voimalik: false, pohjus: `${nimi}: ${suurim} osalejat ${n}-st — „Välista oma pere“ korral ei jagu neile teiste perede saajaid. Lülita välistus välja või muuda osalejaid.` };
  }
  return { voimalik: true };
}

function sega(m) {
  for (let i = m.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [m[i], m[j]] = [m[j], m[i]];
  }
  return m;
}
// Loosimine: tagastab Map(andjaId -> saajaId). Iga osaleja annab ühe ja saab ühe, iseennast ei saa,
// valistaPere korral mitte oma pere liiget. Eelistab üht suurt ringi (A→B→C→…→A); kui see ei õnnestu,
// sobib ka mitu ringi. Viimane varuvõimalus on kindel konstruktsioon (pered järjest, nihe suurima pere võrra).
function loosi(osalejad, valistaPere) {
  const sobib = (a, s) => a.id !== s.id && (!valistaPere || a.pere_id !== s.pere_id);
  for (let k = 0; k < 3000; k++) {
    const r = sega(osalejad.slice());
    let ok = true;
    for (let i = 0; i < r.length && ok; i++) ok = sobib(r[i], r[(i + 1) % r.length]);
    if (ok) return new Map(r.map((o, i) => [o.id, r[(i + 1) % r.length].id]));
  }
  for (let k = 0; k < 3000; k++) {
    const s = sega(osalejad.slice());
    if (osalejad.every((a, i) => sobib(a, s[i]))) return new Map(osalejad.map((a, i) => [a.id, s[i].id]));
  }
  const grupid = {};
  sega(osalejad.slice()).forEach(o => { (grupid[o.pere_id] = grupid[o.pere_id] || []).push(o); });
  const jada = Object.values(grupid).sort((a, b) => b.length - a.length).flat();
  const k = valistaPere ? Math.max(...Object.values(grupid).map(g => g.length)) : 1;
  const tulemus = new Map(jada.map((o, i) => [o.id, jada[(i + k) % jada.length].id]));
  if (!jada.every(o => sobib(o, jada.find(x => x.id === tulemus.get(o.id))))) throw new Error('Loos ei õnnestunud');
  return tulemus;
}

async function loosiAndmed(id) {
  const l = await pool.query(`SELECT id, nimi, valista_pere, eelarve, reziim, loositud, ise_vanus, sugupuu FROM jv_loosid WHERE id=$1`, [id]);
  if (!l.rows[0]) return null;
  const p = await pool.query(`SELECT id, nimi, luuletus FROM jv_pered WHERE loos_id=$1 ORDER BY jarjekord, id`, [id]);
  const o = await pool.query(`SELECT o.id, o.pere_id, p.nimi AS pere_nimi, o.nimi, o.lasteloosis, o.vanus_kuud, o.lingi_saaja_id,
      o.voti, o.kood, o.avatud, o.avamisi, (o.saaja_id IS NOT NULL) AS loosis
    FROM jv_osalejad o JOIN jv_pered p ON p.id=o.pere_id
    WHERE o.loos_id=$1 ORDER BY p.jarjekord, p.id, o.jarjekord, o.id`, [id]);
  const iseVanus = l.rows[0].ise_vanus;
  o.rows.forEach(x => { x.vanus = vanusTekst(x.vanus_kuud); x.vaade = vaade(x, iseVanus); });
  return { loos: l.rows[0], pered: p.rows, osalejad: o.rows };
}

// Eelvaade: ainult loendab ja kontrollib — ei loosi ega loo linke.
function eelvaade(andmed) {
  const v = {};
  for (const reziim of Object.keys(REZIIMID)) {
    const os = reziimiOsalejad(andmed.osalejad, reziim);
    v[reziim] = {
      nimi: REZIIMID[reziim],
      osalejaid: os.length,
      pakke: os.length,                // iga osaleja teeb ühe paki
      pered: andmed.pered.map(p => ({ id: p.id, nimi: p.nimi, osalejad: os.filter(o => o.pere_id === p.id).map(o => o.nimi) })),
      ...kontroll(os, andmed.loos.valista_pere)
    };
  }
  return v;
}

async function lukus(loosId) {
  const r = await pool.query('SELECT loositud FROM jv_loosid WHERE id=$1', [loosId]);
  return !r.rows[0] ? 'puudub' : r.rows[0].loositud ? 'loositud' : null;
}
const LUKUS = { ok: false, veateade: 'Loos on juba tehtud — osalejaid ei saa enam muuta. Vajadusel tühista loos.' };
async function kontrolliLukk(res, loosId) {
  const l = await lukus(loosId);
  if (l === 'puudub') { res.status(404).json({ ok: false, veateade: 'Loosi ei leitud' }); return false; }
  if (l) { res.status(409).json(LUKUS); return false; }
  return true;
}

// ══ ADMIN ═════════════════════════════════════════════════════════════════
router.get('/admin/loosid', noudaAdmin, async (req, res) => {
  const r = await pool.query(`SELECT l.id, l.nimi, l.reziim, l.loositud,
      (SELECT COUNT(*)::int FROM jv_osalejad o WHERE o.loos_id=l.id) AS osalejaid
    FROM jv_loosid l ORDER BY l.id DESC`);
  res.json({ ok: true, loosid: r.rows });
});
router.post('/admin/loosid', noudaAdmin, async (req, res) => {
  const nimi = tekst(req.body.nimi, 100) || 'Jõulud ' + new Date().getFullYear();
  const r = await pool.query('INSERT INTO jv_loosid (nimi) VALUES ($1) RETURNING id', [nimi]);
  res.json({ ok: true, id: r.rows[0].id });
});
router.get('/admin/loosid/:id(\\d+)', noudaAdmin, async (req, res) => {
  const a = await loosiAndmed(req.params.id);
  if (!a) return res.status(404).json({ ok: false, veateade: 'Loosi ei leitud' });
  res.json({ ok: true, ...a, eelvaade: a.loos.loositud ? null : eelvaade(a) });
});
// Loosi seaded: nimi, eelarve, „laps avab ise alates“ (alati muudetavad), „Välista oma pere“ (ainult enne loosi)
router.put('/admin/loosid/:id(\\d+)', noudaAdmin, async (req, res) => {
  const b = req.body, id = req.params.id;
  const l = await lukus(id);
  if (l === 'puudub') return res.status(404).json({ ok: false, veateade: 'Loosi ei leitud' });
  if (b.nimi !== undefined) await pool.query('UPDATE jv_loosid SET nimi=$1 WHERE id=$2', [tekst(b.nimi, 100) || 'Jõulud', id]);
  if (b.eelarve !== undefined) await pool.query('UPDATE jv_loosid SET eelarve=$1 WHERE id=$2', [tekst(b.eelarve, 60), id]);
  if (b.ise_vanus !== undefined) {
    const v = parseInt(b.ise_vanus, 10);
    if (!(v >= 0 && v <= 18)) return res.status(400).json({ ok: false, veateade: 'Vanus peab olema 0–18' });
    await pool.query('UPDATE jv_loosid SET ise_vanus=$1 WHERE id=$2', [v, id]);
  }
  if (b.valista_pere !== undefined) {
    if (l) return res.status(409).json(LUKUS);
    await pool.query('UPDATE jv_loosid SET valista_pere=$1 WHERE id=$2', [jah(b.valista_pere), id]);
  }
  res.json({ ok: true });
});

// Pere koos osalejatega ühe korraga: { nimi, osalejad: ["Mari", "*Gren 7", "*Chätriin 8 kuud"] }
// tärn ees = osaleb ka lasteloosis; nime järel vanus (aastad või "kuud"). Lapse link läheb pere esimesele täiskasvanule.
router.post('/admin/loosid/:id(\\d+)/pered', noudaAdmin, async (req, res) => {
  const id = req.params.id;
  if (!(await kontrolliLukk(res, id))) return;
  const nimi = tekst(req.body.nimi, 60);
  if (!nimi) return res.status(400).json({ ok: false, veateade: 'Pere nimi puudub' });
  const read = (Array.isArray(req.body.osalejad) ? req.body.osalejad : String(req.body.osalejad || '').split(/[\n,]/))
    .map(s => String(s || '').trim()).filter(Boolean).slice(0, 40);
  const j = await pool.query('SELECT COALESCE(MAX(jarjekord),0)+1 AS j FROM jv_pered WHERE loos_id=$1', [id]);
  const p = await pool.query('INSERT INTO jv_pered (loos_id, nimi, jarjekord, luuletus) VALUES ($1,$2,$3,$4) RETURNING id',
    [id, nimi, j.rows[0].j, mitmerealine(req.body.luuletus, 600)]);
  let i = 0, esimeneTaiskasvanu = null;
  const lapsed = [];
  for (const rida of read) {
    const laps = /^\*/.test(rida);
    const m = rida.replace(/^\*\s*/, '').match(/^(.*?)(?:\s+(\d+(?:[.,]\d+)?\s*(?:k|kuu|kuud|a)?\.?))?\s*$/i);
    const n = tekst(m ? m[1] : rida, 60);
    if (!n) continue;
    const kuud = m && m[2] ? vanusKuudeks(m[2].replace(/a\.?$/i, '')) : null;
    const r = await pool.query('INSERT INTO jv_osalejad (loos_id, pere_id, nimi, lasteloosis, vanus_kuud, jarjekord) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [id, p.rows[0].id, n, laps, kuud, ++i]);
    if (kuud == null && !esimeneTaiskasvanu) esimeneTaiskasvanu = r.rows[0].id;
    if (kuud != null) lapsed.push(r.rows[0].id);
  }
  if (esimeneTaiskasvanu && lapsed.length) await pool.query('UPDATE jv_osalejad SET lingi_saaja_id=$1 WHERE id = ANY($2::int[])', [esimeneTaiskasvanu, lapsed]);
  res.json({ ok: true, id: p.rows[0].id });
});
// Pere nimi ja luuletus (luuletust saab muuta ka pärast loosi — lingid näitavad kohe uut)
router.put('/admin/pered/:id(\\d+)', noudaAdmin, async (req, res) => {
  const p = await pool.query('SELECT loos_id FROM jv_pered WHERE id=$1', [req.params.id]);
  if (!p.rows[0]) return res.status(404).json({ ok: false, veateade: 'Peret ei leitud' });
  if (req.body.luuletus !== undefined) await pool.query('UPDATE jv_pered SET luuletus=$1 WHERE id=$2', [mitmerealine(req.body.luuletus, 600), req.params.id]);
  if (req.body.nimi !== undefined) {
    if (!(await kontrolliLukk(res, p.rows[0].loos_id))) return;
    const nimi = tekst(req.body.nimi, 60);
    if (!nimi) return res.status(400).json({ ok: false, veateade: 'Pere nimi puudub' });
    await pool.query('UPDATE jv_pered SET nimi=$1 WHERE id=$2', [nimi, req.params.id]);
  }
  res.json({ ok: true });
});
router.delete('/admin/pered/:id(\\d+)', noudaAdmin, async (req, res) => {
  const p = await pool.query('SELECT loos_id FROM jv_pered WHERE id=$1', [req.params.id]);
  if (!p.rows[0]) return res.status(404).json({ ok: false, veateade: 'Peret ei leitud' });
  if (!(await kontrolliLukk(res, p.rows[0].loos_id))) return;
  await pool.query('UPDATE jv_osalejad SET lingi_saaja_id=NULL WHERE lingi_saaja_id IN (SELECT id FROM jv_osalejad WHERE pere_id=$1)', [req.params.id]);
  await pool.query('DELETE FROM jv_pered WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});
router.post('/admin/pered/:id(\\d+)/osalejad', noudaAdmin, async (req, res) => {
  const p = await pool.query('SELECT loos_id FROM jv_pered WHERE id=$1', [req.params.id]);
  if (!p.rows[0]) return res.status(404).json({ ok: false, veateade: 'Peret ei leitud' });
  if (!(await kontrolliLukk(res, p.rows[0].loos_id))) return;
  const nimi = tekst(req.body.nimi, 60);
  if (!nimi) return res.status(400).json({ ok: false, veateade: 'Nimi puudub' });
  const j = await pool.query('SELECT COALESCE(MAX(jarjekord),0)+1 AS j FROM jv_osalejad WHERE pere_id=$1', [req.params.id]);
  await pool.query('INSERT INTO jv_osalejad (loos_id, pere_id, nimi, lasteloosis, vanus_kuud, jarjekord) VALUES ($1,$2,$3,$4,$5,$6)',
    [p.rows[0].loos_id, req.params.id, nimi, jah(req.body.lasteloosis), vanusKuudeks(req.body.vanus), j.rows[0].j]);
  res.json({ ok: true });
});
// Osaleja: nimi, vanus, märge „Osaleb ka lasteloosis“ (ainult enne loosi); lingi saaja (ka pärast loosi)
router.put('/admin/osalejad/:id(\\d+)', noudaAdmin, async (req, res) => {
  const o = await pool.query('SELECT loos_id, pere_id FROM jv_osalejad WHERE id=$1', [req.params.id]);
  if (!o.rows[0]) return res.status(404).json({ ok: false, veateade: 'Osalejat ei leitud' });
  const b = req.body;
  if (b.lingi_saaja_id !== undefined) {
    const s = b.lingi_saaja_id ? parseInt(b.lingi_saaja_id, 10) : null;
    if (s) {
      const ok = await pool.query('SELECT 1 FROM jv_osalejad WHERE id=$1 AND loos_id=$2', [s, o.rows[0].loos_id]);
      if (!ok.rowCount) return res.status(400).json({ ok: false, veateade: 'Lingi saajat ei leitud' });
    }
    await pool.query('UPDATE jv_osalejad SET lingi_saaja_id=$1 WHERE id=$2', [s === parseInt(req.params.id, 10) ? null : s, req.params.id]);
  }
  if (b.vanus !== undefined) {
    if (!(await kontrolliLukk(res, o.rows[0].loos_id))) return;
    await pool.query('UPDATE jv_osalejad SET vanus_kuud=$1 WHERE id=$2', [vanusKuudeks(b.vanus), req.params.id]);
  }
  if (b.nimi !== undefined || b.lasteloosis !== undefined) {
    if (!(await kontrolliLukk(res, o.rows[0].loos_id))) return;
    if (b.nimi !== undefined) {
      const nimi = tekst(b.nimi, 60);
      if (!nimi) return res.status(400).json({ ok: false, veateade: 'Nimi puudub' });
      await pool.query('UPDATE jv_osalejad SET nimi=$1 WHERE id=$2', [nimi, req.params.id]);
    }
    if (b.lasteloosis !== undefined) await pool.query('UPDATE jv_osalejad SET lasteloosis=$1 WHERE id=$2', [jah(b.lasteloosis), req.params.id]);
  }
  res.json({ ok: true });
});
router.delete('/admin/osalejad/:id(\\d+)', noudaAdmin, async (req, res) => {
  const o = await pool.query('SELECT loos_id FROM jv_osalejad WHERE id=$1', [req.params.id]);
  if (!o.rows[0]) return res.status(404).json({ ok: false, veateade: 'Osalejat ei leitud' });
  if (!(await kontrolliLukk(res, o.rows[0].loos_id))) return;
  await pool.query('UPDATE jv_osalejad SET lingi_saaja_id=NULL WHERE lingi_saaja_id=$1', [req.params.id]);
  await pool.query('DELETE FROM jv_osalejad WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// Kinnitus: korraldaja valib ühe variandi -> loositakse AINULT selle variandi osalejad ja luuakse nende lingid.
router.post('/admin/loosid/:id(\\d+)/kinnita', noudaAdmin, async (req, res) => {
  const id = req.params.id, reziim = req.body.reziim;
  if (!REZIIMID[reziim]) return res.status(400).json({ ok: false, veateade: 'Vali variant: Kõik loosivad või Ainult lapsed loosivad' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const l = await client.query('SELECT valista_pere, loositud FROM jv_loosid WHERE id=$1 FOR UPDATE', [id]);
    if (!l.rows[0]) { await client.query('ROLLBACK'); return res.status(404).json({ ok: false, veateade: 'Loosi ei leitud' }); }
    if (l.rows[0].loositud) { await client.query('ROLLBACK'); return res.status(409).json({ ok: false, veateade: 'Loos on juba tehtud' }); }
    const koik = (await client.query(`SELECT o.id, o.pere_id, p.nimi AS pere_nimi, o.lasteloosis FROM jv_osalejad o
      JOIN jv_pered p ON p.id=o.pere_id WHERE o.loos_id=$1`, [id])).rows;
    const os = reziimiOsalejad(koik, reziim);
    const k = kontroll(os, l.rows[0].valista_pere);
    if (!k.voimalik) { await client.query('ROLLBACK'); return res.status(400).json({ ok: false, veateade: k.pohjus }); }
    const paarid = loosi(os, l.rows[0].valista_pere);
    const nimed = Object.fromEntries((await client.query('SELECT id, nimi FROM jv_osalejad WHERE loos_id=$1', [id])).rows.map(x => [x.id, x.nimi]));
    await client.query('UPDATE jv_osalejad SET saaja_id=NULL, voti=NULL, kood=NULL, avatud=NULL, avamisi=0 WHERE loos_id=$1', [id]);
    for (const [andja, saaja] of paarid) await client.query('UPDATE jv_osalejad SET saaja_id=$1, voti=$2, kood=$3 WHERE id=$4', [saaja, uusVoti(), uusKood(nimed[andja]), andja]);
    await client.query('UPDATE jv_loosid SET reziim=$1, loositud=NOW() WHERE id=$2', [reziim, id]);
    await client.query('COMMIT');
    res.json({ ok: true, osalejaid: os.length, pakke: os.length });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
});
// Tühista loos: paarid ja lingid kustuvad (saadetud lingid lakkavad töötamast), osalejad jäävad alles.
router.post('/admin/loosid/:id(\\d+)/tyhista', noudaAdmin, async (req, res) => {
  await pool.query('UPDATE jv_osalejad SET saaja_id=NULL, voti=NULL, kood=NULL, avatud=NULL, avamisi=0 WHERE loos_id=$1', [req.params.id]);
  await pool.query('UPDATE jv_loosid SET reziim=NULL, loositud=NULL WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});
// Uus link ühele osalejale (nt saadeti valele inimesele). Paar jääb samaks.
router.post('/admin/osalejad/:id(\\d+)/uus-link', noudaAdmin, async (req, res) => {
  const o = await pool.query('SELECT nimi FROM jv_osalejad WHERE id=$1', [req.params.id]);
  const r = await pool.query('UPDATE jv_osalejad SET voti=$1, kood=$2, avatud=NULL WHERE id=$3 AND saaja_id IS NOT NULL', [uusVoti(), uusKood(o.rows[0] && o.rows[0].nimi), req.params.id]);
  if (!r.rowCount) return res.status(400).json({ ok: false, veateade: 'Sellel osalejal pole loosi linki' });
  res.json({ ok: true });
});
// Paaride ülevaade korraldajale: „kes kellele teeb“. Lukus seni, kuni kõik pakid on avatud
// (et korraldaja ei näeks kogemata enne teisi). ?kohe=1 avab ikkagi — admin kinnitab hoiatuse.
router.get('/admin/loosid/:id(\\d+)/paarid', noudaAdmin, async (req, res) => {
  const r = await pool.query(`SELECT a.nimi AS andja, ap.nimi AS andja_pere, s.nimi AS saaja, sp.nimi AS saaja_pere, a.avatud
    FROM jv_osalejad a JOIN jv_pered ap ON ap.id=a.pere_id
    JOIN jv_osalejad s ON s.id=a.saaja_id JOIN jv_pered sp ON sp.id=s.pere_id
    WHERE a.loos_id=$1 ORDER BY ap.jarjekord, a.jarjekord, a.id`, [req.params.id]);
  if (!r.rows.length) return res.status(400).json({ ok: false, veateade: 'Loos pole veel tehtud' });
  const avamata = r.rows.filter(x => !x.avatud).length;
  if (avamata && req.query.kohe !== '1') return res.status(423).json({ ok: false, lukus: true, avamata, kokku: r.rows.length });
  res.json({ ok: true, avamata, paarid: r.rows });
});

// Luba nime uuesti avada (nt leht suleti kogemata). Paar ja link jäävad samaks.
router.post('/admin/osalejad/:id(\\d+)/luba-uuesti', noudaAdmin, async (req, res) => {
  const r = await pool.query('UPDATE jv_osalejad SET avatud=NULL WHERE id=$1 AND saaja_id IS NOT NULL', [req.params.id]);
  if (!r.rowCount) return res.status(400).json({ ok: false, veateade: 'Sellel osalejal pole loosi linki' });
  res.json({ ok: true });
});

// ══ AVALIK: privaatlink /jouluvana/<võti> ══════════════════════════════════
async function lingiAndmed(voti) {
  if (!onVoti(voti)) return null;
  const r = await pool.query(`SELECT a.id, a.nimi, a.vanus_kuud, a.avatud, ls.nimi AS lingi_saaja, p.nimi AS pere, p.luuletus,
      l.nimi AS loos, l.eelarve, l.reziim, l.ise_vanus, l.sugupuu
    FROM jv_osalejad a
    JOIN jv_pered p ON p.id = a.pere_id
    JOIN jv_loosid l ON l.id = a.loos_id
    LEFT JOIN jv_osalejad ls ON ls.id = a.lingi_saaja_id
    WHERE (a.voti = $1 OR a.kood = $1) AND a.saaja_id IS NOT NULL AND l.loositud IS NOT NULL`, [voti]);
  return r.rows[0] || null;
}
const EI_KEHTI = { ok: false, veateade: 'See link ei kehti enam. Küsi korraldajalt uus.' };
// Lehe laadimine: nimi, luuletus, vaade — AGA MITTE saaja nimi. Laadimine avamist ei kuluta.
router.get('/pakk/:voti', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const x = await lingiAndmed(req.params.voti);
  if (!x) return res.status(404).json(EI_KEHTI);
  res.json({ ok: true, nimi: x.nimi, vanus: vanusTekst(x.vanus_kuud), vaade: vaade(x, x.ise_vanus), vanem: x.lingi_saaja || '',
    pere: x.pere, luuletus: x.luuletus, loos: x.loos, eelarve: x.eelarve, lasteloos: x.reziim === 'lapsed',
    avatud: x.avatud, sugupuu: x.sugupuu || null });
});
// Avamine: saaja nimi antakse välja AINULT üks kord (kuni korraldaja lubab uuesti).
router.post('/pakk/:voti/ava', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!onVoti(req.params.voti)) return res.status(404).json(EI_KEHTI);
  const r = await pool.query(`UPDATE jv_osalejad a SET avatud = NOW(), avamisi = avamisi + 1
    FROM jv_loosid l WHERE (a.voti = $1 OR a.kood = $1) AND a.saaja_id IS NOT NULL AND a.avatud IS NULL AND l.id = a.loos_id AND l.loositud IS NOT NULL
    RETURNING a.saaja_id`, [req.params.voti]);
  if (!r.rows[0]) {
    const x = await lingiAndmed(req.params.voti);
    if (!x) return res.status(404).json(EI_KEHTI);
    return res.status(409).json({ ok: false, juba_avatud: true, avatud: x.avatud });
  }
  const s = await pool.query('SELECT s.nimi, p.nimi AS pere FROM jv_osalejad s JOIN jv_pered p ON p.id=s.pere_id WHERE s.id=$1', [r.rows[0].saaja_id]);
  res.json({ ok: true, saaja: s.rows[0].nimi, saaja_pere: s.rows[0].pere });
});

// Leht ise: pealkiri ja WhatsAppi/Messengeri eelvaade lapse nimega (saaja nime seal pole).
const LEHT = fs.readFileSync(path.join(__dirname, '..', 'public', 'jouluvana.html'), 'utf8');
async function leht(req, res, next) {
  try {
    await valmis();
    const x = await lingiAndmed(String(req.params.voti || '').toLowerCase());
    const pealkiri = x ? `🎅 ${x.nimi} — salajane jõuluvana pakk` : '🎅 Salajane jõuluvana';
    const kirjeldus = x ? 'Pakk ootab! Nime saab avada ainult üks kord — vali rahulik hetk.' : 'Salajane jõuluvana';
    const pilt = `${req.protocol}://${req.get('host')}/jouluvana-og.jpg`;
    const meta = `<title>${htmlEsc(pealkiri)}</title>
<meta property="og:title" content="${htmlEsc(pealkiri)}"><meta property="og:description" content="${htmlEsc(kirjeldus)}">
<meta property="og:image" content="${htmlEsc(pilt)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta property="og:type" content="website"><meta name="twitter:card" content="summary_large_image">`;
    res.set('X-Robots-Tag', 'noindex').set('Cache-Control', 'no-cache').type('html').send(LEHT.replace('<title>🎅 Salajane jõuluvana</title>', meta));
  } catch (e) { next(e); }
}

module.exports = router;
module.exports.leht = leht;
module.exports._test = { kontroll, loosi, reziimiOsalejad, vanusKuudeks, vanusTekst };
