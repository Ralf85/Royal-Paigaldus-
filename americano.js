// AMERICANO — padeli turniiri paaride generaator.
// Reeglid:
//   1) Sama paariline ei kordu kunagi (kui vähegi võimalik) — iga mäng uus paariline.
//   2) Kuna paariline ei kordu, ei kordu ka vastaspaar. Lisaks püüame hoida, et samad
//      inimesed ei satuks liiga tihti üksteise vastu.
//   3) Kui mängijaid on rohkem kui väljakutel kohti (4 × väljakud) või arv ei jagu neljaga,
//      siis osa puhkab — puhkamine jagatakse võrdselt ja keegi ei puhka kaks vooru järjest,
//      kui seda saab vältida.
// Mängija = number (padel_americano_mangijad.id).

function voti(a, b) { return a < b ? a + '-' + b : b + '-' + a; }
function sega(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

function tyhiAjalugu(ids) {
  const h = { partner: new Map(), vastane: new Map(), puhkas: new Map(), viimatiPuhkas: new Set() };
  ids.forEach(i => h.puhkas.set(i, 0));
  return h;
}
function kloon(h) {
  return {
    partner: new Map(h.partner), vastane: new Map(h.vastane),
    puhkas: new Map(h.puhkas), viimatiPuhkas: new Set(h.viimatiPuhkas)
  };
}
function lisa(map, k) { map.set(k, (map.get(k) || 0) + 1); }

// voor = [{ a1, a2, b1, b2 }, ...] — lisab vooru ajalukku
function lisaVoorAjalukku(h, ids, voor) {
  const mangisid = new Set();
  voor.forEach(m => {
    lisa(h.partner, voti(m.a1, m.a2));
    lisa(h.partner, voti(m.b1, m.b2));
    [m.a1, m.a2].forEach(a => [m.b1, m.b2].forEach(b => lisa(h.vastane, voti(a, b))));
    [m.a1, m.a2, m.b1, m.b2].forEach(x => mangisid.add(x));
  });
  h.viimatiPuhkas = new Set();
  ids.forEach(i => {
    if (!mangisid.has(i)) { h.puhkas.set(i, (h.puhkas.get(i) || 0) + 1); h.viimatiPuhkas.add(i); }
  });
}

// Olemasolevatest mängudest (andmebaasi read: voor, a1, a2, b1, b2) ajalugu
function ajaluguMangudest(ids, mangud) {
  const h = tyhiAjalugu(ids);
  const voorud = new Map();
  mangud.forEach(m => {
    if (!voorud.has(m.voor)) voorud.set(m.voor, []);
    voorud.get(m.voor).push(m);
  });
  [...voorud.keys()].sort((a, b) => a - b).forEach(v => lisaVoorAjalukku(h, ids, voorud.get(v)));
  return h;
}

function vastaseHind(h, p, q) {
  let s = 0;
  for (const a of p) for (const b of q) { const c = h.vastane.get(voti(a, b)) || 0; s += c * c * 10 + c * 5; }
  return s;
}

// Üks voor. Tagastab { mangud: [{valjak,a1,a2,b1,b2}], hind, korduvaidPaarilisi }
function genereeriVoor(ids, valjakud, h, katseid) {
  katseid = katseid || 300;
  const n = ids.length;
  const mangib = Math.min(valjakud * 4, Math.floor(n / 4) * 4);
  const puhkajaid = n - mangib;

  // Puhkajad: kõige vähem puhanud ees; võrdsete puhul need, kes eelmises voorus EI puhanud.
  const jarjestus = sega(ids.slice()).sort((a, b) =>
    ((h.puhkas.get(a) || 0) - (h.puhkas.get(b) || 0)) ||
    ((h.viimatiPuhkas.has(a) ? 1 : 0) - (h.viimatiPuhkas.has(b) ? 1 : 0)));
  const puhkavad = new Set(jarjestus.slice(0, puhkajaid));
  const mangijad = ids.filter(i => !puhkavad.has(i));

  let parim = null;
  for (let t = 0; t < katseid; t++) {
    // 1) paarid
    const s = sega(mangijad.slice());
    const vaba = new Set(s);
    const paarid = [];
    let kordusi = 0;
    for (const p of s) {
      if (!vaba.has(p)) continue;
      vaba.delete(p);
      let q = null, qh = Infinity;
      for (const k of vaba) {
        const c = (h.partner.get(voti(p, k)) || 0) * 1000 + Math.random();
        if (c < qh) { qh = c; q = k; }
      }
      vaba.delete(q);
      if (h.partner.get(voti(p, q))) kordusi++;
      paarid.push([p, q]);
    }
    // 2) paarid omavahel mängudeks
    sega(paarid);
    const jaanud = paarid.slice();
    const mangud = [];
    let vHind = 0;
    while (jaanud.length) {
      const p = jaanud.shift();
      let bi = -1, bh = Infinity;
      for (let i = 0; i < jaanud.length; i++) {
        const c = vastaseHind(h, p, jaanud[i]) + Math.random();
        if (c < bh) { bh = c; bi = i; }
      }
      const q = jaanud.splice(bi, 1)[0];
      vHind += Math.floor(bh);
      mangud.push({ a1: p[0], a2: p[1], b1: q[0], b2: q[1] });
    }
    const hind = kordusi * 100000 + vHind;
    if (!parim || hind < parim.hind) parim = { mangud, hind, korduvaidPaarilisi: kordusi };
    if (hind === 0) break;
  }
  parim.mangud.forEach((m, i) => { m.valjak = i + 1; });
  parim.puhkavad = [...puhkavad];
  return parim;
}

// Kogu turniiri ajakava. Proovib mitu korda (ajapiiranguga) ja valib parima.
// algAjalugu (valikuline): juba mängitud voorude ajalugu — siis jätkatakse sealt (nt pärast
// mängija vahetust genereeritakse ainult ülejäänud voorud, arvestades, kes on juba koos mänginud).
// Tagastab { voorud: [[{valjak,a1,a2,b1,b2}]], korduvaidPaarilisi }
function genereeriAjakava(ids, valjakud, voore, ajaPiirMs, algAjalugu) {
  ajaPiirMs = ajaPiirMs || 1500;
  const algus = Date.now();
  let parim = null;
  let katse = 0;
  while (katse < 3 || Date.now() - algus < ajaPiirMs) {
    katse++;
    const h = algAjalugu ? kloon(algAjalugu) : tyhiAjalugu(ids);
    ids.forEach(i => { if (!h.puhkas.has(i)) h.puhkas.set(i, 0); });
    const voorud = [];
    let hind = 0, kordusi = 0;
    for (let v = 0; v < voore; v++) {
      const r = genereeriVoor(ids, valjakud, h, 120);
      voorud.push(r.mangud);
      hind += r.hind; kordusi += r.korduvaidPaarilisi;
      lisaVoorAjalukku(h, ids, r.mangud);
      if (parim && hind >= parim.hind) break; // juba halvem kui parim — pole mõtet jätkata
    }
    if (voorud.length === voore && (!parim || hind < parim.hind)) parim = { voorud, hind, korduvaidPaarilisi: kordusi };
    if (katse > 2000) break;
  }
  return parim;
}

// Mitu vooru saab mängida nii, et paariline kunagi ei kordu (ligikaudne ülempiir).
function maxVooreIlmaKorduseta(n, valjakud) {
  const mangib = Math.min(valjakud * 4, Math.floor(n / 4) * 4);
  if (mangib < 4) return 0;
  // Iga mängija saab n-1 erinevat paarilist; voorus mängib mangib/n osa mängijatest.
  return Math.floor((n - 1) * n / mangib);
}

// ── MEXICANO ─────────────────────────────────────────────────────────────
// Iga mängija punktid: oma paari punktid + puhatud voorude keskmised (puhkused: [{mangija_id, punktid}]).
// Tagastab id-d pingerea järjekorras (punktid → vahe → võidud → algne järjekord).
function pingereaJarjestus(ids, mangud, puhkused) {
  const tab = new Map(ids.map((id, i) => [id, { p: 0, vahe: 0, v: 0, i }]));
  mangud.forEach(g => {
    if (g.skoor_a == null || g.skoor_b == null) return;
    [[g.a1, g.a2, g.skoor_a - g.skoor_b, g.skoor_a], [g.b1, g.b2, g.skoor_b - g.skoor_a, g.skoor_b]].forEach(([x, y, vahe, p]) =>
      [x, y].forEach(id => { const r = tab.get(id); if (r) { r.p += p; r.vahe += vahe; if (vahe > 0) r.v++; } }));
  });
  (puhkused || []).forEach(x => { const r = tab.get(x.mangija_id); if (r && x.punktid != null) r.p += x.punktid; });
  return ids.slice().sort((a, b) => {
    const x = tab.get(a), y = tab.get(b);
    return (y.p - x.p) || (y.vahe - x.vahe) || (y.v - x.v) || (x.i - y.i);
  });
}
// Mexicano voor: pingerea 1.–4. koht väljakule 1, 5.–8. väljakule 2 jne; väljakul 1+4 vs 2+3.
// Puhkajad valitakse nagu Americanos (kõige vähem puhanud, mitte kaks vooru järjest).
function mexicanoVoor(jarjestus, valjakud, h) {
  const mangib = Math.min(valjakud * 4, Math.floor(jarjestus.length / 4) * 4);
  const puhkavad = new Set(sega(jarjestus.slice()).sort((a, b) =>
    ((h.puhkas.get(a) || 0) - (h.puhkas.get(b) || 0)) ||
    ((h.viimatiPuhkas.has(a) ? 1 : 0) - (h.viimatiPuhkas.has(b) ? 1 : 0))).slice(0, jarjestus.length - mangib));
  const r = jarjestus.filter(id => !puhkavad.has(id));
  const mangud = [];
  for (let i = 0; i < r.length; i += 4) mangud.push({ valjak: i / 4 + 1, a1: r[i], a2: r[i + 3], b1: r[i + 1], b2: r[i + 2] });
  return { mangud, puhkavad: [...puhkavad] };
}

module.exports = { pingereaJarjestus, mexicanoVoor, genereeriVoor, genereeriAjakava, ajaluguMangudest, maxVooreIlmaKorduseta, voti };
