// PASUN — vali staadionipasun, kui vooru aeg saab otsa (Padel Americano suur ekraan + admin/mängija leht).
// Heli tehakse brauseris (Web Audio), helifaili pole vaja.
// NB! Brauser lubab heli alles pärast seda, kui lehel on korra klikitud/puudutatud — seepärast
// "avatakse" heli esimese kliki peale automaatselt (pasun.ava()).
//   pasun.mangi()          — mängi pasunat (kaks lühikest + üks pikk toit)
//   pasun.proovi()         — lühike proovitoit
//   pasun.lubatud()        — kas brauser juba lubab heli
//   pasun.vaigistatud()    — kas selles seadmes on pasun välja lülitatud (meeles localStorage'is)
//   pasun.seaVaigistus(b)
(function () {
  var ctx = null;
  var VOTI = 'padelPasunVaikne';

  function ava() {
    try {
      if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
      // iOS: mängi vaikne heli, et helikanal päriselt avaneks
      var b = ctx.createBuffer(1, 1, 22050), s = ctx.createBufferSource();
      s.buffer = b; s.connect(ctx.destination); s.start(0);
    } catch (e) {}
  }
  ['pointerdown', 'touchend', 'keydown', 'click'].forEach(function (ev) {
    document.addEventListener(ev, ava, { capture: true, passive: true });
  });

  // Moonutus — annab pasunale "räme" kõla
  function moonutus(kogus) {
    var n = 2048, k = new Float32Array(n);
    for (var i = 0; i < n; i++) { var x = i * 2 / n - 1; k[i] = (3 + kogus) * x * 20 * (Math.PI / 180) / (Math.PI + kogus * Math.abs(x)); }
    return k;
  }

  // Üks toit: mitu saehammas-ostsillaatorit (pasuna akord), moonutus, filter, ümbrikkõver
  function toit(algus, kestus, valjus) {
    var siht = ctx.createGain();
    siht.gain.setValueAtTime(0.0001, algus);
    siht.gain.exponentialRampToValueAtTime(valjus, algus + 0.03);
    siht.gain.setValueAtTime(valjus, algus + kestus - 0.08);
    siht.gain.exponentialRampToValueAtTime(0.0001, algus + kestus);

    var ws = ctx.createWaveShaper(); ws.curve = moonutus(60); ws.oversample = '4x';
    var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200; lp.Q.value = 0.8;
    var komp = ctx.createDynamicsCompressor();
    komp.threshold.value = -18; komp.knee.value = 6; komp.ratio.value = 8; komp.attack.value = 0.003; komp.release.value = 0.1;

    ws.connect(lp); lp.connect(siht); siht.connect(komp); komp.connect(ctx.destination);

    [[233, 0.5], [235.5, 0.5], [349, 0.35], [466, 0.25]].forEach(function (s) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(s[0] * 0.94, algus);               // väike "sisse liug" nagu päris pasunal
      o.frequency.exponentialRampToValueAtTime(s[0], algus + 0.06);
      g.gain.value = s[1];
      o.connect(g); g.connect(ws);
      o.start(algus); o.stop(algus + kestus + 0.05);
    });
  }

  function mangi() {
    if (vaigistatud()) return false;
    ava();
    if (!ctx || ctx.state !== 'running') return false;
    var t = ctx.currentTime + 0.05;
    toit(t, 0.45, 0.9);
    toit(t + 0.6, 0.45, 0.9);
    toit(t + 1.2, 1.6, 1.0);
    try { if (navigator.vibrate) navigator.vibrate([450, 150, 450, 150, 1600]); } catch (e) {}
    return true;
  }
  function proovi() {
    ava();
    if (!ctx) return;
    var t = ctx.currentTime + 0.05;
    toit(t, 0.35, 0.8);
  }
  function lubatud() { return !!ctx && ctx.state === 'running'; }
  function vaigistatud() { try { return localStorage.getItem(VOTI) === '1'; } catch (e) { return false; } }
  function seaVaigistus(b) { try { if (b) localStorage.setItem(VOTI, '1'); else localStorage.removeItem(VOTI); } catch (e) {} }
  // Esimene kord selles seadmes: kas vaikimisi vaikne? (mängijate telefonid — et 10 telefoni korraga ei tuututaks)
  function vaikimisiVaikne() { try { if (localStorage.getItem(VOTI) === null) localStorage.setItem(VOTI, '1'); } catch (e) {} }

  window.pasun = { ava: ava, mangi: mangi, proovi: proovi, lubatud: lubatud, vaigistatud: vaigistatud, seaVaigistus: seaVaigistus, vaikimisiVaikne: vaikimisiVaikne };
})();
