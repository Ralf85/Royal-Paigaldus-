// admin-arved.js — Arved, Müüjad, Oma arved. Viimane fail: kutsub lõpus init().
// ── ARVED ─────────────────────────────────────────────────────────
let avRead = [];
// Lidli arve raport (poe ja päeva kaupa, arvelduse ülevaate ümardatud andmetega) — tuleb autotäitmisest ja salvestatakse arvega
let avAruanne = null;

function avFmtEur(n) { return (parseFloat(n) || 0).toFixed(2).replace('.', ',') + ' €'; }

// Vanemad üleslaetud failid (enne kui koodis lisati failidele käsitsi .pdf laiend) on Cloudinary's
// salvestatud ilma laiendita — Cloudinary'i "raw" tüüp ei tea siis, mis failitüüp see on, ja
// brauser näitab tühja lehte. Lisame laiendi vaates endas juurde, kui see puudub, andmebaasi
// midagi muutmata.
function avFailUrl(url) {
  if (!url) return url;
  const viimaneOsa = url.split('/').pop().split('?')[0];
  if (/\.[a-zA-Z0-9]{2,5}$/.test(viimaneOsa)) return url;
  return url + '.pdf';
}

let avKliendidList = [];

// ── AVALEHE "VAJAB TÄHELEPANU" FILTER ─────────────────────────────────────
// Näitab nimekirjas täpselt neid kirjeid, mille avalehe plokk kokku luges (server annab id-d). Kehtib üle
// kuu-, müüja- ja staatusevaliku; kaob, kui muudetakse mõnda tabeli filtrit või avatakse Arved menüüst.
let avArvedLaetud = null, avTabelidLaetud = null, avArvetaLaetud = null;
let avTp = null, avTpJargmine = null;
const AV_TP_NIMED = {
  muuk: 'Üle tähtaja müügiarved', ost: 'Ostuarved 7 päeva jooksul',
  ost_yle: 'Üle tähtaja ostuarved', huvitamata: 'Hüvitamata kulud'
};
function avTpTabel() { return !avTp ? '' : (avTp.ryhm === 'muuk' ? 'arved' : 'sisse'); }
async function avAvaTahelepanu(ryhm) {
  if (!AV_TP_NIMED[ryhm]) return;
  const tabel = ryhm === 'muuk' ? 'arved' : 'sisse';
  const keha = tabel === 'arved' ? 'av-ajalugu-body' : 'av-sisseajalugu-body';
  if (document.getElementById(keha).style.display === 'none') avToggleKaart(keha, tabel === 'arved' ? 'av-ajalugu-nool' : 'av-sisseajalugu-nool');
  avTpJargmine = ryhm;
  avatTab(12);
  const kaart = document.getElementById(keha).closest('.kaart');
  kaart.scrollIntoView({ block: 'start' });
  try { await avArvedLaetud; await avTabelidLaetud; await avArvetaLaetud; } catch (e) {}
  if (document.getElementById('tab12').classList.contains('nhtav')) kaart.scrollIntoView({ block: 'start' });
}
// Küsib serverist värske nimekirja (pärast staatuse muutmist peab tasutud arve siit kaduma)
async function avTpVarskenda() {
  const tp = avTp;
  if (!tp) return;
  const r = await api('/api/arved/tahelepanu');
  if (avTp !== tp) return;
  const x = r && r.ok && r.ryhmad && r.ryhmad[tp.ryhm];
  if (!x) { avTp = null; teata('Filtrit ei saanud laadida, näitan kõiki kirjeid'); return; }
  tp.ids = new Set(x.ids); tp.arv = x.arv; tp.summa = x.summa;
}
// Filtri eemaldamine, kui kasutaja muudab selle tabeli tavalist filtrit. Tagastab true, kui filter oli peal.
function avTpEemalda(tabel) {
  if (avTpTabel() !== tabel) return false;
  avTp = null;
  return true;
}
function avTpNaitaKoiki() {
  if (avTpEemalda('arved')) avJoonistaArvedTabel();
  else if (avTpEemalda('sisse')) laadiSisseTabel();
}
function avTpRiba(tabel) {
  const riba = document.getElementById(tabel === 'arved' ? 'av-tp-riba' : 'as-tp-riba');
  if (!riba) return;
  // Ostuarvete nimekirja kohal pole hüvitamise kokkuvõtet vaja (telefonis lükkaks see nimekirja alla)
  if (tabel === 'sisse') document.getElementById('as-huvitamine').style.display = avTpTabel() === 'sisse' && avTp.ryhm !== 'huvitamata' ? 'none' : '';
  if (avTpTabel() !== tabel || !avTp.ids) { riba.style.display = 'none'; return; }
  riba.style.display = '';
  riba.innerHTML = `<span><b>${AV_TP_NIMED[avTp.ryhm]}</b> · ${avTp.arv} ${avTp.ryhm === 'huvitamata' ? 'kulu' : (avTp.arv === 1 ? 'arve' : 'arvet')} · ${fEur(avTp.summa)}</span>
    <button type="button" class="nupp hall" onclick="avTpNaitaKoiki()">✕ Näita kõiki</button>`;
}

async function laadiArved() {
  avTp = avTpJargmine ? { ryhm: avTpJargmine, ids: null } : null;
  avTpJargmine = null;
  const kliendid = await api('/api/arved/kliendid');
  avKliendidList = Array.isArray(kliendid) ? kliendid : [];
  const sel = document.getElementById('av-klient');
  const ettevotteOpts = kõikEttevotted.filter(e => e.tyyp !== 'edgf').map(e => `<option value="e-${e.id}">${e.nimi}</option>`).join('');
  const kliendiOpts = avKliendidList.map(k => `<option value="k-${k.id}">${k.nimi}</option>`).join('');
  sel.innerHTML = '<option value="">— Vali klient —</option>' +
    `<optgroup label="Minu ettevõtted">${ettevotteOpts}</optgroup>` +
    (kliendiOpts ? `<optgroup label="Muud kliendid">${kliendiOpts}</optgroup>` : '');
  avRenderAutotaitaNupud();
  const asSel = document.getElementById('as-ettevote');
  if (asSel) {
    asSel.innerHTML = '<option value="">— Muu / üldkulu —</option>' +
      kõikEttevotted.filter(e => e.tyyp !== 'edgf').map(e => `<option value="${e.id}">${e.nimi}</option>`).join('');
  }
  const alSel = document.getElementById('al-ettevote');
  if (alSel) {
    alSel.innerHTML = '<option value="">— vali —</option>' +
      kõikEttevotted.filter(e => e.tyyp !== 'edgf').map(e => `<option value="${e.id}">${e.nimi}</option>`).join('');
  }
  const kmAlgusEl = document.getElementById('km-algus');
  const kmLoppEl = document.getElementById('km-lopp');
  if (kmAlgusEl && !kmAlgusEl.value) {
    const t = new Date();
    kmAlgusEl.value = kpISO(new Date(t.getFullYear(), t.getMonth(), 1));
    kmLoppEl.value = kpISO(new Date(t.getFullYear(), t.getMonth() + 1, 0));
  }
  const kpEl = document.getElementById('av-kuupaev');
  if (kpEl && !kpEl.value) kpEl.value = kpISO(new Date());
  const asKpEl = document.getElementById('as-kuupaev');
  if (asKpEl && !asKpEl.value) asKpEl.value = kpISO(new Date());

  const kuuSel = document.getElementById('av-kuu-valik');
  const aastaSel = document.getElementById('av-aasta-valik');
  if (kuuSel && !kuuSel.options.length) {
    const t = new Date();
    KUUD.forEach((k, i) => { const o = document.createElement('option'); o.value = i + 1; o.textContent = k; if (i === t.getMonth()) o.selected = true; kuuSel.appendChild(o); });
    for (let y = t.getFullYear(); y >= t.getFullYear() - 2; y--) { const o = document.createElement('option'); o.value = y; o.textContent = y; if (y === t.getFullYear()) o.selected = true; aastaSel.appendChild(o); }
  }

  await avmLaadiMuujad();
  avTabelidLaetud = Promise.all([laadiArvedTabel(), laadiSisseTabel()]);
  avSisseDropzoneSeadista();
  avLaadiDropzoneSeadista();
  avSumupDropzoneSeadista();
  avKiirDropzoneSeadista();
  await avPreviewNumber();
  if (!avRead.length) avLisaRida();
  avJoonistaRead();
}

