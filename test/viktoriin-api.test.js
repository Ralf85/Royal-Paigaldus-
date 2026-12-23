// Viktoriini API läbitest. AINULT lokaalse arendusserveri vastu (loob testandmeid, sh testtöötajad):
//   DATABASE_URL=postgres://... BASE=http://localhost:8099 ADMIN_PIN=1234 node test/viktoriin-api.test.js
// NB: viimane plokk lukustab selle IP valede PIN-ide tõttu 10 minutiks (taaskäivita server, et lukk kaoks).
const assert = require('assert');
const { Pool } = require('pg');
const BASE = process.env.BASE || 'http://localhost:8099';
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE)) { console.error('Ainult lokaalses keskkonnas!'); process.exit(1); }
const db = new Pool({ connectionString: process.env.DATABASE_URL });
let n = 0;
const ok = (nimi) => { n++; console.log('✓', nimi); };
const oota = ms => new Promise(r => setTimeout(r, ms));
async function req(meetod, tee, keha, pais) {
  const h = Object.assign({}, pais || {});
  let body;
  if (keha !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(keha); }
  const r = await fetch(BASE + tee, { method: meetod, headers: h, body });
  const t = await r.text();
  try { return Object.assign(JSON.parse(t), { _s: r.status }); } catch (e) { return { _s: r.status, _t: t }; }
}
const S = tok => (m, t, k) => req(m, '/api/viktoriin' + t, k, { 'x-session-token': tok });
const P = tok => (m, t, k) => req(m, '/api/viktoriin' + t, k, { 'x-vk-mangija': tok });

