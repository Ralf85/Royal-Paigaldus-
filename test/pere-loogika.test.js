// Käivita: node test/pere-loogika.test.js — „Mis meil puudu on?“ loogika kontroll (ei vaja andmebaasi).
const assert = require('assert');
const P = require('../public/pere-loogika');
let n = 0; const t = (nimi, f) => { f(); n++; console.log('✓', nimi); };

t('„piim 2 l“', () => assert.deepStrictEqual(P.loeRida('piim 2 l'), { nimi: 'Piim', kogus: 2, yhik: 'l', markus: '' }));
t('„2l piima“ ja „1,5 kg kartuleid“', () => {
  assert.deepStrictEqual(P.loeRida('2l piima'), { nimi: 'Piima', kogus: 2, yhik: 'l', markus: '' });
  assert.deepStrictEqual(P.loeRida('1,5 kg kartuleid'), { nimi: 'Kartuleid', kogus: 1.5, yhik: 'kg', markus: '' });
});
t('kogus ja ühik valikulised, märkus sulgudes', () => {
  assert.deepStrictEqual(P.loeRida('leib'), { nimi: 'Leib', kogus: null, yhik: '', markus: '' });
  assert.deepStrictEqual(P.loeRida('munad 10'), { nimi: 'Munad', kogus: 10, yhik: '', markus: '' });
  assert.deepStrictEqual(P.loeRida('juust 300g (viilutatud)'), { nimi: 'Juust', kogus: 300, yhik: 'g', markus: 'viilutatud' });
  assert.deepStrictEqual(P.loeRida('- sidrun x2'), { nimi: 'Sidrun', kogus: 2, yhik: '', markus: '' });
});
t('mitu rida korraga', () => {
  const r = P.loeRead('Poodi:\npiim 2 l\n\n• leib\n3 pk võid; banaanid');
  assert.deepStrictEqual(r.map(x => x.nimi), ['Piim', 'Leib', 'Võid', 'Banaanid']);
});
t('kategooriad, tundmatu -> Muu, pere parandus eelistatud', () => {
  assert.strictEqual(P.kategooria('Piim'), 'Piimatooted ja munad');
  assert.strictEqual(P.kategooria('Kanafilee'), 'Liha ja kala');
  assert.strictEqual(P.kategooria('Rukkileib'), 'Leib ja saiad');
  assert.strictEqual(P.kategooria('Vidin'), 'Muu');
  assert.strictEqual(P.kategooria('Vidin', { vidin: 'Majapidamine' }), 'Majapidamine');
});
t('kontrollivahemik: „Kontrolli“, mitte „Otsas“', () => {
  const nyyd = Date.parse('2026-12-21T12:00:00Z');
  const r = { olek: 'olemas', kontroll_paevi: 3, viimati_kontrollitud: '2026-12-17T10:00:00Z' };
  assert.strictEqual(P.varuOlek(r, nyyd), 'kontrolli');
  assert.strictEqual(P.varuOlek(Object.assign({}, r, { viimati_kontrollitud: '2026-12-20T10:00:00Z' }), nyyd), 'olemas');
  assert.strictEqual(P.varuOlek({ olek: 'otsas' }, nyyd), 'otsas');
  assert.strictEqual(P.varuOlek({ olek: 'olemas' }, nyyd), 'olemas');
});
t('sagedus: kord kahe nädala jooksul, tehtud eile -> täis', () => {
  const s = P.sagedusSeis('1k2', ['2026-12-20'], '2026-12-21');
  assert.strictEqual(s.tais, true); assert.strictEqual(s.jargmine, '2027-01-03');
  assert.strictEqual(P.sagedusSeis('1k2', ['2026-12-06'], '2026-12-21').tais, false);
  assert.strictEqual(P.sagedusSeis('2n', ['2026-12-19'], '2026-12-21').tais, false);
  assert.strictEqual(P.sagedusSeis('2n', ['2026-12-16', '2026-12-19'], '2026-12-21').tais, true);
  assert.strictEqual(P.sagedusSeis('piiranguta', ['2026-12-21', '2026-12-21'], '2026-12-21').tais, false);
});
const makaronid = { id: 1, nimi: 'Makaronid hakklihaga', aeg_min: 25, sagedus: '1k2', tehtud: [], koostis: [
  { nimi: 'makaronid', kogus: 400, yhik: 'g' }, { nimi: 'hakkliha', kogus: 500, yhik: 'g' },
  { nimi: 'sibul', kogus: 1, yhik: 'tk', eraldatav: true }, { nimi: 'või', kogus: 20, yhik: 'g', pohi: false }] };
const supp = { id: 2, nimi: 'Kanasupp', aeg_min: 50, sagedus: 'piiranguta', tehtud: [], koostis: [
  { nimi: 'kanakoivad' }, { nimi: 'kartul' }, { nimi: 'puljongikuubik', liit: true }] };
