// pere-loogika.js — „MIS MEIL PUUDU ON?“ mooduli ühine loogika (sama fail töötab brauseris ja serveris).
//
//  * Kauba rea lugemine („piim 2 l“ -> nimi + kogus + ühik), mitme rea kleepimine, kategooriad.
//  * Koduvaru olek: „Olemas“ / „Kontrolli“ / „Otsas“ (kontrollivahemik muudab „Olemas“ -> „Kontrolli“,
//    mitte kunagi „Otsas“).
//  * Pere maitsed: ranged välistused („Ei tohi süüa“), „Ei meeldi“ kohandused, roa kordamise sagedus.
//  * Õhtusöögi soovitused: kuni 3 rooga (pere lemmik / enamik asju kodus / vahelduseks).
// Testid: node test/pere-loogika.test.js
(function (juur, tehas) {
  if (typeof module === 'object' && module.exports) module.exports = tehas();
  else juur.PERE = tehas();
})(typeof self !== 'undefined' ? self : this, function () {

  // ── Üldabi ──────────────────────────────────────────────────────────────
  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().replace(/[“”„"«»]/g, '').replace(/\s+/g, ' ').trim();
  }
  function arvuks(s) {
    if (s == null || s === '') return null;
    var n = parseFloat(String(s).replace(',', '.'));
    return isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : null;
  }
  function koguseTekst(kogus, yhik) {
    if (kogus == null || kogus === '') return yhik ? String(yhik) : '';
    var k = String(Math.round(Number(kogus) * 1000) / 1000).replace('.', ',');
    return k + (yhik ? ' ' + yhik : '');
  }
  // 'YYYY-MM-DD' -> päevade arv alates 1970 (ajavöönd ei sega, kuna arvutame UTC-s)
  function paev(kp) {
    var o = String(kp || '').slice(0, 10).split('-');
    if (o.length !== 3) return NaN;
    return Math.floor(Date.UTC(+o[0], +o[1] - 1, +o[2]) / 86400000);
  }
  function kpLisa(kp, paevi) {
    var d = new Date((paev(kp) + paevi) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  function kpEesti(kp) {
    var o = String(kp || '').slice(0, 10).split('-');
    return o.length === 3 ? o[2] + '.' + o[1] + '.' : '';
  }

  // ── Kauba rida ──────────────────────────────────────────────────────────
  var YHIKUD = {
    l: 'l', liiter: 'l', liitrit: 'l', ml: 'ml', dl: 'dl', cl: 'cl',
    kg: 'kg', kilo: 'kg', g: 'g', gr: 'g', grammi: 'g',
    tk: 'tk', tükk: 'tk', tükki: 'tk', pk: 'pk', pakk: 'pk', pakki: 'pk',
    purk: 'purk', purki: 'purk', prk: 'purk', pudel: 'pudel', pudelit: 'pudel', pdl: 'pudel',
    karp: 'karp', karpi: 'karp', kimp: 'kimp', rull: 'rull', rulli: 'rull', viil: 'viil', viilu: 'viil',
    kott: 'kott', kotti: 'kott', x: 'tk', tl: 'tl', spl: 'spl', sl: 'spl', küünt: 'küünt', küüs: 'küünt', 'näputäis': 'näputäis', dkg: 'dkg'
  };
  var NUMBER = '(\\d+(?:[.,]\\d+)?)';
  var YHIK_RE = '(' + Object.keys(YHIKUD).sort(function (a, b) { return b.length - a.length; }).join('|') + ')';

  // „piim 2 l“, „2 l piim“, „2l piima“, „munad 10“, „leib (rukki)“, „juust 300g - viilutatud“
  function loeRida(tekst) {
    var s = String(tekst == null ? '' : tekst).replace(/\s+/g, ' ').trim();
    s = s.replace(/^([-*•·–]|\d+[.)])\s+/, '').replace(/^\[\s?[xX ]?\s?\]\s*/, '').trim();
    if (!s) return null;
    var markus = '';
    var sulud = s.match(/\(([^)]*)\)\s*$/);
    if (sulud) { markus = sulud[1].trim(); s = s.slice(0, sulud.index).trim(); }
    var kriips = s.match(/\s[-–—]\s(.+)$/);
    if (kriips) { markus = (markus ? markus + ', ' : '') + kriips[1].trim(); s = s.slice(0, kriips.index).trim(); }
    var kogus = null, yhik = '', nimi = s, m;
    // lõpus: "... 2 l" / "... 2l" / "... 10" / "... x2"
    if ((m = s.match(new RegExp('^(.+?)\\s+(?:x\\s?)?' + NUMBER + '\\s?' + YHIK_RE + '?\\.?$', 'i')))) {
      nimi = m[1]; kogus = arvuks(m[2]); yhik = m[3] ? YHIKUD[m[3].toLowerCase()] : '';
    } else if ((m = s.match(new RegExp('^' + NUMBER + '\\s?' + YHIK_RE + '?\\.?\\s+(.+)$', 'i')))) {
      // alguses: "2 l piim" / "3 sidrunit"
      kogus = arvuks(m[1]); yhik = m[2] ? YHIKUD[m[2].toLowerCase()] : ''; nimi = m[3];
    } else if ((m = s.match(new RegExp('^(.+?)\\s+x\\s?' + NUMBER + '$', 'i')))) {
      nimi = m[1]; kogus = arvuks(m[2]);
    }
    nimi = nimi.replace(/[,;:]+$/, '').trim();
    if (!nimi) return null;
    return { nimi: nimi.charAt(0).toUpperCase() + nimi.slice(1), kogus: kogus, yhik: yhik, markus: markus };
  }
  // Mitu rida korraga (kleepimine). Tühjad read ja pealkirjad nagu "Poodi:" jäetakse vahele.
  function loeRead(tekst) {
    return String(tekst || '').split(/\r?\n|;/).map(function (r) { return r.trim(); })
      .filter(function (r) { return r && !/^[^\d]{0,30}:$/.test(r); })
      .map(loeRida).filter(Boolean);
  }

  // ── Kategooriad ─────────────────────────────────────────────────────────
  var KATEGOORIAD = ['Puu- ja köögiviljad', 'Piimatooted ja munad', 'Liha ja kala', 'Leib ja saiad', 'Kuivained ja konservid',
    'Külmutatud', 'Joogid', 'Maiustused ja snäkid', 'Majapidamine', 'Hügieen', 'Lastele', 'Kodu ja sisustus', 'Ehituskaubad', 'Muu'];
  var KAT_SONAD = [
    ['Piimatooted ja munad', ['piim', 'keefir', 'kefiir', 'hapukoor', 'koor', 'jogurt', 'kohupiim', 'juust', 'või', 'muna', 'rjaženka', 'petipiim', 'mozzarella', 'skyr']],
    ['Puu- ja köögiviljad', ['kartul', 'porgand', 'sibul', 'küüslauk', 'tomat', 'kurk', 'paprika', 'kapsas', 'salat', 'õun', 'banaan', 'apelsin', 'mandariin', 'sidrun', 'laim', 'pirn', 'viinamar', 'maasik', 'mustika', 'vaarik', 'kiivi', 'avokaado', 'brokkoli', 'lillkapsas', 'suvikõrvits', 'seen', 'till', 'petersell', 'rohelin', 'peet', 'kaalikas', 'redis', 'spinat', 'mango', 'ananass', 'arbuus', 'melon', 'herne', 'mais', 'oad', 'ingver', 'porrulauk', 'seller']],
    ['Liha ja kala', ['hakkliha', 'kana', 'sealiha', 'veis', 'liha', 'sink', 'vorst', 'viiner', 'peekon', 'karbonaad', 'kotlet', 'kala', 'lõhe', 'forell', 'tursk', 'räim', 'kilu', 'heering', 'tuunikala', 'krevet', 'kalkun', 'pelmeen', 'šašlõkk', 'ribi']],
    ['Leib ja saiad', ['leib', 'sai', 'röstsai', 'sepik', 'kukkel', 'saiake', 'croissant', 'tortilla', 'lavaš', 'kaneelisai', 'baguette', 'näkileib', 'lahtileib', 'pitsapõhi']],
    ['Kuivained ja konservid', ['makaron', 'pasta', 'spagett', 'riis', 'tatar', 'kaerahelbed', 'helbed', 'jahu', 'suhkur', 'sool', 'pipar', 'õli', 'äädikas', 'ketšup', 'majonees', 'sinep', 'konserv', 'purustatud tomat', 'tomatipasta', 'tomatipüree', 'puljong', 'maitseaine', 'müsli', 'mesi', 'moos', 'kuskuss', 'nuudl', 'riivsai', 'oliiv', 'kaste', 'pähkl', 'rosin', 'kakao', 'kohv', 'tee', 'toiduvärv']],
    ['Külmutatud', ['külmutatud', 'jäätis', 'kalapulk', 'friikartul', 'külm.', 'sügavkülm']],
    ['Joogid', ['mahl', 'vesi', 'limonaad', 'õlu', 'siider', 'vein', 'karastusjook', 'mineraalvesi', 'kokteil', 'smuuti', 'kali']],
    ['Maiustused ja snäkid', ['šokolaad', 'kommi', 'komm', 'küpsis', 'krõps', 'kook', 'tort', 'vahvl', 'popkorn', 'batoon', 'närimiskumm']],
    ['Majapidamine', ['tualettpaber', 'wc paber', 'majapidamispaber', 'prügikot', 'nõudepesu', 'pesupulber', 'pesuvahend', 'käsn', 'fooli', 'küpsetuspaber', 'toidukile', 'patarei', 'küünal', 'salvrät', 'pesugeel', 'loputusvahend',
      'vanish', 'ariel', 'persil', 'fairy', 'domestos', 'cif', 'katlakivi', 'plekieemaldaja', 'valgendaja', 'puhastusvahend', 'puhastusvaht',
      'vaibapuhastus', 'klaasipuhastus', 'wc puhastus', 'pesukapsl', 'nõudepesumasina', 'prügikott', 'tolmuimeja kott', 'lambipirn']],
    ['Hügieen', ['šampoon', 'seep', 'hambapasta', 'hambahari', 'deodorant', 'dušigeel', 'palsam', 'vatipulk', 'side', 'tampoon', 'raseerija', 'kreem', 'niisutav']],
    ['Lastele', ['mähk', 'mähkme', 'lapsetoit', 'püree', 'niisked salvrätikud', 'imiku', 'beebi']],
    ['Kodu ja sisustus', ['ikea', 'jysk', 'riiul', 'riiulijagaja', 'hoiukarp', 'karp', 'korv', 'padi', 'tekk', 'voodipesu', 'rätik', 'käterätik',
      'kardin', 'vaip', 'nagi', 'riidepuu', 'lamp', 'laualamp', 'peegel', 'pildiraam', 'vaas', 'kauss', 'taldrik', 'klaasid', 'tass', 'kruus', 'pann', 'pott', 'kahvel', 'lusikas', 'nuga']],
    ['Ehituskaubad', ['ehitus', 'liist', 'ukseliist', 'põrandaliist', 'kruvi', 'nael', 'tüübel', 'polt', 'mutter', 'seib', 'värv', 'krunt', 'lakk', 'pahtel',
      'silikoon', 'hermeetik', 'montaaživaht', 'lihvpaber', 'maalriteip', 'teip', 'krohv', 'plaatimissegu', 'vuugitäide', 'kipsplaat', 'saematerjal', 'prussid',
      'vineer', 'ehitusliim', 'puiduliim', 'pintsel', 'värvirull', 'segisti', 'pistikupesa', 'lüliti', 'kaabel', 'pikendusjuhe', 'uksehing', 'käepide',
      'tihend', 'isolatsioon', 'kivivill', 'tsement', 'betoon', 'liiv', 'killustik', 'kile', 'aluskate', 'laminaat', 'parkett', 'plaat']]
  ];
  // opitud: { 'normaliseeritud nimi': 'Kategooria' } (pere enda parandused lähevad eelisjärjekorda)
  function kategooria(nimi, opitud) {
    var n = norm(nimi);
    if (!n) return 'Muu';
    if (opitud && opitud[n]) return opitud[n];
    for (var i = 0; i < KAT_SONAD.length; i++) {
      var sonad = KAT_SONAD[i][1];
      for (var j = 0; j < sonad.length; j++) {
        if (sisaldabSona(n, sonad[j])) return KAT_SONAD[i][0];
      }
    }
    return 'Muu';
  }
  // Sõna algus peab klappima (et "kana" ei leiaks "pakana"), aga liitsõna lõpp sobib ("kanafilee", "rukkileib")
  function sisaldabSona(tekst, sona) {
    tekst = norm(tekst); sona = norm(sona);
    if (!sona) return false;
    var i = tekst.indexOf(sona);
    while (i !== -1) {
      if (i === 0 || /[\s\-\/,(]/.test(tekst.charAt(i - 1))) return true;
      // liitsõna teine pool: "rukkileib", "kanafilee"? -> "leib" leitakse ka keset sõna, kui sõna on vähemalt 4 tähte
      if (sona.length >= 4) return true;
      i = tekst.indexOf(sona, i + 1);
    }
    return false;
  }

  // ── Koduvaru olek ───────────────────────────────────────────────────────
  var OLEKUD = { olemas: 'Olemas', kontrolli: 'Kontrolli', otsas: 'Otsas' };
  // rida: { olek, kontroll_paevi, viimati_kontrollitud (ISO) }, nyyd: Date või ms
  // „Kontrolli“ tähendab ainult seda, et keegi pole ammu vaadanud — mitte „Otsas“ ega „Kõlbmatu“.
  function varuOlek(rida, nyyd) {
    if (!rida) return 'otsas';
    var olek = rida.olek || 'olemas';
    if (olek !== 'olemas') return olek;
    var paevi = Number(rida.kontroll_paevi);
    if (paevi > 0 && rida.viimati_kontrollitud) {
      var t = typeof nyyd === 'number' ? nyyd : (nyyd ? nyyd.getTime() : Date.now());
      if (t - new Date(rida.viimati_kontrollitud).getTime() > paevi * 86400000) return 'kontrolli';
    }
    return 'olemas';
  }

  // ── Roa kordamise sagedus (pere ühine) ──────────────────────────────────
  var SAGEDUSED = {
    piiranguta: { nimi: 'Piiranguta' },
    '1n': { nimi: 'Kuni 1× nädalas', paevi: 7, max: 1 },
    '2n': { nimi: 'Kuni 2× nädalas', paevi: 7, max: 2 },
    '1k2': { nimi: 'Kuni 1× kahe nädala jooksul', paevi: 14, max: 1 }
  };
  // tehtud: ['YYYY-MM-DD', ...] (ainult „Tegime seda“ vajutused). Tagastab { tais, jargmine, kordi }.
  function sagedusSeis(sagedus, tehtud, tana) {
    var s = SAGEDUSED[sagedus] || SAGEDUSED.piiranguta;
    if (!s.paevi) return { tais: false, kordi: 0, jargmine: null };
    var t = paev(tana);
    var aknas = (tehtud || []).map(paev).filter(function (d) { return d <= t && d > t - s.paevi; }).sort(function (a, b) { return a - b; });
    if (aknas.length < s.max) return { tais: false, kordi: aknas.length, jargmine: null };
    // vaba alates päevast, mil vanim aknas olev kord aknast välja langeb
    var vaba = aknas[aknas.length - s.max] + s.paevi;
    return { tais: true, kordi: aknas.length, jargmine: new Date(vaba * 86400000).toISOString().slice(0, 10) };
  }
  function viimatiTehtud(tehtud) {
    var l = (tehtud || []).slice().sort();
    return l.length ? l[l.length - 1] : null;
  }

  // ── Välistused ──────────────────────────────────────────────────────────
  // Range välistuse sõna -> koostisosade märksõnad. Tundmatut sõna (nt "seened") otsitakse otse nimest.
  var ALLERGEENID = {
    gluteen: ['gluteen', 'nisu', 'rukis', 'rukki', 'oder', 'kaer', 'speltanisu', 'jahu', 'makaron', 'pasta', 'spagett', 'nuudl', 'kuskuss', 'leib', 'sai', 'riivsai', 'tortilla', 'lavaš', 'pelmeen', 'pannkoo', 'küpsis', 'pitsapõhi', 'manna', 'saiad', 'lasanje', 'tangud', 'kruubid', 'pita', 'krutoon', 'lehttainas', 'bulgur'],
    piim: ['piim', 'laktoos', 'koor', 'hapukoor', 'vahukoor', 'juust', 'või', 'jogurt', 'kohupiim', 'keefir', 'kefiir', 'rjaženka', 'mozzarella', 'parmesan', 'skyr', 'petipiim', 'halloumi', 'cheddar', 'feta', 'kodujuust'],
    muna: ['muna', 'munad', 'majonees'],
    kala: ['kala', 'lõhe', 'forell', 'tursk', 'räim', 'kilu', 'heering', 'tuunikala', 'ahven', 'koha', 'angerjas'],
    mereannid: ['krevet', 'krabi', 'rannakarp', 'kalmaar', 'homaar', 'mereand'],
    pähklid: ['pähkel', 'pähkl', 'mandel', 'mandli', 'sarapuu', 'india pähkel', 'pekanipähkel', 'pistaatsia', 'pesto', 'nugat', 'marsipan'],
    maapähklid: ['maapähkel', 'maapähkli'],
    soja: ['soja', 'tofu', 'edamame'],
    seller: ['seller'],
    sinep: ['sinep'],
    seesam: ['seesam', 'tahini'],
    lupiin: ['lupiin']
  };
  var SYNONYYMID = { nisu: 'gluteen', gluteeni: 'gluteen', laktoos: 'piim', laktoosi: 'piim', piimatooted: 'piim', piimatoode: 'piim',
    munad: 'muna', 'pähkel': 'pähklid', 'pähklit': 'pähklid', 'maapähkel': 'maapähklid', 'kalad': 'kala', 'krevetid': 'mereannid' };
  function terminiSonad(termin) {
    var t = norm(termin);
    if (!t) return [];
    var voti = SYNONYYMID[t] || t;
    var sonad = (ALLERGEENID[voti] || []).slice();
    sonad.push(t);
    return sonad;
  }
  // Sõnad, mis näevad välja nagu allergeen, aga ei ole seda (nt kookospiim pole piimatoode)
  var ERANDID = { piim: ['kookospiim', 'kookoskoor', 'kookosekoor', 'tacokest'], gluteen: ['tomatipasta', 'karripasta', 'tomatipüree', 'maapähklipasta'] };
  // Kas koostisosa (objekt) sisaldab terminit? Kontrollitud liittoote puhul vaadatakse ka „sisaldab“ välja.
  function koostisSisaldab(k, termin) {
    var sonad = terminiSonad(termin);
    var voti = SYNONYYMID[norm(termin)] || norm(termin);
    var erand = (ERANDID[voti] || []).some(function (e) { return norm(k.nimi).indexOf(e) !== -1; });
    var tekstid = (erand ? [] : [k.nimi].concat(k.vasted || [])).concat(k.kontrollitud ? (k.sisaldab || []) : []);
    for (var i = 0; i < tekstid.length; i++) {
      for (var j = 0; j < sonad.length; j++) {
        if (sisaldabSona(tekstid[i], sonad[j]) || norm(tekstid[i]) === norm(sonad[j])) return true;
      }
    }
    // Kontrollitud liittoote "sisaldab" sõnad võivad olla allergeeni nimed (nt "gluteen")
    if (k.kontrollitud && (k.sisaldab || []).some(function (x) {
      var a = SYNONYYMID[norm(x)] || norm(x), b = SYNONYYMID[norm(termin)] || norm(termin);
      return a === b;
    })) return true;
    return false;
  }
  function loend(v) {
    if (Array.isArray(v)) return v.map(function (x) { return String(x).trim(); }).filter(Boolean);
    return String(v || '').split(/[,;\n]/).map(function (x) { return x.trim(); }).filter(Boolean);
  }
  // Roa sobivus valitud sööjatele.
  // olek: 'sobib' | 'valistatud' (sisaldab kellegi „Ei tohi süüa“ asja) | 'kinnitamata' (liittoote koostis kontrollimata,
  // aga kellelgi on range välistus — siis rooga sobivana ei pakuta).
  function roaSobivus(roog, sojad) {
    var tulem = { olek: 'sobib', pohjused: [], kohandused: [], ei_meeldi: [] };
    var koostis = roog.koostis || [];
    var rangeid = 0;
    (sojad || []).forEach(function (s) {
      loend(s.ei_tohi).forEach(function (termin) {
        rangeid++;
        koostis.forEach(function (k) {
          if (koostisSisaldab(k, termin)) {
            tulem.olek = 'valistatud';
            tulem.pohjused.push(s.nimi + ' ei tohi süüa: ' + termin + ' (' + k.nimi + ')');
          }
        });
      });
    });
    if (tulem.olek === 'sobib' && rangeid > 0) {
      var kontrollimata = koostis.filter(function (k) { return k.liit && !k.kontrollitud; });
      if (kontrollimata.length) {
        tulem.olek = 'kinnitamata';
        tulem.pohjused.push('Koostis kinnitamata: ' + kontrollimata.map(function (k) { return k.nimi; }).join(', ')
          + ' — kontrolli pakendit enne, kui seda pakun');
      }
    }
    // „Ei meeldi“: kui asja saab eraldi serveerida, piisab lihtsast kohandusest
    var kohandus = {};
    (sojad || []).forEach(function (s) {
      loend(s.ei_meeldi).forEach(function (termin) {
        koostis.forEach(function (k) {
          if (!koostisSisaldab(k, termin)) return;
          if (k.eraldatav) {
            kohandus[k.nimi] = kohandus[k.nimi] || [];
            if (kohandus[k.nimi].indexOf(s.nimi) === -1) kohandus[k.nimi].push(s.nimi);
          } else {
            tulem.ei_meeldi.push(s.nimi + ': ' + termin);
          }
        });
      });
    });
    Object.keys(kohandus).forEach(function (nimi) {
      tulem.kohandused.push('Serveeri ' + nimi.toLowerCase() + ' eraldi (' + kohandus[nimi].join(', ') + ')');
    });
    return tulem;
  }

  // ── Koostisosa olek koduvaru järgi ──────────────────────────────────────
  function varuVaste(k, varu) {
    var sonad = [k.nimi].concat(k.vasted || []);
    var parim = null;
    (varu || []).forEach(function (v) {
      var vn = norm(v.nimi);
      var sobib = sonad.some(function (s) { return vn === norm(s) || sisaldabSona(vn, s) || sisaldabSona(s, vn); });
      if (!sobib) return;
      // Eelistame olemasolevat rida
      var jrk = { olemas: 3, kontrolli: 2, otsas: 1 };
      if (!parim || (jrk[v._olek || v.olek] || 0) > (jrk[parim._olek || parim.olek] || 0)) parim = v;
    });
    return parim;
  }
  // Tagastab { olek: 'olemas'|'kontrolli'|'puudu', kysi: bool (kogus teadmata -> „Kas jagub?“), varu }
  function koostisOlek(k, varu, nyyd) {
    var v = varuVaste(k, varu);
    if (!v) return { olek: 'puudu', kysi: false, varu: null };
    var o = varuOlek(v, nyyd);
    if (o === 'otsas') return { olek: 'puudu', kysi: false, varu: v };
    if (o === 'kontrolli') return { olek: 'kontrolli', kysi: true, varu: v };
    var teadmata = v.kogus == null || v.kogus === '';
    return { olek: 'olemas', kysi: teadmata && k.kogus != null && !k.pohitoode_jagub, varu: v };
  }
  function kattuvus(roog, varu, nyyd) {
    var pohi = (roog.koostis || []).filter(function (k) { return k.pohi !== false; });
    if (!pohi.length) return 0;
    var s = 0;
    pohi.forEach(function (k) {
      var o = koostisOlek(k, varu, nyyd).olek;
      s += o === 'olemas' ? 1 : (o === 'kontrolli' ? 0.5 : 0);
    });
    return s / pohi.length;
  }

  // ── Soovitused ──────────────────────────────────────────────────────────
  // road: [{ id, nimi, aeg_min, sagedus, koostis, tehtud: ['YYYY-MM-DD'] }]
  // sojad: valitud inimesed [{ nimi, lemmikud, ei_meeldi, ei_tohi }]
  // valikud: { tana, aeg (max minutit või null), varu, nyyd }
  // Tagastab { soovitused: [{ roog, silt, sobivus, kattuvus, lemmik }], koik: [{ roog, olek, pohjus }] }
  function soovitused(road, sojad, valikud) {
    valikud = valikud || {};
    var tana = valikud.tana || new Date().toISOString().slice(0, 10);
    var koik = [];
    var sobivad = [];
    (road || []).forEach(function (r) {
      var sob = roaSobivus(r, sojad);
      var sag = sagedusSeis(r.sagedus, r.tehtud, tana);
      var info = { roog: r, sobivus: sob, sagedus: sag, viimati: viimatiTehtud(r.tehtud) };
      if (sob.olek === 'valistatud') info.olek = 'valistatud';
      else if (sob.olek === 'kinnitamata') info.olek = 'kinnitamata';
      else if (sag.tais) info.olek = 'sagedus_tais';
      else if (valikud.aeg && r.aeg_min && r.aeg_min > valikud.aeg) info.olek = 'liiga_pikk';
      else info.olek = 'sobib';
      // Käsitsi valimine on lubatud ka siis, kui sagedus on täis või aeg pikk — aga MITTE range välistuse korral
      info.kasitsi = info.olek !== 'valistatud' && info.olek !== 'kinnitamata';
      if (info.olek === 'sobib') {
        info.lemmik = (sojad || []).filter(function (s) {
          return loend(s.lemmikud).some(function (l) { return norm(l) === norm(r.nimi); });
        }).map(function (s) { return s.nimi; });
        info.kattuvus = kattuvus(r, valikud.varu, valikud.nyyd);
        sobivad.push(info);
      }
      koik.push(info);
    });
    var valitud = [];
    function vota(info, silt) { if (info && valitud.indexOf(info) === -1) { info.silt = silt; valitud.push(info); } }
    function parim(list, vordle) { return list.filter(function (i) { return valitud.indexOf(i) === -1; }).sort(vordle)[0]; }
    var meeldivus = function (i) { return i.sobivus.ei_meeldi.length; };
    // 1) pere lemmik
    vota(parim(sobivad.filter(function (i) { return i.lemmik.length > 0; }), function (a, b) {
      return (b.lemmik.length - a.lemmik.length) || (meeldivus(a) - meeldivus(b)) || (b.kattuvus - a.kattuvus) || String(a.viimati || '').localeCompare(String(b.viimati || ''));
    }), 'Pere lemmik');
    // 2) enamik asju kodus
    vota(parim(sobivad.filter(function (i) { return i.kattuvus >= 0.6; }), function (a, b) {
      return (b.kattuvus - a.kattuvus) || (meeldivus(a) - meeldivus(b)) || ((a.roog.aeg_min || 0) - (b.roog.aeg_min || 0));
    }), 'Enamik asju kodus');
    // 3) vahelduseks — kõige kauem tegemata (või mitte kunagi)
    vota(parim(sobivad, function (a, b) {
      return (meeldivus(a) - meeldivus(b)) || String(a.viimati || '').localeCompare(String(b.viimati || '')) || (b.kattuvus - a.kattuvus);
    }), 'Vahelduseks');
    // Kui mõni pesa jäi tühjaks, täidame ülejäänud sobivatega (kokku kuni 3)
    while (valitud.length < 3) {
      var j = parim(sobivad, function (a, b) { return (meeldivus(a) - meeldivus(b)) || (b.kattuvus - a.kattuvus); });
      if (!j) break;
      vota(j, 'Sobib täna');
    }
    return { soovitused: valitud, koik: koik };
  }

  // ── Kategooriad: „Mida täna teed?“ ─────────────────────────────────────
  var ROA_KATEGOORIAD = [
    { id: 'supp', nimi: 'Supp', ikoon: '🍲' }, { id: 'kana', nimi: 'Kana', ikoon: '🍗' }, { id: 'liha', nimi: 'Liha', ikoon: '🥩' },
    { id: 'kala', nimi: 'Kala', ikoon: '🐟' }, { id: 'pasta', nimi: 'Pasta', ikoon: '🍝' }, { id: 'ahjuroog', nimi: 'Ahjuroog', ikoon: '🔥' },
    { id: 'kiire', nimi: 'Kiire (≤30 min)', ikoon: '⚡' }, { id: 'taimne', nimi: 'Taimne', ikoon: '🥗' }, { id: 'lastele', nimi: 'Lastele', ikoon: '🧒' },
    { id: 'maailm', nimi: 'Maailma köök', ikoon: '🌍' }
  ];
  function onKategoorias(r, k) {
    if (!k) return true;
    if (k === 'kiire') return !!r.aeg_min && r.aeg_min <= 30;
    return (r.kategooriad || []).indexOf(k) !== -1;
  }
  // Kõik kategooria road järjekorras: sobivad ees (lemmik, enamik kodus, kõige kauem tegemata), siis ülejäänud.
  function kategooriaValik(road, sojad, valikud) {
    valikud = valikud || {};
    var tulem = soovitused((road || []).filter(function (r) { return onKategoorias(r, valikud.kategooria); }), sojad, valikud);
    var jrk = { sobib: 0, sagedus_tais: 1, liiga_pikk: 2, kinnitamata: 3, valistatud: 4 };
    tulem.koik.sort(function (a, b) {
      return (jrk[a.olek] - jrk[b.olek]) || ((b.lemmik || []).length - (a.lemmik || []).length)
        || (a.sobivus.ei_meeldi.length - b.sobivus.ei_meeldi.length) || ((b.kattuvus || 0) - (a.kattuvus || 0))
        || String(a.viimati || '').localeCompare(String(b.viimati || '')) || a.roog.nimi.localeCompare(b.roog.nimi, 'et');
    });
    return tulem.koik;
  }
  // „Üllata“: 3–4 erinevat sobivat rooga, võimalusel eri kategooriatest ja mitte viimase 2 nädala korduseid.
  function yllata(road, sojad, valikud) {
    valikud = valikud || {};
    var juhus = valikud.juhus || Math.random;
    var mitu = valikud.mitu || 4;
    var tana = valikud.tana || new Date().toISOString().slice(0, 10);
    var koik = soovitused(road, sojad, valikud).koik.filter(function (i) { return i.olek === 'sobib'; });
    var varske = koik.filter(function (i) { return !i.viimati || paev(tana) - paev(i.viimati) >= 14; });
    var hulk = varske.length >= mitu ? varske : koik;
    var valitud = [], kat = {};
    // kaal: lemmik ja kodus olemas annavad eelise, aga juhus otsustab
    var kaalud = hulk.map(function (i) { return 1 + (i.lemmik || []).length * 0.8 + (i.kattuvus || 0) + (i.sobivus.ei_meeldi.length ? -0.5 : 0); });
    for (var voor = 0; voor < 2 && valitud.length < mitu; voor++) {
      var jarjekord = hulk.map(function (i, n) { return { i: i, v: Math.pow(juhus(), 1 / Math.max(0.2, kaalud[n])) }; }).sort(function (a, b) { return b.v - a.v; });
      for (var j = 0; j < jarjekord.length && valitud.length < mitu; j++) {
        var i = jarjekord[j].i;
        if (valitud.indexOf(i) !== -1) continue;
        var pea = (i.roog.kategooriad || [])[0] || '';
        if (voor === 0 && kat[pea]) continue;   // esimesel ringil igast kategooriast üks
        kat[pea] = true; i.silt = 'Üllatus'; valitud.push(i);
      }
    }
    return valitud;
  }

  // ── Kommentaar pärast söögitegemist: „Supp oli liiga vürtsikas“ -> järgmisel korral meeldetuletus ──
  var MAITSED = [
    { re: /v[üuõ]r[ts]+|terav|tuline|tulise|kibe/, tyyp: 'vurtsikas', tekst: 'liiga vürtsikas', soovitus: 'Pane vähem vürtse/tšillit (nt pool kogusest).', sonad: ['tšilli', 'pipar', 'karri', 'paprikapulber', 'ingver', 'vürts', 'maitsesegu', 'sinep'], tegur: 0.5 },
    { re: /soola|soolane|soolas/, tyyp: 'soolane', tekst: 'liiga soolane', soovitus: 'Pane vähem soola (puljong ja sojakaste on juba soolased).', sonad: ['sool', 'puljong', 'sojakaste'], tegur: 0.5, ainult_liiga: true },
    { re: /mage|maitsetu|lahja|igav/, tyyp: 'mage', tekst: 'liiga mage', soovitus: 'Maitsesta julgemalt — soola, pipart, ürte või veidi sidrunit.' },
    { re: /magus/, tyyp: 'magus', tekst: 'liiga magus', soovitus: 'Pane vähem suhkrut/mett.', sonad: ['suhkur', 'mesi', 'moos'], tegur: 0.5 },
    { re: /hapu(?!koor)/, tyyp: 'hapu', tekst: 'liiga hapu', soovitus: 'Vähem hapukust (sidrun, äädikas, hapukapsas, tomat).', sonad: ['sidrun', 'äädikas', 'hapukapsas'], tegur: 0.5 },
    { re: /kuiv/, tyyp: 'kuiv', tekst: 'liiga kuiv', soovitus: 'Rohkem kastet või vedelikku, lühem küpsetusaeg.' },
    { re: /vesine|vedel|lahjaks/, tyyp: 'vesine', tekst: 'liiga vesine', soovitus: 'Vähem vedelikku või keeda kauem kaaneta.' },
    { re: /paks|sitke/, tyyp: 'paks', tekst: 'liiga paks', soovitus: 'Lisa veidi vedelikku.' },
    { re: /rasvane|rasvast|õline/, tyyp: 'rasvane', tekst: 'liiga rasvane', soovitus: 'Vähem õli/võid või võta lahjem liha.' },
    { re: /kõrb/, tyyp: 'korbes', tekst: 'kõrbes', soovitus: 'Madalam kuumus või lühem aeg.' },
    { re: /toores|pooltoores|kõva/, tyyp: 'toores', tekst: 'jäi tooreks/kõvaks', soovitus: 'Küpseta/keeda kauem.' },
    { re: /pudru|üle ?keedetud|liiga pehme|lagunes/, tyyp: 'pehme', tekst: 'liiga pehmeks', soovitus: 'Lühem keeduaeg.' }
  ];
  function tyvi(sona) { return norm(sona).replace(/(dega|tega|ga|st|t|d|i|e|a)$/, ''); }
  // koostis: roa koostisosad (et „liiga palju sibulat“ leiaks rea „sibul“). Tagastab { probleemid: [...] }
  function analyysiKommentaar(tekst, koostis) {
    var t = norm(tekst);
    var tulem = { probleemid: [] };
    if (!t) return tulem;
    var lisa = function (p) { if (!tulem.probleemid.some(function (x) { return x.tyyp === p.tyyp && x.koostis === p.koostis; })) tulem.probleemid.push(p); };
    var leiaKoostis = function (sona) {
      var tv = tyvi(sona);
      if (tv.length < 3) return null;
      return (koostis || []).find(function (k) {
        return [k.nimi].concat(k.vasted || []).some(function (n) { var nn = norm(n); return nn.indexOf(tv) === 0 || tv.indexOf(nn) === 0 || (tv.length >= 4 && nn.indexOf(tv) !== -1); });
      }) || null;
    };
    var muudatus = function (k, tegur) {
      if (!k || k.kogus == null) return null;
      var uus = k.yhik === 'tk' || k.yhik === 'küünt' ? Math.max(0.5, Math.round(k.kogus * tegur * 2) / 2) : Math.round(k.kogus * tegur * 10) / 10;
      if (uus === k.kogus) return null;
      return { koostis: k.nimi, vana: k.kogus, uus: uus, yhik: k.yhik || '', tegur: tegur };
    };
    // „liiga palju/vähe X“, „rohkem/vähem X“
    var m, re = /(liiga palju|palju|liiga vähe|vähe|rohkem|vähem|puudu jäi|jäi puudu)\s+([a-zõäöüšž]+)/g;
    while ((m = re.exec(t))) {
      var k = leiaKoostis(m[2]);
      var vahem = /palju|vähem/.test(m[1]) && !/puudu/.test(m[1]);
      if (!k) {
        // Koostisosa pole retseptis (nt lisati ise küüslauku) — jätame meeldetuletuse, aga retsepti muuta ei paku
        if (m[2].length >= 4 && !/^(toitu|aega|kaua|kõike|seda|asju|rohkem|vähem|liiga)$/.test(m[2]))
          lisa({ tyyp: vahem ? 'vahem' : 'rohkem', koostis: m[2], tekst: (vahem ? 'liiga palju: ' : 'liiga vähe: ') + m[2], soovitus: (vahem ? 'Pane vähem: ' : 'Pane rohkem: ') + m[2], muudatus: null });
        continue;
      }
      lisa({ tyyp: vahem ? 'vahem' : 'rohkem', koostis: k.nimi, tekst: (vahem ? 'liiga palju: ' : 'liiga vähe: ') + k.nimi,
        soovitus: (vahem ? 'Pane vähem: ' : 'Pane rohkem: ') + k.nimi, muudatus: muudatus(k, vahem ? 0.6 : 1.5) });
    }
    MAITSED.forEach(function (r) {
      if (!r.re.test(t)) return;
      if (r.ainult_liiga && !/liiga|väga|nii/.test(t)) return;
      var k = (r.sonad || []).map(function (s) { return (koostis || []).find(function (x) { return norm(x.nimi).indexOf(s) !== -1; }); }).filter(Boolean)[0];
      lisa({ tyyp: r.tyyp, tekst: r.tekst, soovitus: r.soovitus, koostis: k ? k.nimi : null, muudatus: k && r.tegur ? muudatus(k, r.tegur) : null });
    });
    if (/jäi puudu|ei jätkunud|vähe toitu|kõik ei saanud|oleks võinud rohkem/.test(t) && !tulem.probleemid.some(function (p) { return p.tyyp === 'rohkem'; }))
      lisa({ tyyp: 'kogus_vaike', tekst: 'toitu jäi väheks', soovitus: 'Tee suurem kogus (nt +1–2 portsjonit).' });
    if (/jäi üle|liiga palju toitu|jäi alles|ülejääk/.test(t))
      lisa({ tyyp: 'kogus_suur', tekst: 'toitu jäi üle', soovitus: 'Tee väiksem kogus.' });
    if (/lapsed? ei söönud|ei maitsenud|ei meeldinud|ei sööda/.test(t))
      lisa({ tyyp: 'ei_maitsenud', tekst: 'kõigile ei maitsenud', soovitus: 'Vaata üle, kellele ei sobinud — vajadusel lisa tema profiili „Ei meeldi“.' });
    return tulem;
  }

  // ── Nädalamenüü: kõigi valitud roogade koostisosad üheks nimekirjaks (sama nimi + ühik liidetakse) ──
  // plaan: [{ roog, sojaid }], varu: koduvaru read. Tagastab [{ nimi, kogus, yhik, road: [...], olek, kysi, pohi }]
  function koondaOstunimekiri(plaan, varu, nyyd) {
    var kokku = {}, jarjekord = [];
    (plaan || []).forEach(function (p) {
      (p.roog.koostis || []).forEach(function (k) {
        var voti = norm(k.nimi) + '|' + (k.yhik || '');
        var kog = skaleeri(k, p.roog.portsjonid, p.sojaid || p.roog.portsjonid);
        if (!kokku[voti]) { kokku[voti] = { nimi: k.nimi, vasted: k.vasted || [], kogus: null, yhik: k.yhik || '', road: [], pohi: k.pohi !== false }; jarjekord.push(voti); }
        var r = kokku[voti];
        if (kog != null) r.kogus = Math.round(((r.kogus || 0) + Number(kog)) * 10) / 10;
        if (r.road.indexOf(p.roog.nimi) === -1) r.road.push(p.roog.nimi);
        if (k.pohi !== false) r.pohi = true;
      });
    });
    return jarjekord.map(function (v) {
      var r = kokku[v];
      var o = koostisOlek(r, varu, nyyd);
      r.olek = o.olek; r.kysi = o.kysi; r.varu = o.varu ? { id: o.varu.id, nimi: o.varu.nimi, kogus: o.varu.kogus, yhik: o.varu.yhik } : null;
      // Kui kodus on teada kogus samas ühikus ja seda on vähem kui vaja -> puudu
      if (o.olek === 'olemas' && o.varu && o.varu.kogus != null && r.kogus != null && (o.varu.yhik || '') === r.yhik && Number(o.varu.kogus) < r.kogus) { r.olek = 'kontrolli'; r.kysi = true; }
      return r;
    });
  }

  // Roa koostis portsjonite järgi (roog on tehtud roog.portsjonid inimesele)
  function skaleeri(k, portsjonid, sojaid) {
    if (k.kogus == null || !portsjonid || !sojaid) return k.kogus;
    var v = Number(k.kogus) * sojaid / portsjonid;
    if (['pk', 'purk', 'pudel', 'karp', 'kott', 'viil'].indexOf(k.yhik) !== -1) return Math.max(1, Math.ceil(v - 0.15));   // pakk on terve
    return k.yhik === 'tk' || k.yhik === 'küünt' ? Math.max(0.5, Math.round(v * 2) / 2) : Math.round(v * 10) / 10;
  }

  return {
    norm: norm, arvuks: arvuks, koguseTekst: koguseTekst, paev: paev, kpLisa: kpLisa, kpEesti: kpEesti,
    loeRida: loeRida, loeRead: loeRead, KATEGOORIAD: KATEGOORIAD, kategooria: kategooria, sisaldabSona: sisaldabSona,
    OLEKUD: OLEKUD, varuOlek: varuOlek, SAGEDUSED: SAGEDUSED, sagedusSeis: sagedusSeis, viimatiTehtud: viimatiTehtud,
    ALLERGEENID: ALLERGEENID, koostisSisaldab: koostisSisaldab, loend: loend, roaSobivus: roaSobivus,
    varuVaste: varuVaste, koostisOlek: koostisOlek, kattuvus: kattuvus, soovitused: soovitused, skaleeri: skaleeri,
    ROA_KATEGOORIAD: ROA_KATEGOORIAD, onKategoorias: onKategoorias, kategooriaValik: kategooriaValik, yllata: yllata,
    analyysiKommentaar: analyysiKommentaar, koondaOstunimekiri: koondaOstunimekiri
  };
});