// ── MÜÜJAD (adminni enda mitme ettevõtte haldus, sama muster mis töötaja Minu Arved moodulis) ──
let avmMuujad = [];
let avKmProtsent = 24;
async function avmLaadiMuujad() {
  const r = await api('/api/arved/muujad');
  avmMuujad = (r && r.ok && Array.isArray(r.muujad)) ? r.muujad : [];
  avmRenderNimekiri();
  avmRenderValik();
}
function avmRenderNimekiri() {
  const div = document.getElementById('avm-nimekiri');
  if (!avmMuujad.length) {
    div.innerHTML = '<div style="font-size:12px;color:var(--hall);padding:8px 0">Ühtegi ettevõtet pole veel lisatud — lisa esimene allolevast nupust.</div>';
    return;
  }
  div.innerHTML = avmMuujad.map(m => `
    <div style="display:flex;align-items:center;gap:8px;padding:9px 0;border-bottom:0.5px solid var(--piir2);flex-wrap:wrap">
      ${m.logo_url ? `<img src="${m.logo_url}" style="width:44px;height:30px;object-fit:contain;background:var(--sisend-bg);border-radius:5px">` : ''}
      <div style="flex:1;min-width:140px">
        <div style="font-size:13px;font-weight:600">${m.ettevote_nimi}${m.vaikimisi ? ' <span style="font-size:10px;color:#4ade80">★ vaikimisi</span>' : ''}</div>
        <div style="font-size:11px;color:var(--hall)">${m.km_kohuslane ? 'Käibemaksukohuslane (24%)' : 'Ei ole käibemaksukohuslane (0%)'}${m.arve_prefiks ? ` · Arve nr: <b style="color:var(--tekst2)">${m.arve_prefiks}-AAKK-001</b>` : ''}</div>
      </div>
      ${!m.vaikimisi ? `<button type="button" class="nupp hall" style="padding:5px 10px;font-size:11px" onclick="avmTeeVaikimisi(${m.id})">Tee vaikimisi</button>` : ''}
      <button type="button" class="nupp hall" style="padding:5px 10px;font-size:11px" onclick="avmMuudaMuuja(${m.id})">✏️</button>
      <button type="button" class="nupp punane" style="padding:5px 10px;font-size:11px" onclick="avmKustuta(${m.id})">🗑</button>
    </div>
  `).join('');
}
function avmRenderValik() {
  const sel = document.getElementById('av-muuja');
  sel.innerHTML = avmMuujad.map(m => `<option value="${m.id}">${m.ettevote_nimi}</option>`).join('');
  if (avmMuujad.length) {
    const vaikimisi = avmMuujad.find(m => m.vaikimisi) || avmMuujad[0];
    sel.value = vaikimisi.id;
  }
  avmMuujaValitud();
}
function avmMuujaValitud() {
  const id = parseInt(document.getElementById('av-muuja').value, 10);
  const m = avmMuujad.find(x => x.id === id);
  avKmProtsent = avMuudetavArve ? (parseFloat(avMuudetavArve.kaibemaks_protsent) || 0) : ((m && m.km_kohuslane) ? 24 : 0);
  avJoonistaRead();
  avPreviewNumber();
}
function avmAvaKaartJaKeri() {
  avSuljeUusArveModal();
  const keha = document.getElementById('avm-body');
  if (keha.style.display === 'none') avToggleKaart('avm-body', 'avm-nool');
  document.getElementById('avm-muujad-kaart').scrollIntoView({ behavior: 'smooth' });
}
function avmAvaVorm() {
  document.getElementById('avm-id').value = '';
  ['avm-nimi', 'avm-aadress', 'avm-rgkood', 'avm-kmkr', 'avm-telefon', 'avm-epost', 'avm-swift', 'avm-pangakonto', 'avm-prefiks'].forEach(id => {
    document.getElementById(id).value = '';
  });
  document.getElementById('avm-km-kohuslane').checked = true;
  document.getElementById('avm-logo-plokk').style.display = 'none';
  document.getElementById('avm-teade').style.display = 'none';
  document.getElementById('avm-vorm').style.display = 'block';
}
function avmSuljeVorm() {
  document.getElementById('avm-vorm').style.display = 'none';
}
function avmMuudaMuuja(id) {
  const m = avmMuujad.find(x => x.id === id);
  if (!m) return;
  document.getElementById('avm-id').value = m.id;
  document.getElementById('avm-nimi').value = m.ettevote_nimi || '';
  document.getElementById('avm-aadress').value = m.aadress || '';
  document.getElementById('avm-rgkood').value = m.rg_kood || '';
  document.getElementById('avm-kmkr').value = m.kmkr || '';
  document.getElementById('avm-telefon').value = m.telefon || '';
  document.getElementById('avm-epost').value = m.epost || '';
  document.getElementById('avm-swift').value = m.swift || '';
  document.getElementById('avm-pangakonto').value = m.pangakonto || '';
  document.getElementById('avm-prefiks').value = m.arve_prefiks || '';
  document.getElementById('avm-km-kohuslane').checked = m.km_kohuslane !== false;
  const logoPlokk = document.getElementById('avm-logo-plokk');
  logoPlokk.style.display = 'block';
  document.getElementById('avm-logo-eelvaade').innerHTML = m.logo_url ? `<img src="${m.logo_url}" style="width:100%;height:100%;object-fit:contain">` : '—';
  document.getElementById('avm-logo-eemalda-nupp').style.display = m.logo_url ? 'inline-block' : 'none';
  document.getElementById('avm-teade').style.display = 'none';
  document.getElementById('avm-vorm').style.display = 'block';
}
async function avmSalvesta() {
  const id = document.getElementById('avm-id').value;
  const nimi = document.getElementById('avm-nimi').value.trim();
  const teade = document.getElementById('avm-teade');
  if (!nimi) return naitaTeade('avm-teade', 'viga', 'Sisesta ettevõtte nimi');
  const body = {
    ettevote_nimi: nimi,
    aadress: document.getElementById('avm-aadress').value.trim(),
    rg_kood: document.getElementById('avm-rgkood').value.trim(),
    kmkr: document.getElementById('avm-kmkr').value.trim(),
    telefon: document.getElementById('avm-telefon').value.trim(),
    epost: document.getElementById('avm-epost').value.trim(),
    swift: document.getElementById('avm-swift').value.trim(),
    pangakonto: document.getElementById('avm-pangakonto').value.trim(),
    arve_prefiks: document.getElementById('avm-prefiks').value.trim().toUpperCase(),
    km_kohuslane: document.getElementById('avm-km-kohuslane').checked
  };
  const r = id
    ? await api('/api/arved/muujad/' + id, { method: 'PUT', body: JSON.stringify(body) })
    : await api('/api/arved/muujad', { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) return naitaTeade('avm-teade', 'viga', r.veateade || 'Salvestamine ebaõnnestus');
  avmSuljeVorm();
  await avmLaadiMuujad();
}
async function avmTeeVaikimisi(id) {
  await api('/api/arved/muujad/' + id + '/vaikimisi', { method: 'PUT' });
  await avmLaadiMuujad();
}
async function avmKustuta(id) {
  if (!await kysi('Kustutada see ettevõte?')) return;
  const r = await api('/api/arved/muujad/' + id, { method: 'DELETE' });
  if (!r.ok) return alert('Viga: ' + (r.veateade || 'kustutamine ebaõnnestus'));
  await avmLaadiMuujad();
}
async function avmLogoValitud(input) {
  const id = document.getElementById('avm-id').value;
  if (!id) return alert('Salvesta enne ettevõte ära, siis saad logo lisada.');
  if (!input.files || !input.files[0]) return;
  const fd = new FormData();
  fd.append('logo', input.files[0]);
  const res = await fetch('/api/arved/muujad/' + id + '/logo', { method: 'POST', headers: { 'x-session-token': TOKEN }, body: fd });
  const r = await res.json();
  input.value = '';
  if (!r.ok) return alert('Viga: ' + (r.veateade || 'üleslaadimine ebaõnnestus'));
  document.getElementById('avm-logo-eelvaade').innerHTML = `<img src="${r.logo_url}" style="width:100%;height:100%;object-fit:contain">`;
  document.getElementById('avm-logo-eemalda-nupp').style.display = 'inline-block';
  await avmLaadiMuujad();
}
async function avmEemaldaLogo() {
  const id = document.getElementById('avm-id').value;
  if (!id) return;
  await api('/api/arved/muujad/' + id + '/logo', { method: 'DELETE' });
  document.getElementById('avm-logo-eelvaade').innerHTML = '—';
  document.getElementById('avm-logo-eemalda-nupp').style.display = 'none';
  await avmLaadiMuujad();
}

// avMuudetavArve: null = uus arve; objekt = olemasoleva arve parandamine (sama number, ilma kreeditarveta).
let avMuudetavArve = null;
function avAvaUusArveModal() {
  if (avMuudetavArve) avLopetaMuutmine(true);
  document.getElementById('avUusArveModal').classList.add('avatud');
}
function avSuljeUusArveModal() {
  document.getElementById('avUusArveModal').classList.remove('avatud');
  if (avMuudetavArve) avLopetaMuutmine(true);
}
// Muutmisrežiimi lõpp: vorm tagasi "Uus arve" kujule. tyhjenda=true puhastab ka ostja väljad ja read.
function avLopetaMuutmine(tyhjenda) {
  avMuudetavArve = null;
  document.getElementById('av-modal-pealkiri').textContent = '➕ Uus arve';
  document.getElementById('av-salvesta-nupp').textContent = '💾 Salvesta ja loo PDF';
  document.getElementById('av-muuja').disabled = false;
  if (tyhjenda) {
    ['av-ostja-nimi', 'av-ostja-aadress', 'av-ostja-rgkood', 'av-ostja-kmkr', 'av-kontaktisik', 'av-po', 'av-algus', 'av-lopp']
      .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    document.getElementById('av-klient').value = '';
    document.getElementById('av-kuupaev').value = kpISO(new Date());
    document.getElementById('av-ostja-valjad').style.display = 'none';
    document.getElementById('av-uus-klient-link').style.display = 'block';
    const info = document.getElementById('av-viimane-info'); if (info) info.style.display = 'none';
    avRead = [];
    avAruanne = null;
    avLisaRida();
  }
  avmMuujaValitud(); // taastab müüja käibemaksu % ja järgmise numbri
}

// Avab olemasoleva arve muutmiseks samas vormis.
async function avMuudaArve(id) {
  const r = await api('/api/arved/' + id);
  if (!r || !r.ok) return teata('Arvet ei saanud avada: ' + ((r && r.veateade) || ''));
  const a = r.arve;
  if (a.fail_url) return teata('See arve on üles laaditud failina — selle sisu siin muuta ei saa.');
  if (a.kreedit_algne_arve_id) return teata('Kreeditarvet ei saa muuta.');
  if (avArvedList.some(x => x.kreedit_algne_arve_id === a.id)) return teata('Sellele arvele on juba tehtud kreeditarve — seda enam muuta ei saa.');
  avMuudetavArve = a;
  document.getElementById('avUusArveModal').classList.add('avatud');
  document.getElementById('av-modal-pealkiri').textContent = '✏️ Muuda arvet ' + a.number;
  document.getElementById('arve-jargmine-nr').textContent = a.staatus === 'makstud' ? 'NB! arve on märgitud makstuks' : 'number jääb samaks';
  document.getElementById('av-salvesta-nupp').textContent = '💾 Salvesta muudatused';
  // Müüja ja käibemaks jäävad arve omaks (number on müüja numbriseeriast).
  const muujaSel = document.getElementById('av-muuja');
  if (a.muuja_id) muujaSel.value = String(a.muuja_id);
  muujaSel.disabled = true;
  // Klient: Minu ettevõte (e-id) või salvestatud klient (k-id) nime järgi, muidu käsitsi.
  const kSel = document.getElementById('av-klient');
  let valik = a.ettevote_id ? 'e-' + a.ettevote_id : '';
  if (!valik) {
    const k = avKliendidList.find(x => (x.nimi || '').trim().toLowerCase() === (a.ostja_nimi || '').trim().toLowerCase());
    if (k) valik = 'k-' + k.id;
  }
  kSel.value = valik;
  if (kSel.value !== valik) kSel.value = '';
  avKlientMuutus(); // täidab välja kliendi andmetega — kirjutame need allpool arve enda andmetega üle
  document.getElementById('av-ostja-valjad').style.display = 'block';
  document.getElementById('av-uus-klient-link').style.display = 'none';
  const kp = String(a.kuupaev).slice(0, 10), tahtaeg = String(a.maksetahtaeg || '').slice(0, 10);
  document.getElementById('av-kuupaev').value = kp;
  if (tahtaeg) document.getElementById('av-maksetahtaeg-paevad').value = Math.max(1, Math.round((new Date(tahtaeg) - new Date(kp)) / 86400000));
  document.getElementById('av-ostja-nimi').value = a.ostja_nimi || '';
  document.getElementById('av-ostja-aadress').value = a.ostja_aadress || '';
  document.getElementById('av-ostja-rgkood').value = a.ostja_rg_kood || '';
  document.getElementById('av-ostja-kmkr').value = a.ostja_kmkr || '';
  document.getElementById('av-kontaktisik').value = a.kontaktisik || '';
  document.getElementById('av-viide-tyyp').value = a.viide_tyyp === 'projekt' ? 'projekt' : 'po';
  avViideTyypMuutus();
  document.getElementById('av-po').value = a.po_number || '';
  document.getElementById('av-algus').value = a.algus ? String(a.algus).slice(0, 10) : '';
  document.getElementById('av-lopp').value = a.lopp ? String(a.lopp).slice(0, 10) : '';
  avKmProtsent = parseFloat(a.kaibemaks_protsent) || 0;
  avAruanne = a.aruanne || null;
  avRead = (r.read || []).map(x => ({
    kirjeldus: x.kirjeldus || '', kogus: parseFloat(x.kogus) || 0, uhik: x.uhik || '',
    hind: parseFloat(x.hind) || 0, summa: parseFloat(x.summa) || 0,
    detail: Array.isArray(x.detail) && x.detail.length ? x.detail : undefined
  }));
  if (!avRead.length) avRead.push({ kirjeldus: '', kogus: 1, uhik: '', hind: 0, summa: 0 });
  avJoonistaRead();
  naitaTeade('arve-teade', 'ok', '✏️ Paranda vajalik ja vajuta „Salvesta muudatused". Number ' + a.number + ' jääb samaks.');
}
function avAvaLisaKuluModal() {
  document.getElementById('avLisaKuluModal').classList.add('avatud');
}
function avSuljeLisaKuluModal() {
  document.getElementById('avLisaKuluModal').classList.remove('avatud');
}
document.getElementById('avUusArveModal')?.addEventListener('click', function(e) { if (e.target === this) avSuljeUusArveModal(); });
document.getElementById('avLisaKuluModal')?.addEventListener('click', function(e) { if (e.target === this) avSuljeLisaKuluModal(); });

function avKuuMuutus() {
  avTpEemalda('sisse');
  laadiArvedTabel();
  laadiSisseTabel();
}

function avKmAnalyysKaesolevKuu() {
  const t = new Date();
  const algus = new Date(t.getFullYear(), t.getMonth(), 1);
  const lopp = new Date(t.getFullYear(), t.getMonth() + 1, 0);
  document.getElementById('km-algus').value = kpISO(algus);
  document.getElementById('km-lopp').value = kpISO(lopp);
  avUuendaKmAnalyys();
}
function avVahemikuFiltreeri(list, kpVali, algus, lopp) {
  if (!algus || !lopp) return list;
  return list.filter(x => {
    const kp = String(x[kpVali]).split('T')[0];
    return kp >= algus && kp <= lopp;
  });
}
async function avUuendaKmAnalyys() {
  const algus = document.getElementById('km-algus').value;
  const lopp = document.getElementById('km-lopp').value;
  try {
    const [valja, sisse] = await Promise.all([
      api('/api/arved'),
      api('/api/arved/sisse')
    ]);
    const valjaList = avVahemikuFiltreeri(Array.isArray(valja) ? valja : [], 'kuupaev', algus, lopp);
    const sisseList = avVahemikuFiltreeri(Array.isArray(sisse) ? sisse : [], 'kuupaev', algus, lopp);
    const kmValjas = valjaList.reduce((s, a) => s + (parseFloat(a.kaibemaks) || 0), 0);
    const kmSisse = sisseList.reduce((s, x) => s + (parseFloat(x.kaibemaks) || 0), 0);
    const vahe = kmValjas - kmSisse;
    const vEl = document.getElementById('km-valjas');
    const sEl = document.getElementById('km-sisse');
    const dEl = document.getElementById('km-vahe');
    const dSiltEl = document.getElementById('km-vahe-silt');
    if (vEl) vEl.textContent = avFmtEur(kmValjas);
    if (sEl) sEl.textContent = avFmtEur(kmSisse);
    if (dEl) {
      dEl.textContent = avFmtEur(vahe);
      dEl.style.color = vahe >= 0 ? '#fbbf24' : '#4ade80';
    }
    if (dSiltEl) dSiltEl.textContent = vahe >= 0 ? 'Vahe — tasumisele Maksuametile' : 'Vahe — mahaarvamisele/tagasi';
    const kaive = valjaList.reduce((s, a) => s + (parseFloat(a.summa_km_ta) || 0), 0);
    const kulud = sisseList.reduce((s, x) => s + ((parseFloat(x.summa) || 0) - (parseFloat(x.kaibemaks) || 0)), 0);
    const kasum = kaive - kulud;
    const kEl = document.getElementById('dt-kaive');
    const kuEl = document.getElementById('dt-kulud');
    const kaEl = document.getElementById('dt-kasum');
    if (kEl) kEl.textContent = avFmtEur(kaive);
    if (kuEl) kuEl.textContent = avFmtEur(kulud);
    if (kaEl) { kaEl.textContent = avFmtEur(kasum); kaEl.style.color = kasum >= 0 ? '#4ade80' : '#ef4444'; }
  } catch (e) { }
}

async function avPreviewNumber() {
  if (avMuudetavArve) return; // muutmisel number ei muutu
  const njrEl = document.getElementById('arve-jargmine-nr');
  const muujaEl = document.getElementById('av-muuja');
  const kpEl = document.getElementById('av-kuupaev');
  const muujaId = muujaEl ? muujaEl.value : '';
  const kp = kpEl ? kpEl.value : '';
  const njr = await api(`/api/arved/jargmine-number?muuja_id=${encodeURIComponent(muujaId)}&kuupaev=${encodeURIComponent(kp)}`);
  if (njrEl && njr && njr.ok) njrEl.textContent = njr.number ? `järgmine number: ${njr.number}` : '';
}

let avPoList = [];
let avKontaktList = [];

function avViideTyyp() {
  return document.getElementById('av-viide-tyyp').value === 'projekt' ? 'projekt' : 'po';
}

function avViideTyypMuutus() {
  const tyyp = avViideTyyp();
  document.getElementById('av-viide-label').textContent = tyyp === 'projekt' ? 'Projektinumber (valikuline)' : 'PO number (valikuline)';
  document.getElementById('av-po').placeholder = tyyp === 'projekt' ? 'nt PRJ-2026-014' : 'nt 4501439102';
  const { tyyp: klienditüüp, id } = avKlientValik();
  avLaadiPoValikud(klienditüüp === 'ettevote' ? id : null);
}

async function avLaadiPoValikud(ettevoteId) {
  const sel = document.getElementById('av-po-valik');
  if (!ettevoteId) { avPoList = []; sel.innerHTML = '<option value="">— Vali salvestatud —</option>'; return; }
  const r = await api(`/api/arved/valikud?ettevote_id=${ettevoteId}&tyyp=${avViideTyyp()}`);
  avPoList = Array.isArray(r) ? r : [];
  sel.innerHTML = '<option value="">— Vali salvestatud —</option>' +
    avPoList.map(x => `<option value="${x.id}">${x.vaartus}${x.silt ? ' — ' + x.silt : ''}</option>`).join('');
}
function avPoValikMuutus() {
  const id = document.getElementById('av-po-valik').value;
  const item = avPoList.find(x => String(x.id) === id);
  if (item) document.getElementById('av-po').value = item.vaartus;
}
async function avSalvestaPoValik() {
  const kv = avKlientValik();
  const ettevoteId = kv.tyyp === 'ettevote' ? kv.id : null;
  const vaartus = document.getElementById('av-po').value.trim();
  const tyyp = avViideTyyp();
  const siltNimi = tyyp === 'projekt' ? 'projektinumber' : 'PO number';
  if (!ettevoteId) return naitaTeade('arve-teade', 'viga', `Vali enne klient (ettevõte) — ${siltNimi}d salvestuvad ettevõtte kaupa.`);
  if (!vaartus) return naitaTeade('arve-teade', 'viga', `${siltNimi} on tühi.`);
  const silt = (await kysiTeksti('Kellele see ' + siltNimi + ' kuulub? (nt Indrek) — jäta tühjaks kui pole vaja') || '').trim();
  const r = await api('/api/arved/valikud', { method: 'POST', body: JSON.stringify({ ettevote_id: ettevoteId, tyyp, vaartus, silt }) });
  if (r.ok) { await avLaadiPoValikud(ettevoteId); naitaTeade('arve-teade', 'ok', `✅ ${siltNimi} salvestatud valikusse.`); }
  else naitaTeade('arve-teade', 'viga', r.veateade || 'Salvestamine ebaõnnestus');
}

async function avLaadiKontaktValikud(ettevoteId) {
  const sel = document.getElementById('av-kontakt-valik');
  if (!ettevoteId) { avKontaktList = []; sel.innerHTML = '<option value="">— Vali salvestatud —</option>'; return; }
  const r = await api(`/api/arved/valikud?ettevote_id=${ettevoteId}&tyyp=kontakt`);
  avKontaktList = Array.isArray(r) ? r : [];
  sel.innerHTML = '<option value="">— Vali salvestatud —</option>' +
    avKontaktList.map(x => `<option value="${x.id}">${x.vaartus}</option>`).join('');
}
function avKontaktValikMuutus() {
  const id = document.getElementById('av-kontakt-valik').value;
  const item = avKontaktList.find(x => String(x.id) === id);
  if (item) document.getElementById('av-kontaktisik').value = item.vaartus;
}
async function avSalvestaKontaktValik() {
  const kv = avKlientValik();
  const ettevoteId = kv.tyyp === 'ettevote' ? kv.id : null;
  const vaartus = document.getElementById('av-kontaktisik').value.trim();
  if (!ettevoteId) return naitaTeade('arve-teade', 'viga', 'Vali enne klient (ettevõte) — kontaktisikud salvestuvad ettevõtte kaupa.');
  if (!vaartus) return naitaTeade('arve-teade', 'viga', 'Kontaktisiku väli on tühi.');
  const r = await api('/api/arved/valikud', { method: 'POST', body: JSON.stringify({ ettevote_id: ettevoteId, tyyp: 'kontakt', vaartus }) });
  if (r.ok) { await avLaadiKontaktValikud(ettevoteId); naitaTeade('arve-teade', 'ok', '✅ Kontaktisik salvestatud valikusse.'); }
  else naitaTeade('arve-teade', 'viga', r.veateade || 'Salvestamine ebaõnnestus');
}

function avKlientValik() {
  const raw = document.getElementById('av-klient').value;
  if (!raw) return { tyyp: null, id: null };
  const [pref, idStr] = raw.split('-');
  return { tyyp: pref === 'e' ? 'ettevote' : 'klient', id: idStr };
}

// Kliendi valimisel: millal viimati arve tehti, mis periood on kaetud ja mitu tundi on veel arveta.
let avViimanePaev = 0;
function avKpEt(s) { const o = String(s || '').split('-'); return o.length === 3 ? `${o[2]}.${o[1]}.${o[0]}` : (s || ''); }
function avKpLisa(s, paevi) { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + paevi); return kpISO(d); }
async function avNaitaViimaneArve() {
  const div = document.getElementById('av-viimane-info');
  if (!div) return;
  const raw = document.getElementById('av-klient').value;
  const paring = ++avViimanePaev;
  if (!raw) { div.style.display = 'none'; return; }
  div.style.display = 'block';
  div.innerHTML = '<span style="color:var(--hall)">Otsin viimast arvet…</span>';
  const r = await api('/api/arved/viimane?klient=' + encodeURIComponent(raw));
  if (paring !== avViimanePaev) return; // vahepeal valiti teine klient
  if (!r || !r.ok) { div.style.display = 'none'; return; }
  let html = '';
  if (r.viimane) {
    const v = r.viimane;
    const periood = v.algus && v.lopp ? ` · periood <b>${avKpEt(v.algus)} – ${avKpEt(v.lopp)}</b>` : '';
    html += `🧾 Viimane arve <b>${tmEsc(v.number)}</b> · ${avKpEt(v.kuupaev)}${periood} · ${avEurTekst(v.kokku)} €`
      + (v.staatus === 'makstud' ? ' <span style="color:#4ade80">makstud</span>' : ' <span style="color:#fbbf24">maksmata</span>');
    if (r.kaetud_kuni && (!v.lopp || r.kaetud_kuni !== v.lopp)) html += `<br>Arvetega kaetud kuni <b>${avKpEt(r.kaetud_kuni)}</b>`;
  } else {
    html += '🧾 Sellele kliendile pole veel arvet tehtud.';
  }
  const a = r.arveta;
  if (a) {
    if (a.kirjeid) {
      html += `<br>⏳ Arveta: <b>${avEurTekst(a.tunnid)} h</b> (${a.kirjeid} kirjet) · ${avKpEt(a.esimene)} – ${avKpEt(a.viimane)}`;
      const algus = r.kaetud_kuni ? avKpLisa(r.kaetud_kuni, 1) : a.esimene;
      html += ` <a href="#" style="color:var(--kuld,#c9a84c);font-weight:600" onclick="avKasutaPerioodi('${algus}','${a.viimane}');return false;">→ kasuta perioodina</a>`;
    } else if (r.kaetud_kuni) {
      html += '<br><span style="color:#4ade80">✓ Kõik tööd on arvetega kaetud</span>';
    }
  }
  div.innerHTML = html;
}
function avEurTekst(n) { return (Math.round((parseFloat(n) || 0) * 100) / 100).toFixed(2).replace(".", ","); }
function avKasutaPerioodi(algus, lopp) {
  document.getElementById('av-algus').value = algus;
  document.getElementById('av-lopp').value = lopp;
  naitaTeade('arve-teade', 'ok', `Periood ${avKpEt(algus)} – ${avKpEt(lopp)} — vajuta nüüd autotäitmise nuppu`);
}

