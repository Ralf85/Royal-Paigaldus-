// avakuva-nupp.js — „📲 Lisa avakuvale“ iga eraelu mooduli lehel.
//   <script src="/avakuva-nupp.js" data-moodul="kulujagaja" data-konto="1"></script>
//   data-moodul: pere | kulujagaja | reis | kell | viktoriin | padel   (vt avakuva.js serveris)
//   data-konto="1": leht vajab Royal kontot — iPhone'i avakuva äpp küsib esimesel avamisel korra PIN-i.
//   data-riba="ei": ülemist riba ei joonistata — leht näitab nuppu ise (kutsub window.avakuvaleLisa()); juhis töötab edasi.
//   data-kui="kjKui": sessionStorage võti, mis ütleb, et leht on avatud töötaja/pereliikme kontoga (lisab ?kui=tootaja).
//
//  * Moodul saab oma manifesti (nimi, ikoon, avaleht) — Android/Chrome paigaldab selle eraldi äpina.
//  * iPhone (Safari) ei luba nupuga paigaldada: näitame lühikest juhist (Jaga → Lisa avakuvale).
//  * Riba on peidetav (ei näidata 30 päeva) ja seda ei näidata, kui leht on juba avakuvalt avatud.
//  * ?avakuvale=1 aadressis avab juhise kohe.
(function () {
  'use strict';
  var skript = document.currentScript;
  if (!skript) return;
  var moodul = skript.getAttribute('data-moodul');
  var NIMED = { pere: 'Pere köök', kulujagaja: 'Kulujagaja', reis: 'Reisiplaan', kell: 'Pokkerikell', viktoriin: 'Viktoriin', padel: 'Padel' };
  var IKOON = { pere: 'pere', kulujagaja: 'kj', reis: 'reis', kell: 'kell', viktoriin: 'viktoriin', padel: 'padel' };
  if (!NIMED[moodul]) return;
  var nimi = NIMED[moodul];
  var konto = skript.getAttribute('data-konto') === '1';
  var kuiVoti = skript.getAttribute('data-kui');
  var ilmaRibata = skript.getAttribute('data-riba') === 'ei';

  // ── AVAKUVA VÕTI: ikooni aadressis ?avakuva=<võti> → logib selle konto kohe sisse (iPhone'i avakuva äpil on Safarist
  // eraldi mälu, ilma selleta küsitaks PIN-i). Sünkroonne, et lehe enda skript näeks sisselogimist kohe.
  // NB: see skript peab olema lehe <head>-is, enne lehe enda skripte.
  (function () {
    var v = new URLSearchParams(location.search).get('avakuva');
    if (!v || !/^[a-f0-9]{40}$/.test(v)) return;
    var ls2 = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
    var vaRske = ls2('avakuvaVoti') === v && ls2('workerToken') && Date.now() - Number(ls2('avakuvaAeg') || 0) < 30 * 864e5;
    if (vaRske) return;
    try {
      var x = new XMLHttpRequest();
      x.open('POST', '/api/auth/avakuva-sisene', false);
      x.setRequestHeader('Content-Type', 'application/json');
      x.send(JSON.stringify({ voti: v }));
      var j = JSON.parse(x.responseText || '{}');
      if (j.ok && j.token) {
        localStorage.setItem('workerToken', j.token);
        localStorage.setItem('avakuvaVoti', v);
        localStorage.setItem('avakuvaAeg', String(Date.now()));
        if (kuiVoti) { try { sessionStorage.setItem(kuiVoti, 'tootaja'); } catch (e) {} }
      }
    } catch (e) {}
  })();

  var avakuval = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  var ua = navigator.userAgent || '';
  var ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var android = /Android/i.test(ua);
  var iosMuu = ios && /CriOS|FxiOS|EdgiOS/.test(ua);

  // ── Avaleht: kust lisati (töötaja/pereliikme kontoga leht saab ?kui=tootaja kaasa) ──
  function algus() {
    var q = new URLSearchParams(location.search);
    q.delete('avakuvale');
    var tootaja = q.get('kui') === 'tootaja';
    try { if (!tootaja && kuiVoti && sessionStorage.getItem(kuiVoti) === 'tootaja') tootaja = true; } catch (e) {}
    if (tootaja) q.set('kui', 'tootaja');
    var s = q.toString();
    return location.pathname + (s ? '?' + s : '');
  }
  function lisaMeta(nimi2, sisu) {
    if (document.querySelector('meta[name="' + nimi2 + '"]')) { document.querySelector('meta[name="' + nimi2 + '"]').setAttribute('content', sisu); return; }
    var m = document.createElement('meta'); m.name = nimi2; m.content = sisu; document.head.appendChild(m);
  }
  // Oma manifest: kui lehel pole manifesti või on üldine Royal oma (/manifest.json). Pere köögil ja reisijalingil on juba oma.
  var olemas = document.querySelector('link[rel="manifest"]');
  var omaManifest = !olemas || /^\/manifest\.json|^\/avakuva\//.test(olemas.getAttribute('href') || '');
  function seaManifest() {
    // Lehe oma manifest (nt Pere köök) jääb, kuni pole avakuva võtit; võtmega peab ikooni aadress võtme sisaldama.
    if (!omaManifest && !/[?&]avakuva=[a-f0-9]{40}/.test(location.search)) return;
    var l = document.querySelector('link[rel="manifest"]') || document.createElement('link');
    l.rel = 'manifest';
    l.href = '/avakuva/' + moodul + '.webmanifest?start=' + encodeURIComponent(algus());
    if (!l.parentNode) document.head.appendChild(l);
  }
  seaManifest();
  // iPhone loeb ikooni ja nime neist siltidest
  var ai = document.querySelector('link[rel="apple-touch-icon"]');
  if (!ai || /\/apple-touch-icon\.png$|\/icon-/.test(ai.getAttribute('href') || '')) {
    ai = ai || document.createElement('link'); ai.rel = 'apple-touch-icon'; ai.href = '/icons/' + IKOON[moodul] + '-180.png';
    if (!ai.parentNode) document.head.appendChild(ai);
  }
  lisaMeta('apple-mobile-web-app-capable', 'yes');
  lisaMeta('mobile-web-app-capable', 'yes');
  lisaMeta('apple-mobile-web-app-title', nimi);

  // Avakuva äpi sees: kas see on SELLE mooduli oma ikoon (äpp käivitus otse siia lehele) või liiguti siia mõne teise
  // avakuva äpi (nt üldise Royal äpi) seest? Oma ikoonis nuppu pole vaja; teise äpi sees pakume eraldi ikooni.
  var omaApp = false;
  if (avakuval) {
    try {
      var k = sessionStorage.getItem('avakuvaApp');
      if (!k) { k = !document.referrer ? moodul : 'muu'; sessionStorage.setItem('avakuvaApp', k); }   // otse käivitunud = oma ikoon
      omaApp = k === moodul;
    } catch (e) { omaApp = true; }
  }
  window.avakuvaOmaApp = function () { return avakuval && omaApp; };
  if (avakuval && omaApp) return;   // selle mooduli enda avakuva ikoonilt avatud — nuppu pole vaja

  // Töötaja/pereliikme kontoga leht (mitte admin): avakuvale lisamisel luuakse isiklik võti (ainult iPhone'is vaja —
  // Androidis jagab avakuva äpp brauseri mälu ja sisselogimine on niikuinii olemas).
  function tootajaReziim() {
    if (!ls0('workerToken')) return false;
    if (/[?&]kui=tootaja\b/.test(algus())) return true;
    return (moodul === 'pere' || moodul === 'padel') && !ls0('adminToken');
  }
  function ls0(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  var votiLaeb = null;
  function tagaVoti() {
    if (/[?&]avakuva=[a-f0-9]{40}/.test(location.search) || !tootajaReziim()) return Promise.resolve(false);
    if (votiLaeb) return votiLaeb;
    votiLaeb = fetch('/api/auth/avakuva-voti', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-session-token': ls0('workerToken') }, body: JSON.stringify({ moodul: moodul }) })
      .then(function (r) { return r.json(); }).then(function (j) {
        if (!j || !j.ok || !/^[a-f0-9]{40}$/.test(j.voti || '')) return false;
        var q = new URLSearchParams(location.search); q.set('avakuva', j.voti);
        try { history.replaceState(history.state, '', location.pathname + '?' + q.toString() + location.hash); } catch (e) {}
        seaManifest();
        return true;
      }).catch(function () { return false; });
    return votiLaeb;
  }

  var paigaldus = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); paigaldus = e; });
  window.addEventListener('appinstalled', function () { var r = document.getElementById('avakuva-riba'); if (r) r.remove(); });

  var CSS = '#avakuva-riba{display:flex;align-items:center;gap:10px;margin:8px auto;max-width:900px;padding:9px 10px 9px 12px;border-radius:14px;'
    + 'background:rgba(127,127,127,0.12);border:1px solid rgba(127,127,127,0.25);font:600 14px/1.3 -apple-system,"Segoe UI",Roboto,sans-serif;color:inherit;position:relative;z-index:5}'
    + '#avakuva-riba img{width:30px;height:30px;border-radius:8px;flex:none}#avakuva-riba .t{flex:1;min-width:0;line-height:1.2}#avakuva-riba .t b{display:block;font-size:14px}#avakuva-riba .t small{display:block;font-size:12px;font-weight:500;opacity:.75}'
    + '#avakuva-riba button{font:inherit;border:0;border-radius:10px;cursor:pointer}#avakuva-riba .lisa{background:#2563EB;color:#fff;padding:8px 12px;white-space:nowrap}'
    + '#avakuva-riba .x{background:none;color:inherit;opacity:.55;font-size:18px;padding:4px 6px}'
    + '#avakuva-riba.vaike{background:none;border:0;padding:0 10px;justify-content:flex-end;margin:6px auto 2px}'
    + '#avakuva-riba.vaike .lisa{background:rgba(127,127,127,0.14);color:inherit;border:1px solid rgba(127,127,127,0.3);padding:5px 10px;font-size:12.5px}'
    + '#avakuva-leht{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center}'
    + '#avakuva-leht .k{background:#fff;color:#111;width:100%;max-width:460px;border-radius:20px 20px 0 0;padding:20px 20px calc(20px + var(--serv-bottom, env(safe-area-inset-bottom, 0px)));font:15px/1.5 -apple-system,"Segoe UI",Roboto,sans-serif}'
    + '#avakuva-leht h3{font-size:18px;margin:0 0 4px;display:flex;align-items:center;gap:10px}#avakuva-leht h3 img{width:40px;height:40px;border-radius:10px}'
    + '#avakuva-leht ol{margin:12px 0 0 20px;padding:0}#avakuva-leht li{margin:6px 0}#avakuva-leht .m{color:#555;font-size:13px;margin-top:10px}'
    + '#avakuva-leht button{margin-top:16px;width:100%;font:600 16px -apple-system,"Segoe UI",Roboto,sans-serif;background:#111;color:#fff;border:0;border-radius:12px;padding:12px;cursor:pointer}'
    + '@media (min-width:700px){#avakuva-leht{align-items:center}#avakuva-leht .k{border-radius:20px}}';

  function juhis() {
    var sammud, link = location.origin + algus() + (algus().indexOf('?') >= 0 ? '&' : '?') + 'avakuvale=1';
    if (avakuval) sammud = ['Vajuta allpool <b>Kopeeri link</b>', 'Ava <b>' + (android ? 'Chrome' : 'Safari') + '</b> ja kleebi link aadressiribale', 'Seal avaneb juhis: ' + (android ? '<b>⋮ → Lisa avakuvale</b>' : '<b>Jaga ⬆ → Lisa avakuvale</b>')];
    else if (ios && iosMuu) sammud = ['Vajuta <b>Jaga</b> ⬆ (aadressiriba juures)', 'Vali <b>Lisa avakuvale</b>', 'Kui seda valikut pole, ava see leht <b>Safaris</b> ja tee sama'];
    else if (ios) sammud = ['Vajuta Safari all <b>Jaga</b> ⬆ (ruut noolega)', 'Keri alla ja vali <b>Lisa avakuvale</b>', 'Vajuta paremal üleval <b>Lisa</b>'];
    else if (android) sammud = ['Vajuta brauseri paremal üleval <b>⋮</b> menüüd', 'Vali <b>Lisa avakuvale</b> või <b>Installi rakendus</b>', 'Kinnita <b>Lisa</b> / <b>Installi</b>'];
    else sammud = ['Chrome / Edge: aadressiriba paremas otsas vajuta <b>paigaldamise ikooni</b> (⊕)', 'Mac Safari: menüü <b>Fail → Lisa Dockile</b>', 'Telefonis ava see leht ja vajuta siin uuesti'];
    var d = document.createElement('div'); d.id = 'avakuva-leht';
    d.innerHTML = '<div class="k" role="dialog" aria-label="Lisa avakuvale"><h3><img src="/icons/' + IKOON[moodul] + '-192.png" alt="">Lisa „' + nimi + '“ avakuvale</h3>'
      + '<div>' + (avakuval ? 'Praegu oled teise avakuva äpi sees — seal avakuvale lisamise menüüd pole. Eraldi ikooni saab lisada brauserist:' : 'Saad mooduli avada otse oma ikoonilt, nagu tavalise äpi.') + '</div><ol>' + sammud.map(function (x) { return '<li>' + x + '</li>'; }).join('') + '</ol>'
      + (konto && (ios || avakuval) ? (/[?&]avakuva=[a-f0-9]{40}/.test(location.search)
          ? '<div class="m">🔑 Ikoon avab mooduli otse sinu kontoga — PIN-i pole vaja. ' + (avakuval ? 'Link' : 'Lehe aadress') + ' on nüüd isiklik — ära saada seda teistele.</div>'
          : '<div class="m">Avakuva ikoonilt avades küsitakse esimesel korral sinu PIN-i.</div>') : '')
      + (avakuval ? '<button type="button" class="kop" style="background:#2563EB">Kopeeri link</button>' : '')
      + '<button type="button" class="sulge">Selge</button></div>';
    d.onclick = function (e) {
      if (e.target.classList && e.target.classList.contains('kop')) {
        var b = e.target, ok = function () { b.textContent = '✓ Link kopeeritud — ava ' + (android ? 'Chrome' : 'Safari'); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(ok, function () { prompt('Kopeeri link:', link); });
        else prompt('Kopeeri link:', link);
        return;
      }
      if (e.target === d || (e.target.classList && e.target.classList.contains('sulge'))) d.remove();
    };
    document.body.appendChild(d);
  }
  function lisa() {
    if (paigaldus && !avakuval) {
      paigaldus.prompt();
      paigaldus.userChoice.then(function (v) { if (v && v.outcome === 'accepted') { var r = document.getElementById('avakuva-riba'); if (r) r.remove(); } }).catch(function () {});
      paigaldus = null;
      return;
    }
    if (ios && !avakuval && tootajaReziim() && !/[?&]avakuva=[a-f0-9]{40}/.test(location.search)) {
      // iPhone loeb ikooni aadressi manifestist lehe LAADIMISEL — seepärast laeme lehe võtmega uuesti ja avame juhise
      tagaVoti().then(function (ok) {
        if (ok) { var q = new URLSearchParams(location.search); q.set('avakuvale', '1'); location.replace(location.pathname + '?' + q.toString() + location.hash); }
        else juhis();
      });
      return;
    }
    if (avakuval) { tagaVoti().then(function () { juhis(); }); return; }
    juhis();
  }
  window.avakuvaleLisa = lisa;   // lehed võivad seda ka oma nupust kutsuda

  function riba(peidetiNyyd) {
    var peidus = 0;
    try { peidus = Number(localStorage.getItem('avakuva_peidus_' + moodul) || 0); } catch (e) {}
    var sunni = !peidetiNyyd && /[?&]avakuvale=1\b/.test(location.search);
    if (sunni) { lisa(); }
    var vaike = peidetiNyyd || avakuval || (!sunni && Date.now() - peidus < 30 * 864e5);   // avakuva äpi sees alati väike   // peidetud riba = väike nupp (ligipääs jääb alles)
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    if (ilmaRibata) return;
    if (vaike) {
      var v = document.createElement('div'); v.id = 'avakuva-riba'; v.className = 'vaike';
      v.innerHTML = '<button type="button" class="lisa">📲 ' + (avakuval ? 'Oma ikoon avakuvale' : 'Lisa avakuvale') + '</button>';
      v.querySelector('.lisa').onclick = lisa;
      var k0 = document.getElementById('avakuva-koht');
      if (k0) k0.appendChild(v); else document.body.insertBefore(v, document.body.firstChild);
      return;
    }
    var r = document.createElement('div'); r.id = 'avakuva-riba';
    r.innerHTML = '<img src="/icons/' + IKOON[moodul] + '-192.png" alt=""><span class="t"><b>' + nimi + '</b><small>oma ikoonina avakuvale</small></span>'
      + '<button type="button" class="lisa">📲 Lisa avakuvale</button><button type="button" class="x" aria-label="Peida">✕</button>';
    r.querySelector('.lisa').onclick = lisa;
    r.querySelector('.x').onclick = function () { try { localStorage.setItem('avakuva_peidus_' + moodul, String(Date.now())); } catch (e) {} r.remove(); riba(true); };
    var koht = document.getElementById('avakuva-koht');
    if (koht) koht.appendChild(r); else document.body.insertBefore(r, document.body.firstChild);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { riba(); }); else riba();
})();
