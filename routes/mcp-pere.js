// routes/mcp-pere.js — Pere köögi poenimekiri ChatGPT-s (MCP ehk Model Context Protocol liides).
//
//  * Aadress ChatGPT jaoks:  https://www.royalco.ee/mcp
//  * Sisselogimine: OAuth 2.1 (autoriseerimiskood + PKCE S256, kliendi registreerimine DCR kaudu). ChatGPT avab
//    Royali enda lehe /oauth/authorize, kus inimene sisestab OMA Royali PIN-i. PIN-i ei näe ChatGPT kunagi.
//  * Luba (token) annab ligipääsu AINULT selle inimese Pere köögi poenimekirjale — mitte tööosale, teistele
//    moodulitele ega teiste perede andmetele. Royali tavalised API-d ei tunne seda luba üldse (need kasutavad
//    x-session-token päist), seega ka lekkinud lubaga muud teha ei saa.
//  * Igal päringul kontrollitakse uuesti: konto on aktiivne JA on endiselt mõne Pere köögi liige. Kui inimene
//    eemaldatakse köögist või konto suletakse, lakkab ühendus kohe töötamast.
//  * Kõik muudatused käivad läbi sama funktsiooni mis rakenduses (pere.teeToimingud): sama topeltkaitse,
//    pereliikmete telefonid näevad muudatust kohe (reaalajas voog) ja teised saavad tavalise teavituse.
//  * Oma tabelid: mcp_kliendid, mcp_koodid, mcp_lubad. Olemasolevaid tabeleid ei muudeta.
const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { pool } = require('../db');
const pere = require('./pere');
const P = require('../public/pere-loogika');
const { alustaKatse, margiVale, margiOige, lukuTeade, valeTeade, turvalineVordlus } = require('../loginkaitse');

const ULATUS = 'pere_kook';
const KOOD_SEK = 300;                       // autoriseerimiskood kehtib 5 min
const LUBA_SEK = 3600;                      // ligipääsuluba 1 tund (ChatGPT uuendab ise)
const VARSKENDUS_PAEVI = 90;                // värskendusluba 90 päeva (iga kasutus annab uue)
const PROTOKOLLID = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
// Kuhu tohib autoriseerimiskoodi saata. Ainult ChatGPT (ja Claude) — nii ei saa keegi teha oma võltsrakendust,
// mis meelitaks pereliikme PIN-iga luba andma ja koodi endale suunaks.
const LUBATUD_TAGASI = [
  /^https:\/\/chatgpt\.com\/connector_platform_oauth_redirect$/,
  /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,100}$/,
  /^https:\/\/chat\.openai\.com\/aip\/[A-Za-z0-9_-]{1,100}\/oauth\/callback$/,
  /^https:\/\/claude\.ai\/api\/mcp\/auth_callback$/,
  /^https:\/\/claude\.com\/api\/mcp\/auth_callback$/
];
function tagasiLubatud(uri) {
  if (typeof uri !== 'string' || uri.length > 300) return false;
  if (LUBATUD_TAGASI.some(r => r.test(uri))) return true;
  // Ainult lokaalseks testimiseks (Railway's seda muutujat pole)
  const test = process.env.MCP_TEST_TAGASI;
  return !!test && test.split(',').map(s => s.trim()).includes(uri);
}