const omlett = { id: 3, nimi: 'Omlett', aeg_min: 15, sagedus: 'piiranguta', tehtud: ['2026-12-01'], koostis: [{ nimi: 'munad' }, { nimi: 'piim' }] };
t('range välistus: gluteen välistab makaronid, piim välistab omleti', () => {
  assert.strictEqual(P.roaSobivus(makaronid, [{ nimi: 'Lauren', ei_tohi: 'gluteen' }]).olek, 'valistatud');
  assert.strictEqual(P.roaSobivus(omlett, [{ nimi: 'Gren', ei_tohi: ['laktoos'] }]).olek, 'valistatud');
  assert.strictEqual(P.roaSobivus(omlett, [{ nimi: 'Gren', ei_tohi: [] }]).olek, 'sobib');
});
t('kontrollimata liittoode + allergia -> ei paku sobivana', () => {
  assert.strictEqual(P.roaSobivus(supp, [{ nimi: 'Lauren', ei_tohi: 'seller' }]).olek, 'kinnitamata');
  assert.strictEqual(P.roaSobivus(supp, [{ nimi: 'Ralf' }]).olek, 'sobib');
  const kontrollitud = Object.assign({}, supp, { koostis: [{ nimi: 'kanakoivad' }, { nimi: 'puljongikuubik', liit: true, kontrollitud: true, sisaldab: ['seller'] }] });
  assert.strictEqual(P.roaSobivus(kontrollitud, [{ nimi: 'Lauren', ei_tohi: 'seller' }]).olek, 'valistatud');
  assert.strictEqual(P.roaSobivus(kontrollitud, [{ nimi: 'Lauren', ei_tohi: 'gluteen' }]).olek, 'sobib');
});
t('„Ei meeldi“ eraldatav -> kohandus, mitte teine õhtusöök', () => {
  const s = P.roaSobivus(makaronid, [{ nimi: 'Gren', ei_meeldi: 'sibul' }]);
  assert.strictEqual(s.olek, 'sobib'); assert.deepStrictEqual(s.kohandused, ['Serveeri sibul eraldi (Gren)']);
});
t('TEST 3: lemmik + sagedus täis -> ei tule soovitustesse, käsitsi saab', () => {
  const lapsed = [{ nimi: 'Gren', lemmikud: ['Makaronid hakklihaga'] }, { nimi: 'Lauren', lemmikud: ['Makaronid hakklihaga'] }];
  const enne = P.soovitused([makaronid, supp, omlett], lapsed, { tana: '2026-12-21' });
  assert.strictEqual(enne.soovitused[0].roog.nimi, 'Makaronid hakklihaga'); assert.strictEqual(enne.soovitused[0].silt, 'Pere lemmik');
  const parast = P.soovitused([Object.assign({}, makaronid, { tehtud: ['2026-12-20'] }), supp, omlett], lapsed, { tana: '2026-12-21' });
  assert.ok(!parast.soovitused.some(s => s.roog.id === 1));
  const m = parast.koik.find(i => i.roog.id === 1);
  assert.strictEqual(m.olek, 'sagedus_tais'); assert.strictEqual(m.kasitsi, true);
  assert.ok(parast.soovitused.length <= 3);
});
t('range välistusega rooga ei saa ka käsitsi', () => {
  const r = P.soovitused([makaronid], [{ nimi: 'Lauren', ei_tohi: 'gluteen' }], { tana: '2026-12-21' });
  assert.strictEqual(r.soovitused.length, 0); assert.strictEqual(r.koik[0].kasitsi, false);
});
t('koostisosa olek: pasta olemas, hapukoor kontrolli, kana puudu', () => {
  const nyyd = Date.parse('2026-12-21T12:00:00Z');
  const varu = [{ nimi: 'Pasta', olek: 'olemas', kogus: 500, yhik: 'g' },
    { nimi: 'Hapukoor', olek: 'olemas', kontroll_paevi: 3, viimati_kontrollitud: '2026-12-15T10:00:00Z' }];
  assert.strictEqual(P.koostisOlek({ nimi: 'pasta', kogus: 400 }, varu, nyyd).olek, 'olemas');
  const h = P.koostisOlek({ nimi: 'hapukoor', kogus: 200 }, varu, nyyd);
  assert.strictEqual(h.olek, 'kontrolli'); assert.strictEqual(h.kysi, true);
  assert.strictEqual(P.koostisOlek({ nimi: 'kanafilee', vasted: ['kana'] }, varu, nyyd).olek, 'puudu');
  const teadmata = P.koostisOlek({ nimi: 'pasta', kogus: 400 }, [{ nimi: 'Pasta', olek: 'olemas' }], nyyd);
  assert.strictEqual(teadmata.olek, 'olemas'); assert.strictEqual(teadmata.kysi, true);
});
console.log(`\n${n} testi läbitud`);