(async () => {
  const adminTok = (await req('POST', '/api/auth/admin-login', { pin: process.env.ADMIN_PIN || '1234' })).token;
  assert.ok(adminTok, 'admini sisselogimine');
  const A = S(adminTok);

  // ── Õigused: töötaja ilma loata ei pääse, loaga näeb ainult oma ──
  const suf = Math.floor(Math.random() * 1e6);
  const w1 = (await db.query(`INSERT INTO workers (nimi, pin) VALUES ($1,$2) RETURNING id`, ['Liis Test ' + suf, 'L' + suf])).rows[0].id;
  const w2 = (await db.query(`INSERT INTO workers (nimi, pin) VALUES ($1,$2) RETURNING id`, ['Teine Test ' + suf, 'T' + suf])).rows[0].id;
  const t1 = (await req('POST', '/api/auth/login', { pin: 'L' + suf })).token;
  const t2 = (await req('POST', '/api/auth/login', { pin: 'T' + suf })).token;
  const W1 = S(t1), W2 = S(t2);
  assert.strictEqual((await W1('GET', '/viktoriinid'))._s, 401);
  assert.strictEqual((await W1('GET', '/kontroll')).lubatud, false);
  ok('töötaja ilma viktoriini loata ei pääse ligi');
  await A('POST', '/admin/lubatud/' + w1, { lubatud: true });
  await A('POST', '/admin/lubatud/' + w2, { lubatud: true });
  assert.strictEqual((await W1('GET', '/kontroll')).lubatud, true);
  const oma = await W1('POST', '/viktoriinid', { nimi: 'Liisi test' });
  assert.ok(oma.ok);
  let l1 = await W1('GET', '/viktoriinid');
  assert.ok(l1.viktoriinid.some(v => v.id === oma.id) && l1.viktoriinid.some(v => v.naidis));
  const l2 = await W2('GET', '/viktoriinid');
  assert.ok(!l2.viktoriinid.some(v => v.id === oma.id));
  assert.strictEqual((await W2('GET', '/viktoriinid/' + oma.id))._s, 403);
  assert.ok((await A('GET', '/viktoriinid')).viktoriinid.some(v => v.id === oma.id));
  ok('lubatud töötaja näeb oma + näidist, teine töötaja Liisi viktoriini ei näe, admin näeb kõiki');

  // ── Mustand: salvestus, versioon, puudulik küsimus ei lase alustada ──
  let v = await W1('GET', '/viktoriinid/' + oma.id);
  let s1 = await W1('PUT', '/viktoriinid/' + oma.id, { nimi: 'Liisi test', versioon: v.versioon,
    kysimused: [{ tyyp: 'valik', tekst: 'Mitu?', vastused: ['1', '2', ''], oige: null, aeg: 5 }] });
  assert.ok(s1.ok && s1.probleemid.length >= 2);
  assert.strictEqual((await W1('PUT', '/viktoriinid/' + oma.id, { nimi: 'x', versioon: v.versioon, kysimused: [] }))._s, 409);
  const alg = await W1('POST', '/viktoriinid/' + oma.id + '/alusta', {});
  assert.strictEqual(alg._s, 400); assert.ok(alg.probleemid.some(p => /õige vastus/.test(p)));
  ok('mustand salvestub, vana versioon -> 409, puuduliku viktoriiniga mängu ei käivitata');
  const s2 = await W1('PUT', '/viktoriinid/' + oma.id, { nimi: 'Liisi test', versioon: s1.versioon, kysimushulk: 1,
    kysimused: [{ tyyp: 'valik', tekst: 'Mitu jalga on koeral?', vastused: ['2', '4', '6'], oige: 1, aeg: 5 },
                { tyyp: 'oigevale', tekst: 'Maa on ümmargune.', vastused: ['x', 'y'], oige: 0, aeg: 5 }] });
  assert.ok(s2.ok && !s2.probleemid.length);
  assert.deepStrictEqual(s2.kysimused[1].vastused, ['Õige', 'Vale']);
  ok('õige/vale kiirvalik: variandid alati Õige / Vale');

  // ── Mäng ──
  const m = await W1('POST', '/viktoriinid/' + oma.id + '/alusta', { ajaboonus: false });
  assert.ok(m.ok && /^\d{6}$/.test(m.pin));
  const J = (t, k) => W1('POST', '/juht/' + m.mang_id + '/tegevus', Object.assign({ tegevus: t }, k || {}));
  assert.strictEqual((await W2('GET', '/juht/' + m.mang_id + '/olek'))._s, 403);
  ok('teine töötaja ei saa Liisi mängu juhtida');
  // mustandi muutmine pärast käivitamist ei muuda käivat mängu
  await W1('PUT', '/viktoriinid/' + oma.id, { nimi: 'Liisi test', versioon: s2.versioon,
    kysimused: [{ tyyp: 'valik', tekst: 'MUUDETUD', vastused: ['a', 'b'], oige: 0, aeg: 5 }] });

  assert.strictEqual((await req('GET', '/api/viktoriin/pin/999999'))._s, 404);
  assert.strictEqual((await req('GET', '/api/viktoriin/pin/' + m.pin)).ok, true);
  const liitu = nimi => req('POST', '/api/viktoriin/liitu', { pin: m.pin, nimi });
  const p1 = await liitu('Mari'), p2 = await liitu('Jüri'), p3 = await liitu('Kati');
  assert.ok(p1.ok && p2.ok && p3.ok);
  assert.strictEqual((await liitu('mari'))._s, 409);
  const taas = await req('POST', '/api/viktoriin/liitu', { pin: m.pin, nimi: 'ükskõik', token: p1.token });
  assert.ok(taas.taastatud && taas.token === p1.token && taas.nimi === 'Mari');
  let jo = await W1('GET', '/juht/' + m.mang_id + '/olek');
  assert.strictEqual(jo.mangijad.length, 3);
  ok('3 mängijat liitus, sama hüüdnimi keelatud, sama telefon (võti) taastub uut mängijat tegemata');

  // isolatsioon: mängija võti ei ava midagi muud
  const M1 = P(p1.token), M2 = P(p2.token), M3 = P(p3.token);
  for (const tee of ['/api/viktoriin/viktoriinid', '/api/viktoriin/viktoriinid/' + oma.id, '/api/viktoriin/juht/' + m.mang_id + '/olek', '/api/admin/workers', '/api/tood/minu-ettevotted', '/api/kulujagaja/admin/yritused']) {
    const r1 = await req('GET', tee, undefined, { 'x-vk-mangija': p1.token });
    const r2 = await req('GET', tee, undefined, { 'x-session-token': p1.token });
    assert.ok(r1._s >= 400 && r2._s >= 400 && !r1.viktoriinid && !r2.viktoriinid, tee + ' ' + r1._s + '/' + r2._s);
  }
  ok('mängija võti ei ava teisi mooduleid, mustandit ega juhivaadet');

  jo = await W1('GET', '/juht/' + m.mang_id + '/olek');
  const ekraan = jo.ekraan.split('/').pop();
  assert.strictEqual((await J('jargmine', { nr: -1 })).olek, 'kysimus');
  assert.strictEqual((await J('jargmine', { nr: -1 }))._s, 409);
  ok('topeltklõps "järgmine" ei hüppa küsimusest üle');

  let mo = await M1('GET', '/mina/olek');
  let eo = await req('GET', '/api/viktoriin/ekraan/' + ekraan + '/olek');
  assert.strictEqual(mo.kysimus.tekst, 'Mitu jalga on koeral?');
  assert.strictEqual(mo.kysimus.oige, undefined); assert.strictEqual(eo.kysimus.oige, undefined); assert.strictEqual(eo.jaotus, undefined);
  assert.ok(!JSON.stringify(mo).includes('"oige"') && !JSON.stringify(eo).includes('"oige"'));
  ok('lukustatud küsimused (mustandi muutus ei mõjunud); õiget vastust mängijale ega projektorile ei saadeta');

  const vara = await M1('POST', '/mina/vasta', { nr: 0, valik: 1 });
  assert.strictEqual(vara._s, 409); assert.ok(vara.vara);
  await oota(mo.algus - mo.nyyd + 50);
  const [a1, a2] = await Promise.all([M1('POST', '/mina/vasta', { nr: 0, valik: 1 }), M1('POST', '/mina/vasta', { nr: 0, valik: 0 })]);
  assert.ok(a1.ok && a2.ok); assert.strictEqual(a2.valik, 1); assert.strictEqual(a1.oige, undefined);
  const a3 = await M1('POST', '/mina/vasta', { nr: 0, valik: 2 });
  assert.ok(a3.juba && a3.valik === 1);
  await M2('POST', '/mina/vasta', { nr: 0, valik: 0 });
  mo = await M1('GET', '/mina/olek');
  assert.strictEqual(mo.mina.punktid, 0, 'punkte ei näidata enne tulemusi');
  ok('vastus enne algust keelatud; samaaegne topeltvastus ja kordus annavad ühe vastuse');

  // pikk päring ootab muutust
  const eo1 = await req('GET', '/api/viktoriin/ekraan/' + ekraan + '/olek');
  const t0 = Date.now();
  const ootab = req('GET', '/api/viktoriin/ekraan/' + ekraan + '/olek?v=' + eo1.v);
  await oota(400);
  assert.ok((await J('lopeta_aeg', { nr: 0 })).olek === 'suletud');
  const eo2 = await ootab;
  assert.ok(Date.now() - t0 >= 400 && eo2.v > eo1.v && eo2.olek === 'suletud');
  ok('pikk päring vastab kohe pärast juhi tegevust');

  // Vastamine lõppes: õige vastus, punktid ja nimed on saladus, kuni juht vajutab "Näita vastuseid"
  let su = await M1('GET', '/mina/olek'), se = await req('GET', '/api/viktoriin/ekraan/' + ekraan + '/olek');
  assert.ok(!JSON.stringify(su).includes('"oige"') && su.mina.said === undefined && su.mina.punktid === 0);
  assert.ok(!JSON.stringify(se).includes('"oige"') && se.kes_mida === undefined && se.jaotus === undefined);
  assert.strictEqual((await M3('POST', '/mina/vasta', { nr: 0, valik: 1 })).hilja, true);
  assert.strictEqual((await J('edetabel', { nr: 0 }))._s, 409, 'pingerida alles pärast vastuseid');
  assert.strictEqual((await J('vastused', { nr: 0 })).olek, 'tulemus');
  ok('vastamise lõpus õige vastus peidus; "Näita vastuseid" avab selle');

  assert.strictEqual((await db.query('SELECT olek, nr FROM vk_mangud WHERE id=$1', [m.mang_id])).rows[0].olek, 'tulemus', 'olek salvestub andmebaasi');
  const hilja = await M3('POST', '/mina/vasta', { nr: 0, valik: 1 });
  assert.ok(hilja.hilja);
  mo = await M1('GET', '/mina/olek');
  const mo2 = await M2('GET', '/mina/olek'), mo3 = await M3('GET', '/mina/olek');
  assert.ok(mo.mina.oige && mo.mina.said === 1000 && mo.mina.punktid === 1000 && mo.mina.koht === 1);
  assert.ok(!mo2.mina.oige && mo2.mina.said === 0 && mo2.mina.koht === 2);
  assert.ok(mo3.mina.vastus === null && mo3.mina.koht === 2, 'võrdsed punktid jagavad kohta');
  eo = await req('GET', '/api/viktoriin/ekraan/' + ekraan + '/olek');
  assert.strictEqual(eo.kysimus.oige, 1); assert.deepStrictEqual(eo.jaotus, [1, 1, 0]);
  ok('hilinenud vastus tagasi lükatud; 1000/0 punkti; võrdsed jagavad 2. kohta; tulemustes jaotus ja õige vastus');

  // "Kes mida vastas": pärast vastamist alati suurel ekraanil, kiireim ees
  assert.deepStrictEqual(eo.kes_mida.valikud.map(l => l.map(x => x.nimi)), [['Jüri'], ['Mari'], []]);
  assert.deepStrictEqual(eo.kes_mida.ei_vastanud, ['Kati']);
  assert.ok(!JSON.stringify(await M2('GET', '/mina/olek')).includes('kes_mida'), 'mängija telefon nimesid ei saa');
  ok('"kes mida vastas" tulemustes suurel ekraanil, telefonidesse nimesid ei saadeta');

  // juhi lehe värskendus = sama mäng samas olekus
  jo = await W1('GET', '/juht/' + m.mang_id + '/olek');
  assert.ok(jo.olek === 'tulemus' && jo.nr === 0);
  assert.strictEqual((await J('edetabel', { nr: 0 })).olek, 'edetabel');
  assert.strictEqual((await J('jargmine', { nr: 0 })).olek, 'kysimus');
  assert.strictEqual((await req('GET', '/api/viktoriin/ekraan/' + ekraan + '/olek')).kes_mida, undefined, 'uus küsimus: nimed jälle peidus');
  // eemaldamine: Kati eemaldatakse, ülejäänud kaks vastavad -> küsimus sulgub ise
  const kati = jo.mangijad.find(x => x.nimi === 'Kati');
  await W1('POST', '/juht/' + m.mang_id + '/eemalda/' + kati.id, {});
  assert.strictEqual((await M3('GET', '/mina/olek')).mina.eemaldatud, true);
  assert.strictEqual((await M3('POST', '/mina/vasta', { nr: 1, valik: 0 }))._s, 403);
  assert.strictEqual((await liitu('Kati'))._s, 409, 'eemaldatud nimega uuesti ei saa');
  mo = await M1('GET', '/mina/olek');
  await oota(mo.algus - mo.nyyd + 50);
  await M1('POST', '/mina/vasta', { nr: 1, valik: 0 });
  await M2('POST', '/mina/vasta', { nr: 1, valik: 1 });
  jo = await W1('GET', '/juht/' + m.mang_id + '/olek');
  assert.strictEqual(jo.olek, 'suletud', 'kõik vastasid -> vastamine lukus, õige vastus veel peidus');
  assert.strictEqual((await J('vastused', { nr: 1 })).olek, 'tulemus');
  assert.strictEqual(jo.mangijad.length, 2);
  ok('mängija eemaldamine; kui kõik vastasid, lukustub vastamine ise (vastused avab juht)');
  await J('lopeta');
  const tul = await W1('GET', '/mangud/' + m.mang_id + '/tulemused');
  assert.deepStrictEqual(tul.edetabel.map(r => [r.nimi, r.punktid, r.koht]), [['Mari', 2000, 1], ['Jüri', 0, 2]]);
  assert.strictEqual((await req('GET', '/api/viktoriin/pin/' + m.pin))._s, 404, 'lõppenud mängu PIN ei kehti');
  ok('lõpptulemused salvestatud mängujuhile, PIN aegub');

  // ── Ajaboonus + automaatne tähtaeg ──
  const naidis = (await A('GET', '/viktoriinid')).viktoriinid.find(x => x.naidis);
  const m2 = await A('POST', '/viktoriinid/' + naidis.id + '/alusta', {});
  const J2 = (t, k) => A('POST', '/juht/' + m2.mang_id + '/tegevus', Object.assign({ tegevus: t }, k || {}));
  assert.strictEqual((await A('GET', '/juht/' + m2.mang_id + '/olek')).ajaboonus, true, 'ajaboonus vaikimisi sees');
  assert.strictEqual((await J2('ajaboonus', { nr: -1, sees: false })).ajaboonus, false);
  assert.ok((await J2('ajaboonus', { nr: -1, sees: true })).ajaboonus);
  const q1 = await req('POST', '/api/viktoriin/liitu', { pin: m2.pin, nimi: 'Kiire' });
  const q2 = await req('POST', '/api/viktoriin/liitu', { pin: m2.pin, nimi: 'Aeglane' });
  await J2('jargmine', { nr: -1 });
  const K1 = P(q1.token), K2 = P(q2.token);
  mo = await K1('GET', '/mina/olek');
  await oota(mo.algus - mo.nyyd + 30);
  await K1('POST', '/mina/vasta', { nr: 0, valik: 1 });
  await oota(10000);
  await K2('POST', '/mina/vasta', { nr: 0, valik: 1 });
  await J2('lopeta_aeg', { nr: 0 });
  await J2('vastused', { nr: 0 });
  const k1 = (await K1('GET', '/mina/olek')).mina.said, k2 = (await K2('GET', '/mina/olek')).mina.said;
  assert.ok(k1 > 1450 && k1 <= 1500 && k2 > 1200 && k2 < 1300, k1 + ' / ' + k2);
  ok('ajaboonus: kiire õige ' + k1 + ' p, 10 s hiljem õige ' + k2 + ' p');
  // automaatne tähtaeg: 3. küsimus (15 s), keegi ei vasta
  await J2('jargmine', { nr: 0 });
  mo = await K1('GET', '/mina/olek');
  await oota(mo.tahtaeg - mo.nyyd + 300);
  assert.strictEqual((await K1('GET', '/mina/olek')).olek, 'suletud');
  ok('tähtaja möödudes lukustab server vastamise ise');
  await J2('lopeta');

  // ── Valdkonnad: küsimusel on valdkond (nimi + värv), mängus lukustub koopia ──
  const kat = await A('POST', '/kategooriad', { nimi: 'Ajalugu ' + suf, varv: '#D63B2F' });
  assert.ok(kat.ok && kat.id);
  assert.strictEqual((await A('POST', '/kategooriad', { nimi: 'ajalugu ' + suf })).id, kat.id, 'sama nimi -> sama valdkond');
  const kop = await A('POST', '/viktoriinid/' + naidis.id + '/kopeeri', {});
  let kv = await A('GET', '/viktoriinid/' + kop.id);
  kv.kysimused[0].kategooria = kat.id;
  kv = await A('PUT', '/viktoriinid/' + kop.id, { nimi: kv.nimi, versioon: kv.versioon, kysimused: kv.kysimused });
  assert.strictEqual(kv.kysimused[0].kategooria, kat.id);
  const m3 = await A('POST', '/viktoriinid/' + kop.id + '/alusta', {});
  const q3 = await req('POST', '/api/viktoriin/liitu', { pin: m3.pin, nimi: 'Valdkond' });
  await A('POST', '/juht/' + m3.mang_id + '/tegevus', { tegevus: 'jargmine', nr: -1 });
  await A('PUT', '/kategooriad/' + kat.id, { nimi: 'Muudetud', varv: '#17915A' });
  const vo = await P(q3.token)('GET', '/mina/olek');
  assert.deepStrictEqual(vo.kysimus.kat, { nimi: 'Ajalugu ' + suf, varv: '#D63B2F', nr: 1, kokku: 1 });
  await A('POST', '/juht/' + m3.mang_id + '/tegevus', { tegevus: 'lopeta' });
  await A('DELETE', '/kategooriad/' + kat.id);
  assert.ok(!(await A('GET', '/kategooriad')).kategooriad.some(x => x.id === kat.id));
  ok('valdkonnad: küsimusele määratud, mängus näha, hilisem muutmine käivat mängu ei muuda');

  // ── PIN-i proovimise piirang (lukustab selle IP 10 minutiks!) ──
  let viimane;
  for (let i = 0; i < 151; i++) viimane = await req('GET', '/api/viktoriin/pin/' + String(100000 + i));
  assert.strictEqual(viimane._s, 429);
  ok('korduv vale PIN -> ajutine lukk');

  await db.query('DELETE FROM vk_lubatud WHERE worker_id = ANY($1)', [[w1, w2]]);
  await db.query('UPDATE workers SET aktiivne=false WHERE id = ANY($1)', [[w1, w2]]);
  console.log(`\nKõik ${n} testi läbisid.`);
  await db.end();
})().catch(async e => { console.error('✗', e); await db.end(); process.exit(1); });
