// admin-pohi.js — PÕHI: api(), teema, menüü, ettevõtte lehed, kokkuvõte, töötajad, Merekohvik.
// NB! Peab laadima enne admin-moodulid.js ja admin-arved.js faile.
const KUUD = ['Jaanuar','Veebruar','Märts','Aprill','Mai','Juuni','Juuli','August','September','Oktoober','November','Detsember'];
let kõikEttevotted = [];
let TOKEN = localStorage.getItem('adminToken') || '';
setInterval(() => { TOKEN = localStorage.getItem('adminToken') || TOKEN; }, 30000);

// ── LEHESISESED DIALOOGID (kinnitus, teade, tekstiküsimus) ──────────────────
// Brauseri enda confirm()/alert()/prompt() aknad ei avane igas brauseris ega rakenduse-vaates —
// siis katkes tegevus vaikides ja nupp "ei teinud midagi" (nt Taasta, Kustuta, Arhiveeri).
// Seepärast küsitakse kõik kinnitused lehe sees. alert() on suunatud samasse aknasse.
function avaDialoog(tekst, tyyp, vaikimisi) {
  return new Promise(lahenda => {
    const kate = document.createElement('div');
    kate.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px';
    const kast = document.createElement('div');
    kast.setAttribute('role', 'dialog');
    kast.setAttribute('aria-modal', 'true');
    kast.style.cssText = 'background:var(--bg2);border:0.5px solid var(--piir);border-radius:12px;padding:20px;max-width:440px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,0.5)';
    const p = document.createElement('div');
    p.style.cssText = 'font-size:14px;line-height:1.5;color:var(--tekst);white-space:pre-wrap;margin-bottom:16px';
    p.textContent = String(tekst == null ? '' : tekst);
    kast.appendChild(p);
    let sisend = null;
    if (tyyp === 'tekst') {
      sisend = document.createElement('input');
      sisend.type = 'text';
      sisend.value = vaikimisi == null ? '' : String(vaikimisi);
      sisend.style.cssText = 'width:100%;margin-bottom:16px';
      kast.appendChild(sisend);
    }
    const nupud = document.createElement('div');
    nupud.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';
    const katkestus = tyyp === 'tekst' ? null : false;
    const kinnitus = () => (tyyp === 'tekst' ? sisend.value : true);
    function sulge(v) { document.removeEventListener('keydown', klahv, true); kate.remove(); lahenda(v); }
    function klahv(e) {
      if (e.key === 'Escape') { e.stopPropagation(); sulge(katkestus); }
      else if (e.key === 'Enter' && tyyp === 'tekst') { e.preventDefault(); sulge(kinnitus()); }
    }
    if (tyyp !== 'teade') {
      const ei = document.createElement('button');
      ei.type = 'button'; ei.className = 'nupp hall'; ei.textContent = 'Katkesta';
      ei.onclick = () => sulge(katkestus);
      nupud.appendChild(ei);
    }
    const jah = document.createElement('button');
    jah.type = 'button'; jah.className = 'nupp kull';
    jah.textContent = tyyp === 'kysimus' ? 'Jah, kinnita' : 'OK';
    jah.onclick = () => sulge(kinnitus());
    nupud.appendChild(jah);
    kast.appendChild(nupud);
    kate.appendChild(kast);
    kate.addEventListener('click', e => { if (e.target === kate) sulge(katkestus); });
    document.addEventListener('keydown', klahv, true);
    document.body.appendChild(kate);
    (sisend || jah).focus();
    if (sisend) sisend.select();
  });
}
function kysi(tekst) { return avaDialoog(tekst, 'kysimus'); }
function teata(tekst) { return avaDialoog(tekst, 'teade'); }
// Tagastab sisestatud teksti või null, kui katkestati (nagu brauseri prompt()).
function kysiTeksti(tekst, vaikimisi) { return avaDialoog(tekst, 'tekst', vaikimisi); }
window.alert = teata;

// Kuupäev kujul AAAA-KK-PP KOHALIKU aja järgi. Varem kasutati toISOString(), mis arvestab UTC aega:
// Eesti ajavööndis nihkus kuu esimene päev eelmise kuu viimaseks ja kuu viimane päev jäi raportist välja.
function kpISO(d) {
  const kp = d instanceof Date ? d : new Date(d);
  return `${kp.getFullYear()}-${String(kp.getMonth() + 1).padStart(2, '0')}-${String(kp.getDate()).padStart(2, '0')}`;
}

// ── FAILIDE ALLALAADIMINE (raportid, CSV, Excel, ZIP) ────────────────────────
// Fail küsitakse serverist sisselogimise päisega ja salvestatakse brauseri kaudu. Varem avati link,
// mille sees oli admini võti; vea korral nägi kasutaja siis tühja lehte või toorest veateksti.
// Nüüd näidatakse koostamise ajal teadet ja vea korral selget põhjust.
function naitaLaadimist(tekst) {
  let el = document.getElementById('faili-laadimine');
  if (!el) {
    el = document.createElement('div');
    el.id = 'faili-laadimine';
    el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--bg2);color:var(--tekst);border:0.5px solid var(--piir);border-radius:10px;padding:12px 18px;font-size:13px;font-weight:600;z-index:99999;box-shadow:0 10px 30px rgba(0,0,0,0.35)';
    document.body.appendChild(el);
  }
  el.textContent = tekst;
  el.style.display = 'block';
}
function peidaLaadimine() {
  const el = document.getElementById('faili-laadimine');
  if (el) el.style.display = 'none';
}
function salvestaBlob(blob, failiNimi) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = failiNimi;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Safari vajab linki veel hetke pärast klõpsu — kohe tühistades jäi allalaadimine vahel pooleli.
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
}
function failiNimiVastusest(resp, vaikimisi) {
  const cd = resp.headers.get('content-disposition') || '';
  const m = /(?:^|;)\s*filename="?([^";]+)"?/i.exec(cd) || /filename\*=UTF-8''([^;]+)/i.exec(cd);
  if (!m) return vaikimisi;
  try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
}
// Laadib faili alla. opts: { method, body (objekt -> JSON), teade (tekst koostamise ajaks) }.
// Tagastab true, kui fail salvestati.
async function laadiFailServerist(url, vaikimisiNimi, opts = {}) {
  if (window.__failLaadimisel) return false; // topeltklõps ei käivita sama raportit kaks korda
  window.__failLaadimisel = true;
  naitaLaadimist(opts.teade || '⏳ Koostan faili…');
  try {
    const paised = { 'x-session-token': TOKEN };
    const seaded = { method: opts.method || 'GET', headers: paised };
    if (opts.body !== undefined) { paised['Content-Type'] = 'application/json'; seaded.body = JSON.stringify(opts.body); }
    const resp = await fetch(url, seaded);
    if (!resp.ok) {
      let pohjus = '';
      try { const j = await resp.clone().json(); pohjus = j.veateade || j.viga || j.error || ''; } catch (e) {}
      if (resp.status === 401) pohjus = 'Sessioon on aegunud. Palun logi uuesti sisse.';
      throw new Error(pohjus || `Serveri viga (HTTP ${resp.status})`);
    }
    const blob = await resp.blob();
    if (!blob.size) throw new Error('Server tagastas tühja faili');
    salvestaBlob(blob, failiNimiVastusest(resp, vaikimisiNimi));
    return true;
  } catch (err) {
    teata('Faili ei õnnestunud alla laadida.\n\n' + (err && err.message ? err.message : 'Tundmatu viga'));
    return false;
  } finally {
    window.__failLaadimisel = false;
    peidaLaadimine();
  }
}

// ── TÖÖTAJATE VÄRVID (konsistentne värv iga töötaja jaoks, kasutusel graafikus + Kokkuvõttes) ──
const TOOTAJA_VARVID = ['#f97316','#22c55e','#3b82f6','#ec4899','#eab308','#14b8a6','#f43f5e','#a855f7','#06b6d4','#84cc16','#fb7185','#38bdf8'];
function tootajaVarv(id) {
  const n = parseInt(id, 10);
  const i = Number.isFinite(n) ? Math.abs(n) : 0;
  return TOOTAJA_VARVID[i % TOOTAJA_VARVID.length];
}
// ── TÖÖTAJATE PILDID (ainult admin näeb; laetakse /api/admin/tootaja-fotod kaudu) ──
let tootajaFotod = {};       // worker_id -> { foto_url, allikas }
let tootajaFotodNimi = {};   // nimi -> foto_url (varuks, kui andmetes id puudub)
let tootajaFotodLaaditud = false;
async function laadiTootajaFotod(sunni) {
  if (tootajaFotodLaaditud && !sunni) return;
  const r = await api('/api/admin/tootaja-fotod');
  tootajaFotod = {}; tootajaFotodNimi = {};
  if (r && r.ok && Array.isArray(r.fotod)) {
    r.fotod.forEach(f => { tootajaFotod[f.worker_id] = f; if (f.nimi) tootajaFotodNimi[f.nimi] = f.foto_url; });
    tootajaFotodLaaditud = true;
  }
}
function tootajaFotoUrl(w) {
  if (!w) return null;
  if (w.id && tootajaFotod[w.id]) return tootajaFotod[w.id].foto_url;
  return tootajaFotodNimi[w.nimi] || null;
}
// Avatari sisu: pilt, kui on olemas, muidu nime esitäht (nagu varem)
function tootajaAvatar(w) {
  const url = tootajaFotoUrl(w);
  const taht = (w && w.nimi ? w.nimi[0] : '?');
  if (!url) return tmEsc(taht);
  return `<img src="${tmEsc(url)}" alt="" loading="lazy" onerror="this.replaceWith(document.createTextNode('${jsAttr(taht)}'))">`;
}

function tootajaVarvRgb(id) {
  const hex = tootajaVarv(id).replace('#','');
  return [parseInt(hex.slice(0,2),16), parseInt(hex.slice(2,4),16), parseInt(hex.slice(4,6),16)].join(',');
}

// ── TEEMA ────────────────────────────────────────────────────────
function setTeema(teema) {
  document.body.className = 'teema-' + teema;
  localStorage.setItem('adminTeema', teema);
  document.querySelectorAll('.teema-nupp').forEach(b => b.classList.remove('ak'));
  const ak = document.querySelector('.teema-nupp.' + teema);
  if (ak) ak.classList.add('ak');
}
function vahetaTeema() {
  const uus = document.body.classList.contains('teema-tume') ? 'valge' : 'tume';
  setTeema(uus);
}

// ── KASUTAJA MENÜÜ (topbar paremal) ────────────────────────────────
function toggleKasutajaMenuu() {
  document.getElementById('kasutaja-dropdown')?.classList.toggle('avatud');
}
document.addEventListener('click', (e) => {
  const menuu = document.querySelector('.kasutaja-menuu');
  const dropdown = document.getElementById('kasutaja-dropdown');
  if (menuu && dropdown && !menuu.contains(e.target)) dropdown.classList.remove('avatud');
});
(function() {
  // Ainult 2 teemat on nüüd toetatud (hele/tume) — vana salvestatud 'sinine' teema
  // (kolmas, eemaldatud variant) asendub vaikimisi tumeda teemaga.
  let salvestatud = localStorage.getItem('adminTeema') || 'tume';
  if (salvestatud !== 'tume' && salvestatud !== 'valge') salvestatud = 'tume';
  setTeema(salvestatud);
})();

async function api(url, opts = {}) {
  opts.headers = opts.headers || {};
  opts.headers['x-session-token'] = TOKEN;
  if (!(opts.body instanceof FormData)) {
    opts.headers['Content-Type'] = opts.headers['Content-Type'] || 'application/json';
  }
  let r;
  try {
    r = await fetch(url, opts);
  } catch (networkErr) {
    return { ok: false, veateade: 'Võrguviga: ' + networkErr.message };
  }
  const token = r.headers.get('x-session-token');
  if (token) { TOKEN = token; localStorage.setItem('adminToken', token); }
  // Admini sessioon on aegunud (kehtib 14 päeva) või puudub: varem jäi leht lahti ja kõik nimekirjad
  // (müüjad, kliendid, arved) olid lihtsalt tühjad, nagu oleks andmed kadunud. Nüüd suuname sisselogimisele.
  if (r.status === 401) {
    // 401 võib tulla ka aadressilt, mis on mõeldud ainult töötajale — seepärast kontrollime enne
    // väljasuunamist, kas admini sisselogimine on päriselt kadunud (muidu visati admin asjata välja).
    let adminSees = false;
    try {
      const s = await fetch('/api/auth/sessioon', { headers: { 'x-session-token': TOKEN } }).then(x => x.json());
      adminSees = !!(s && s.isAdmin);
    } catch (e) { adminSees = true; } // võrguviga — ära logi välja
    if (adminSees) return { ok: false, veateade: 'Selleks tegevuseks puudub õigus' };
    if (!window.__adminSessioonAegunud) {
      window.__adminSessioonAegunud = true;
      localStorage.removeItem('adminToken');
      window.location = '/admin-login?aegunud=1&tagasi=' + encodeURIComponent(location.pathname + location.search);
    }
    return { ok: false, veateade: 'Sessioon on aegunud. Palun logi uuesti sisse.' };
  }
  try {
    return await r.json();
  } catch (parseErr) {
    // Server ei vastanud JSON-iga (nt endpoint puudub veel serveris, või serveri viga) —
    // varem lasi see vea "vaikselt" katki minna ja terve leht jäi hanguma; nüüd anname selge teate.
    return { ok: false, veateade: `Serveri vastust ei õnnestunud lugeda (HTTP ${r.status}). Kontrolli, kas kõik failid said üles laetud ja Railway on "Active".` };
  }
}

const tabid = document.querySelectorAll('.tab');
const sektsioonid = document.querySelectorAll('.sektsioon');
const TAB_PEALKIRJAD = ['Kokkuvõte','Maksed','Töötajad','Objektid','Tulevased tööd','Fotod','Logi','Raportid','Graafik','Projektid','','X-seeria','Arved','Ettevõtted'];
const ETTEVOTE_GRUPP_ID = { CRAMO: 'grupp-cramo', LIDL: 'grupp-lidl', MUU: 'grupp-muu', MEREKOHVIK: 'grupp-merekohvik' };
const ESITUSHIND_ETTEVOTE = { CRAMO: 25, LIDL: 27 };
let avEttevoteAktiivneNimi = null;

function avEttevoteHub(gruppId, nimi) {
  avaSidebarGrupp(gruppId);
  avaFiltreeritudTab(10, nimi);
}

// ── ETTEVÕTTE LEHT (Cramo/Lidl/Merekohvik/Muu) ────────────────────────────
// Üks koondvaade ettevõtte kohta: DATA (kuupõhine töö tundides+rahas, mis läheb arveks —
// Merekohviku puhul SumUp käive), Objektid, Tulevased tööd ja Arved. Vältimaks 3-4 eraldi
// tabi klikkimist, nagu raamatupidaja soovis.
// ── Lidl projektid (fotode kaustastruktuur) — halduspaneel ettevõtte lehel ──
let lpProjektid = [];
async function lpLaadi() {
  const div = document.getElementById('lp-nimekiri');
  div.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">Laadimine...</div>';
  const [r, kv] = await Promise.all([
    api('/api/kristo/admin/projektid'),
    api('/api/lidl-poed/admin/kokkuvote')
  ]);
  lpProjektid = (r && r.ok && Array.isArray(r.projektid)) ? r.projektid : [];
  const kokkuvote = (kv && kv.ok && kv.kokkuvote) ? kv.kokkuvote : {};
  if (!lpProjektid.length) {
    div.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">Projekte pole veel lisatud</div>';
    await lpLaadiVanad();
    return;
  }
  div.innerHTML = lpProjektid.map(p => {
    const k = kokkuvote[p.id] || { kokku: 0, tehtud: 0 };
    const poeSilt = k.kokku
      ? `🏪 ${k.tehtud}/${k.kokku} poodi`
      : '🏪 Määra poed';
    const tahtaeg = k.tahtaeg ? ` · tähtaeg ${formatKp(k.tahtaeg)}` : '';
    const valmis = k.kokku && k.tehtud >= k.kokku;
    return `
    <div style="display:flex;align-items:center;gap:10px;padding:8px 10px;border-bottom:1px solid var(--piir);flex-wrap:wrap">
      <div style="flex:1;min-width:160px">
        <div style="font-size:13px;${p.aktiivne ? '' : 'color:var(--hall);text-decoration:line-through'}">${escapeHtmlXs(p.nimi)}</div>
        ${k.kokku ? `<div style="font-size:11px;color:${valmis ? 'var(--roheline)' : 'var(--hall)'}">${valmis ? '✓ kõik poed tehtud' : (k.kokku - k.tehtud) + ' poodi veel tegemata'}${tahtaeg}</div>` : ''}
        ${k.kokku ? `<div style="font-size:11px;color:var(--hall)">👷 ${(k.tootajad && k.tootajad.length) ? escapeHtmlXs(k.tootajad.join(', ')) : 'kõik Lidli töötajad'}</div>` : ''}
      </div>
      <button type="button" class="nupp ${k.kokku ? 'outline' : 'kull'}" style="padding:4px 10px;font-size:11px" onclick="lppAva(${p.id})">${poeSilt}</button>
      <label style="display:flex;align-items:center;gap:5px;font-size:11px;color:var(--hall);cursor:pointer">
        <input type="checkbox" ${p.aktiivne ? 'checked' : ''} onchange="lpToggleAktiivne(${p.id}, this.checked)"> aktiivne
      </label>
      <button type="button" class="nupp hall" style="padding:4px 10px;font-size:11px" onclick="lppAva(${p.id})">✏️ Muuda</button>
    </div>`;
  }).join('');
  await lpLaadiVanad();
}

