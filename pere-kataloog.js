// pere-kataloog.js — „Mis meil puudu on?“ roogade algvalik (eesti peretoit + tuntud maailma road).
//
// Iga roog: [nimi, aeg minutites, portsjonid, 'kategooriad', 'koostisosad'].
// Koostisosad eraldatakse semikooloniga:  nimi[/vaste/vaste] [kogus [ühik]] [märgid]
//   ~  valmistoode — koostis pole kindel (allergia korral rooga ei pakuta, kuni pakend on kontrollitud)
//   *  saab eraldi serveerida (nt sibul, juust) — „Ei meeldi“ korral pakutakse kohandust, mitte teist rooga
//   -  maitseaine / väike kogus — ei loe „mis on kodus“ arvutusse
// Valmistooteks märgitakse automaatselt ka puljong, vorst, sink, pesto, ketšup jms (LIIT_SONAD).
// Kategooriad: supp, kana, liha, kala, pasta, ahjuroog, taimne, lastele, maailm  („kiire“ = aeg kuni 30 min, arvutatakse)
// NB: kataloogi uuendus lisandub ka olemasolevale perele (KATALOOG_VERSIOON), juba olemas või peidetud rooga ei lisata uuesti.

const KATALOOG_VERSIOON = 3;   // 3: valmistamisjuhised (pere-retseptid.js)
const LIIT_SONAD = ['puljong', 'vorst', 'viiner', 'sink', 'suitsuliha', 'suitsuribi', 'peekon', 'pesto', 'ketšup', 'majonees', 'tortilla',
  'pelmeen', 'kalapulk', 'lehttainas', 'pitsapõhi', 'karripasta', 'maitsesegu', 'sojakaste', 'tomatikaste', 'sulatatud juust', 'riivsai',
  'hapukurk', 'krutoon', 'kaste', 'guacamole', 'falafel', 'nuudlid', 'sinep', 'teriyaki', 'barbecue', 'bbq', 'taignas', 'tainas', 'moos'];