function avKlientMuutus() {
  avRenderAutotaitaNupud();
  avNaitaViimaneArve();
  const valjadDiv = document.getElementById('av-ostja-valjad');
  const link = document.getElementById('av-uus-klient-link');
  const { tyyp, id } = avKlientValik();

  if (!tyyp) {
    valjadDiv.style.display = 'none';
    if (link) link.style.display = 'block';
    avLaadiPoValikud(null);
    avLaadiKontaktValikud(null);
    return;
  }
  valjadDiv.style.display = 'block';
  if (link) link.style.display = 'none';

  if (tyyp === 'ettevote') {
    const e = kõikEttevotted.find(x => String(x.id) === String(id));
    avLaadiPoValikud(id);
    avLaadiKontaktValikud(id);
    if (!e) return;
    document.getElementById('av-ostja-nimi').value = e.arve_nimi || e.nimi || '';
    document.getElementById('av-ostja-aadress').value = e.arve_aadress || '';
    document.getElementById('av-ostja-rgkood').value = e.arve_rg_kood || '';
    document.getElementById('av-ostja-kmkr').value = e.arve_kmkr || '';
    document.getElementById('av-kontaktisik').value = e.arve_kontakt_viimane || '';
    document.getElementById('av-maksetahtaeg-paevad').value = e.arve_maksetahtaeg_paevad || 14;
  } else {
    avLaadiPoValikud(null);
    avLaadiKontaktValikud(null);
    const k = avKliendidList.find(x => String(x.id) === String(id));
    if (!k) return;
    document.getElementById('av-ostja-nimi').value = k.nimi || '';
    document.getElementById('av-ostja-aadress').value = k.aadress || '';
    document.getElementById('av-ostja-rgkood').value = k.rg_kood || '';
    document.getElementById('av-ostja-kmkr').value = k.kmkr || '';
    document.getElementById('av-kontaktisik').value = k.kontaktisik || '';
    document.getElementById('av-maksetahtaeg-paevad').value = k.maksetahtaeg_paevad || 14;
  }
}

function avAvaUusKlient() {
  document.getElementById('av-klient').value = '';
  avRenderAutotaitaNupud();
  avNaitaViimaneArve();
  document.getElementById('av-ostja-valjad').style.display = 'block';
  document.getElementById('av-uus-klient-link').style.display = 'none';
  document.getElementById('av-ostja-nimi').value = '';
  document.getElementById('av-ostja-aadress').value = '';
  document.getElementById('av-ostja-rgkood').value = '';
  document.getElementById('av-ostja-kmkr').value = '';
  document.getElementById('av-kontaktisik').value = '';
  document.getElementById('av-maksetahtaeg-paevad').value = 14;
  avLaadiPoValikud(null);
  avLaadiKontaktValikud(null);
  document.getElementById('av-ostja-nimi').focus();
}

function avLisaRida(rida) {
  avRead.push(rida || { kirjeldus: '', kogus: 1, uhik: '', hind: 0, summa: 0 });
  avJoonistaRead();
}

function avEemaldaRida(idx) {
  avRead.splice(idx, 1);
  if (!avRead.length) avRead.push({ kirjeldus: '', kogus: 1, uhik: '', hind: 0, summa: 0 });
  avJoonistaRead();
}

// NB: varem kutsus iga klahvivajutus avJoonistaRead(), mis joonistas kogu tabeli uuesti —
// sisestusväli hävitati ja loodi uuesti, nii et kursor hüppas välja ja sai kirjutada ainult
// tähthaaval. Nüüd uuendame mudelit ja ainult arvutatud numbreid, välju ennast puutumata.
function avUuendaRida(idx, valjs, val) {
  avRead[idx][valjs] = val;
  if (valjs === 'kogus' || valjs === 'hind') {
    avRead[idx].summa = +((parseFloat(avRead[idx].kogus) || 0) * (parseFloat(avRead[idx].hind) || 0)).toFixed(2);
    const summaLahter = document.getElementById('av-rida-summa-' + idx);
    if (summaLahter) summaLahter.textContent = avFmtEur(avRead[idx].summa);
  }
  avUuendaKokkuvotted();
}

function avUuendaKokkuvotted() {
  const summaKmTa = avRead.reduce((s, r) => s + (parseFloat(r.summa) || 0), 0);
  const kaibemaks = summaKmTa * (avKmProtsent / 100);
  document.getElementById('av-summa-kmta').textContent = avFmtEur(summaKmTa);
  document.getElementById('av-kaibemaks').textContent = avFmtEur(kaibemaks);
  document.getElementById('av-kaibemaks-silt').textContent = `Käibemaks ${avKmProtsent}%`;
  document.getElementById('av-kokku').textContent = avFmtEur(summaKmTa + kaibemaks);
}

function avJoonistaRead() {
  const body = document.getElementById('av-read-body');
  body.innerHTML = avRead.map((r, idx) => `
    <tr>
      <td><input type="text" value="${(r.kirjeldus||'').replace(/"/g,'&quot;')}" oninput="avUuendaRida(${idx},'kirjeldus',this.value)">${Array.isArray(r.detail) && r.detail.length ? `<div style="font-size:11px;color:var(--hall);margin-top:2px">📎 ${r.detail.length} ${r.detail[0] && r.detail[0].tyyp === 'lisakulu' ? 'kulu' : 'sõitu'} eraldi aruandes (📎 nupp arvete nimekirjas)</div>` : ''}</td>
      <td><input type="number" step="0.1" value="${r.kogus}" oninput="avUuendaRida(${idx},'kogus',this.value)"></td>
      <td><input type="text" value="${r.uhik||''}" oninput="avUuendaRida(${idx},'uhik',this.value)"></td>
      <td><input type="number" step="0.01" value="${r.hind}" oninput="avUuendaRida(${idx},'hind',this.value)"></td>
      <td id="av-rida-summa-${idx}" style="text-align:right;font-weight:600">${avFmtEur(r.summa)}</td>
      <td><button onclick="avEemaldaRida(${idx})" style="background:none;border:none;color:var(--hall);cursor:pointer">✕</button></td>
    </tr>`).join('');
  avUuendaKokkuvotted();
}

// Fikseeritud tunnihinnad (€/h käibemaksuta) — peavad klappima serveri FIKS_TUNNIHINNAD-ga routes/arved.js-is.
const AV_FIKS_TUNNIHINNAD = { lidl: 27, cramo: 25 };

function avValitudEttevote() {
  const { tyyp, id } = avKlientValik();
  if (tyyp !== 'ettevote') return null;
  return kõikEttevotted.find(x => String(x.id) === String(id)) || null;
}

// Autotäitmise nupud sõltuvad valitud kliendist:
//   Lidl  -> ainult "Lidl – poodide kaupa" (tunnid + km objekti/poe kaupa, 27 €/h)
//   Cramo -> ainult "Cramo – töötajate kaupa" (tunnid töötaja kaupa, 25 €/h)
//   muu minu ettevõte (nt Merekohvik) -> mõlemad üldised nupud, hind küsitakse
function avRenderAutotaitaNupud() {
  const koht = document.getElementById('av-autotaita-nupud');
  if (!koht) return;
  const nupp = (viis, tekst, varv) =>
    `<button class="nupp hall" style="font-size:12px;padding:6px 12px${varv ? `;border:1px solid ${varv}` : ''}" onclick="avAutotaida('${viis}')">⚡ ${tekst}</button>`;
  const e = avValitudEttevote();
  if (!e) {
    koht.innerHTML = '<span style="font-size:11px;color:var(--hall)">Autotäitmiseks vali klient „Minu ettevõtete" alt (nt Lidl või Cramo)</span>';
    return;
  }
  if (e.tyyp === 'lidl') {
    koht.innerHTML = `<button class="nupp hall" style="font-size:12px;padding:6px 12px" title="Vaata päevad üle ja ümarda arvele minevad tunnid/km — töötajate kirjeid ei muuda" onclick="avAvaArveldus()">🧮 1. Arvelduse ülevaade</button>`
      + nupp('objektid', `2. Lidl – täida arve (${AV_FIKS_TUNNIHINNAD.lidl} €/h)`, '#eab308');
  } else if (e.tyyp === 'cramo') {
    koht.innerHTML = nupp('tootajad', `Cramo – täida töötajate kaupa (${AV_FIKS_TUNNIHINNAD.cramo} €/h)`, '#ef4444');
  } else {
    koht.innerHTML = nupp('objektid', 'Täida objektide kaupa') + nupp('tootajad', 'Täida töötajate kaupa');
  }
}

function avAvaArveldus() {
  const { tyyp, id } = avKlientValik();
  const q = new URLSearchParams();
  if (tyyp === 'ettevote' && id) q.set('ettevote', id);
  const a = document.getElementById('av-algus').value, l = document.getElementById('av-lopp').value;
  if (a) q.set('algus', a); if (l) q.set('lopp', l);
  window.open('/arveldus?' + q.toString(), '_blank');
}
async function avAutotaida(viis) {
  const { tyyp, id } = avKlientValik();
  const ettevoteId = tyyp === 'ettevote' ? id : null;
  const algus = document.getElementById('av-algus').value;
  const lopp = document.getElementById('av-lopp').value;
  if (!ettevoteId) return naitaTeade('arve-teade', 'viga', 'Autotäitmine töötab ainult "Minu ettevõtete" klientidega (Lidl/Cramo/Muu), mitte kolmanda osapoolega.');
  if (!algus || !lopp) return naitaTeade('arve-teade', 'viga', 'Vali periood (algus ja lõpp)!');
  const e = avValitudEttevote();
  let esitus_hind = e ? AV_FIKS_TUNNIHINNAD[e.tyyp] : 0;
  if (!esitus_hind) {
    const esitusHind = await kysiTeksti('Esitushind (€/h, käibemaksuta) — see hind läheb arvele KLIENDILE, mitte töötaja tunnitasu:', '27');
    if (esitusHind === null) return;
    esitus_hind = parseFloat(String(esitusHind).replace(',', '.')) || 0;
    if (!esitus_hind) return naitaTeade('arve-teade', 'viga', 'Sisesta korrektne esitushind');
  }
  const r = await api(`/api/arved/autotaita?ettevote_id=${ettevoteId}&algus=${algus}&lopp=${lopp}&viis=${viis}&esitus_hind=${esitus_hind}`);
  if (!r.ok) return naitaTeade('arve-teade', 'viga', r.veateade || 'Autotäitmine ebaõnnestus');
  if (!r.read.length) return naitaTeade('arve-teade', 'viga', 'Sellel perioodil ei leitud töökirjeid.' + (r.kaubik_teade ? ' ' + r.kaubik_teade : ''));
  avRead = r.read;
  avAruanne = r.aruanne || null;
  avJoonistaRead();
  // Lidl: näitame, kas ja mis kaubiku read lisati (või miks mitte) — vt routes/kaubik.js arveInfo
  if (r.kaubik_teade) naitaTeade('arve-teade', /^🚐 Lisatud/.test(r.kaubik_teade) ? 'ok' : 'viga', r.kaubik_teade);
}

// Kogub vormist arve andmed (kasutavad nii eelvaade kui salvestamine). Vea korral näitab teadet ja tagastab null.
function avArveKeha() {
  const { tyyp, id } = avKlientValik();
  const ettevoteId = tyyp === 'ettevote' ? id : null;
  const ostjaNimi = document.getElementById('av-ostja-nimi').value.trim();
  if (!ostjaNimi) { naitaTeade('arve-teade', 'viga', 'Sisesta ostja nimi!'); return null; }
  const kehtivadRead = avRead.filter(r => (r.kirjeldus || '').trim() && (parseFloat(r.summa) !== 0 || parseFloat(r.kogus) > 0));
  if (!kehtivadRead.length) { naitaTeade('arve-teade', 'viga', 'Lisa vähemalt üks arve rida!'); return null; }
  if (!avmMuujad.length) { naitaTeade('arve-teade', 'viga', 'Lisa enne vähemalt üks müüja-ettevõte "Müüjad" alt'); return null; }
  return {
    muuja_id: document.getElementById('av-muuja').value,
    ettevote_id: ettevoteId || null,
    ostja_nimi: ostjaNimi,
    ostja_aadress: document.getElementById('av-ostja-aadress').value,
    ostja_rg_kood: document.getElementById('av-ostja-rgkood').value,
    ostja_kmkr: document.getElementById('av-ostja-kmkr').value,
    kontaktisik: document.getElementById('av-kontaktisik').value,
    po_number: document.getElementById('av-po').value,
    viide_tyyp: avViideTyyp(),
    kuupaev: document.getElementById('av-kuupaev').value,
    maksetahtaeg_paevad: document.getElementById('av-maksetahtaeg-paevad').value,
    algus: document.getElementById('av-algus').value || null,
    lopp: document.getElementById('av-lopp').value || null,
    read: kehtivadRead,
    aruanne: avAruanne,
    arve_id: avMuudetavArve ? avMuudetavArve.id : null
  };
}