// ── Lidl projekti poed ("Tulevased projektid" töötaja pealehel) ──────────────
// Admin valib, millistes poodides projekt tuleb teha. Töötaja näeb neid pealehel,
// Lidl Eesti fotovaade näitab projekti all ainult neid poode. Pood muutub automaatselt
// "tehtuks", kui töötaja lisab sellele projektile + poele töökirje; käsitsi saab üle kirjutada.
let lppProjektId = null;
let lppPoed = [];
let lppTootajad = [];
let lppKirjeid = 0;
function lppModal() {
  let m = document.getElementById('lppModal');
  if (m) return m;
  m = document.createElement('div');
  m.className = 'tootaja-modal-overlay';
  m.id = 'lppModal';
  m.innerHTML = `
    <div class="tootaja-modal-sisu" style="max-width:640px">
      <div class="tm-hdr"><span id="lpp-pealkiri">✏️ Muuda projekti</span><span class="tm-sulge" onclick="lppSulge()">✕</span></div>
      <div style="padding:14px 16px">
        <div class="vorm-rida col2">
          <div class="vorm-grupp"><label>Projekti nimi</label><input type="text" id="lpp-nimi"></div>
          <div class="vorm-grupp"><label>Staatus</label>
            <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--tekst);cursor:pointer;padding-top:8px">
              <input type="checkbox" id="lpp-aktiivne" style="width:auto;margin:0"> Aktiivne (töötajad näevad ja saavad valida)
            </label>
          </div>
        </div>
        <div class="vorm-rida col2">
          <div class="vorm-grupp"><label>Tähtaeg (vabatahtlik)</label><input type="date" id="lpp-tahtaeg"></div>
          <div class="vorm-grupp"><label>Märkus töötajale (vabatahtlik)</label><input type="text" id="lpp-markus" placeholder="nt. võti poejuhatajalt, töö enne 8:00..."></div>
        </div>
        <div class="vorm-grupp">
          <label>👷 Töötajad, kes seda projekti näevad</label>
          <div id="lpp-tootajad" style="display:flex;flex-wrap:wrap;gap:6px"></div>
          <div id="lpp-tootajad-info" style="font-size:11px;color:var(--hall);margin-top:4px"></div>
        </div>
        <div class="vorm-grupp">
          <label>📷 Töötajad, kes näevad selle projekti pilte</label>
          <div id="lpp-pildid" style="display:flex;flex-wrap:wrap;gap:6px"></div>
          <div style="font-size:11px;color:var(--hall);margin-top:4px">Valitud töötajad näevad Lidl Eesti pildivaates selle projekti kõiki pilte (ka teiste tehtud), projektide ja poodide kaupa. Muuta ega kommenteerida nad ei saa.</div>
        </div>
        <div class="vorm-grupp">
          <label>Kleebi poodide nimekiri (numbrid)</label>
          <div style="display:flex;gap:8px">
            <input type="text" id="lpp-kleebi" placeholder="nt. 623, 604 512 / 518..." style="flex:1">
            <button type="button" class="nupp outline" style="padding:6px 12px;font-size:12px" onclick="lppKleebi()">Märgi</button>
          </div>
          <div id="lpp-kleebi-teade" style="font-size:11px;color:var(--hall);margin-top:4px"></div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;margin:10px 0 8px;flex-wrap:wrap">
          <input type="text" id="lpp-otsi" placeholder="🔍 Otsi poodi..." oninput="lppJoonista()" style="flex:1;min-width:140px">
          <label style="display:flex;align-items:center;gap:5px;font-size:12px;color:var(--tekst2);cursor:pointer">
            <input type="checkbox" id="lpp-ainult-valitud" onchange="lppJoonista()" style="width:auto"> ainult valitud
          </label>
          <span id="lpp-arv" style="font-size:12px;color:var(--hall)"></span>
        </div>
        <div id="lpp-nimekiri" style="max-height:48vh;overflow-y:auto;border:1px solid var(--piir);border-radius:8px"></div>
        <div style="display:flex;gap:8px;margin-top:14px;align-items:center;flex-wrap:wrap">
          <button type="button" class="nupp kull" onclick="lppSalvesta()">💾 Salvesta</button>
          <button type="button" class="nupp hall" onclick="lppValiKoik(false)">Tühjenda poodide valik</button>
          <span id="lpp-teade" style="font-size:12px"></span>
          <button type="button" class="nupp punane" style="margin-left:auto" onclick="lppKustuta()">🗑️ Kustuta projekt</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(m);
  return m;
}
async function lppAva(projektId) {
  lppProjektId = projektId;
  const m = lppModal();
  m.classList.add('avatud');
  document.getElementById('lpp-nimekiri').innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">Laadimine...</div>';
  document.getElementById('lpp-teade').textContent = '';
  document.getElementById('lpp-kleebi-teade').textContent = '';
  document.getElementById('lpp-kleebi').value = '';
  document.getElementById('lpp-otsi').value = '';
  const r = await api(`/api/lidl-poed/admin/${projektId}/poed`);
  if (!r || !r.ok) {
    document.getElementById('lpp-nimekiri').innerHTML = `<div style="padding:16px;text-align:center;color:var(--punane)">${(r && r.veateade) || 'Laadimine ebaõnnestus'}</div>`;
    return;
  }
  document.getElementById('lpp-pealkiri').textContent = '✏️ ' + r.projekt.nimi;
  document.getElementById('lpp-nimi').value = r.projekt.nimi || '';
  document.getElementById('lpp-aktiivne').checked = r.projekt.aktiivne !== false;
  lppKirjeid = r.projekt.kirjeid || 0;
  document.getElementById('lpp-tahtaeg').value = r.projekt.tahtaeg ? String(r.projekt.tahtaeg).split('T')[0] : '';
  document.getElementById('lpp-markus').value = r.projekt.markus || '';
  lppPoed = r.poed;
  lppTootajad = Array.isArray(r.tootajad) ? r.tootajad : [];
  lppJoonistaTootajad();
  lppJoonistaPildid();
  // Kui midagi on juba valitud, näita vaikimisi ainult valitud poode
  document.getElementById('lpp-ainult-valitud').checked = lppPoed.some(p => p.valitud);
  lppJoonista();
}
function lppJoonistaTootajad() {
  const div = document.getElementById('lpp-tootajad');
  const info = document.getElementById('lpp-tootajad-info');
  if (!lppTootajad.length) {
    div.innerHTML = '<span style="font-size:12px;color:var(--hall)">Ühelgi töötajal pole LIDL ettevõtet määratud</span>';
    info.textContent = '';
    return;
  }
  div.innerHTML = lppTootajad.map((w, i) => `
    <label style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;cursor:pointer;font-size:12px;border:1px solid ${w.valitud ? 'var(--sinine)' : 'var(--piir)'};background:${w.valitud ? 'rgba(37,99,235,0.12)' : 'none'};color:var(--tekst)">
      <input type="checkbox" ${w.valitud ? 'checked' : ''} onchange="lppToggleTootaja(${i}, this.checked)" style="width:auto;margin:0">
      ${escapeHtmlXs(w.nimi)}
    </label>`).join('');
  const valitud = lppTootajad.filter(w => w.valitud).length;
  info.innerHTML = valitud
    ? `Projekti näevad ainult ${valitud} valitud töötaja${valitud === 1 ? '' : 't'}.`
    : '<span style="color:var(--oranz)">Kedagi pole valitud — projekti näevad KÕIK Lidli töötajad.</span>';
}
function lppJoonistaPildid() {
  const div = document.getElementById('lpp-pildid');
  if (!lppTootajad.length) {
    div.innerHTML = '<span style="font-size:12px;color:var(--hall)">Ühelgi töötajal pole LIDL ettevõtet määratud</span>';
    return;
  }
  div.innerHTML = lppTootajad.map((w, i) => `
    <label style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;cursor:pointer;font-size:12px;border:1px solid ${w.pildid ? 'var(--kuld)' : 'var(--piir)'};background:${w.pildid ? 'rgba(200,163,71,0.14)' : 'none'};color:var(--tekst)">
      <input type="checkbox" ${w.pildid ? 'checked' : ''} onchange="lppTogglePildid(${i}, this.checked)" style="width:auto;margin:0">
      ${escapeHtmlXs(w.nimi)}
    </label>`).join('');
}
function lppTogglePildid(i, valitud) {
  if (!lppTootajad[i]) return;
  lppTootajad[i].pildid = valitud;
  lppJoonistaPildid();
}
function lppToggleTootaja(i, valitud) {
  if (!lppTootajad[i]) return;
  lppTootajad[i].valitud = valitud;
  lppJoonistaTootajad();
}
function lppSulge() {
  const m = document.getElementById('lppModal');
  if (m) m.classList.remove('avatud');
}
function lppPoeNumber(p) {
  if (p.pood_number) return String(p.pood_number).trim();
  const x = String(p.objekt_nimi || '').match(/^\s*(\d+)/);
  return x ? x[1] : '';
}
function lppJoonista() {
  const otsi = (document.getElementById('lpp-otsi').value || '').toLowerCase().trim();
  const ainultValitud = document.getElementById('lpp-ainult-valitud').checked;
  const valitudArv = lppPoed.filter(p => p.valitud).length;
  document.getElementById('lpp-arv').textContent = `${valitudArv} valitud / ${lppPoed.length} poodi`;
  const list = lppPoed
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => (!ainultValitud || p.valitud) && (!otsi || String(p.objekt_nimi).toLowerCase().includes(otsi)));
  const div = document.getElementById('lpp-nimekiri');
  if (!list.length) {
    div.innerHTML = `<div style="padding:16px;text-align:center;color:var(--hall);font-size:12px">${ainultValitud ? 'Ühtegi poodi pole veel valitud — kleebi nimekiri ülal või eemalda linnuke "ainult valitud"' : 'Ühtegi poodi ei leitud'}</div>`;
    return;
  }
  div.innerHTML = list.map(({ p, i }) => {
    let staatus = '';
    if (p.valitud) {
      const kasitsi = p.kasitsi_tehtud === true ? ' (käsitsi)' : p.kasitsi_tehtud === false ? ' (käsitsi)' : '';
      staatus = p.tehtud
        ? `<span style="font-size:11px;color:var(--roheline);white-space:nowrap">✓ tehtud${kasitsi}${p.viimane_kuupaev ? ' · ' + formatKp(p.viimane_kuupaev) : ''}</span>`
        : `<span style="font-size:11px;color:var(--oranz);white-space:nowrap">⏳ tegemata${kasitsi}</span>`;
      const jargmine = p.tehtud ? 'false' : 'true';
      staatus += ` <button type="button" class="nupp hall" style="padding:3px 8px;font-size:10px" title="Muuda staatust käsitsi" onclick="lppStaatus(${i}, ${jargmine})">${p.tehtud ? '↺ tegemata' : '✓ tehtud'}</button>`;
      if (p.kasitsi_tehtud !== null && p.kasitsi_tehtud !== undefined) {
        staatus += ` <button type="button" class="nupp hall" style="padding:3px 8px;font-size:10px" title="Tagasi automaatseks (töökirjete järgi)" onclick="lppStaatus(${i}, null)">auto</button>`;
      }
    }
    return `
      <label style="display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid var(--piir3);cursor:pointer;${p.valitud ? 'background:var(--bg3)' : ''}">
        <input type="checkbox" ${p.valitud ? 'checked' : ''} onchange="lppToggle(${i}, this.checked)" style="width:auto;flex-shrink:0">
        <span style="flex:1;font-size:13px;color:var(--tekst)">${escapeHtmlXs(p.objekt_nimi)}</span>
        <span onclick="event.preventDefault()" style="display:flex;gap:4px;align-items:center">${staatus}</span>
      </label>`;
  }).join('');
}
function lppToggle(i, valitud) {
  if (!lppPoed[i]) return;
  lppPoed[i].valitud = valitud;
  lppJoonista();
}
async function lppValiKoik(valitud) {
  if (!valitud && !await kysi('Eemaldada kõik poed sellest projektist? (Muudatus jõustub "Salvesta" vajutamisel)')) return;
  lppPoed.forEach(p => { p.valitud = valitud; });
  lppJoonista();
}
// Kleebitud tekstist leitakse kõik numbrid ja märgitakse vastavad poed (poe number või nime algus)
function lppKleebi() {
  const tekst = document.getElementById('lpp-kleebi').value || '';
  const numbrid = (tekst.match(/\d+/g) || []).map(n => String(parseInt(n, 10)));
  const teade = document.getElementById('lpp-kleebi-teade');
  if (!numbrid.length) { teade.textContent = 'Numbreid ei leitud'; return; }
  const leitud = [], puudu = [];
  numbrid.forEach(n => {
    const p = lppPoed.find(x => String(parseInt(lppPoeNumber(x), 10)) === n);
    if (p) { p.valitud = true; leitud.push(n); }
    else puudu.push(n);
  });
  teade.innerHTML = `✓ Märgitud ${leitud.length} poodi` + (puudu.length ? ` · <span style="color:var(--punane)">ei leitud: ${puudu.join(', ')}</span> (lisa need enne Objektide alla)` : '');
  document.getElementById('lpp-ainult-valitud').checked = true;
  lppJoonista();
}
async function lppStaatus(i, kasitsi) {
  const p = lppPoed[i];
  if (!p) return;
  const r = await api(`/api/lidl-poed/admin/${lppProjektId}/staatus/${p.objekt_id}`, {
    method: 'PUT', body: JSON.stringify({ kasitsi })
  });
  if (!r || !r.ok) {
    alert((r && r.veateade) || 'Salvesta enne poodide valik, siis saad staatust muuta');
    return;
  }
  p.kasitsi_tehtud = kasitsi;
  p.tehtud = kasitsi === null ? (p.kirjeid > 0) : kasitsi;
  lppJoonista();
  lpLaadi();
}
async function lppKustuta() {
  const nimi = document.getElementById('lpp-nimi').value;
  if (lppKirjeid > 0) {
    alert(`Projektil "${nimi}" on ${lppKirjeid} töökirjet (koos fotodega), seda ei saa kustutada.\n\nVõta linnuke "Aktiivne" ära ja salvesta — siis kaob projekt töötajate valikust, aga ajalugu ja fotod jäävad alles.`);
    return;
  }
  if (!await kysi(`Kustutada projekt "${nimi}" koos poodide ja töötajate valikuga? Seda ei saa tagasi võtta.`)) return;
  const r = await api(`/api/lidl-poed/admin/${lppProjektId}`, { method: 'DELETE' });
  if (!r || !r.ok) { alert((r && r.veateade) || 'Kustutamine ebaõnnestus'); return; }
  lppSulge();
  lpLaadi();
}
async function lppSalvesta() {
  const teade = document.getElementById('lpp-teade');
  const objekt_ids = lppPoed.filter(p => p.valitud).map(p => p.objekt_id);
  teade.style.color = 'var(--hall)';
  teade.textContent = 'Salvestab...';
  const r = await api(`/api/lidl-poed/admin/${lppProjektId}/poed`, {
    method: 'PUT',
    body: JSON.stringify({
      objekt_ids,
      worker_ids: lppTootajad.filter(w => w.valitud).map(w => w.id),
      pildi_worker_ids: lppTootajad.filter(w => w.pildid).map(w => w.id),
      nimi: document.getElementById('lpp-nimi').value,
      aktiivne: document.getElementById('lpp-aktiivne').checked,
      tahtaeg: document.getElementById('lpp-tahtaeg').value || null,
      markus: document.getElementById('lpp-markus').value || ''
    })
  });
  if (!r || !r.ok) {
    teade.style.color = 'var(--punane)';
    teade.textContent = (r && r.veateade) || 'Salvestamine ebaõnnestus';
    return;
  }
  teade.style.color = 'var(--roheline)';
  teade.textContent = `✓ Salvestatud (${objekt_ids.length} poodi)`;
  await lppAva(lppProjektId);
  document.getElementById('lpp-teade').style.color = 'var(--roheline)';
  document.getElementById('lpp-teade').textContent = `✓ Salvestatud (${objekt_ids.length} poodi)`;
  lpLaadi();
}
async function lpLisaProjekt() {
  const input = document.getElementById('lp-uus-nimi');
  const nimi = input.value.trim();
  if (!nimi) return;
  const r = await api('/api/kristo/admin/projektid', { method: 'POST', body: JSON.stringify({ nimi }) });
  if (r && r.ok) { input.value = ''; await lpLaadi(); }
  else alert((r && r.veateade) || 'Viga lisamisel');
}
async function lpToggleAktiivne(id, aktiivne) {
  await api(`/api/kristo/admin/projektid/${id}`, { method: 'PUT', body: JSON.stringify({ aktiivne }) });
  await lpLaadi();
}
async function lpMuudaNimi(id, vanaNimi) {
  const uus = await kysiTeksti('Uus nimi:', vanaNimi);
  if (!uus || !uus.trim() || uus.trim() === vanaNimi) return;
  const r = await api(`/api/kristo/admin/projektid/${id}`, { method: 'PUT', body: JSON.stringify({ nimi: uus.trim() }) });
  if (r && r.ok) await lpLaadi();
  else alert((r && r.veateade) || 'Viga muutmisel');
}
let lpVanad = [];
async function lpLaadiVanad() {
  const div = document.getElementById('lp-vanad');
  div.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">Laadimine...</div>';
  const r = await api('/api/kristo/admin/vanad-kirjeldused');
  const list = (r && r.ok && Array.isArray(r.kirjeldused)) ? r.kirjeldused : [];
  lpVanad = list;
  if (!list.length) {
    div.innerHTML = '<div style="padding:14px;text-align:center;color:var(--hall);font-size:12px">Kõik fotod on juba projektide alla määratud 🎉</div>';
    return;
  }
  if (!lpProjektid.length) {
    div.innerHTML = '<div style="padding:14px;text-align:center;color:var(--hall);font-size:12px">Lisa enne vähemalt üks projekt ülalt, siis saad siin fotod selle alla määrata.</div>';
    return;
  }
  const valikud = lpProjektid.map(p => `<option value="${p.id}">${p.nimi}</option>`).join('');
  // Hulgi määramine: sama töö on sageli kirjas mitme erineva vabatekstina (trükivead, lisatud märkused).
  // Linnukestega saab need korraga ühe projekti alla koondada, ilma iga rida eraldi klikkimata.
  div.innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;padding:10px;background:var(--bg3);border-radius:8px;margin-bottom:10px;flex-wrap:wrap">
      <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--tekst2);cursor:pointer">
        <input type="checkbox" onchange="lpValiKoikVanad(this.checked)" style="width:auto"> Vali kõik
      </label>
      <span style="font-size:12px;color:var(--hall)">→ määra korraga:</span>
      <select id="lp-bulk-projekt" style="font-size:12px;padding:5px 8px;width:auto">
        <option value="">— vali projekt —</option>${valikud}
      </select>
      <button type="button" class="nupp kull" style="padding:5px 12px;font-size:11px" onclick="lpMaaraValitud()">Määra valitud</button>
      <span id="lp-bulk-teade" style="font-size:12px;color:var(--hall)"></span>
    </div>
  ` + list.map((k, i) => `
    <div style="display:flex;align-items:center;gap:8px;padding:9px 10px;border-bottom:1px solid var(--piir);flex-wrap:wrap">
      <input type="checkbox" class="lp-vana-cb" value="${i}" style="width:auto;flex-shrink:0">
      <div style="flex:1;min-width:160px">
        <div style="font-size:13px;color:var(--tekst)">${escapeHtmlXs(k.kirjeldus)}</div>
        <div style="font-size:11px;color:var(--hall)">${k.piltide_arv} pilti · ${k.poode_arv} pood${k.poode_arv==1?'':'i'} (${escapeHtmlXs(k.poed)})</div>
      </div>
      <select id="lp-vana-sihtmark-${i}" style="font-size:12px;padding:5px 8px">
        <option value="">— vali projekt —</option>
        ${valikud}
      </select>
      <button type="button" class="nupp kull" style="padding:5px 12px;font-size:11px" onclick="lpMaaraVanaProjekt(${i})">Määra</button>
    </div>
  `).join('');
}

function lpValiKoikVanad(checked) {
  document.querySelectorAll('.lp-vana-cb').forEach(cb => cb.checked = checked);
}

// NB: varem anti kirjeldus onclick-atribuudi sisse JSON.stringify'ga — see tekitas jutumärgid
// juba jutumärkides oleva atribuudi sisse, HTML läks katki ja nupp ei teinud midagi.
// Nüüd anname edasi ainult rea indeksi ja loeme teksti lpVanad massiivist.
async function lpMaaraVanaProjekt(i) {
  const kirje = lpVanad[i];
  if (!kirje) { alert('Kirjeldust ei leitud — laadi leht uuesti'); return; }
  const sel = document.getElementById('lp-vana-sihtmark-' + i);
  const projektId = sel ? sel.value : '';
  if (!projektId) { alert('Vali enne projekt'); return; }
  const r = await api('/api/kristo/kirjeldus/maara-projekt', { method: 'PUT', body: JSON.stringify({ kirjeldus: kirje.kirjeldus, projekt_id: projektId }) });
  if (r && r.ok) {
    alert(`✅ ${r.muudetud} kirjet ümber määratud`);
    await lpLaadiVanad();
  } else {
    alert((r && r.veateade) || 'Viga ümbermääramisel');
  }
}

async function lpMaaraValitud() {
  const projektId = document.getElementById('lp-bulk-projekt').value;
  const teade = document.getElementById('lp-bulk-teade');
  if (!projektId) { alert('Vali enne projekt, kuhu valitud read koondada'); return; }
  const valitud = [...document.querySelectorAll('.lp-vana-cb:checked')].map(cb => lpVanad[parseInt(cb.value, 10)]).filter(Boolean);
  if (!valitud.length) { alert('Vali vähemalt üks rida'); return; }
  if (!await kysi(`Koondad ${valitud.length} kirjeldust ühe projekti alla? Seda ei saa tagasi võtta.`)) return;
  let kokku = 0, vigu = 0;
  for (let n = 0; n < valitud.length; n++) {
    if (teade) teade.textContent = `Määran ${n + 1}/${valitud.length}...`;
    const r = await api('/api/kristo/kirjeldus/maara-projekt', { method: 'PUT', body: JSON.stringify({ kirjeldus: valitud[n].kirjeldus, projekt_id: projektId }) });
    if (r && r.ok) kokku += (r.muudetud || 0); else vigu++;
  }
  if (teade) teade.textContent = '';
  alert(`✅ ${kokku} kirjet ümber määratud` + (vigu ? ` · ${vigu} rida ebaõnnestus` : ''));
  await lpLaadiVanad();
}

// ── KRISTO KOMMENTAARID (Lidl fotovaate teavitused) ───────────────────────
let kkViimaneArv = 0;
let kkTeavitusiLubatud = false;
async function kkLaadi() {
  const div = document.getElementById('kk-nimekiri');
  const naitaLahendatud = document.getElementById('kk-naita-lahendatud').checked;
  div.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">Laadimine...</div>';
  const r = await api('/api/kristo/admin/kommentaarid');
  let list = (r && r.ok && Array.isArray(r.kommentaarid)) ? r.kommentaarid : [];
  if (!naitaLahendatud) list = list.filter(k => !k.lahendatud);
  document.getElementById('kk-kaart-arv').textContent = list.length ? `(${list.length})` : '';
  if (!list.length) {
    div.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">Kommentaare pole' + (naitaLahendatud ? '' : ' lahendamata') + '</div>';
  } else {
    div.innerHTML = list.map(k => `
      <div style="display:flex;align-items:flex-start;gap:10px;padding:10px 0;border-bottom:0.5px solid var(--piir2);${k.lahendatud ? 'opacity:0.55' : ''}">
        <div style="flex:1">
          <div style="font-size:12px;color:var(--hall);margin-bottom:2px">🏬 ${tmEsc(k.objekt_nimi)} · ${tmEsc(k.kirjeldus)}</div>
          <div style="font-size:13px">${(k.tekst || '').replace(/</g,'&lt;')}</div>
          <div style="font-size:11px;color:var(--hall);margin-top:4px">${new Date(k.loodud).toLocaleString('et-EE')}${k.lahendatud ? ' · ✅ lahendatud' : ''}</div>
        </div>
        ${!k.lahendatud ? `<button type="button" class="nupp roheline" style="padding:5px 10px;font-size:11px;white-space:nowrap" onclick="kkMargiLahendatuks(${k.id})">✅ Lahendatud</button>` : `<button type="button" class="nupp hall" style="padding:5px 10px;font-size:11px;white-space:nowrap" onclick="kkKustuta(${k.id})">🗑</button>`}
      </div>
    `).join('');
  }
  // Kristo panelist vaadatuna loeme kõik lugemata kommentaarid loetuks — punane märk kaob.
  await api('/api/kristo/admin/kommentaarid/loe-koik', { method: 'PUT' });
  kkUuendaArv();
}
async function kkMargiLahendatuks(id) {
  await api(`/api/kristo/admin/kommentaarid/${id}/lahendatud`, { method: 'PUT' });
  await kkLaadi();
}
async function kkKustuta(id) {
  if (!await kysi('Kustutada see kommentaar?')) return;
  await api(`/api/kristo/admin/kommentaarid/${id}`, { method: 'DELETE' });
  await kkLaadi();
}
function kkAvaPaneel() {
  avEttevoteHub('grupp-lidl', 'LIDL');
  setTimeout(() => {
    const el = document.getElementById('kk-kaart');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  }, 200);
}
function kkLubaTeavitused() {
  if (!('Notification' in window)) { alert('Sinu brauser ei toeta teavitusi'); return; }
  Notification.requestPermission().then(p => {
    kkTeavitusiLubatud = (p === 'granted');
    alert(kkTeavitusiLubatud ? 'Teavitused lubatud ✅' : 'Teavitused pole lubatud');
  });
}
async function kkUuendaArv() {
  const r = await api('/api/kristo/admin/kommentaarid/arv');
  const arv = (r && r.ok) ? r.arv : 0;
  const badge = document.getElementById('kk-badge');
  if (arv > 0) { badge.style.display = 'block'; badge.textContent = arv > 99 ? '99+' : arv; }
  else { badge.style.display = 'none'; }
  document.title = arv > 0 ? `🔴 (${arv}) Admin — Royal Paigaldus` : 'Admin — Royal Paigaldus';
  if (kkTeavitusiLubatud && 'Notification' in window && arv > kkViimaneArv && kkViimaneArv !== 0) {
    new Notification('💬 Uus kommentaar Lidl Eesti vaates', { body: 'Royal Paigaldus adminnis on uus lugemata kommentaar.' });
  }
  kkViimaneArv = arv;
}
setInterval(kkUuendaArv, 45000);

// Ettevõtte lehe "Töötajad" plokk — kes on antud perioodil (Cramo: jooksev kuu, Lidl: alates
// viimasest arvest) sellele ettevõttele tunde teinud, koos avatava töökirjete nimekirjaga
// (sama ▾ muster mis Kokkuvõtte tabelis) — et ei peaks selle jaoks eraldi tabi avama.
function renderEttevoteTootajad(rowList, esitusHind) {
  const kaart = document.getElementById('et-tootajad-kaart');
  const sisu = document.getElementById('et-tootajad-sisu');
  kaart.style.display = '';
  if (!rowList.length) {
    sisu.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">Selle perioodi kohta töökirjeid pole</div>';
    return;
  }
  const perWorker = {};
  rowList.forEach(r => {
    const id = r.worker_id || r.worker_nimi;
    if (!perWorker[id]) perWorker[id] = { id, nimi: r.worker_nimi, tunnid: 0, rows: [] };
    perWorker[id].tunnid += parseFloat(r.tunnid) || 0;
    perWorker[id].rows.push(r);
  });
  const workers = Object.values(perWorker).sort((a, b) => b.tunnid - a.tunnid);
  const kolonniArv = esitusHind ? 4 : 3;
  let html = `<div style="background:var(--bg2);border:0.5px solid var(--piir);border-radius:var(--radius-kaart);overflow:hidden">
    <table><thead><tr style="border-bottom:0.5px solid var(--piir2)">
      <th>Töötaja</th><th style="text-align:right">Tunnid</th>${esitusHind ? '<th style="text-align:right">Summa (km-ga)</th>' : ''}<th></th>
    </tr></thead><tbody>`;
  workers.forEach(w => {
    const safeId = 'et-tj-' + String(w.id).replace(/\s/g, '_');
    const summa = esitusHind ? (w.tunnid * esitusHind * 1.24) : 0;
    const vc = tootajaVarv(w.id);
    html += `<tr id="worker-rida-${safeId}">
      <td style="font-weight:600"><span class="tabel-avatar" style="background:${vc}">${tootajaAvatar(w)}</span>${tmEsc(w.nimi)}</td>
      <td style="text-align:right;color:#5b9cf6">${w.tunnid.toFixed(1)} h</td>
      ${esitusHind ? `<td style="text-align:right;color:#4ade80">${summa.toFixed(2)} €</td>` : ''}
      <td style="text-align:right"><button class="av-tegevus-ikoon" id="kirjed-chevron-${safeId}" onclick="toggleKirjed('${safeId}')" title="Näita töökirjeid"><span class="tj-arhiiv-chevron">▾</span></button></td>
    </tr>
    <tr id="kirjed-${safeId}" style="display:none"><td colspan="${kolonniArv}" style="padding:0 0 8px 0">
      <div style="margin:4px 14px;background:var(--bg3);border-radius:8px;overflow:hidden">
        ${w.rows.map(k => `<div style="display:flex;gap:10px;align-items:center;padding:7px 12px;border-bottom:0.5px solid var(--piir3);font-size:12px">
          <span style="color:var(--hall);min-width:80px">${formatKp(k.kuupaev)}</span>
          <span style="color:var(--tekst3)">${k.objekt_nimi || '—'}</span>
          <span style="color:var(--tekst3)">${(k.algus || '').slice(0,5)}–${(k.lopp || '').slice(0,5)}</span>
          <span style="color:#2563eb;font-weight:600">${parseFloat(k.tunnid).toFixed(1)}h</span>
          ${k.kommentaar ? `<span style="color:var(--hall)">${tmEsc(k.kommentaar)}</span>` : ''}
        </div>`).join('')}
      </div>
    </td></tr>`;
  });
  html += '</tbody></table></div>';
  sisu.innerHTML = html;
}

async function laadiEttevoteLeht(nimi) {
  if (!nimi) return;
  avEttevoteAktiivneNimi = nimi;
  const N = nimi.toUpperCase();
  const e = (kõikEttevotted || []).find(x => (x.nimi || '').toUpperCase() === N);

  document.getElementById('et-objektid-nupp').onclick = () => avaFiltreeritudTab(3, nimi);
  document.getElementById('et-tulevased-nupp').onclick = () => avaFiltreeritudTab(4, nimi);

  // ── Lidl projektid (ainult LIDL ettevõtte lehel) ──
  const lpKaart = document.getElementById('et-lidl-projektid-kaart');
  const kkKaart = document.getElementById('kk-kaart');
  if (N === 'LIDL') {
    lpKaart.style.display = '';
    lpLaadi();
    kkKaart.style.display = '';
    kkLaadi();
  } else {
    lpKaart.style.display = 'none';
    kkKaart.style.display = 'none';
  }

  // ── DATA ──
  const dataPealkiriEl = document.getElementById('et-data-pealkiri');
  const dataSisuEl = document.getElementById('et-data-sisu');
  const tootajadKaartEl = document.getElementById('et-tootajad-kaart');
  tootajadKaartEl.style.display = 'none';
  if (N === 'MEREKOHVIK') {
    dataPealkiriEl.textContent = '📊 DATA — Merekohviku käive (SumUp)';
    const arved = await api('/api/arved');
    const list = (Array.isArray(arved) ? arved : [])
      .filter(a => (a.ostja_nimi || '').toUpperCase() === 'MEREKOHVIK')
      .sort((a, b) => new Date(b.kuupaev) - new Date(a.kuupaev))
      .slice(0, 6);
    dataSisuEl.innerHTML = list.length
      ? '<table><thead><tr><th>Periood</th><th style="text-align:right">Käive brutos</th><th style="text-align:right">Käibemaks</th></tr></thead><tbody>' +
        list.map(a => `<tr><td>${formatKp(a.algus || a.kuupaev)} – ${formatKp(a.lopp || a.kuupaev)}</td><td style="text-align:right">${parseFloat(a.kokku).toFixed(2)} €</td><td style="text-align:right;color:#4ade80">${parseFloat(a.kaibemaks).toFixed(2)} €</td></tr>`).join('') +
        '</tbody></table>'
      : '<div style="padding:16px;text-align:center;color:var(--hall)">SumUp käibekirjeid pole veel lisatud — vt Arved → SumUp aruanne</div>';
  } else if (N === 'LIDL') {
    // Lidl ei ole kuupõhine — arveid esitatakse ebaregulaarselt, seega DATA loeb alati
    // alates viimasest esitatud arvest (selle arve arveldatud perioodi lõpust +1 päev), mitte
    // kalendrikuust. Nii on kohe näha, kui palju on juba tehtud tööd, mis on veel arveldamata.
    dataPealkiriEl.textContent = `📊 DATA — ${nimi} (alates viimasest arvest)`;
    if (!e) {
      dataSisuEl.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">Ettevõtet ei leitud</div>';
    } else {
      const esitusHind = ESITUSHIND_ETTEVOTE[N] || 0;
      const koikArvedLidl = await api('/api/arved');
      const lidlArved = (Array.isArray(koikArvedLidl) ? koikArvedLidl : [])
        .filter(a => a.ettevote_id === e.id || (a.ostja_nimi || '').toUpperCase() === N)
        .sort((a, b) => new Date(b.kuupaev) - new Date(a.kuupaev));
      const viimaneArve = lidlArved[0] || null;
      let algusD;
      if (viimaneArve) {
        algusD = new Date(viimaneArve.lopp || viimaneArve.kuupaev);
        algusD.setDate(algusD.getDate() + 1);
      } else {
        algusD = new Date(2020, 0, 1);
      }
      const algus = kpISO(algusD);
      const lopp = kpISO(new Date());
      const rows = await api(`/api/admin/raport-filter?ettevote_id=${e.id}&algus=${algus}&lopp=${lopp}`);
      const rowList = Array.isArray(rows) ? rows : [];
      const tunnid = rowList.reduce((s, r) => s + (parseFloat(r.tunnid) || 0), 0);
      const summa = esitusHind ? tunnid * esitusHind * 1.24 : 0;
      dataSisuEl.innerHTML =
        `<div style="padding:10px 16px;font-size:12px;color:var(--hall)">${viimaneArve ? `Loetud alates viimasest arvest — ${viimaneArve.number} (${formatKp(viimaneArve.kuupaev)}) · <b style="color:var(--tekst2)">Arveldamata tööd alates ${formatKp(algus)}</b>` : 'Arveid pole veel esitatud — loetud algusest peale'}</div>` +
        '<table><tbody>' +
        `<tr><td>Tunnid (veel arveldamata)</td><td style="text-align:right">${tunnid.toFixed(1)}h</td></tr>` +
        (esitusHind ? `<tr><td>Summa (km-ga, veel saada)</td><td style="text-align:right;color:#4ade80;font-weight:600">${summa.toFixed(2)} €</td></tr>` : '') +
        '</tbody></table>';
      document.getElementById('et-tootajad-pealkiri').textContent = '👷 Töötajad (alates viimasest arvest)';
      renderEttevoteTootajad(rowList, esitusHind);
    }
  } else {
    dataPealkiriEl.textContent = `📊 DATA — ${nimi} kuupõhine töö`;
    if (!e) {
      dataSisuEl.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">Ettevõtet ei leitud</div>';
    } else {
      const esitusHind = ESITUSHIND_ETTEVOTE[N] || 0;
      const t = new Date();
      const kuud = [];
      for (let i = 0; i < 6; i++) {
        const d = new Date(t.getFullYear(), t.getMonth() - i, 1);
        kuud.push({ aasta: d.getFullYear(), kuu: d.getMonth() + 1, nimi: KUUD[d.getMonth()] });
      }
      const tulemused = await Promise.all(kuud.map(k => {
        const algus = `${k.aasta}-${String(k.kuu).padStart(2, '0')}-01`;
        const lopp = kpISO(new Date(k.aasta, k.kuu, 0));
        return api(`/api/admin/raport-filter?ettevote_id=${e.id}&algus=${algus}&lopp=${lopp}`);
      }));
      let html = '<table><thead><tr><th>Kuu</th><th style="text-align:right">Tunnid</th>' + (esitusHind ? '<th style="text-align:right">Summa (km-ga, tuleb arveks)</th>' : '') + '</tr></thead><tbody>';
      kuud.forEach((k, i) => {
        const rows = Array.isArray(tulemused[i]) ? tulemused[i] : [];
        const tunnid = rows.reduce((s, r) => s + (parseFloat(r.tunnid) || 0), 0);
        const summa = esitusHind ? tunnid * esitusHind * 1.24 : 0;
        html += `<tr><td>${k.nimi} ${k.aasta}</td><td style="text-align:right">${tunnid.toFixed(1)}h</td>` + (esitusHind ? `<td style="text-align:right;color:#4ade80">${summa.toFixed(2)} €</td>` : '') + '</tr>';
      });
      html += '</tbody></table>';
      dataSisuEl.innerHTML = html;
      document.getElementById('et-tootajad-pealkiri').textContent = `👷 Töötajad — ${kuud[0].nimi} ${kuud[0].aasta}`;
      renderEttevoteTootajad(Array.isArray(tulemused[0]) ? tulemused[0] : [], esitusHind);
    }
  }

  // ── OBJEKTID ──
  const objektidSisuEl = document.getElementById('et-objektid-sisu');
  if (e) {
    const objektid = await api(`/api/tood/objektid/${e.id}`);
    const list = Array.isArray(objektid) ? objektid.filter(o => o.aktiivne !== false) : [];
    objektidSisuEl.innerHTML = list.length
      ? list.slice(0, 8).map(o => `<div style="padding:8px 0;border-bottom:0.5px solid var(--piir3);font-size:13px">🏗️ ${o.nimi}</div>`).join('')
      : '<div style="padding:16px;text-align:center;color:var(--hall)">Objekte pole</div>';
  } else {
    objektidSisuEl.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall)">—</div>';
  }

  // ── TULEVASED TÖÖD ──
  const tulevasedSisuEl = document.getElementById('et-tulevased-sisu');
  const tulevased = await api('/api/admin/tulevased');
  const taana = new Date(); taana.setHours(0, 0, 0, 0);
  const tList = (Array.isArray(tulevased) ? tulevased : [])
    .filter(t => (t.ettevote_nimi || '').toUpperCase() === N && new Date(t.kuupaev) >= taana)
    .sort((a, b) => new Date(a.kuupaev) - new Date(b.kuupaev))
    .slice(0, 6);
  tulevasedSisuEl.innerHTML = tList.length
    ? tList.map(t => { const d = new Date(t.kuupaev); return `<div style="padding:8px 0;border-bottom:0.5px solid var(--piir3);font-size:13px">📅 ${d.getDate()}.${d.getMonth()+1} — ${t.objekt_nimi || '—'}${t.kirjeldus ? (' · ' + t.kirjeldus) : ''}${(t.failid && t.failid.length) ? ' · 📄 ' + t.failid.length : ''}</div>`; }).join('')
    : '<div style="padding:16px;text-align:center;color:var(--hall)">Tulevasi töid pole</div>';

  // ── ARVED ──
  const arvedSisuEl = document.getElementById('et-arved-sisu');
  const arvedNuppudEl = document.getElementById('et-arved-nupud');
  const koikArved = await api('/api/arved');
  const arvedList = (Array.isArray(koikArved) ? koikArved : [])
    .filter(a => e ? (a.ettevote_id === e.id || (a.ostja_nimi || '').toUpperCase() === N) : (a.ostja_nimi || '').toUpperCase() === N)
    .sort((a, b) => new Date(b.kuupaev) - new Date(a.kuupaev))
    .slice(0, 6);
  arvedSisuEl.innerHTML = arvedList.length
    ? arvedList.map(a => `<div style="padding:8px 0;border-bottom:0.5px solid var(--piir3);font-size:13px">
        <div style="display:flex;justify-content:space-between">
          <span>${a.number} — ${formatKp(a.kuupaev)}</span>
          <span style="font-weight:600">${parseFloat(a.kokku).toFixed(2)} €</span>
        </div>
        <div style="display:flex;justify-content:space-between;margin-top:2px;font-size:11px;color:var(--hall)">
          <span>${a.maksetahtaeg ? ('Tähtaeg: ' + formatKp(a.maksetahtaeg)) : ''}</span>
          <span style="color:${a.staatus==='makstud'?'#4ade80':'#fb923c'}">${a.staatus==='makstud' ? '✅ Makstud' : '⏳ Maksmata'}</span>
        </div>
      </div>`).join('')
    : '<div style="padding:16px;text-align:center;color:var(--hall)">Arveid pole veel</div>';
  arvedNuppudEl.innerHTML = '<button type="button" class="nupp hall" style="font-size:11px;padding:5px 12px" onclick="avatTab(12)">Ava Arved →</button>'
    + (N === 'MEREKOHVIK' ? '<button type="button" class="nupp kull" style="font-size:11px;padding:5px 12px" onclick="avatTab(12)">📥 SumUp aruanne</button>' : '');
}

