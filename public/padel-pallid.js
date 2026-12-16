// 🎾 PADELI PALLID — jagatud kood mängija lehele (padel.html) ja Padeli adminile (padel-admin.html).
// Igal esmaspäeval avatakse uus pallitoru (5 €), mis jagatakse kõigi selle nädala trennikohtade vahel
// (E + K: 8 kohta → 0,63 €). Selle nädala mängija märgib, kes pallid tõi — tema saab +5 € tasaarvelduse.
// Ühel nädalal saab märkida ainult ühe korra. Tühistada saab märkija, pallide tooja või admin.
// Kasutab lehe enda api(url, opts) funktsiooni.
//   Pallid.trenn(nadalId, kastId)   — joonista trenni juurde 🎾 PALLID plokk
//   Pallid.peale = function() {}    — kutsutakse pärast märkimist/tühistamist (nt saldo värskendamiseks)
(function () {
  var CSS = `
  .pl-kast { margin-top: 14px; border: 1px solid rgba(190,242,100,.35); background: rgba(190,242,100,.05); border-radius: 12px; padding: 12px 14px; color: #e2e8f0; }
  .pl-kast .pealkiri { font-weight: 800; font-size: 14px; display: flex; align-items: center; gap: 8px; justify-content: space-between; }
  .pl-kast .pealkiri small { font-weight: 600; color: #7a8290; font-size: 11px; }
  .pl-kast .tekst { font-size: 13px; line-height: 1.5; margin-top: 6px; color: #cbd5e1; }
  .pl-kast .tekst b { color: #fff; }
  .pl-kast .osa { display: inline-block; background: rgba(190,242,100,.14); color: #d9f99d; font-weight: 800; border-radius: 6px; padding: 1px 7px; }
  .pl-kast .vorm { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
  .pl-kast select { flex: 1; min-width: 140px; background: #1e2128; border: 0.5px solid rgba(255,255,255,.08); color: #e2e8f0; border-radius: 8px; padding: 9px 10px; font-size: 14px; font-family: inherit; }
  .pl-nupp { background: #bef264; color: #1a2e05; border: none; border-radius: 8px; padding: 9px 14px; font-size: 14px; font-weight: 800; cursor: pointer; font-family: inherit; }
  .pl-nupp.hall { background: #1e2128; color: #bbb; border: 0.5px solid rgba(255,255,255,.08); font-weight: 600; font-size: 12px; padding: 6px 10px; }
  .pl-kohad { margin-top: 8px; font-size: 12px; color: #7a8290; line-height: 1.6; }
  .pl-kohad b { color: #bbb; font-weight: 700; }
  .pl-tooja { display: inline-flex; align-items: center; gap: 6px; }
  .pl-toru { flex-shrink: 0; }`;
  var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function kp(d) { var o = String(d || '').slice(0, 10).split('-'); return o.length === 3 ? (+o[2]) + '.' + (+o[1]) : ''; }
  function eur(n) { return (Math.round(n * 100) / 100).toFixed(2).replace('.', ',') + ' €'; }
  var PAEV = ['P', 'E', 'T', 'K', 'N', 'R', 'L'];
  function paev(iso) { return PAEV[new Date(String(iso).slice(0, 10) + 'T12:00:00').getDay()]; }

  // Pallitoru (SVG): läbipaistev toru 3 rohelise palliga
  function toruSvg(s) {
    s = s || 22;
    return '<svg class="pl-toru" width="' + Math.round(s * .6) + '" height="' + s + '" viewBox="0 0 24 40" aria-hidden="true">'
      + '<rect x="3" y="3" width="18" height="35" rx="5" fill="rgba(255,255,255,.08)" stroke="#e5e7eb" stroke-width="1.6"/>'
      + '<rect x="2" y="1" width="20" height="4" rx="2" fill="#64748b"/>'
      + [10, 20.5, 31].map(function (y) {
        return '<circle cx="12" cy="' + y + '" r="5.3" fill="#d9f99d"/><path d="M7.2 ' + (y - 2) + 'q4.8 3.4 9.6 0M7.2 ' + (y + 2) + 'q4.8 -3.4 9.6 0" fill="none" stroke="#fff" stroke-width=".9" opacity=".85"/>';
      }).join('')
      + '</svg>';
  }

  async function trenn(nadalId, kastId, r) {
    var div = document.getElementById(kastId);
    if (!div) return;
    r = r || await api('/api/padel/nadalad/' + nadalId + '/pallid');
    if (!r || !r.ok || !r.alanud || !r.kohti) { div.style.display = 'none'; return; }
    div.style.display = '';
    div.className = 'pl-kast';
    var osa = r.kohti ? r.hind / r.kohti : 0;
    var html = '<div class="pealkiri"><span class="pl-tooja">' + toruSvg(22) + ' PALLID</span><small>nädal ' + kp(r.nadal_algus) + '–' + kp(r.nadal_lopp) + '</small></div>';

    if (r.pallid) {
      html += '<div class="tekst">✅ Pallid tõi <b>' + esc(r.pallid.tooja_nimi) + '</b> (' + eur(r.pallid.summa) + ') · jagatud <b>' + r.kohti + '</b> trennikoha vahel '
        + '<span class="osa">≈ ' + eur(r.pallid.summa / r.kohti) + ' kohalt</span>'
        + '<br><span style="font-size:11px;color:#7a8290">Läheb automaatselt kõigi saldole; ' + esc(r.pallid.tooja_nimi) + ' saab +' + eur(r.pallid.summa) + ' tasaarvelduse'
        + (r.pallid.lisas_nimi ? ' · märkis ' + esc(r.pallid.lisas_nimi) : '') + '</span></div>';
    } else if (r.saab_markida) {
      // valikus selle nädala mängijad (iga inimene üks kord), vaikimisi mina
      var naha = {}, valikud = [];
      r.kohad.forEach(function (k) { if (!naha[k.mid]) { naha[k.mid] = true; valikud.push(k); } });
      var vaikimisi = r.mina && naha[r.mina] ? r.mina : null;
      html += '<div class="tekst">Selle nädala uus pallitoru (' + eur(r.hind) + ') on veel märkimata. Jagatakse <b>' + r.kohti + '</b> trennikoha vahel '
        + '<span class="osa">≈ ' + eur(osa) + ' kohalt</span></div>'
        + '<div class="vorm"><select id="pl-tooja-' + kastId + '">'
        + (vaikimisi ? '' : '<option value="">Kes tõi pallid?</option>')
        + valikud.map(function (k) { return '<option value="' + k.mid + '"' + (k.mid === vaikimisi ? ' selected' : '') + '>' + esc(k.nimi) + (k.mid === r.mina ? ' (mina)' : '') + '</option>'; }).join('')
        + '</select><button class="pl-nupp" onclick="Pallid.margi(' + nadalId + ',\'' + kastId + '\')">🎾 Tõi pallid</button></div>';
    } else {
      html += '<div class="tekst">Selle nädala pallid (' + eur(r.hind) + ') on veel märkimata — märkida saab selle nädala mängija.</div>';
    }

    // Kes selle nädala pallid kinni maksavad (trennide kaupa)
    var trennid = {};
    r.kohad.forEach(function (k) { var v = k.kuupaev + '|' + k.ryhm_nimi; (trennid[v] = trennid[v] || []).push(k.nimi); });
    html += '<div class="pl-kohad">' + Object.keys(trennid).map(function (v) {
      var o = v.split('|');
      return '<b>' + paev(o[0]) + ' ' + kp(o[0]) + '</b>: ' + trennid[v].map(esc).join(', ');
    }).join('<br>') + '</div>';

    if (r.pallid && r.saab_tyhistada) html += '<div style="margin-top:8px;text-align:right"><button class="pl-nupp hall" onclick="Pallid.tyhista(' + nadalId + ',\'' + kastId + '\')">Tühista märge</button></div>';
    div.innerHTML = html;
  }

  async function margi(nadalId, kastId) {
    var sel = document.getElementById('pl-tooja-' + kastId);
    var mid = sel && parseInt(sel.value, 10);
    if (!mid) { alert('Vali, kes pallid tõi'); return; }
    var r = await api('/api/padel/nadalad/' + nadalId + '/pallid', { method: 'POST', body: JSON.stringify({ tooja_mid: mid }) });
    if (!r || !r.ok) { alert((r && r.veateade) || 'Viga'); trenn(nadalId, kastId); return; }
    trenn(nadalId, kastId, r);
    if (typeof Pallid.peale === 'function') Pallid.peale();
  }
  async function tyhista(nadalId, kastId) {
    var ok = typeof rpKysi === 'function' ? await rpKysi('Tühistada selle nädala pallide märge? Pallitasud kaovad kõigi saldolt.') : confirm('Tühistada selle nädala pallide märge?');
    if (!ok) return;
    var r = await api('/api/padel/nadalad/' + nadalId + '/pallid', { method: 'DELETE' });
    if (!r || !r.ok) { alert((r && r.veateade) || 'Viga'); return; }
    trenn(nadalId, kastId, r);
    if (typeof Pallid.peale === 'function') Pallid.peale();
  }

  window.Pallid = { trenn: trenn, margi: margi, tyhista: tyhista, toruSvg: toruSvg, peale: null };
})();