// ── ARVE EELVAADE: PDF näidatakse lehe sees, arvet ei salvestata ega numbrit ei broneerita ──
let avEelvaateUrl = null;
async function avEelvaadeArve() {
  const body = avArveKeha();
  if (!body) return;
  naitaTeade('arve-teade', 'ok', '⏳ Teen eelvaadet…');
  let blob;
  try {
    const r = await fetch('/api/arved/eelvaade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-session-token': TOKEN },
      body: JSON.stringify(body)
    });
    if (!r.ok) {
      let pohjus = '';
      try { pohjus = (await r.json()).veateade || ''; } catch (e) {}
      throw new Error(r.status === 401 ? 'Sessioon on aegunud — logi uuesti sisse' : (pohjus || 'HTTP ' + r.status));
    }
    blob = new Blob([await r.blob()], { type: 'application/pdf' });
  } catch (err) {
    return naitaTeade('arve-teade', 'viga', 'Eelvaadet ei õnnestunud teha: ' + err.message);
  }
  if (avEelvaateUrl) URL.revokeObjectURL(avEelvaateUrl);
  avEelvaateUrl = URL.createObjectURL(blob);
  let kate = document.getElementById('avEelvaade');
  if (!kate) {
    kate = document.createElement('div');
    kate.id = 'avEelvaade';
    kate.style.cssText = 'position:fixed;inset:0;z-index:2000;background:rgba(0,0,0,0.75);display:flex;flex-direction:column;padding:16px;gap:10px';
    kate.innerHTML = '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">'
      + '<span style="font-weight:700;color:#fff;flex:1">👁 Arve eelvaade — seda arvet pole veel salvestatud</span>'
      + '<a id="avEelvaadeAlla" class="nupp hall" style="text-decoration:none">⬇️ Laadi alla</a>'
      + '<button class="nupp hall" onclick="avSuljeEelvaade()">✕ Sulge ja muuda</button>'
      + '<button class="nupp roheline" onclick="avSuljeEelvaade();avSalvestaArve()">💾 Kõik õige — salvesta</button>'
      + '</div>'
      + '<div id="avEelvaadeLehed" style="flex:1;overflow:auto;background:#525659;border-radius:10px;padding:14px;display:flex;flex-direction:column;align-items:center;gap:14px"></div>'
      + '<iframe id="avEelvaadeRaam" title="Arve eelvaade" style="flex:1;width:100%;border:0;border-radius:10px;background:#fff;display:none"></iframe>';
    document.body.appendChild(kate);
  }
  kate.style.display = 'flex';
  // PDF joonistatakse lehe sisse (pdf.js) — brauseri enda PDF-vaatur ei tööta iframe'is igal pool.
  // Kui pdf.js mingil põhjusel ei lae, kasutatakse varuna brauseri vaaturit.
  const lehed = document.getElementById('avEelvaadeLehed');
  const raam = document.getElementById('avEelvaadeRaam');
  try {
    await avJoonistaPdf(blob, lehed);
    lehed.style.display = 'flex'; raam.style.display = 'none';
  } catch (e) {
    console.warn('pdf.js eelvaade ebaõnnestus, kasutan brauseri vaaturit:', e);
    lehed.style.display = 'none'; raam.style.display = 'block';
    raam.src = avEelvaateUrl;
  }
  const alla = document.getElementById('avEelvaadeAlla');
  alla.href = avEelvaateUrl;
  alla.download = 'Arve eelvaade.pdf';
  kate.style.display = 'flex';
  naitaTeade('arve-teade', 'ok', '👁 Eelvaade avatud');
}
let avPdfjsLubadus = null;
function avLaePdfjs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!avPdfjsLubadus) {
    avPdfjsLubadus = new Promise((resolve, reject) => {
      const sk = document.createElement('script');
      sk.src = '/vendor/pdfjs/pdf.min.js';
      sk.onload = () => {
        if (!window.pdfjsLib) return reject(new Error('pdf.js puudub'));
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.js';
        resolve(window.pdfjsLib);
      };
      sk.onerror = () => { avPdfjsLubadus = null; reject(new Error('pdf.js ei laadinud')); };
      document.head.appendChild(sk);
    });
  }
  return avPdfjsLubadus;
}
async function avJoonistaPdf(blob, koht) {
  const pdfjs = await avLaePdfjs();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  koht.innerHTML = '';
  const laius = Math.min(900, Math.max(320, koht.clientWidth - 28));
  for (let n = 1; n <= pdf.numPages; n++) {
    const leht = await pdf.getPage(n);
    const alus = leht.getViewport({ scale: 1 });
    const suhe = window.devicePixelRatio || 1;
    const vaade = leht.getViewport({ scale: laius / alus.width * suhe });
    const c = document.createElement('canvas');
    c.width = Math.floor(vaade.width); c.height = Math.floor(vaade.height);
    c.style.cssText = `width:${laius}px;height:auto;background:#fff;box-shadow:0 2px 10px rgba(0,0,0,0.4);border-radius:2px;flex:none`;
    koht.appendChild(c);
    await leht.render({ canvasContext: c.getContext('2d'), viewport: vaade }).promise;
  }
}
function avSuljeEelvaade() {
  const kate = document.getElementById('avEelvaade');
  if (kate) kate.style.display = 'none';
}

async function avSalvestaArve() {
  const body = avArveKeha();
  if (!body) return;
  if (avMuudetavArve) {
    const muudetav = avMuudetavArve;
    const pdfAken2 = avAvaTyhiAken();
    const r = await api('/api/arved/' + muudetav.id, { method: 'PUT', body: JSON.stringify(body) });
    if (!r || !r.ok) { if (pdfAken2) pdfAken2.close(); return naitaTeade('arve-teade', 'viga', (r && r.veateade) || 'Salvestamine ebaõnnestus'); }
    avAvaArvePdf(r.id, 'vaata', pdfAken2, r.number);
    avSuljeUusArveModal();
    await laadiArvedTabel();
    teata('✅ Arve ' + r.number + ' muudetud. Kui saatsid vana versiooni juba kliendile, saada talle uus PDF.');
    return;
  }
  // Uus vaheleht avatakse KOHE (enne serveri vastust) — Safari blokeerib akna, mis avatakse alles pärast ootamist.
  const pdfAken = avAvaTyhiAken();
  const r = await api('/api/arved', { method: 'POST', body: JSON.stringify(body) });
  if (!r.ok) { if (pdfAken) pdfAken.close(); return naitaTeade('arve-teade', 'viga', r.veateade || 'Salvestamine ebaõnnestus'); }
  naitaTeade('arve-teade', 'ok', `✅ Arve nr ${r.number} loodud!`);
  avAvaArvePdf(r.id, 'vaata', pdfAken, r.number);
  avRead = [];
  avAruanne = null;
  avLisaRida();
  document.getElementById('av-po').value = '';
  document.getElementById('av-viide-tyyp').value = 'po';
  avViideTyypMuutus();
  document.getElementById('av-ostja-nimi').value = '';
  document.getElementById('av-ostja-aadress').value = '';
  document.getElementById('av-ostja-rgkood').value = '';
  document.getElementById('av-ostja-kmkr').value = '';
  document.getElementById('av-kontaktisik').value = '';
  document.getElementById('av-algus').value = '';
  document.getElementById('av-lopp').value = '';
  document.getElementById('av-ostja-valjad').style.display = 'none';
  document.getElementById('av-uus-klient-link').style.display = 'block';
  avNaitaViimaneArve(); // uus arve on nüüd „viimane arve"
  await laadiArved();
  setTimeout(avSuljeUusArveModal, 900);
}

let avArvedList = [];
let avStaatusFilter = 'koik';
let avMuujaFilter = 'koik';
let avArvedValitud = new Set();

// Arve kuupäeva alla väikselt maksetähtaeg: hall; maksmata ja tähtaeg möödas → punane, täna → kollane
function avTahtaegAlla(a) {
  if (!a.maksetahtaeg) return '';
  const kp = String(a.maksetahtaeg).slice(0, 10);
  const tana = kpISO(new Date());
  const maksmata = a.staatus !== 'makstud' && parseFloat(a.kokku) > 0 && !a.kreedit_algne_arve_id;
  const varv = maksmata && kp < tana ? '#f87171' : (maksmata && kp === tana ? '#fbbf24' : 'var(--hall, #7a8290)');
  return `<div style="font-size:11px;color:${varv};margin-top:2px;white-space:nowrap" title="Maksetähtaeg">tähtaeg ${formatKp(kp)}</div>`;
}

// Maksmata müügiarve, mille maksetähtaeg on möödas: punane silt "X p üle tähtaja" (kreeditarvetel mitte)
function avTahtajaSilt(a) {
  if (a.staatus === 'makstud' || !a.maksetahtaeg || a.kreedit_algne_arve_id || parseFloat(a.kokku) <= 0) return '';
  if (avArvedList.some(x => x.kreedit_algne_arve_id === a.id)) return '';
  const tahtaeg = new Date(String(a.maksetahtaeg).slice(0, 10) + 'T00:00:00');
  const tana = new Date(kpISO(new Date()) + 'T00:00:00');
  const paevi = Math.round((tana - tahtaeg) / 86400000);
  if (paevi <= 0) return '';
  return ` <span title="Maksetähtaeg oli ${formatKp(a.maksetahtaeg)}" style="display:inline-block;margin-left:4px;font-size:11px;font-weight:700;color:#f87171;background:rgba(248,113,113,.12);border-radius:6px;padding:2px 6px;white-space:nowrap">${paevi} p üle tähtaja</span>`;
}

// Arveta tunnid kliendi kaupa (töökirjed pärast viimase arve perioodi lõppu)
async function laadiArvetaKaardid() {
  const div = document.getElementById('av-arveta-kaardid');
  if (!div) return;
  const r = await api('/api/arved/arveta');
  const read = (r && r.ok && Array.isArray(r.read)) ? r.read : [];
  if (!read.length) { div.innerHTML = ''; div.style.display = 'none'; return; }
  div.style.display = '';
  div.innerHTML = read.map(x => `
    <div class="stat-kaart" title="${x.kaetud_kuni ? 'Arvetega kaetud kuni ' + formatKp(x.kaetud_kuni) : 'Sellele kliendile pole veel arvet tehtud'}">
      <div class="stat-kaart-ikoon" style="background:rgba(229,154,22,.14);color:var(--oranz)">⏳</div>
      <div>
        <div class="stat-kaart-label">${tmEsc(x.nimi)}: arveta</div>
        <div class="stat-kaart-val" style="font-size:18px">${avEurTekst(x.tunnid)} h</div>
        <div style="font-size:11px;color:var(--hall);margin-top:2px">${x.kirjeid} kirjet · ${formatKp(x.esimene)} – ${formatKp(x.viimane)}</div>
      </div>
    </div>`).join('');
}

async function laadiArvedTabel() {
  avArvetaLaetud = laadiArvetaKaardid();
  if (avTpTabel() === 'arved') await avTpVarskenda();
  const arved = await api('/api/arved');
  avArvedList = Array.isArray(arved) ? arved : [];
  avArvedValitud.clear();
  avUuendaMuujaFiltriValikud();
  avFiltreeriStaatus(avStaatusFilter, true);
  avUuendaKmAnalyys();
}

function avUuendaMuujaFiltriValikud() {
  const sel = document.getElementById('av-filt-muuja');
  if (!sel) return;
  const nimed = [...new Set(avArvedList.map(a => a.muuja_nimi).filter(Boolean))].sort();
  const praegune = avMuujaFilter;
  sel.innerHTML = '<option value="koik">Kõik müüjad</option>' + nimed.map(n => `<option value="${n.replace(/"/g,'&quot;')}">${n}</option>`).join('');
  if (nimed.includes(praegune)) sel.value = praegune; else { avMuujaFilter = 'koik'; sel.value = 'koik'; }
}
function avFiltreeriMuuja(v) {
  avTpEemalda('arved');
  avMuujaFilter = v;
  avJoonistaArvedTabel();
}
function avFiltreeriKuupaevad() {
  avTpEemalda('arved');
  avJoonistaArvedTabel();
}
// Ühtne filtreerimisloogika (staatus + müüja + vabalt valitav kuupäevavahemik ZIP-i jaoks) —
// kasutab nii tabeli joonistamine kui "vali kõik" checkbox, et need kunagi lahku ei läheks.
function avFiltreeritudArved() {
  if (avTpTabel() === 'arved' && avTp.ids) return avArvedList.filter(a => avTp.ids.has(a.id));
  let arved = avStaatusFilter === 'koik' ? avArvedList : avArvedList.filter(a => a.staatus === avStaatusFilter);
  if (avMuujaFilter !== 'koik') arved = arved.filter(a => a.muuja_nimi === avMuujaFilter);
  const algus = document.getElementById('av-filt-algus')?.value;
  const lopp = document.getElementById('av-filt-lopp')?.value;
  if (algus) arved = arved.filter(a => String(a.kuupaev).slice(0, 10) >= algus);
  if (lopp) arved = arved.filter(a => String(a.kuupaev).slice(0, 10) <= lopp);
  return arved;
}

