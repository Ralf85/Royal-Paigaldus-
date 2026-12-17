// kulujagaja-arvutus.js — KULUJAGAJA arvutused. Sama fail töötab serveris (require) ja brauseris (<script>).
//
//  * Kõik summad on TÄISARVULISED SENDID (1234 = 12,34 €). Ujukomaga raha ei arvutata.
//  * Jääksendid jagatakse deterministlikult: suurim murdosa enne, võrdsete korral stabiilne järjestus
//    (selles järjekorras, nagu osalised sisse anti). 10 € / 3 = 3,34 + 3,33 + 3,33.
//  * Lõpliku jaotuse arvutab ALATI server. Brauser kasutab sama faili ainult eelvaate näitamiseks.
(function (juur, tehas) {
  if (typeof module === 'object' && module.exports) module.exports = tehas();
  else juur.KJ = tehas();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // "12,5" / "12.50" / "1 234,56 €" -> 1250 / 1250 / 123456. Vigane või üle 2 komakoha -> null.
  function sentideks(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
    var s = String(v == null ? '' : v).replace(/[\s\u00a0€]/g, '');
    if (!s) return null;
    if (s.indexOf(',') >= 0 && s.indexOf('.') >= 0) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else s = s.replace(',', '.');
    if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
    var neg = s[0] === '-';
    if (neg) s = s.slice(1);
    var o = s.split('.');
    var sendid = parseInt(o[0], 10) * 100 + (o[1] ? parseInt((o[1] + '0').slice(0, 2), 10) : 0);
    return neg ? -sendid : sendid;
  }
  // 1234 -> "12,34"
  function eur(sendid) {
    var n = Math.round(Number(sendid) || 0), m = n < 0 ? '-' : '';
    n = Math.abs(n);
    var t = String(Math.floor(n / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
    return m + t + ',' + String(n % 100).padStart(2, '0');
  }
  // Protsent ("33,33") -> sajandikprotsendid (3333). 100% = 10000.
  function protsendiks(v) {
    var s = sentideks(v);
    return s == null || s < 0 ? null : s;
  }

  // Jagab summa kaalude järgi. kaalud = täisarvud (>= 0). Tagastab täisarvud, mille summa = kogusumma.
  // Jääk: suurim murdosa enne, võrdsete korral väiksem indeks (stabiilne järjestus).
  function jaotaKaaludega(kogusumma, kaalud) {
    var kokku = 0, i;
    for (i = 0; i < kaalud.length; i++) kokku += kaalud[i];
    if (!(kokku > 0)) throw new Error('Kaalude summa peab olema suurem kui null');
    var osad = [], jaagid = [], jaotatud = 0;
    for (i = 0; i < kaalud.length; i++) {
      var lugeja = kogusumma * kaalud[i];        // täisarv, kogusumma ja kaalud on täisarvud
      var p = Math.floor(lugeja / kokku);
      osad.push(p);
      jaagid.push({ i: i, jaak: lugeja - p * kokku });
      jaotatud += p;
    }
    var yle = kogusumma - jaotatud;
    jaagid.sort(function (a, b) { return b.jaak - a.jaak || a.i - b.i; });
    for (i = 0; i < yle; i++) osad[jaagid[i].i] += 1;
    return osad;
  }
  function jaotaVordselt(kogusumma, n) {
    var k = [];
    for (var i = 0; i < n; i++) k.push(1);
    return jaotaKaaludega(kogusumma, k);
  }

  // ── Kulu jaotus ──────────────────────────────────────────────────────────
  // kulu: { summa (sendid), viis, osalised: [...] }
  //   viis 'koik_rahakotid' | 'rahakotid'  -> osalised: [{ rahakott_id }]              (võrdselt)
  //   viis 'inimesed'                       -> osalised: [{ inimene_id, rahakott_id }]  (võrdselt inimeste vahel)
  //   viis 'protsendid'                     -> osalised: [{ rahakott_id, inimene_id?, protsent }] (sajandikprotsent, kokku 10000)
  //   viis 'summad'                         -> osalised: [{ rahakott_id, inimene_id?, summa }]    (sendid, kokku = kulu summa)
  // Tagastab { ok:true, osad:[{ rahakott_id, inimene_id|null, summa }], rahakotid:{ id: summa } } või { ok:false, viga }.
  function arvutaJaotus(kulu) {
    var summa = kulu.summa, viis = kulu.viis, os = kulu.osalised || [];
    if (!Number.isInteger(summa) || summa <= 0) return { ok: false, viga: 'Summa peab olema suurem kui 0' };
    if (summa > 100000000) return { ok: false, viga: 'Summa on liiga suur' };
    if (!os.length) return { ok: false, viga: 'Vali vähemalt üks, kelle vahel jagada' };
    var osad = [], i, n;
    var votmed = {};
    for (i = 0; i < os.length; i++) {
      var v = viis === 'inimesed' ? 'i' + os[i].inimene_id : (os[i].inimene_id ? 'i' + os[i].inimene_id : 'r' + os[i].rahakott_id);
      if (votmed[v]) return { ok: false, viga: 'Sama osaline on valitud kaks korda' };
      votmed[v] = 1;
      if (!os[i].rahakott_id) return { ok: false, viga: 'Osalisel puudub rahakott' };
    }
    if (viis === 'koik_rahakotid' || viis === 'rahakotid' || viis === 'inimesed') {
      var v1 = jaotaVordselt(summa, os.length);
      for (i = 0; i < os.length; i++) osad.push({ rahakott_id: os[i].rahakott_id, inimene_id: viis === 'inimesed' ? os[i].inimene_id : null, summa: v1[i] });
    } else if (viis === 'protsendid') {
      var kaalud = [], kp = 0;
      for (i = 0; i < os.length; i++) {
        n = os[i].protsent;
        if (!Number.isInteger(n) || n < 0) return { ok: false, viga: 'Protsent peab olema number' };
        kaalud.push(n); kp += n;
      }
      if (kp !== 10000) return { ok: false, viga: 'Protsendid peavad kokku andma 100% (praegu ' + eur(kp) + '%)' };
      var v2 = jaotaKaaludega(summa, kaalud);
      for (i = 0; i < os.length; i++) osad.push({ rahakott_id: os[i].rahakott_id, inimene_id: os[i].inimene_id || null, summa: v2[i] });
    } else if (viis === 'summad') {
      var ks = 0;
      for (i = 0; i < os.length; i++) {
        n = os[i].summa;
        if (!Number.isInteger(n) || n < 0) return { ok: false, viga: 'Osa summa peab olema number' };
        ks += n;
        osad.push({ rahakott_id: os[i].rahakott_id, inimene_id: os[i].inimene_id || null, summa: n });
      }
      if (ks !== summa) return { ok: false, viga: 'Osad annavad kokku ' + eur(ks) + ' €, kulu on ' + eur(summa) + ' € (vahe ' + eur(summa - ks) + ' €)' };
    } else {
      return { ok: false, viga: 'Tundmatu jagamise viis' };
    }
    var rk = {};
    for (i = 0; i < osad.length; i++) rk[osad[i].rahakott_id] = (rk[osad[i].rahakott_id] || 0) + osad[i].summa;
    return { ok: true, osad: osad, rahakotid: rk };
  }

  // ── Saldod ──────────────────────────────────────────────────────────────
  // rahakotid: [{ id }], kulud: [{ summa, maksja_rahakott_id, osad:[{ rahakott_id, summa }] }] (tühistatud välja jäetud),
  // maksed: [{ kellelt, kellele, summa }] (ainult KINNITATUD ülekanded).
  // saldo > 0 = saab tagasi, < 0 = maksab. Kõigi saldode summa on alati 0.
  function saldod(rahakotid, kulud, maksed) {
    var s = {}, i, j;
    for (i = 0; i < rahakotid.length; i++) s[rahakotid[i].id] = { makstud: 0, osa: 0, saadetud: 0, saadud: 0, saldo: 0 };
    var x = function (id) { if (!s[id]) s[id] = { makstud: 0, osa: 0, saadetud: 0, saadud: 0, saldo: 0 }; return s[id]; };
    for (i = 0; i < kulud.length; i++) {
      x(kulud[i].maksja_rahakott_id).makstud += kulud[i].summa;
      for (j = 0; j < kulud[i].osad.length; j++) x(kulud[i].osad[j].rahakott_id).osa += kulud[i].osad[j].summa;
    }
    for (i = 0; i < (maksed || []).length; i++) {
      x(maksed[i].kellelt).saadetud += maksed[i].summa;
      x(maksed[i].kellele).saadud += maksed[i].summa;
    }
    var kontroll = 0;
    Object.keys(s).forEach(function (id) {
      var r = s[id];
      r.kulusaldo = r.makstud - r.osa;                       // enne ülekandeid
      r.saldo = r.kulusaldo + r.saadetud - r.saadud;         // pärast kinnitatud ülekandeid
      kontroll += r.saldo;
    });
    if (kontroll !== 0) throw new Error('Saldode summa ei ole null (' + kontroll + ')');
    return s;
  }

  // ── Makseplaan ───────────────────────────────────────────────────────────
  // Lihtne deterministlik plaan: iga rahakoti netosaldo (vastassuunalised võlad on juba tasaarveldatud),
  // seejärel suurim maksja maksab suurimale saajale, kuni kõik on null. Ülekandeid on alati kõige rohkem
  // (osalejate arv - 1); see EI OLE garanteeritult matemaatiliselt vähim võimalik ülekannete arv.
  // jarjekord: rahakottide id-d stabiilses järjestuses (võrdsete summade korral eelistatakse varasemat).
  function makseplaan(saldoMap, jarjekord) {
    var koht = {};
    jarjekord.forEach(function (id, i) { koht[id] = i; });
    var jrk = function (id) { return koht[id] == null ? 1e9 + Number(id) : koht[id]; };
    var maksjad = [], saajad = [];
    Object.keys(saldoMap).forEach(function (id) {
      var v = saldoMap[id].saldo != null ? saldoMap[id].saldo : saldoMap[id];
      if (v < 0) maksjad.push({ id: Number(id), v: -v });
      else if (v > 0) saajad.push({ id: Number(id), v: v });
    });
    var sorteeri = function (a, b) { return b.v - a.v || jrk(a.id) - jrk(b.id); };
    var read = [];
    while (maksjad.length && saajad.length) {
      maksjad.sort(sorteeri); saajad.sort(sorteeri);
      var m = maksjad[0], s = saajad[0], summa = Math.min(m.v, s.v);
      read.push({ kellelt: m.id, kellele: s.id, summa: summa });
      m.v -= summa; s.v -= summa;
      if (!m.v) maksjad.shift();
      if (!s.v) saajad.shift();
    }
    return read;
  }

  // ── Kategooriad ─────────────────────────────────────────────────────────
  // Kui kasutaja kategooriat ei vali, arvatakse see nimetuse/kaupmehe järgi (märksõnad, ilma AI-ta).
  var KATEGOORIAD = [
    { id: 'toit', nimi: 'Toit', ik: '🍖', poed: ['rimi', 'selver', 'prisma', 'maxima', 'coop', 'lidl', 'konsum', 'grossi', 'toidupood', 'pood'], sonad: ['toit', 'liha', 'kala', 'heering', 'kasuka', 'räim', 'raim', 'kilu', 'rosolje', 'sült', 'sult', 'praad', 'seapraad', 'kapsa', 'moos', 'hoidis', 'seened', 'kurgid', 'hapukoor', 'sinep', 'mädarõigas', 'madaroigas', 'vaagen', 'martsipan', 'mandariin', 'võileib', 'voileib', 'pirukad', 'pirukas', 'kana', 'sink', 'vorst', 'verivorst', 'juust', 'leib', 'sai', 'kartul', 'salat', 'kapsas', 'piparkoo', 'kook', 'tort', 'magus', 'komm', 'šokolaad', 'sokolaad', 'puuvil', 'köögivil', 'koogivil', 'söök', 'sook', 'lõuna', 'louna', 'õhtusöök', 'ohtusook', 'hommikusöök', 'restoran', 'pizza', 'burger', 'grill', 'šašlõk', 'saslok', 'toidu', 'snäkk', 'snakk', 'krõps', 'krops', 'muna', 'piim', 'või ', 'jahu', 'suhkur', 'kaste', 'vürts', 'vurts', 'sushi', 'wolt'] },
    { id: 'jook', nimi: 'Jook', ik: '🍷', sonad: ['jook', 'joogid', 'vein', 'õlu', 'olu', 'alko', 'viin', 'šampus', 'sampus', 'vahuvein', 'prosecco', 'siider', 'gin', 'rumm', 'viski', 'konjak', 'liköör', 'likoor', 'mahl', 'limonaad', 'karastus', 'vesi', 'mineraalvesi', 'kohv', 'glögi', 'glogi', 'kokteil', 'jää', 'jaa ', 'jäätük', 'baar', 'pubi'] },
    { id: 'transport', nimi: 'Transport', ik: '🚗', poed: ['circle k', 'neste', 'olerex', 'alexela'], sonad: ['transport', 'kütus', 'kutus', 'bensiin', 'diisel', 'takso', 'bolt', 'uber', 'buss', 'rong', 'praam', 'parkimi', 'terminal', 'auto', 'rendiauto', 'lennu', 'lend', 'pilet tallinn', 'sõit', 'soit', 'tankla'] },
    { id: 'majutus', nimi: 'Majutus', ik: '🏠', sonad: ['majutus', 'hotell', 'hostel', 'airbnb', 'booking', 'üür', 'yyr', 'öö ', 'ööbimi', 'oobimi', 'talu', 'villa', 'maja rent', 'ruumi rent', 'saalirent'] },
    { id: 'kingid', nimi: 'Kingid', ik: '🎁', sonad: ['kink', 'kingitus', 'kingid', 'kinkekaart', 'jõuluvana', 'jouluvana', 'pakk', 'mänguasi', 'manguasi', 'lego'] },
    { id: 'tarvikud', nimi: 'Tarvikud', ik: '🕯️', poed: ['bauhof', 'k-rauta', 'ehituse abc', 'jysk', 'pepco', 'action', 'tiger', 'ikea', 'hortes', 'kodumaailm'], sonad: ['tarvik', 'küünal', 'küünla', 'kuunal', 'kuunla', 'kaunistused', 'salvrätikud', 'paber', 'kaunistus', 'ehe', 'kuusk', 'kuuse', 'jõulupuu', 'joulupuu', 'tuled', 'tulede', 'nõud', 'noud', 'ühekordne', 'uhekordne', 'salvrätik', 'salvratik', 'taldrik', 'topsid', 'pabertopsid', 'süsi', 'susi', 'grillsüsi', 'puud', 'küttepuud', 'kuttepuud', 'materjal', 'jää material'] },
    { id: 'tegevused', nimi: 'Tegevused', ik: '🎉', sonad: ['tegevus', 'pilet', 'kino', 'teater', 'kontsert', 'saun', 'spaa', 'spa ', 'mäng', 'mang', 'ilutulestik', 'rakett', 'raketid', 'bowling', 'keegel', 'kelgu', 'suusa', 'uisu', 'muuseum', 'meelelahutus', 'esineja', 'õhtujuht', 'ohtujuht', 'dj'] },
    { id: 'muu', nimi: 'Muu', ik: '📦', sonad: [] }
  ];
  function arvaKategooria(tekst) {
    var t = ' ' + String(tekst || '').toLowerCase().replace(/\s+/g, ' ') + ' ';
    var parim = null, pikkus = 0, i, j, s;
    // Ostetud asja nimi on tähtsam kui poe nimi ("Selver joogid" -> Jook), pood on ainult varuvõimalus.
    for (i = 0; i < KATEGOORIAD.length; i++) {
      for (j = 0; j < KATEGOORIAD[i].sonad.length; j++) {
        s = KATEGOORIAD[i].sonad[j];
        if (t.indexOf(s) >= 0 && s.length > pikkus) { parim = KATEGOORIAD[i].id; pikkus = s.length; }   // pikim vaste võidab
      }
    }
    for (i = 0; !parim && i < KATEGOORIAD.length; i++) {
      for (j = 0; j < (KATEGOORIAD[i].poed || []).length; j++) if (t.indexOf(KATEGOORIAD[i].poed[j]) >= 0) { parim = KATEGOORIAD[i].id; break; }
    }
    return parim || 'muu';
  }
  function kategooria(id) { for (var i = 0; i < KATEGOORIAD.length; i++) if (KATEGOORIAD[i].id === id) return KATEGOORIAD[i]; return KATEGOORIAD[KATEGOORIAD.length - 1]; }

  // ── „Kes mida toob“ nimekirja grupid ja ikoonid (ainult kuvamiseks) ──────
  var LAUA_GRUPID = [
    { id: 'soolane', nimi: 'Soolased toidud', ik: '🍖' }, { id: 'lisand', nimi: 'Salatid ja lisandid', ik: '🥗' },
    { id: 'magus', nimi: 'Magus', ik: '🍪' }, { id: 'jook', nimi: 'Joogid', ik: '🥤' },
    { id: 'tarvik', nimi: 'Tarvikud', ik: '🕯️' }, { id: 'muu', nimi: 'Muu', ik: '📦' }
  ];
  // [märksõnad, ikoon, grupp] — esimene sobiv võidab, seega täpsemad eespool
  var LAUA_ASJAD = [
    [['glögi', 'glogi', 'vein', 'šampus', 'sampus', 'vahuvein', 'prosecco'], '🍷', 'jook'], [['õlu', 'olu ', 'siider'], '🍺', 'jook'],
    [['kohv', ' tee', 'tee '], '☕', 'jook'], [['mahl', 'limonaad', 'vesi', 'lastele'], '🧃', 'jook'], [['jook', 'alko', 'viin', 'konjak', 'liköör'], '🥤', 'jook'],
    [['piparkoo', 'küpsis', 'kupsis'], '🍪', 'magus'], [['kook', 'tort', 'stritsel', 'kringel'], '🎂', 'magus'],
    [['komm', 'martsipan', 'šokolaad', 'sokolaad', 'maiustus'], '🍬', 'magus'], [['mandariin', 'apelsin', 'puuvil'], '🍊', 'magus'], [['jäätis', 'jaatis', 'kreem', 'vahukoor'], '🍨', 'magus'],
    [['kilu', 'räim', 'raim', 'lõhe', 'lohe', 'kala'], '🐟', 'soolane'],
    [['moos'], '🫙', 'lisand'], [['hoidis', 'kurk', 'seen', 'marineeri'], '🥒', 'lisand'], [['rosolje', 'salat', 'kasuka'], '🥗', 'lisand'],
    [['hapukoor', 'koor', 'piim'], '🥛', 'lisand'], [['sinep', 'mädarõigas', 'madaroigas', 'kaste', 'ketšup'], '🌶️', 'lisand'],
    [['leib', 'sai', 'kukkel'], '🍞', 'lisand'], [['või ', 'või', 'margariin'], '🧈', 'lisand'], [['juust'], '🧀', 'lisand'],
    [['kartul'], '🥔', 'soolane'], [['kapsa', 'kapsas'], '🥬', 'soolane'],
    [['verivorst', 'vorst', 'sült', 'sult', 'praad', 'liha', 'sink', 'kana', 'pardi', 'kalkun', 'vaagen'], '🍖', 'soolane'],
    [['küünal', 'küünla', 'kuunal', 'kuunla'], '🕯️', 'tarvik'], [['salvrätik', 'salvratik', 'paber'], '🧻', 'tarvik'],
    [['nõud', 'noud', 'karbid', 'taldrik', 'topsid', 'ühekordne'], '🥡', 'tarvik'], [['kaunistus', 'kuusk', 'tuled', 'ehe'], '🎄', 'tarvik']
  ];
  function lauaAsi(nimi) {
    var t = ' ' + String(nimi || '').toLowerCase() + ' ';
    for (var i = 0; i < LAUA_ASJAD.length; i++)
      for (var j = 0; j < LAUA_ASJAD[i][0].length; j++)
        if (t.indexOf(LAUA_ASJAD[i][0][j]) >= 0) return { ik: LAUA_ASJAD[i][1], grupp: LAUA_ASJAD[i][2] };
    var k = arvaKategooria(nimi);
    var g = k === 'toit' ? 'soolane' : k === 'jook' ? 'jook' : k === 'tarvikud' ? 'tarvik' : 'muu';
    for (var x = 0; x < LAUA_GRUPID.length; x++) if (LAUA_GRUPID[x].id === g) return { ik: LAUA_GRUPID[x].ik, grupp: g };
    return { ik: '📦', grupp: 'muu' };
  }

  return { LAUA_GRUPID: LAUA_GRUPID, lauaAsi: lauaAsi, KATEGOORIAD: KATEGOORIAD, arvaKategooria: arvaKategooria, kategooria: kategooria, sentideks: sentideks, eur: eur, protsendiks: protsendiks, jaotaKaaludega: jaotaKaaludega, jaotaVordselt: jaotaVordselt,
    arvutaJaotus: arvutaJaotus, saldod: saldod, makseplaan: makseplaan };
});
