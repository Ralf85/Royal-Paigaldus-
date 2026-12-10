// AVALEHT "VAJAB TÄHELEPANU" — plokk admini avalehe ülaosas (enne kuugraafikut).
// Ainult loeb: andmed tulevad aadressilt /api/arved/tahelepanu (ainult adminile). Ei muuda ühtegi staatust
// ega maksa midagi. Klõps avab Arved-lehel nimekirja täpselt nende kirjetega (avAvaTahelepanu, admin-arved.js).
// Ei sõltu avalehel valitud kuust — näitab alati tänast seisu.
(function () {
  var versioon = 0;
  var SONAD = { muuk: ['arve', 'arvet'], ost: ['arve', 'arvet'], huvitamata: ['kulu', 'kulu'] };
  function el(id) { return document.getElementById(id); }

  window.vtLaadi = async function () {
    if (!el('vt-plokk')) return;
    var v = ++versioon;
    var r = null;
    try { r = await api('/api/arved/tahelepanu'); } catch (e) { r = null; }
    if (v !== versioon) return;
    var ok = !!(r && r.ok && r.ryhmad);
    el('vt-viga').style.display = ok ? 'none' : '';
    Object.keys(SONAD).forEach(function (k) {
      var nupp = el('vt-' + k), x = ok ? r.ryhmad[k] : null;
      nupp.disabled = !ok;
      nupp.classList.toggle('tyhi', !!x && !x.arv);
      nupp.querySelector('.vt-arv').textContent = x ? x.arv + ' ' + SONAD[k][x.arv === 1 ? 0 : 1] : '—';
      nupp.querySelector('.vt-summa').textContent = x ? fEur(x.summa) : '—';
    });
    // Juba üle tähtaja ostuarved ei ole "järgmised 7 päeva", aga ei tohi märkamata jääda
    var yle = ok ? r.ryhmad.ost_yle : null, n = el('vt-ost_yle');
    n.style.display = yle && yle.arv ? '' : 'none';
    if (yle && yle.arv) n.textContent = '+ ' + yle.arv + ' ' + SONAD.ost[yle.arv === 1 ? 0 : 1] + ' juba üle tähtaja · ' + fEur(yle.summa);
  };

  document.addEventListener('click', function (e) {
    var n = e.target.closest ? e.target.closest('[data-vt]') : null;
    if (n && !n.disabled) avAvaTahelepanu(n.dataset.vt);
  });
  vtLaadi();
})();
