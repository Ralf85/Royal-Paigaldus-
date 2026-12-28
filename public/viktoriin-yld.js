// viktoriin-yld.js — viktoriini lehtede ühised abid (koostaja, mängujuht, projektor, mängija).
// Reaalaeg käib "pika päringu" kaudu: VK.kuula() küsib olekut koos versiooniga, server vastab kohe, kui midagi
// muutus, muidu ootab kuni 25 s. Ühenduse katkemisel proovitakse automaatselt uuesti.
(function () {
  var VK = window.VK = {};
  VK.TAHED = ['A', 'B', 'C', 'D'];
  VK.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  VK.oota = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  // ── Serveri kell: taimer arvutatakse serveri aja järgi, mitte telefoni kella järgi ──
  VK.nihe = 0;
  var parimRtt = Infinity;
  VK.margiKell = function (serverNyyd, t0, t1) {
    if (!serverNyyd) return;
    var rtt = t1 - t0;
    // eelistame kiireid vastuseid (täpsem), aga uuendame aeg-ajalt ka aeglasemaga
    if (rtt <= parimRtt * 1.5 || rtt < 150) {
      parimRtt = Math.min(parimRtt, rtt);
      VK.nihe = serverNyyd - (t0 + t1) / 2;
    }
  };
  VK.nyyd = function () { return Date.now() + VK.nihe; };

  // ── JSON-päring ──
  VK.paring = async function (url, opts) {
    opts = opts || {};
    var pais = Object.assign({}, opts.pais || {});
    var keha = opts.keha;
    if (keha !== undefined && !(keha instanceof FormData)) { pais['Content-Type'] = 'application/json'; keha = JSON.stringify(keha); }
    var t0 = Date.now();
    var r = await fetch(url, { method: opts.meetod || (keha !== undefined ? 'POST' : 'GET'), headers: pais, body: keha, cache: 'no-store' });
    var j;
    try { j = await r.json(); } catch (e) { j = { ok: false, veateade: 'Serveri vastus on vigane' }; }
    VK.margiKell(j && j.nyyd, t0, Date.now());
    j._staatus = r.status;
    return j;
  };

  // ── Pidev oleku kuulamine (pikk päring) ──
  // seaded: { url: () => '/api/...', pais: () => ({}), olek: fn(j), yhendus: fn(true|false), viga: fn(j) -> true peatab }
  VK.kuula = function (seaded) {
    var v = null, peatatud = false, vead = 0, ctrl = null;
    async function tsykkel() {
      while (!peatatud) {
        var t0 = Date.now();
        ctrl = new AbortController();
        var kell = setTimeout(function () { ctrl.abort(); }, 35000);
        try {
          var url = seaded.url();
          var r = await fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + 'v=' + (v == null ? '' : v),
            { headers: seaded.pais ? seaded.pais() : {}, cache: 'no-store', signal: ctrl.signal });
          clearTimeout(kell);
          var j = await r.json();
          if (!r.ok || !j.ok) {
            j._staatus = r.status;
            if (seaded.viga && seaded.viga(j)) { peatatud = true; return; }
            seaded.yhendus && seaded.yhendus(true);
            await VK.oota(2000);
            continue;
          }
          VK.margiKell(j.nyyd, t0, Date.now());
          vead = 0;
          seaded.yhendus && seaded.yhendus(true);
          if (j.v !== v) { v = j.v; seaded.olek(j); }
        } catch (e) {
          clearTimeout(kell);
          if (peatatud) return;
          if (ctrl && ctrl.signal.aborted && ctrl._kiire) continue;   // tahtlik katkestus (leht tuli tagasi nähtavaks)
          vead++;
          if (vead >= 2) seaded.yhendus && seaded.yhendus(false);
          await VK.oota(Math.min(4000, 400 * vead));
        }
      }
    }
    // Telefon äratati / vahelehte vahetati -> küsi kohe uuesti (vana päring võis "magama jääda")
    function kohe() { if (!peatatud && ctrl) { ctrl._kiire = true; v = null; ctrl.abort(); } }
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') kohe(); });
    window.addEventListener('online', kohe);
    tsykkel();
    return { peata: function () { peatatud = true; if (ctrl) ctrl.abort(); }, varskenda: kohe };
  };

  // ── QR-kood (public/vendor/qrcode/qrcode.js, MIT) ──
  VK.qr = function (el, tekst) {
    if (!el || typeof qrcode !== 'function') return;
    var q = qrcode(0, 'M'); q.addData(tekst); q.make();
    el.innerHTML = q.createSvgTag({ cellSize: 8, margin: 2, scalable: true, alt: 'QR-kood: ' + tekst });
  };

  // ── Vastusevariandi nupp/plokk (värv + täht, mitte ainult värv) ──
  VK.variant = function (k, i) {
    if (k.tyyp === 'oigevale') return { klass: i === 0 ? 'vv-oige' : 'vv-vale', mark: i === 0 ? '✓' : '✗' };
    return { klass: 'vv-' + i, mark: VK.TAHED[i] };
  };

  // Küsimuse valdkonna silt (nimi valdkonna värvis), kui küsimusel on valdkond
  VK.katSilt = function (k, klass) {
    if (!k || !k.kat || !/^#[0-9a-fA-F]{6}$/.test(k.kat.varv)) return '';
    var seis = k.kat.kokku ? ' <b style="font-weight:900;margin-left:.4em">' + k.kat.nr + ' / ' + k.kat.kokku + '</b>' : '';
    return '<span class="vk-kat ' + (klass || '') + '" style="background:' + k.kat.varv + '">' + VK.esc(k.kat.nimi) + seis + '</span>';
  };

  // Valdkonna seis tekstina suurele ekraanile: "2 vastatud · 5 veel" (käimasolev küsimus pole kumbagi hulgas)
  VK.katSeis = function (k, olek) {
    if (!k || !k.kat || !k.kat.kokku) return '';
    var vastatud = k.kat.nr - (olek === 'kysimus' ? 1 : 0), veel = k.kat.kokku - k.kat.nr;
    return '<span class="vk-kat-seis">' + vastatud + ' vastatud · ' + (veel ? veel + ' veel' : 'viimane ' + VK.esc(k.kat.nimi).toLowerCase() + 'küsimus') + '</span>';
  };

  // Ühenduse riba ("Ühendus katkes — taastan…")
  VK.yhendusRiba = function () {
    var el = document.createElement('div');
    el.className = 'vk-yhendus'; el.setAttribute('role', 'status');
    el.textContent = 'Ühendus katkes — taastan…';
    document.body.appendChild(el);
    return function (korras) { el.classList.toggle('naha', !korras); };
  };

  // Koostaja/mängujuhi sisselogimine: admini või töötaja token (sama, mis Royal rakenduses). Tagastab { token, seaded } või null.
  // Kelle kontoga viktoriini avada. Samas brauseris võivad olla nii admini kui töötaja sisselogimine (nt admin avab
  // „Vaheta roll“ kaudu Liisi konto). Töötaja vaatest tullakse aadressiga ?kui=tootaja, admini vaatest ?kui=admin —
  // valik jääb selle vahekaardi meelde (sessionStorage), et ka mängu juhtimise leht kasutaks sama kontot.
  VK.kelleKonto = function () {
    var kui = null;
    try {
      var p = new URLSearchParams(location.search).get('kui');
      if (p === 'tootaja' || p === 'admin') sessionStorage.setItem('vkKui', p);
      kui = sessionStorage.getItem('vkKui');
      if (!kui && sessionStorage.getItem('vahetatudAdminist') === '1') kui = 'tootaja';   // „Vaheta roll“ vahekaart
    } catch (e) {}
    return kui;
  };
  VK.leiaKoostaja = async function () {
    var proovid = [], kui = VK.kelleKonto();
    try {
      var adm = localStorage.getItem('adminToken'), tt = localStorage.getItem('workerToken');
      proovid = (kui === 'tootaja' ? [tt] : kui === 'admin' ? [adm] : [adm, tt]).filter(Boolean);
    } catch (e) {}
    for (var i = 0; i < proovid.length; i++) {
      try {
        var j = await VK.paring('/api/viktoriin/seaded', { pais: { 'x-session-token': proovid[i] } });
        if (j.ok) return { token: proovid[i], seaded: j };
      } catch (e) {}
    }
    return null;
  };
  VK.keelatud = function (el) {
    el.innerHTML = '<div style="max-width:520px;margin:12vh auto;padding:24px;text-align:center"><h1 style="font-size:26px">Viktoriin</h1>'
      + '<p style="color:var(--vk-tekst2);line-height:1.5">Viktoriinide koostamiseks logi sisse Royal rakendusse (admin või töötaja, kellele viktoriin on lubatud).</p>'
      + '<p><a class="vk-nupp pea" href="/?tagasi=' + encodeURIComponent(location.pathname + location.search) + '">Logi sisse</a></p><p style="color:var(--vk-tekst2);font-size:14px">Tahad mängida? Ava <a href="/v">royalco.ee/v</a> ja sisesta PIN.</p></div>';
  };

  // Ekraan ärkvel (pikk mäng: projektor, mängujuht ja telefonid ei tohi unerežiimi minna). Brauser võtab
  // luku ära, kui leht peidetakse — seepärast küsime uuesti, kui leht tuleb nähtavaks.
  VK.hoiaArkvel = function () {
    if (!('wakeLock' in navigator) || VK._arkvel) return;
    VK._arkvel = true;
    var lukk = null;
    async function kysi() {
      if (document.visibilityState !== 'visible' || lukk) return;
      try { lukk = await navigator.wakeLock.request('screen'); lukk.addEventListener('release', function () { lukk = null; }); } catch (e) { lukk = null; }
    }
    document.addEventListener('visibilitychange', kysi);
    document.addEventListener('click', kysi, { once: true });   // mõni brauser lubab alles pärast puudutust
    kysi();
  };

  // Taimeri jäänud sekundid serveri kella järgi
  VK.jaanud = function (o) { return o && o.tahtaeg ? Math.max(0, Math.ceil((o.tahtaeg - VK.nyyd()) / 1000)) : 0; };
  VK.eelaeg = function (o) { return o && o.algus ? Math.max(0, Math.ceil((o.algus - VK.nyyd()) / 1000)) : 0; };
})();