// ── VAHETA ROLL (kiire sisselogimine töötaja vaatesse ilma PIN-koodita) ──
let vrKoikTootajad = [];
let vrOtsing = '';

async function vrAvaModal() {
  document.getElementById('vrModal').classList.add('avatud');
  const otsiEl = document.getElementById('vr-otsi');
  if (otsiEl) otsiEl.value = '';
  vrOtsing = '';
  document.getElementById('vr-nimekiri').innerHTML = '<div style="padding:20px;text-align:center;color:var(--hall);font-size:13px">Laadimine...</div>';
  // Töötajad JA pereliikmed (aktiivsed, arhiveerimata) — admin saab vaadata ka pereliikme vaadet
  const [r, workers] = await Promise.all([api('/api/admin/inimesed'), api('/api/admin/tootajad')]);
  const nahtud = new Set();
  vrKoikTootajad = [].concat((Array.isArray(workers) ? workers : []).filter(w => w.aktiivne && !w.arhiveeritud),
    (r && Array.isArray(r.inimesed) ? r.inimesed : []).map(p => Object.assign({ aktiivne: true }, p)))
    .filter(w => !nahtud.has(w.id) && nahtud.add(w.id));
  vrRenderList();
}
function vrSuljeModal() {
  document.getElementById('vrModal').classList.remove('avatud');
}
document.getElementById('vrModal')?.addEventListener('click', function(e) { if (e.target === this) vrSuljeModal(); });

function vrOtsiMuutus(v) { vrOtsing = (v || '').toLowerCase(); vrRenderList(); }

function vrRenderList() {
  const div = document.getElementById('vr-nimekiri');
  if (!div) return;
  const list = vrKoikTootajad.filter(w => !vrOtsing || w.nimi.toLowerCase().includes(vrOtsing)).sort((a,b) => a.nimi.localeCompare(b.nimi, 'et'));
  if (!list.length) { div.innerHTML = '<div style="padding:20px;text-align:center;color:var(--hall);font-size:13px">Aktiivseid töötajaid ei leitud</div>'; return; }
  div.innerHTML = list.map(w => {
    const vc = tootajaVarv(w.id || w.nimi);
    return `<div class="tj-arhiiv-rida" style="cursor:pointer" onclick="vrVahetaTootaja(${w.id})">
      <span style="display:flex;align-items:center;gap:10px"><span class="tabel-avatar" style="background:${vc}">${tootajaAvatar(w)}</span><span style="font-weight:600;color:var(--tekst)">${tmEsc(w.nimi)}</span>${w.konto_tyyp === 'pere' ? '<span class="io-silt pere" style="margin-left:2px">Pereliige</span>' : ''}</span>
      <span style="color:var(--hall)">→</span>
    </div>`;
  }).join('');
}