const ROAD = [
  // ── SUPID ──
  ['Kanasupp', 50, 4, 'supp,kana,lastele', 'kanakoivad/kana 600 g; kartul 500 g; porgand 2 tk; sibul 1 tk; puljongikuubik 1 tk -; till -*'],
  ['Hernesupp suitsulihaga', 90, 6, 'supp,liha', 'suitsuribi 600 g; kuivatatud herned/herned 300 g; kartul 400 g; porgand 2 tk; sibul 1 tk; loorberileht 2 tk -'],
  ['Seljanka', 50, 6, 'supp,liha', 'vorst/viiner 400 g; suitsuliha 200 g; hapukurk 3 tk; sibul 2 tk; tomatipasta 2 spl; oliivid 1 purk *; sidrun 1 tk *; hapukoor 200 g *'],
  ['Borš', 70, 6, 'supp,liha', 'veiseliha/veis 500 g; peet 3 tk; kapsas 400 g; kartul 400 g; porgand 1 tk; sibul 1 tk; tomatipasta 2 spl; hapukoor 200 g *; till -*'],
  ['Frikadellisupp', 40, 4, 'supp,liha,lastele', 'hakkliha 400 g; muna 1 tk; kartul 500 g; porgand 2 tk; sibul 1 tk; puljongikuubik 1 tk -; till -*'],
  ['Juustusupp hakklihaga', 35, 4, 'supp,liha,lastele', 'hakkliha 400 g; sulatatud juust 200 g; kartul 400 g; porgand 1 tk; sibul 1 tk; till -*'],
  ['Kartulisupp peekoniga', 40, 4, 'supp,liha', 'kartul 800 g; peekon 150 g; sibul 1 tk; porgand 1 tk; koor/vahukoor 2 dl; puljongikuubik 1 tk -'],
  ['Lõhesupp koorega', 35, 4, 'supp,kala', 'lõhefilee/lõhe 400 g; kartul 500 g; porgand 1 tk; sibul 1 tk; koor/vahukoor 2 dl; till -*'],
  ['Hapukapsasupp', 80, 6, 'supp,liha', 'sealiha 500 g; hapukapsas 500 g; kartul 300 g; porgand 1 tk; sibul 1 tk; hapukoor 200 g *'],
  ['Tomatisupp', 30, 4, 'supp,taimne', 'purustatud tomatid/tomatikonserv 2 purk; sibul 1 tk; küüslauk 2 küünt -; koor/vahukoor 1 dl *; basiilik -'],
  ['Läätsesupp', 40, 4, 'supp,taimne', 'punased läätsed/läätsed 250 g; porgand 2 tk; sibul 1 tk; purustatud tomatid 1 purk; köömned -; sidrun 1 tk *'],
  ['Kõrvitsasupp', 45, 4, 'supp,taimne', 'kõrvits 1 kg; kartul 300 g; sibul 1 tk; koor/vahukoor 2 dl; ingver -; kõrvitsaseemned *'],
  ['Seenesupp', 40, 4, 'supp,taimne', 'seened/šampinjonid 400 g; kartul 400 g; sibul 1 tk; koor/vahukoor 2 dl; till -*'],
  ['Kapsasupp', 50, 6, 'supp,liha', 'sealiha 400 g; kapsas 600 g; kartul 400 g; porgand 1 tk; sibul 1 tk; loorberileht 2 tk -'],
  ['Brokolisupp', 30, 4, 'supp,taimne', 'brokoli 500 g; kartul 300 g; sibul 1 tk; koor/vahukoor 2 dl; juust 100 g *'],
  ['Ramen kanaga', 35, 4, 'supp,kana,maailm', 'kanafilee/kana 400 g; nuudlid 250 g; muna 4 tk *; kanapuljong 1 l; sojakaste 3 spl; roheline sibul -*; ingver -'],
  // ── KANA ──
  ['Kanapasta hapukoorekastmes', 30, 4, 'kana,pasta,lastele', 'pasta/makaron/spagett 400 g; kanafilee/kana 500 g; hapukoor 200 g; küüslauk 2 küünt -; riivjuust/juust 100 g *'],
  ['Kanatortillad', 25, 4, 'kana,maailm,lastele', 'tortillad/tortilla 1 pk; kanafilee/kana 400 g; tomat 2 tk *; kurk 1 tk *; riivjuust/juust 100 g *; hapukoor 200 g *'],
  ['Ahjukana kartulitega', 60, 4, 'kana,ahjuroog', 'kanakoivad/kana 1 kg; kartul 1 kg; küüslauk 3 küünt -; õli -; paprikapulber -'],
  ['Kanakarri riisiga', 35, 4, 'kana,maailm', 'kanafilee/kana 500 g; riis 300 g; kookospiim 1 purk; karripasta 2 spl; sibul 1 tk; paprika 1 tk'],
  ['Paneeritud kanašnitsel kartulipudruga', 40, 4, 'kana,lastele', 'kanafilee/kana 600 g; muna 2 tk; nisujahu/jahu 1 dl -; riivsai 2 dl; kartul 1 kg; piim 1 dl; või 30 g -'],
  ['Kana-köögiviljawok', 25, 4, 'kana,maailm', 'kanafilee/kana 500 g; riis/nuudlid 300 g; wokiköögiviljad/köögiviljasegu 500 g; sojakaste 3 spl; küüslauk 2 küünt -; ingver -'],
  ['Kanakoivad mee-sojakastmes', 50, 4, 'kana,ahjuroog,maailm', 'kanakoivad/kana 1 kg; mesi 3 spl -; sojakaste 4 spl; küüslauk 3 küünt -; riis 300 g'],
  ['Kana spinati-koorekastmes', 30, 4, 'kana', 'kanafilee/kana 500 g; spinat 150 g *; koor/vahukoor 2 dl; küüslauk 2 küünt -; riis/pasta 300 g; parmesan/juust 50 g *'],
  ['Kanapallid tomatikastmes', 40, 4, 'kana,lastele', 'kanahakkliha/kana 500 g; muna 1 tk; purustatud tomatid 1 purk; pasta/riis 300 g; sibul 1 tk *'],
  ['Kana-riisipada ahjus', 55, 4, 'kana,ahjuroog', 'kanakoivad/kana 800 g; riis 300 g; paprika 1 tk; sibul 1 tk; kanapuljong 6 dl; herned 150 g *'],
  ['Caesari salat kanaga', 25, 4, 'kana', 'kanafilee/kana 400 g; salat/rooma salat 1 tk; parmesan/juust 50 g *; krutoonid 1 pk *; caesari kaste 1 pudel *'],
  ['Kana fajitas', 30, 4, 'kana,maailm', 'kanafilee/kana 500 g; tortillad/tortilla 1 pk; paprika 2 tk; sibul 1 tk *; fajita maitsesegu 1 pk; hapukoor 200 g *; guacamole/avokaado *'],
  ['Kanakaste kartulitega', 35, 4, 'kana,lastele', 'kanafilee/kana 500 g; hapukoor 200 g; sibul 1 tk *; kartul 1 kg; nisujahu/jahu 1 spl -'],
  // ── LIHA ──
  ['Makaronid hakklihaga', 25, 4, 'liha,pasta,lastele', 'makaronid/pasta/makaron 400 g; hakkliha 500 g; sibul 1 tk *; või 20 g -; sool -'],
  ['Kotletid kartulipudruga', 45, 4, 'liha,lastele', 'hakkliha 500 g; muna/munad 1 tk; riivsai 3 spl -; sibul 1 tk; kartul 1 kg; piim 1 dl; või 30 g -'],
  ['Hakklihakaste kartulitega', 40, 4, 'liha', 'hakkliha 500 g; sibul 1 tk; hapukoor 200 g; nisujahu/jahu 1 spl -; kartul 1 kg'],
  ['Spagetid bolognese', 40, 4, 'liha,pasta,maailm,lastele', 'spagetid/spagett/pasta 400 g; hakkliha 500 g; purustatud tomatid/tomatikonserv 1 purk; sibul 1 tk; porgand 1 tk; parmesan/juust *'],
  ['Pelmeenid hapukoorega', 15, 4, 'liha,lastele', 'pelmeenid 800 g; hapukoor 200 g *; till -*'],
  ['Lasanje', 75, 6, 'liha,pasta,ahjuroog,maailm', 'lasanjeplaadid/pasta 250 g; hakkliha 500 g; purustatud tomatid 1 purk; sibul 1 tk; piim 5 dl; või 50 g -; nisujahu/jahu 3 spl -; riivjuust/juust 150 g'],
  ['Chili con carne', 45, 4, 'liha,maailm', 'hakkliha 500 g; punased oad/oad 1 purk; purustatud tomatid 1 purk; sibul 1 tk; paprika 1 tk; tšilli -; riis 300 g; hapukoor 200 g *'],
  ['Guljašš', 90, 4, 'liha', 'veiseliha/sealiha/veis 700 g; sibul 2 tk; paprika 1 tk; tomatipasta 2 spl; paprikapulber -; kartul/tatar 1 kg'],
  ['Veisehautis köögiviljadega', 120, 6, 'liha,ahjuroog', 'veiseliha/veis 800 g; kartul 600 g; porgand 3 tk; sibul 2 tk; puljongikuubik 1 tk -; tomatipasta 1 spl'],
  ['Seakaelakarbonaad ahjus', 50, 4, 'liha,ahjuroog', 'seakaelakarbonaad/sealiha 800 g; kartul 1 kg; sibul 1 tk *; õli -; sinep 1 spl -'],
  ['Šnitsel kartulisalatiga', 40, 4, 'liha', 'sealiha/šnitsel 600 g; muna 2 tk; riivsai 2 dl; kartul 800 g; hapukurk 3 tk *; majonees/hapukoor 200 g'],
  ['Lihapallid tomatikastmes', 45, 4, 'liha,lastele', 'hakkliha 500 g; muna 1 tk; riivsai 3 spl -; purustatud tomatid 1 purk; pasta/riis/kartul 400 g; sibul 1 tk *'],
  ['Kapsarullid', 90, 6, 'liha,ahjuroog', 'kapsas 1 tk; hakkliha 500 g; riis 150 g; sibul 1 tk; hapukoor 300 g; tomatipasta 2 spl'],
  ['Mulgipuder pekiga', 60, 4, 'liha', 'kartul 1 kg; tangud/kruubid 200 g; suitsupeekon/peekon 200 g; sibul 1 tk; piim 1 dl -'],
  ['Pikkpoiss', 70, 6, 'liha,ahjuroog,lastele', 'hakkliha 700 g; muna 4 tk; sibul 1 tk; riivsai 4 spl -; kartul 1 kg'],
  ['Ahjuribid', 120, 4, 'liha,ahjuroog', 'searibid/ribi 1,2 kg; barbecue kaste 1 pudel; kartul/ahjukartul 1 kg; kapsasalat/kapsas *'],
  ['Täidetud paprikad', 60, 4, 'liha,ahjuroog', 'paprika 4 tk; hakkliha 400 g; riis 100 g; purustatud tomatid 1 purk; riivjuust/juust 100 g *'],
  ['Hamburgerid', 30, 4, 'liha,maailm,lastele', 'hamburgerisaiad/sai 4 tk; veisehakkliha/hakkliha 600 g; juust/cheddar 4 viil *; salat 1 tk *; tomat 2 tk *; sibul 1 tk *; ketšup *; friikartulid 750 g *'],
  ['Tacod', 30, 4, 'liha,maailm,lastele', 'tacokestad/tortilla 1 pk; hakkliha 500 g; taco maitsesegu 1 pk; salat *; tomat 2 tk *; riivjuust/juust 100 g *; hapukoor 200 g *'],
  ['Sealiha-köögiviljawok', 25, 4, 'liha,maailm', 'sealiha 500 g; wokiköögiviljad/köögiviljasegu 500 g; nuudlid/riis 300 g; sojakaste 3 spl; küüslauk 2 küünt -'],
  ['Viinerid kartulipudruga', 20, 4, 'liha,lastele', 'viinerid 8 tk; kartul 1 kg; piim 1 dl; või 30 g -; kurk 1 tk *'],
  ['Hakklihapirukas', 60, 6, 'liha,ahjuroog,lastele', 'lehttainas 1 pk; hakkliha 500 g; sibul 1 tk; muna 2 tk; riivjuust/juust 100 g'],
  ['Pasta carbonara', 25, 4, 'liha,pasta,maailm', 'spagetid/spagett/pasta 400 g; peekon 200 g; muna 3 tk; parmesan/juust 80 g; must pipar -'],
  ['Praetud maks hapukoorekastmes', 30, 4, 'liha', 'maks/sea maks 500 g; sibul 2 tk; hapukoor 200 g; kartul 1 kg; nisujahu/jahu 2 spl -'],
  ['Verivorst ahjukartuliga', 45, 4, 'liha,ahjuroog', 'verivorst 800 g; kartul 1 kg; pohlamoos/moos *; hapukoor *'],
  ['Kartulipada hakklihaga', 60, 4, 'liha,ahjuroog,lastele', 'kartul 1 kg; hakkliha 500 g; sibul 1 tk; koor/vahukoor 3 dl; riivjuust/juust 150 g'],
  ['Pitsa', 40, 4, 'liha,ahjuroog,maailm,lastele', 'pitsapõhi 2 tk; tomatikaste 1 purk; mozzarella/juust 250 g; sink 150 g *; seened 150 g *; paprika 1 tk *'],
  // ── KALA ──
  ['Ahjulõhe riisiga', 35, 4, 'kala,ahjuroog', 'lõhefilee/lõhe 500 g; riis 300 g; sidrun 1 tk -; kurk 1 tk *'],
  ['Kalapulgad kartulipudruga', 30, 4, 'kala,lastele', 'kalapulgad 1 pk; kartul 1 kg; piim 1 dl; või 30 g -; kurk 1 tk *'],
  ['Praetud räim kartulitega', 35, 4, 'kala', 'räimefilee/räim 600 g; nisujahu/jahu 1 dl -; kartul 1 kg; hapukoor 200 g *; till -*'],
  ['Tursk ahjuköögiviljadega', 40, 4, 'kala,ahjuroog', 'tursafilee/tursk 600 g; kartul 600 g; porgand 2 tk; suvikõrvits 1 tk; sidrun 1 tk -; õli -'],
  ['Kalakotletid', 35, 4, 'kala,lastele', 'kalahakkliha/kala 500 g; muna 1 tk; sibul 1 tk; riivsai 3 spl -; kartul 1 kg'],
  ['Lõhe-spinatipasta', 25, 4, 'kala,pasta', 'pasta/spagett 400 g; lõhefilee/lõhe 300 g; spinat 100 g *; koor/vahukoor 2 dl; sidrun 1 tk -'],
  ['Tuunikalapasta', 20, 4, 'kala,pasta', 'pasta 400 g; tuunikala 2 purk; purustatud tomatid 1 purk; sibul 1 tk *; oliivid *'],
  ['Krevetiwok nuudlitega', 20, 4, 'kala,maailm', 'krevetid 400 g; nuudlid 250 g; wokiköögiviljad/köögiviljasegu 400 g; sojakaste 3 spl; küüslauk 2 küünt -'],
  ['Forell ahjus kartulitega', 40, 4, 'kala,ahjuroog', 'forell/vikerforell 700 g; kartul 1 kg; sidrun 1 tk -; till -*; või 30 g -'],
  // ── TAIMNE ──
  ['Köögiviljakarri kikerhernestega', 35, 4, 'taimne,maailm', 'kikerherned 2 purk; kookospiim 1 purk; karripasta 2 spl; bataat/kartul 500 g; spinat 100 g *; riis 300 g'],
  ['Seenerisoto', 40, 4, 'taimne,maailm', 'risotoriis/riis 300 g; seened/šampinjonid 300 g; sibul 1 tk; köögiviljapuljong/puljong 1 l; parmesan/juust 60 g; või 30 g -'],
  ['Ahjuköögiviljad halloumiga', 40, 4, 'taimne,ahjuroog', 'halloumi/juust 250 g; kartul/bataat 600 g; paprika 2 tk; suvikõrvits 1 tk; punane sibul/sibul 1 tk *; õli -'],
  ['Juustune makaronivorm', 45, 4, 'taimne,pasta,ahjuroog,lastele', 'makaronid/pasta 400 g; piim 5 dl; riivjuust/juust 200 g; või 40 g -; nisujahu/jahu 3 spl -'],
  ['Omlett', 15, 2, 'taimne,lastele', 'munad/muna 4 tk; piim 1 dl; sink 100 g *; tomat 1 tk *'],
  ['Pannkoogid moosiga', 30, 4, 'taimne,lastele', 'nisujahu/jahu 250 g; muna/munad 3 tk; piim 0,5 l; moos *; õli -'],
  ['Kohupiimapannkoogid', 30, 4, 'taimne,lastele', 'kohupiim 400 g; muna 2 tk; nisujahu/jahu 1 dl; suhkur 2 spl -; hapukoor *; moos *'],
  ['Riisipuder', 30, 4, 'taimne,lastele', 'puuriis/riis 200 g; piim 1 l; või 20 g -; moos *'],
  ['Mannapuder', 15, 4, 'taimne,lastele', 'manna 1 dl; piim 1 l; suhkur 2 spl -; moos *'],
  ['Pasta pesto ja kirsstomatitega', 20, 4, 'taimne,pasta,maailm', 'pasta 400 g; pesto 1 purk; kirsstomatid/tomat 250 g; parmesan/juust 50 g *'],
  ['Falafel pitaga', 35, 4, 'taimne,maailm', 'falafel/kikerherned 400 g; pitaleib/pita 4 tk; kurk 1 tk *; tomat 2 tk *; jogurt/küüslaugukaste 200 g *'],
  ['Kartulipannkoogid', 35, 4, 'taimne,lastele', 'kartul 1 kg; muna 2 tk; nisujahu/jahu 3 spl -; sibul 1 tk *; hapukoor 200 g *'],
  ['Spinatilasanje', 70, 6, 'taimne,pasta,ahjuroog', 'lasanjeplaadid/pasta 250 g; spinat 400 g; kodujuust/kohupiim 400 g; riivjuust/juust 150 g; purustatud tomatid 1 purk'],
  ['Hautatud kapsas kartulitega', 50, 4, 'taimne', 'kapsas 1 kg; porgand 1 tk; sibul 1 tk; tomatipasta 1 spl; kartul 1 kg']
];

