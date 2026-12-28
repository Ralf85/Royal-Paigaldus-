// KUU PILT — töötaja avalehe ülaosas olev liikuv pilt, igal kuul oma (dets 2026).
// Praegu on valmis detsember; teistel kuudel ei näidata midagi. Uus kuu: lisa STSEENID[kuu].
// Kutsutakse tootaja.html-ist: kuupilt({ nimi: 'Vaiko Järvi', en: false }) ja padel.html-ist: kuupilt({ nimi, padel: true }).
// Pereliikmele (ainult eraelu, ilma ettevõteteta) kuupilt({ nimi, pere: true }) — kodused naljad, mitte töö ja objektid.
// Vaatamiseks mõnel muul päeval: /tootaja?kuupilt=2026-12-24
(function () {
  var VOTI = 'kuupiltPeatatud';

  function tanane() {
    var m = /[?&]kuupilt=(\d{4})-(\d{2})-(\d{2})/.exec(location.search);
    return m ? new Date(+m[1], m[2] - 1, +m[3]) : new Date();
  }
  function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // ═════════════════ DETSEMBER ═════════════════
  // Ehitusel maja 24 aknaga: iga detsembripäevaga süttib üks aken juurde. Kraana tõstab kingitust,
  // kiivriga päkapikk käib objektil ringi. Pildile vajutades ütleb ta midagi.
  var NALJAD = [
    'Pane tunnid kirja, muidu päkapikk kannab ette.',
    'Ma ei libisenud. Ma kontrollisin jääd.',
    'Piparkook ei ole lisakulu. Ma küsisin järele.',
    'Jõuluvana küsis su tunde. Ütlesin, et kohe tulevad.',
    'Mõõda kaks korda, lõika üks kord, söö kolm piparkooki.',
    'Kiiver päästab pea. Habe päästab ülejäänu.',
    'Tubli töö eest saab sussi sisse kruvisid. Segamini.',
    '10 mm padrun on kadunud. Ma ei tea midagi.',
    'Glögi on jope sees. Ära ülemusele ütle.',
    'Täna olen siin vanemtööline. 347-aastane.',
    'Lugesin su tunnid üle. Üks oli kohvipaus.',
    'Põhjapõder küsis ka kilomeetriraha.',
    'See maja pidi valmis saama jaanipäevaks.',
    'Kohe valmis! (Ütleme nii juba novembrist.)'
  ];
  // Nädalapäeva naljad (0 = pühapäev ... 6 = laupäev) — esimesena näidatakse alati tänase päeva oma.
  var NADAL = [
    ['Pühapäev. Vatupass puhkab, diivan on loodis.',
     'Homme on esmaspäev. Vabandust, keegi pidi seda ütlema.',
     'Ralf teeb praegu äppi uut nuppu. Homme selgub, mida see lõhub.',
     'Täna ei tööta keegi. Ka mina. Ma lihtsalt jalutan siin.',
     'Keela endal täna sõna „objekt“. Proovi pere peal.'],
    ['Esmaspäev. Kohv enne, küsimused pärast.',
     'Ralf mõtles nädalavahetusel uusi ideid välja. Hoidke alt.',
     'Kelle akud jäid nädalavahetuseks laadimata? Ma vaatan sinu poole.',
     'Nädala esimene kruvi läheb alati viltu. See on traditsioon.',
     'Ralf ütles, et täna läheb kiiresti. Eelmisel esmaspäeval ütles ka.',
     'Reedeni on ainult neli ärkamist.'],
    ['Teisipäev. Sama mis esmaspäev, aga vabandused on otsas.',
     'Ralf tuli objektile appi. Nüüd läheb kaks korda kauem.',
     '„Teeme kiiresti ära“ on kõige pikem tööülesanne.',
     'Ralf lubas viie minutiga. Kell pandi käima eile.',
     'Redel on ka trenažöör. Täna on jalapäev.',
     'Pliiats on kõrva taga. Ära täna.'],
    ['Kolmapäev. Pool nädalat püsti, pool veel kinnitamata.',
     'Kolmapäev on Ralfi padelipäev. Kui ta vastu ei võta, on pall võrgus.',
     'Juhend oli karbis. Karp on konteineris.',
     'Kolm kruvi jäi üle. Ütleme, et varu.',
     'Siit edasi on nädal allamäge. Hoia redelist.',
     'Ralf ütles „väike muudatus“. Kõik istusid maha.'],
    ['Neljapäev on väike reede. Ära Ralfile ütle.',
     'Ralf tegi öösel äppi uue nupu. Palun ära vajuta.',
     'Ralfi „kohe tulen“ on ajaühik. Umbes poolteist tundi.',
     'Täna mõõdame kaks korda, sest eile mõõtsime korra.',
     'Kui ei klapi, ütle kindla häälega, et joonisel ongi nii.',
     'Teibirulli otsa otsitakse juba kolmandat tundi.'],
    ['Reede! Viimane kruvi on alati kõige kangem.',
     'Ralf: „Üks väike asi veel.“ Kõik jooksid.',
     'Ralf küsis, kas keegi laupäeval saab. Kõigil kadus levi.',
     'Pane tunnid kirja, enne kui nädalavahetus need ära sööb.',
     'Akud laadima. Enda oma ka.',
     'Reedel kell kolm leitakse alati veel midagi.'],
    ['Laupäev. Kui sa seda loed, pane telefon käest.',
     'Ralf on discgolfirajal. Puud on rahutud.',
     'Täna ainus lubatud tööriist on telekapult.',
     'Mina olen ainus, kes täna tööl on. Ja mulle ei maksta.',
     'Ralf ütles, et täna puhkab. Keegi ei usu.']
  ];
  var NALJAD_PADEL = [
    "Ralf ütleb, et pall oli sees. Pall oli Saues.",
    "Ralf harjutas terve nädala. Vabandusi.",
    "Edetabel ei valeta. Sellepärast Ralf seda ei vaata.",
    "Hoiatus: Ralfil on uus löök. Suunda sellel veel pole.",
    "Kaotajad toovad joogid. Ralf, võta rahakott kaasa.",
    "Ilmateade: sees kuiv, Ralfi servil hoovihm.",
    "Kui sa ei tea, mida lüüa, löö lob. Kui tead, löö ikka lob.",
    "Ralf tegi äpi, mis paarid ise segab. Nüüd süüdistab äppi.",
    "Reket, tossud, vabandused. Kõik kaasas?",
    "Klaas on täna su sõber. Paariline ehk ka.",
    "Kes täna Ralfiga paaris on, sellele jõudu ja tervist.",
    "Padel on nagu tennis, aga Ralfil on rohkem seinu, mida süüdistada.",
    'Ma ei libisenud. See oli bandeja.',
    'Paarilist valida ei saa. Süüdistada saab.',
    'Soojendus? Ma käisin saunas.'
  ];
  // Pereliikmetele (RoyalCo Family): kodu, pühad ja pere — ilma töö, objektide ja Ralfita.
  var NALJAD_PERE = [
    'Kingid on peidetud. Päkapikk teab, kuhu. Päkapikk ei räägi.',
    'Poenimekirjas oli kolm asja. Koju tuli neliteist.',
    'Verivorst ootab. Dieet ootab jaanuarini.',
    'Lapsed küsisid, kas jõuluvana on päris. Päkapikk solvus.',
    'Kes viimase piparkoogi võttis, see peseb nõud.',
    'Telekapult on jälle kadunud. Peamine kahtlusalune: diivan.',
    'Pühade plaan: söö, maga, korda.',
    'Kingipaber sai otsa. Ajaleht on ka täitsa ilus.',
    'Lumememm küsis, kas ta võib tuppa tulla. Vastus oli ei.',
    'Kuusk on püsti. Kass on teisel arvamusel.',
    'Piparkoogitainas kadus ära enne, kui ahi soojaks läks.',
    'Pühade ajal kaloreid ei loeta. Neid loetakse jaanuaris.',
    'Kes nõusid peseb? Hääletame. Päkapikk ei hääleta.',
    'Sokid kingiks? Täpselt see, mida tahtsid. Päriselt.',
    'Uue aasta lubadus: sel aastal ei luba midagi.',
    'Perevestluses on 147 lugemata sõnumit. Kõik on emotikonid.',
    'Jõulutuled said lahti harutatud. Järgmise aasta omad juba sõlmes.',
    'Külmkapis on kolm sorti salatit ja mitte midagi süüa.'
  ];
  var NALJAD_EN = [
    'Log your hours or the elf will tell Santa.',
    'I did not slip. I was testing the ice.',
    'Gingerbread is not an expense. I asked.',
    'The 10 mm socket is missing. I know nothing.',
    'The reindeer wants mileage too.',
    'Almost done! (We have said that since November.)'
  ];
  function detsember(p, en, padel) {
    var akendKokku = 24, aknad = '', i;
    for (i = 0; i < akendKokku; i++) {
      var x = 221 + (i % 6) * 18, y = 31 + Math.floor(i / 6) * 18, sees = i < p;
      aknad += '<rect x="' + x + '" y="' + y + '" width="12" height="12" rx="1.5" fill="' + (sees ? '#FFD56A' : '#16243F') + '"' + (i === Math.min(p, 24) - 1 && p <= 24 ? ' class="kp-uus"' : '') + '/>';
    }
    var tuled = '', varvid = ['#FF6B6B', '#FFD56A', '#6EE7A0', '#7CC4FF'];
    for (i = 0; i < 9; i++) tuled += '<circle class="kp-tuli" style="animation-delay:' + (i * 0.23).toFixed(2) + 's" cx="' + (126 + i * 16) + '" cy="' + (i % 2 ? 17 : 15) + '" r="2.1" fill="' + varvid[i % 4] + '"/>';
    var kuusetuled = [[352, 62], [346, 75], [357, 78], [343, 92], [352, 90], [362, 94]].map(function (k, j) {
      return '<circle class="kp-tuli" style="animation-delay:' + (j * 0.37).toFixed(2) + 's" cx="' + k[0] + '" cy="' + k[1] + '" r="2" fill="' + varvid[j % 4] + '"/>';
    }).join('');
    var pakapikk = '<g class="kp-kaib"><g class="kp-poore"><g class="kp-hyppe"><g class="kp-koigub">'
      + '<rect class="kp-jalg" x="-5" y="-7" width="4" height="7" rx="1.5" fill="#26324A"/><rect class="kp-jalg b" x="1" y="-7" width="4" height="7" rx="1.5" fill="#26324A"/>'
      + '<path d="M-8 -6 Q-8 -21 0 -21 Q8 -21 8 -6 Z" fill="#D93A3A"/><rect x="-8" y="-11" width="16" height="2.6" fill="#26180F"/><rect x="-1.8" y="-11.4" width="3.6" height="3.4" fill="#FECA00"/>'
      + '<g class="kp-kasi"><path d="M6 -17 L13 -14" stroke="#D93A3A" stroke-width="4" stroke-linecap="round"/>' + (padel ? '<path d="M13 -13 L14 -20" stroke="#111" stroke-width="2.2"/><ellipse cx="15" cy="-26" rx="5" ry="6.4" fill="#4ADE80" stroke="#111" stroke-width="1.2"/><g fill="#111"><circle cx="13.4" cy="-27" r=".7"/><circle cx="16.6" cy="-27" r=".7"/><circle cx="15" cy="-24.4" r=".7"/></g><circle class="kp-pall" cx="26" cy="-30" r="2.4" fill="#DFFF4F"/>' : '<path d="M13 -13 L13 -24" stroke="#B98A55" stroke-width="1.8"/><rect x="9.5" y="-27" width="8" height="4" rx="1" fill="#C9D2E0"/>') + '</g>'
      + '<circle cx="0" cy="-25" r="6.4" fill="#F3C9A5"/><path d="M-6.4 -25 Q-7 -11 0.8 -10 Q8 -12 6.4 -25 Q3 -21 0 -21 Q-3 -21 -6.4 -25Z" fill="#FFFFFF"/><circle cx="2.6" cy="-23.6" r="1.9" fill="#E79A7F"/><circle cx="-1" cy="-26.6" r=".9" fill="#222"/><circle cx="4.4" cy="-26.6" r=".9" fill="#222"/>'
      + '<path d="M-7.4 -28.5 Q-7.4 -36.5 0 -36.5 Q7.4 -36.5 7.4 -28.5 Z" fill="#FECA00"/><rect x="-8.2" y="-29.6" width="18.4" height="2.6" rx="1.3" fill="#E5B400"/><rect x="-1.2" y="-36.8" width="2.4" height="8" rx="1" fill="#E5B400"/>'
      + '</g></g></g></g>';
    return {
      klass: 'kp-dets',
      svg: '<svg viewBox="0 0 380 120" aria-hidden="true">'
        + '<path d="M0 92 Q60 66 130 88 T270 82 T380 86 V120 H0Z" fill="#33507F"/>'
        + '<path d="M196 104 V4 M190 104 V10 M190 10 L196 4 M196 20 L190 30 M190 30 L196 40 M196 40 L190 50 M190 50 L196 60 M196 60 L190 70 M190 70 L196 80 M196 80 L190 90" stroke="#F2B92E" stroke-width="1.8" fill="none"/>'
        + '<path d="M112 10 H268 M193 0 L120 10 M193 0 L262 10" stroke="#F2B92E" stroke-width="2" fill="none"/><rect x="256" y="10" width="12" height="9" fill="#8794AD"/>' + tuled
        + '<g class="kp-kiigub"><path d="M138 10 V44" stroke="#DCE5F5" stroke-width="1"/><g class="kp-kink"><rect x="128" y="46" width="20" height="16" rx="1.5" fill="#D93A3A"/><path d="M138 46 V62 M128 54 H148" stroke="#FECA00" stroke-width="2.6"/><path d="M138 46 q-8 -8 -3 -1 q3 2 3 1 q0 1 3 -1 q5 -7 -3 1" fill="none" stroke="#FECA00" stroke-width="1.8"/></g></g>'
        + '<rect x="214" y="24" width="116" height="82" fill="#5A6E92"/><path d="M210 25 Q214 17 224 20 Q240 14 258 19 Q280 14 300 19 Q318 15 334 25 Z" fill="#F4F8FF"/>' + aknad
        + '<path d="M336 106 V24 M330 44 H340 M330 64 H340 M330 84 H340" stroke="#A9B7D0" stroke-width="1.4"/>'
        + '<path d="M352 50 L342 68 H347 L338 84 H344 L334 102 H370 L360 84 H366 L357 68 H362Z" fill="#1F6B4A"/><path d="M352 45 l1.6 3.6 3.8 .4 -2.9 2.5 .9 3.8 -3.4 -2 -3.4 2 .9 -3.8 -2.9 -2.5 3.8 -.4z" fill="#FECA00"/>' + kuusetuled
        + '<path d="M0 104 Q50 98 110 103 T230 103 T380 101 V120 H0Z" fill="#F4F8FF"/>'
        + '<g transform="translate(0 112)">' + pakapikk + '</g></svg>'
    };
  }
  function detsemberTekst(p, en) {
    if (p < 24) { var n = 24 - p; return en ? (n === 1 ? '1 day' : n + ' days') + ' to Christmas Eve' : (n === 1 ? 'Homme on jõululaupäev' : 'Jõuludeni ' + n + ' päeva'); }
    if (p === 24) return en ? 'Merry Christmas! Go home.' : 'Täna on jõululaupäev. Tööriistad puhkavad!';
    if (p <= 26) return en ? 'Merry Christmas!' : 'Häid jõule!';
    if (p < 31) { var m = 31 - p; return en ? (m === 1 ? '1 day' : m + ' days') + ' to New Year\'s Eve' : (m === 1 ? 'Homme on vana-aasta õhtu' : 'Aasta lõpuni ' + m + ' päeva'); }
    return en ? 'Thank you for this year!' : 'Aitäh selle aasta eest!';
  }

  var STSEENID = { 12: { pilt: detsember, tekst: detsemberTekst, naljad: NALJAD, naljad_padel: NALJAD_PADEL, naljad_en: NALJAD_EN, naljad_pere: NALJAD_PERE, apsakas: 'Oih! Kraanajuht vabandab.', apsakas_en: 'Oops! The crane driver is sorry.', kiri: 'Päkapikk, ütle veel midagi', kiri_en: 'Elf, say something else', sajab: true } };

  var CSS = '.kuup { position: relative; overflow: hidden; border-radius: 16px; max-width: 560px; margin: 0 auto 16px; color: #fff; background: linear-gradient(180deg, #0B1633 0%, #1B3A6B 62%, #3E6399 100%); }'
    + '.kp-tekst { position: relative; z-index: 2; padding: 15px 56px 0 18px; pointer-events: none; }'
    + '.kp-tere { font-size: 20px; font-weight: 800; letter-spacing: -.01em; line-height: 1.2; overflow-wrap: anywhere; }'
    + '.kp-paevi { font-size: 14px; font-weight: 700; color: #FFD56A; margin-top: 3px; }'
    + '.kp-nali { font-size: 14px; line-height: 1.4; margin-top: 4px; min-height: 2.8em; color: #E9F1FF; } .kp-nali:empty { min-height: 0; }'
    + '.kp-pilt { display: block; width: 100%; padding: 0; margin: 2px 0 0; border: 0; background: none; cursor: pointer; -webkit-tap-highlight-color: transparent; }'
    + '.kp-pilt:focus-visible { outline: 2px solid #FFD56A; outline-offset: -3px; border-radius: 16px; }'
    + '.kp-pilt svg { display: block; width: 100%; height: auto; overflow: visible; }'
    + '.kp-stopp { position: absolute; z-index: 4; top: 8px; right: 8px; width: 40px; height: 40px; border: 0; border-radius: 50%; background: rgba(255,255,255,.14); color: #fff; font-size: 13px; cursor: pointer; display: grid; place-items: center; }'
    + '.kp-lumi { position: absolute; inset: 0; z-index: 3; pointer-events: none; overflow: hidden; }'
    + '.kp-lumi i { position: absolute; top: -8px; border-radius: 50%; background: #fff; animation: kp-sajab linear infinite; }'
    + '.kp-tuli { animation: kp-vilgub 1.6s ease-in-out infinite; } .kp-uus { animation: kp-vilgub 1.3s ease-in-out infinite; }'
    + '.kp-kiigub { transform-origin: 138px 10px; animation: kp-kiik 3.4s ease-in-out infinite alternate; }'
    + '.kp-kaib { animation: kp-kaib 26s linear infinite; } .kp-poore { animation: kp-poore 26s steps(1) infinite; }'
    + '.kp-koigub { transform-origin: 0 0; animation: kp-koigub .5s ease-in-out infinite alternate; }'
    + '.kp-jalg { animation: kp-jalg .5s ease-in-out infinite alternate; } .kp-jalg.b { animation-direction: alternate-reverse; }'
    + '.kp-kasi { transform-origin: 6px -17px; animation: kp-kasi 1s ease-in-out infinite alternate; }'
    + '.kp-hyppe { animation: kp-libiseb 26s linear infinite; } .kp-kukub .kp-kink { animation: kp-kukub 2.2s ease-in; }'
    + '.kp-hops .kp-hyppe { animation: kp-hops .6s cubic-bezier(.3,.6,.4,1); }'
    + '.kuup.seis *, .kuup.peidus * { animation-play-state: paused !important; } .kuup.seis .kp-lumi { display: none; }'
    + '@keyframes kp-sajab { to { transform: translate3d(var(--t), 330px, 0); } }'
    + '@keyframes kp-vilgub { 50% { opacity: .35; } }'
    + '@keyframes kp-kiik { from { transform: rotate(-9deg); } to { transform: rotate(9deg); } }'
    + '@keyframes kp-kaib { 0% { transform: translateX(24px); } 44% { transform: translateX(176px); } 50% { transform: translateX(176px); } 94% { transform: translateX(24px); } 100% { transform: translateX(24px); } }'
    + '@keyframes kp-poore { 0% { transform: scaleX(1); } 47% { transform: scaleX(-1); } 97% { transform: scaleX(1); } }'
    + '@keyframes kp-koigub { from { transform: rotate(-4deg); } to { transform: rotate(4deg); } }'
    + '@keyframes kp-jalg { from { transform: translateY(0); } to { transform: translateY(-2.5px); } }'
    + '@keyframes kp-kasi { from { transform: rotate(-12deg); } to { transform: rotate(16deg); } }'
    + '@keyframes kp-libiseb { 0%, 22% { transform: none; } 23.5% { transform: translateY(-13px) rotate(-50deg); } 25% { transform: translate(8px, -2px) rotate(-88deg); } 32% { transform: translate(8px, -2px) rotate(-88deg); } 34%, 100% { transform: none; } }'
    + '@keyframes kp-kukub { 0% { transform: none; } 22% { transform: translateY(44px); } 28% { transform: translateY(38px) rotate(3deg); } 34%, 80% { transform: translateY(44px); } 100% { transform: none; } }'
    + '.kp-pall { animation: kp-pall .9s ease-in-out infinite alternate; } @keyframes kp-pall { from { transform: translate(-6px, 2px); } to { transform: translate(6px, -9px); } }'
    + '@keyframes kp-hops { 40% { transform: translateY(-20px); } }';

  function lumi() {
    var h = '';
    for (var i = 0; i < 26; i++) {
      var s = 2 + Math.random() * 3.5, kest = 6 + Math.random() * 7;
      h += '<i style="left:' + (Math.random() * 100).toFixed(1) + '%;width:' + s.toFixed(1) + 'px;height:' + s.toFixed(1) + 'px;opacity:' + (.45 + Math.random() * .5).toFixed(2)
        + ';--t:' + Math.round(Math.random() * 50 - 25) + 'px;animation-duration:' + kest.toFixed(1) + 's;animation-delay:-' + (Math.random() * kest).toFixed(1) + 's"></i>';
    }
    return '<div class="kp-lumi" aria-hidden="true">' + h + '</div>';
  }

  window.kuupilt = function (o) {
    var koht = document.getElementById('kuupilt');
    var t = tanane(), s = STSEENID[t.getMonth() + 1];
    if (!koht || !s) return;
    var p = t.getDate(), en = !!o.en, pilt = s.pilt(p, en, !!o.padel), paev = NADAL[t.getDay()];
    var pere = !en && !o.padel && !!o.pere && !!s.naljad_pere;
    var naljad = en ? s.naljad_en : o.padel ? s.naljad_padel : pere ? s.naljad_pere : paev.concat(s.naljad);
    var nr = en || o.padel || pere ? p % naljad.length : Math.floor((p - 1) / 7) % paev.length;   // töötajal tänase nädalapäeva nali
    var naitaNalja = o.nali !== false;
    if (!document.getElementById('kp-css')) {
      var st = document.createElement('style'); st.id = 'kp-css'; st.textContent = CSS; document.head.appendChild(st);
    }
    var valik = null;
    try { valik = localStorage.getItem(VOTI); } catch (e) {}
    var seis = valik === null ? !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) : valik === '1';
    var eesnimi = String(o.nimi || '').trim().split(' ')[0];

    koht.innerHTML = '<div class="kuup ' + pilt.klass + '">'
      + '<div class="kp-tekst"><div class="kp-tere">' + (en ? 'Hi, ' : 'Tere, ') + esc(eesnimi) + '!</div><div class="kp-paevi">' + esc(s.tekst(p, en)) + '</div><div class="kp-nali" aria-live="polite">' + (naitaNalja ? esc(naljad[nr]) : '') + '</div></div>'
      + (s.sajab ? lumi() : '')
      + '<button type="button" class="kp-pilt" aria-label="' + esc(en ? s.kiri_en : s.kiri) + '">' + pilt.svg + '</button>'
      + '<button type="button" class="kp-stopp"></button></div>';
    var kp = koht.firstChild, stopp = kp.querySelector('.kp-stopp'), nupp = kp.querySelector('.kp-pilt');
    function uuenda() {
      kp.classList.toggle('seis', seis);
      stopp.textContent = seis ? '▶' : '❚❚';
      stopp.setAttribute('aria-label', seis ? (en ? 'Start animation' : 'Pane pilt liikuma') : (en ? 'Stop animation' : 'Peata liikumine'));
      stopp.title = stopp.getAttribute('aria-label');
    }
    uuenda();
    stopp.onclick = function () { seis = !seis; try { localStorage.setItem(VOTI, seis ? '1' : '0'); } catch (e) {} uuenda(); };
    var vajutusi = 0, ajastaja = null;
    nupp.onclick = function () {
      // Iga neljas vajutus: kraana pillab kingituse
      var apsakas = ++vajutusi % 4 === 0 && s.apsakas;
      if (!apsakas) nr = (nr + 1) % naljad.length;
      kp.querySelector('.kp-nali').textContent = apsakas ? (en ? s.apsakas_en : s.apsakas) : naljad[nr];
      var klass = apsakas ? 'kp-kukub' : 'kp-hops';
      clearTimeout(ajastaja);
      kp.classList.remove('kp-hops', 'kp-kukub'); void kp.offsetWidth; kp.classList.add(klass);
      ajastaja = setTimeout(function () { kp.classList.remove(klass); }, apsakas ? 2300 : 700);
    };
    // Kui pilt pole ekraanil, ei kuluta see telefoni akut
    if ('IntersectionObserver' in window) new IntersectionObserver(function (e) { kp.classList.toggle('peidus', !e[0].isIntersecting); }).observe(kp);
    // Padel: nali tuleb nähtavale ainult mängupäeval (leht kutsub, kui teab, et täna on trenn)
    return { naitaNalja: function () { kp.querySelector('.kp-nali').textContent = naljad[nr]; } };
  };
})();
