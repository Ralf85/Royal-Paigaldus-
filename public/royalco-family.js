// royalco-family.js — RoyalCo Family (eraelu) ühine raam: arvuti vasakmenüü, avalehe plaadid, ⋯-menüü ja aken.
// Ainult KUVAMINE. Õigusi kontrollib server iga mooduli juures eraldi; siin kasutatakse samu olemasolevaid päringuid,
// mida töötaja avaleht (…/kontroll). Lehed kutsuvad:
//   RF.algus({ moodul: 'pere', konto: 'admin' | 'tootaja' | null, nimi: 'Liis Rogov' })
// konto = millise kontoga leht parajasti töötab. null (kutselingiga külaline) = vasakmenüüd ega teisi mooduleid ei näidata.
(function () {
  'use strict';
  var RF = window.RF = {};

  // ── iPhone'i avakuva äpp: ekraani servad (kellariba üleval, koduriba all) ──
  // iOS annab avakuva äpis vahel env(safe-area-inset-*) väärtuseks 0, kuigi leht ulatub kella alla — päis jäi siis kella taha peitu.
  // Kontrollime üle: kui leht katab kogu ekraani, aga serv on 0, paneme selle telefonimudeli serva ise (--serv-top / --serv-bottom).
  // Kui iOS annab õige väärtuse, kasutatakse alati seda.
  (function () {
    if (navigator.standalone !== true) return;
    var vp = document.querySelector('meta[name="viewport"]');
    if (!vp || !/viewport-fit=cover/.test(vp.content)) return;
    var html = document.documentElement;
    var YLAL = { 812: 50, 844: 47, 852: 59, 874: 62, 896: 48, 912: 68, 926: 47, 932: 59, 956: 62 };
    function kontrolli() {
      var p = document.createElement('div');
      p.style.cssText = 'position:fixed;left:0;top:0;width:0;height:100vh;visibility:hidden;pointer-events:none;box-sizing:content-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)';
      html.appendChild(p);
      var st = getComputedStyle(p), yl = parseFloat(st.paddingTop) || 0, al = parseFloat(st.paddingBottom) || 0, k = Math.max(parseFloat(st.height) || 0, innerHeight);
      p.remove();
      var pysti = innerWidth < innerHeight || innerWidth <= 480, ekraan = Math.max(screen.width, screen.height);
      // Alla 812 pt kõrgused iPhone'id on kodunupuga: seal on kellariba 20 pt ja koduriba pole
      var vaja = pysti && innerWidth <= 480 && yl < 1 && k >= ekraan - 5;
      if (vaja) { html.style.setProperty('--serv-top', (ekraan < 812 ? 20 : YLAL[ekraan] || 59) + 'px'); if (al < 1 && ekraan >= 812) html.style.setProperty('--serv-bottom', '34px'); }
      else if (yl >= 1 || !pysti) { html.style.removeProperty('--serv-top'); html.style.removeProperty('--serv-bottom'); }
    }
    kontrolli();
    [300, 1200].forEach(function (ms) { setTimeout(kontrolli, ms); });
    ['pageshow', 'orientationchange', 'resize'].forEach(function (s) { window.addEventListener(s, kontrolli); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) setTimeout(kontrolli, 200); });
  })();
  var MOODULID = RF.moodulid = [
    { kood: 'pere', nimi: 'Pere köök', alam: 'Ostunimekiri, menüüd ja retseptid', grupp: 'iga', admin: '/pere', konto: '/pere', kontroll: '/api/pere/kontroll' },
    { kood: 'kulujagaja', nimi: 'Kulujagaja', alam: 'Jaga ühiseid kulusid', grupp: 'iga', admin: '/kulujagaja-admin', konto: '/kulujagaja-admin?kui=tootaja', kontroll: '/api/kulujagaja/kontroll' },
    { kood: 'reis', nimi: 'Reisiplaan', alam: 'Planeeri järgmine seiklus', grupp: 'iga', admin: '/reis-admin?kui=admin', konto: '/reis-admin?kui=tootaja', kontroll: '/api/reis/kontroll' },
    { kood: 'padel', nimi: 'Padel', grupp: 'vaba', admin: '/padel-admin', konto: '/padel', kontroll: '/api/padel/kontroll' },
    { kood: 'kell', nimi: 'Pokkerikell', grupp: 'vaba', admin: '/pokker', konto: '/kell?kui=tootaja', kontroll: '/api/kell/kontroll' },
    { kood: 'viktoriin', nimi: 'Viktoriin', grupp: 'vaba', admin: '/viktoriin?kui=admin', konto: '/viktoriin?kui=tootaja', kontroll: '/api/viktoriin/kontroll' },
    { kood: 'jouluvana', nimi: 'Salajane jõuluvana', grupp: 'vaba', admin: '/jouluvana-admin' }   // ainult admin
  ];
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
  function ss(k, v) { try { if (v === undefined) return sessionStorage.getItem(k); sessionStorage.setItem(k, v); } catch (e) { return null; } }
  var esc = RF.esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var ikoon = RF.ikoon = function (n) { return '<svg class="rf-ik" aria-hidden="true"><use href="/royalco-family.svg#' + n + '"/></svg>'; };
  RF.arvuti = function () { return matchMedia('(min-width:1000px)').matches; };
  RF.taht = function (nimi) { return (String(nimi || '').trim()[0] || '?').toUpperCase(); };

  // ── Avalehele: eraelu vaade jääb valituks ──
  function kodu(konto) { return konto === 'admin' ? '/admin' : '/tootaja'; }
  function jataMeelde(konto, vaade) { ls(konto === 'admin' ? 'navVaade' : 'tootajaVaade', vaade); }
  RF.mine = function (konto, vaade) { jataMeelde(konto, vaade); location.href = kodu(konto); };

  // ── Lubatud moodulid. Admin: kõik. Konto: samad „kontroll“ päringud nagu avalehel; vastus 5 min vahekaardi mälus. ──
  function tkn() { return ls('workerToken') || ''; }
  RF.salvestaLubatud = function (koodid, tood) { ss('rfLubatud', JSON.stringify({ t: tkn().slice(-10), aeg: Date.now(), k: koodid, too: !!tood })); };
  async function kysiLubatud() {
    var h = { headers: { 'x-session-token': tkn() } };
    function j(u) { return fetch(u, h).then(function (r) { return r.json(); }).catch(function () { return null; }); }
    var list = MOODULID.filter(function (m) { return m.kontroll; });
    var v = await Promise.all([j('/api/auth/sessioon'), j('/api/tood/minu-ettevotted')].concat(list.map(function (m) { return j(m.kontroll); })));
    var koodid = list.filter(function (m, i) { var x = v[i + 2]; return x && (x.lubatud || (m.kood === 'pere' && x.liige)); }).map(function (m) { return m.kood; });
    var too = !!(v[0] && v[0].konto_tyyp !== 'pere' && Array.isArray(v[1]) && v[1].length);
    RF.salvestaLubatud(koodid, too);
    return { k: koodid, too: too };
  }
  function vahemalust() {
    try { var c = JSON.parse(ss('rfLubatud') || 'null'); return c && c.t === tkn().slice(-10) ? c : null; } catch (e) { return null; }
  }

  // ── Vasakmenüü (arvuti) ──
  RF.vahetusHtml = function (vaade) {
    return '<div class="rf-vahetus" role="group" aria-label="Vaade"><button type="button" data-rf-vaade="too" aria-pressed="' + (vaade === 'too') + '">TÖÖ</button>'
      + '<button type="button" data-rf-vaade="eraelu" aria-pressed="' + (vaade === 'eraelu') + '">ERAELU</button></div>';
  };
  // o: { konto, moodul (aktiivne), lubatud: [koodid], too: kas tööosa on, vaade(v): oma käsitleja, inimesed(): oma käsitleja }
  RF.kylg = function (o) {
    var vana = document.querySelector('.rf-kylg'), el = vana || document.createElement('aside');
    el.className = 'rf-kylg rf'; el.setAttribute('aria-label', 'Eraelu menüü');
    var href = kodu(o.konto);
    el.innerHTML = '<a class="rf-logo" href="' + href + '" data-rf-kodu><svg aria-hidden="true"><use href="/royalco-family.svg#kroon"/></svg><b>RoyalCo</b><small>FAMILY</small></a>'
      + (o.too ? RF.vahetusHtml('eraelu') : '')
      + '<nav aria-label="Moodulid"><a href="' + href + '" data-rf-kodu data-rf="kodu"' + (o.moodul === 'kodu' ? ' aria-current="page"' : '') + '>' + ikoon('avaleht') + 'Avaleht</a>'
      + MOODULID.filter(function (m) { return o.lubatud.indexOf(m.kood) >= 0; }).map(function (m) {
        return '<a href="' + (o.konto === 'admin' ? m.admin : m.konto) + '" data-rf="' + m.kood + '"' + (o.moodul === m.kood ? ' aria-current="page"' : '') + '>' + ikoon(m.kood) + m.nimi + '</a>';
      }).join('') + '</nav>'
      + (o.konto === 'admin' ? '<nav aria-label="Haldus"><a href="/admin#inimesed" data-rf="kodu" data-rf-inimesed' + (o.moodul === 'inimesed' ? ' aria-current="page"' : '') + '>' + ikoon('inimesed') + 'Inimesed ja õigused</a></nav>' : '');
    if (!vana) document.body.insertBefore(el, document.body.firstChild);
    document.body.classList.add('rf-koos');
    el.onclick = function (e) {
      var v = e.target.closest('[data-rf-vaade]');
      if (v) { if (o.vaade) o.vaade(v.dataset.rfVaade); else RF.mine(o.konto, v.dataset.rfVaade); return; }
      if (e.target.closest('[data-rf-kodu]')) { jataMeelde(o.konto, 'eraelu'); if (o.vaade) { e.preventDefault(); o.vaade('eraelu'); } return; }
      if (e.target.closest('[data-rf-inimesed]') && o.inimesed) { e.preventDefault(); o.inimesed(); }
    };
    return el;
  };
  RF.koikKoodid = function () { return MOODULID.map(function (m) { return m.kood; }); };

  // Mooduli leht: vasakmenüü + päise tagasi-link, täht ja „Lisa avakuvale“
  RF.algus = function (o) {
    document.querySelectorAll('.rf-pais [data-avakuva]').forEach(function (b) { b.hidden = !window.avakuvaleLisa; b.onclick = RF.avakuvale; });
    document.querySelectorAll('.rf-pais .rf-ava').forEach(function (a) { a.hidden = !o.konto; });
    if (!o.konto) return;
    var nimi = o.konto === 'admin' ? 'Ralf' : o.nimi;
    document.querySelectorAll('.rf-pais .rf-ava').forEach(function (a) { a.textContent = RF.taht(nimi); a.title = (nimi || '') + (o.konto === 'admin' ? ' (admin)' : ''); a.href = kodu(o.konto); a.onclick = function () { jataMeelde(o.konto, 'eraelu'); }; });
    document.querySelectorAll('.rf-pais .rf-tagasi[data-kodu]').forEach(function (a) { a.href = kodu(o.konto); a.onclick = function () { jataMeelde(o.konto, 'eraelu'); }; });
    if (o.konto === 'admin') { RF.kylg({ konto: 'admin', moodul: o.moodul, lubatud: RF.koikKoodid(), too: true }); return; }
    function naita(c) {
      var k = c.k.slice(); if (k.indexOf(o.moodul) < 0) k.push(o.moodul);   // leht, kus ollakse, on alati menüüs
      RF.kylg({ konto: 'tootaja', moodul: o.moodul, lubatud: k, too: c.too });
    }
    var c = vahemalust(); if (c) naita(c);
    if (!c || Date.now() - c.aeg > 300000) kysiLubatud().then(naita);
  };
  RF.saabAvakuvale = function () { return !!window.avakuvaleLisa; };
  RF.avakuvale = function () { if (window.avakuvaleLisa) window.avakuvaleLisa(); };

  // ── Avalehe sisu (sama adminil ja kontol) ──
  // o: { nimi, konto, lubatud: [koodid], too, arvud: { pere: 9 }, alam: { pere: 'Loo oma köök' }, vaade(v) }
  RF.avaleht = function (el, o) {
    function plaadid(grupp) {
      return MOODULID.filter(function (m) { return m.grupp === grupp && o.lubatud.indexOf(m.kood) >= 0; }).map(function (m) {
        var arv = o.arvud && o.arvud[m.kood], alam = (o.alam && o.alam[m.kood]) || m.alam;
        return '<a class="rf-plaat rf-pind" data-rf="' + m.kood + '" href="' + (o.konto === 'admin' ? m.admin : m.konto) + '">' + ikoon(m.kood)
          + '<span class="rf-plaat-nimi"><b>' + m.nimi + (arv ? ' <span class="rf-arv" aria-label="' + arv + ' osta veel">' + arv + '</span>' : '') + '</b>' + (alam ? '<small>' + esc(alam) + '</small>' : '') + '</span>'
          + '<span class="rf-lopp">' + ikoon('edasi') + '</span></a>';
      }).join('');
    }
    var iga = plaadid('iga'), vaba = plaadid('vaba'), all = el.querySelector('.rf-kodu-all');
    if (all) all.remove();
    el.className = 'rf-kodu rf';
    el.innerHTML = (o.too ? RF.vahetusHtml('eraelu') : '')
      + '<section class="rf-tere rf-pind" data-rf="kodu"><h1>Tere, ' + esc(o.nimi) + '!</h1><p>Kõik pere asjad ühes kohas.</p><svg viewBox="0 0 220 130" aria-hidden="true"><use href="/royalco-family.svg#kodu"/></svg></section>'
      + (iga ? '<h2>Igapäevaelu</h2><div class="rf-plaadid">' + iga + '</div>' : '')
      + (vaba ? '<h2>Vaba aeg</h2><div class="rf-plaadid vabaaeg">' + vaba + '</div>' : '')
      + (!iga && !vaba ? '<div class="rf-tyhi">Ühtegi moodulit pole sulle veel lubatud.</div>' : '');
    if (!all) { all = document.createElement('div'); all.className = 'rf-kodu-all'; }
    el.appendChild(all);
    el.onclick = function (e) { var v = e.target.closest('[data-rf-vaade]'); if (v && o.vaade) o.vaade(v.dataset.rfVaade); };
    return all;
  };

  // ── ⋯-menüü: telefonis alt tulev leht, arvutis hüpik nupu juures ──
  // read: [{ tekst, ikoon, href, ohtlik, tee() }] (tühjad jäetakse vahele)
  RF.menyy = function (nupp, read, pealkiri) {
    var kate = document.createElement('div'), m = document.createElement('div');
    var pind = nupp && nupp.closest('[data-rf]');
    kate.className = 'rf-kate hyppik rf'; if (pind) kate.dataset.rf = pind.dataset.rf;
    m.className = 'rf-menyy'; m.setAttribute('role', 'menu');
    if (pealkiri) m.innerHTML = '<h3>' + esc(pealkiri) + '</h3>';
    function kinni() { kate.remove(); document.removeEventListener('keydown', esk); if (nupp) nupp.setAttribute('aria-expanded', 'false'); }
    function esk(e) { if (e.key === 'Escape') { kinni(); if (nupp) nupp.focus(); } }
    read.filter(Boolean).forEach(function (r) {
      var b = document.createElement(r.href ? 'a' : 'button');
      if (r.href) b.href = r.href; else b.type = 'button';
      b.setAttribute('role', 'menuitem'); if (r.ohtlik) b.className = 'ohtlik';
      b.innerHTML = (r.ikoon ? ikoon(r.ikoon) : '') + '<span>' + esc(r.tekst) + '</span>';
      b.onclick = function (e) { e.stopPropagation(); kinni(); if (r.tee) r.tee(e); };
      m.appendChild(b);
    });
    kate.onclick = function (e) { e.stopPropagation(); if (e.target === kate) kinni(); };
    kate.appendChild(m); document.body.appendChild(kate); document.addEventListener('keydown', esk);
    if (nupp) nupp.setAttribute('aria-expanded', 'true');
    if (RF.arvuti() && nupp) {
      var n = nupp.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
      m.style.left = Math.max(8, Math.min(n.right - w, innerWidth - w - 8)) + 'px';
      m.style.top = (n.bottom + 6 + h > innerHeight ? Math.max(8, n.top - h - 6) : n.bottom + 6) + 'px';
    }
    var esimene = m.querySelector('button,a'); if (esimene && RF.arvuti()) esimene.focus({ preventScroll: true });
    return kinni;
  };

  // ── Aken pikale vormile: telefonis eraldi täisvaade, arvutis aken. Telefoni „tagasi“ sulgeb. ──
  RF.aken = function (pealkiri, sisu, moodul) {
    var kate = document.createElement('div'); kate.className = 'rf-kate rf'; if (moodul) kate.dataset.rf = moodul;
    kate.innerHTML = '<div class="rf-aken" role="dialog" aria-modal="true" aria-label="' + esc(pealkiri) + '"><div class="rf-aken-pea"><button type="button" class="rf-ruut" aria-label="Sulge">' + ikoon('sulge') + '</button><b>' + esc(pealkiri) + '</b></div><div class="rf-aken-sisu"></div></div>';
    var koht = kate.querySelector('.rf-aken-sisu');
    if (typeof sisu === 'string') koht.innerHTML = sisu; else koht.appendChild(sisu);
    var lahti = true, vanaKeri = document.body.style.overflow;
    function eemalda() { if (!lahti) return; lahti = false; kate.remove(); document.body.style.overflow = vanaKeri; window.removeEventListener('popstate', eemalda); document.removeEventListener('keydown', esk); }
    function kinni() { if (!lahti) return; if (history.state && history.state.rfAken) history.back(); else eemalda(); }
    function esk(e) { if (e.key === 'Escape') kinni(); }
    kate.querySelector('.rf-ruut').onclick = kinni;
    kate.addEventListener('mousedown', function (e) { if (e.target === kate) kinni(); });
    history.pushState({ rfAken: 1 }, '', location.href);
    window.addEventListener('popstate', eemalda); document.addEventListener('keydown', esk);
    document.body.style.overflow = 'hidden'; document.body.appendChild(kate);
    return { el: koht, kinni: kinni };
  };
})();
