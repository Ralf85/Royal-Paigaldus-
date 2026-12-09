// NALJAD, mis saadetakse telefoni teavitusena (dets 2026):
//   * NADALAVAHETUS — laupäeval kell 11:00 Cramo ja Lidli töötajatele (vt meeldetuletused.js)
//   * PADEL — mängupäeva hommikul kell 8 trenni meeldetuletuse lõpus (vt routes/padel.js)
// Lehel nähtavad (päkapiku) naljad on failis public/kuupilt.js. Uue nalja lisamiseks kirjuta rida juurde.
const NADALAVAHETUS = [
  'Miks Ralf kirjutas kettale oma nime? Et mets teaks, kellele tagasi saata.',
  'Doktor: „Te peate rohkem puhkama.“ Paigaldaja: „Mis objekti alla ma need tunnid kirja panen?“',
  'Ralf lubas terve päeva puhata. Viie minuti pärast oli äpis uus nupp.',
  'Optimist: klaas on pooltäis. Pessimist: klaas on pooltühi. Paigaldaja: klaas on 2 mm viltu.',
  'Mitu paigaldajat on vaja, et pirn vahetada? Üks. Ja Ralf, kes ütleb: „Teeme kiiresti ära.“',
  'Haamer käis psühholoogi juures. Kurtis, et näeb igal pool naelu.',
  'Ralf proovis telefonivaba päeva. See kestis ühe liftisõidu.',
  'Eesti kõige haruldasem loom? 10 mm padrun vabas looduses.',
  'Ralfi padelitaktika: karju „MINU!“ ja astu eest ära.',
  '„Pane kodus ka riiul seina.“ „Ei saa, see objekt pole äpis.“',
  'Vatupass jäi pensionile. Nüüd on elu tasakaalus.',
  '„Kaua läheb?“ „Tunnike.“ Kõik teavad, mis see tähendab.',
  'Ralf tegi ise süüa. Suitsuandur plaksutas püsti seistes.',
  'Panin kapi kokku ilma juhendita. Väga ilus laud tuli.',
  'Puhkepäeval on lubatud ainult üks tööriist: telekapult.',
  'Ralf küsis, kas keegi laupäeval saab. Kogu Eestis kadus levi.',
  'Mõõdulint helistas. Küsis, miks sa ta jälle objektile maha jätsid.',
  'Ralf läks viieks minutiks diivanile. Diivan on nüüd püsiobjekt.',
  'Kui pühapäeval tekib tahtmine midagi puurida, heida pikali. Läheb üle.',
  'Teip parandab kõik. Mida teip ei paranda, seda Ralf nimetab lisatööks.'
];
const PADEL = [
  'Ralf ütleb, et pall oli sees. Pall oli Saues.',
  'Ralf harjutas terve nädala. Vabandusi.',
  'Edetabel ei valeta. Sellepärast Ralf seda ei vaata.',
  'Hoiatus: Ralfil on uus löök. Suunda sellel veel pole.',
  'Kaotajad toovad joogid. Ralf, võta rahakott kaasa.',
  'Ilmateade: sees kuiv, Ralfi servil hoovihm.',
  'Kui sa ei tea, mida lüüa, löö lob. Kui tead, löö ikka lob.',
  'Ralf tegi äpi, mis paarid ise segab. Nüüd süüdistab äppi.',
  'Reket, tossud, vabandused. Kõik kaasas?',
  'Klaas on täna su sõber. Paariline ehk ka.',
  'Kes täna Ralfiga paaris on, sellele jõudu ja tervist.',
  'Padel on nagu tennis, aga Ralfil on rohkem seinu, mida süüdistada.'
];
// Järjest, ilma kordusteta: number (nt päeva või nädala järjekord) määrab nalja.
function vali(loend, nr) { return loend[((nr % loend.length) + loend.length) % loend.length]; }
// Mitmes päev alates 1970 (kuupäev 'YYYY-MM-DD')
function paevaNr(kuupaev) { return Math.floor(Date.parse(kuupaev + 'T00:00:00Z') / 86400000); }

module.exports = {
  nadalavahetuseNali: kuupaev => vali(NADALAVAHETUS, Math.floor(paevaNr(kuupaev) / 7)),
  // Mängupäevi on nädalas kaks (E ja K) — nädal × 2 + kumb pool, et kaks järjestikust trenni ei saaks sama nalja
  padeliNali: kuupaev => { const d = paevaNr(kuupaev); return vali(PADEL, Math.floor((d + 3) / 7) * 2 + ((d + 3) % 7 >= 2 ? 1 : 0)); },
  NADALAVAHETUS, PADEL
};
