// Viktoriini Exceli/CSV impordi test erinevate tabelikujudega (andmebaasi pole vaja):
//   node test/viktoriin-import.test.js
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://localhost/olematu';
const assert = require('assert');
const ExcelJS = require('exceljs');
const { _test: { parsiLehed, loeCsv, loeExcel } } = require('../routes/viktoriin');
let n = 0;
const ok = t => { n++; console.log('✓', t); };
async function xlsx(lehed) {
  const wb = new ExcelJS.Workbook();
  for (const [nimi, read] of lehed) { const ws = wb.addWorksheet(nimi); read.forEach(r => ws.addRow(r)); }
  return loeExcel(await wb.xlsx.writeBuffer());
}
const oigeTekst = k => k.vastused[k.oige];

(async () => {
  // 1. Näidisfaili kuju
  let r = parsiLehed(await xlsx([['Küsimused', [
    ['Küsimus', 'A', 'B', 'C', 'D', 'Õige (A–D)', 'Aeg (s)', 'Valdkond'],
    ['Mis on Eesti pealinn?', 'Tartu', 'Tallinn', 'Pärnu', 'Narva', 'B', 20, 'Geograafia'],
    ['Suur Munamägi on kõrgeim.', 'Õige', 'Vale', '', '', 'A', 15, 'Loodus'],
    ['Kaks varianti', 'Jah', 'Ei', '', '', 'b', '', '']]]]));
  assert.strictEqual(r.kysimused.length, 3);
  assert.deepStrictEqual([r.kysimused[0].oige, r.kysimused[0].aeg, r.kysimused[0].valdkond], [1, 20, 'Geograafia']);
  assert.ok(r.kysimused[1].tyyp === 'oigevale' && r.kysimused[1].oige === 0);
  assert.ok(r.kysimused[2].vastused.length === 2 && r.kysimused[2].oige === 1 && r.kysimused[2].aeg === 20);
  assert.strictEqual(r.hoiatused.length, 0);
  ok('näidisfail: A–D, õige täht, aeg, valdkond, õige/vale');

  // 2. Õige vastus + valed vastused eraldi veergudes -> segatakse, õige leitakse üles
  r = parsiLehed(await xlsx([['Leht1', [
    ['Nr', 'Küsimus', 'Õige vastus', 'Vale vastus 1', 'Vale vastus 2', 'Vale vastus 3', 'Teema'],
    [1, 'Mis on Eesti rahvuslill?', 'Rukkilill', 'Karikakar', 'Moon', 'Kullerkupp', 'Loodus'],
    [2, 'Kas Tallinn on pealinn?', 'Tõene', 'Väär', '', '', 'Geo']]]]));
  assert.strictEqual(oigeTekst(r.kysimused[0]), 'Rukkilill');
  assert.strictEqual(r.kysimused[0].vastused.length, 4);
  assert.strictEqual(r.kysimused[0].valdkond, 'Loodus');
  assert.ok(r.kysimused[1].tyyp === 'oigevale' && r.kysimused[1].oige === 0);
  let kohad = new Set();
  for (let i = 0; i < 30; i++) kohad.add(parsiLehed(await xlsx([['L', [['Küsimus', 'Õige vastus', 'Vale 1', 'Vale 2', 'Vale 3'], ['x', 'ÕIGE', 'v1', 'v2', 'v3']]]])).kysimused[0].oige);
  assert.ok(kohad.size >= 3, 'õige vastus ei ole alati samal kohal');
  ok('„Õige vastus“ + „Vale vastus“ veerud: variandid segatakse, õige jääb õigeks');

  // 3. Päiseta tabel
  r = parsiLehed(await xlsx([['L', [
    ['Mitu jalga on ämblikul?', '6', '8', '10', '', 'B', 30],
    ['Mis värvi on taevas?', 'Sinine', 'Roheline', '', '', 1, 10]]]]));
  assert.deepStrictEqual(r.kysimused.map(k => [k.oige, k.aeg, k.vastused.length]), [[1, 30, 3], [0, 10, 2]]);
  ok('päiseta tabel: küsimus, variandid, õige täht/number, aeg');

  // 4. A–D veerud + õige vastus tekstina
  r = parsiLehed(await xlsx([['L', [
    ['Küsimus', 'Vastus A', 'Vastus B', 'Vastus C', 'Vastus D', 'Õige vastus'],
    ['Mis on 2+2?', '3', '4', '5', '22', '4']]]]));
  assert.deepStrictEqual([r.kysimused[0].oige, r.kysimused[0].vastused], [1, ['3', '4', '5', '22']]);
  ok('A–D veerud + „Õige vastus“ tekstina: leitakse õige variant');

  // 5. Mitu lehte -> lehe nimi on valdkond
  r = parsiLehed(await xlsx([
    ['Sport', [['Küsimus', 'A', 'B', 'Õige'], ['Mitu mängijat on jalgpallimeeskonnas?', '10', '11', 'B']]],
    ['Muusika', [['Küsimus', 'A', 'B', 'Õige'], ['Kes laulis „Thriller“?', 'Prince', 'Michael Jackson', 'B']]]]));
  assert.deepStrictEqual(r.kysimused.map(k => k.valdkond), ['Sport', 'Muusika']);
  ok('mitu lehte: lehe nimi = valdkond');

  // 6. CSV semikoolonitega (eesti Excel) + BOM + jutumärgid
  r = parsiLehed(loeCsv('\uFEFFKüsimus;A;B;C;Õige;Valdkond\n"Mis on ""pealinn""?";Tartu;Tallinn;Pärnu;B;Geo\r\nTühja õigega;x;y;;;Geo\n'));
  assert.strictEqual(r.kysimused[0].tekst, 'Mis on "pealinn"?');
  assert.strictEqual(r.kysimused[0].oige, 1);
  assert.strictEqual(r.kysimused[1].oige, null);
  assert.ok(r.hoiatused.some(h => /rida 3: õiget vastust ei leitud/.test(h)));
  ok('CSV (semikoolon, BOM, jutumärgid); puuduv õige vastus -> hoiatus reaga');

  // 8. Ralfi kuju: pealkirjarida, Nr | Voor | Küsimus | A–D | Õige vastus (tekst) | Aeg (s)
  r = parsiLehed(await xlsx([['Viktoriin', [
    ['38 mänguvalmis küsimust. Õige vastus on veerus I. Perevoor on eraldi lehel.'],
    ['Nr', 'Voor', 'Küsimus', 'A', 'B', 'C', 'D', 'Õige vastus', 'Aeg (s)'],
    [1, 'Jõulud ja popkultuur', 'Mis kuupäeval on jõululaupäev?', '23. detsembril', '24. detsembril', '25. detsembril', '26. detsembril', '24. detsembril', 10],
    [5, 'Jõulud ja popkultuur', 'Mitu küünalt on tavalisel advendipärjal?', 3, 4, 5, 6, 4, 20],
    [11, 'Sport', 'Mitu mängijat on korvpallis ühest võistkonnast korraga väljakul?', 4, 6, 7, 5, 5, 10],
    [16, 'Sport', 'Mis kuupäevadel toimub Euroopa Discgolfi festival?', '8-10.juuni', '23-24.juuni', '9-11.juuli', '22-24.juuli', '9-11.juuli', 20]]]]));
  assert.deepStrictEqual(r.kysimused.map(k => [k.valdkond, oigeTekst(k), k.aeg]), [
    ['Jõulud ja popkultuur', '24. detsembril', 10], ['Jõulud ja popkultuur', '4', 20], ['Sport', '5', 10], ['Sport', '9-11.juuli', 20]]);
  assert.strictEqual(r.hoiatused.length, 0, r.hoiatused.join('; '));
  ok('Ralfi tabel: Voor = valdkond, „Õige vastus“ tekstina (ka numbrid 4 ja 5), aeg');

  // 9. Pildi veerg (allalaaditud fail): pilt jääb alles, võõras aadress ei lähe läbi
  r = parsiLehed(await xlsx([['L', [
    ['Nr', 'Voor', 'Küsimus', 'A', 'B', 'C', 'D', 'Õige vastus', 'Aeg (s)', 'Pilt'],
    [1, 'Tunne sugulast', 'Kes on pildil?', 'Mari', 'Kati', '', '', 'Kati', 20, 'https://res.cloudinary.com/demo/image/upload/v1/royal/abc.jpg'],
    [2, 'Sport', 'Võõras pilt', 'a', 'b', '', '', 'a', 20, 'https://kuri.example/x.jpg']]]]));
  assert.strictEqual(r.kysimused[0].pilt, 'https://res.cloudinary.com/demo/image/upload/v1/royal/abc.jpg');
  assert.deepStrictEqual([r.kysimused[0].oige, r.kysimused[0].vastused], [1, ['Mari', 'Kati']]);
  assert.strictEqual(r.kysimused[1].pilt, '');
  ok('pildi veerg: pilt jääb alles, ainult Cloudinary aadressid');

  // 7. 60 küsimust
  const read = [['Küsimus', 'A', 'B', 'C', 'D', 'Õige']];
  for (let i = 1; i <= 60; i++) read.push(['Küsimus ' + i, 'a', 'b', 'c', 'd', 'ABCD'[i % 4]]);
  r = parsiLehed(await xlsx([['L', read]]));
  assert.strictEqual(r.kysimused.length, 60);
  assert.ok(r.kysimused.every((k, i) => k.oige === (i + 1) % 4));
  ok('60 küsimust korraga');

  console.log(`\nKõik ${n} impordi testi läbisid.`);
  process.exit(0);
})().catch(e => { console.error('✗', e); process.exit(1); });
