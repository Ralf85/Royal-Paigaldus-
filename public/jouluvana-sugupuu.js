// public/jouluvana-sugupuu.js — Salajase jõuluvana sugupuu (SVG), kasutavad nii lingileht kui admin.
//
// Puu kirjeldus (jv_loosid.sugupuu):
//   { pered:   [{ vasak:'Raigo', parem:'Liisi', lapsed:['Regon','Lucas'] }, ...],   // ülevalt alla
//     vanemad: [{ nimi:'Ulvi', lapsed:['Raigo','Raido'] }],                            // puu kohal vasakul
//     vasakud_oed_vennad: ['Raigo','Raido','Liisu'],                                   // kriipsjoon vasakul
//     paremad_oed_vennad: ['Ralf','Riho'],                                             // kriipsjoon paremal
//     muud: [{ nimi:'Jan', silt:'naaber' }] }
// Kasutus: joonistaSugupuu(element, puu, { andja:'Gren', saaja:'Lucas' })
(function () {
  var NS = 'http://www.w3.org/2000/svg';
  var W = 340, LX = 28, BW = 112, HX = 170, RX = 200, RIDA = 84, ALGUS = 52, KH = 24;
  function el(nimi, attr, tekst) {
    var e = document.createElementNS(NS, nimi);
    for (var k in attr) e.setAttribute(k, attr[k]);
    if (tekst != null) e.textContent = tekst;
    return e;
  }
  function laius(t, suurus) { return Math.round(String(t).length * suurus * 0.58) + 18; }

  window.joonistaSugupuu = function (konteiner, puu, valik) {
    valik = valik || {};
    konteiner.innerHTML = '';
    if (!puu || !puu.pered || !puu.pered.length) return;
    var pered = puu.pered, muud = puu.muud || [], vanemad = puu.vanemad || [];
    var H = ALGUS + pered.length * RIDA + (muud.length ? 34 : 0) + 6;
    var svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', role: 'img', 'aria-label': 'Sugupuu', style: 'display:block;max-width:' + W + 'px;margin:0 auto;font-family:-apple-system,Segoe UI,Roboto,sans-serif' });
    var defs = el('defs', {});
    var m = el('marker', { id: 'jvNool', viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' });
    m.appendChild(el('path', { d: 'M0,0 L10,5 L0,10 z', fill: '#E2434F' }));
    defs.appendChild(m); svg.appendChild(defs);
    var jooned = el('g', {}), kastid = el('g', {}), noolekiht = el('g', {});
    svg.appendChild(jooned); svg.appendChild(noolekiht); svg.appendChild(kastid);   // nool kastide taga, nimed jäävad loetavaks
    konteiner.appendChild(svg);   // enne noolt, et joone pikkust saaks mõõta
    var koht = {};   // nimi -> {x, y, w, h} kasti keskpunkt

    function kast(nimi, cx, cy, w, h, liik) {
      var andja = nimi === valik.andja, saaja = nimi === valik.saaja;
      var taust = saaja ? '#F2C46D' : andja ? '#FFF1CF' : liik === 'laps' ? '#FFFFFF' : '#F6EEE3';
      var piir = saaja || andja ? '#C8902E' : '#E3D6C4';
      kastid.appendChild(el('rect', { x: cx - w / 2, y: cy - h / 2, width: w, height: h, rx: h / 2, fill: taust, stroke: piir, 'stroke-width': saaja || andja ? 2 : 1 }));
      kastid.appendChild(el('text', { x: cx, y: cy + 4.5, 'text-anchor': 'middle', 'font-size': liik === 'laps' ? 12 : 12.5, 'font-weight': saaja || andja ? 800 : liik === 'laps' ? 600 : 500, fill: '#3A1A12' }, nimi));
      koht[nimi] = { x: cx, y: cy, w: w, h: h };
    }
    function joon(d, kriips, varv) { jooned.appendChild(el('path', { d: d, fill: 'none', stroke: varv || '#C9B49A', 'stroke-width': 1.4, 'stroke-dasharray': kriips ? '4 3' : '' })); }

    // Pered
    var rida = {};
    pered.forEach(function (p, i) {
      var y = ALGUS + i * RIDA + 13;
      if (p.vasak) { kast(p.vasak, LX + BW / 2, y, BW, 26, 'vanem'); rida[p.vasak] = { y: y, pool: 'v' }; }
      if (p.parem) { kast(p.parem, RX + BW / 2, y, BW, 26, 'vanem'); rida[p.parem] = { y: y, pool: 'p' }; }
      if (p.vasak && p.parem) kastid.appendChild(el('text', { x: HX, y: y + 5, 'text-anchor': 'middle', 'font-size': 14, fill: '#C2413A' }, '♥'));
      var lapsed = p.lapsed || [];
      if (!lapsed.length) return;
      var ky = y + 42, laiused = lapsed.map(function (n) { return laius(n, 12); }), vahe = 6;
      var kokku = laiused.reduce(function (a, b) { return a + b; }, 0) + vahe * (lapsed.length - 1);
      var x = Math.max(4, Math.min(W - 4 - kokku, HX - kokku / 2)), keskmed = [];
      lapsed.forEach(function (n, j) { var cx = x + laiused[j] / 2; keskmed.push(cx); kast(n, cx, ky, laiused[j], KH, 'laps'); x += laiused[j] + vahe; });
      var ty = y + 22;
      joon('M' + HX + ',' + (y + 9) + ' V' + ty);
      if (keskmed.length > 1) joon('M' + keskmed[0] + ',' + ty + ' H' + keskmed[keskmed.length - 1]);
      keskmed.forEach(function (cx) { joon('M' + (keskmed.length > 1 ? cx : HX) + ',' + ty + ' V' + (ky - KH / 2)); });
    });

    // Vanavanemad (puu kohal vasakul) — täisjoon nende lasteni
    vanemad.forEach(function (v, i) {
      var cx = 44 + i * 82, cy = 16;
      kast(v.nimi, cx, cy, 76, 24, 'vanem');
      var read = (v.lapsed || []).map(function (n) { return rida[n]; }).filter(Boolean);
      if (!read.length) return;
      var jx = 16 + i * 6, alla = Math.max.apply(null, read.map(function (r) { return r.y; })) - 4;
      joon('M' + (cx - 20) + ',' + (cy + 12) + ' V' + (cy + 18) + ' H' + jx + ' V' + alla);
      read.forEach(function (r) { joon('M' + jx + ',' + (r.y - 4) + ' H' + LX); });
    });
    // Õed-vennad: kriipsjoon vasakul ja paremal servas
    function oedVennad(nimed, x, kuhu) {
      var read = (nimed || []).map(function (n) { return rida[n]; }).filter(Boolean);
      if (read.length < 2) return;
      var ys = read.map(function (r) { return r.y + 4; });
      joon('M' + x + ',' + Math.min.apply(null, ys) + ' V' + Math.max.apply(null, ys), true, '#C8A347');
      ys.forEach(function (y) { joon('M' + x + ',' + y + ' H' + kuhu, true, '#C8A347'); });
    }
    oedVennad(puu.vasakud_oed_vennad, 8, LX);
    oedVennad(puu.paremad_oed_vennad, W - 6, RX + BW);

    // Muud (nt naaber)
    muud.forEach(function (o, i) {
      var y = ALGUS + pered.length * RIDA + 12, w = laius(o.nimi, 12.5);
      var cx = 4 + w / 2 + i * (w + 90);
      kast(o.nimi, cx, y, w, 24, 'vanem');
      if (o.silt) kastid.appendChild(el('text', { x: cx + w / 2 + 6, y: y + 4, 'font-size': 11, fill: '#9A8572' }, o.silt));
    });

    // Nool andjalt saajale
    var a = koht[valik.andja], s = koht[valik.saaja];
    if (a && s) {
      var x1 = a.x + a.w / 2, y1 = a.y, x2 = s.x + s.w / 2 + 2, y2 = s.y;
      var cx = Math.min(W - 4, Math.max(x1, x2) + 70);
      var nool = el('path', { d: 'M' + x1 + ',' + y1 + ' C' + cx + ',' + y1 + ' ' + cx + ',' + y2 + ' ' + x2 + ',' + y2,
        fill: 'none', stroke: '#E2434F', 'stroke-width': 2.6, 'stroke-linecap': 'round', 'marker-end': 'url(#jvNool)' });
      noolekiht.appendChild(nool);
      try {
        var p = nool.getTotalLength ? nool.getTotalLength() : 0;
        if (p && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
          nool.style.strokeDasharray = p; nool.style.strokeDashoffset = p;
          nool.style.transition = 'stroke-dashoffset 1.3s ease-in-out .5s';
          requestAnimationFrame(function () { requestAnimationFrame(function () { nool.style.strokeDashoffset = 0; }); });
        }
      } catch (e) {}
    }
    var legend = document.createElement('div');
    legend.style.cssText = 'font-size:11px;color:#9A8572;margin-top:6px;display:flex;gap:12px;justify-content:center;flex-wrap:wrap';
    legend.innerHTML = '<span>— vanemad ja lapsed</span><span style="color:#B08A2E">┄ õed-vennad</span>' + (a && s ? '<span style="color:#E2434F">➜ kellele pakk</span>' : '');
    konteiner.appendChild(legend);
  };
})();
