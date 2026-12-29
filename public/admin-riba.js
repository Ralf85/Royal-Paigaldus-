// admin-riba.js — PÜSIV ADMINI RIBA (nagu Excelis külmutatud ülemine rida).
// Kui admin avab mõne mooduli (Kulujagaja, Pere köök, Padel …) või vaatab töötaja/pereliikme vaadet „Vaheta roll“ kaudu,
// on lehe ülaosas alati kitsas riba: ADMIN · ← Admin · Vaheta roll (· Vaatad: <nimi> · Lõpeta).
//  * Ainult adminile: riba näidatakse, kui selles brauseris on kehtiv admini sisselogimine (server kinnitab)
//    või see vahekaart avati admini „Vaheta roll“ kaudu. Töötaja ja pereliige seda kunagi ei näe.
//  * Lehe enda ülaosas kinnitatud päised nihutatakse riba alla, et midagi kinni ei jääks.
//  * Ei näidata adminis endas, sisselogimislehtedel ega teleri/ekraani vaadetes.
(function () {
  'use strict';
  var tee = location.pathname;
  if (/^\/(admin|admin-login|graafik-admin-login)?$/.test(tee) || tee === '/index.html'
    || /^\/kell\/tv\/|^\/viktoriin\/ekraan\/|^\/pokker-tv|^\/padel-live/.test(tee)) return;
  if (window.top !== window) return;   // mitte iframe'is

  function ls(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function ss(k, v) { try { if (v === undefined) return sessionStorage.getItem(k); if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) { return null; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function sessioon(token) {
    return fetch('/api/auth/sessioon', { headers: { 'x-session-token': token }, cache: 'no-store' }).then(function (r) { return r.json(); }).catch(function () { return null; });
  }

  var vahetatud = ss('vahetatudAdminist') === '1';
  var adm = ls('adminToken');
  if (!vahetatud && !adm) return;

  async function kasAdmin() {
    // Vahemälu vahekaardi kohta (10 min), et iga lehelaadimine ei küsiks serverilt
    var m = ss('adminRiba'); if (m) { var o = m.split(':'); if (Date.now() - Number(o[1]) < 600000 && o[2] === String(adm || '').slice(-8)) return o[0] === '1'; }
    var s = adm ? await sessioon(adm) : null;
    var ok = !!(s && s.isAdmin);
    ss('adminRiba', (ok ? '1' : '0') + ':' + Date.now() + ':' + String(adm || '').slice(-8));
    return ok;
  }

  var KORGUS = 38;
  var CSS = '#admin-riba{position:fixed;top:0;left:0;right:0;height:' + KORGUS + 'px;z-index:2147482000;display:flex;align-items:center;gap:6px;'
    + 'padding:0 8px 0 10px;padding-top:var(--serv-top, env(safe-area-inset-top, 0px));box-sizing:content-box;background:#14161B;color:#E8EAED;border-bottom:1px solid #FECA00;'
    + 'font:600 13px/1 -apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}'
    + '#admin-riba .silt{background:#FECA00;color:#111;font-weight:800;font-size:11px;letter-spacing:1px;padding:4px 7px;border-radius:6px;flex:none}'
    + '#admin-riba a,#admin-riba button{font:inherit;color:#E8EAED;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.12);border-radius:8px;'
    + 'padding:6px 9px;text-decoration:none;cursor:pointer;white-space:nowrap;flex:none}'
    + '#admin-riba a:hover,#admin-riba button:hover{background:rgba(255,255,255,0.14)}'
    + '#admin-riba .kes{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#FECA00;font-weight:600;padding-left:4px}'
    + '#admin-riba .kes span{color:#9AA0A6;font-weight:500}'
    + '#admin-riba .lopeta{border-color:rgba(254,202,0,0.5);color:#FECA00}'
    + 'html.on-admin-riba body{padding-top:calc(' + KORGUS + 'px + var(--serv-top, env(safe-area-inset-top, 0px))) !important}'
    + '#admin-riba .lyh{display:none}@media (max-width:420px){#admin-riba .pikk{display:none}#admin-riba .lyh{display:inline}#admin-riba a,#admin-riba button{padding:6px 7px}}';

  // Lehe enda ülaosas kinnitatud (fixed/sticky, top≈0) elemendid riba alla
  function nihutaPaised() {
    var nihe = KORGUS + (parseFloat(getComputedStyle(document.getElementById('admin-riba')).paddingTop) || 0);
    Array.prototype.forEach.call(document.body.querySelectorAll('*'), function (el) {
      if (el.id === 'admin-riba' || el.closest('#admin-riba') || el.dataset.adminRibaNihe) return;
      var st = getComputedStyle(el);
      if ((st.position === 'fixed' || st.position === 'sticky') && parseFloat(st.top) < 4 && st.top !== 'auto') {
        var r = el.getBoundingClientRect();
        if (st.position === 'fixed' && r.height > window.innerHeight * 0.8) return;   // täisekraani kihid (modaalid) jätame rahule
        el.dataset.adminRibaNihe = '1';
        el.style.top = 'calc(' + (parseFloat(st.top) || 0) + 'px + ' + nihe + 'px)';
      }
    });
  }

  async function nayta() {
    var ok = vahetatud || await kasAdmin();
    if (!ok) return;
    var kes = '';
    if (vahetatud) {
      var s = ls('workerToken') ? await sessioon(ls('workerToken')) : null;
      if (s && s.sisselogitud && s.nimi) kes = s.nimi;
    }
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    var r = document.createElement('div'); r.id = 'admin-riba'; r.setAttribute('role', 'navigation'); r.setAttribute('aria-label', 'Admin');
    r.innerHTML = '<span class="silt">ADMIN</span>'
      + '<a href="/admin" class="tagasi">← Admin</a>'
      + '<button type="button" class="vaheta">⇄ <span class="pikk">Vaheta roll</span><span class="lyh">Roll</span></button>'
      + '<span class="kes">' + (kes ? '<span>Vaatad: </span>' + esc(kes) : '') + '</span>'
      + (vahetatud ? '<button type="button" class="lopeta" title="Lõpeta töötaja vaade ja mine admini">Lõpeta</button>' : '');
    document.body.insertBefore(r, document.body.firstChild);
    document.documentElement.classList.add('on-admin-riba');
    function admini(e) {
      if (e) e.preventDefault();
      if (vahetatud) { ss('vahetatudAdminist', null); try { localStorage.removeItem('workerToken'); } catch (x) {} }
      location.href = '/admin';
    }
    r.querySelector('.tagasi').onclick = admini;
    if (r.querySelector('.lopeta')) r.querySelector('.lopeta').onclick = admini;
    // Vaheta roll: admini valikuaken avaneb samas vahekaardis ja uus vaade tuleb samasse vahekaarti
    r.querySelector('.vaheta').onclick = function () {
      if (vahetatud) { ss('vahetatudAdminist', null); try { localStorage.removeItem('workerToken'); } catch (x) {} }
      location.href = '/admin?vaheta=1';
    };
    ['tagasiAdminNupp'].forEach(function (id) { var e = document.getElementById(id); if (e) e.style.display = 'none'; });   // vana nupp — riba asendab
    nihutaPaised();
    setTimeout(nihutaPaised, 800); setTimeout(nihutaPaised, 2500);   // hiljem joonistatud päised
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', nayta); else nayta();
})();