function loeKoostisosa(s) {
  const tok = String(s).trim().split(/\s+/);
  const margid = { liit: false, eraldatav: false, pohi: true };
  while (tok.length && /^[~*\-]+$/.test(tok[tok.length - 1])) {
    const m = tok.pop();
    if (m.includes('~')) margid.liit = true;
    if (m.includes('*')) margid.eraldatav = true;
    if (m.includes('-')) margid.pohi = false;
  }
  let kogus = null, yhik = '';
  const iNum = tok.findIndex((t, i) => i > 0 && /^\d+(?:[.,]\d+)?$/.test(t));
  let nimiOsa = tok;
  if (iNum > 0) {
    kogus = parseFloat(tok[iNum].replace(',', '.'));
    yhik = tok[iNum + 1] && !/\//.test(tok[iNum + 1]) ? tok[iNum + 1] : '';
    nimiOsa = tok.slice(0, iNum);
  }
  const osad = nimiOsa.join(' ').split('/').map(x => x.trim()).filter(Boolean);
  const nimi = osad[0];
  const vasted = osad.slice(1);
  if (LIIT_SONAD.some(w => nimi.toLowerCase().includes(w))) margid.liit = true;
  return Object.assign({ nimi, kogus, yhik, vasted }, margid);
}
const JUHISED = require('./pere-retseptid');
function roog(r) {
  return { nimi: r[0], juhis: (JUHISED[r[0]] || []).join('\n') || null, aeg_min: r[1], portsjonid: r[2], kategooriad: r[3].split(','), koostis: r[4].split(';').map(loeKoostisosa).filter(k => k.nimi) };
}
const KATALOOG = ROAD.map(roog);

module.exports = { KATALOOG, KATALOOG_VERSIOON, LIIT_SONAD, loeKoostisosa };
