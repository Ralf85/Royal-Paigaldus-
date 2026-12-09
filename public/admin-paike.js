// AVALEHT "PÄIKE" — admini avalehe bänner (kuu kõver + tõusev päike), kaartide väikesed graafikud ja
// numbrite jooksutamine. Kasutab admin-pohi.js funktsioone (api, dashArvud, dashKokku, fH, fEur, tootajaAvatar, KUUD).
// Kõver = töökirjetelt päevade kaupa kogunev summa (tunnid; või töötasu + km-raha + kirje lisakulu).
// Kuupäevata kulud (EDGF, Rally, X-seeria, vabad lisakulud) on ainult kaardil "Teenitud".
(function () {
  var KUU_L = ['jaan', 'veebr', 'märts', 'apr', 'mai', 'juuni', 'juuli', 'aug', 'sept', 'okt', 'nov', 'dets'];
  var PAEVI = 31;
  var seis = null;      // { aasta, kuu, n, viimane, olek, t, r, et, er }
  var raha = false, versioon = 0;
  var rahulik = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  function el(id) { return document.getElementById(id); }
  function paevi(a, k) { return new Date(a, k, 0).getDate(); }

  // Töökirjed päevade kaupa: { t: [tunnid päeval 1..n], r: [eurod] }
  function paevadeks(andmed, n) {
    var t = new Array(n).fill(0), r = new Array(n).fill(0);
    (andmed || []).forEach(function (w) {
      (w.kirjed || []).forEach(function (k) {
        var d = new Date(k.kuupaev).getDate();
        if (!(d >= 1 && d <= n)) return;
        var h = parseFloat(k.tunnid) || 0;
        t[d - 1] += h;
        r[d - 1] += h * (parseFloat(k.tunnitasu) || 0) + (parseFloat(k.km_raha) || 0) + (parseFloat(k.lisakulu_summa) || 0);
      });
    });
    return { t: t, r: r };
  }
  function kogune(x) { var s = 0; return x.map(function (v) { return (s += v); }); }
  function naitaVaartus(v) { return raha ? fEur0(v) : fH(v); }

  // Number jookseb nullist lõppväärtuseni
  function jooksuta(e, siht, vorming) {
    if (!e) return;
    var minu = (e._pk = (e._pk || 0) + 1);
    if (rahulik || document.hidden) { e.textContent = vorming(siht); return; }
    var algus = null;
    requestAnimationFrame(function samm(x) {
      if (e._pk !== minu) return;
      if (algus === null) algus = x;
      var k = Math.min(1, (x - algus) / 1200);
      e.textContent = vorming(k < 1 ? siht * (1 - Math.pow(1 - k, 3)) : siht);
      if (k < 1) requestAnimationFrame(samm);
    });
  }

  window.paikeNaita = async function (andmed, aasta, kuu) {
    if (!el('pk-hero')) return;
    var v = ++versioon, nyyd = new Date(), n = paevi(aasta, kuu);
    var vahe = (aasta - nyyd.getFullYear()) * 12 + (kuu - 1 - nyyd.getMonth());
    var olek = vahe === 0 ? 'praegu' : vahe < 0 ? 'moodas' : 'tulevik';
    var p = paevadeks(andmed, n);
    var viimane = olek === 'moodas' ? n : olek === 'praegu' ? nyyd.getDate() : 0;
    p.t.forEach(function (x, i) { if ((x || p.r[i]) && olek !== 'moodas') viimane = Math.max(viimane, i + 1); });
    seis = { aasta: aasta, kuu: kuu, n: n, olek: olek, viimane: viimane, t: p.t, r: p.r, et: null, er: null };

    var k = dashKokku(andmed);
    el('pk-kuu').textContent = KUUD[kuu - 1] + (aasta !== nyyd.getFullYear() ? ' ' + aasta : '');
    var jaanud = n - nyyd.getDate();
    el('pk-lause').textContent = (k.aktiivseid
      ? (k.aktiivseid === 1 ? '1 inimene on teinud ' : k.aktiivseid + ' inimest on teinud ') + fH(k.tunnid).replace(/\s*h$/, '') + ' tundi.'
      : 'Töökirjeid veel pole.')
      + (olek === 'praegu' ? (jaanud === 0 ? ' Täna on kuu viimane päev.' : ' Kuu lõpuni on ' + (jaanud === 1 ? '1 päev.' : jaanud + ' päeva.')) : '');

    jooksuta(el('stat-tootajaid'), k.aktiivseid, function (x) { return String(Math.round(x)); });
    jooksuta(el('stat-tunnid'), k.tunnid, fH);
    jooksuta(el('stat-teenitud'), k.kogusumma, fEur);
    jooksuta(el('stat-volgu'), k.tasumata, fEur);
    kaardid(andmed, k);
    joonista(true);
    window.paikeTegevused();

    // Eelmine kuu võrdluseks
    var ea = kuu === 1 ? aasta - 1 : aasta, ek = kuu === 1 ? 12 : kuu - 1;
    try {
      var eelm = await api('/api/admin/kokkuvote?aasta=' + ea + '&kuu=' + ek);
      if (v !== versioon || !Array.isArray(eelm)) return;
      var e = paevadeks(eelm, paevi(ea, ek));
      seis.et = e.t; seis.er = e.r; seis.ek = ek;
      joonista(false);
    } catch (x) { /* võrdlusjoont lihtsalt ei näidata */ }
  };

  function kaardid(andmed, k) {
    var i, html = '', koik = (andmed || []).length, tappe = Math.min(koik, 44);
    for (i = 0; i < tappe; i++) html += '<i' + (i < k.aktiivseid ? ' class="on"' : '') + '></i>';
    el('pk-viz-tootajad').innerHTML = html;

    var max = Math.max.apply(null, seis.t.concat([0.1]));
    html = '';
    for (i = 0; i < seis.viimane; i++) html += '<i style="height:' + Math.max(4, Math.round(seis.t[i] / max * 100)) + '%;animation-delay:' + i * 30 + 'ms" title="' + (i + 1) + '. päev: ' + fH(seis.t[i]) + '"></i>';
    el('pk-viz-tunnid').innerHTML = html;

    var c = kogune(seis.r).slice(0, seis.viimane), m = c[c.length - 1] || 0;
    var pkt = c.length > 1 && m > 0 ? c.map(function (x, j) { return (j / (c.length - 1) * 100).toFixed(1) + ',' + (36 - x / m * 34).toFixed(1); }).join(' ') : '';
    el('pk-viz-teenitud').innerHTML = pkt ? '<svg aria-hidden="true" viewBox="0 0 100 38" preserveAspectRatio="none"><g class="pk-joonistub"><polygon points="0,38 ' + pkt + ' 100,38" fill="#4ADE80" opacity=".2"/><polyline points="' + pkt + '" fill="none" stroke="#4ADE80" stroke-width="2.5" vector-effect="non-scaling-stroke"/></g></svg>' : '';

    el('pk-viz-volgu').innerHTML = (andmed || []).map(function (w) { return { w: w, s: dashArvud(w).saldo }; })
      .filter(function (x) { return x.s > 0; }).sort(function (a, b) { return b.s - a.s; }).slice(0, 2)
      .map(function (x) { return '<span class="k" title="' + tmEsc(x.w.nimi) + '"><span class="pk-ava">' + tootajaAvatar(x.w) + '</span>' + fEur0(x.s) + '</span>'; }).join('');
  }

  // EMTA kaart (kutsub laadiEmtaKaart): päevi tähtajani
  window.paikeEmta = function (kokku, aasta, kuu) {
    var d = el('pk-viz-emta');
    if (!d) return;
    if (!(kokku > 0)) { d.innerHTML = ''; return; }
    jooksuta(el('stat-emta'), kokku, fEur);
    var nyyd = new Date(), tana = new Date(nyyd.getFullYear(), nyyd.getMonth(), nyyd.getDate());
    var algus = new Date(aasta, kuu - 1, 1), lopp = new Date(aasta, kuu, 20);
    var p = Math.round((lopp - tana) / 86400000);
    if (p < 0) { d.innerHTML = '<span>tähtaeg möödas</span>'; return; }
    var osa = Math.max(2, Math.min(100, (tana - algus) / (lopp - algus) * 100));
    d.innerHTML = '<span>' + (p === 0 ? 'tähtaeg täna!' : p === 1 ? '1 päev aega' : p + ' päeva aega') + '</span><div><b style="width:' + osa.toFixed(0) + '%"></b></div>';
  };

  // "Viimased tegevused": täpi asemele töötaja foto
  window.paikeTegevused = function () {
    if (typeof dashViimatiLaaditud === 'undefined') return;
    document.querySelectorAll('#dash-viimased-tegevused .tegevus-dot[data-nimi]').forEach(function (t) {
      var w = dashViimatiLaaditud.find(function (x) { return x.nimi === t.dataset.nimi; });
      if (!w) return;
      var s = document.createElement('span');
      s.className = 'pk-ava'; s.style.width = s.style.height = '36px';
      s.innerHTML = tootajaAvatar(w);
      t.replaceWith(s);
    });
  };

  // ── GRAAFIK ── viewBox 1000×300 venitatakse; y 292 = null
  function X(d) { return (d - 0.5) / PAEVI * 1000; }
  function joonista(uus) {
    var kast = el('pk-graafik');
    if (!kast || !seis) return;
    var c = kogune(raha ? seis.r : seis.t).slice(0, seis.viimane);
    var e = seis.et ? kogune(raha ? seis.er : seis.et) : [];
    var siht = c.length ? c[c.length - 1] : 0;
    var max = Math.max(siht, e.length ? e[e.length - 1] : 0);
    el('pk-see').textContent = KUUD[seis.kuu - 1].toLowerCase();
    var es = el('pk-eelm');
    es.style.display = e.length && e[e.length - 1] > 0 ? '' : 'none';
    if (seis.ek) es.lastChild.textContent = KUUD[seis.ek - 1].toLowerCase();
    if (!max) { kast.innerHTML = '<div class="pk-tyhi">Kõver tekib, kui töökirjed on sees.</div>'; return; }
    function Y(v) { return 292 - v / max * 232; }
    function punktid(x) { return x.map(function (v, i) { return X(i + 1).toFixed(1) + ',' + Y(v).toFixed(1); }).join(' '); }
    var svg = '<svg role="img" aria-label="' + KUUD[seis.kuu - 1] + ': ' + naitaVaartus(siht) + '" viewBox="0 0 1000 300" preserveAspectRatio="none">'
      + (e.length ? '<polyline points="' + punktid(e) + '" fill="none" stroke="#CFC8B2" stroke-opacity=".65" stroke-width="1.5" vector-effect="non-scaling-stroke"/>' : '')
      + (c.length ? '<g' + (uus ? ' class="pk-joonistub"' : '') + '><polygon points="' + X(1).toFixed(1) + ',292 ' + punktid(c) + ' ' + X(c.length).toFixed(1) + ',292" fill="#FECA00" opacity=".22"/>'
        + '<polyline points="' + punktid(c) + '" fill="none" stroke="#FECA00" stroke-width="4" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></g>' : '')
      + '<line x1="0" y1="292" x2="1000" y2="292" stroke="#fff" stroke-opacity=".35" vector-effect="non-scaling-stroke"/></svg>';
    var paike = '';
    if (c.length) {
      var silt = naitaVaartus(siht);
      if (!raha && siht >= 10) silt = Math.round(siht) + ' h';
      paike = '<div class="pk-paike-koht" style="left:' + X(c.length) / 10 + '%;top:' + (Y(siht) / 3).toFixed(1) + '%"><div class="pk-paike' + (uus ? ' tous' : '') + (silt.length > 6 ? ' pikk' : '') + '"><b>' + silt + '</b><small>' + c.length + '. ' + KUU_L[seis.kuu - 1] + '</small></div></div>';
    }
    kast.innerHTML = svg + paike + '<div id="pk-hover"></div>';
    seis.c = c; seis.e = e;
  }

  function hover(x) {
    var kast = el('pk-graafik'), h = el('pk-hover');
    if (!h || !seis || !seis.c) return;
    var r = kast.getBoundingClientRect();
    var d = Math.max(1, Math.min(PAEVI, Math.ceil((x - r.left) / r.width * PAEVI)));
    var read = [];
    if (seis.c[d - 1] != null) read.push(KUU_L[seis.kuu - 1] + ' ' + naitaVaartus(seis.c[d - 1]));
    if (seis.e[d - 1] != null) read.push(KUU_L[seis.ek - 1] + ' ' + naitaVaartus(seis.e[d - 1]));
    if (!read.length) { h.innerHTML = ''; return; }
    var px = X(d) / 10;
    h.innerHTML = '<div class="pk-joon" style="left:' + px + '%"></div><div class="pk-vihje" style="left:' + Math.max(16, Math.min(84, px)) + '%"><b>' + d + '. päev</b><br>' + read.join('<br>') + '</div>';
  }
  var kast = el('pk-graafik');
  if (kast) {
    kast.addEventListener('pointermove', function (e) { hover(e.clientX); });
    kast.addEventListener('pointerdown', function (e) { hover(e.clientX); });
    kast.addEventListener('pointerleave', function () { var h = el('pk-hover'); if (h) h.innerHTML = ''; });
    document.querySelectorAll('#pk-valik button').forEach(function (b) {
      b.addEventListener('click', function () {
        raha = b.dataset.mis === 'raha';
        document.querySelectorAll('#pk-valik button').forEach(function (x) { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
        joonista(false);
      });
    });
  }
})();