// ── ARVE PDF AVAMINE / ALLALAADIMINE ──────────────────────────────────────
// PDF küsitakse serverist sisselogimise päisega (mitte lingiga, mille sees on admini võti) ja
// näidatakse brauseris. Nii ei sõltu avamine uue vahelehe lingist ega hüpikakende blokeerijast
// ning arve linki edasi saates ei lähe kaasa admini ligipääs.
function avAvaTyhiAken() {
  let aken = null;
  try { aken = window.open('', '_blank'); } catch (e) { aken = null; }
  if (aken) {
    try { aken.document.write('<title>Arve</title><p style="font-family:sans-serif;padding:24px;color:#555">Laadin arvet…</p>'); } catch (e) {}
  }
  return aken;
}
function avLaadiFailAlla(url, failiNimi) {
  const a = document.createElement('a');
  a.href = url;
  a.download = failiNimi;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
async function avAvaArvePdf(id, viis, aken, number, aruanne) {
  if (viis === 'vaata' && aken === undefined) aken = avAvaTyhiAken();
  const arve = avArvedList.find(x => x.id === id);
  const nr = number || (arve && arve.number) || id;
  // Raportiga arvel (Lidl) tuleb arve ja SELLE arve raport ühes failis — kliendile saatmiseks üks fail,
  // nii ei saa kogemata teise arve raportit kaasa panna.
  const koos = !aruanne && arve && arve.on_aruanne;
  const failiNimi = `Arve ${String(nr).replace(/[\\/:*?"<>|]/g, '-')}${aruanne ? ' aruanne' : (koos ? ' koos raportiga' : '')}.pdf`;
  try {
    const r = await fetch(`/api/arved/${id}/${aruanne ? 'aruanne' : 'pdf'}${koos ? '?koos=1' : ''}`, { headers: { 'x-session-token': TOKEN } });
    if (!r.ok) {
      const tekst = r.status === 401 ? 'Sessioon on aegunud. Palun logi uuesti sisse.' : (await r.text()).slice(0, 200);
      throw new Error(tekst || `HTTP ${r.status}`);
    }
    const blob = new Blob([await r.blob()], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    if (viis === 'vaata' && aken && !aken.closed) aken.location.href = url;
    else avLaadiFailAlla(url, failiNimi); // allalaadimine, või kui brauser uut vahelehte ei lubanud
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
  } catch (err) {
    if (aken && !aken.closed) aken.close();
    teata('Arve PDF-i ei õnnestunud avada: ' + err.message);
  }
}

function avVaataArve(id, valitud) {
  if (valitud) avArvedValitud.add(id); else avArvedValitud.delete(id);
  avUuendaArvedZipNupp();
}
function avVaataKoikArved(koik) {
  avArvedValitud.clear();
  if (koik) avFiltreeritudArved().forEach(a => avArvedValitud.add(a.id));
  avJoonistaArvedTabel();
}
async function avMuudaArveMuuja(id, muujaId) {
  if (!muujaId) return;
  const r = await api(`/api/arved/${id}/muuja`, { method: 'PUT', body: JSON.stringify({ muuja_id: muujaId }) });
  if (!r || !r.ok) { alert((r && r.veateade) || 'Salvestamine ebaõnnestus — kontrolli, kas routes/arved.js on uuendatud'); return; }
  await laadiArvedTabel();
}
function avUuendaArvedZipNupp() {
  const nupp = document.getElementById('av-zip-nupp');
  if (!nupp) return;
  nupp.style.display = avArvedValitud.size ? 'inline-block' : 'none';
  nupp.textContent = `⬇️ Laadi valitud alla (${avArvedValitud.size} ZIP-ina)`;
}
// ZIP küsitakse sisselogimise päisega ja laaditakse alla failina (mitte uue vahelehe lingiga,
// mille brauser võib blokeerida ja mille sees oleks admini võti).
async function avLaadiZipFail(url, failiNimi) {
  return laadiFailServerist(url, failiNimi, { teade: '⏳ Pakin arveid ZIP-i…' });
}
async function avLaadiArvedZip() {
  if (!avArvedValitud.size) return;
  await avLaadiZipFail(`/api/arved/zip?ids=${[...avArvedValitud].join(',')}`, 'arved.zip');
}
async function avLaadiKoikArvedZip() {
  if (!avArvedList.length) return;
  if (!await kysi(`Laadid alla KÕIK ${avArvedList.length} arvet (filtreid eirates) ühe ZIP-ina. Jätkata?`)) return;
  await avLaadiZipFail(`/api/arved/zip?ids=${avArvedList.map(a => a.id).join(',')}`, 'arved.zip');
}

// Kõik arved kuupäevast kuupäevani ühes ZIP-is: kaust "Sisse tulnud arved" (kulud/tšekid) ja
// kaust "Välja läinud arved" (meie arved) + "Arvete nimekiri.csv". Periood võetakse kuupäevaväljadelt.
async function avLaadiPerioodiZip() {
  const algus = document.getElementById('av-filt-algus')?.value;
  const lopp = document.getElementById('av-filt-lopp')?.value;
  if (!algus || !lopp) {
    teata('Vali enne kuupäevaväljadel periood (alates ja kuni) — siis laen selle perioodi kõik arved alla.');
    document.getElementById(algus ? 'av-filt-lopp' : 'av-filt-algus')?.focus();
    return;
  }
  if (algus > lopp) { teata('Alguskuupäev on hilisem kui lõpukuupäev.'); return; }
  let url = `/api/arved/periood-zip?algus=${algus}&lopp=${lopp}`;
  // Kui müüja filtris on valitud üks minu ettevõte, tulevad ainult selle ettevõtte arved.
  if (avMuujaFilter !== 'koik') {
    const m = (avmMuujad || []).find(x => x.ettevote_nimi === avMuujaFilter);
    if (m) url += `&muuja_id=${m.id}`;
  }
  await laadiFailServerist(url, `Arved ${algus} - ${lopp}.zip`, { teade: '⏳ Pakin perioodi arveid ZIP-i…' });
}

function avFiltreeriStaatus(s, hoiaTp) {
  if (!hoiaTp) avTpEemalda('arved');
  avStaatusFilter = s;
  ['koik', 'maksmata', 'makstud'].forEach(k => {
    const btn = document.getElementById('av-filt-' + k);
    if (!btn) return;
    btn.classList.toggle('kull', k === s);
    btn.classList.toggle('hall', k !== s);
  });
  avJoonistaArvedTabel();
}

function avValitudKuuAasta() {
  const kuuEl = document.getElementById('av-kuu-valik');
  const aastaEl = document.getElementById('av-aasta-valik');
  return { kuu: kuuEl && kuuEl.value ? parseInt(kuuEl.value, 10) : null, aasta: aastaEl && aastaEl.value ? parseInt(aastaEl.value, 10) : null };
}
function avKuuFiltreeri(list, kpVali) {
  const { kuu, aasta } = avValitudKuuAasta();
  if (!kuu || !aasta) return list;
  return list.filter(x => {
    const d = new Date(x[kpVali]);
    return (d.getMonth() + 1) === kuu && d.getFullYear() === aasta;
  });
}

function avJoonistaArvedTabel() {
  avTpRiba('arved');
  const div = document.getElementById('arvedTabel');
  const arved = avFiltreeritudArved();
  if (!arved.length) { div.innerHTML = '<div style="padding:24px;text-align:center;color:var(--hall)">Arveid ei leitud</div>'; avUuendaArvedZipNupp(); return; }
  div.innerHTML = `<div style="overflow-x:auto"><table><thead><tr><th><input type="checkbox" onchange="avVaataKoikArved(this.checked)"></th><th>Nr</th><th>Kuupäev</th><th>Müüja</th><th>Ostja</th><th style="text-align:right">Summa</th><th>Staatus</th><th>Tegevused</th></tr></thead><tbody>` +
    arved.map(a => {
      const praeguneMuuja = avmMuujad.find(m => m.ettevote_nimi === a.muuja_nimi);
      const vc = praeguneMuuja ? muujaVarv(praeguneMuuja.id) : '#565a61';
      return `
      <tr style="border-left:3px solid ${vc}">
        <td><input type="checkbox" ${avArvedValitud.has(a.id) ? 'checked' : ''} onchange="avVaataArve(${a.id}, this.checked)"></td>
        <td style="font-weight:600">${a.number}${a.muudetud ? ` <span title="Parandatud ${formatKp(a.muudetud)}" style="font-size:10px;color:var(--hall);font-weight:400">✏️</span>` : ''}</td>
        <td>${formatKp(a.kuupaev)}${avTahtaegAlla(a)}</td>
        <td>${a.muuja_nimi
          ? `<span style="color:${vc};font-size:12px;font-weight:600">${a.muuja_nimi}</span>`
          : `<select onchange="avMuudaArveMuuja(${a.id}, this.value)" style="font-size:11px;padding:3px 6px;width:auto;border-color:#f87171"><option value="">⚠️ Vali müüja</option>${avmMuujad.map(m => `<option value="${m.id}">${m.ettevote_nimi}</option>`).join('')}</select>`}
        </td>
        <td>${tmEsc(a.ostja_nimi)}${a.ettevote_nimi ? ` <span style="color:var(--hall);font-size:11px">(${tmEsc(a.ettevote_nimi)})</span>` : ''}</td>
        <td style="text-align:right;font-weight:600">${avFmtEur(a.kokku)}</td>
        <td><span class="staatus-pill ${a.staatus==='makstud'?'roheline':'oranz'}" style="cursor:pointer" onclick="avMuudaStaatus(${a.id},'${a.staatus==='makstud'?'maksmata':'makstud'}')">${a.staatus==='makstud'?'Makstud':'Maksmata'}</span>${avTahtajaSilt(a)}</td>
        <td style="display:flex;gap:6px">
          ${a.fail_url
            ? `<a href="${avFailUrl(a.fail_url)}" target="_blank" class="av-tegevus-ikoon" title="Ava fail"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></a>`
            : `<button type="button" onclick="avAvaArvePdf(${a.id}, 'vaata')" class="av-tegevus-ikoon" title="Ava PDF"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></button>`}
          ${a.on_aruanne ? `<button type="button" onclick="avAvaArvePdf(${a.id}, 'vaata', undefined, undefined, true)" class="av-tegevus-ikoon" title="Aruanne: transpordi sõidud ja lisakulud eraldi (arvest eraldi PDF)">📎</button>` : ''}
          <button type="button" onclick="avAvaArvePdf(${a.id}, 'laadi')" class="av-tegevus-ikoon" title="Laadi PDF alla (raportiga arvel: arve + raport ühes failis)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M12 3v12"/><polyline points="7 10 12 15 17 10"/><path d="M4 19h16"/></svg></button>
          ${!a.fail_url && !a.kreedit_algne_arve_id && !avArvedList.some(x => x.kreedit_algne_arve_id === a.id)
            ? `<button type="button" onclick="avMuudaArve(${a.id})" class="av-tegevus-ikoon" title="Muuda arvet (sama number)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button>` : ''}
          ${!a.kreedit_algne_arve_id && parseFloat(a.kokku) > 0 && !avArvedList.some(x => x.kreedit_algne_arve_id === a.id)
            ? `<button type="button" onclick="avTeeKreeditarve(${a.id})" class="av-tegevus-ikoon" title="Tee kreeditarve (tühistab arve, algne jääb alles)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg></button>` : ''}
          ${a.kreedit_algne_arve_id ? `<span title="Kreeditarve arvele ${tmEsc((avArvedList.find(x => x.id === a.kreedit_algne_arve_id) || {}).number || '')}" style="font-size:10px;font-weight:700;color:#f87171;align-self:center">KR</span>` : ''}
          <button onclick="avKustutaArve(${a.id})" class="av-tegevus-ikoon kustuta" title="Kustuta"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg></button>
        </td>
      </tr>`;
    }).join('') + '</tbody></table></div>';
  avUuendaArvedZipNupp();
}

async function avMuudaStaatus(id, uusStaatus) {
  await api(`/api/arved/${id}/staatus`, { method: 'PUT', body: JSON.stringify({ staatus: uusStaatus }) });
  await laadiArvedTabel();
}

async function avKustutaArve(id) {
  if (!await kysi('Kustutad selle arve jäädavalt?')) return;
  await api(`/api/arved/${id}`, { method: 'DELETE' });
  await laadiArvedTabel();
}

let avLaadiFail = null;

function avToggleLaadiVorm() {
  const vorm = document.getElementById('av-laadi-vorm');
  const nahtaval = vorm.style.display !== 'none';
  vorm.style.display = nahtaval ? 'none' : 'block';
  if (!nahtaval) {
    const kpEl = document.getElementById('al-kuupaev');
    if (kpEl && !kpEl.value) kpEl.value = kpISO(new Date());
  }
}

let avSumupFail = null;

function avToggleSumupVorm() {
  const vorm = document.getElementById('av-sumup-vorm');
  vorm.style.display = vorm.style.display !== 'none' ? 'none' : 'block';
}

function avSumupDropzoneSeadista() {
  const zone = document.getElementById('av-sumup-dropzone');
  const input = document.getElementById('av-sumup-fail');
  if (!zone || zone.dataset.seadistatud) return;
  zone.dataset.seadistatud = '1';
  zone.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { if (input.files[0]) avSumupValiFail(input.files[0]); });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.style.borderColor = '#4ade80'; });
  zone.addEventListener('dragleave', () => { zone.style.borderColor = ''; });
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.style.borderColor = '';
    if (e.dataTransfer.files[0]) avSumupValiFail(e.dataTransfer.files[0]);
  });
}

function avSumupValiFail(file) {
  avSumupFail = file;
  document.getElementById('av-sumup-dropzone-tekst').textContent = `📎 ${file.name} (${(file.size/1024).toFixed(0)} KB) — kliki, et vahetada`;
  avLoeSumupFail(file);
}

async function avLoeSumupFail(file) {
  naitaTeade('su-loe-teade', 'ok', '🤖 Loen SumUp aruannet...');
  const fd = await rpAiVorm(file);
  const r = await api('/api/arved/sumup/loe', { method: 'POST', body: fd });
  if (!r.ok) { naitaTeade('su-loe-teade', 'viga', r.veateade || 'AI lugemine ebaõnnestus — täida käsitsi.'); document.getElementById('av-sumup-tulemus').style.display = 'block'; return; }
  if (r.periood_algus) document.getElementById('su-algus').value = r.periood_algus;
  if (r.periood_lopp) document.getElementById('su-lopp').value = r.periood_lopp;
  if (r.kaive_bruto) document.getElementById('su-kaive').value = r.kaive_bruto;
  if (r.tasud) document.getElementById('su-tasu').value = r.tasud;
  document.getElementById('av-sumup-tulemus').style.display = 'block';
  avSumupArvutaKm();
  naitaTeade('su-loe-teade', 'ok', '🤖 Väljad täidetud AI abil — kontrolli üle enne salvestamist!');
}

function avSumupArvutaKm() {
  const kaive = parseFloat(document.getElementById('su-kaive').value) || 0;
  const protsent = parseFloat(document.getElementById('su-km-protsent').value) || 24;
  const km = kaive - kaive / (1 + protsent / 100);
  document.getElementById('su-km-arvutatud').value = km.toFixed(2) + ' €';
}

async function avSalvestaSumup() {
  const algus = document.getElementById('su-algus').value;
  const lopp = document.getElementById('su-lopp').value;
  if (!algus || !lopp) return naitaTeade('su-teade', 'viga', 'Täida perioodi algus ja lõpp!');
  const fd = new FormData();
  fd.append('periood_algus', algus);
  fd.append('periood_lopp', lopp);
  fd.append('kaive_bruto', document.getElementById('su-kaive').value || 0);
  fd.append('kaibemaks_protsent', document.getElementById('su-km-protsent').value || 24);
  fd.append('tasud', document.getElementById('su-tasu').value || 0);
  if (avSumupFail) fd.append('fail', avSumupFail);
  const r = await api('/api/arved/sumup/salvesta', { method: 'POST', body: fd });
  if (!r.ok) return naitaTeade('su-teade', 'viga', r.veateade || 'Salvestamine ebaõnnestus');
  naitaTeade('su-teade', 'ok', '✅ Käive ja/või kulu lisatud!');
  avSumupFail = null;
  document.getElementById('av-sumup-fail').value = '';
  document.getElementById('av-sumup-dropzone-tekst').textContent = '📎 Lohista siia SumUp Payout Report PDF, või kliki valimiseks';
  ['su-algus','su-lopp','su-kaive','su-tasu','su-km-arvutatud'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('su-km-protsent').value = 24;
  document.getElementById('av-sumup-tulemus').style.display = 'none';
  avToggleSumupVorm();
  const [aasta, kuu] = lopp.split('-');
  const kuuSel = document.getElementById('av-kuu-valik');
  const aastaSel = document.getElementById('av-aasta-valik');
  if (kuuSel) kuuSel.value = String(parseInt(kuu, 10));
  if (aastaSel) {
    if (![...aastaSel.options].some(o => o.value === aasta)) {
      const o = document.createElement('option');
      o.value = aasta; o.textContent = aasta;
      aastaSel.appendChild(o);
    }
    aastaSel.value = aasta;
  }
  avStaatusFilter = 'koik';
  ['koik', 'maksmata', 'makstud'].forEach(k => {
    const btn = document.getElementById('av-filt-' + k);
    if (btn) { btn.classList.toggle('kull', k === 'koik'); btn.classList.toggle('hall', k !== 'koik'); }
  });
  await laadiArvedTabel();
}

function avLaadiDropzoneSeadista() {
  const zone = document.getElementById('av-laadi-dropzone');
  const input = document.getElementById('av-laadi-fail');
  if (!zone || zone.dataset.seadistatud) return;
  zone.dataset.seadistatud = '1';
  zone.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { if (input.files[0]) avLaadiValiFail(input.files[0]); });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.style.borderColor = '#4ade80'; });
  zone.addEventListener('dragleave', () => { zone.style.borderColor = ''; });
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.style.borderColor = '';
    if (e.dataTransfer.files[0]) avLaadiValiFail(e.dataTransfer.files[0]);
  });
}
function avLaadiValiFail(file) {
  avLaadiFail = file;
  document.getElementById('av-laadi-dropzone-tekst').textContent = `📎 ${file.name} (${(file.size/1024).toFixed(0)} KB) — kliki, et vahetada`;
  avLoeLaadiFail(file);
}

async function avLoeLaadiFail(file) {
  naitaTeade('al-teade', 'ok', '🤖 Loen arvet...');
  rpAiKmTeade('al-teade', null);
  const fd = await rpAiVorm(file);
  const r = await api('/api/arved/laadi/loe', { method: 'POST', body: fd });
  if (!r.ok) { naitaTeade('al-teade', 'viga', r.veateade || 'AI lugemine ebaõnnestus — täida käsitsi.'); return; }
  if (r.number) document.getElementById('al-number').value = r.number;
  if (r.ostja_nimi) document.getElementById('al-ostja').value = r.ostja_nimi;
  if (r.kuupaev) document.getElementById('al-kuupaev').value = r.kuupaev;
  if (r.tahtaeg) document.getElementById('al-tahtaeg').value = r.tahtaeg;
  if (r.summa_km_ta) document.getElementById('al-summa-km-ta').value = r.summa_km_ta;
  if (r.kokku) document.getElementById('al-kaibemaks').value = r.kaibemaks || 0;
  if (r.kokku) document.getElementById('al-kokku').value = r.kokku;
  if (r.ettevote_id) document.getElementById('al-ettevote').value = r.ettevote_id;
  naitaTeade('al-teade', 'ok', '🤖 Väljad täidetud AI abil — kontrolli üle (eriti arve number!) ja vajuta Salvesta!');
  rpAiKmTeade('al-teade', r);
}

async function avSalvestaLaadi() {
  const number = document.getElementById('al-number').value.trim();
  const kuupaev = document.getElementById('al-kuupaev').value;
  const ostja = document.getElementById('al-ostja').value.trim();
  if (!number || !kuupaev || !ostja) return naitaTeade('al-teade', 'viga', 'Täida arve number, kuupäev ja ostja nimi!');
  const fd = new FormData();
  fd.append('number', number);
  fd.append('kuupaev', kuupaev);
  fd.append('tahtaeg', document.getElementById('al-tahtaeg').value || '');
  fd.append('ostja_nimi', ostja);
  fd.append('ettevote_id', document.getElementById('al-ettevote').value);
  fd.append('summa_km_ta', document.getElementById('al-summa-km-ta').value || 0);
  fd.append('kaibemaks', document.getElementById('al-kaibemaks').value || 0);
  fd.append('kokku', document.getElementById('al-kokku').value || 0);
  fd.append('staatus', document.getElementById('al-staatus').value);
  if (avLaadiFail) fd.append('fail', avLaadiFail);
  const r = await api('/api/arved/laadi', { method: 'POST', body: fd });
  if (!r.ok) return naitaTeade('al-teade', 'viga', r.veateade || 'Salvestamine ebaõnnestus');
  naitaTeade('al-teade', 'ok', '✅ Arve lisatud ajalukku!');
  avLaadiFail = null;
  document.getElementById('av-laadi-fail').value = '';
  document.getElementById('av-laadi-dropzone-tekst').textContent = '📎 Lohista siia vana arve (pilt või PDF), või kliki valimiseks';
  ['al-number','al-tahtaeg','al-ostja','al-summa-km-ta','al-kaibemaks','al-kokku'].forEach(id => document.getElementById(id).value = '');
  if (window.rpAiKmTeade) rpAiKmTeade('al-teade', null);
  document.getElementById('al-ettevote').value = '';
  document.getElementById('al-staatus').value = 'maksmata';
  avToggleLaadiVorm();
  const [aasta, kuu] = kuupaev.split('-');
  const kuuSel = document.getElementById('av-kuu-valik');
  const aastaSel = document.getElementById('av-aasta-valik');
  if (kuuSel) kuuSel.value = String(parseInt(kuu, 10));
  if (aastaSel) {
    if (![...aastaSel.options].some(o => o.value === aasta)) {
      const o = document.createElement('option');
      o.value = aasta; o.textContent = aasta;
      aastaSel.appendChild(o);
    }
    aastaSel.value = aasta;
  }
  avStaatusFilter = 'koik';
  ['koik', 'maksmata', 'makstud'].forEach(k => {
    const btn = document.getElementById('av-filt-' + k);
    if (btn) { btn.classList.toggle('kull', k === 'koik'); btn.classList.toggle('hall', k !== 'koik'); }
  });
  await laadiArvedTabel();
}

function avKiirDropzoneSeadista() {
  const zone = document.getElementById('av-kiir-dropzone');
  const input = document.getElementById('av-kiir-fail');
  if (!zone || zone.dataset.seadistatud) return;
  zone.dataset.seadistatud = '1';
  zone.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { if (input.files[0]) avKiirValiFail(input.files[0]); });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.style.borderColor = '#4ade80'; });
  zone.addEventListener('dragleave', () => { zone.style.borderColor = ''; });
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.style.borderColor = '';
    if (e.dataTransfer.files[0]) avKiirValiFail(e.dataTransfer.files[0]);
  });
}

function avAvatudNaita(kehaId, noolId) {
  const keha = document.getElementById(kehaId);
  if (keha && keha.style.display === 'none') avToggleKaart(kehaId, noolId);
}

async function avKiirValiFail(file) {
  document.getElementById('av-kiir-dropzone-tekst').textContent = `📎 ${file.name} (${(file.size/1024).toFixed(0)} KB) — tuvastan...`;
  naitaTeade('av-kiir-teade', 'ok', '🤖 Loen faili ja tuvastan, kas see on sisse- või väljaminev...');
  const fd = await rpAiVorm(file);
  const r = await api('/api/arved/loe-suund', { method: 'POST', body: fd });
  document.getElementById('av-kiir-dropzone-tekst').textContent = '📎 Lohista siia arve või tšekk (pilt või PDF), või kliki valimiseks — ei pea ise valima, kas Sisse või Välja';
  document.getElementById('av-kiir-fail').value = '';
  if (!r.ok) { naitaTeade('av-kiir-teade', 'viga', r.veateade || 'AI lugemine ebaõnnestus — lisa käsitsi õigesse alamvaatesse.'); return; }

  if (r.suund === 'valja') {
    naitaTeade('av-kiir-teade', 'ok', '📤 Tuvastasin: VÄLJAMINEV arve — täidan vormi allpool, kontrolli üle!');
    avAvatudNaita('av-ajalugu-body', 'av-ajalugu-nool');
    if (document.getElementById('av-laadi-vorm').style.display === 'none') avToggleLaadiVorm();
    if (r.number) document.getElementById('al-number').value = r.number;
    if (r.vastaspool) document.getElementById('al-ostja').value = r.vastaspool;
    if (r.kuupaev) document.getElementById('al-kuupaev').value = r.kuupaev;
    if (r.tahtaeg) document.getElementById('al-tahtaeg').value = r.tahtaeg;
    if (r.summa_km_ta) document.getElementById('al-summa-km-ta').value = r.summa_km_ta;
    if (r.kokku) document.getElementById('al-kaibemaks').value = r.kaibemaks || 0;
    if (r.kokku) document.getElementById('al-kokku').value = r.kokku;
    if (r.ettevote_id) document.getElementById('al-ettevote').value = r.ettevote_id;
    rpAiKmTeade('al-teade', r);
    avLaadiFail = file;
    document.getElementById('av-laadi-dropzone-tekst').textContent = `📎 ${file.name} (${(file.size/1024).toFixed(0)} KB) — kliki, et vahetada`;
    document.getElementById('av-laadi-vorm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    naitaTeade('av-kiir-teade', 'ok', '📥 Tuvastasin: SISSETULEV tšekk/arve' + (r.muuja_nimi ? ' (' + r.muuja_nimi + ' kulu)' : '') + ' — täidan vormi allpool, kontrolli üle!');
    avAvaLisaKuluModal();
    avAiMuujaId = r.muuja_id || null;
    if (r.kuupaev) document.getElementById('as-kuupaev').value = r.kuupaev;
    if (r.tahtaeg) document.getElementById('as-tahtaeg').value = r.tahtaeg;
    if (r.kokku) document.getElementById('as-summa').value = r.kokku;
    if (r.kokku) document.getElementById('as-kaibemaks').value = r.kaibemaks || 0;
    if (r.vastaspool) document.getElementById('as-kirjeldus').value = r.vastaspool;
    if (r.ettevote_id) document.getElementById('as-ettevote').value = r.ettevote_id;
    avSeaKaartAI(r);
    rpAiKmTeade('as-teade', r);
    avSisseFail = file;
    document.getElementById('av-sisse-dropzone-tekst').textContent = `📎 ${file.name} (${(file.size/1024).toFixed(0)} KB) — kliki, et vahetada`;
  }
}

let avSisseFail = null;
let avSisseList = [];
let avAiMuujaId = null; // AI tuvastatud meie ettevõte (ostja) — läheb uue kulu juurde

function avSisseDropzoneSeadista() {
  const zone = document.getElementById('av-sisse-dropzone');
  const input = document.getElementById('av-sisse-fail');
  if (!zone || zone.dataset.seadistatud) return;
  zone.dataset.seadistatud = '1';
  zone.addEventListener('click', () => input.click());
  input.addEventListener('change', () => { if (input.files[0]) avSisseValiFail(input.files[0]); });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.style.borderColor = '#4ade80'; });
  zone.addEventListener('dragleave', () => { zone.style.borderColor = ''; });
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.style.borderColor = '';
    if (e.dataTransfer.files[0]) avSisseValiFail(e.dataTransfer.files[0]);
  });
}
function avSisseValiFail(file) {
  avSisseFail = file;
  document.getElementById('av-sisse-dropzone-tekst').textContent = `📎 ${file.name} (${(file.size/1024).toFixed(0)} KB) — kliki, et vahetada`;
  avLoeSisseFail(file);
}

async function avLoeSisseFail(file) {
  naitaTeade('as-teade', 'ok', '🤖 Loen arvet...');
  rpAiKmTeade('as-teade', null);
  const fd = await rpAiVorm(file);
  const r = await api('/api/arved/sisse/loe', { method: 'POST', body: fd });
  if (!r.ok) { naitaTeade('as-teade', 'viga', r.veateade || 'AI lugemine ebaõnnestus — täida käsitsi.'); return; }
  if (r.kuupaev) document.getElementById('as-kuupaev').value = r.kuupaev;
  if (r.tahtaeg) document.getElementById('as-tahtaeg').value = r.tahtaeg;
  if (r.summa) document.getElementById('as-summa').value = r.summa;
  if (r.summa) document.getElementById('as-kaibemaks').value = r.kaibemaks || 0;
  if (r.ettevote) document.getElementById('as-kirjeldus').value = r.ettevote;
  if (r.ettevote_id) document.getElementById('as-ettevote').value = r.ettevote_id;
  avAiMuujaId = r.muuja_id || null;
  avSeaKaartAI(r);
  naitaTeade('as-teade', 'ok', '🤖 Väljad täidetud AI abil' + (r.muuja_nimi ? ' · ' + r.muuja_nimi + ' kulu' : '') + avKaardiTeade(r) + ' — kontrolli üle ja vajuta Salvesta!');
  rpAiKmTeade('as-teade', r);
}

let avSisseMuudaId = null;
let avSisseValitud = new Set();

// ── MAKSEKAARDID ja HÜVITAMINE ─────────────────────────────────────────────
// Kõik tšekid on Royal Paigalduse kulud. Isikliku kaardiga makstud tšekid tuleb kaardi omanikule
// hüvitada (raamatupidaja maksab) — need on eraldi kokkuvõttes ja raamatupidaja vaates.
let avKaardid = [];
let avKaardidLaetud = false;
let avSisseKaartFilter = 'koik';
async function avLaadiKaardid() {
  if (avKaardidLaetud) return;
  const r = await api('/api/arved/maksekaardid');
  avKaardid = (r && Array.isArray(r.kaardid)) ? r.kaardid.filter(k => k.aktiivne !== false) : [];
  avKaardidLaetud = true;
  const silt = k => (k.tyyp === 'firma' ? '🏢 ' : '👤 ') + k.nimi + ' ****' + k.last4;
  const sel = document.getElementById('as-kaart');
  if (sel) sel.innerHTML = '<option value="">— teadmata / ülekanne / sularaha —</option>' + avKaardid.map(k => `<option value="${k.id}">${tmEsc(silt(k))}</option>`).join('');
  const f = document.getElementById('as-filt-kaart');
  if (f) f.innerHTML = '<option value="koik">Kõik maksjad</option><option value="huvitamata">👤 Isiklik — hüvitamata</option>'
    + avKaardid.map(k => `<option value="${k.id}">${tmEsc(silt(k))}</option>`).join('') + '<option value="puudub">❔ Kaart märkimata</option>';
  if (f) f.value = avSisseKaartFilter;
}
function avSeaKaartAI(r) {
  const sel = document.getElementById('as-kaart');
  if (sel && r && r.kaart_id) sel.value = r.kaart_id;
}
function avKaardiTeade(r) {
  if (!r) return '';
  if (r.kaart_id) return ' · 💳 ' + r.kaart_nimi;
  if (r.kaart_last4) return ' · ⚠️ tundmatu kaart ****' + r.kaart_last4 + ' (vali käsitsi)';
  return ' · kaarti tšekilt ei leitud — vali käsitsi';
}
function avFiltreeriSisseKaart(v) {
  avSisseKaartFilter = v;
  if (avTpEemalda('sisse')) laadiSisseTabel(); else avJoonistaSisseTabel();
}

// Juba üleslaetud tšekid: AI loeb igalt (kaart märkimata + fail olemas) kaardi numbri ja märgib maksja.
// Käib ükshaaval, et näha edenemist ja et üks aeglane tšekk ei katkestaks kõike. Lõpus topeltkandidaadid.
let avKaardiLugemineKaib = false;
async function avLoeKaardidUle() {
  if (avKaardiLugemineKaib) return;
  const list = avSisseList.filter(s => !s.kaart_id && s.fail_url);
  const nupp = document.getElementById('as-loe-kaardid-nupp');
  if (!list.length) { alert('Valitud perioodis pole ühtegi failiga tšekki, millel kaart oleks märkimata.'); return; }
  if (!await kysi(`AI loeb ${list.length} tšekilt kaardi numbri ja märgib maksja (Ralf / Liis / firma kaart).\n\nSee võtab umbes ${Math.max(1, Math.round(list.length * 6 / 60))} min. Juba märgitud tšekke ei muudeta.`)) return;
  avKaardiLugemineKaib = true;
  const loend = { leitud: 0, tundmatu: [], kaarti_pole: 0, vead: 0 };
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (nupp) { nupp.disabled = true; nupp.textContent = `🤖 Loen… ${i + 1}/${list.length}`; }
    let r = null;
    try { r = await api(`/api/arved/sisse/${s.id}/loe-kaart`, { method: 'POST', body: '{}' }); } catch (e) { r = null; }
    if (!r || !r.ok) loend.vead++;
    else if (r.tulemus === 'leitud') loend.leitud++;
    else if (r.tulemus === 'tundmatu') loend.tundmatu.push(r.kaart_last4);
    else loend.kaarti_pole++;
  }
  avKaardiLugemineKaib = false;
  if (nupp) { nupp.disabled = false; nupp.textContent = '🤖 Loe kaardid üle'; }
  await laadiSisseTabel();
  // Topeltkandidaadid valitud perioodis: sama summa ja kuupäev ±1 päev
  const topelt = [];
  const sorditud = avSisseList.slice().sort((a, b) => String(a.kuupaev).localeCompare(String(b.kuupaev)));
  for (let i = 0; i < sorditud.length; i++) for (let j = i + 1; j < sorditud.length; j++) {
    const a = sorditud[i], b = sorditud[j];
    const vahe = Math.abs(new Date(b.kuupaev) - new Date(a.kuupaev)) / 86400000;
    if (vahe > 1.5) break;
    if (Math.abs((parseFloat(a.summa) || 0) - (parseFloat(b.summa) || 0)) < 0.005 && (parseFloat(a.summa) || 0) > 0)
      topelt.push(`${formatKp(a.kuupaev)} ${a.kirjeldus || ''} ↔ ${formatKp(b.kuupaev)} ${b.kirjeldus || ''} — ${avFmtEur(a.summa)}`);
  }
  const unikTundmatu = [...new Set(loend.tundmatu)];
  await kysi(`✅ Valmis!\n\n💳 Kaart määratud: ${loend.leitud}\n❔ Kaarti tšekilt ei leitud: ${loend.kaarti_pole}` +
    (unikTundmatu.length ? `\n⚠️ Tundmatu kaart: ${loend.tundmatu.length} tšekki (****${unikTundmatu.join(', ****')}) — ütle, kelle kaart see on` : '') +
    (loend.vead ? `\n❌ Ei õnnestunud: ${loend.vead}` : '') +
    (topelt.length ? `\n\n⚠️ Võimalikud topeltid (${topelt.length}):\n` + topelt.slice(0, 15).join('\n') : '\n\nTopelt-kandidaate ei leitud.') +
    `\n\nÜlejäänud leiad filtriga „❔ Kaart märkimata“.`);
}
async function avMuudaSisseKaart(id, kaartId) {
  await api(`/api/arved/sisse/${id}/kaart`, { method: 'PUT', body: JSON.stringify({ kaart_id: kaartId || null }) });
  await laadiSisseTabel();
}
async function avMuudaHuvitatud(id, h) {
  await api(`/api/arved/sisse/${id}/huvitatud`, { method: 'PUT', body: JSON.stringify({ huvitatud: h }) });
  await laadiSisseTabel();
}
async function avMargiKaartHuvitatuks(kaartId, omanik, summa) {
  if (!await kysi(`Märgid kaardi omaniku (${omanik}) kõik hüvitamata tšekid kokku ${avFmtEur(summa)} hüvitatuks?\n\nTee seda siis, kui raamatupidaja on selle summa juba üle kandnud.`)) return;
  await api(`/api/arved/sisse/huvitatud-kaart/${kaartId}`, { method: 'PUT', body: '{}' });
  await laadiSisseTabel();
}
async function avLaadiHuvitamine() {
  const div = document.getElementById('as-huvitamine');
  if (!div) return;
  const r = await api('/api/arved/sisse/huvitamine');
  const kaardid = (r && r.kaardid) || [];
  if (!kaardid.some(k => k.tsekke > 0)) { div.innerHTML = ''; return; }
  div.innerHTML = `<div style="display:flex;flex-wrap:wrap;gap:10px;padding:12px 16px;border-bottom:0.5px solid var(--piir2)">` +
    kaardid.filter(k => k.tsekke > 0).map(k => {
      const isiklik = k.tyyp === 'isiklik';
      const huvitada = parseFloat(k.huvitada) || 0;
      return `<div style="flex:1;min-width:200px;background:var(--bg3);border-radius:10px;padding:10px 14px;border-left:3px solid ${isiklik ? (huvitada > 0 ? '#fb923c' : '#4ade80') : '#60a5fa'}">
        <div style="font-size:12px;color:var(--hall)">${isiklik ? '👤' : '🏢'} ${tmEsc(k.nimi)} ****${tmEsc(k.last4)}</div>
        <div style="font-size:13px;margin-top:4px">Makstud kokku <b>${avFmtEur(k.kokku)}</b> <span style="color:var(--hall)">(${k.tsekke} tšekki)</span></div>
        ${isiklik ? `<div style="font-size:15px;font-weight:700;margin-top:4px;color:${huvitada > 0 ? '#fb923c' : '#4ade80'}">${huvitada > 0 ? 'Hüvitada ' + avFmtEur(huvitada) + ' <span style="font-size:12px;font-weight:400;color:var(--hall)">(' + k.huvitamata_tsekke + ' tšekki)</span>' : '✓ Kõik hüvitatud'}</div>
          ${huvitada > 0 ? `<div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap"><button class="nupp hall" style="font-size:11px;padding:4px 10px" onclick="avFiltreeriSisseKaart('${k.id}');document.getElementById('as-filt-kaart').value='${k.id}'">Näita</button><button class="nupp roheline" style="font-size:11px;padding:4px 10px" onclick="avMargiKaartHuvitatuks(${k.id}, '${tmEsc(k.omanik).replace(/'/g, '')}', ${huvitada})">✓ Märgi kõik hüvitatuks</button></div>` : ''}`
        : '<div style="font-size:12px;color:var(--hall);margin-top:4px">Firma kaart — kontrolli /pank lehel</div>'}
      </div>`;
    }).join('') + `</div>`;
}

let avSisseMuujaFilter = 'koik';
function muujaVarv(id) {
  if (!id) return '#565a61';
  const idx = avmMuujad.findIndex(m => String(m.id) === String(id));
  return TOOTAJA_VARVID[(idx >= 0 ? idx : 0) % TOOTAJA_VARVID.length];
}
function avUuendaSisseMuujaFiltriValikud() {
  const sel = document.getElementById('as-filt-muuja');
  if (!sel) return;
  const praegune = avSisseMuujaFilter;
  sel.innerHTML = '<option value="koik">Kõik minu ettevõtted</option>' + avmMuujad.map(m => `<option value="${m.id}">${m.ettevote_nimi}</option>`).join('');
  sel.value = praegune;
}
function avFiltreeriSisseMuuja(v) {
  avSisseMuujaFilter = v;
  if (avTpEemalda('sisse')) laadiSisseTabel(); else avJoonistaSisseTabel();
}
async function avMuudaSisseMuuja(id, muujaId) {
  await api(`/api/arved/sisse/${id}/muuja`, { method: 'PUT', body: JSON.stringify({ muuja_id: muujaId || null }) });
  const rida = avSisseList.find(s => s.id === id);
  if (rida) rida.muuja_id = muujaId ? parseInt(muujaId, 10) : null;
  avJoonistaSisseTabel();
}

async function laadiSisseTabel() {
  await avLaadiKaardid();
  avLaadiHuvitamine();
  if (avTpTabel() === 'sisse') await avTpVarskenda();
  const tp = avTpTabel() === 'sisse' ? avTp : null;
  const { kuu, aasta } = tp ? {} : avValitudKuuAasta();
  const params = [];
  if (kuu) params.push('kuu=' + kuu);
  if (aasta) params.push('aasta=' + aasta);
  const sisse = await api('/api/arved/sisse' + (params.length ? '?' + params.join('&') : ''));
  avSisseList = Array.isArray(sisse) ? sisse : [];
  // Avalehe filtri puhul hoiame nimekirjas AINULT selle filtri kirjeid, et "vali kõik" ei märgiks midagi muud
  if (tp && tp.ids) avSisseList = avSisseList.filter(s => tp.ids.has(s.id));
  const muujaKaardistus = await api('/api/arved/sisse-muujad');
  if (muujaKaardistus && muujaKaardistus.ok && Array.isArray(muujaKaardistus.kaardistus)) {
    const map = {};
    muujaKaardistus.kaardistus.forEach(m => { map[m.id] = m.muuja_id; });
    avSisseList.forEach(s => { s.muuja_id = map[s.id] || null; });
  }
  avUuendaSisseMuujaFiltriValikud();
  avSisseValitud.clear();
  avJoonistaSisseTabel();
  avUuendaKmAnalyys();
}

function avJoonistaSisseTabel() {
  avTpRiba('sisse');
  const div = document.getElementById('sisseTabel');
  if (avTpTabel() === 'sisse') return avJoonistaSisseRead(div, avSisseList);
  let filtreeritudList = avSisseMuujaFilter === 'koik' ? avSisseList : avSisseList.filter(s => String(s.muuja_id) === String(avSisseMuujaFilter));
  if (avSisseKaartFilter === 'huvitamata') filtreeritudList = filtreeritudList.filter(s => s.kaart_tyyp === 'isiklik' && !s.huvitatud);
  else if (avSisseKaartFilter === 'puudub') filtreeritudList = filtreeritudList.filter(s => !s.kaart_id);
  else if (avSisseKaartFilter !== 'koik') filtreeritudList = filtreeritudList.filter(s => String(s.kaart_id) === String(avSisseKaartFilter));
  avJoonistaSisseRead(div, filtreeritudList);
}
function avJoonistaSisseRead(div, filtreeritudList) {
  if (!filtreeritudList.length) { div.innerHTML = '<div style="padding:24px;text-align:center;color:var(--hall)">Selle valiku kohta tšekke/arveid pole</div>'; document.getElementById('as-zip-nupp').style.display = 'none'; return; }
  const kokkuSumma = filtreeritudList.reduce((s, x) => s + (parseFloat(x.summa) || 0), 0);
  const kmSumma = filtreeritudList.reduce((s, x) => s + (parseFloat(x.kaibemaks) || 0), 0);
  const kmTaSumma = kokkuSumma - kmSumma;
  const muujaValikudBase = [{ id: '', ettevote_nimi: '— vali —' }].concat(avmMuujad);
  div.innerHTML = `<div style="overflow-x:auto"><table><thead><tr>
      <th><input type="checkbox" id="as-vali-koik" onchange="avVaataKoikSisse(this.checked)"></th>
      <th>Kuupäev</th><th>Tähtaeg</th><th>Minu ettevõte</th><th>Klient/projekt</th><th>Kirjeldus</th><th>Makstud</th>
      <th style="text-align:right">Summa km-ta</th><th style="text-align:right">Käibemaks</th><th style="text-align:right">Kokku</th>
      <th>Staatus</th><th>Tegevused</th>
    </tr></thead><tbody>` +
    filtreeritudList.map(s => {
      const kmta = (parseFloat(s.summa) || 0) - (parseFloat(s.kaibemaks) || 0);
      const vc = muujaVarv(s.muuja_id);
      return `
      <tr style="border-left:3px solid ${vc}">
        <td><input type="checkbox" ${avSisseValitud.has(s.id) ? 'checked' : ''} onchange="avVaataSisse(${s.id}, this.checked)"></td>
        <td>${formatKp(s.kuupaev)}</td>
        <td>${s.tahtaeg ? formatKp(s.tahtaeg) : '<span style="color:var(--hall)">—</span>'}</td>
        <td><select onchange="avMuudaSisseMuuja(${s.id}, this.value)" style="font-size:12px;padding:4px 6px;width:auto;border-left:3px solid ${vc}">${muujaValikudBase.map(m => `<option value="${m.id}" ${String(m.id) === String(s.muuja_id||'') ? 'selected' : ''}>${m.ettevote_nimi}</option>`).join('')}</select></td>
        <td>${s.ettevote_nimi || '<span style="color:var(--hall)">—</span>'}</td>
        <td>${tmEsc(s.kirjeldus || '')}</td>
        <td style="white-space:nowrap"><select onchange="avMuudaSisseKaart(${s.id}, this.value)" style="font-size:12px;padding:4px 6px;width:auto;max-width:170px">
          <option value="">—</option>${avKaardid.map(k => `<option value="${k.id}" ${String(k.id) === String(s.kaart_id || '') ? 'selected' : ''}>${k.tyyp === 'firma' ? '🏢' : '👤'} ${tmEsc(k.omanik)} ****${tmEsc(k.last4)}</option>`).join('')}
        </select>${s.kaart_tyyp === 'isiklik' ? `<br><span class="staatus-pill ${s.huvitatud ? 'roheline' : 'oranz'}" style="cursor:pointer;margin-top:4px;display:inline-block" title="Vajuta, et muuta" onclick="avMuudaHuvitatud(${s.id}, ${!s.huvitatud})">${s.huvitatud ? '✓ Hüvitatud' : 'Hüvitada'}</span>` : ''}</td>
        <td style="text-align:right">${avFmtEur(kmta)}</td>
        <td style="text-align:right">${avFmtEur(s.kaibemaks)}</td>
        <td style="text-align:right;font-weight:600">${avFmtEur(s.summa)}</td>
        <td><span class="staatus-pill ${s.staatus==='makstud'?'roheline':'oranz'}" style="cursor:pointer" onclick="avMuudaSisseStaatus(${s.id},'${s.staatus==='makstud'?'ootel':'makstud'}')">${s.staatus==='makstud'?'Makstud':'Ootel'}</span></td>
        <td style="display:flex;gap:6px">
          ${s.fail_url ? `<a href="${avFailUrl(s.fail_url)}" target="_blank" class="av-tegevus-ikoon" title="Ava fail"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></a>` : ''}
          <button onclick="avMuudaSisse(${s.id})" class="av-tegevus-ikoon" title="Muuda"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></button>
          <button onclick="avKustutaSisse(${s.id})" class="av-tegevus-ikoon kustuta" title="Kustuta"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg></button>
        </td>
      </tr>`;
    }).join('') +
    `</tbody></table></div><div style="padding:12px 18px;display:flex;justify-content:flex-end;gap:24px;font-size:13px;color:var(--hall);border-top:0.5px solid var(--piir2)">
      <span>Km-ta: <b style="color:var(--tekst2)">${avFmtEur(kmTaSumma)}</b></span>
      <span>Käibemaks: <b style="color:var(--tekst2)">${avFmtEur(kmSumma)}</b></span>
      <span>Kokku: <b style="color:var(--tekst2)">${avFmtEur(kokkuSumma)}</b></span>
    </div>`;
  avUuendaZipNupp();
}

function avVaataSisse(id, valitud) {
  if (valitud) avSisseValitud.add(id); else avSisseValitud.delete(id);
  avUuendaZipNupp();
}
function avVaataKoikSisse(koik) {
  avSisseValitud.clear();
  if (koik) avSisseList.forEach(s => avSisseValitud.add(s.id));
  avJoonistaSisseTabel();
}
function avUuendaZipNupp() {
  const nupp = document.getElementById('as-zip-nupp');
  const kustNupp = document.getElementById('as-kustuta-nupp');
  const hulgiSel = document.getElementById('as-hulgi-muuja');
  const hulgiNupp = document.getElementById('as-hulgi-nupp');
  const onValitud = avSisseValitud.size > 0;
  if (nupp) {
    nupp.style.display = onValitud ? 'inline-block' : 'none';
    nupp.textContent = `⬇️ Laadi valitud alla (${avSisseValitud.size} ZIP-ina)`;
  }
  if (kustNupp) {
    kustNupp.style.display = onValitud ? 'inline-block' : 'none';
    kustNupp.textContent = `🗑 Kustuta valitud (${avSisseValitud.size})`;
  }
  if (hulgiSel) {
    hulgiSel.style.display = onValitud ? 'inline-block' : 'none';
    if (onValitud && !hulgiSel.options.length) {
      hulgiSel.innerHTML = '<option value="">— määra minu ettevõte —</option>' +
        avmMuujad.map(m => `<option value="${m.id}">${m.ettevote_nimi}</option>`).join('');
    }
  }
  if (hulgiNupp) hulgiNupp.style.display = onValitud ? 'inline-block' : 'none';
}

// Hulgimääramine — ilma selleta tuleks ajaloolised kulud ükshaaval läbi klikkida,
// enne kui neid saab müüja järgi filtreerida ja raamatupidajale ZIP-ina saata.
async function avMaaraValitudMuuja() {
  const muujaId = document.getElementById('as-hulgi-muuja').value;
  if (!muujaId) { alert('Vali enne ettevõte, kelle alla need kulud lähevad'); return; }
  if (!avSisseValitud.size) return;
  const nimi = (avmMuujad.find(m => String(m.id) === String(muujaId)) || {}).ettevote_nimi || '';
  if (!await kysi(`Määrad ${avSisseValitud.size} kirjet ettevõtte "${nimi}" alla?`)) return;
  const r = await api('/api/arved/sisse/muuja-hulgi', {
    method: 'PUT',
    body: JSON.stringify({ ids: [...avSisseValitud], muuja_id: muujaId })
  });
  if (!r || !r.ok) { alert((r && r.veateade) || 'Salvestamine ebaõnnestus'); return; }
  await laadiSisseTabel();
}

function avLaadiValitudZip() {
  if (!avSisseValitud.size) return;
  laadiFailServerist(`/api/arved/sisse/zip?ids=${[...avSisseValitud].join(',')}`, 'ostuarved.zip', { teade: '⏳ Pakin faile ZIP-i…' });
}

async function avKustutaValitudSisse() {
  if (!avSisseValitud.size) return;
  if (!await kysi(`Kustutad ${avSisseValitud.size} valitud kirjet jäädavalt?`)) return;
  await api(`/api/arved/sisse?ids=${[...avSisseValitud].join(',')}`, { method: 'DELETE' });
  await laadiSisseTabel();
}
function avMuudaSisse(id) {
  const s = avSisseList.find(x => x.id === id);
  if (!s) return;
  avAvaLisaKuluModal();
  avSisseMuudaId = id;
  document.getElementById('as-vormi-pealkiri').textContent = '✏️ Muuda kirjet';
  document.getElementById('as-tuhista-nupp').style.display = 'inline-block';
  document.getElementById('as-salvesta-nupp').textContent = '💾 Salvesta muudatused';
  document.getElementById('as-kuupaev').value = String(s.kuupaev).split('T')[0];
  document.getElementById('as-tahtaeg').value = s.tahtaeg ? String(s.tahtaeg).split('T')[0] : '';
  document.getElementById('as-ettevote').value = s.ettevote_id || '';
  document.getElementById('as-kirjeldus').value = s.kirjeldus || '';
  document.getElementById('as-summa').value = s.summa;
  document.getElementById('as-kaibemaks').value = s.kaibemaks;
  const kSel = document.getElementById('as-kaart'); if (kSel) kSel.value = s.kaart_id || '';
  if (window.rpAiKmTeade) rpAiKmTeade('as-teade', null);
}

function avTuhistaSisseMuutmine() {
  avSisseMuudaId = null;
  avSisseFail = null;
  document.getElementById('as-vormi-pealkiri').textContent = '📥 Lisa tšekk/arve';
  document.getElementById('as-tuhista-nupp').style.display = 'none';
  document.getElementById('as-salvesta-nupp').textContent = '💾 Salvesta';
  document.getElementById('av-sisse-dropzone-tekst').textContent = '📎 Lohista siia pilt või PDF, või kliki valimiseks';
  document.getElementById('av-sisse-fail').value = '';
  document.getElementById('as-kuupaev').value = kpISO(new Date());
  document.getElementById('as-tahtaeg').value = '';
  document.getElementById('as-kirjeldus').value = '';
  document.getElementById('as-summa').value = '';
  document.getElementById('as-kaibemaks').value = '';
  if (window.rpAiKmTeade) rpAiKmTeade('as-teade', null);
  document.getElementById('as-ettevote').value = '';
  const kSel = document.getElementById('as-kaart'); if (kSel) kSel.value = '';
}

async function avSalvestaSisse() {
  const kuupaev = document.getElementById('as-kuupaev').value;
  if (!kuupaev) return naitaTeade('as-teade', 'viga', 'Vali kuupäev!');
  const kirjeldusVaartus = document.getElementById('as-kirjeldus').value.trim();
  const summaVaartus = parseFloat(document.getElementById('as-summa').value) || 0;
  if (!avSisseFail && !summaVaartus && !kirjeldusVaartus) {
    return naitaTeade('as-teade', 'viga', 'Lisa vähemalt fail, summa või kirjeldus enne salvestamist!');
  }
  if (!document.getElementById('as-ettevote').value) {
    return naitaTeade('as-teade', 'viga', 'Vali ettevõte (lahter), kuhu see kulu läheb — kui pole selget, vali "Muu"!');
  }
  const fd = new FormData();
  fd.append('kuupaev', kuupaev);
  fd.append('tahtaeg', document.getElementById('as-tahtaeg').value || '');
  fd.append('ettevote_id', document.getElementById('as-ettevote').value);
  fd.append('kirjeldus', document.getElementById('as-kirjeldus').value);
  fd.append('summa', document.getElementById('as-summa').value || 0);
  fd.append('kaibemaks', document.getElementById('as-kaibemaks').value || 0);
  fd.append('kaart_id', (document.getElementById('as-kaart') || {}).value || '');
  // Topeltkontroll: sama summa ja kuupäev ±1 päev juba olemas?
  try {
    const tp = await api(`/api/arved/sisse/topelt?kuupaev=${encodeURIComponent(kuupaev)}&summa=${encodeURIComponent(summaVaartus)}&ilma_id=${avSisseMuudaId || 0}`);
    if (tp && tp.kirjed && tp.kirjed.length) {
      const t = tp.kirjed.map(k => `${formatKp(k.kuupaev)} ${k.kirjeldus || ''} ${avFmtEur(k.summa)}${k.kaart_nimi ? ' (' + k.kaart_nimi + ')' : ''}`).join('\n');
      if (!await kysi(`⚠️ Võib olla topelt — selline tšekk on juba olemas:\n${t}\n\nSalvestan ikkagi?`)) return;
    }
  } catch (e) {}
  if (avSisseFail) fd.append('fail', avSisseFail);
  if (!avSisseMuudaId && avAiMuujaId) fd.append('muuja_id', avAiMuujaId);
  const r = avSisseMuudaId
    ? await api(`/api/arved/sisse/${avSisseMuudaId}`, { method: 'PUT', body: fd })
    : await api('/api/arved/sisse', { method: 'POST', body: fd });
  if (!r.ok) return naitaTeade('as-teade', 'viga', r.veateade || 'Salvestamine ebaõnnestus');
  naitaTeade('as-teade', 'ok', '✅ Salvestatud!');
  avAiMuujaId = null;
  avTuhistaSisseMuutmine();
  await laadiSisseTabel();
  setTimeout(avSuljeLisaKuluModal, 900);
}

async function avMuudaSisseStaatus(id, uusStaatus) {
  await api(`/api/arved/sisse/${id}/staatus`, { method: 'PUT', body: JSON.stringify({ staatus: uusStaatus }) });
  await laadiSisseTabel();
}

async function avKustutaSisse(id) {
  if (!await kysi('Kustutad selle kirje jäädavalt?')) return;
  await api(`/api/arved/sisse/${id}`, { method: 'DELETE' });
  await laadiSisseTabel();
}

function avToggleKaart(kehaId, noolId) {
  const keha = document.getElementById(kehaId);
  const nool = document.getElementById(noolId);
  if (!keha) return;
  const nahtav = keha.style.display !== 'none';
  keha.style.display = nahtav ? 'none' : 'block';
  if (nool) nool.textContent = nahtav ? '▼' : '▲';
}

function avToggleLigipaasPaneel() {
  const paneel = document.getElementById('av-ligipaas-paneel');
  const nool = document.getElementById('av-lig-nool');
  const nahtav = paneel.style.display !== 'none';
  paneel.style.display = nahtav ? 'none' : 'block';
  nool.textContent = nahtav ? '▼' : '▲';
  if (!nahtav) laadiArvedLigipaas();
}
async function laadiArvedLigipaas() {
  const r = await api('/api/arved/admin/lubatud');
  const div = document.getElementById('avLigipaasSisu');
  if (!Array.isArray(r) || !r.length) { div.innerHTML = '<span style="color:var(--hall);font-size:12px">Töötajaid ei leitud.</span>'; return; }
  div.innerHTML = r.map(w => `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:0.5px solid var(--piir2)">
      <span style="font-size:13px;color:${w.lubatud ? 'var(--tekst)' : 'var(--hall)'}">${w.lubatud ? '👤' : '·'} ${tmEsc(w.nimi)}</span>
      <label class="toggle-switch">
        <input type="checkbox" ${w.lubatud ? 'checked' : ''} onchange="avToggleLigipaas(${w.id}, this.checked)">
        <span class="toggle-slider"></span>
      </label>
    </div>`).join('');
}
async function avToggleLigipaas(workerId, lubatud) {
  await api(`/api/arved/admin/lubatud/${workerId}`, { method: 'POST', body: JSON.stringify({ lubatud }) });
}

function avToggleOaLigipaasPaneel() {
  const paneel = document.getElementById('av-oaligipaas-paneel');
  const nool = document.getElementById('av-oalig-nool');
  const nahtav = paneel.style.display !== 'none';
  paneel.style.display = nahtav ? 'none' : 'block';
  nool.textContent = nahtav ? '▼' : '▲';
  if (!nahtav) laadiOaArvedLigipaas();
}
async function laadiOaArvedLigipaas() {
  const r = await api('/api/omaarved/admin/lubatud');
  const div = document.getElementById('avOaLigipaasSisu');
  if (!Array.isArray(r) || !r.length) { div.innerHTML = '<span style="color:var(--hall);font-size:12px">Töötajaid ei leitud.</span>'; return; }
  div.innerHTML = r.map(w => `
    <div style="padding:9px 0;border-bottom:0.5px solid var(--piir2)">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
        <span style="font-size:13px;color:${w.lubatud ? 'var(--tekst)' : 'var(--hall)'};flex:1">${w.lubatud ? '🧾' : '·'} ${tmEsc(w.nimi)}</span>
        <label class="toggle-switch">
          <input type="checkbox" ${w.lubatud ? 'checked' : ''} onchange="avToggleOaLigipaas(${w.id}, this.checked)">
          <span class="toggle-slider"></span>
        </label>
      </div>
      ${(w.muujad && w.muujad.length) ? `
        <div style="margin-top:6px;padding-left:20px;display:flex;flex-direction:column;gap:5px">
          ${w.muujad.map(m => `
            <div style="display:flex;align-items:center;gap:8px">
              ${m.logo_url ? `<img src="${m.logo_url}" style="width:24px;height:24px;object-fit:contain;background:#fff;border-radius:5px;padding:2px" title="Praegune logo">` : ''}
              <span style="font-size:12px;color:var(--hall);flex:1">${m.ettevote_nimi}${m.vaikimisi ? ' ★' : ''}</span>
              <button type="button" class="nupp hall" style="font-size:10px;padding:3px 8px" onclick="document.getElementById('oa-logo-${m.id}').click()">🖼️ Logo</button>
              <input type="file" id="oa-logo-${m.id}" accept="image/*" style="display:none" onchange="avLaadiOaLogo(${m.id}, this)">
            </div>`).join('')}
        </div>
      ` : `<div style="margin-top:4px;padding-left:20px;font-size:11px;color:var(--hall)">Töötaja pole veel ühtki ettevõtet lisanud</div>`}
    </div>`).join('');
}
async function avToggleOaLigipaas(workerId, lubatud) {
  await api(`/api/omaarved/admin/lubatud/${workerId}`, { method: 'POST', body: JSON.stringify({ lubatud }) });
}
async function avLaadiOaLogo(muujaId, input) {
  const fail = input.files && input.files[0];
  if (!fail) return;
  const fd = new FormData();
  fd.append('logo', fail);
  const r = await fetch(`/api/omaarved/admin/logo/${muujaId}`, { method: 'POST', headers: { 'x-session-token': TOKEN }, body: fd }).then(r => r.json());
  if (!r.ok) { alert('Logo üleslaadimine ebaõnnestus: ' + (r.veateade || '')); return; }
  input.value = '';
  laadiOaArvedLigipaas();
}

init();

// ── PANGAVÄLJAVÕTE → ARVED MAKSTUKS ─────────────────────────────────────────
// Panga CSV (LHV, Swedbank, SEB, Coop) loetakse brauseris — faili serverisse ei saadeta.
// Laekumised (raha sisse) sobitatakse maksmata müügiarvetega: 1) viitenumber, 2) arve number selgituses,
// 3) maksja nimi + täpne summa (nõrk, vaikimisi märkimata). Makstuks märgitakse ainult linnukesega read.
let pvRead = [];

function pvAva() {
  pvRead = [];
  document.getElementById('pv-fail').value = '';
  document.getElementById('pv-tulemus').innerHTML = '';
  document.getElementById('pv-nupp').style.display = 'none';
  document.getElementById('pv-teade').style.display = 'none';
  document.getElementById('pvModal').classList.add('avatud');
}
function pvSulge() { document.getElementById('pvModal').classList.remove('avatud'); }

async function pvLoeFail(input) {
  const fail = input.files && input.files[0];
  if (!fail) return;
  const puhver = await fail.arrayBuffer();
  let tekst = new TextDecoder('utf-8').decode(puhver);
  // Vanemad pangad annavad Windows-1257 kodeeringus faili — siis oleksid täpitähed asendusmärgid
  if (tekst.includes('�')) { try { tekst = new TextDecoder('windows-1257').decode(puhver); } catch (e) {} }
  const tehingud = pvParsiCsv(tekst);
  if (!tehingud) {
    document.getElementById('pv-tulemus').innerHTML = '<div style="color:var(--punane);padding:12px 0">Ei tundnud faili ära. Laadi pangast alla väljavõte <b>CSV</b>-vormingus (LHV, Swedbank, SEB või Coop).</div>';
    return;
  }
  if (!avArvedList.length) await laadiArvedTabel();
  pvRead = pvSobita(tehingud);
  pvJoonista(tehingud.length);
}

// CSV rida väljadeks (jutumärgid, semikoolon või koma)
function pvCsvRida(rida, eraldaja) {
  const v = []; let cur = '', jutt = false;
  for (let i = 0; i < rida.length; i++) {
    const c = rida[i];
    if (jutt) {
      if (c === '"' && rida[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') jutt = false;
      else cur += c;
    } else if (c === '"') jutt = true;
    else if (c === eraldaja) { v.push(cur); cur = ''; }
    else cur += c;
  }
  v.push(cur);
  return v.map(x => x.trim());
}
function pvArv(s) {
  let t = String(s || '').replace(/\s| /g, '');
  if (t.includes(',') && t.includes('.')) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(',', '.');
  const n = parseFloat(t);
  return isFinite(n) ? n : null;
}
function pvKp(s) {
  const t = String(s || '').trim();
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(t);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : t;
}
function pvParsiCsv(tekst) {
  const read = tekst.replace(/^﻿/, '').split(/\r?\n/).filter(r => r.trim());
  if (read.length < 2) return null;
  const eraldaja = (read[0].match(/;/g) || []).length >= (read[0].match(/,/g) || []).length ? ';' : ',';
  const pais = pvCsvRida(read[0], eraldaja).map(h => h.toLowerCase());
  const leia = (...mustrid) => pais.findIndex(h => mustrid.some(m => m.test(h)));
  const iKp = leia(/kuup/, /^date/, /booking date/);
  const iSumma = leia(/^summa/, /^amount/);
  const iDk = leia(/deebet\/kreedit/, /^d\/c/, /^d\/k/, /debit\/credit/);
  const iViide = leia(/viitenumber/, /^viide/, /reference number/);
  const iSelg = leia(/selgitus/, /^description/, /details/);
  // Maksja nimi: LHV-l on ka "Saaja/maksja konto" — eelistatakse veergu, kus on "nimi", ja konto veerg jäetakse välja
  let iNimi = pais.findIndex(h => /(saaja|maksja).*nimi|nimi.*(saaja|maksja)|beneficiary|payer|counterparty/.test(h));
  if (iNimi < 0) iNimi = pais.findIndex(h => /saaja\s*\/\s*maksja|maksja\s*\/\s*saaja/.test(h) && !/konto|account|pank|bank/.test(h));
  const iTyyp = leia(/reat/);
  if (iKp < 0 || iSumma < 0) return null;
  const tulem = [];
  for (let r = 1; r < read.length; r++) {
    const v = pvCsvRida(read[r], eraldaja);
    if (iTyyp >= 0 && v[iTyyp] && v[iTyyp] !== '20') continue; // Swedbank: ainult tehingud, mitte saldo read
    const summa = pvArv(v[iSumma]);
    if (summa == null || summa === 0) continue;
    const dk = iDk >= 0 ? String(v[iDk] || '').toUpperCase() : '';
    const sisse = dk ? (dk === 'C' || dk === 'K') : summa > 0;
    if (!sisse) continue;
    tulem.push({
      kp: pvKp(v[iKp]), summa: Math.abs(summa),
      viide: iViide >= 0 ? String(v[iViide] || '') : '',
      selgitus: iSelg >= 0 ? String(v[iSelg] || '') : '',
      nimi: iNimi >= 0 ? String(v[iNimi] || '') : ''
    });
  }
  return tulem;
}
function pvSobita(tehingud) {
  const vaba = avArvedList.filter(a => a.staatus !== 'makstud' && !a.kreedit_algne_arve_id && parseFloat(a.kokku) > 0
    && !avArvedList.some(x => x.kreedit_algne_arve_id === a.id));
  const nr = s => String(s || '').replace(/\D/g, '').replace(/^0+/, '');
  const tihe = s => String(s || '').toLowerCase().replace(/[\s\-_/.]/g, '');
  const kasutatud = new Set();
  return tehingud.map(t => {
    let arve = null, pohjus = '', kindel = false;
    const viide = nr(t.viide) || nr((/\b(\d{6,20})\b/.exec(t.selgitus) || [])[1]);
    if (viide) {
      arve = vaba.find(a => !kasutatud.has(a.id) && nr(a.viitenumber) === viide);
      if (arve) { pohjus = 'viitenumber'; kindel = true; }
    }
    if (!arve) {
      const selg = tihe(t.selgitus + ' ' + t.viide);
      arve = vaba.find(a => !kasutatud.has(a.id) && a.number && tihe(a.number).length >= 4 && selg.includes(tihe(a.number)));
      if (arve) { pohjus = 'arve nr selgituses'; kindel = true; }
    }
    if (!arve && t.nimi) {
      const nimi = tihe(t.nimi);
      arve = vaba.find(a => !kasutatud.has(a.id) && Math.abs(parseFloat(a.kokku) - t.summa) < 0.005
        && nimi.length >= 3 && (tihe(a.ostja_nimi).includes(nimi.slice(0, 8)) || nimi.includes(tihe(a.ostja_nimi).slice(0, 8))));
      if (arve) pohjus = 'nimi + summa (kontrolli)';
    }
    if (arve) kasutatud.add(arve.id);
    const summaErineb = arve && Math.abs(parseFloat(arve.kokku) - t.summa) >= 0.005;
    return { ...t, arve, pohjus, summaErineb, valitud: !!arve && kindel && !summaErineb };
  });
}
function pvJoonista(kokku) {
  const leitud = pvRead.filter(r => r.arve);
  const div = document.getElementById('pv-tulemus');
  if (!pvRead.length) { div.innerHTML = '<div style="padding:12px 0;color:var(--hall)">Failis polnud ühtegi laekumist (raha sisse).</div>'; return; }
  div.innerHTML = `<div style="font-size:13px;margin:10px 0">Laekumisi: <b>${pvRead.length}</b> · neist arvega sobitus: <b>${leitud.length}</b></div>
    <div style="overflow-x:auto;max-height:50vh;overflow-y:auto"><table class="mk-tabel"><thead><tr><th></th><th>Kuupäev</th><th>Maksja</th><th class="mk-th-summa">Laekus</th><th>Viide / selgitus</th><th>Arve</th><th class="mk-th-summa">Arve summa</th></tr></thead><tbody>`
    + pvRead.map((r, i) => `<tr style="${r.arve ? '' : 'opacity:.5'}">
        <td>${r.arve ? `<input type="checkbox" style="width:auto" ${r.valitud ? 'checked' : ''} onchange="pvRead[${i}].valitud=this.checked;pvUuendaNupp()">` : ''}</td>
        <td style="white-space:nowrap">${formatKp(r.kp)}</td>
        <td>${tmEsc(r.nimi)}</td>
        <td class="mk-summa">${avFmtEur(r.summa)}</td>
        <td style="font-size:12px;color:var(--hall)">${tmEsc([r.viide, r.selgitus].filter(Boolean).join(' · ')).slice(0, 80)}</td>
        <td>${r.arve ? `<b>${tmEsc(r.arve.number)}</b> <span style="font-size:11px;color:var(--hall)">${tmEsc(r.arve.ostja_nimi)} · ${r.pohjus}</span>` : '<span style="color:var(--hall)">— ei leitud</span>'}</td>
        <td class="mk-summa">${r.arve ? avFmtEur(r.arve.kokku) + (r.summaErineb ? ' <span style="color:#f87171;font-size:11px" title="Laekunud summa erineb arve summast">≠</span>' : '') : ''}</td>
      </tr>`).join('')
    + '</tbody></table></div>'
    + (pvRead.some(r => r.summaErineb) ? '<div style="font-size:12px;color:#f87171;margin-top:6px">≠ = laekunud summa erineb arve summast (nt osamakse). Need read pole vaikimisi märgitud.</div>' : '');
  pvUuendaNupp();
}
function pvUuendaNupp() {
  const n = pvRead.filter(r => r.arve && r.valitud).length;
  const nupp = document.getElementById('pv-nupp');
  nupp.style.display = n ? '' : 'none';
  nupp.textContent = `✅ Märgi ${n} arvet makstuks`;
}
async function pvKinnita() {
  const valitud = pvRead.filter(r => r.arve && r.valitud);
  if (!valitud.length) return;
  if (!await kysi(`Märgid ${valitud.length} arvet makstuks?\n\n` + valitud.map(r => `${r.arve.number} — ${avFmtEur(r.summa)} (${formatKp(r.kp)})`).join('\n'))) return;
  const nupp = document.getElementById('pv-nupp');
  nupp.disabled = true;
  let ok = 0;
  for (const r of valitud) {
    const v = await api(`/api/arved/${r.arve.id}/staatus`, { method: 'PUT', body: JSON.stringify({ staatus: 'makstud' }) });
    if (v && v.ok) ok++;
  }
  nupp.disabled = false;
  await laadiArvedTabel();
  pvSulge();
  teata(`✅ ${ok} arvet märgitud makstuks` + (ok < valitud.length ? ` (${valitud.length - ok} ebaõnnestus)` : ''));
}

// ── KREEDITARVE ─────────────────────────────────────────────────────────────
async function avTeeKreeditarve(id) {
  const a = avArvedList.find(x => x.id === id);
  if (!a) return;
  const pohjus = await kysiTeksti(`Kreeditarve arvele ${a.number} (${avFmtEur(a.kokku)}, ${a.ostja_nimi}).\n\nTehakse uus arve sama summaga miinusega. Algne arve jääb alles.\n\nPõhjus (trükitakse kreeditarvele, võib jätta tühjaks):`, '');
  if (pohjus === null) return;
  const r = await api(`/api/arved/${id}/kreeditarve`, { method: 'POST', body: JSON.stringify({ pohjus }) });
  if (!r || !r.ok) { teata((r && r.veateade) || 'Ei õnnestunud'); return; }
  await laadiArvedTabel();
  teata(`✅ Kreeditarve ${r.number} tehtud. PDF-i saad avada nimekirjast 👁 nupuga.`);
}