// Admini riba „Vaheta roll“ (vt admin-riba.js) avab /admin?vaheta=1 — siis valik ja uus vaade samas vahekaardis.
const vrSamas = /[?&]vaheta=1\b/.test(location.search);
if (vrSamas) {
  const ava = () => { try { history.replaceState({}, '', location.pathname); } catch (e) {} vrAvaModal(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ava); else setTimeout(ava, 0);
}
async function vrVahetaTootaja(id) {
  if (vrSamas) {
    const r0 = await api(`/api/admin/vaheta-roll/${id}`, { method: 'POST' });
    if (!r0 || !r0.ok) { alert((r0 && r0.veateade) || 'Rolli vahetamine ebaõnnestus'); return; }
    window.location.href = '/tootaja?vaheta_token=' + encodeURIComponent(r0.token);
    return;
  }
  // Safari blokeerib window.open-i, kui see kutsutakse alles pärast serveri vastust (pole enam "kasutaja klikk").
  // Seepärast avame tühja akna KOHE klikiga ja suuname selle aadressile, kui token on käes.
  const aken = window.open('', '_blank');
  if (aken) { try { aken.document.title = 'Vahetan rolli…'; aken.document.body.innerHTML = '<p style="font-family:sans-serif;padding:24px;color:#555">Vahetan rolli…</p>'; } catch (e) {} }
  const r = await api(`/api/admin/vaheta-roll/${id}`, { method: 'POST' });
  if (!r || !r.ok) {
    if (aken) aken.close();
    alert((r && r.veateade) || 'Rolli vahetamine ebaõnnestus');
    return;
  }
  vrSuljeModal();
  const url = '/tootaja?vaheta_token=' + encodeURIComponent(r.token);
  if (aken && !aken.closed) aken.location.href = url;
  else window.location.href = url; // hüpikaknad keelatud — avame samas aknas (admini sisselogimine jääb alles)
}

function avaMobiiliMenuu() {
  document.getElementById('sidebar-el')?.classList.add('avatud');
  document.getElementById('sidebar-varjutus')?.classList.add('avatud');
}
function suljeMobiiliMenuu() {
  document.getElementById('sidebar-el')?.classList.remove('avatud');
  document.getElementById('sidebar-varjutus')?.classList.remove('avatud');
}
function toggleSidebarGrupp(id) {
  const sisu = document.getElementById(id);
  const chevron = document.getElementById('chevron-' + id);
  if (sisu) sisu.classList.toggle('avatud');
  if (chevron) chevron.classList.toggle('avatud');
}
function avaSidebarGrupp(id) {
  const sisu = document.getElementById(id);
  const chevron = document.getElementById('chevron-' + id);
  if (sisu && !sisu.classList.contains('avatud')) { sisu.classList.add('avatud'); chevron.classList.add('avatud'); }
}
function ettevoteIdByNimi(nimi) {
  const e = (kõikEttevotted || []).find(x => (x.nimi || '').toUpperCase() === (nimi || '').toUpperCase());
  return e ? e.id : null;
}
function avaFiltreeritudTab(tabIdx, ettevoteNimi) {
  avatTab(tabIdx, ettevoteNimi);
}

function avatTab(i, ettevoteFilter) {
  suleInimesed(true);
  // Nupud vastavad sektsioonile data-tab atribuudi kaudu (mitte DOM-järjekorra järgi),
  // et külgmenüüs saaks nuppe vabalt ümber järjestada/rühmitada ilma tab-vahetust katki tegemata.
  suljeMobiiliMenuu();
  const filter = (i === 3 || i === 4 || i === 10) ? (ettevoteFilter || null) : null;
  tabid.forEach(t => t.classList.toggle('ak', parseInt(t.dataset.tab, 10) === i));
  sektsioonid.forEach((s,j) => s.classList.toggle('nhtav', i===j));
  if (i === 9) avaSidebarGrupp('grupp-projektid');
  if ((i === 3 || i === 4 || i === 10) && filter && ETTEVOTE_GRUPP_ID[filter.toUpperCase()]) avaSidebarGrupp(ETTEVOTE_GRUPP_ID[filter.toUpperCase()]);
  if (i === 8) avaSidebarGrupp('grupp-merekohvik');
  const pealkiriEl = document.getElementById('topbar-title');
  if (pealkiriEl) {
    if (i === 3) pealkiriEl.textContent = filter ? `${filter} — Objektid` : TAB_PEALKIRJAD[3];
    else if (i === 4) pealkiriEl.textContent = filter ? `${filter} — Tulevased tööd` : TAB_PEALKIRJAD[4];
    else if (i === 10) pealkiriEl.textContent = filter ? filter : 'Ettevõte';
    else pealkiriEl.textContent = TAB_PEALKIRJAD[i] || '';
  }
  if(i===0) { laadiKokkuvote(); if (typeof vtLaadi === 'function') vtLaadi(); }
  if(i===1) { laadiWorkerSelect(); laadiMaksed(); }
  if(i===2) laadiTootajad();
  if(i===3) laadiObjektid(filter);
  if(i===4) { if(kõikEttevotted.length) laadiTTWorkers(filter); else setTimeout(()=>{laadiTTWorkers(filter);},500); laadiTulevasteToodTabel(filter); }
  if(i===5) laadiFotod();
  if(i===6) laadiAuditLogi();
  if(i===7) laadiRaportTab();
  if(i===8) {
    uuendaDefaultKuvamine();
    laadiMerekohvikTootajad().then(() => laadiAdminGraafik());
    const t = new Date();
    const el = document.getElementById('g-lisa-kuupaev');
    if (el) el.value = kpISO(t);
  }
  if(i===9) pkLaadiTab();
  if(i===10) laadiEttevoteLeht(filter);
  if(i===11) xsLaadiTab();
  if(i===12) avArvedLaetud = laadiArved();
  if(i===13) laadiEttevotted();
}

async function init() {
  kõikEttevotted = await api('/api/admin/ettevotted');
  if (!Array.isArray(kõikEttevotted)) { window.location='/admin-login?tagasi=' + encodeURIComponent(location.pathname + location.search); return; }
  const t = new Date();
  const kvKuu = document.getElementById('kv-kuu');
  KUUD.forEach((k,i) => { const o = document.createElement('option'); o.value=i+1; o.textContent=k; if(i===t.getMonth()) o.selected=true; kvKuu.appendChild(o); });
  const kvAasta = document.getElementById('kv-aasta');
  for(let y=t.getFullYear(); y>=t.getFullYear()-2; y--) { const o = document.createElement('option'); o.value=y; o.textContent=y; kvAasta.appendChild(o); }
  document.getElementById('makse-kuupaev').value = kpISO(t);
  document.getElementById('tt-kuupaev').value = kpISO(t);
  document.getElementById('g-admin-paev').value = kpISO(t);
  const gKuu = document.getElementById('g-admin-kuu');
  const gAasta = document.getElementById('g-admin-aasta');
  if (gKuu) { KUUD.forEach((k,i) => { const o = document.createElement('option'); o.value=i+1; o.textContent=k; if(i===t.getMonth()) o.selected=true; gKuu.appendChild(o); }); }
  if (gAasta) { for(let y=t.getFullYear(); y>=t.getFullYear()-1; y--) { const o = document.createElement('option'); o.value=y; o.textContent=y; gAasta.appendChild(o); } }
  const objEttevote = document.getElementById('obj-ettevote');
  kõikEttevotted.forEach(e => { objEttevote.innerHTML += `<option value="${e.id}">${e.nimi}</option>`; });
  taidaTootajaRaportWorkerSelect();
  const trAlgus = document.getElementById('tr-algus');
  const trLopp = document.getElementById('tr-lopp');
  if (trAlgus && trLopp) {
    trAlgus.value = kpISO(new Date(t.getFullYear(), t.getMonth(), 1));
    trLopp.value = kpISO(t);
  }
  laadiKokkuvote();
  kkUuendaArv();
  laadiViimasedTegevused();
  avaKiirlink();
}

// ── TELEFONI KIIRLINGID ──────────────────────────────────────────
// /admin?leht=arved            → Arved
// /admin?leht=arved&lisa=kulu  → Arved + kohe "Lisa kulu" (tšekk/ostuarve) vorm
// /admin?leht=arved&lisa=arve  → Arved + kohe "Uus arve" (müügiarve) vorm
// /admin?leht=lidl             → Lidli leht (projektid, objektid, tulevased tööd jm)
function avaKiirlink() {
  const q = new URLSearchParams(location.search);
  const leht = (q.get('leht') || '').toLowerCase();
  const lisa = (q.get('lisa') || '').toLowerCase();
  if (leht === 'arved') {
    avatTab(12);
    if (lisa === 'kulu') setTimeout(() => avAvaLisaKuluModal(), 300);
    if (lisa === 'arve') setTimeout(() => avAvaUusArveModal(), 300);
  } else if (leht === 'lidl') {
    avEttevoteHub('grupp-lidl', 'LIDL');
  }
}

// ── TÖÖTAJA DETAILRAPORT (Excel) ────────────────────────────────
async function taidaTootajaRaportWorkerSelect() {
  const sel = document.getElementById('tr-worker');
  if (!sel) return;
  const workers = await api('/api/admin/tootajad');
  sel.innerHTML = '';
  workers.filter(w => w.aktiivne).forEach(w => sel.innerHTML += `<option value="${w.id}">${tmEsc(w.nimi)}</option>`);
}

function laadiTootajaRaportExcel() {
  const workerId = document.getElementById('tr-worker').value;
  const algus = document.getElementById('tr-algus').value;
  const lopp = document.getElementById('tr-lopp').value;
  if (!workerId || !algus || !lopp) { alert('Vali töötaja ja periood'); return; }
  if (algus > lopp) { alert('Alguskuupäev peab olema enne lõppkuupäeva'); return; }
  laadiFailServerist(`/api/admin/tootaja-raport-excel?worker_id=${workerId}&algus=${algus}&lopp=${lopp}`, `tootaja_raport_${algus}_${lopp}.xlsx`, { teade: '⏳ Koostan töötaja raportit…' });
}

function laadiKoikTootajadRaportExcel() {
  const algus = document.getElementById('tr-algus').value;
  const lopp = document.getElementById('tr-lopp').value;
  if (!algus || !lopp) { alert('Vali periood'); return; }
  if (algus > lopp) { alert('Alguskuupäev peab olema enne lõppkuupäeva'); return; }
  laadiFailServerist(`/api/admin/koik-tootajad-raport-excel?algus=${algus}&lopp=${lopp}`, `koik_tootajad_raport_${algus}_${lopp}.xlsx`, { teade: '⏳ Koostan kõigi töötajate raportit — see võib võtta veidi aega…' });
}

let dashViimatiLaaditud = [];
let dashOtsing = '';
let dashStaatusFilter = 'kõik';
let dashLehekülg = 1;
const DASH_LEHE_SUURUS = 20;
let dashNaitaTegevuseta = false;

// ── Kokkuvõtte arvud ühest kohast ───────────────────────────────────
// teenitud  = ainult töötunnid × tunnitasu (selle kuu)
// kulud     = kõik muu, mis läheb töötajale maksmisele: km-raha, kirje lisakulu, vabad lisakulud,
//             EDGF, Rally Estonia, X-seeria (= serveri kogusumma − teenitud, nii et midagi ei jää välja)
// kogusumma = teenitud + kulud (selle kuu)
// saldo     = KUMULATIIVNE: kõik teenitud + kulud kuni selle kuu lõpuni − kõik maksed (server: saadaVeel)
//             > 0 → firma võlgneb töötajale, < 0 → töötajale on ette makstud
function dashArvud(w) {
  const tunnid = parseFloat(w.tunnid) || 0;
  const teenitud = parseFloat(w.teenitud) || 0;
  const kogusumma = parseFloat(w.kogusumma != null ? w.kogusumma : w.teenitud) || 0;
  const kulud = Math.max(0, Math.round((kogusumma - teenitud) * 100) / 100);
  const makstud = parseFloat(w.makstud) || 0;
  let saldo = parseFloat(w.saadaVeel) || 0;
  if (Math.abs(saldo) < 0.005) saldo = 0;
  return { tunnid, teenitud, kulud, kogusumma, makstud, saldo };
}
// Töötaja, kellel sel kuul pole tunde, kulusid ega makseid ning saldo on null — tabelis vaikimisi peidus.
function dashOnTegevuseta(w) {
  const a = dashArvud(w);
  return a.tunnid <= 0 && a.kogusumma <= 0 && a.makstud <= 0 && a.saldo === 0;
}
function dashOnAktiivne(w) {
  const a = dashArvud(w);
  return a.tunnid > 0 || a.kogusumma > 0;
}
// Eesti numbrivorming: 2 684,00 € ja 167,8 h
const DASH_EUR_FMT = new Intl.NumberFormat('et-EE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const DASH_EUR0_FMT = new Intl.NumberFormat('et-EE', { maximumFractionDigits: 0 });
const DASH_H_FMT = new Intl.NumberFormat('et-EE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
function fEur(v, margiga) {
  const n = parseFloat(v) || 0;
  return (margiga && n > 0 ? '+' : '') + DASH_EUR_FMT.format(n) + ' €';
}
function fEur0(v) { return DASH_EUR0_FMT.format(parseFloat(v) || 0) + ' €'; }
function fH(v) { return DASH_H_FMT.format(parseFloat(v) || 0) + ' h'; }

async function laadiKokkuvote() {
  const kuu = document.getElementById('kv-kuu').value;
  const aasta = document.getElementById('kv-aasta').value;
  const [andmed] = await Promise.all([
    api(`/api/admin/kokkuvote?aasta=${aasta}&kuu=${kuu}`),
    laadiTootajaFotod()
  ]);
  dashViimatiLaaditud = Array.isArray(andmed) ? andmed : [];
  dashLehekülg = 1;
  kuvaTootajaKaardid(dashViimatiLaaditud);
  renderKokkuvoteTable();
  laadiEmtaKaart(parseInt(kuu, 10), parseInt(aasta, 10));
  kvLukkUuenda(parseInt(aasta, 10), parseInt(kuu, 10));
  laadiKate(aasta, kuu);
  if (typeof paikeNaita === 'function') paikeNaita(dashViimatiLaaditud, parseInt(aasta, 10), parseInt(kuu, 10));
}

// ── EMTA tasu kaart ─────────────────────────────────────────────────
// Käibemaks, mis tuleb valitud kuu eest maksuametile tasuda: müügiarvete KM − ostuarvete/tšekkide KM.
// Kasutab sama arvutust mis Ettevõtted-leht (etArvuta failis admin-ettevotted.js), kõigi
// KM-kohuslaste ettevõtete peale kokku. Tähtaeg on järgmise kuu 20. kuupäev.
async function laadiEmtaKaart(kuu, aasta) {
  const valEl = document.getElementById('stat-emta');
  const subEl = document.getElementById('stat-emta-sub');
  const labelEl = document.getElementById('stat-emta-label');
  const kaart = document.getElementById('stat-emta-kaart');
  if (!valEl || typeof etArvuta !== 'function') return;
  valEl.textContent = '…';
  if (typeof paikeEmta === 'function') paikeEmta(null);
  try {
    const [m, a, s] = await Promise.all([api('/api/arved/muujad'), api('/api/arved'), api('/api/arved/sisse')]);
    etMuujad = (m && Array.isArray(m.muujad)) ? m.muujad : [];
    etArved = Array.isArray(a) ? a : [];
    etSisse = Array.isArray(s) ? s : [];
    etLaetud = true;

    const kohuslased = etMuujad.filter(x => x.km_kohuslane !== false);
    if (!kohuslased.length) {
      labelEl.textContent = 'EMTA tasu';
      valEl.textContent = '—';
      valEl.style.color = 'var(--hall)';
      subEl.textContent = 'KM-kohuslast ettevõtet pole';
      return;
    }
    // Kuu KM (müük − ost) ja eelmiste kuude ülejääk (EMTA ettemaksukonto) — vt etKmSaldo admin-ettevotted.js
    let kuuKm = 0, tasuda = 0, ettemaks = 0, jaak = 0, kmMuuk = 0, kmOst = 0;
    const read = kohuslased.map(x => {
      const r = etArvuta(x.id, aasta, kuu);
      const sd = etKmSaldo(x.id, aasta, kuu);
      kuuKm += sd.kuuKm; tasuda += sd.tasuda; ettemaks += sd.ettemaksAlguses; jaak += sd.ettemaksLopus;
      kmMuuk += r.kmMuuk; kmOst += r.kmOst;
      return `${x.ettevote_nimi}: kuu KM ${sd.kuuKm >= 0 ? '' : '−'}${fEur(Math.abs(sd.kuuKm))}, tasuda ${fEur(sd.tasuda)}`
        + (sd.ettemaksLopus > 0.005 ? `, ettemaksukontole jääb ${fEur(sd.ettemaksLopus)}` : '');
    });
    if (Math.abs(tasuda) < 0.005) tasuda = 0;
    labelEl.textContent = 'EMTA tasu';
    valEl.textContent = fEur(tasuda);
    valEl.style.color = tasuda > 0 ? 'var(--kuld)' : 'var(--roheline)';
    if (typeof paikeEmta === 'function') paikeEmta(tasuda, aasta, kuu);
    let sub = `KM müük ${fEur0(kmMuuk)} − ost ${fEur0(kmOst)}`;
    if (ettemaks > 0.005 && kuuKm > 0) sub += ` · ettemaksust −${fEur0(Math.min(ettemaks, kuuKm))}`;
    if (jaak > 0.005) sub += ` · ettemaksukontole jääb ${fEur0(jaak)}`;
    sub += ` · tähtaeg ${etKmTahtaeg(aasta, kuu)}`;
    subEl.textContent = sub;
    kaart.title = `Käibemaks ${KUUD[kuu-1]} ${aasta}\n` + read.join('\n') + '\n\nVajuta, et avada Ettevõtted → käibemaksu raport';
  } catch (e) {
    valEl.textContent = '—';
    subEl.textContent = 'ei õnnestunud laadida';
  }
}

function dashOtsiMuutus(v) {
  dashOtsing = (v||'').toLowerCase();
  dashLehekülg = 1;
  renderKokkuvoteTable();
  // Otsingukast asub tabeli sees, mis joonistatakse iga tähe järel uuesti — seega väli
  // hävib ja kursor kaob. Anname fookuse kohe tagasi, kursor teksti lõppu.
  const el = document.querySelector('#kokkuvoteKast .tabel-otsi');
  if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}
function dashStaatusMuutus(f) { dashStaatusFilter = f; dashLehekülg = 1; renderKokkuvoteTable(); }
function dashLeheVaheta(delta) { dashLehekülg += delta; renderKokkuvoteTable(); }

function renderKokkuvoteTable() {
  const kuu = document.getElementById('kv-kuu').value;
  const aasta = document.getElementById('kv-aasta').value;
  const div = document.getElementById('kokkuvoteKast');
  const andmed = dashViimatiLaaditud;
  if(!andmed.length) { div.innerHTML='<div style="padding:32px;text-align:center;color:var(--hall)">Selle kuu kirjeid pole</div>'; uuendaStatKaardid([], kuu, aasta); return; }

  uuendaStatKaardid(andmed, kuu, aasta);

  const staatusSildid = { makstud:'Makstud', osaline:'Osaliselt makstud', tasumata:'Tasumata', ettemakse:'Ettemakse' };
  const tegevusetaArv = andmed.filter(dashOnTegevuseta).length;
  let filtreeritud = andmed.filter(w => {
    if (dashOtsing && !w.nimi.toLowerCase().includes(dashOtsing)) return false;
    // Tegevuseta töötajad (pole tunde, kulusid, makseid ega saldot) on vaikimisi peidus,
    // aga otsinguga leiab nad alati üles.
    if (!dashNaitaTegevuseta && !dashOtsing && dashOnTegevuseta(w)) return false;
    if (dashStaatusFilter !== 'kõik') {
      if (saldoStaatus(w).text !== staatusSildid[dashStaatusFilter]) return false;
    }
    return true;
  });

  // Järjestus: 1) kellel on saada (suurim võlg ees), 2) ettemaksuga (suurim ettemaks ees),
  // 3) nullsaldoga töötajad tähestiku järjekorras.
  const dashSaldo = w => dashArvud(w).saldo;
  const dashGrupp = v => v > 0 ? 0 : v < 0 ? 1 : 2;
  filtreeritud.sort((x, y) => {
    const sx = dashSaldo(x), sy = dashSaldo(y);
    const gx = dashGrupp(sx), gy = dashGrupp(sy);
    if (gx !== gy) return gx - gy;
    if (gx === 0 && sx !== sy) return sy - sx;
    if (gx === 1 && sx !== sy) return sx - sy;
    return String(x.nimi).localeCompare(String(y.nimi), "et");
  });

  const kokkuLeheküljed = Math.max(1, Math.ceil(filtreeritud.length / DASH_LEHE_SUURUS));
  if (dashLehekülg > kokkuLeheküljed) dashLehekülg = kokkuLeheküljed;
  const lehelised = filtreeritud.slice((dashLehekülg-1)*DASH_LEHE_SUURUS, dashLehekülg*DASH_LEHE_SUURUS);

  const tegevusetaNupp = tegevusetaArv > 0 && !dashOtsing
    ? `<button type="button" class="dash-tegevuseta-nupp" onclick="dashTegevusetaLylita()">${dashNaitaTegevuseta ? 'Peida tegevuseta' : 'Näita ka tegevuseta'} (${tegevusetaArv})</button>`
    : '';
  const filtriRida = `<div class="tabel-filtri-riba">
    <input type="text" placeholder="🔍 Otsi töötajat..." value="${dashOtsing.replace(/"/g,'&quot;')}" oninput="dashOtsiMuutus(this.value)" class="tabel-otsi">
    <div class="tabel-staatus-pillid">
      ${[['kõik','Kõik'],['makstud','Makstud'],['osaline','Osaliselt'],['tasumata','Tasumata'],['ettemakse','Ettemakse']].map(([f,l]) =>
        `<button type="button" class="dash-staatus-pill${dashStaatusFilter===f?' aktiivne':''}" onclick="dashStaatusMuutus('${f}')">${l}</button>`
      ).join('')}
      ${tegevusetaNupp}
    </div>
  </div>`;

  if (!filtreeritud.length) {
    div.innerHTML = filtriRida + `<div style="padding:32px;text-align:center;color:var(--hall)">Tulemusi ei leitud</div>`;
    return;
  }

  // KOKKU rida = filtreeritud nimekirja (kõigi lehtede) summa, samade reeglitega nagu read.
  let k_tunnid=0, k_teenitud=0, k_kulud=0, k_makstud=0, k_saldo=0;
  filtreeritud.forEach(w => {
    const a = dashArvud(w);
    k_tunnid += a.tunnid; k_teenitud += a.teenitud; k_kulud += a.kulud; k_makstud += a.makstud; k_saldo += a.saldo;
  });

  let html = filtriRida + `<div class="dash-tabel-wrap" style="background:var(--bg2);border:0.5px solid var(--piir);border-radius:var(--radius-kaart);overflow:hidden;margin-bottom:8px">
    <table class="dash-tabel"><thead><tr style="border-bottom:0.5px solid var(--piir2)">
      <th>Töötaja</th><th class="num">Tunnid</th><th class="num">Teenitud</th>
      <th class="num" title="km-raha, lisakulud, EDGF, Rally Estonia, X-seeria">Kulud</th><th class="num">Makstud</th>
      <th class="num" title="Kumulatiivne: kõik teenitud ja kulud kuni selle kuu lõpuni miinus kõik maksed. + = töötajale veel maksta, − = ette makstud">Saldo</th><th>Staatus</th><th></th>
    </tr></thead><tbody>`;
  lehelised.forEach(w => {
    const a = dashArvud(w);
    const tunnid = a.tunnid, teenitud = a.teenitud, makstud = a.makstud, saada = a.saldo, kulud = a.kulud;
    const st = saldoStaatus(w);
    const vc = tootajaVarv(w.id || w.nimi);
    const kuluTitle = kulud > 0 ? ` title="${dashKuluSelgitus(w)}"` : '';
    html += `<tr id="worker-rida-dash${w.id||0}">
      <td class="dash-nimi" style="font-weight:600;cursor:pointer;color:${tunnid>0||kulud>0?'#2563eb':'var(--hall)'}" onclick="avaTootajaModal(${w.id||0}, '${jsAttr(w.nimi)}')">
        <span class="tabel-avatar" style="background:${vc}">${tootajaAvatar(w)}</span>${tmEsc(w.nimi)}
      </td>
      <td class="num" style="color:#5b9cf6">${tunnid>0?fH(tunnid):'—'}</td>
      <td class="num" style="color:#4ade80">${teenitud>0?fEur(teenitud):'—'}</td>
      <td class="num" style="color:#a78bfa"${kuluTitle}>${kulud>0?'+'+fEur(kulud):'—'}</td>
      <td class="num" style="color:var(--hall)">${makstud>0?fEur(makstud):'—'}</td>
      <td class="num" style="color:${saada>0?'#fbbf24':saada<0?'#ef4444':'var(--hall)'}">${saada!==0?fEur(saada, true):'—'}</td>
      <td><span class="staatus-pill ${st.cls}">${st.text}</span></td>
      <td style="text-align:right">${tunnid>0?`<button class="av-tegevus-ikoon" id="kirjed-chevron-dash${w.id||0}" onclick="toggleKirjed('dash${w.id||0}')" title="Näita töökirjeid"><span class="tj-arhiiv-chevron">▾</span></button>`:''}
      </td></tr>
    ${w.kirjed.length?`<tr id="kirjed-dash${w.id||0}" style="display:none"><td colspan="8" style="padding:0 0 8px 0">
      <div style="margin:4px 14px;background:var(--bg3);border-radius:8px;overflow:hidden">
        ${w.kirjed.map(k=>{
          const muudetud = k.muudetud_tootaja;
          const rowStyle = 'display:flex;gap:10px;align-items:center;padding:7px 12px;border-bottom:0.5px solid var(--piir3);font-size:12px'
            + (muudetud ? ';background:rgba(251,191,36,0.14);border-left:3px solid #fbbf24' : '');
          const muudetudTitle = muudetud ? ` title="Töötaja muutis seda kirjet: ${new Date(muudetud).toLocaleString('et-EE')} — vajuta ✏️ MUUDETUD, et näha muudatusi"` : '';
          return `<div style="${rowStyle}"${muudetudTitle}>
          <span style="color:var(--hall);min-width:80px">${formatKp(k.kuupaev)}</span>
          <span style="color:var(--tekst3)">${k.ettevote_nimi}</span>
          <span style="color:var(--hall)">${k.objekt_nimi||'—'}</span>
          <span style="color:var(--tekst3)">${k.algus.slice(0,5)}–${k.lopp.slice(0,5)}</span>
          <span style="color:#2563eb;font-weight:600">${parseFloat(k.tunnid).toFixed(1)}h</span>
          ${muudetud?`<span onclick="event.stopPropagation();naitaKirjeAjalugu(${k.id})" title="Vaata, mida muudeti" style="color:#fbbf24;font-size:10px;font-weight:700;white-space:nowrap;cursor:pointer;text-decoration:underline dotted">✏️ MUUDETUD</span>`:''}
          ${k.ettevote_tyyp==='muu'?`<span style="display:flex;align-items:center;gap:4px">
            <input type="number" value="${k.muu_tunnitasu||''}" placeholder="€/h" step="0.5" min="0"
              style="width:60px;padding:2px 5px;font-size:11px;background:var(--bg2);border:0.5px solid ${k.muu_tunnitasu?'#2563eb':'var(--sisend-piir)'};border-radius:4px;color:var(--tekst)"
              id="muu-tasu-${k.id}">
            <button onclick="salvestaMuuTasu(${k.id})" style="background:#2563eb;border:none;border-radius:4px;padding:2px 6px;font-size:10px;font-weight:700;color:#ffffff;cursor:pointer">✓</button>
          </span>`:`<span style="color:var(--hall)">${k.tunnitasu}€/h</span>`}
          <button onclick='avaaMuutaModal(${tmEsc(JSON.stringify(k))})' style="background:#1a3550;border:none;border-radius:4px;padding:2px 6px;font-size:11px;cursor:pointer">✏️</button>
          <button onclick="adminKustutaKirje(${k.id})" style="background:#3d0a0a;border:none;border-radius:4px;padding:2px 6px;font-size:11px;cursor:pointer">🗑</button>
        </div>`;
        }).join('')}
      </div></td></tr>`:''}`;
  });
  html += `<tr style="border-top:1px solid var(--piir);font-weight:700">
    <td>KOKKU</td>
    <td class="num" style="color:#5b9cf6">${fH(k_tunnid)}</td>
    <td class="num" style="color:#4ade80">${fEur(k_teenitud)}</td>
    <td class="num" style="color:#a78bfa">${k_kulud>0?'+'+fEur(k_kulud):'—'}</td>
    <td class="num" style="color:var(--hall)">${fEur(k_makstud)}</td>
    <td class="num" style="color:${k_saldo>0.004?'#fbbf24':k_saldo<-0.004?'#ef4444':'var(--hall)'}">${fEur(k_saldo, true)}</td>
    <td></td><td></td>
  </tr></tbody></table></div>`;
  if (kokkuLeheküljed > 1) {
    html += `<div class="tabel-pager">
      <button type="button" onclick="dashLeheVaheta(-1)" ${dashLehekülg<=1?'disabled':''}>‹ Eelmine</button>
      <span>Lehekülg ${dashLehekülg} / ${kokkuLeheküljed}</span>
      <button type="button" onclick="dashLeheVaheta(1)" ${dashLehekülg>=kokkuLeheküljed?'disabled':''}>Järgmine ›</button>
    </div>`;
  }
  div.innerHTML = html;
  kvRenderUlevaadeToggle();
}

function dashTegevusetaLylita() { dashNaitaTegevuseta = !dashNaitaTegevuseta; dashLehekülg = 1; renderKokkuvoteTable(); }

// Kulude veeru vihje: millest kulud koosnevad.
function dashKuluSelgitus(w) {
  const osad = [
    ['km-raha', w.km_raha], ['Lisakulu (kirjel)', w.lisakulu], ['Vabad lisakulud', w.vabad_lisakulud],
    ['EDGF', w.edgf], ['Rally Estonia', w.re], ['X-seeria', w.xseeria]
  ].filter(([, v]) => (parseFloat(v) || 0) > 0).map(([n, v]) => `${n}: ${fEur(v)}`);
  return tmEsc(osad.length ? osad.join(' · ') : 'Kulud');
}

let kvUlevaadeAvatud = localStorage.getItem('kvUlevaadeAvatud') !== '0';
function kvToggleUlevaade() {
  kvUlevaadeAvatud = !kvUlevaadeAvatud;
  localStorage.setItem('kvUlevaadeAvatud', kvUlevaadeAvatud ? '1' : '0');
  kvRenderUlevaadeToggle();
}
function kvRenderUlevaadeToggle() {
  const sisu = document.getElementById('kv-ulevaade-sisu');
  const chevron = document.getElementById('kv-ulevaade-chevron');
  if (sisu) sisu.classList.toggle('avatud', kvUlevaadeAvatud);
  if (chevron) chevron.classList.toggle('avatud', kvUlevaadeAvatud);
}

// Staatus põhineb SAMAL kumulatiivsel saldol, mida tabel näitab (mitte ainult selle kuu summadel),
// et staatus ja saldo ei räägiks kunagi vastu.
function saldoStaatus(w) {
  const a = dashArvud(w);
  if (a.saldo > 0) return a.makstud > 0 ? { text: 'Osaliselt makstud', cls: 'oranz' } : { text: 'Tasumata', cls: 'punane' };
  if (a.saldo < 0) return { text: 'Ettemakse', cls: 'sinine' };
  if (a.kogusumma > 0 || a.makstud > 0) return { text: 'Makstud', cls: 'roheline' };
  return { text: '—', cls: 'hall' };
}

const TOP_TOOTAJAID = 12;
function kuvaTootajaKaardid(andmed) {
  const div = document.getElementById('kokkuvote-tootajad-kaardid');
  if (!div) return;
  // Järjestus: kõige rohkem teeninud (koos kuludega) sel kuul ees
  const aktiivsed = (andmed || []).filter(dashOnAktiivne)
    .sort((a,b) => dashArvud(b).kogusumma - dashArvud(a).kogusumma);
  if (!aktiivsed.length) { div.innerHTML = ''; return; }
  const top = aktiivsed.slice(0, TOP_TOOTAJAID);
  div.innerHTML = `<div class="top-tootajad-kaart">
    <div class="top-tootajad-hdr">
      <span>Top töötajad <span style="color:var(--hall);font-weight:500">· ${top.length} enim teeninud</span></span>
      <span class="top-nooled">
        <button type="button" class="top-noole-nupp" onclick="topKeri(-1)" aria-label="Eelmised">‹</button>
        <button type="button" class="top-noole-nupp" onclick="topKeri(1)" aria-label="Järgmised">›</button>
      </span>
    </div>
    <div class="top-tootajad-scroll" id="top-tootajad-scroll">` + top.map((w, i) => {
    const vc = tootajaVarv(w.id || w.nimi);
    const a = dashArvud(w);
    const st = saldoStaatus(w);
    const kuluVihje = a.kulud > 0 ? ` title="Töö ${fEur(a.teenitud)} + kulud ${fEur(a.kulud)}"` : '';
    return `<div class="top-tootaja-kaart" onclick="avaTootajaModal(${w.id||0}, '${jsAttr(w.nimi)}')">
      <div class="top-tootaja-koht">${i+1}.</div>
      <div class="top-tootaja-avatar" style="background:${vc}">${tootajaAvatar(w)}</div>
      <div class="top-tootaja-nimi">${tmEsc(w.nimi)}</div>
      <div class="top-tootaja-info"${kuluVihje}>${fH(a.tunnid)} · ${fEur0(a.kogusumma)}</div>
      <span class="staatus-pill ${st.cls}">${st.text}</span>
    </div>`;
  }).join('') + `</div></div>`;
}

function topKeri(suund) {
  const el = document.getElementById('top-tootajad-scroll');
  if (!el) return;
  el.scrollBy({ left: suund * Math.max(160, el.clientWidth * 0.8), behavior: 'smooth' });
}

// Pildi üleslaadimine töötaja detailvaates. Pilt vähendatakse enne saatmist (max 800px),
// et telefonipildid ei ületaks serveri 10 MB piiri ja üleslaadimine oleks kiire.
async function tjVahendaPilt(fail) {
  try {
    const bmp = await createImageBitmap(fail);
    const max = 800, k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(b => r(b || fail), 'image/jpeg', 0.85));
  } catch (e) { return fail; }
}
async function tjLaeFoto(workerId, input) {
  const fail = input.files && input.files[0];
  if (!fail) return;
  const av = document.querySelector('.tj-detail-avatar');
  if (av) av.style.opacity = '0.5';
  const fd = new FormData();
  fd.append('foto', await tjVahendaPilt(fail), 'foto.jpg');
  const r = await api(`/api/admin/tootajad/${workerId}/foto`, { method: 'POST', body: fd });
  input.value = '';
  if (!r || !r.ok) { if (av) av.style.opacity = ''; alert('Pildi üleslaadimine ebaõnnestus: ' + ((r && r.veateade) || '')); return; }
  await laadiTootajaFotod(true);
  tjRenderDetail();
  if (typeof tjRenderList === 'function') tjRenderList();
  if (dashViimatiLaaditud && dashViimatiLaaditud.length) { kuvaTootajaKaardid(dashViimatiLaaditud); renderKokkuvoteTable(); }
}
async function tjEemaldaFoto(workerId) {
  if (!await kysi('Eemaldada selle töötaja pilt?')) return;
  const r = await api(`/api/admin/tootajad/${workerId}/foto`, { method: 'DELETE' });
  if (!r || !r.ok) { alert('Pildi eemaldamine ebaõnnestus: ' + ((r && r.veateade) || '')); return; }
  await laadiTootajaFotod(true);
  tjRenderDetail();
  if (typeof tjRenderList === 'function') tjRenderList();
  if (dashViimatiLaaditud && dashViimatiLaaditud.length) { kuvaTootajaKaardid(dashViimatiLaaditud); renderKokkuvoteTable(); }
}

// Kõik numbrid tulevad dashArvud()-ist, sama loogikaga mis tabel.
//   Teenitud  = selle kuu töö + kulud (kogusumma)
//   Tasumata  = kumulatiivne: kui palju on töötajatele veel maksta (positiivsete saldode summa)
//   Ettemaks  = kumulatiivne: kui palju on töötajatele ette makstud (negatiivsete saldode summa)
function dashKokku(andmed) {
  const k = { tunnid: 0, kogusumma: 0, makstud: 0, tasumata: 0, ettemaks: 0, tasumataArv: 0, aktiivseid: 0 };
  (andmed || []).forEach(w => {
    const a = dashArvud(w);
    k.tunnid += a.tunnid; k.kogusumma += a.kogusumma; k.makstud += a.makstud;
    if (a.saldo > 0) { k.tasumata += a.saldo; k.tasumataArv++; }
    if (a.saldo < 0) k.ettemaks += -a.saldo;
    if (dashOnAktiivne(w)) k.aktiivseid++;
  });
  return k;
}

async function uuendaKiirkokkuvote(andmed) {
  const div = document.getElementById('dash-kiirkokkuvote');
  if (!div) return;
  const k = dashKokku(andmed);
  let kommentaariRida = '';
  try {
    const kk = await api('/api/kristo/admin/kommentaarid/arv');
    if (kk && typeof kk.arv === 'number') {
      kommentaariRida = `<div class="kiirinfo-rida"><span class="kiirinfo-silt">Lahendamata kommentaarid</span><span class="kiirinfo-val" style="color:${kk.arv>0?'var(--punane)':'var(--tekst)'}">${kk.arv}</span></div>`;
    }
  } catch(e) {}
  div.innerHTML = `
    <div class="kiirinfo-rida"><span class="kiirinfo-silt">Aktiivseid töötajaid</span><span class="kiirinfo-val">${k.aktiivseid}</span></div>
    <div class="kiirinfo-rida"><span class="kiirinfo-silt">Töötunde kokku</span><span class="kiirinfo-val">${fH(k.tunnid)}</span></div>
    <div class="kiirinfo-rida"><span class="kiirinfo-silt">Sel kuul välja makstud</span><span class="kiirinfo-val">${fEur(k.makstud)}</span></div>
    <div class="kiirinfo-rida"><span class="kiirinfo-silt">Töötajatele veel maksta</span><span class="kiirinfo-val" style="color:${k.tasumata>0?'var(--oranz)':'var(--tekst)'}">${fEur(k.tasumata)}</span></div>
    ${k.ettemaks > 0 ? `<div class="kiirinfo-rida"><span class="kiirinfo-silt">Ette makstud</span><span class="kiirinfo-val" style="color:var(--sinine)">${fEur(k.ettemaks)}</span></div>` : ''}
    ${kommentaariRida}`;
}

async function laadiViimasedTegevused() {
  const div = document.getElementById('dash-viimased-tegevused');
  if (!div) return;
  try {
    const d = await api('/api/admin/audit-log');
    if (!Array.isArray(d) || !d.length) { div.innerHTML = '<div style="font-size:12px;color:var(--hall)">Tegevusi pole veel</div>'; return; }
    div.innerHTML = d.slice(0, 6).map(a => {
      const aeg = a.loodud ? new Date(a.loodud).toLocaleString('et-EE', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' }) : '—';
      const tegevusTekst = (typeof AUDIT_TEGEVUSED !== 'undefined' && AUDIT_TEGEVUSED[a.tegevus]) || (a.tegevus ? String(a.tegevus).toLowerCase().replace(/_/g, ' ') : '—');
      return `<div class="tegevus-rida">
        <div class="tegevus-dot" data-nimi="${tmEsc(a.worker_nimi || '')}"></div>
        <div>
          <div class="tegevus-tekst"><b>${escapeHtmlXs(a.worker_nimi || 'Admin')}</b> — ${escapeHtmlXs(tegevusTekst)}</div>
          <div class="tegevus-aeg">${aeg}</div>
        </div>
      </div>`;
    }).join('');
    if (typeof paikeTegevused === 'function') paikeTegevused();
  } catch(e) {
    div.innerHTML = '<div style="font-size:12px;color:var(--hall)">Ei õnnestunud laadida</div>';
  }
}

function uuendaStatKaardid(andmed, kuu, aasta) {
  const kaardid = document.getElementById('stat-kaardid');
  if (!kaardid) return;
  const k = dashKokku(andmed);
  const kuuNimi = (typeof KUUD !== 'undefined' && KUUD[kuu-1]) ? KUUD[kuu-1] : '';

  document.getElementById('stat-tootajaid').textContent = k.aktiivseid;
  document.getElementById('stat-tootajaid-sub').textContent = `${andmed.length} kokku selles nimekirjas`;

  document.getElementById('stat-tunnid').textContent = fH(k.tunnid);
  document.getElementById('stat-tunnid-sub').textContent = `${kuuNimi} ${aasta}`;

  document.getElementById('stat-teenitud').textContent = fEur(k.kogusumma);

  // Tasumata = palju on töötajatele kokku veel maksta (kumulatiivne, sama mis tabeli Saldo veerg)
  const volguEl = document.getElementById('stat-volgu');
  volguEl.textContent = fEur(k.tasumata);
  volguEl.style.color = k.tasumata > 0 ? 'var(--oranz)' : 'var(--tekst)';
  const sub = [k.tasumataArv ? `${k.tasumataArv} töötajale` : 'kõik makstud'];
  if (k.ettemaks > 0) sub.push(`ettemaks ${fEur0(k.ettemaks)}`);
  document.getElementById('stat-volgu-sub').textContent = sub.join(' · ');

  uuendaKiirkokkuvote(andmed);
}

// Tekst onclick="fn('...')" sisse: kaitstud nii JavaScripti kui HTML-i jaoks.
function jsAttr(s) {
  return tmEsc(String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/[\r\n]+/g, ' '));
}
function tmEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
function tmKp(kp) {
  if (!kp) return '—';
  const [a, k, p] = String(kp).slice(0, 10).split('-');
  return `${p}.${k}.${a}`;
}
function tmEur(v, margiga) {
  const n = parseFloat(v) || 0;
  return (margiga && n > 0 ? '+' : '') + n.toFixed(2) + ' €';
}
function tmSaldoVarv(v) {
  const n = parseFloat(v) || 0;
  return n > 0.004 ? '#fbbf24' : n < -0.004 ? '#ef4444' : 'var(--hall)';
}
function tmKuluKlass(liik) {
  return liik === 'EDGF' ? 'l-edgf' : liik === 'Rally Estonia' ? 'l-re' : liik === 'X-seeria' ? 'l-xs' : liik === 'Kilometraaž' ? 'l-km' : '';
}
const TM_TYHI = t => `<div style="color:var(--hall);font-size:13px">${t}</div>`;

async function avaTootajaModal(workerId, workerNimi) {
  const kuu = document.getElementById('kv-kuu').value;
  const aasta = document.getElementById('kv-aasta').value;
  document.getElementById('tm-avatar').innerHTML = tootajaAvatar({ id: workerId, nimi: workerNimi });
  document.getElementById('tm-nimi').textContent = workerNimi;
  document.getElementById('tm-kuu').textContent = KUUD[kuu-1] + ' ' + aasta;
  ['tm-tunnid','tm-teenitud','tm-makstud','tm-saada'].forEach(id => { document.getElementById(id).textContent = '...'; });
  ['tm-saldo-ulevaade','tm-ettevotted','tm-kulud','tm-maksed','tm-liikumine','tm-ajalugu','tm-kirjed'].forEach(id => {
    document.getElementById(id).innerHTML = TM_TYHI('Laadimine...');
  });
  document.getElementById('tm-kulud-kokku').textContent = '';
  document.getElementById('tm-maksed-kokku').textContent = '';
  document.getElementById('tootajaModal').classList.add('avatud');

  const [kokkuvote, detail] = await Promise.all([
    api(`/api/admin/kokkuvote?aasta=${aasta}&kuu=${kuu}`),
    api(`/api/admin/tootaja-kuu?worker_id=${workerId}&aasta=${aasta}&kuu=${kuu}`)
  ]);
  const workerData = Array.isArray(kokkuvote) ? (kokkuvote.find(w => String(w.id) === String(workerId)) || kokkuvote.find(w => w.nimi === workerNimi)) : null;
  // api() tagastab vea korral { ok:false, veateade } — seda ei tohi käsitleda andmetena
  const d = (detail && !detail.viga && detail.ok !== false) ? detail : null;

  // ── Ülemised numbrid ──
  const tunnid = workerData ? parseFloat(workerData.tunnid) : 0;
  const teenitud = workerData ? parseFloat(workerData.teenitud) : 0;
  const makstud = d ? d.makstud : (workerData ? parseFloat(workerData.makstud) : 0);
  const saada = d ? d.loppsaldo : (workerData ? parseFloat(workerData.saadaVeel) : 0);
  document.getElementById('tm-tunnid').textContent = tunnid.toFixed(1) + ' h';
  document.getElementById('tm-teenitud').textContent = teenitud.toFixed(2) + ' €';
  document.getElementById('tm-makstud').textContent = makstud.toFixed(2) + ' €';
  const saadaEl = document.getElementById('tm-saada');
  saadaEl.textContent = tmEur(saada, true);
  saadaEl.style.color = tmSaldoVarv(saada);

  // ── Saldo ülevaade ──
  if (d) {
    document.getElementById('tm-saldo-ulevaade').innerHTML = `
      <div class="tm-saldo-rida"><span>Algsaldo (eelmistest kuudest üle tulnud)</span><span style="color:${tmSaldoVarv(d.algsaldo)};font-weight:600">${tmEur(d.algsaldo, true)}</span></div>
      <div class="tm-saldo-rida"><span>+ Töötasu sel kuul</span><span style="color:#4ade80">${tmEur(d.too)}</span></div>
      <div class="tm-saldo-rida"><span>+ Kulud sel kuul</span><span style="color:#f59e0b">${tmEur(d.kulud_kokku)}</span></div>
      <div class="tm-saldo-rida"><span>− Makstud sel kuul</span><span style="color:#94a3b8">−${(parseFloat(d.makstud)||0).toFixed(2)} €</span></div>
      <div class="tm-saldo-rida lopp"><span>${d.loppsaldo < -0.004 ? 'Ettemaks (makstud rohkem)' : 'Saldo kuu lõpus (veel maksta)'}</span><span style="color:${tmSaldoVarv(d.loppsaldo)}">${tmEur(d.loppsaldo, true)}</span></div>`;
  } else {
    document.getElementById('tm-saldo-ulevaade').innerHTML = TM_TYHI('Saldo andmeid ei õnnestunud laadida' + (detail && detail.viga ? ': ' + tmEsc(detail.viga) : ''));
  }

  // ── Ettevõttepõhine jaotus + töökirjed ──
  if (!workerData || !workerData.kirjed || !workerData.kirjed.length) {
    document.getElementById('tm-ettevotted').innerHTML = TM_TYHI('Töökirjeid pole');
    document.getElementById('tm-kirjed').innerHTML = TM_TYHI('Kirjeid pole');
  } else {
    const ettevotteGrupp = {};
    workerData.kirjed.forEach(k => {
      const e = k.ettevote_nimi;
      if (!ettevotteGrupp[e]) ettevotteGrupp[e] = { tunnid: 0, summa: 0, tyyp: k.ettevote_tyyp };
      ettevotteGrupp[e].tunnid += parseFloat(k.tunnid);
      ettevotteGrupp[e].summa += parseFloat(k.tunnid) * parseFloat(k.tunnitasu || 0);
    });
    document.getElementById('tm-ettevotted').innerHTML = Object.entries(ettevotteGrupp).map(([nimi, data]) => {
      const tyyp = (data.tyyp || 'muu').toLowerCase();
      return `<div class="tm-ettevote-rida"><span class="tm-ettevote-badge badge-${tyyp}">${tmEsc(nimi)}</span><span style="color:var(--tekst3);font-size:13px">${data.tunnid.toFixed(1)} h</span><span style="color:#4ade80;font-size:13px;margin-left:auto">${data.summa.toFixed(2)} €</span></div>`;
    }).join('');
    document.getElementById('tm-kirjed').innerHTML = workerData.kirjed.map(k => {
      const tyyp = (k.ettevote_tyyp || 'muu').toLowerCase();
      const summa = parseFloat(k.tunnid) * parseFloat(k.tunnitasu || 0);
      const muudetud = k.muudetud_tootaja;
      const rowStyle = muudetud ? ' style="background:rgba(251,191,36,0.14);border-left:3px solid #fbbf24"' : '';
      const muudetudTitle = muudetud ? ` title="Töötaja muutis seda kirjet: ${new Date(muudetud).toLocaleString('et-EE')} — vajuta ✏️ MUUDETUD, et näha muudatusi"` : '';
      const muudetudBadge = muudetud ? `<span onclick="event.stopPropagation();naitaKirjeAjalugu(${k.id})" title="Vaata, mida muudeti" style="color:#fbbf24;font-size:9px;font-weight:700;white-space:nowrap;cursor:pointer;text-decoration:underline dotted">✏️ MUUDETUD</span>` : '';
      return `<div class="tm-kirje-rida"${rowStyle}${muudetudTitle}><span style="color:var(--hall);min-width:75px">${formatKp(k.kuupaev)}</span><span class="tm-ettevote-badge badge-${tyyp}" style="font-size:9px">${tmEsc(k.ettevote_nimi)}</span><span style="color:var(--tekst3)">${tmEsc(k.objekt_nimi || '—')}</span><span style="color:var(--tekst3)">${k.algus.slice(0,5)}–${k.lopp.slice(0,5)}</span><span style="color:#2563eb;font-weight:600">${parseFloat(k.tunnid).toFixed(1)}h</span>${muudetudBadge}<span style="color:#4ade80;margin-left:auto">${summa.toFixed(2)}€</span></div>`;
    }).join('');
  }

  if (!d) {
    ['tm-kulud','tm-maksed','tm-liikumine','tm-ajalugu'].forEach(id => { document.getElementById(id).innerHTML = TM_TYHI('Andmed puuduvad'); });
    return;
  }

  // ── Kulud ──
  document.getElementById('tm-kulud-kokku').textContent = d.kulud.length ? tmEur(d.kulud_kokku) : '';
  document.getElementById('tm-kulud').innerHTML = d.kulud.length ? d.kulud.map(k => `
    <div class="tm-kulu-rida">
      <span style="color:var(--hall);min-width:78px;font-size:12px">${tmKp(k.kuupaev)}</span>
      <span class="tm-kulu-liik ${tmKuluKlass(k.liik)}">${tmEsc(k.liik)}</span>
      <div style="flex:1;min-width:0">
        <div style="color:var(--tekst)">${tmEsc(k.selgitus || '—')}</div>
        ${k.lisainfo ? `<div style="font-size:11px;color:var(--hall)">${tmEsc(k.lisainfo)}</div>` : ''}
      </div>
      <span style="color:#f59e0b;font-weight:700;white-space:nowrap">${tmEur(k.summa)}</span>
    </div>`).join('') : TM_TYHI('Selle kuu kulusid pole');

  // ── Maksed ──
  document.getElementById('tm-maksed-kokku').textContent = d.maksed.length ? tmEur(d.makstud) : '';
  document.getElementById('tm-maksed').innerHTML = d.maksed.length ? d.maksed.map(m => `
    <div class="tm-makse-rida">
      <div>
        <div style="color:var(--tekst)">Makstud ${tmKp(m.kuupaev)}</div>
        ${(m.kommentaar || m.ettevote_nimi) ? `<div style="font-size:11px;color:var(--hall)">${tmEsc([m.kommentaar, m.ettevote_nimi].filter(Boolean).join(' · '))}</div>` : ''}
      </div>
      <div style="color:#4ade80;font-weight:700">${tmEur(m.summa)}</div>
    </div>`).join('') : TM_TYHI('Selle kuu makseid pole');

  // ── Saldo jooksev liikumine ──
  const liikRead = d.liikumine.map(s => {
    const varv = s.tyyp === 'makse' ? '#94a3b8' : s.tyyp === 'kulu' ? '#f59e0b' : '#4ade80';
    const summaTekst = s.summa < 0 ? '−' + Math.abs(s.summa).toFixed(2) + ' €' : '+' + s.summa.toFixed(2) + ' €';
    return `<tr><td>${tmKp(s.kuupaev)}</td><td class="kirj">${tmEsc(s.kirjeldus)}</td><td style="color:${varv}">${summaTekst}</td><td style="color:${tmSaldoVarv(s.saldo)};font-weight:600">${tmEur(s.saldo, true)}</td></tr>`;
  }).join('');
  document.getElementById('tm-liikumine').innerHTML = `
    <div class="tm-tabel-wrap"><table class="tm-tabel">
      <thead><tr><th>Kuupäev</th><th style="text-align:left">Kirjeldus</th><th>Summa</th><th>Saldo</th></tr></thead>
      <tbody>
        <tr><td>—</td><td class="kirj" style="color:var(--hall)">Algsaldo kuu alguses</td><td></td><td style="color:${tmSaldoVarv(d.algsaldo)};font-weight:600">${tmEur(d.algsaldo, true)}</td></tr>
        ${liikRead || '<tr><td></td><td class="kirj" style="color:var(--hall)">Sel kuul liikumisi pole</td><td></td><td></td></tr>'}
        <tr class="valitud"><td></td><td class="kirj">Saldo kuu lõpus</td><td></td><td style="color:${tmSaldoVarv(d.loppsaldo)}">${tmEur(d.loppsaldo, true)}</td></tr>
      </tbody>
    </table></div>`;

  // ── Saldo kuude kaupa ──
  const valitudVoti = `${aasta}-${String(kuu).padStart(2,'0')}`;
  document.getElementById('tm-ajalugu').innerHTML = d.ajalugu.length ? `
    <div class="tm-tabel-wrap"><table class="tm-tabel">
      <thead><tr><th>Kuu</th><th>Algsaldo</th><th>Töötasu</th><th>Kulud</th><th>Makstud</th><th>Saldo</th></tr></thead>
      <tbody>${d.ajalugu.map(r => {
        const [a, k] = r.kuu.split('-');
        return `<tr class="${r.kuu === valitudVoti ? 'valitud' : ''}"><td>${KUUD[parseInt(k,10)-1]} ${a}</td><td>${tmEur(r.algsaldo)}</td><td style="color:#4ade80">${tmEur(r.too)}</td><td style="color:#f59e0b">${tmEur(r.kulud)}</td><td style="color:#94a3b8">${tmEur(r.makstud)}</td><td style="color:${tmSaldoVarv(r.saldo)};font-weight:600">${tmEur(r.saldo, true)}</td></tr>`;
      }).join('')}</tbody>
    </table></div>
    <div style="font-size:11px;color:var(--hall);margin-top:8px">Viimased 12 aktiivset kuud kuni valitud kuuni. Positiivne saldo = veel maksta, negatiivne = ettemaks.</div>` : TM_TYHI('Ajalugu pole');
}

function sulgeTootajaModal() { document.getElementById('tootajaModal').classList.remove('avatud'); }
document.getElementById('tootajaModal').addEventListener('click', function(e) { if (e.target === this) sulgeTootajaModal(); });

function toggleKirjed(nimi) {
  const el = document.getElementById('kirjed-'+nimi);
  if (!el) return;
  const visible = el.style.display !== 'none';
  el.style.display = visible ? 'none' : 'table-row';
  const btn = document.getElementById('kirjed-chevron-'+nimi);
  if (btn) {
    const chev = btn.querySelector('.tj-arhiiv-chevron');
    if (chev) chev.classList.toggle('avatud', !visible);
  }
}

function laadiCSV(e) {
  e.preventDefault();
  const kuu = document.getElementById('kv-kuu').value;
  const aasta = document.getElementById('kv-aasta').value;
  laadiFailServerist(`/api/admin/raport-csv?aasta=${aasta}&kuu=${kuu}`, `raport-${aasta}-${String(kuu).padStart(2,'0')}.csv`, { teade: '⏳ Koostan CSV raportit…' });
}

// ── TÖÖTAJAD (master-detail) ────────────────────────────────────
let tjKoikTootajad = [];
let tjKoikTootajadEttevotted = {};
let tjKoikXs = {};
let tjKoikArved = {};
let tjKoikOmaarved = {};
let tjOtsing = '';
let tjEttevoteFilter = 'kõik';
let tjStaatusFilter = 'aktiivsed';
let tjValitudId = null;
let tjDetailTab = 'ulevaade';
let tjLehekylg = 1;
let tjArhiivAvatud = false;
const TJ_LEHE_SUURUS = 8;

const TJ_SVG_USERS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><circle cx="17" cy="9" r="2.6"/><path d="M15.2 14.2c2.6.3 4.8 2.2 4.8 5.3"/></svg>';
const TJ_SVG_FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>';
const TJ_SVG_SHIELD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M12 3l7 3v6c0 4.4-3 8-7 9-4-1-7-4.6-7-9V6z"/></svg>';
const TJ_SVG_RECEIPT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="9" y1="12" x2="15" y2="12"/></svg>';

async function laadiTootajad() {
  const [workers, xsList, arvedList, omaarvedList] = await Promise.all([
    api('/api/admin/tootajad'),
    // (pildid laetakse paralleelselt; tulemus läheb globaalsesse tootajaFotod muutujasse)
    api('/api/xseeria/admin/lubatud'),
    api('/api/arved/admin/lubatud'),
    api('/api/omaarved/admin/lubatud'),
    laadiTootajaFotod()
  ]);
  tjKoikTootajad = Array.isArray(workers) ? workers : [];
  tjKoikXs = {}; if (Array.isArray(xsList)) xsList.forEach(w => tjKoikXs[w.id] = !!w.lubatud);
  tjKoikArved = {}; if (Array.isArray(arvedList)) arvedList.forEach(w => tjKoikArved[w.id] = !!w.lubatud);
  tjKoikOmaarved = {}; if (Array.isArray(omaarvedList)) omaarvedList.forEach(w => tjKoikOmaarved[w.id] = !!w.lubatud);
  tjKoikTootajadEttevotted = {};
  await Promise.all(tjKoikTootajad.map(async w => {
    const we = await api(`/api/admin/tootaja-ettevotted/${w.id}`);
    tjKoikTootajadEttevotted[w.id] = Array.isArray(we) ? we.map(x => ({ ettevote_id: x.ettevote_id, tunnitasu: x.tunnitasu })) : [];
  }));
  const filterSelect = document.getElementById('tj-ettevote-filter');
  if (filterSelect) {
    const praegune = filterSelect.value;
    filterSelect.innerHTML = '<option value="kõik">Kõik ettevõtted</option>' +
      kõikEttevotted.map(e => `<option value="${e.id}">${e.nimi}</option>`).join('');
    filterSelect.value = praegune || 'kõik';
  }
  if (tjValitudId && !tjKoikTootajad.find(w => w.id === tjValitudId)) tjValitudId = null;
  tjRenderStatid();
  tjRenderList();
  tjRenderDetail();
}

function tjRenderStatid() {
  const div = document.getElementById('tj-stat-rida');
  if (!div) return;
  const mitteArhiveeritud = tjKoikTootajad.filter(w => !w.arhiveeritud);
  const aktiivsed = mitteArhiveeritud.filter(w => w.aktiivne).length;
  const kokku = mitteArhiveeritud.length;
  let seoseidKokku = 0;
  Object.values(tjKoikTootajadEttevotted).forEach(we => seoseidKokku += we.length);
  const xsKokku = Object.values(tjKoikXs).filter(Boolean).length;
  const arveKokku = tjKoikTootajad.filter(w => tjKoikArved[w.id] || tjKoikOmaarved[w.id]).length;
  div.innerHTML = `
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(37,99,235,.12);color:var(--sinine)">${TJ_SVG_USERS}</div>
      <div><div class="stat-kaart-label">Aktiivseid töötajaid</div><div class="stat-kaart-val">${aktiivsed}</div><div class="stat-kaart-sub">${kokku} kokku nimekirjas</div></div>
    </div>
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(18,166,106,.14);color:var(--roheline)">${TJ_SVG_FOLDER}</div>
      <div><div class="stat-kaart-label">Projekti seoseid</div><div class="stat-kaart-val">${seoseidKokku}</div><div class="stat-kaart-sub">Kokku kõigi töötajatega</div></div>
    </div>
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(37,99,235,.12);color:var(--sinine)">${TJ_SVG_SHIELD}</div>
      <div><div class="stat-kaart-label">X-seeria ligipääsuga</div><div class="stat-kaart-val">${xsKokku}</div><div class="stat-kaart-sub">&nbsp;</div></div>
    </div>
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(229,154,22,.14);color:var(--oranz)">${TJ_SVG_RECEIPT}</div>
      <div><div class="stat-kaart-label">Arvete ligipääsuga</div><div class="stat-kaart-val">${arveKokku}</div><div class="stat-kaart-sub">&nbsp;</div></div>
    </div>`;
}

function tjOtsiMuutus(v) { tjOtsing = (v||'').toLowerCase(); tjLehekylg = 1; tjRenderList(); }
function tjFiltriMuutus() {
  tjEttevoteFilter = document.getElementById('tj-ettevote-filter').value;
  tjStaatusFilter = document.getElementById('tj-staatus-filter').value;
  tjLehekylg = 1;
  tjRenderList();
}
function tjLeheVaheta(delta) { tjLehekylg += delta; tjRenderList(); }
function tjLylitaLisaVorm() {
  const el = document.getElementById('tj-lisa-vorm');
  el.style.display = el.style.display === 'none' ? 'block' : 'none';
}

function tjRenderList() {
  const listDiv = document.getElementById('tj-nimekiri');
  const pagerDiv = document.getElementById('tj-pager');
  if (!listDiv) return;
  let list = tjKoikTootajad.filter(w => {
    if (w.arhiveeritud) return false;
    if (tjOtsing && !(w.nimi.toLowerCase().includes(tjOtsing) || (w.pin||'').toLowerCase().includes(tjOtsing))) return false;
    if (tjStaatusFilter === 'aktiivsed' && !w.aktiivne) return false;
    if (tjStaatusFilter === 'mitteaktiivsed' && w.aktiivne) return false;
    if (tjEttevoteFilter !== 'kõik') {
      const we = tjKoikTootajadEttevotted[w.id] || [];
      if (!we.some(x => String(x.ettevote_id) === String(tjEttevoteFilter))) return false;
    }
    return true;
  }).sort((a,b) => a.nimi.localeCompare(b.nimi, 'et'));

  tjRenderArhiiv();

  const kokkuLeheküljed = Math.max(1, Math.ceil(list.length / TJ_LEHE_SUURUS));
  if (tjLehekylg > kokkuLeheküljed) tjLehekylg = kokkuLeheküljed;
  const lehelised = list.slice((tjLehekylg-1)*TJ_LEHE_SUURUS, tjLehekylg*TJ_LEHE_SUURUS);

  if (!list.length) {
    listDiv.innerHTML = '<div style="padding:32px;text-align:center;color:var(--hall)">Töötajaid ei leitud</div>';
    pagerDiv.innerHTML = '';
    return;
  }

  listDiv.innerHTML = `<table><thead><tr style="border-bottom:0.5px solid var(--piir2)">
      <th>Töötaja</th><th>PIN</th><th>Projektid</th><th>Staatus</th><th></th>
    </tr></thead><tbody>` + lehelised.map(w => {
    const we = tjKoikTootajadEttevotted[w.id] || [];
    const nimed = we.map(x => (kõikEttevotted.find(e=>e.id===x.ettevote_id)||{}).nimi).filter(Boolean);
    const vc = tootajaVarv(w.id || w.nimi);
    const onXs = !!tjKoikXs[w.id];
    return `<tr class="tj-tabeli-rida${tjValitudId===w.id?' aktiivne-valik':''}" onclick="tjValiTootaja(${w.id})">
      <td style="font-weight:600"><span class="tabel-avatar" style="background:${vc}">${tootajaAvatar(w)}</span>${tmEsc(w.nimi)}</td>
      <td style="color:var(--hall);font-size:12px">${pinPeidetud(w.pin)}</td>
      <td>${nimed.length ? nimed.slice(0,2).map(n=>`<span class="tj-badge">${n}</span>`).join('') + (nimed.length>2?`<span class="tj-badge">+${nimed.length-2}</span>`:'') : '<span style="color:var(--hall);font-size:11px">—</span>'}${onXs?'<span class="tj-badge" style="color:var(--sinine)">🥏 X-seeria</span>':''}</td>
      <td><span class="staatus-pill ${w.aktiivne?'roheline':'hall'}">${w.aktiivne?'Aktiivne':'Mitteaktiivne'}</span></td>
      <td style="text-align:right;color:var(--hall)">›</td>
    </tr>`;
  }).join('') + `</tbody></table>`;

  pagerDiv.innerHTML = kokkuLeheküljed > 1 ? `
      <button type="button" onclick="tjLeheVaheta(-1)" ${tjLehekylg<=1?'disabled':''}>‹ Eelmine</button>
      <span>Lehekülg ${tjLehekylg} / ${kokkuLeheküljed}</span>
      <button type="button" onclick="tjLeheVaheta(1)" ${tjLehekylg>=kokkuLeheküljed?'disabled':''}>Järgmine ›</button>` : '';
}

function tjToggleArhiiv() {
  tjArhiivAvatud = !tjArhiivAvatud;
  const sisu = document.getElementById('tj-arhiiv-sisu');
  const chevron = document.getElementById('tj-arhiiv-chevron');
  if (sisu) sisu.classList.toggle('avatud', tjArhiivAvatud);
  if (chevron) chevron.classList.toggle('avatud', tjArhiivAvatud);
}

function tjRenderArhiiv() {
  const sisu = document.getElementById('tj-arhiiv-sisu');
  const arvEl = document.getElementById('tj-arhiiv-arv');
  if (!sisu) return;
  const arhiveeritud = tjKoikTootajad.filter(w => w.arhiveeritud).sort((a,b) => a.nimi.localeCompare(b.nimi, 'et'));
  if (arvEl) arvEl.textContent = arhiveeritud.length;
  if (!arhiveeritud.length) {
    sisu.innerHTML = '<div style="padding:16px;text-align:center;color:var(--hall);font-size:12px">Arhiveeritud töötajaid pole</div>';
    return;
  }
  sisu.innerHTML = arhiveeritud.map(w => `
    <div class="tj-arhiiv-rida">
      <span class="tj-arhiiv-nimi" style="cursor:pointer" onclick="tjValiTootaja(${w.id})">${tmEsc(w.nimi)}</span>
      <button type="button" class="nupp hall" style="font-size:11px;padding:5px 10px" onclick="event.stopPropagation();tjTaastaTootaja(${w.id})">↩ Taasta</button>
    </div>`).join('');
}

async function tjTaastaTootaja(id) {
  if (!await kysi('Taastad selle töötaja aktiivsete töötajate nimekirja?\n\nTa saab oma PIN-koodiga kohe uuesti sisse logida.')) return;
  await api(`/api/admin/tootajad/${id}/arhiveeri`, { method: 'PUT', body: JSON.stringify({ arhiveeritud: false }) });
  await laadiTootajad();
}

function tjValiTootaja(id) {
  tjValitudId = id;
  tjDetailTab = 'ulevaade';
  tjRenderList();
  tjRenderDetail();
}

function tjVahetaDetailTab(tab) {
  tjDetailTab = tab;
  tjRenderDetail();
}

function tjRenderDetail() {
  const div = document.getElementById('tj-detail-sisu');
  if (!div) return;
  if (!tjValitudId) { div.innerHTML = '<div style="padding:60px 20px;text-align:center;color:var(--hall)">Vali töötaja nimekirjast, et näha detaile</div>'; return; }
  const w = tjKoikTootajad.find(x => x.id === tjValitudId);
  if (!w) { tjValitudId = null; div.innerHTML = '<div style="padding:60px 20px;text-align:center;color:var(--hall)">Vali töötaja nimekirjast, et näha detaile</div>'; return; }
  const we = tjKoikTootajadEttevotted[w.id] || [];
  const vc = tootajaVarv(w.id || w.nimi);
  div.innerHTML = `
    <div class="tj-detail-hdr">
      <div class="tj-detail-avatar tj-foto-muuda" style="background:${vc}" onclick="document.getElementById('tj-foto-input').click()" title="Lisa / muuda pilti (näeb ainult admin)">${tootajaAvatar(w)}<span class="tj-foto-kaamera">📷</span></div>
      <input type="file" id="tj-foto-input" accept="image/*" style="display:none" onchange="tjLaeFoto(${w.id}, this)">
      <div style="flex:1;min-width:0">
        <div style="font-size:16px;font-weight:700;color:var(--tekst)">${tmEsc(w.nimi)}${w.arhiveeritud ? '<span class="tj-badge" style="margin-left:8px;color:var(--hall)">📦 Arhiveeritud</span>' : ''}</div>
        <div style="font-size:12px;color:var(--hall)">Töötaja profiil${(tootajaFotod[w.id] && tootajaFotod[w.id].allikas === 'admin') ? ` · <a href="#" class="tj-foto-eemalda" style="color:var(--hall)" onclick="event.preventDefault();tjEemaldaFoto(${w.id})">Eemalda pilt</a>` : (tootajaFotod[w.id] ? ' · pilt Padelist' : '')}</div>
      </div>
      ${w.arhiveeritud
        ? `<button type="button" class="nupp hall" style="font-size:12px;padding:6px 12px" onclick="tjTaastaTootaja(${w.id})">↩ Taasta</button>`
        : `<button type="button" class="nupp hall" style="font-size:12px;padding:6px 12px" onclick="tjArhiveeriTootaja()">📦 Arhiveeri</button>`}
      <button type="button" class="tj-more-nupp" onclick="tjKustutaTootaja()" title="Kustuta töötaja jäädavalt">🗑</button>
    </div>
    <div class="tj-detail-tabs">
      <button type="button" class="tj-detail-tab ${tjDetailTab==='ulevaade'?'aktiivne':''}" onclick="tjVahetaDetailTab('ulevaade')">Ülevaade</button>
      <button type="button" class="tj-detail-tab ${tjDetailTab==='projektid'?'aktiivne':''}" onclick="tjVahetaDetailTab('projektid')">Projektid</button>
      <button type="button" class="tj-detail-tab ${tjDetailTab==='moodulid'?'aktiivne':''}" onclick="tjVahetaDetailTab('moodulid')">Moodulid</button>
      <button type="button" class="tj-detail-tab ${tjDetailTab==='ajalugu'?'aktiivne':''}" onclick="tjVahetaDetailTab('ajalugu')">Ajalugu</button>
    </div>
    <div id="tj-detail-tab-sisu">${tjRenderDetailTabSisu(w, we)}</div>
  `;
  if (tjDetailTab === 'ajalugu') tjLaadiAjalugu(w.id);
  if (tjDetailTab === 'moodulid') tjLaadiMoodulid(w.id);
}

function tjRenderDetailTabSisu(w, we) {
  if (tjDetailTab === 'ulevaade') {
    const onXs = !!tjKoikXs[w.id], onArved = !!tjKoikArved[w.id], onOmaarved = !!tjKoikOmaarved[w.id];
    return `
      <div class="tj-info-tiilid">
        <div class="tj-info-tiil"><div class="tj-info-tiil-silt">PIN-kood</div><div class="tj-info-tiil-val">${pinPeidetud(w.pin)}</div></div>
        <div class="tj-info-tiil"><div class="tj-info-tiil-silt">Staatus</div><div class="tj-info-tiil-val" style="color:${w.aktiivne?'var(--roheline)':'var(--hall)'}">${w.aktiivne?'Aktiivne':'Mitteaktiivne'}</div></div>
        <div class="tj-info-tiil"><div class="tj-info-tiil-silt">Registreeritud</div><div class="tj-info-tiil-val" style="font-size:12px">${w.loodud ? new Date(w.loodud).toLocaleDateString('et-EE') : '—'}</div></div>
        <div class="tj-info-tiil"><div class="tj-info-tiil-silt">Ettevõtte seoseid</div><div class="tj-info-tiil-val">${we.length}</div></div>
      </div>
      <div class="tj-sektsioon-pealkiri">Andmed</div>
      <div class="vorm-rida col2">
        <div class="vorm-grupp"><label>Nimi</label><input type="text" id="tj-e-nimi" value="${tmEsc(w.nimi)}"></div>
        <div class="vorm-grupp"><label>PIN-kood</label><input type="text" id="tj-e-pin" value="${w.pin}" maxlength="6"></div>
      </div>
      <div class="vorm-rida">
        <div class="vorm-grupp"><label>Email</label><input type="email" id="tj-e-email" value="${(w.email||'').replace(/"/g,'&quot;')}" placeholder="email"></div>
      </div>
      <div class="tj-sektsioon-pealkiri">Ligipääsud</div>
      <div class="tj-ligipaas-rida">
        <span>✅ Aktiivne (saab tootaja.html-i sisse logida)</span>
        <label class="toggle-switch"><input type="checkbox" id="tj-e-aktiivne" ${w.aktiivne?'checked':''}><span class="toggle-slider"></span></label>
      </div>
      <div class="tj-ligipaas-rida">
        <span>🥏 X-seeria (võistlused, kulude sisestus)</span>
        <label class="toggle-switch"><input type="checkbox" ${onXs?'checked':''} onchange="tjToggleXs(${w.id}, this.checked)"><span class="toggle-slider"></span></label>
      </div>
      <div class="tj-ligipaas-rida">
        <span>🧾 Minu Arved (isiklik arvete moodul)</span>
        <label class="toggle-switch"><input type="checkbox" ${onOmaarved?'checked':''} onchange="tjToggleOmaarved(${w.id}, this.checked)"><span class="toggle-slider"></span></label>
      </div>
      <div class="tj-ligipaas-rida">
        <span>👤 Kogu ettevõtte arved (raamatupidaja täisligipääs)</span>
        <label class="toggle-switch"><input type="checkbox" ${onArved?'checked':''} onchange="tjToggleArved(${w.id}, this.checked)"><span class="toggle-slider"></span></label>
      </div>
      <div class="teade" id="tj-detail-teade" style="margin-top:10px"></div>
      <div style="display:flex;gap:10px;margin-top:14px">
        <button class="nupp kull" style="flex:1" onclick="tjSalvestaTootaja()">💾 Salvesta muudatused</button>
        <button class="nupp hall" onclick="tjLylitaAktiivsus()">${w.aktiivne?'⏸ Deaktiveeri':'▶ Aktiveeri'}</button>
      </div>`;
  }
  if (tjDetailTab === 'projektid') {
    return `
      <div class="tj-sektsioon-pealkiri">Ettevõtted ja tunnitasud</div>
      <div style="font-size:11px;color:var(--hall);margin-bottom:10px">Salvestub automaatselt</div>
      ${kõikEttevotted.map(e => {
        const rec = we.find(x => x.ettevote_id === e.id);
        const onMaara = !!rec;
        const tasu = rec ? rec.tunnitasu : '';
        const isEdgf = e.tyyp === 'edgf';
        const varv = ETTEVOTE_TYYP_VARV[e.tyyp] || '#888';
        return `<div class="ettevote-rida">
          <div class="ettevote-rida-vasak">
            <span class="ettevote-dot" style="background:${varv}"></span>
            <span class="ettevote-nimi">${e.nimi}</span>
          </div>
          <div class="ettevote-rida-parem">
            ${isEdgf
              ? `<span style="font-size:11px;color:var(--hall);font-style:italic">kulupõhine</span>`
              : `<input type="number" id="et-${w.id}-${e.id}" class="ettevote-tasu-input" value="${tasu}" placeholder="€/h" step="0.5" ${onMaara?'':'disabled'} onchange="uuendaEttevoteTasu(${w.id}, ${e.id})">`
            }
            <label class="toggle-switch">
              <input type="checkbox" id="ec-${w.id}-${e.id}" ${onMaara?'checked':''} onchange="toggleEttevote(${w.id}, ${e.id}, this, ${isEdgf})">
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>`;
      }).join('')}`;
  }
  if (tjDetailTab === 'moodulid') {
    return `<div id="tj-moodulid-sisu"><div style="padding:24px;text-align:center;color:var(--hall)">Laadimine...</div></div>`;
  }
  return `<div id="tj-ajalugu-sisu"><div style="padding:24px;text-align:center;color:var(--hall)">Laadimine...</div></div>`;
}

// Töötaja ligipääsud lisamoodulitele ühes kohas. Iga rida lülitab sama ligipääsu, mida saab muuta ka
// vastava mooduli enda lehel (X-seeria, Padel, Arved jne) — eraldi õiguste süsteemi siin ei ole.
// Varem küsis see vaheleht serverist aadresse, mida polnud olemas, ja jäi tühjaks.
const TJ_MOODULID = [
  { kood: 'xseeria',  nimi: 'X-seeria',                          grupp: 'Projektid', api: '/api/xseeria/admin/lubatud' },
  { kood: 'edgf',     nimi: 'EDGF kulud',                        grupp: 'Projektid', api: '/api/edgf/admin/lubatud' },
  { kood: 're',       nimi: 'Rally Estonia kulud',               grupp: 'Projektid', api: '/api/re/admin/lubatud' },
  { kood: 'telje10',  nimi: 'Telje 10 tšekid (AI loeb, töötaja märgib read)', grupp: 'Projektid', api: '/api/remont/admin/lubatud' },
  { kood: 'arved',    nimi: 'Arved (raamatupidaja vaade)',       grupp: 'Arved',     api: '/api/arved/admin/lubatud' },
  { kood: 'omaarved', nimi: 'Minu arved (oma ettevõtte arved)',  grupp: 'Arved',     api: '/api/omaarved/admin/lubatud' },
  { kood: 'padel',    nimi: 'Padel',                             grupp: 'Vaba aeg',  api: '/api/padel/admin/lubatud' }
];
async function tjLaadiMoodulid(workerId) {
  const div = document.getElementById('tj-moodulid-sisu');
  if (!div) return;
  // Iga mooduli ligipääsunimekiri + projektide nimekiri korraga
  const [vastused, projR] = await Promise.all([
    Promise.all(TJ_MOODULID.map(m => api(m.api))),
    api('/api/projektid/admin/projektid')
  ]);
  const read = TJ_MOODULID.map((m, i) => {
    const nimekiri = Array.isArray(vastused[i]) ? vastused[i] : null;
    const mina = nimekiri ? nimekiri.find(w => w.id === workerId) : null;
    return { ...m, viga: !nimekiri, lubatud: !!(mina && mina.lubatud) };
  });
  const projektid = (projR && Array.isArray(projR.projektid)) ? projR.projektid.filter(p => p.aktiivne !== false) : [];
  const projLubatud = await Promise.all(projektid.map(p => api(`/api/projektid/admin/${p.id}/lubatud`)));
  projektid.forEach((p, i) => {
    const nimekiri = Array.isArray(projLubatud[i]) ? projLubatud[i] : null;
    const mina = nimekiri ? nimekiri.find(w => w.id === workerId) : null;
    read.push({ kood: 'projekt-' + p.id, nimi: `${p.ikoon || '📁'} ${p.nimi}`, grupp: 'Kuluprojektid', api: `/api/projektid/admin/${p.id}/lubatud`, viga: !nimekiri, lubatud: !!(mina && mina.lubatud) });
  });
  if (document.getElementById('tj-moodulid-sisu') !== div) return; // vahepeal valiti teine töötaja/vaheleht
  tjMoodulidRead = read;
  const LOPPENUD_MOODULID = ['edgf', 're'];
  const grupid = {};
  read.forEach((m, i) => {
    if (LOPPENUD_MOODULID.includes(m.kood) && !m.lubatud && !m.viga) return;
    (grupid[m.grupp] = grupid[m.grupp] || []).push({ ...m, idx: i });
  });
  div.innerHTML = Object.entries(grupid).map(([grupp, moodulid]) => `
    <div class="tj-sektsioon-pealkiri">${tmEsc(grupp)}</div>
    ${moodulid.map(m => `
      <div class="tj-ligipaas-rida">
        <span>${tmEsc(m.nimi)}${m.viga ? ' <span style="font-size:11px;color:var(--punane)">(ei saanud laadida)</span>' : ''}</span>
        <label class="toggle-switch"><input type="checkbox" ${m.lubatud ? 'checked' : ''} ${m.viga ? 'disabled' : ''} onchange="tjMuudaMooduliOigus(${workerId}, ${m.idx}, this)"><span class="toggle-slider"></span></label>
      </div>
    `).join('')}
  `).join('') + '<div style="font-size:11px;color:var(--hall);padding:10px 0 0">Muudatus salvestub kohe. Ligipääs tähendab, et töötaja näeb seda moodulit oma vaates.</div>';
}
let tjMoodulidRead = [];

async function tjMuudaMooduliOigus(workerId, idx, lyliti) {
  const m = tjMoodulidRead[idx];
  if (!m) return;
  const lubatud = lyliti.checked;
  const r = await api(`${m.api}/${workerId}`, { method: 'POST', body: JSON.stringify({ lubatud }) });
  if (!r || r.ok === false) {
    lyliti.checked = !lubatud; // salvestamine ebaõnnestus -> lüliti tagasi
    teata('Ligipääsu muutmine ebaõnnestus' + (r && r.veateade ? ': ' + r.veateade : ''));
  }
}

async function tjLaadiAjalugu(workerId) {
  const div = document.getElementById('tj-ajalugu-sisu');
  if (!div) return;
  try {
    const d = await api('/api/admin/audit-log');
    const omad = (Array.isArray(d) ? d : []).filter(a => a.worker_id === workerId).slice(0, 30);
    if (!omad.length) { div.innerHTML = '<div style="padding:24px;text-align:center;color:var(--hall)">Selle töötaja kohta pole veel ajalugu</div>'; return; }
    div.innerHTML = omad.map(a => {
      const aeg = a.loodud ? new Date(a.loodud).toLocaleString('et-EE', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' }) : '—';
      const tegevusTekst = (typeof AUDIT_TEGEVUSED !== 'undefined' && AUDIT_TEGEVUSED[a.tegevus]) || (a.tegevus ? String(a.tegevus).toLowerCase().replace(/_/g, ' ') : '—');
      return `<div class="tegevus-rida"><div class="tegevus-dot"></div><div><div class="tegevus-tekst">${escapeHtmlXs(tegevusTekst)}</div><div class="tegevus-aeg">${aeg}</div></div></div>`;
    }).join('');
  } catch(e) {
    div.innerHTML = '<div style="padding:24px;text-align:center;color:var(--hall)">Ei õnnestunud laadida</div>';
  }
}

async function tjToggleXs(workerId, lubatud) {
  await api(`/api/xseeria/admin/lubatud/${workerId}`, { method: 'POST', body: JSON.stringify({ lubatud }) });
  tjKoikXs[workerId] = lubatud;
  tjRenderStatid(); tjRenderList();
}
async function tjToggleArved(workerId, lubatud) {
  await api(`/api/arved/admin/lubatud/${workerId}`, { method: 'POST', body: JSON.stringify({ lubatud }) });
  tjKoikArved[workerId] = lubatud;
  tjRenderStatid();
}
async function tjToggleOmaarved(workerId, lubatud) {
  await api(`/api/omaarved/admin/lubatud/${workerId}`, { method: 'POST', body: JSON.stringify({ lubatud }) });
  tjKoikOmaarved[workerId] = lubatud;
  tjRenderStatid();
}

async function tjSalvestaTootaja() {
  const id = tjValitudId;
  if (!id) return;
  const nimi = document.getElementById('tj-e-nimi').value;
  const pin = document.getElementById('tj-e-pin').value;
  const email = document.getElementById('tj-e-email').value;
  const aktiivne = document.getElementById('tj-e-aktiivne').checked;
  if (!nimi || !pin) { naitaTeade('tj-detail-teade','viga','Nimi ja PIN on kohustuslikud'); return; }
  const r = await api(`/api/admin/tootajad/${id}`, { method:'PUT', body: JSON.stringify({ nimi, pin, aktiivne, email }) });
  if (r && r.ok === false) { naitaTeade('tj-detail-teade','viga', r.veateade || 'Salvestamine ebaõnnestus'); return; }
  await laadiTootajad();
  naitaTeade('tj-detail-teade','ok','✅ Salvestatud');
}

async function tjLylitaAktiivsus() {
  const id = tjValitudId;
  const w = tjKoikTootajad.find(x => x.id === id);
  if (!w) return;
  const uusAktiivne = !w.aktiivne;
  if (!uusAktiivne && !await kysi(`Deaktiveerida töötaja "${w.nimi}"?\n\nTa ei saa enam sisse logida, aga kõik andmed säilivad.`)) return;
  await api(`/api/admin/tootajad/${id}`, { method:'PUT', body: JSON.stringify({ nimi: w.nimi, pin: w.pin, aktiivne: uusAktiivne, email: w.email||'' }) });
  await laadiTootajad();
}

async function tjKustutaTootaja() {
  const id = tjValitudId;
  const w = tjKoikTootajad.find(x => x.id === id);
  if (!w) return;
  if (!await kysi(`Kustutad töötaja "${w.nimi}"?\n\nSEE KUSTUTAB KA kõik tema töökirjed!\n\nSee on pöördumatu!`)) return;
  const r = await api(`/api/admin/tootajad/${id}`, { method:'DELETE' });
  if (!r || !r.ok) { alert((r && r.veateade) || 'Kustutamine ebaõnnestus'); return; }
  tjValitudId = null;
  await laadiTootajad();
}

async function tjArhiveeriTootaja() {
  const id = tjValitudId;
  const w = tjKoikTootajad.find(x => x.id === id);
  if (!w) return;
  if (!await kysi(`Arhiveerida töötaja "${w.nimi}"?\n\nTa kaob peamisest töötajate nimekirjast "Arhiveeritud" alla ega saa enam sisse logida. Kõik andmed (töökirjed, maksed, ajalugu) säilivad ja saab hiljem taastada.`)) return;
  await api(`/api/admin/tootajad/${id}/arhiveeri`, { method: 'PUT', body: JSON.stringify({ arhiveeritud: true }) });
  await laadiTootajad();
}

async function lisaTootaja() {
  const nimi=document.getElementById('t-nimi').value, pin=document.getElementById('t-pin').value, email=document.getElementById('t-email').value;
  if(!nimi||!pin) return naitaTeade('tootaja-teade','viga','Täida kõik väljad!');
  const r=await api('/api/admin/tootajad',{method:'POST',body:JSON.stringify({nimi,pin,email})});
  if(r.ok){naitaTeade('tootaja-teade','ok','✅ Lisatud!');document.getElementById('t-nimi').value='';document.getElementById('t-pin').value='';laadiTootajad();}
  else naitaTeade('tootaja-teade','viga',r.veateade);
}

const ETTEVOTE_TYYP_VARV = { lidl: '#FFF200', cramo: '#CD2200', muu: '#38bdf8', merekohvik: '#4ade80', edgf: '#a78bfa' };

function tjPatchEttevoteMap(workerId, ettevoteId, tunnitasu, eemalda) {
  if (typeof tjKoikTootajadEttevotted === 'undefined') return;
  const we = tjKoikTootajadEttevotted[workerId] || (tjKoikTootajadEttevotted[workerId] = []);
  const idx = we.findIndex(x => x.ettevote_id === ettevoteId);
  if (eemalda) { if (idx > -1) we.splice(idx, 1); }
  else if (idx > -1) we[idx].tunnitasu = tunnitasu;
  else we.push({ ettevote_id: ettevoteId, tunnitasu });
  if (typeof tjRenderList === 'function') tjRenderList();
}

async function toggleEttevote(workerId, ettevoteId, checkbox, isEdgf) {
  const tasuInput = document.getElementById(`et-${workerId}-${ettevoteId}`);
  if (checkbox.checked) {
    if (tasuInput) tasuInput.disabled = false;
    const tasu = (!isEdgf && tasuInput && tasuInput.value) ? tasuInput.value : 0;
    const r = await api('/api/admin/tootaja-ettevotted', {method:'POST', body:JSON.stringify({worker_id:workerId, ettevote_id:ettevoteId, tunnitasu:tasu})});
    if (!r || !r.ok) {
      checkbox.checked = false;
      if (tasuInput) tasuInput.disabled = true;
      alert((r && r.veateade) || 'Salvestamine ebaõnnestus');
      return;
    }
    if (!isEdgf && tasuInput) tasuInput.focus();
    tjPatchEttevoteMap(workerId, ettevoteId, tasu, false);
  } else {
    if (tasuInput) { tasuInput.disabled = true; tasuInput.value = ''; }
    await api(`/api/admin/tootaja-ettevotted/${workerId}/${ettevoteId}`, {method:'DELETE'});
    tjPatchEttevoteMap(workerId, ettevoteId, 0, true);
  }
}

async function uuendaEttevoteTasu(workerId,ettevoteId) {
  const checkbox=document.getElementById(`ec-${workerId}-${ettevoteId}`);
  const tasu=document.getElementById(`et-${workerId}-${ettevoteId}`).value;
  if(!checkbox.checked||!tasu) return;
  await api('/api/admin/tootaja-ettevotted',{method:'POST',body:JSON.stringify({worker_id:workerId,ettevote_id:ettevoteId,tunnitasu:tasu})});
  tjPatchEttevoteMap(workerId, ettevoteId, tasu, false);
}

let objAktiivneFilter=null, objLukustatudEttevoteId=null;

async function laadiObjektid(filter) {
  if(filter!==undefined) objAktiivneFilter=filter||null;
  const ettevoteId=objAktiivneFilter?ettevoteIdByNimi(objAktiivneFilter):null;
  objLukustatudEttevoteId=ettevoteId;
  const teadeEl=document.getElementById('obj-kontekst-teade'), grupp=document.getElementById('obj-ettevote-grupp');
  if(objAktiivneFilter&&ettevoteId){
    if(teadeEl){teadeEl.style.display='block';teadeEl.textContent=`📌 Näitad ${objAktiivneFilter} objekte. Uus objekt lisatakse automaatselt ${objAktiivneFilter} alla.`;}
    if(grupp) grupp.style.display='none';
  } else {
    if(teadeEl) teadeEl.style.display='none';
    if(grupp) grupp.style.display='';
  }
  const url=ettevoteId?`/api/admin/objektid?ettevote_id=${ettevoteId}`:'/api/admin/objektid';
  const r=await api(url);
  const nimekiri=Array.isArray(r)?r:[];

  const svgObj='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>';
  const svgAktiivne='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>';
  const svgEttevotted='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>';
  const aktiivseid=nimekiri.filter(o=>o.aktiivne).length;
  const ettevotteid=new Set(nimekiri.map(o=>o.ettevote_nimi)).size;
  const kpiEl=document.getElementById('obj-kpi-rida');
  if(kpiEl) kpiEl.innerHTML=`
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(37,99,235,.12);color:var(--sinine)">${svgObj}</div>
      <div><div class="stat-kaart-label">Objekte kokku</div><div class="stat-kaart-val" style="font-size:18px">${nimekiri.length}</div></div>
    </div>
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(18,166,106,.14);color:var(--roheline)">${svgAktiivne}</div>
      <div><div class="stat-kaart-label">Aktiivseid</div><div class="stat-kaart-val" style="font-size:18px">${aktiivseid}</div></div>
    </div>
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(200,163,71,.16);color:var(--kuld)">${svgEttevotted}</div>
      <div><div class="stat-kaart-label">Ettevõtteid</div><div class="stat-kaart-val" style="font-size:18px">${ettevotteid}</div></div>
    </div>`;

  const svgSalvesta='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>';
  let html='<table><thead><tr>'+(objAktiivneFilter?'':'<th>Ettevõte</th>')+'<th>Nimi</th><th>Aktiivne</th><th></th></tr></thead><tbody>';
  if(!nimekiri.length) html+=`<tr><td colspan="${objAktiivneFilter?3:4}" style="text-align:center;color:var(--hall);padding:24px">Objekte pole</td></tr>`;
  nimekiri.forEach(o=>{html+=`<tr>${objAktiivneFilter?'':`<td style="color:var(--hall)">${o.ettevote_nimi}</td>`}<td><input type="text" value="${tmEsc(o.nimi)}" id="on-${o.id}" style="width:200px"></td><td><input type="checkbox" ${o.aktiivne?'checked':''} id="oa-${o.id}"></td><td style="text-align:right"><button class="av-tegevus-ikoon" title="Salvesta" onclick="uuendaObjekt(${o.id})">${svgSalvesta}</button></td></tr>`;});
  document.getElementById('objektidTabel').innerHTML=html+'</tbody></table>';
}

async function lisaObjekt() {
  const nimi=document.getElementById('obj-nimi').value;
  const ettevote_id=objLukustatudEttevoteId||document.getElementById('obj-ettevote').value;
  if(!nimi) return naitaTeade('objekt-teade','viga','Sisesta objekti nimi!');
  const r=await api('/api/admin/objektid',{method:'POST',body:JSON.stringify({nimi,ettevote_id})});
  if(r.ok){naitaTeade('objekt-teade','ok','✅ Lisatud!');document.getElementById('obj-nimi').value='';laadiObjektid();}
  else naitaTeade('objekt-teade','viga',r.veateade||'Viga');
}

async function uuendaObjekt(id) {
  await api(`/api/admin/objektid/${id}`,{method:'PUT',body:JSON.stringify({nimi:document.getElementById(`on-${id}`).value,aktiivne:document.getElementById(`oa-${id}`).checked})});
  laadiObjektid();
}

let mkKoikMaksed = [];
let mkTootajadNimekiri = [];
let mkKvSaldodCache = null;

function mkEsc(s) { return (s == null ? '' : String(s)).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }

async function laadiWorkerSelect() {
  const workers=await api('/api/admin/tootajad');
  mkTootajadNimekiri = workers.filter(w=>w.aktiivne);
  const sel=document.getElementById('makse-worker');
  const fsel=document.getElementById('mk-f-tootaja');
  sel.innerHTML='';
  if(fsel) fsel.innerHTML='<option value="">Kõik töötajad</option>';
  mkTootajadNimekiri.forEach(w=>{
    sel.innerHTML+=`<option value="${w.id}">${mkEsc(w.nimi)}</option>`;
    if(fsel) fsel.innerHTML+=`<option value="${w.id}">${mkEsc(w.nimi)}</option>`;
  });
  mkTaidaEttevotteSelect(document.getElementById('makse-ettevote'));
  mkTaidaEttevotteSelect(document.getElementById('mk-muuda-ettevote'));
  const fpsel=document.getElementById('mk-f-projekt');
  if(fpsel){
    fpsel.innerHTML='<option value="">Kõik projektid</option>';
    (kõikEttevotted||[]).forEach(e=>fpsel.innerHTML+=`<option value="${e.id}">${mkEsc(e.nimi)}</option>`);
  }
  const mwsel=document.getElementById('mk-muuda-worker');
  if(mwsel){ mwsel.innerHTML=''; mkTootajadNimekiri.forEach(w=>mwsel.innerHTML+=`<option value="${w.id}">${mkEsc(w.nimi)}</option>`); }
  mkTootajaMuutus();
}

function mkTaidaEttevotteSelect(sel, skip) {
  if(!sel || skip) return;
  sel.innerHTML='<option value="">—</option>';
  (kõikEttevotted||[]).forEach(e=>sel.innerHTML+=`<option value="${e.id}">${mkEsc(e.nimi)}</option>`);
}

async function mkTootajaMuutus() {
  const workerId=document.getElementById('makse-worker').value;
  const teade=document.getElementById('mk-saldo-teade');
  if(!workerId || !teade) { if(teade) teade.style.display='none'; return; }
  if(!mkKvSaldodCache) {
    const t=new Date();
    const r=await api(`/api/admin/kokkuvote?aasta=${t.getFullYear()}&kuu=${t.getMonth()+1}`);
    mkKvSaldodCache = Array.isArray(r) ? r : [];
  }
  const w = mkTootajadNimekiri.find(x=>String(x.id)===String(workerId));
  const kv = w ? mkKvSaldodCache.find(x=>x.nimi===w.nimi) : null;
  if(!kv) { teade.style.display='none'; return; }
  const saldo = parseFloat(kv.saadaVeel);
  teade.style.display='flex';
  teade.innerHTML = `Tasumata: <strong>${saldo.toFixed(2)} €</strong>` + (saldo>0 ? `<button type="button" onclick="mkTaidaSaldo(${saldo})">Täida kogu saldo</button>` : '');
}

function mkTaidaSaldo(saldo) {
  document.getElementById('makse-summa').value = saldo.toFixed(2);
}

async function laadiMaksed() {
  const r=await api('/api/admin/maksed');
  mkKoikMaksed = Array.isArray(r) ? r : [];
  const fkuu=document.getElementById('mk-f-kuu');
  if(fkuu){
    const kuud = [...new Set(mkKoikMaksed.map(m=>m.kuupaev.slice(0,7)))].sort().reverse();
    const KUUD=['jaanuar','veebruar','märts','aprill','mai','juuni','juuli','august','september','oktoober','november','detsember'];
    fkuu.innerHTML='<option value="">Kõik kuud</option>'+kuud.map(k=>{const[a,m]=k.split('-');return `<option value="${k}">${KUUD[parseInt(m,10)-1]} ${a}</option>`;}).join('');
  }
  mkRender();
}

function mkFiltriMuutus() { mkRender(); }

function mkTyhjendaFiltrid() {
  document.getElementById('mk-f-kuu').value='';
  document.getElementById('mk-f-tootaja').value='';
  document.getElementById('mk-f-projekt').value='';
  document.getElementById('mk-f-otsi').value='';
  mkRender();
}

function mkRender() {
  const fkuu=document.getElementById('mk-f-kuu').value;
  const ftootaja=document.getElementById('mk-f-tootaja').value;
  const fprojekt=document.getElementById('mk-f-projekt').value;
  const fotsi=(document.getElementById('mk-f-otsi').value||'').toLowerCase().trim();
  const filtreeritud = mkKoikMaksed.filter(m=>{
    if(fkuu && m.kuupaev.slice(0,7)!==fkuu) return false;
    if(ftootaja && String(m.worker_id)!==String(ftootaja)) return false;
    if(fprojekt && String(m.ettevote_id)!==String(fprojekt)) return false;
    if(fotsi && !(m.kommentaar||'').toLowerCase().includes(fotsi)) return false;
    return true;
  });

  const nyyd = new Date();
  const kuuVoti = nyyd.getFullYear() + '-' + String(nyyd.getMonth()+1).padStart(2,'0');
  const seKuu = mkKoikMaksed.filter(m=>m.kuupaev.slice(0,7)===kuuVoti);
  const seKuuKokku = seKuu.reduce((s,m)=>s+parseFloat(m.summa),0);
  const seKuuTootajaid = new Set(seKuu.map(m=>m.worker_id)).size;
  const KUUD_NIM=['Jaanuar','Veebruar','Märts','Aprill','Mai','Juuni','Juuli','August','September','Oktoober','November','Detsember'];
  const kuuSilt = KUUD_NIM[nyyd.getMonth()] + ' ' + nyyd.getFullYear();

  const svgKokku='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2"/></svg>';
  const svgTootajad='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
  const svgArv='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>';

  document.getElementById('mk-kpi-rida').innerHTML = `
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(37,99,235,.12);color:var(--sinine)">${svgKokku}</div>
      <div><div class="stat-kaart-label">Selle kuu maksed</div><div class="stat-kaart-val" style="font-size:18px">${seKuuKokku.toFixed(2)} €</div><div style="font-size:11px;color:var(--hall);margin-top:2px">${seKuu.length} makset</div></div>
    </div>
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(18,166,106,.14);color:var(--roheline)">${svgTootajad}</div>
      <div><div class="stat-kaart-label">Makstud töötajatele</div><div class="stat-kaart-val" style="font-size:18px">${seKuuTootajaid}</div><div style="font-size:11px;color:var(--hall);margin-top:2px">töötajat sel kuul</div></div>
    </div>
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(200,163,71,.16);color:var(--kuld)">${svgArv}</div>
      <div><div class="stat-kaart-label">Maksete arv</div><div class="stat-kaart-val" style="font-size:18px">${seKuu.length}</div><div style="font-size:11px;color:var(--hall);margin-top:2px">${kuuSilt}</div></div>
    </div>`;

  let html='<table class="mk-tabel"><thead><tr><th>Kuupäev</th><th>Töötaja</th><th class="mk-th-summa">Summa</th><th>Projekt</th><th>Kommentaar</th><th></th></tr></thead><tbody>';
  if(!filtreeritud.length) html+='<tr><td colspan="6" style="text-align:center;color:var(--hall);padding:24px">Maksed puuduvad</td></tr>';
  filtreeritud.forEach(m=>{
    html+=`<tr>
      <td>${formatKp(m.kuupaev)}</td>
      <td>${mkEsc(m.worker_nimi)}</td>
      <td class="mk-summa">${parseFloat(m.summa).toFixed(2)} €</td>
      <td>${m.ettevote_nimi?`<span class="mk-projekt-pill">${mkEsc(m.ettevote_nimi)}</span>`:'<span style="color:var(--hall)">—</span>'}</td>
      <td class="mk-komm">${mkEsc(m.kommentaar)||'—'}</td>
      <td class="mk-tegevused">
        <button class="av-tegevus-ikoon" title="Muuda" onclick="mkAvaMuudaModal(${m.id})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>
        <button class="av-tegevus-ikoon kustuta" title="Tühista makse" onclick="kustutaMakse(${m.id})"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg></button>
      </td>
    </tr>`;
  });
  document.getElementById('maksedTabel').innerHTML=html+'</tbody></table>';
}

async function lisaMakse() {
  const worker_id=document.getElementById('makse-worker').value, summa=document.getElementById('makse-summa').value;
  const kuupaev=document.getElementById('makse-kuupaev').value, kommentaar=document.getElementById('makse-komm').value;
  const ettevote_id=document.getElementById('makse-ettevote').value||null;
  if(!summa||!kuupaev) return naitaTeade('makse-teade','viga','Täida väljad!');
  const r=await api('/api/admin/maksed',{method:'POST',body:JSON.stringify({worker_id,summa,kuupaev,kommentaar,ettevote_id})});
  if(r.ok){naitaTeade('makse-teade','ok','✅ Salvestatud!');document.getElementById('makse-summa').value='';document.getElementById('makse-komm').value='';mkKvSaldodCache=null;laadiMaksed();mkTootajaMuutus();}
  else naitaTeade('makse-teade','viga',r.veateade);
}

function mkAvaMuudaModal(id) {
  const m = mkKoikMaksed.find(x=>x.id===id);
  if(!m) return;
  document.getElementById('mk-muuda-id').value=m.id;
  const wSel = document.getElementById('mk-muuda-worker');
  // Endise/arhiveeritud töötaja makse: tema nime pole aktiivsete nimekirjas — lisame ajutise valiku,
  // muidu jääks väärtus tühjaks ja salvestamine annaks serveri vea.
  if (m.worker_id && !Array.from(wSel.options).some(o => String(o.value) === String(m.worker_id))) {
    const o = document.createElement('option');
    o.value = m.worker_id; o.textContent = (m.worker_nimi || m.nimi || ('Töötaja #' + m.worker_id)) + ' (endine)';
    wSel.appendChild(o);
  }
  wSel.value=m.worker_id;
  document.getElementById('mk-muuda-summa').value=parseFloat(m.summa).toFixed(2);
  document.getElementById('mk-muuda-kuupaev').value=m.kuupaev.slice(0,10);
  document.getElementById('mk-muuda-ettevote').value=m.ettevote_id||'';
  document.getElementById('mk-muuda-komm').value=m.kommentaar||'';
  document.getElementById('mkMuudaModal').classList.add('avatud');
}

function mkSuljeMuudaModal() {
  document.getElementById('mkMuudaModal').classList.remove('avatud');
}
document.getElementById('mkMuudaModal')?.addEventListener('click', function(e){ if(e.target===this) mkSuljeMuudaModal(); });

async function mkSalvestaMuudetud() {
  const id=document.getElementById('mk-muuda-id').value;
  const worker_id=document.getElementById('mk-muuda-worker').value;
  const summa=document.getElementById('mk-muuda-summa').value;
  const kuupaev=document.getElementById('mk-muuda-kuupaev').value;
  const ettevote_id=document.getElementById('mk-muuda-ettevote').value||null;
  const kommentaar=document.getElementById('mk-muuda-komm').value;
  if(!summa||!kuupaev) return naitaTeade('mk-muuda-teade','viga','Täida väljad!');
  const r=await api(`/api/admin/maksed/${id}`,{method:'PATCH',body:JSON.stringify({worker_id,summa,kuupaev,kommentaar,ettevote_id})});
  if(r.ok){ mkKvSaldodCache=null; await laadiMaksed(); setTimeout(mkSuljeMuudaModal,500); }
  else naitaTeade('mk-muuda-teade','viga',r.veateade);
}

async function kustutaMakse(id) {
  if(!await kysi('Tühistad selle makse? Seda ei saa hiljem taastada.')) return;
  await api(`/api/admin/maksed/${id}`,{method:'DELETE'});
  mkKvSaldodCache=null;
  laadiMaksed();
}

let ttAktiivneFilter=null, ttLukustatudEttevoteId=null;

async function laadiTTObjektid() {
  const ettevoteId=document.getElementById('tt-ettevote').value;
  const div=document.getElementById('tt-objekt-valik');
  const otsi=document.getElementById('tt-objekt-otsi'); if(otsi) otsi.value='';
  div.innerHTML='<span style="color:var(--hall);font-size:13px">Laadimine...</span>';
  if(!ettevoteId){ div.innerHTML='<span style="color:var(--hall);font-size:13px">Vali ettevõte...</span>'; uuendaTTObjektiArv(); return; }
  const objektid=await api(`/api/tood/objektid/${ettevoteId}`);
  const aktiivsed=(Array.isArray(objektid)?objektid:[]).filter(o=>o.aktiivne);
  div.innerHTML=aktiivsed.length
    ? aktiivsed.map(o=>`<label class="tt-objekt-silt" data-nimi="${tmEsc(String(o.nimi||'').toLowerCase())}" style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;white-space:nowrap;background:var(--bg2);border:0.5px solid var(--sisend-piir);border-radius:8px;padding:5px 10px"><input type="checkbox" value="${o.id}" class="tt-objekt-cb" style="width:auto" onchange="uuendaTTObjektiArv()"> ${tmEsc(o.nimi)}</label>`).join('')
    : '<span style="color:var(--hall);font-size:13px">Objekte pole</span>';
  uuendaTTObjektiArv();
}
function filtreeriTTObjektid() {
  const q=(document.getElementById('tt-objekt-otsi').value||'').trim().toLowerCase();
  document.querySelectorAll('.tt-objekt-silt').forEach(el=>{
    // valitud objektid jäävad alati nähtavaks
    const valitud=el.querySelector('input').checked;
    el.style.display=(!q||valitud||el.dataset.nimi.includes(q))?'flex':'none';
  });
}
function uuendaTTObjektiArv() {
  const n=document.querySelectorAll('.tt-objekt-cb:checked').length;
  const el=document.getElementById('tt-objekt-valitud');
  if(el) el.textContent=n?`Valitud: ${n}`:'';
}

async function laadiTTWorkers(filter) {
  if(filter!==undefined) ttAktiivneFilter=filter||null;
  const ettevoteId=ttAktiivneFilter?ettevoteIdByNimi(ttAktiivneFilter):null;
  ttLukustatudEttevoteId=ettevoteId;
  const teadeEl=document.getElementById('tt-kontekst-teade'), grupp=document.getElementById('tt-ettevote-grupp');
  if(ttAktiivneFilter&&ettevoteId){
    if(teadeEl){teadeEl.style.display='block';teadeEl.textContent=`📌 Näitad ${ttAktiivneFilter} tulevasi töid. Uus töö lisatakse automaatselt ${ttAktiivneFilter} alla.`;}
    if(grupp) grupp.style.display='none';
    document.getElementById('tt-ettevote').innerHTML=`<option value="${ettevoteId}">${ttAktiivneFilter}</option>`;
    laadiTTObjektid();
  } else {
    if(teadeEl) teadeEl.style.display='none';
    if(grupp) grupp.style.display='';
    const sel=document.getElementById('tt-ettevote');
    sel.innerHTML='';
    kõikEttevotted.forEach(e=>{sel.innerHTML+=`<option value="${e.id}">${e.nimi}</option>`;});
    laadiTTObjektid();
  }
  const workers=await api('/api/admin/tootajad');
  ttKoikTootajad=(Array.isArray(workers)?workers:[]).filter(w=>w.aktiivne);
  joonistaTTWorkers();
}

// Töötajate valik: vaikimisi ainult valitud ettevõttesse (nt LIDL) määratud töötajad.
// "Näita kõiki töötajaid" linnuke näitab kõiki aktiivseid (kui keegi pole veel ettevõttesse määratud).
let ttKoikTootajad=[];
function joonistaTTWorkers() {
  const div=document.getElementById('tt-workers-valik');
  if(!div) return;
  const ettevoteId=String(ttLukustatudEttevoteId||document.getElementById('tt-ettevote').value||'');
  const naitaKoiki=document.getElementById('tt-koik-tootajad')?.checked;
  const valitud=new Set([...document.querySelectorAll('.tt-worker-cb:checked')].map(cb=>cb.value));
  const maaratud=ttKoikTootajad.filter(w=>(w.ettevote_ids||[]).map(String).includes(ettevoteId));
  const naita=(naitaKoiki||!ettevoteId)?ttKoikTootajad:maaratud;
  const infoEl=document.getElementById('tt-workers-info');
  const ettevoteNimi=document.getElementById('tt-ettevote').selectedOptions[0]?.textContent||'';
  if(infoEl) infoEl.textContent=(naitaKoiki||!ettevoteId)?`(kõik, ${naita.length})`:`(${ettevoteNimi} alla määratud, ${naita.length})`;
  div.innerHTML=naita.length
    ? naita.map(w=>`<label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;white-space:nowrap;background:var(--bg2);border:0.5px solid var(--sisend-piir);border-radius:8px;padding:6px 12px"><input type="checkbox" value="${w.id}" class="tt-worker-cb" style="width:auto" ${valitud.has(String(w.id))?'checked':''}> ${tmEsc(w.nimi)}</label>`).join('')
    : `<span style="color:var(--hall);font-size:13px">Ühtegi töötajat pole ${tmEsc(ettevoteNimi)} alla määratud — vali "Näita kõiki töötajaid" või määra töötajad Töötajate lehel.</span>`;
}

// ── Tulevase töö failid (PDF / pildid) ──
function naitaTTValitudFailid() {
  const inp=document.getElementById('tt-failid'), el=document.getElementById('tt-failid-nimekiri');
  if(!inp||!el) return;
  el.innerHTML=[...inp.files].map(f=>`📄 ${tmEsc(f.name)} <span style="opacity:.7">(${(f.size/1024/1024).toFixed(1)} MB)</span>`).join('<br>');
}
// Laeb valitud failid ükshaaval serverisse. Tagastab { failid:[...], viga }.
async function laadiTulevaseFailid(failiInput, teadeElId) {
  const failid=[];
  const valitud=failiInput?[...failiInput.files]:[];
  for(let i=0;i<valitud.length;i++){
    const f=valitud[i];
    if(f.size>20*1024*1024) return { failid, viga:`${f.name} on liiga suur (max 20 MB)` };
    if(teadeElId) naitaTeade(teadeElId,'ok',`⏳ Laen üles faili ${i+1}/${valitud.length}: ${f.name}`);
    const fd=new FormData(); fd.append('fail',f);
    const r=await api('/api/admin/tulevased/fail',{method:'POST',body:fd});
    if(!r||!r.ok) return { failid, viga:`${f.name}: ${(r&&r.veateade)||'üleslaadimine ebaõnnestus'}` };
    failid.push(r.fail);
  }
  return { failid, viga:'' };
}
function tulevaseFailideLingid(failid) {
  return (Array.isArray(failid)?failid:[]).map(f=>`<a href="${tmEsc(f.url)}" target="_blank" rel="noopener" style="color:var(--sinine);text-decoration:none;display:inline-block;margin-right:8px;font-size:12px">📄 ${tmEsc(f.nimi||'fail')}</a>`).join('');
}

async function lisaTulevaneToo() {
  const ettevote_id=ttLukustatudEttevoteId||document.getElementById('tt-ettevote').value;
  const objekt_ids=[...document.querySelectorAll('.tt-objekt-cb:checked')].map(cb=>cb.value);
  const kuupaev=document.getElementById('tt-kuupaev').value;
  const algus=document.getElementById('tt-algus').value;
  const lopp=document.getElementById('tt-lopp').value;
  const kirjeldus=document.getElementById('tt-kirjeldus').value;
  const workerIds=[...document.querySelectorAll('.tt-worker-cb:checked')].map(cb=>cb.value);
  if(!ettevote_id||!kuupaev||!workerIds.length) return naitaTeade('tt-teade','viga','Vali ettevõte, kuupäev ja vähemalt üks töötaja!');
  // Failid laetakse üles üks kord; sama viide läheb kõigile valitud töötajatele.
  const failiInput=document.getElementById('tt-failid');
  const { failid, viga:failiViga }=await laadiTulevaseFailid(failiInput,'tt-teade');
  if(failiViga) return naitaTeade('tt-teade','viga',`Faili viga — tööd ei lisatud. ${failiViga}`);
  // Server lisab töö iga töötaja kohta eraldi ning saadab talle ise teavituse (push + e-kiri, kui aadress on olemas).
  let lisatud=0, viga='';
  for (const worker_id of workerIds) {
    const r=await api('/api/admin/tulevased',{method:'POST',body:JSON.stringify({worker_id,ettevote_id,objekt_ids,kuupaev,algus_kell:algus||null,lopp_kell:lopp||null,kirjeldus,failid})});
    if (r && r.ok) lisatud++; else viga=(r && r.veateade)||'Lisamine ebaõnnestus';
  }
  if(lisatud){naitaTeade('tt-teade', viga?'viga':'ok', viga?`Lisatud ${lisatud}/${workerIds.length} töötajale. Viga: ${viga}`:`✅ Lisatud ${lisatud} töötajale${objekt_ids.length>1?`, ${objekt_ids.length} objekti`:''}${failid.length?` (${failid.length} faili)`:''}, teavitus saadetud.`);document.getElementById('tt-kirjeldus').value='';document.querySelectorAll('.tt-objekt-cb').forEach(cb=>cb.checked=false);uuendaTTObjektiArv();filtreeriTTObjektid();if(failiInput)failiInput.value='';naitaTTValitudFailid();document.querySelectorAll('.tt-worker-cb').forEach(cb=>cb.checked=false);laadiTulevasteToodTabel(ttAktiivneFilter);}
  else naitaTeade('tt-teade','viga',viga||'Lisamine ebaõnnestus');
}

async function laadiTulevasteToodTabel(filter) {
  if(filter!==undefined) ttAktiivneFilter=filter||null;
  const ettevoteId=ttAktiivneFilter?ettevoteIdByNimi(ttAktiivneFilter):null;
  const url=ettevoteId?`/api/admin/tulevased?ettevote_id=${ettevoteId}`:'/api/admin/tulevased';
  const r=await api(url);
  // Server annab kellaajad väljadena algus_kell/lopp_kell — tabel ja muutmise aken kasutavad nimesid algus/lopp.
  const nimekiri=(Array.isArray(r)?r:[]).map(t=>({...t,algus:t.algus_kell||'',lopp:t.lopp_kell||''}));
  const taana=new Date();taana.setHours(0,0,0,0);
  const tulevased=nimekiri.filter(t=>new Date(t.kuupaev)>=taana);
  const tootajaidKokku=new Set(nimekiri.map(t=>t.worker_id)).size;

  const svgKal='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';
  const svgMail='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="17" height="17"><path d="M4 4h16v16H4z"/><polyline points="22 6 12 13 2 6"/></svg>';
  const kpiEl=document.getElementById('tt-kpi-rida');
  if(kpiEl) kpiEl.innerHTML=`
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(37,99,235,.12);color:var(--sinine)">${svgKal}</div>
      <div><div class="stat-kaart-label">Tulevasi töid</div><div class="stat-kaart-val" style="font-size:18px">${tulevased.length}</div></div>
    </div>
    <div class="stat-kaart">
      <div class="stat-kaart-ikoon" style="background:rgba(18,166,106,.14);color:var(--roheline)">${svgMail}</div>
      <div><div class="stat-kaart-label">Töötajaid määratud</div><div class="stat-kaart-val" style="font-size:18px">${tootajaidKokku}</div></div>
    </div>`;

  let html='<div style="padding:12px 18px 0"><label style="font-size:12px;color:var(--hall);display:flex;align-items:center;gap:6px"><input type="checkbox" id="tt-valik-koik" onchange="valiKõikTulevased(this.checked)"> Vali kõik</label></div>';
  html+='<table><thead><tr><th></th><th>Kuupäev</th>'+(ttAktiivneFilter?'':'<th>Ettevõte</th>')+'<th>Objekt</th><th>Kirjeldus</th><th>Töötajad</th><th></th></tr></thead><tbody>';
  if(!nimekiri.length) html+=`<tr><td colspan="7" style="text-align:center;color:var(--hall);padding:24px">Tulevasi töid pole</td></tr>`;
  const grupid={};
  nimekiri.forEach(t=>{const key=`${t.kuupaev}_${t.ettevote_id}_${t.objekt_id}_${t.kirjeldus}`;if(!grupid[key])grupid[key]={...t,workers:[]};grupid[key].workers.push({id:t.id,nimi:t.worker_nimi,email_saadetud:t.email_saadetud});});
  Object.values(grupid).forEach(g=>{
    const d=new Date(g.kuupaev);
    html+=`<tr>
      <td><input type="checkbox" class="tt-rida-cb" data-ids="${g.workers.map(w=>w.id).join(',')}"></td>
      <td>${d.getDate()}.${d.getMonth()+1}.${d.getFullYear()}${g.algus?` ${g.algus.slice(0,5)}${g.lopp?'-'+g.lopp.slice(0,5):''}`:''}</td>
      ${ttAktiivneFilter?'':`<td>${tmEsc(g.ettevote_nimi)}</td>`}
      <td>${tmEsc(g.objekt_nimi||'—')}</td>
      <td>${tmEsc(g.kirjeldus||'—')}${(g.failid&&g.failid.length)?`<div style="margin-top:4px">${tulevaseFailideLingid(g.failid)}</div>`:''}</td>
      <td>${g.workers.map(w=>tmEsc(w.nimi)).join(', ')}</td>
      <td style="text-align:right;white-space:nowrap">
        <button class="nupp hall" style="padding:4px 8px;font-size:11px" onclick='avaaMuutaTulevane(${tmEsc(JSON.stringify(g))})'>✏️</button>
        <button class="nupp punane" onclick="kustutaTulevaneToo('${g.workers.map(w=>w.id).join(',')}')">🗑</button>
      </td>
    </tr>`;
  });
  document.getElementById('tulevasteToodTabel').innerHTML=html+'</tbody></table>';
}

function valiKõikTulevased(checked) { document.querySelectorAll('.tt-rida-cb').forEach(cb=>cb.checked=checked); }

async function kustutaValitudTulevased() {
  const valitud=[...document.querySelectorAll('.tt-rida-cb:checked')];
  if(!valitud.length) return alert('Vali vähemalt üks rida');
  if(!await kysi(`Kustutad ${valitud.length} töö(d)?`)) return;
  const kõikIds=valitud.flatMap(cb=>cb.dataset.ids.split(','));
  await Promise.all(kõikIds.map(id=>api(`/api/admin/tulevased/${id}`,{method:'DELETE'})));
  laadiTulevasteToodTabel(ttAktiivneFilter);
}

async function kustutaTulevaneToo(idsStr) {
  if(!await kysi('Kustutad selle töö?')) return;
  const ids=idsStr.split(',');
  await Promise.all(ids.map(id=>api(`/api/admin/tulevased/${id}`,{method:'DELETE'})));
  laadiTulevasteToodTabel(ttAktiivneFilter);
}

function formatKp(kp) {
  const d=new Date(kp);
  return `${String(d.getDate()).padStart(2,'0')}.${String(d.getMonth()+1).padStart(2,'0')}.${d.getFullYear()}`;
}

function naitaTeade(elId,tyyp,tekst) {
  const el=document.getElementById(elId);
  el.className=`teade ${tyyp}`;el.textContent=tekst;el.style.display='block';
  setTimeout(()=>{el.style.display='none';},4000);
}

// Muutmise aknas olemasolevad failid (saab eemaldada ✕-ga; uued lisatakse failivalijast).
let mtFailid = [];
function joonistaMtFailid() {
  const el = document.getElementById('mt-failid-olemas');
  if (!el) return;
  el.innerHTML = mtFailid.length
    ? mtFailid.map((f,i)=>`<div style="display:flex;align-items:center;gap:8px;font-size:13px;margin-bottom:4px"><a href="${tmEsc(f.url)}" target="_blank" rel="noopener" style="color:var(--sinine);text-decoration:none;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📄 ${tmEsc(f.nimi||'fail')}</a><button type="button" class="nupp punane" style="padding:2px 8px;font-size:11px" onclick="mtFailid.splice(${i},1);joonistaMtFailid()">✕</button></div>`).join('')
    : '<div style="font-size:12px;color:var(--hall)">Faile pole lisatud</div>';
}

function avaaMuutaTulevane(g) {
  document.getElementById('mt-id').value = g.workers.map(w=>w.id).join(',');
  document.getElementById('mt-kuupaev').value = g.kuupaev.slice(0,10);
  document.getElementById('mt-algus').value = g.algus ? g.algus.slice(0,5) : '';
  document.getElementById('mt-lopp').value = g.lopp ? g.lopp.slice(0,5) : '';
  document.getElementById('mt-kirjeldus').value = g.kirjeldus || '';
  mtFailid = Array.isArray(g.failid) ? g.failid.slice() : [];
  const mtInp = document.getElementById('mt-failid'); if (mtInp) mtInp.value = '';
  joonistaMtFailid();
  api('/api/admin/tootajad').then(workers => {
    const div=document.getElementById('mt-workers-valik');
    div.innerHTML='';
    const valitudIds = g.workers.map(w=>String(w.id_worker||w.worker_id||''));
    workers.filter(w=>w.aktiivne).forEach(w=>{
      const onValitud = g.workers.some(gw=>gw.nimi===w.nimi);
      div.innerHTML+=`<label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;white-space:nowrap;background:var(--bg2);border:0.5px solid var(--sisend-piir);border-radius:8px;padding:6px 12px"><input type="checkbox" value="${w.id}" class="mt-worker-cb" style="width:auto" ${onValitud?'checked':''}> ${tmEsc(w.nimi)}</label>`;
    });
  });
  document.getElementById('muutaTulevaneModal').style.display='flex';
}

async function salvestaMuutaTulevane() {
  const idsStr=document.getElementById('mt-id').value;
  const kuupaev=document.getElementById('mt-kuupaev').value;
  const algus=document.getElementById('mt-algus').value;
  const lopp=document.getElementById('mt-lopp').value;
  const kirjeldus=document.getElementById('mt-kirjeldus').value;
  const ids=idsStr.split(',');
  const { failid:uued, viga:failiViga }=await laadiTulevaseFailid(document.getElementById('mt-failid'));
  if(failiViga) return alert('Faili viga: '+failiViga);
  const failid=mtFailid.concat(uued);
  await Promise.all(ids.map(id=>api(`/api/admin/tulevased/${id}`,{method:'PUT',body:JSON.stringify({kuupaev,algus_kell:algus||null,lopp_kell:lopp||null,kirjeldus,failid})})));
  document.getElementById('muutaTulevaneModal').style.display='none';
  laadiTulevasteToodTabel(ttAktiivneFilter);
}

function avaaMuutaModal(k) {
  document.getElementById('muuta-id').value=k.id;
  document.getElementById('muuta-algus').value=k.algus.slice(0,5);
  document.getElementById('muuta-lopp').value=k.lopp.slice(0,5);
  document.getElementById('muuta-kuupaev').value=k.kuupaev.slice(0,10);
  document.getElementById('muuta-lisakulu').value=k.lisakulu_summa||k.lisakulu||0;
  document.getElementById('muuta-lisakulu-sel').value=k.lisakulu_selgitus||'';
  document.getElementById('muuta-komm').value=k.kommentaar||'';
  document.getElementById('muutaModal').style.display='flex';
}

async function salvestaMuutaKirje() {
  const id=document.getElementById('muuta-id').value;
  const algus=document.getElementById('muuta-algus').value;
  const lopp=document.getElementById('muuta-lopp').value;
  const kuupaev=document.getElementById('muuta-kuupaev').value;
  const lisakulu=document.getElementById('muuta-lisakulu').value||0;
  const lisakulu_selgitus=document.getElementById('muuta-lisakulu-sel').value;
  const kommentaar=document.getElementById('muuta-komm').value;
  // NB: serveri aadress on /tookirjed/:id (varem kutsuti olematut /kirjed/:id — muutmine ei salvestunud)
  const r = await api(`/api/admin/tookirjed/${id}`,{method:'PUT',body:JSON.stringify({algus,lopp,kuupaev,lisakulu_summa:lisakulu,lisakulu_selgitus,kommentaar})});
  if (!r || !r.ok) { teata((r && r.veateade) || 'Salvestamine ebaõnnestus'); return; }
  document.getElementById('muutaModal').style.display='none';
  laadiKokkuvote();
}

async function adminKustutaKirje(id) {
  if(!await kysi('Kustuta see töökirje?')) return;
  const r = await api(`/api/admin/tookirjed/${id}`,{method:'DELETE'});
  if (!r || !r.ok) { teata((r && r.veateade) || 'Kustutamine ebaõnnestus'); return; }
  laadiKokkuvote();
}

async function salvestaMuuTasu(kirjeId) {
  const tasu=document.getElementById(`muu-tasu-${kirjeId}`).value;
  if(!tasu||parseFloat(tasu)<=0) return alert('Sisesta korrektne tunnitasu');
  await api(`/api/admin/kirjed/${kirjeId}/muu-tasu`,{method:'PUT',body:JSON.stringify({tunnitasu:tasu})});
  laadiKokkuvote();
}

// ── KUU SULGEMINE ──────────────────────────────────────────────────
let kvLukkOlek = { aasta: null, kuu: null, lukus: false };
async function kvLukkUuenda(aasta, kuu) {
  const nupp = document.getElementById('kv-lukk-nupp');
  if (!nupp) return;
  const r = await api('/api/admin/kuu-lukud');
  const lukus = !!(r && r.ok && Array.isArray(r.lukud) && r.lukud.some(l => l.aasta === aasta && l.kuu === kuu));
  kvLukkOlek = { aasta, kuu, lukus };
  nupp.style.display = '';
  nupp.textContent = lukus ? '🔒 Kuu suletud — ava' : '🔓 Sulge kuu';
  nupp.className = lukus ? 'nupp roheline' : 'nupp hall';
}
async function kvLukkVaheta() {
  const { aasta, kuu, lukus } = kvLukkOlek;
  if (!aasta || !kuu) return;
  const KUUD_NIM = ['jaanuar','veebruar','märts','aprill','mai','juuni','juuli','august','september','oktoober','november','detsember'];
  const nimi = KUUD_NIM[kuu - 1] + ' ' + aasta;
  const kysimus = lukus
    ? 'Avad ' + nimi + '? Töötajad saavad siis selle kuu kirjeid jälle lisada, muuta ja kustutada.'
    : 'Sulged ' + nimi + '? Töötajad ei saa siis selle kuu töökirjeid ega lisakulusid enam lisada, muuta ega kustutada. Sina saad adminina ikka muuta. Kuu saab hiljem uuesti avada.';
  if (!await kysi(kysimus)) return;
  const r = await api('/api/admin/kuu-lukk', { method: 'POST', body: JSON.stringify({ aasta, kuu, lukus: !lukus }) });
  if (!r || !r.ok) { teata((r && r.veateade) || 'Ei õnnestunud'); return; }
  kvLukkUuenda(aasta, kuu);
}

// ── MAKSA KÕIK ─────────────────────────────────────────────────────
let mkKoikRead = [];
async function mkAvaKoikModal() {
  const t = new Date();
  document.getElementById('mk-koik-kuupaev').value = kpISO(t);
  document.getElementById('mk-koik-komm').value = '';
  document.getElementById('mk-koik-teade').style.display = 'none';
  const div = document.getElementById('mk-koik-read');
  div.innerHTML = '<div style="padding:16px;color:var(--hall)">Laadimine...</div>';
  document.getElementById('mkKoikModal').classList.add('avatud');
  const r = await api(`/api/admin/kokkuvote?aasta=${t.getFullYear()}&kuu=${t.getMonth() + 1}`);
  mkKoikRead = (Array.isArray(r) ? r : [])
    .map(w => ({ id: w.id, nimi: w.nimi, saldo: Math.round(parseFloat(w.saadaVeel) * 100) / 100 }))
    .filter(w => w.saldo > 0)
    .sort((a, b) => b.saldo - a.saldo);
  if (!mkKoikRead.length) {
    div.innerHTML = '<div style="padding:16px;color:var(--hall)">Kõik on makstud — kellelgi pole hetkel saada. 🎉</div>';
    mkKoikArvuta();
    return;
  }
  div.innerHTML = '<table class="mk-tabel"><thead><tr><th style="width:32px"></th><th>Töötaja</th><th class="mk-th-summa">Saada</th><th class="mk-th-summa">Maksan (€)</th></tr></thead><tbody>'
    + mkKoikRead.map((w, i) => `<tr>
        <td><input type="checkbox" class="mk-koik-cb" data-i="${i}" checked onchange="mkKoikArvuta()" style="width:auto"></td>
        <td>${mkEsc(w.nimi)}</td>
        <td class="mk-summa">${w.saldo.toFixed(2)} €</td>
        <td style="text-align:right"><input type="number" class="mk-koik-summa" data-i="${i}" value="${w.saldo.toFixed(2)}" step="0.01" min="0" oninput="mkKoikArvuta()" style="width:110px;text-align:right"></td>
      </tr>`).join('')
    + '</tbody></table>';
  mkKoikArvuta();
}
function mkKoikValitud() {
  const valitud = [];
  document.querySelectorAll('.mk-koik-cb').forEach(cb => {
    if (!cb.checked) return;
    const i = parseInt(cb.dataset.i, 10);
    const sisend = document.querySelector('.mk-koik-summa[data-i="' + i + '"]');
    const summa = Math.round(parseFloat(sisend && sisend.value) * 100) / 100;
    if (summa > 0) valitud.push({ worker_id: mkKoikRead[i].id, nimi: mkKoikRead[i].nimi, summa });
  });
  return valitud;
}
function mkKoikArvuta() {
  const valitud = mkKoikValitud();
  const kokku = valitud.reduce((s, m) => s + m.summa, 0);
  document.getElementById('mk-koik-summa').textContent = kokku.toLocaleString('et-EE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  document.getElementById('mk-koik-arv').textContent = valitud.length ? '· ' + valitud.length + ' töötajat' : '';
  document.getElementById('mk-koik-nupp').disabled = !valitud.length;
}
function mkSuljeKoikModal() { document.getElementById('mkKoikModal').classList.remove('avatud'); }
document.getElementById('mkKoikModal')?.addEventListener('click', function(e){ if (e.target === this) mkSuljeKoikModal(); });
async function mkSalvestaKoik() {
  const valitud = mkKoikValitud();
  const kuupaev = document.getElementById('mk-koik-kuupaev').value;
  const kommentaar = document.getElementById('mk-koik-komm').value;
  if (!valitud.length) return;
  if (!kuupaev) return naitaTeade('mk-koik-teade', 'viga', 'Vali kuupäev');
  const kokku = valitud.reduce((s, m) => s + m.summa, 0);
  if (!await kysi('Salvestad ' + valitud.length + ' makset kokku ' + kokku.toFixed(2) + ' €?\n\n' + valitud.map(m => m.nimi + ': ' + m.summa.toFixed(2) + ' €').join('\n'))) return;
  const nupp = document.getElementById('mk-koik-nupp');
  nupp.disabled = true;
  const r = await api('/api/admin/maksed/mitu', { method: 'POST', body: JSON.stringify({ kuupaev, kommentaar, maksed: valitud.map(m => ({ worker_id: m.worker_id, summa: m.summa })) }) });
  nupp.disabled = false;
  if (!r || !r.ok) return naitaTeade('mk-koik-teade', 'viga', (r && r.veateade) || 'Ei õnnestunud');
  mkKvSaldodCache = null;
  mkSuljeKoikModal();
  await laadiMaksed();
  teata('✅ ' + r.lisatud + ' makset salvestatud, kokku ' + r.kokku + ' €');
}

// ── KATE KLIENTIDE KAUPA ───────────────────────────────────────────
let kateViimane = { aasta: null, kuu: null };
async function laadiKate(aasta, kuu) {
  const div = document.getElementById('kateKast');
  if (!div) return;
  kateViimane = { aasta, kuu };
  const r = await api(`/api/admin/kate?aasta=${aasta}&kuu=${kuu}`);
  const read = (r && r.ok && Array.isArray(r.read)) ? r.read : [];
  if (!read.length) { div.innerHTML = '<div style="color:var(--hall);font-size:13px">Sel kuul pole töökirjeid.</div>'; return; }
  const sum = k => read.reduce((s, x) => s + (parseFloat(x[k]) || 0), 0);
  const koikHinnaga = read.every(x => x.hind != null);
  const kateKokku = read.reduce((s, x) => s + (x.kate == null ? 0 : parseFloat(x.kate)), 0);
  div.innerHTML = `<div style="overflow-x:auto"><table class="dash-tabel"><thead><tr>
      <th>Klient</th><th class="num">Tunnid</th><th class="num">Arve hind €/h</th><th class="num">Arvele (km-ta)</th>
      <th class="num">Töötajate tasu</th><th class="num" title="Kilomeetrid ja töökirjete lisakulud">Km + kulud</th><th class="num">Kate €</th></tr></thead><tbody>`
    + read.map(x => `<tr>
        <td>${tmEsc(x.nimi)}</td>
        <td class="num">${fH(x.tunnid)}</td>
        <td class="num"><input type="text" inputmode="decimal" value="${x.hind == null ? '' : String(x.hind).replace('.', ',')}" placeholder="määra" style="width:80px;text-align:right;padding:4px 6px" onchange="salvestaKateHind(${x.id}, this.value)"></td>
        <td class="num">${x.arvele == null ? '<span style="color:var(--hall)">—</span>' : fEur(x.arvele)}</td>
        <td class="num">${fEur(x.tasu)}</td>
        <td class="num">${fEur(x.kulud)}</td>
        <td class="num" style="font-weight:700;color:${x.kate == null ? 'var(--hall)' : (parseFloat(x.kate) >= 0 ? 'var(--roheline)' : 'var(--punane)')}">${x.kate == null ? '—' : fEur(x.kate)}</td>
      </tr>`).join('')
    + `<tr style="font-weight:700"><td>KOKKU</td><td class="num">${fH(sum('tunnid'))}</td><td></td>
        <td class="num">${fEur(sum('arvele'))}</td><td class="num">${fEur(sum('tasu'))}</td><td class="num">${fEur(sum('kulud'))}</td>
        <td class="num">${fEur(kateKokku)}${koikHinnaga ? '' : ' <span style="font-weight:400;color:var(--hall);font-size:11px">(ilma hinnata klientideta)</span>'}</td></tr>`
    + '</tbody></table></div>'
    + '<div style="font-size:12px;color:var(--hall);margin-top:8px">Kate = arvele − töötajate tasu − km ja kulud. Arve hind on käibemaksuta tunnihind, mida klient maksab; see jääb meelde. Arvete käibemaks siin ei kajastu.</div>';
}
async function salvestaKateHind(id, vaartus) {
  const r = await api(`/api/admin/ettevotted/${id}/tunnihind`, { method: 'PUT', body: JSON.stringify({ hind: vaartus.trim() }) });
  if (!r || !r.ok) { teata((r && r.veateade) || 'Ei õnnestunud salvestada'); return; }
  if (kateViimane.aasta) laadiKate(kateViimane.aasta, kateViimane.kuu);
}

// PIN-kood on nimekirjas peidetud (nt kui ekraan on teistele näha). Vajutus näitab; otsing PIN-i järgi töötab edasi.
function pinPeidetud(pin) {
  const p = tmEsc(pin || '');
  if (!p) return '—';
  return `<span class="pin-peidetud" title="Näita PIN-koodi" style="cursor:pointer;letter-spacing:2px" onclick="event.stopPropagation();this.textContent=this.dataset.pin;this.style.letterSpacing='';this.onclick=null" data-pin="${p}">••••</span>`;
}

// ── TÖÖKIRJE MUUDATUSTE AJALUGU (ainult admin) ─────────────────────
// Avaneb, kui vajutada töökirje real "✏️ MUUDETUD" märgile. Näitab iga muudatuse aega, tegijat
// ja muutunud välju (vana → uus). Andmed tulevad /api/admin/tookirje-ajalugu (noudaAdmin).
async function naitaKirjeAjalugu(kirjeId) {
  const vana = document.getElementById('kirjeAjaluguAken');
  if (vana) vana.remove();
  const kate = document.createElement('div');
  kate.id = 'kirjeAjaluguAken';
  kate.setAttribute('style', 'position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:3000;display:flex;align-items:flex-start;justify-content:center;padding:40px 16px;overflow-y:auto');
  kate.innerHTML = `<div style="background:var(--bg2);color:var(--tekst);border:0.5px solid var(--piir);border-radius:14px;width:100%;max-width:560px;padding:18px 18px 14px;box-shadow:0 20px 50px rgba(0,0,0,0.5)">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
      <div style="font-size:15px;font-weight:700;flex:1">✏️ Töökirje muudatused</div>
      <button id="kirjeAjaluguSulge" style="background:var(--bg3);border:0.5px solid var(--piir);border-radius:8px;color:var(--tekst);padding:5px 10px;cursor:pointer;font-size:13px">✕</button>
    </div>
    <div id="kirjeAjaluguSisu" style="font-size:13px;color:var(--hall)">Laadimine...</div>
  </div>`;
  document.body.appendChild(kate);
  const sulge = () => { kate.remove(); document.removeEventListener('keydown', esc, true); };
  const esc = (e) => { if (e.key === 'Escape') sulge(); };
  document.addEventListener('keydown', esc, true);
  kate.addEventListener('click', (e) => { if (e.target === kate) sulge(); });
  document.getElementById('kirjeAjaluguSulge').onclick = sulge;

  const r = await api('/api/admin/tookirje-ajalugu/' + encodeURIComponent(kirjeId));
  const sisu = document.getElementById('kirjeAjaluguSisu');
  if (!sisu) return;
  if (!r || !r.ok) { sisu.innerHTML = `<span style="color:#ef4444">${tmEsc((r && r.veateade) || 'Ajalugu ei õnnestunud laadida')}</span>`; return; }

  const aegStr = (a) => a ? new Date(a).toLocaleString('et-EE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
  let html = '';
  if (r.kirje) {
    html += `<div style="margin-bottom:12px;color:var(--hall);font-size:12px">${r.kirje.tootaja_nimi ? tmEsc(r.kirje.tootaja_nimi) + ' · ' : ''}Algselt sisestatud: <b style="color:var(--tekst3)">${aegStr(r.kirje.loodud)}</b></div>`;
  }
  if (!r.muudatused.length) {
    html += `<div style="padding:12px;background:var(--bg3);border-radius:8px">Täpsemat muudatuste logi selle kirje kohta ei leitud${r.kirje && r.kirje.muudetud_tootaja ? ' — teada on ainult viimase muutmise aeg: <b>' + aegStr(r.kirje.muudetud_tootaja) + '</b>' : ''}.</div>`;
  } else {
    html += r.muudatused.slice().reverse().map(m => {
      const varv = m.admin ? '#5b9cf6' : '#fbbf24';
      const read = m.valjad.length ? m.valjad.map(v => `
        <div style="display:grid;grid-template-columns:110px 1fr;gap:8px;padding:5px 0;border-top:0.5px solid var(--piir3)">
          <span style="color:var(--hall)">${tmEsc(v.vali)}</span>
          <span style="word-break:break-word"><span style="color:#ef4444;text-decoration:line-through">${tmEsc(v.vana === '' ? '—' : v.vana)}</span>
            <span style="color:var(--hall)"> → </span><span style="color:#4ade80;font-weight:600">${tmEsc(v.uus === '' ? '—' : v.uus)}</span></span>
        </div>`).join('')
        : `<div style="padding:5px 0;border-top:0.5px solid var(--piir3);color:var(--hall)">${m.taielik || m.admin ? 'Salvestati ilma muudatusteta' : 'Kellaajad ja kuupäev jäid samaks (kommentaari/km muudatusi enne 19.11.2026 ei logitud)'}</div>`;
      return `<div style="background:var(--bg3);border-left:3px solid ${varv};border-radius:8px;padding:8px 12px;margin-bottom:8px">
        <div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px">
          <b style="color:${varv}">${tmEsc(m.kes)}${m.admin ? '' : ' (töötaja)'}</b>
          <span style="color:var(--hall);font-size:12px">${aegStr(m.aeg)}</span>
        </div>${read}
      </div>`;
    }).join('');
  }
  sisu.innerHTML = html;
  sisu.style.color = 'var(--tekst)';
}


// ── TÖÖ | ERAELU menüüvaade (ainult kuvamine; iga mooduli õigusi kontrollib server eraldi) ──
function seaNavVaade(v) {
  if (v !== 'too' && v !== 'eraelu') v = 'too';
  suleInimesed(true);
  document.querySelectorAll('#sidebar-el .nav-vaade').forEach(function (el) { el.hidden = el.getAttribute('data-vaade') !== v; });
  document.querySelectorAll('#nav-lyliti button').forEach(function (b) {
    var on = b.getAttribute('data-vaade') === v;
    b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  var sb = document.getElementById('sidebar-el'); if (sb) sb.classList.toggle('vaade-eraelu', v === 'eraelu');
  // Paremal pool: eraelu vaates tööandmeid ei kuvata (kokkuvõte, finantsid, arved) — ainult eraelu kaardid
  var ma = document.querySelector('.main-area'); if (ma) ma.classList.toggle('vaade-eraelu', v === 'eraelu');
  var ea = document.getElementById('eraelu-avaleht'); if (ea) ea.hidden = v !== 'eraelu';
  var pk = document.getElementById('topbar-title');
  if (pk) {
    if (v === 'eraelu') { if (!pk.dataset.too) pk.dataset.too = pk.textContent; pk.textContent = 'Eraelu'; }
    else if (pk.dataset.too) { pk.textContent = pk.dataset.too; delete pk.dataset.too; }
  }
  if (v === 'eraelu' && typeof suljeMobiiliMenuu === 'function' && window.innerWidth <= 860) { try { suljeMobiiliMenuu(); } catch (e) {} }
  try { localStorage.setItem('navVaade', v); } catch (e) {}
  rfAdminVaade(v);
}
// RoyalCo Family raam (royalco-family.js): Eraelu vaates oma vasakmenüü, päis ja avaleht; Töö vaade jääb puutumata.
function rfAdminVaade(v) {
  if (!window.RF) return;
  var era = v === 'eraelu', p = document.getElementById('rf-admin-pais');
  document.body.classList.toggle('rf-eraelu', era);
  if (p) p.hidden = !era;
  if (!era) { document.body.classList.remove('rf-koos'); var k = document.querySelector('.rf-kylg'); if (k) k.remove(); return; }
  rfAdminKylg('kodu');
  RF.avaleht(document.getElementById('eraelu-avaleht'), { nimi: 'Ralf', konto: 'admin', lubatud: RF.koikKoodid(), too: true, vaade: seaNavVaade });
  document.getElementById('rf-admin-ava').onclick = function () {
    function vajuta(id) { var n = document.getElementById(id); return n ? function () { n.click(); } : null; }
    RF.menyy(this, [
      { tekst: 'Inimesed ja õigused', ikoon: 'inimesed', tee: avaInimesed },
      { tekst: 'Vaheta roll', ikoon: 'edasi', tee: function () { vrAvaModal(); } },
      { tekst: 'Logi välja', ikoon: 'sulge', ohtlik: true, tee: function () { välju(); } },
      { tekst: 'Logi admin kõigist seadmetest välja', ikoon: 'sulge', ohtlik: true, tee: function () { valjuKoikjalt(); } }
    ], 'Ralf · admin');
  };
}
function rfAdminKylg(aktiivne) {
  if (!window.RF || !document.body.classList.contains('rf-eraelu')) return;
  RF.kylg({ konto: 'admin', moodul: aktiivne, lubatud: RF.koikKoodid(), too: true, vaade: seaNavVaade, inimesed: avaInimesed });
  var t = document.getElementById('rf-admin-pealkiri'); if (t) t.textContent = aktiivne === 'inimesed' ? 'Inimesed ja õigused' : 'Eraelu';
}
(function () {
  var v = 'too';
  try { v = localStorage.getItem('navVaade') || 'too'; } catch (e) {}
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', algus);
  else algus();
  // /admin#inimesed — moodulite vasakmenüüst otse „Inimesed ja õigused“ vaatesse
  function algus() { if (location.hash === '#inimesed') { history.replaceState(null, '', location.pathname + location.search); seaNavVaade('eraelu'); avaInimesed(); } else seaNavVaade(v); }
})();


// ── INIMESED JA ERAELU ÕIGUSED (admini ERAELU avaleht) ──
// Load samades tabelites, mida moodulid ise kontrollivad; server kontrollib admini õigust (/api/admin/inimesed).
function ioApi(url, opts) {
  opts = opts || {}; opts.headers = Object.assign({ 'Content-Type': 'application/json', 'x-session-token': localStorage.getItem('adminToken') || '' }, opts.headers || {});
  return fetch(url, opts).then(function (r) { return r.json(); });
}
function ioEsc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function ioViga(t) { var e = document.getElementById('io-viga'); if (!e) return; e.textContent = t || ''; e.hidden = !t; }
var IO_MOODULID = [['pere', 'Pere köök'], ['kulujagaja', 'Kulujagaja'], ['reis', 'Reisiplaan'], ['padel', 'Padel'], ['viktoriin', 'Viktoriin'], ['kell', 'Pokkerikell']];
var ioAndmed = null;
async function ioLaadi() {
  var el = document.getElementById('io-read'); if (!el) return;
  var r = await ioApi('/api/admin/inimesed').catch(function () { return { ok: false, veateade: 'Ühenduse viga' }; });
  if (!r.ok) { el.innerHTML = '<div class="rf-kaart rf-tyhi">' + ioEsc(r.veateade || 'Ei saanud laadida') + '</div>'; return; }
  ioAndmed = r;
  // Lahti olnud read jäävad pärast muudatust lahti
  var lahti = {}; el.querySelectorAll('details[open]').forEach(function (d) { lahti[d.dataset.io] = true; });
  function kasutab(p) { return p.konto_tyyp === 'pere' || p.leibkond_id || IO_MOODULID.some(function (m) { return p[m[0]]; }); }
  function rida(p) { return ioRida(p, r, lahti['i' + p.id]); }
  var era = r.inimesed.filter(kasutab), muud = r.inimesed.filter(function (p) { return !kasutab(p); });
  el.innerHTML = '<h2 class="rf-h2">Kasutavad Eraelu</h2>' + (era.map(rida).join('') || '<div class="rf-kaart rf-tyhi">Veel mitte keegi</div>')
    + (muud.length ? '<details class="rf-voldik io-muud" data-io="muud"' + (lahti.muud ? ' open' : '') + '><summary>Näevad ainult tööd (' + muud.length + ')</summary><div>' + muud.map(rida).join('') + '</div></details>' : '');
}
function ioRida(p, r, lahti) {
  var pere = p.konto_tyyp === 'pere';
  var naeb = IO_MOODULID.filter(function (m) { return p[m[0]]; }).map(function (m) { return m[1]; });
  var sinu = p.leibkond_id && p.leibkond_id === r.minu_leibkond_id;
  // Pere köök: kelle nimekiri. Ilma leibkonnata inimene loob esimesel avamisel ise oma köögi, mida teised ei näe.
  var kelle = '';
  if (p.pere) {
    kelle = p.leibkonna_omanik
      ? '<div class="io-kelle">Oma nimekiri: <b>' + ioEsc(p.leibkond) + '</b></div>'
      : '<label class="rf-vali io-kelle">Kelle nimekirja ta Pere köögis näeb?<select onchange="ioLeibkond(' + p.id + ',this)" data-vana="' + (p.leibkond_id || '') + '">'
        + '<option value="">Oma nimekiri (teised ei näe)</option>'
        + (r.leibkonnad || []).map(function (l) { return '<option value="' + l.id + '"' + (l.id === p.leibkond_id ? ' selected' : '') + '>Ühine: ' + ioEsc(l.nimi) + (l.id === r.minu_leibkond_id ? ' (sinu pere)' : '') + '</option>'; }).join('')
        + '</select></label>'
        + (p.leibkond_id ? '' : '<p class="io-juhis">Loob oma nimekirja ise, kui avab Pere köögi esimest korda.</p>');
  }
  var kokku = naeb.length ? naeb.map(function (n) { return n === 'Pere köök' && p.leibkond_id && !p.leibkonna_omanik ? n + ' (ühine: ' + p.leibkond + ')' : n; }).join(', ') : 'Ainult töö';
  if (pere && !naeb.length) kokku = 'Ei näe veel midagi';
  var tyyp = pere ? '<button type="button" class="io-tyyp" onclick="ioTyyp(' + p.id + ',\'too\')">Tee töötajaks</button>'
    : (!p.ettevotteid && !p.too_ajalugu ? '<button type="button" class="io-tyyp" onclick="ioTyyp(' + p.id + ',\'pere\')">Tee pereliikmeks</button>' : '');
  return '<details class="rf-voldik io-isik" data-io="i' + p.id + '"' + (lahti ? ' open' : '') + '><summary><span class="io-nimi"><b>' + ioEsc(p.nimi) + '</b><small' + (sinu ? ' class="io-sinu"' : '') + '>' + ioEsc(kokku) + '</small></span>'
    + '<span class="io-silt ' + (pere ? 'pere' : 'too') + '">' + (pere ? 'Pereliige' : 'Töötaja') + '</span></summary><div><div class="io-lylitid">'
    + IO_MOODULID.map(function (m) { return '<label class="rf-lyliti">' + m[1] + '<input type="checkbox" role="switch"' + (p[m[0]] ? ' checked' : '') + ' onchange="ioOigus(' + p.id + ',\'' + m[0] + '\',this)"><i></i></label>' + (m[0] === 'pere' && kelle ? '<div class="io-lai">' + kelle + '</div>' : ''); }).join('')
    + '</div>' + tyyp + '</div></details>';
}
async function ioOigus(id, moodul, el) {
  ioViga('');
  var p = ioAndmed && ioAndmed.inimesed.find(function (x) { return x.id === id; });
  if (moodul === 'pere' && !el.checked && p && p.leibkond_id && !p.leibkonna_omanik && !confirm('Võtad Pere köögi ära? ' + p.nimi + ' ei näe enam nimekirja „' + p.leibkond + '“ (nimekiri jääb perele alles).')) { el.checked = true; return; }
  var r = await ioApi('/api/admin/inimesed/' + id + '/oigus', { method: 'PUT', body: JSON.stringify({ moodul: moodul, lubatud: el.checked }) }).catch(function () { return { ok: false, veateade: 'Ühenduse viga' }; });
  if (!r.ok) { el.checked = !el.checked; ioViga(r.veateade); return; }
  ioLaadi();
}
// Kelle nimekiri: tühi = oma (eemaldatakse ühisest, Pere köögi luba jääb alles), muidu valitud leibkonna ühine nimekiri.
async function ioLeibkond(id, sel) {
  ioViga('');
  var v = sel.value, p = ioAndmed && ioAndmed.inimesed.find(function (x) { return x.id === id; }), nimi = p ? p.nimi : 'Inimene';
  var kysi = v ? nimi + ' hakkab nägema ja muutma ühist nimekirja „' + sel.options[sel.selectedIndex].text.replace(/^Ühine: /, '') + '“. Kas sobib?'
    : nimi + ' saab oma nimekirja ega näe enam nimekirja „' + (p ? p.leibkond : '') + '“. Ühine nimekiri jääb alles. Kas sobib?';
  if (!confirm(kysi)) { sel.value = sel.dataset.vana; return; }
  var r = await ioApi('/api/admin/inimesed/' + id + '/leibkond', { method: 'PUT', body: JSON.stringify(v ? { leibkond_id: Number(v) } : {}) }).catch(function () { return { ok: false, veateade: 'Ühenduse viga' }; });
  if (!r.ok) { sel.value = sel.dataset.vana; ioViga(r.veateade); return; }
  ioLaadi();
}
// ── Inimesed ja õigused: eraldi vaade (menüüpunkt Eraelu → Haldus) ──
function avaInimesed() {
  var ma = document.querySelector('.main-area'); if (!ma) return;
  ma.classList.add('naita-inimesed');
  document.getElementById('inimesed-vaade').hidden = false;
  document.querySelectorAll('#sidebar-el .tab').forEach(function (t) { t.classList.toggle('ak', t.classList.contains('nav-inimesed')); });
  var pk = document.getElementById('topbar-title');
  if (pk) { if (!pk.dataset.enneInimesi) pk.dataset.enneInimesi = pk.textContent; pk.textContent = 'Inimesed ja õigused'; }
  if (typeof suljeMobiiliMenuu === 'function') { try { suljeMobiiliMenuu(); } catch (e) {} }
  rfAdminKylg('inimesed');
  ioLaadi();
}
function suleInimesed(vaikselt) {
  var ma = document.querySelector('.main-area');
  if (!ma || !ma.classList.contains('naita-inimesed')) return;
  ma.classList.remove('naita-inimesed');
  document.getElementById('inimesed-vaade').hidden = true;
  var n = document.querySelector('#sidebar-el .nav-inimesed'); if (n) n.classList.remove('ak');
  var pk = document.getElementById('topbar-title');
  if (pk && pk.dataset.enneInimesi) { pk.textContent = pk.dataset.enneInimesi; delete pk.dataset.enneInimesi; }
}
async function ioTyyp(id, tyyp) {
  ioViga('');
  if (tyyp === 'pere' && !confirm('Teha see konto pereliikmeks? Ta kaob töötajate nimekirjast ega pääse enam tööandmetele. Andmed jäävad alles ja saad igal ajal tagasi muuta.')) return;
  var r = await ioApi('/api/admin/inimesed/' + id + '/tyyp', { method: 'PUT', body: JSON.stringify({ konto_tyyp: tyyp }) }).catch(function () { return { ok: false, veateade: 'Ühenduse viga' }; });
  if (!r.ok) ioViga(r.veateade); else ioLaadi();
}
async function ioLisa() {
  ioViga('');
  var n = document.getElementById('io-nimi'), p = document.getElementById('io-pin');
  var r = await ioApi('/api/admin/inimesed', { method: 'POST', body: JSON.stringify({ nimi: n.value, pin: p.value }) }).catch(function () { return { ok: false, veateade: 'Ühenduse viga' }; });
  if (!r.ok) { ioViga(r.veateade); return; }
  n.value = ''; p.value = ''; ioLaadi();
}