// ── TABELID ───────────────────────────────────────────────────────────────
let valmisLubadus = null;
function valmis() {
  if (!valmisLubadus) valmisLubadus = (async () => {
    await pere.valmis();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS mcp_kliendid (
        client_id VARCHAR(64) PRIMARY KEY,
        nimi VARCHAR(80) NOT NULL DEFAULT '',
        redirect_uris JSONB NOT NULL,
        auth_meetod VARCHAR(30) NOT NULL DEFAULT 'none',
        saladus_rasi VARCHAR(64),
        loodud TIMESTAMPTZ DEFAULT NOW(),
        viimati TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS mcp_koodid (
        kood_rasi VARCHAR(64) PRIMARY KEY,
        client_id VARCHAR(64) NOT NULL,
        redirect_uri TEXT NOT NULL,
        challenge VARCHAR(128) NOT NULL,
        ressurss TEXT NOT NULL,
        kasutaja VARCHAR(20) NOT NULL,
        leibkond_id INTEGER NOT NULL,              -- luba seotakse selle ühe leibkonna poenimekirjaga
        nimi VARCHAR(60) NOT NULL,
        aegub TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mcp_lubad (
        rasi VARCHAR(64) PRIMARY KEY,
        tyyp VARCHAR(10) NOT NULL,                 -- 'ligipaas' | 'varskendus'
        perekond VARCHAR(64) NOT NULL,             -- ühe sisselogimise kõik load (värskenduse vargus -> kõik maha)
        client_id VARCHAR(64) NOT NULL,
        kasutaja VARCHAR(20) NOT NULL,             -- 'admin' või 'w<töötaja id>'
        leibkond_id INTEGER NOT NULL,              -- AINULT selle leibkonna poenimekiri
        nimi VARCHAR(60) NOT NULL,
        ressurss TEXT NOT NULL,
        aegub TIMESTAMPTZ NOT NULL,
        kasutatud BOOLEAN NOT NULL DEFAULT false,
        loodud TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS mcp_lubad_kasutaja ON mcp_lubad(kasutaja);
    `);
    // Koristus: aegunud koodid ja load, ammu kasutamata kliendid
    await pool.query(`DELETE FROM mcp_koodid WHERE aegub < NOW() - INTERVAL '1 day'`);
    await pool.query(`DELETE FROM mcp_lubad WHERE aegub < NOW() - INTERVAL '1 day'`);
    await pool.query(`DELETE FROM mcp_kliendid k WHERE viimati < NOW() - INTERVAL '120 days'
      AND NOT EXISTS (SELECT 1 FROM mcp_lubad l WHERE l.client_id=k.client_id)`);
  })().catch(e => { valmisLubadus = null; throw e; });
  return valmisLubadus;
}
router.use((req, res, next) => { valmis().then(() => next(), next); });

// ── ABID ──────────────────────────────────────────────────────────────────
const rasi = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const juhuslik = (n) => crypto.randomBytes(n || 32).toString('base64url');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function alus(req) {
  if (process.env.MCP_BASE_URL) return process.env.MCP_BASE_URL.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}
const ressurss = (req) => alus(req) + '/mcp';
function ressurssSobib(req, r) {
  if (r == null || r === '') return true;
  const s = String(r).replace(/\/+$/, '');
  return s === ressurss(req) || s === alus(req);
}
function kliendiNimi(k) {
  const uri = (k.redirect_uris || [])[0] || '';
  if (/chatgpt\.com|openai\.com/.test(uri)) return 'ChatGPT';
  if (/claude\.(ai|com)/.test(uri)) return 'Claude';
  return k.nimi || 'Rakendus';
}
function oauthViga(res, kood, kirjeldus, staatus) {
  res.set('Cache-Control', 'no-store');
  return res.status(staatus || 400).json({ error: kood, error_description: kirjeldus });
}
function pkceOk(verifier, challenge) {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const arv = crypto.createHash('sha256').update(verifier).digest('base64url');
  const a = Buffer.from(arv), b = Buffer.from(String(challenge));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── METAANDMED (ChatGPT leiab nende järgi sisselogimise üles) ─────────────
function ressursiInfo(req, res) {
  res.json({
    resource: ressurss(req),
    authorization_servers: [alus(req)],
    scopes_supported: [ULATUS],
    bearer_methods_supported: ['header'],
    resource_name: 'Royal Pere köök — poenimekiri'
  });
}
router.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'], ressursiInfo);
function serveriInfo(req, res) {
  const a = alus(req);
  res.json({
    issuer: a,
    authorization_endpoint: a + '/oauth/authorize',
    token_endpoint: a + '/oauth/token',
    registration_endpoint: a + '/oauth/register',
    revocation_endpoint: a + '/oauth/revoke',
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [ULATUS],
    authorization_response_iss_parameter_supported: true
  });
}
router.get(['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp'], serveriInfo);

// ── KLIENDI REGISTREERIMINE (RFC 7591) ───────────────────────────────────
router.post('/oauth/register', async (req, res) => {
  const b = req.body || {};
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.slice(0, 5) : [];
  if (!uris.length || !uris.every(tagasiLubatud))
    return oauthViga(res, 'invalid_redirect_uri', 'Selle Royal liidesega saab ühendada ainult ChatGPT (või Claude).');
  const gt = Array.isArray(b.grant_types) ? b.grant_types : ['authorization_code'];
  if (gt.some(g => !['authorization_code', 'refresh_token'].includes(g)))
    return oauthViga(res, 'invalid_client_metadata', 'Toetatud on ainult authorization_code ja refresh_token');
  const meetod = ['client_secret_post', 'client_secret_basic'].includes(b.token_endpoint_auth_method) ? b.token_endpoint_auth_method : 'none';
  const clientId = 'rp_' + juhuslik(18);
  const saladus = meetod === 'none' ? null : juhuslik(32);
  const nimi = String(b.client_name || '').replace(/[<>]/g, '').slice(0, 80);
  await pool.query(`INSERT INTO mcp_kliendid (client_id, nimi, redirect_uris, auth_meetod, saladus_rasi) VALUES ($1,$2,$3,$4,$5)`,
    [clientId, nimi, JSON.stringify(uris), meetod, saladus ? rasi(saladus) : null]);
  const vastus = {
    client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: nimi,
    redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    token_endpoint_auth_method: meetod, scope: ULATUS
  };
  if (saladus) Object.assign(vastus, { client_secret: saladus, client_secret_expires_at: 0 });
  res.set('Cache-Control', 'no-store');
  res.status(201).json(vastus);
});

async function leiaKlient(id) {
  if (typeof id !== 'string' || !/^rp_[A-Za-z0-9_-]{10,40}$/.test(id)) return null;
  const r = await pool.query('SELECT * FROM mcp_kliendid WHERE client_id=$1', [id]);
  return r.rows[0] || null;
}
// Kliendi tuvastus lubade lõpp-punktis: avalik klient (PKCE) või saladusega klient
async function tuvastaKlient(req) {
  let id = req.body.client_id, saladus = req.body.client_secret;
  const h = req.headers.authorization || '';
  if (/^Basic /i.test(h)) {
    const [u, p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
    id = decodeURIComponent(u || ''); saladus = decodeURIComponent(p || '');
  }
  const k = await leiaKlient(id);
  if (!k) return null;
  if (k.auth_meetod !== 'none') {
    if (typeof saladus !== 'string' || !k.saladus_rasi || !turvalineVordlus(rasi(saladus), k.saladus_rasi)) return null;
  }
  return k;
}

// ── AUTORISEERIMINE: Royali enda leht, kus inimene sisestab oma PIN-i ─────
function kontrolliPaaring(q, k) {
  if (!k) return 'Tundmatu rakendus. Eemalda ühendus ChatGPT-s ja lisa uuesti.';
  if (q.response_type !== 'code') return 'Toetatud on ainult response_type=code';
  if (!k.redirect_uris.includes(q.redirect_uri)) return 'Vale tagasisuunamise aadress';
  if (q.code_challenge_method !== 'S256' || typeof q.code_challenge !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge))
    return 'PKCE (S256) on kohustuslik';
  return null;
}
function suunaTagasi(req, res, q, parameetrid) {
  const u = new URL(q.redirect_uri);
  Object.entries(parameetrid).forEach(([k, v]) => u.searchParams.set(k, v));
  if (q.state) u.searchParams.set('state', q.state);
  u.searchParams.set('iss', alus(req));
  res.redirect(302, u.toString());
}
const VALJAD = ['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource'];
function leht(res, sisu, staatus) {
  res.set({ 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'; form-action 'self' https:", 'Referrer-Policy': 'no-referrer' });
  res.status(staatus || 200).send(`<!DOCTYPE html><html lang="et"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Royal Pere köök — ühendamine</title>
<style>
  *{box-sizing:border-box} body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;
  background:#0b0d12;color:#e8ebf2;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  .kaart{width:100%;max-width:400px;background:#141821;border:1px solid #232938;border-radius:20px;padding:26px 22px}
  h1{font-size:21px;margin:0 0 6px} .alam{color:#9aa3b5;font-size:14px;margin:0 0 18px;line-height:1.45}
  ul{margin:0 0 18px;padding:0;list-style:none} li{font-size:14px;color:#c9cfdb;padding:5px 0 5px 26px;position:relative}
  li:before{content:"✓";position:absolute;left:4px;color:#22c55e;font-weight:700} li.ei:before{content:"✕";color:#ef4444}
  label{display:block;font-size:13px;color:#9aa3b5;margin-bottom:6px}
  input[type=password]{width:100%;font-size:22px;letter-spacing:6px;text-align:center;padding:12px;border-radius:12px;border:1px solid #2c3446;background:#0e1118;color:#fff}
  .nupud{display:flex;gap:10px;margin-top:16px} button{flex:1;font-size:16px;font-weight:600;padding:13px;border-radius:12px;border:0;cursor:pointer}
  .luba{background:#22c55e;color:#06210f} .keela{background:#232938;color:#e8ebf2}
  .viga{background:rgba(239,68,68,.12);color:#fca5a5;border-radius:10px;padding:10px 12px;font-size:14px;margin-bottom:14px}
  .vaike{font-size:12px;color:#6b7487;margin-top:16px;line-height:1.45}
</style></head><body><div class="kaart">${sisu}</div></body></html>`);
}
function vorm(q, k, viga) {
  const kes = esc(kliendiNimi(k));
  return `<h1>🛒 Ühenda ${kes} Pere köögiga</h1>
<p class="alam">${kes} soovib ligipääsu sinu leibkonna poenimekirjale (Royal Pere köök).</p>
<ul>
  <li>näha poenimekirja</li>
  <li>lisada, muuta ja kustutada tooteid</li>
  <li>märkida tooteid ostetuks</li>
  <li class="ei">ei näe koduvaru, retsepte ega teisi Pere köögi osi</li>
  <li class="ei">ei näe teisi peresid, tööosa ega muid mooduleid</li>
</ul>
${viga ? `<div class="viga">${esc(viga)}</div>` : ''}
<form method="post" action="/oauth/authorize" autocomplete="off">
  ${VALJAD.map(f => `<input type="hidden" name="${f}" value="${esc(q[f] || '')}">`).join('')}
  <label for="pin">Sinu Royali PIN-kood</label>
  <input type="password" id="pin" name="pin" inputmode="numeric" autocomplete="off" maxlength="20" autofocus required>
  <div class="nupud"><button type="submit" name="otsus" value="keela" class="keela" formnovalidate>Keela</button>
  <button type="submit" name="otsus" value="luba" class="luba">Luba</button></div>
</form>
<p class="vaike">PIN jääb Royalisse — ${kes} seda ei näe. Ühenduse saad igal ajal katkestada ${kes} seadetes.</p>`;
}

router.get('/oauth/authorize', async (req, res) => {
  const q = req.query;
  const k = await leiaKlient(q.client_id);
  const viga = kontrolliPaaring(q, k);
  // Vale klient või tagasisuunamine -> EI suuna kuhugi (võis olla võltsitud link), näitame vea siin
  if (viga) return leht(res, `<h1>Ühendamine ei õnnestunud</h1><p class="alam">${esc(viga)}</p>`, 400);
  if (!ressurssSobib(req, q.resource)) return suunaTagasi(req, res, q, { error: 'invalid_target', error_description: 'Vale ressurss' });
  leht(res, vorm(q, k));
});

router.post('/oauth/authorize', async (req, res) => {
  const q = {}; VALJAD.forEach(f => { q[f] = typeof req.body[f] === 'string' ? req.body[f] : ''; });
  const k = await leiaKlient(q.client_id);
  const viga = kontrolliPaaring(q, k);
  if (viga) return leht(res, `<h1>Ühendamine ei õnnestunud</h1><p class="alam">${esc(viga)}</p>`, 400);
  if (!ressurssSobib(req, q.resource)) return suunaTagasi(req, res, q, { error: 'invalid_target', error_description: 'Vale ressurss' });
  if (req.body.otsus === 'keela') return suunaTagasi(req, res, q, { error: 'access_denied', error_description: 'Kasutaja keeldus' });

  const pin = typeof req.body.pin === 'string' ? req.body.pin.trim() : '';
  if (!pin) return leht(res, vorm(q, k, 'Sisesta PIN-kood'));
  const lukus = await alustaKatse(req, 'mcp');
  if (lukus) return leht(res, vorm(q, k, lukuTeade(lukus)), 429);

  let kas = null;
  const w = await pool.query('SELECT id, nimi FROM workers WHERE pin=$1 AND aktiivne=true', [pin]);
  if (w.rows.length === 1) kas = { kasutaja: 'w' + w.rows[0].id, nimi: w.rows[0].nimi };
  else if (!w.rows.length && turvalineVordlus(pin, process.env.ADMIN_PIN)) kas = { kasutaja: 'admin', nimi: 'Admin' };
  if (!kas) {
    const alles = await margiVale(req, 'mcp');
    return leht(res, vorm(q, k, valeTeade('Vale PIN-kood', alles)));
  }
  await margiOige(req, 'mcp');
  const liige = await pere.liikmesus(kas);
  if (!liige) return leht(res, vorm(q, k, 'Sul pole veel Pere kööki. Ava Royalis „Pere köök“ või palu köögi loojalt kutset.'));

  const kood = juhuslik(32);
  await pool.query(`INSERT INTO mcp_koodid (kood_rasi, client_id, redirect_uri, challenge, ressurss, kasutaja, leibkond_id, nimi, aegub)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8, NOW() + ($9 || ' seconds')::interval)`,
    [rasi(kood), k.client_id, q.redirect_uri, q.code_challenge, ressurss(req), kas.kasutaja, liige.leibkond_id, String(liige.nimi || kas.nimi).slice(0, 60), String(KOOD_SEK)]);
  await pool.query('UPDATE mcp_kliendid SET viimati=NOW() WHERE client_id=$1', [k.client_id]);
  if (kas.kasutaja.startsWith('w')) {
    pool.query(`INSERT INTO audit_log (worker_id, tegevus, details, ip_aadress) VALUES ($1,$2,$3,$4)`,
      [parseInt(kas.kasutaja.slice(1), 10), 'PERE_KOOK_CHATGPT', JSON.stringify({ klient: kliendiNimi(k) }), req.ip]).catch(() => {});
  }
  suunaTagasi(req, res, q, { code: kood });
});

// ── LOAD (token) ──────────────────────────────────────────────────────────
async function annaLoad(req, perekond, klient, kasutaja, lk, nimi) {
  const ligipaas = juhuslik(32), varskendus = juhuslik(32);
  await pool.query(`INSERT INTO mcp_lubad (rasi, tyyp, perekond, client_id, kasutaja, leibkond_id, nimi, ressurss, aegub) VALUES
    ($1,'ligipaas',$3,$4,$5,$6,$7,$8, NOW() + ($9 || ' seconds')::interval),
    ($2,'varskendus',$3,$4,$5,$6,$7,$8, NOW() + ($10 || ' days')::interval)`,
    [rasi(ligipaas), rasi(varskendus), perekond, klient, kasutaja, lk, nimi, ressurss(req), String(LUBA_SEK), String(VARSKENDUS_PAEVI)]);
  return { access_token: ligipaas, token_type: 'Bearer', expires_in: LUBA_SEK, refresh_token: varskendus, scope: ULATUS };
}

router.post('/oauth/token', async (req, res) => {
  const b = req.body || {};
  const k = await tuvastaKlient(req);
  if (!k) return oauthViga(res, 'invalid_client', 'Tundmatu klient', 401);
  if (!ressurssSobib(req, b.resource)) return oauthViga(res, 'invalid_target', 'Vale ressurss');

  if (b.grant_type === 'authorization_code') {
    // Kood on ühekordne: kustutame kohe (ka siis, kui edasine kontroll ebaõnnestub)
    const r = await pool.query('DELETE FROM mcp_koodid WHERE kood_rasi=$1 RETURNING *', [rasi(b.code || '')]);
    const c = r.rows[0];
    if (!c || new Date(c.aegub) < new Date() || c.client_id !== k.client_id) return oauthViga(res, 'invalid_grant', 'Kood on vale või aegunud');
    if (c.redirect_uri !== b.redirect_uri) return oauthViga(res, 'invalid_grant', 'Vale tagasisuunamise aadress');
    if (!pkceOk(b.code_verifier, c.challenge)) return oauthViga(res, 'invalid_grant', 'PKCE kontroll ebaõnnestus');
    res.set('Cache-Control', 'no-store');
    return res.json(await annaLoad(req, juhuslik(16), k.client_id, c.kasutaja, c.leibkond_id, c.nimi));
  }

  if (b.grant_type === 'refresh_token') {
    const r = await pool.query(`SELECT * FROM mcp_lubad WHERE rasi=$1 AND tyyp='varskendus'`, [rasi(b.refresh_token || '')]);
    const v = r.rows[0];
    if (!v || v.client_id !== k.client_id || new Date(v.aegub) < new Date()) return oauthViga(res, 'invalid_grant', 'Värskendusluba on vale või aegunud');
    if (v.kasutatud) {
      // Juba kasutatud luba tuli uuesti -> keegi võis selle varastada. Tühistame kogu selle sisselogimise.
      await pool.query('DELETE FROM mcp_lubad WHERE perekond=$1', [v.perekond]);
      return oauthViga(res, 'invalid_grant', 'Värskendusluba on juba kasutatud — logi uuesti sisse');
    }
    const u = await pool.query(`UPDATE mcp_lubad SET kasutatud=true WHERE rasi=$1 AND NOT kasutatud RETURNING rasi`, [v.rasi]);
    if (!u.rows.length) return oauthViga(res, 'invalid_grant', 'Värskendusluba on juba kasutatud');
    // Vanad ligipääsuload ja kasutatud värskendusload sellest sisselogimisest koristame (viimane kasutatud jääb varguse tuvastuseks)
    await pool.query(`DELETE FROM mcp_lubad WHERE perekond=$1 AND tyyp='ligipaas'`, [v.perekond]);
    await pool.query(`DELETE FROM mcp_lubad WHERE perekond=$1 AND kasutatud AND rasi<>$2`, [v.perekond, v.rasi]);
    res.set('Cache-Control', 'no-store');
    return res.json(await annaLoad(req, v.perekond, k.client_id, v.kasutaja, v.leibkond_id, v.nimi));
  }
  return oauthViga(res, 'unsupported_grant_type', 'Toetatud: authorization_code, refresh_token');
});

router.post('/oauth/revoke', async (req, res) => {
  const k = await tuvastaKlient(req);
  if (k && req.body && req.body.token) {
    const r = await pool.query('SELECT perekond FROM mcp_lubad WHERE rasi=$1 AND client_id=$2', [rasi(req.body.token), k.client_id]);
    if (r.rows.length) await pool.query('DELETE FROM mcp_lubad WHERE perekond=$1', [r.rows[0].perekond]);
  }
  res.status(200).end();
});

// ── MCP ───────────────────────────────────────────────────────────────────
// Igal päringul: kehtiv luba + õige ressurss + aktiivne konto + endiselt köögi liige
async function kontrolliLuba(req) {
  const m = /^Bearer\s+([A-Za-z0-9_-]{20,100})$/i.exec(req.headers.authorization || '');
  if (!m) return null;
  const r = await pool.query(`SELECT l.*, k.redirect_uris, k.nimi AS kliendi_nimi FROM mcp_lubad l LEFT JOIN mcp_kliendid k ON k.client_id=l.client_id
    WHERE l.rasi=$1 AND l.tyyp='ligipaas' AND l.aegub > NOW()`, [rasi(m[1])]);
  const l = r.rows[0];
  if (!l || l.ressurss !== ressurss(req)) return null;
  if (l.kasutaja.startsWith('w')) {
    const w = await pool.query('SELECT nimi FROM workers WHERE id=$1 AND aktiivne=true', [parseInt(l.kasutaja.slice(1), 10)]);
    if (!w.rows.length) return null;
  } else if (l.kasutaja !== 'admin') return null;
  const liige = await pere.liikmesus({ kasutaja: l.kasutaja });
  // Luba kehtib ainult selle leibkonna poenimekirjale, mille jaoks see anti. Kui inimene on vahepeal
  // köögist eemaldatud või kolis teise leibkonda, ei näe ta lubaga uut leibkonda — tuleb uuesti ühendada.
  if (!liige || liige.leibkond_id !== l.leibkond_id) return { pole_kooki: true };
  return {
    lk: liige.leibkond_id,
    // Rakenduses ja teavitustes paistab, et muudatus tuli ChatGPT kaudu
    liige: { nimi: (liige.nimi + ' (' + kliendiNimi({ redirect_uris: l.redirect_uris || [], nimi: l.kliendi_nimi }) + ')').slice(0, 60), leibkond_id: liige.leibkond_id },
    kasutaja: { kasutaja: l.kasutaja },
    kooginimi: liige.leibkonna_nimi
  };
}

// Lihtne kiiruspiir: 120 päringut minutis ühe sisselogimise kohta
const kiirus = new Map();
function liigaKiire(voti) {
  const nyyd = Date.now();
  const k = kiirus.get(voti) || { algus: nyyd, n: 0 };
  if (nyyd - k.algus > 60000) { k.algus = nyyd; k.n = 0; }
  k.n++; kiirus.set(voti, k);
  if (kiirus.size > 5000) for (const [v, x] of kiirus) if (nyyd - x.algus > 60000) kiirus.delete(v);
  return k.n > 120;
}

const KAT = P.KATEGOORIAD;
const tooteSkeem = {
  type: 'object',
  properties: {
    nimi: { type: 'string', description: 'Toote nimi eesti keeles, nt "Piim", "Munad", "Rukkileib". Ilma koguseta.' },
    kogus: { type: 'number', description: 'Kogus (valikuline), nt 2' },
    yhik: { type: 'string', enum: ['', 'tk', 'kg', 'g', 'l', 'ml', 'dl', 'cl', 'pk'], description: 'Ühik (valikuline)' },
    kategooria: { type: 'string', enum: KAT, description: 'Poe osakond. Jäta tühjaks, kui pole kindel — Royal valib ise.' },
    markus: { type: 'string', description: 'Lisainfo (valikuline), nt "rasvavaba" või "lastele"' }
  },
  required: ['nimi'],
  additionalProperties: false
};
const viiteSkeem = {
  type: 'array', minItems: 1, maxItems: 50,
  items: { type: 'string' },
  description: 'Toodete id-d (vaata_ostunimekirja tulemusest) või täpsed nimed'
};
const TURVA = [{ type: 'oauth2', scopes: [ULATUS] }];
const TOOLS = [
  {
    name: 'vaata_ostunimekirja',
    title: 'Vaata poenimekirja',
    description: 'Näitab pere ühist poenimekirja (Royal Pere köök) osakondade kaupa: mida on veel vaja osta, kogused ja kes lisas. Kasuta enne muutmist, et teada toodete id-sid.',
    inputSchema: { type: 'object', properties: { kaasa_ostetud: { type: 'boolean', description: 'Näita ka juba ostetuks märgitud tooteid (vaikimisi ei)' } }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'lisa_tooted',
    title: 'Lisa poenimekirja',
    description: 'Lisab ühe või mitu toodet pere poenimekirja. Topeltkirjeid ei teki: kui sama või väga sarnane toode on juba ostmata nimekirjas, seda ei lisata ja vastuses öeldakse, mis juba olemas on (koguse muutmiseks kasuta muuda_toodet). Muudatus jõuab kohe kõigi pereliikmete telefoni.',
    inputSchema: {
      type: 'object',
      properties: {
        tooted: { type: 'array', minItems: 1, maxItems: 50, items: tooteSkeem },
        lisa_ikkagi: { type: 'boolean', description: 'true = lisa ka siis, kui nimekirjas on SARNANE (mitte sama) toode. Kasuta ainult, kui kasutaja seda kinnitas.' }
      },
      required: ['tooted'], additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
  },
  {
    name: 'muuda_toodet',
    title: 'Muuda toodet',
    description: 'Muudab ühe poenimekirja toote nime, kogust, ühikut, osakonda või märkust. Muudetakse ainult antud välju.',
    inputSchema: {
      type: 'object',
      properties: {
        toode: { type: 'string', description: 'Toote id (eelistatud) või täpne nimi' },
        nimi: { type: 'string' },
        kogus: { type: ['number', 'null'], description: 'Uus kogus; null eemaldab koguse' },
        yhik: tooteSkeem.properties.yhik,
        kategooria: tooteSkeem.properties.kategooria,
        markus: { type: 'string' }
      },
      required: ['toode'], additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'kustuta_tooted',
    title: 'Kustuta poenimekirjast',
    description: 'Kustutab tooted pere poenimekirjast (kaovad kõigi pereliikmete nimekirjast). Küsi kasutajalt enne kinnitust.',
    inputSchema: { type: 'object', properties: { tooted: viiteSkeem }, required: ['tooted'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
  },
  {
    name: 'margi_ostetuks',
    title: 'Märgi ostetuks',
    description: 'Märgib tooted ostetuks (või ostetud=false korral tagasi ostmata). Ostetud tooted jäävad nimekirja lõppu, kuni keegi need rakenduses eemaldab.',
    inputSchema: {
      type: 'object',
      properties: { tooted: viiteSkeem, ostetud: { type: 'boolean', description: 'Vaikimisi true' } },
      required: ['tooted'], additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  }
].map(t => Object.assign(t, { securitySchemes: TURVA, _meta: { securitySchemes: TURVA } }));

const opId = () => 'mcp:' + juhuslik(18);
function kogusTekst(r) {
  if (r.kogus == null) return '';
  return ' — ' + String(r.kogus).replace('.', ',') + (r.yhik ? ' ' + r.yhik : '');
}
function rida(r) {
  return { id: r.id, nimi: r.nimi, kogus: r.kogus == null ? null : Number(r.kogus), yhik: r.yhik || '', kategooria: r.kategooria,
    markus: r.markus || '', ostetud: !!r.ostetud, lisas: r.lisas || '' };
}
async function read(lk) {
  const r = await pool.query('SELECT * FROM pere_kaubad WHERE leibkond_id=$1 AND NOT kustutatud ORDER BY ostetud, kategooria, loodud', [lk]);
  return r.rows.map(rida);
}
// Sarnasus topeltkaitseks: "munad" ~ "muna", "piim" ~ "piim 2,5%" (ühe nime sõnad sisalduvad teises)
function sonad(s) { return P.norm(s).replace(/[^a-zäöüõšž0-9% ]/g, ' ').split(' ').filter(Boolean).map(w => w.length > 3 ? w.replace(/(d|t)$/, '') : w); }
function sarnane(a, b) {
  const x = sonad(a), y = sonad(b);
  if (!x.length || !y.length) return false;
  const [lyh, pikk] = x.length <= y.length ? [x, y] : [y, x];
  return lyh.every(w => pikk.includes(w));
}
// Viite (id või nimi) järgi rida; nimega mitu vastet -> küsi täpsustust
function leiaRida(list, viide) {
  const v = String(viide || '').trim();
  if (!v) return { viga: 'Tühi viide' };
  const id = list.find(r => r.id === v);
  if (id) return { r: id };
  const n = P.norm(v);
  const sama = list.filter(r => P.norm(r.nimi) === n);
  const ostmata = sama.filter(r => !r.ostetud);
  if (ostmata.length === 1) return { r: ostmata[0] };
  if (sama.length === 1) return { r: sama[0] };
  if (sama.length > 1) return { viga: `„${v}“ on nimekirjas mitu korda — kasuta id-d: ` + sama.map(r => r.id).join(', ') };
  return { viga: `„${v}“ ei ole poenimekirjas` };
}
function vastus(tekst, struktuur, viga) {
  const o = { content: [{ type: 'text', text: tekst }] };
  if (struktuur) o.structuredContent = struktuur;
  if (viga) o.isError = true;
  return o;
}

const tooriistad = {
  async vaata_ostunimekirja(ctx, a) {
    const koik = await read(ctx.lk);
    const naita = a.kaasa_ostetud ? koik : koik.filter(r => !r.ostetud);
    const osta = koik.filter(r => !r.ostetud).length;
    let t = `Pere köök „${ctx.kooginimi}“ — osta veel ${osta} toodet.`;
    if (!naita.length) t += '\nNimekiri on tühi.';
    KAT.forEach(kat => {
      const g = naita.filter(r => r.kategooria === kat);
      if (!g.length) return;
      t += `\n\n${kat}:` + g.map(r => `\n- ${r.ostetud ? '✓ ' : ''}${r.nimi}${kogusTekst(r)}${r.markus ? ' (' + r.markus + ')' : ''} [id: ${r.id}]`).join('');
    });
    return vastus(t, { koogi_nimi: ctx.kooginimi, osta_veel: osta, tooted: naita, kategooriad: KAT });
  },

  async lisa_tooted(ctx, a) {
    const sisend = Array.isArray(a.tooted) ? a.tooted.slice(0, 50) : [];
    if (!sisend.length) return vastus('Lisatavaid tooteid pole.', null, true);
    const praegu = (await read(ctx.lk)).filter(r => !r.ostetud);
    const lisatud = [], olemas = [], sarnased = [], vead = [];
    const toimingud = [], naha = [];
    for (const x of sisend) {
      const nimi = String((x && x.nimi) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!nimi) { vead.push('Tühi nimi'); continue; }
      const n = P.norm(nimi);
      // sama päringu sees kaks korda
      if (naha.some(y => P.norm(y) === n)) continue;
      const sama = praegu.find(r => P.norm(r.nimi) === n);
      if (sama) { olemas.push(sama); continue; }
      if (!a.lisa_ikkagi) {
        const s = praegu.find(r => sarnane(r.nimi, nimi)) || naha.map(y => ({ nimi: y })).find(r => sarnane(r.nimi, nimi));
        if (s) { sarnased.push({ soovitud: nimi, nimekirjas: s.nimi, id: s.id || null }); continue; }
      }
      naha.push(nimi);
      const kogus = typeof x.kogus === 'number' && x.kogus > 0 ? x.kogus : null;
      toimingud.push({
        op_id: opId(), tyyp: 'lisa', id: juhuslik(12),
        valjad: { nimi, kogus, yhik: kogus != null ? String(x.yhik || '') : '', kategooria: KAT.includes(x.kategooria) ? x.kategooria : '', markus: String(x.markus || '') }
      });
    }
    const tul = toimingud.length ? await pere.teeToimingud(ctx, toimingud) : [];
    tul.forEach(r => {
      if (r.ok && r.rida) lisatud.push(rida(r.rida));
      else if (r.ok && r.olemas) olemas.push(rida(r.olemas));
      else vead.push(r.veateade || 'Viga');
    });
    const osad = [];
    if (lisatud.length) osad.push('Lisatud: ' + lisatud.map(r => r.nimi + kogusTekst(r) + ' (' + r.kategooria + ')').join(', ') + '.');
    if (olemas.length) osad.push('Juba nimekirjas (ei lisatud uuesti): ' + olemas.map(r => r.nimi + kogusTekst(r) + ' [id: ' + r.id + ']').join(', ') + '.');
    if (sarnased.length) osad.push('Ei lisatud, sest nimekirjas on sarnane toode: ' + sarnased.map(s => `„${s.soovitud}“ ~ „${s.nimekirjas}“`).join(', ')
      + '. Küsi kasutajalt, kas lisada ikkagi (lisa_ikkagi=true) või muuta olemasolevat.');
    if (vead.length) osad.push('Vead: ' + vead.join('; '));
    return vastus(osad.join('\n') || 'Midagi ei lisatud.', { lisatud, juba_olemas: olemas, sarnased, vead }, !lisatud.length && !olemas.length && !sarnased.length);
  },

  async muuda_toodet(ctx, a) {
    const leitud = leiaRida(await read(ctx.lk), a.toode);
    if (leitud.viga) return vastus(leitud.viga, null, true);
    const v = {};
    if (typeof a.nimi === 'string' && a.nimi.trim()) v.nimi = a.nimi.trim().slice(0, 80);
    if ('kogus' in a) v.kogus = typeof a.kogus === 'number' && a.kogus > 0 ? a.kogus : null;
    if (typeof a.yhik === 'string') v.yhik = a.yhik;
    if (KAT.includes(a.kategooria)) v.kategooria = a.kategooria;
    if (typeof a.markus === 'string') v.markus = a.markus;
    if (!Object.keys(v).length) return vastus('Midagi muuta polnud — anna uus nimi, kogus, ühik, osakond või märkus.', null, true);
    if (v.nimi) {
      const n = P.norm(v.nimi);
      const teine = (await read(ctx.lk)).find(r => r.id !== leitud.r.id && !r.ostetud && P.norm(r.nimi) === n);
      if (teine) return vastus(`„${teine.nimi}“ on juba nimekirjas [id: ${teine.id}] — topeltkirjet ei tehta.`, null, true);
    }
    const [r] = await pere.teeToimingud(ctx, [{ op_id: opId(), tyyp: 'muuda', id: leitud.r.id, valjad: v }]);
    if (!r || !r.ok) return vastus((r && r.veateade) || 'Muutmine ebaõnnestus', null, true);
    const uus = rida(r.rida);
    return vastus(`Muudetud: ${uus.nimi}${kogusTekst(uus)} (${uus.kategooria}).`, { toode: uus });
  },

  async kustuta_tooted(ctx, a) {
    const list = await read(ctx.lk);
    const kust = [], vead = [], toimingud = [];
    for (const viide of (a.tooted || []).slice(0, 50)) {
      const l = leiaRida(list, viide);
      if (l.viga) { vead.push(l.viga); continue; }
      if (toimingud.some(t => t.id === l.r.id)) continue;
      toimingud.push({ op_id: opId(), tyyp: 'kustuta', id: l.r.id });
    }
    const tul = toimingud.length ? await pere.teeToimingud(ctx, toimingud) : [];
    tul.forEach(r => { if (r.ok && r.rida) kust.push(rida(r.rida)); else vead.push(r.veateade || 'Viga'); });
    const t = (kust.length ? 'Kustutatud: ' + kust.map(r => r.nimi).join(', ') + '.' : 'Midagi ei kustutatud.') + (vead.length ? '\nVead: ' + vead.join('; ') : '');
    return vastus(t, { kustutatud: kust, vead }, !kust.length);
  },

  async margi_ostetuks(ctx, a) {
    const ostetud = a.ostetud !== false;
    const list = await read(ctx.lk);
    const tehtud = [], vead = [], toimingud = [];
    for (const viide of (a.tooted || []).slice(0, 50)) {
      const l = leiaRida(list, viide);
      if (l.viga) { vead.push(l.viga); continue; }
      if (toimingud.some(t => t.id === l.r.id)) continue;
      toimingud.push({ op_id: opId(), tyyp: 'ostetud', id: l.r.id, ostetud });
    }
    const tul = toimingud.length ? await pere.teeToimingud(ctx, toimingud) : [];
    tul.forEach(r => { if (r.ok && r.rida) tehtud.push(rida(r.rida)); else vead.push(r.veateade || 'Viga'); });
    const t = (tehtud.length ? (ostetud ? 'Ostetuks märgitud: ' : 'Tagasi ostmata: ') + tehtud.map(r => r.nimi).join(', ') + '.' : 'Midagi ei muudetud.')
      + (vead.length ? '\nVead: ' + vead.join('; ') : '');
    return vastus(t, { muudetud: tehtud, vead }, !tehtud.length);
  }
};

function puudubLuba(req, res) {
  res.set('WWW-Authenticate', `Bearer resource_metadata="${alus(req)}/.well-known/oauth-protected-resource", scope="${ULATUS}"`);
  return res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Logi Royali kontoga sisse' } });
}

async function kasitle(sonum, ctx) {
  const id = sonum.id;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } });
  if (!sonum || sonum.jsonrpc !== '2.0' || typeof sonum.method !== 'string') return err(-32600, 'Vigane päring');
  if (id === undefined || id === null) return null;   // teade (notification) — vastust ei saadeta
  switch (sonum.method) {
    case 'initialize': {
      const soov = sonum.params && sonum.params.protocolVersion;
      return ok({
        protocolVersion: PROTOKOLLID.includes(soov) ? soov : PROTOKOLLID[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'royal-pere-kook', title: 'Royal Pere köök', version: '1.0.0' },
        instructions: 'Pere ühine poenimekiri (Royal Pere köök). Vasta kasutajale tema keeles (tavaliselt eesti keeles). '
          + 'Tooteid lisa ilma koguseta nimena (nt "Piim"), kogus eraldi väljal. Enne kustutamist küsi kinnitust. '
          + 'Kui lisa_tooted ütleb, et sarnane toode on juba olemas, küsi kasutajalt enne lisa_ikkagi=true kasutamist.'
      });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: TOOLS });
    case 'tools/call': {
      const nimi = sonum.params && sonum.params.name;
      const f = tooriistad[nimi];
      if (!f) return err(-32602, 'Tundmatu tööriist: ' + nimi);
      if (ctx.pole_kooki) return ok(vastus('See ühendus ei kehti enam (sind on sellest leibkonnast eemaldatud või kuulud nüüd teise leibkonda). Katkesta ühendus ja ühenda uuesti.', null, true));
      const args = (sonum.params.arguments && typeof sonum.params.arguments === 'object') ? sonum.params.arguments : {};
      try { return ok(await f(ctx, args)); }
      catch (e) { console.error('MCP tööriist', nimi, e.message); return ok(vastus('Serveri viga — proovi uuesti.', null, true)); }
    }
    case 'resources/list': return ok({ resources: [] });
    case 'prompts/list': return ok({ prompts: [] });
    default: return err(-32601, 'Tundmatu meetod: ' + sonum.method);
  }
}

router.post('/mcp', async (req, res) => {
  const ctx = await kontrolliLuba(req);
  if (!ctx) return puudubLuba(req, res);
  if (liigaKiire(req.headers.authorization)) return res.status(429).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Liiga palju päringuid, oota minut' } });
  const keha = req.body;
  res.set('Cache-Control', 'no-store');
  if (Array.isArray(keha)) {
    if (!keha.length || keha.length > 20) return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Vigane päring' } });
    const vastused = (await Promise.all(keha.map(s => kasitle(s || {}, ctx)))).filter(Boolean);
    return vastused.length ? res.json(vastused) : res.status(202).end();
  }
  if (!keha || typeof keha !== 'object') return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Vigane JSON' } });
  const v = await kasitle(keha, ctx);
  return v ? res.json(v) : res.status(202).end();
});
// Serverist kliendi poole voogu ei kasutata (ainult tavalised päringud-vastused)
router.get('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Kasuta POST' } }));
router.delete('/mcp', (req, res) => res.status(405).set('Allow', 'POST').end());

module.exports = router;
module.exports._test = { sarnane, leiaRida, tagasiLubatud };
