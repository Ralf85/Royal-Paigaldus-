// 🍺 PADELI 4-PACK — jagatud kood mängija lehele (padel.html) ja Padeli adminile (padel-admin.html).
// Reegel: kui servid trennis 2x järjest võrku, oled võlgu 4-packi õlut. Pärast trenni saab märkida
// endale või teistele (+ / −). Kõigi aegade tabel on mõlemal lehel.
// Kasutab lehe enda api(url, opts) funktsiooni (x-session-token päisega).
//   Pakk.tabel(sisuId, paisId)        — joonista 4-PACK tabel
//   Pakk.trenn(nadalId, kastId)       — joonista ühe trenni +/− plokk
//   Pakk.mina = worker_id             — "(sina)" märge ja roheline nimi
//   Pakk.peale = function() {}        — kutsutakse pärast iga +/− (nt tabeli värskendamiseks)
(function () {
  var CSS = `
  .pk-pais { display: flex; align-items: center; gap: 14px; margin-bottom: 14px; }
  .pk-pais .suur-kann { flex-shrink: 0; filter: drop-shadow(0 4px 14px rgba(245,158,11,.35)); }
  .pk-pais .reegel { font-size: 12px; color: #7a8290; line-height: 1.45; }
  .pk-pais .kokku { font-size: 20px; font-weight: 900; color: #fbbf24; }
  .pk-rida { display: grid; grid-template-columns: 26px 1fr auto; gap: 10px; align-items: center; padding: 9px 0; border-bottom: 0.5px solid rgba(255,255,255,.07); }
  .pk-rida:last-child { border-bottom: none; }
  .pk-rida .koht { font-weight: 900; color: #7a8290; text-align: center; font-size: 14px; }
  .pk-rida.esimene .koht { font-size: 18px; }
  .pk-rida .nimi { display: flex; align-items: center; min-width: 0; font-weight: 700; font-size: 14px; color: #e2e8f0; }
  .pk-rida .nimi small { display: block; font-weight: 400; color: #7a8290; font-size: 11px; }
  .pk-rida.mina .nimi .nm { color: #4ade80; }
  .pk-kannud { display: flex; flex-wrap: wrap; gap: 1px; margin-top: 3px; }
  .pk-rida .arv { font-size: 22px; font-weight: 900; color: #fbbf24; text-align: right; min-width: 36px; }
  .pk-logi { margin-top: 14px; font-size: 12px; color: #7a8290; }
  .pk-logi div { padding: 4px 0; border-bottom: 0.5px dashed rgba(255,255,255,.07); }
  .pk-logi b { color: #bbb; }
  .pk-trenn { margin-top: 18px; border: 1px solid rgba(245,158,11,.35); background: rgba(245,158,11,.06); border-radius: 12px; padding: 12px 14px; }
  .pk-trenn .pealkiri { font-weight: 800; font-size: 14px; display: flex; align-items: center; gap: 8px; color: #e2e8f0; }
  .pk-trenn .vihje2 { font-size: 11px; color: #7a8290; margin: 2px 0 8px; }
  .pk-trida { display: flex; align-items: center; gap: 8px; padding: 7px 0; border-bottom: 0.5px solid rgba(255,255,255,.07); }
  .pk-trida:last-child { border-bottom: none; }
  .pk-trida .nimi { flex: 1; min-width: 0; display: flex; align-items: center; font-size: 13px; font-weight: 700; color: #e2e8f0; }
  .pk-trida .pk-kannud { justify-content: flex-end; max-width: 45%; margin: 0; }
  .pk-nupp { width: 34px; height: 34px; border-radius: 10px; border: 1px solid rgba(255,255,255,.08); background: #1e2128; color: #e2e8f0; font-size: 18px; font-weight: 800; cursor: pointer; flex-shrink: 0; font-family: inherit; }
  .pk-nupp.pluss { background: #f59e0b; color: #3b2300; border-color: #f59e0b; }
  .pk-nupp:disabled { opacity: .35; cursor: default; }
  .pk-arv { min-width: 22px; text-align: center; font-weight: 900; color: #fbbf24; font-size: 16px; }
  .pk-av { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; border-radius: 50%; background: #13161c; color: #7a8290; font-weight: 800; margin-right: 8px; object-fit: cover; }
  @keyframes pkHyppa { 0% { transform: scale(.3) rotate(-20deg); } 60% { transform: scale(1.25) rotate(8deg); } 100% { transform: none; } }
  .pk-uus { animation: pkHyppa .5s ease-out; transform-origin: 50% 80%; }`;
  var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);

  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function kp(d) { var o = String(d || '').slice(0, 10).split('-'); return o.length === 3 ? o[2] + '.' + o[1] + '.' + o[0] : ''; }
  function av(url, nimi, s) {
    if (url) return '<img class="pk-av" src="' + esc(url) + '" style="width:' + s + 'px;height:' + s + 'px">';
    return '<span class="pk-av" style="width:' + s + 'px;height:' + s + 'px;font-size:' + Math.round(s * .42) + 'px">' + esc((nimi || '?').charAt(0).toUpperCase()) + '</span>';
  }

  // Õllekann (SVG): üks kann = üks 4-pack
  function kannSvg(suurus, uus) {
    var k = suurus || 18;
    return '<svg class="' + (uus ? 'pk-uus' : '') + '" width="' + k + '" height="' + Math.round(k * 1.15) + '" viewBox="0 0 40 46" aria-hidden="true">'
      + '<path d="M29 15h4.5a5.5 5.5 0 0 1 5.5 5.5v9a5.5 5.5 0 0 1-5.5 5.5H29" fill="none" stroke="#e8edf2" stroke-width="3.2" opacity=".85"/>'
      + '<rect x="6.5" y="13" width="20" height="29" rx="2.5" fill="#f59e0b"/>'
      + '<rect x="9" y="17" width="3.2" height="22" rx="1.6" fill="#fde68a" opacity=".55"/>'
      + '<circle cx="18" cy="35" r="1.3" fill="#fef3c7" opacity=".85"/><circle cx="21.5" cy="28" r="1" fill="#fef3c7" opacity=".8"/><circle cx="16" cy="23" r=".9" fill="#fef3c7" opacity=".75"/>'
      + '<path d="M4.5 15.5c0-3.5 2.6-5.2 5-4.4c.9-3.4 4.6-4.6 7-2.4c1.9-2.6 6.4-2.2 7.6 1c3.1-.6 5.4 1.8 4.6 5.8z" fill="#fffbeb"/>'
      + '<circle cx="9" cy="12.5" r="2.2" fill="#fff"/><circle cx="24.5" cy="11.5" r="2" fill="#fff"/>'
      + '<rect x="4.5" y="9.5" width="24" height="34.5" rx="4" fill="none" stroke="#e8edf2" stroke-width="2.2" opacity=".9"/>'
      + '</svg>';
  }
  function kannud(arv, suurus, max, uusViimane) {
    max = max || 10;
    var n = Math.min(arv, max), html = '';
    for (var i = 0; i < n; i++) html += kannSvg(suurus, uusViimane && i === n - 1);
    if (arv > max) html += '<span style="font-size:11px;font-weight:800;color:#fbbf24;align-self:center;margin-left:3px">+' + (arv - max) + '</span>';
    return html;
  }

  // ── Kõigi aegade tabel
  async function tabel(sisuId, paisId) {
    var div = document.getElementById(sisuId);
    if (!div) return;
    var r = await api('/api/padel/4pakk');
    if (!r || !r.ok) { div.innerHTML = '<div style="padding:12px;color:#7a8290;font-size:13px">' + esc((r && r.veateade) || 'Viga') + '</div>'; return; }
    var kokku = r.tabel.reduce(function (s, t) { return s + t.kokku; }, 0);
    var pais = paisId && document.getElementById(paisId);
    if (pais) pais.textContent = kokku ? kokku + ' × 🍺' : '';
    var mina = Pakk.mina || r.mina;
    var html = '<div class="pk-pais"><span class="suur-kann">' + kannSvg(54) + '</span><div>'
      + '<div class="kokku">' + kokku + ' 4-packi = ' + (kokku * 4) + ' õlut</div>'
      + '<div class="reegel">Reegel: kui servid trennis <b>2× järjest võrku</b>, oled võlgu <b>4-packi</b>. Märgi pärast trenni trenni juures 🍺 plokis.</div>'
      + '</div></div>';
    if (!r.tabel.length) html += '<div style="padding:10px 0;color:#7a8290;font-size:13px">Veel on kõik puhtad! 😇</div>';
    else html += r.tabel.map(function (t, i) {
      return '<div class="pk-rida' + (i === 0 ? ' esimene' : '') + (mina && t.mid === mina ? ' mina' : '') + '">'
        + '<span class="koht">' + (i === 0 ? '👑' : (i + 1)) + '</span>'
        + '<div class="nimi">' + av(t.foto_url, t.nimi, 30) + '<div style="min-width:0"><span class="nm">' + esc(t.nimi) + '</span>'
        + (i === 0 ? ' <span style="font-size:10px;color:#fbbf24;font-weight:800;letter-spacing:.5px">ÕLLEKUNINGAS</span>' : '')
        + '<small>viimati ' + kp(t.viimati) + (t.kuu && t.kuu !== t.kokku ? ' · viimase 30 päeva jooksul ' + t.kuu : '') + '</small>'
        + '<div class="pk-kannud">' + kannud(t.kokku, 17, 12) + '</div></div></div>'
        + '<span class="arv">' + t.kokku + '</span></div>';
    }).join('');
    if (r.viimased.length) html += '<div class="pk-logi"><div style="font-weight:800;color:#bbb;border:none">Viimati märgitud</div>'
      + r.viimased.slice(0, 8).map(function (v) {
        return '<div>' + kp(v.kuupaev) + ' · <b>' + esc(v.nimi) + '</b> +1 🍺' + (v.ryhm_nimi ? ' · ' + esc(v.ryhm_nimi) : '')
          + (v.lisas_nimi && v.lisas_nimi !== v.nimi ? ' <span style="opacity:.7">(märkis ' + esc(v.lisas_nimi) + ')</span>' : '') + '</div>';
      }).join('') + '</div>';
    div.innerHTML = html;
  }

  // ── Ühe trenni +/− plokk
  var viimatiLisatud = null;
  async function trenn(nadalId, kastId, r) {
    var div = document.getElementById(kastId);
    if (!div) return;
    div.dataset.nadal = nadalId;
    r = r || await api('/api/padel/nadalad/' + nadalId + '/4pakk');
    if (!r || !r.ok) { div.innerHTML = '<div class="vihje2">' + esc((r && r.veateade) || 'Viga') + '</div>'; return; }
    if (!r.mangijad.length) { div.style.display = 'none'; return; }
    div.style.display = '';
    div.className = 'pk-trenn';
    div.innerHTML = '<div class="pealkiri">' + kannSvg(20) + ' 4-PACK</div>'
      + '<div class="vihje2">Servis 2× järjest võrku? Vajuta + (võid märkida ka teistele).</div>'
      + r.mangijad.map(function (m) {
        var uus = viimatiLisatud === m.koht_id;
        return '<div class="pk-trida"><div class="nimi">' + av(m.foto_url, m.nimi, 26) + '<span>' + esc(m.nimi)
          + (Pakk.mina && m.worker_id === Pakk.mina ? ' <span style="color:#4ade80;font-weight:400">(sina)</span>' : '') + '</span></div>'
          + '<div class="pk-kannud">' + kannud(m.pakke, 16, 6, uus) + '</div>'
          + '<button class="pk-nupp" ' + (m.pakke ? '' : 'disabled ') + 'onclick="Pakk.muuda(' + nadalId + ',' + m.koht_id + ',-1,\'' + kastId + '\')" title="Eemalda üks">−</button>'
          + '<span class="pk-arv">' + m.pakke + '</span>'
          + '<button class="pk-nupp pluss" onclick="Pakk.muuda(' + nadalId + ',' + m.koht_id + ',1,\'' + kastId + '\')" title="Lisa 4-pack">+</button></div>';
      }).join('');
    viimatiLisatud = null;
  }
  async function muuda(nadalId, kohtId, muutus, kastId) {
    var r = muutus > 0
      ? await api('/api/padel/nadalad/' + nadalId + '/4pakk', { method: 'POST', body: JSON.stringify({ koht_id: kohtId }) })
      : await api('/api/padel/nadalad/' + nadalId + '/4pakk/' + kohtId, { method: 'DELETE' });
    if (!r || !r.ok) { alert((r && r.veateade) || 'Viga'); return; }
    if (muutus > 0) { viimatiLisatud = kohtId; try { if (navigator.vibrate) navigator.vibrate(60); } catch (e) {} }
    trenn(nadalId, kastId, r);
    if (typeof Pakk.peale === 'function') Pakk.peale();
  }

  window.Pakk = { tabel: tabel, trenn: trenn, muuda: muuda, kannSvg: kannSvg, kannud: kannud, mina: null, peale: null };
})();
