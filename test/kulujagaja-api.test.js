// Kulujagaja API läbitest. AINULT lokaalse arendusserveri vastu (loob testandmeid):
//   BASE=http://localhost:8099 ADMIN_PIN=1234 node test/kulujagaja-api.test.js
const assert = require('assert');
const BASE = process.env.BASE || 'http://localhost:8099';
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE)) { console.error('Ainult lokaalses keskkonnas!'); process.exit(1); }
let ADMIN;
let n = 0;
const ok = (nimi) => { n++; console.log('✓', nimi); };
async function req(meetod, tee, keha, pais) {
  const h = Object.assign({}, pais || {});
  let body;
  if (keha instanceof FormData) body = keha;
  else if (keha !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(keha); }
  const r = await fetch(BASE + '/api/kulujagaja' + tee, { method: meetod, headers: h, body });
  const t = await r.text();
  try { return Object.assign(JSON.parse(t), { _s: r.status }); } catch (e) { return { _s: r.status, _t: t }; }
}
const A = (m, t, k) => req(m, t, k, { 'x-session-token': ADMIN });
const G = (tok) => (m, t, k) => req(m, t, k, { 'x-kj-seanss': tok });
const kid = () => 'test-' + Math.random().toString(36).slice(2, 12);
const kpt = new Date().toISOString().slice(0, 10);

(async () => {
  ADMIN = (await (await fetch(BASE + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: process.env.ADMIN_PIN || '1234' }) })).json()).token;
  assert.ok(ADMIN, 'admini sisselogimine');

  // ── Üritus segarežiimis ──
  const y = await A('POST', '/admin/yritused', { nimi: 'Jõulud 26 (TEST)', reziim: 'segatud', mina: 'Ralf', nimed: 'Annika\nRaido\nMari', teema: 'mets', lase_valida: true });
  assert.ok(y.ok); const yid = y.id;
  const Y = (m, t, k) => A(m, t + (t.includes('?') ? '&' : '?') + 'yritus=' + yid, k);
  let v = await Y('GET', '/yritus');
  const id = nimi => v.inimesed.find(i => i.nimi === nimi).id;
  assert.strictEqual(v.inimesed.length, 4); assert.ok(v.inimesed.every(i => !i.rahakott_id));
  ok('segarežiimis inimesed loodud, rahakotid valimata');

  const pere = await A('POST', `/admin/yritused/${yid}/rahakotid`, { nimi: 'Annika ja Raido', lubab_liitumist: true });
  await A('POST', `/admin/inimesed/${id('Annika')}/tosta`, { rahakott: String(pere.id) });
  await A('POST', `/admin/inimesed/${id('Ralf')}/tosta`, { rahakott: 'oma' });
  v = await Y('GET', '/yritus');
  const rkId = nimi => v.rahakotid.find(r => r.nimi === nimi).id;
  const ralfRk = rkId('Ralf');
  ok('leibkond loodud, Annika määratud, Ralf oma rahakott');

  // ── Kutsed: Annika isiklik, Raido pere lingiga (vajab kinnitust), Mari valib ise ──
  const kA = await A('POST', `/admin/inimesed/${id('Annika')}/kutse`, {});
  const info = await req('GET', '/kutse/' + kA.voti);
  assert.strictEqual(info.nimi, 'Annika'); assert.ok(!info.vali_rahakott);
  const sA = await req('POST', `/kutse/${kA.voti}/ava`, {}); assert.ok(sA.ok);
  const annika = G(sA.token);
  // Raido pole veel rahakotis -> pere lingi nimekirjas pole; admin lisab ta leibkonda
  await A('POST', `/admin/inimesed/${id('Raido')}/tosta`, { rahakott: String(pere.id) });
  const kP = await A('POST', `/admin/rahakotid/${pere.id}/kutse`, {});
  const pinfo = await req('GET', '/kutse/' + kP.voti);
  assert.deepStrictEqual(pinfo.liikmed.map(x => x.nimi).sort(), ['Annika', 'Raido']);
  const sR = await req('POST', `/kutse/${kP.voti}/ava`, { inimene_id: id('Raido') });
  assert.ok(sR.ok && sR.ootel);
  const raido = G(sR.token);
  let x = await raido('GET', '/yritus'); assert.strictEqual(x._s, 403); assert.ok(x.ootel);
  ok('pere link: nime valimine ei anna kohe ligipääsu');
  let va = await annika('GET', '/yritus');
  const ootel = va.ootel.find(o => o.tyyp === 'seanss'); assert.ok(ootel, 'Annika näeb kinnitamist');
  x = await raido('POST', `/ootel/seanss/${ootel.id}`, { luba: true }); assert.strictEqual(x._s, 403);
  x = await annika('POST', `/ootel/seanss/${ootel.id}`, { luba: true }); assert.ok(x.ok);
  x = await raido('GET', '/yritus'); assert.ok(x.ok); assert.strictEqual(x.mina.nimi, 'Raido');
  ok('pereliige Annika kinnitas Raido; Raido pääseb ligi');
  // Võõras pere link ei luba võõra nimega tegutseda
  x = await req('POST', `/kutse/${kP.voti}/ava`, { inimene_id: id('Ralf') }); assert.ok(!x.ok);
  ok('pere lingiga ei saa valida kedagi väljastpoolt leibkonda');

  const kM = await A('POST', `/admin/inimesed/${id('Mari')}/kutse`, {});
  const minfo = await req('GET', '/kutse/' + kM.voti);
  assert.ok(minfo.vali_rahakott && minfo.vali_rahakott.leibkonnad.length === 1);
  const sM = await req('POST', `/kutse/${kM.voti}/ava`, { rahakott: 'liitu:' + pere.id }); assert.ok(sM.ok);
  const mari = G(sM.token);
  x = await mari('GET', '/yritus'); assert.ok(x.ok); assert.strictEqual(x.mina.rahakott_id, null);
  x = await mari('POST', '/kulud', { kid: kid(), nimetus: 'X', summa: '5', maksja_inimene_id: id('Mari'), viis: 'koik_rahakotid' });
  assert.ok(!x.ok);
  va = await annika('GET', '/yritus');
  const lt = va.ootel.find(o => o.tyyp === 'liitumine'); assert.ok(lt);
  await annika('POST', `/ootel/liitumine/${lt.id}`, { luba: false });
  const sM2 = await req('POST', `/kutse/${kM.voti}/ava`, { rahakott: 'oma' }); assert.ok(sM2.ok);
  const mari2 = G(sM2.token);
  x = await mari2('GET', '/yritus'); assert.ok(x.mina.rahakott_id);
  ok('segarežiim: liitumine vajab luba (tagasi lükatud), siis valis oma rahakoti');

  // ── Kontrollnäide ──
  // Mari kõrvale (jagame ainult pere ja Ralfi vahel valitud rahakottidega)
  const k60 = await annika('POST', '/kulud', { kid: kid(), nimetus: 'Liha', summa: '60', kuupaev: kpt, maksja_inimene_id: id('Annika'), viis: 'rahakotid', osalised: [{ rahakott_id: pere.id }, { rahakott_id: ralfRk }] });
  assert.ok(k60.ok, k60.veateade);
  const k30 = await raido('POST', '/kulud', { kid: kid(), nimetus: 'Joogid', summa: '30,00', kuupaev: kpt, maksja_inimene_id: id('Raido'), viis: 'rahakotid', osalised: [{ rahakott_id: pere.id }, { rahakott_id: ralfRk }] });
  assert.ok(k30.ok, k30.veateade);
  v = await Y('GET', '/yritus');
  assert.deepStrictEqual(v.plaan.read.map(r => [r.kellelt, r.kellele, r.summa]), [[ralfRk, pere.id, 4500]]);
  const k = v.kulud.find(z => z.nimetus === 'Joogid');
  assert.strictEqual(k.maksja_rahakott_id, pere.id); assert.strictEqual(k.lisaja, 'Raido');
  ok('rahakottide järgi: Ralf maksab perele 45 €; ajalugu näitab, kes ostis ja lisas');
  // Inimeste järgi (kolm inimest)
  const inimesed3 = [{ inimene_id: id('Annika') }, { inimene_id: id('Raido') }, { inimene_id: id('Ralf') }];
  x = await annika('PUT', '/kulud/' + k60.id, { nimetus: 'Liha', summa: '60', kuupaev: kpt, maksja_inimene_id: id('Annika'), viis: 'inimesed', osalised: inimesed3 }); assert.ok(x.ok, x.veateade);
  x = await annika('PUT', '/kulud/' + k30.id, { nimetus: 'Joogid', summa: '30', kuupaev: kpt, maksja_inimene_id: id('Raido'), viis: 'inimesed', osalised: inimesed3 });
  assert.ok(!x.ok, 'Annika ei saa muuta Raido lisatud kulu');
  x = await raido('PUT', '/kulud/' + k30.id, { nimetus: 'Joogid', summa: '30', kuupaev: kpt, maksja_inimene_id: id('Raido'), viis: 'inimesed', osalised: inimesed3 }); assert.ok(x.ok, x.veateade);
  v = await Y('GET', '/yritus');
  assert.deepStrictEqual(v.plaan.read.map(r => [r.kellelt, r.kellele, r.summa]), [[ralfRk, pere.id, 3000]]);
  assert.ok(!v.plaan.read.some(r => r.kellelt === pere.id && r.kellele === pere.id));
  ok('kolme inimese vahel: Ralf maksab perele 30 €, pere sees ülekannet pole; osaleja muudab ainult oma kirjeid');
  assert.ok(v.ajalugu.some(a => a.tegevus === 'kulu_muudetud'));
  ok('muudatused lähevad ajalukku');

  // ── 10 € / 3 ──
  const k10 = await Y('POST', '/kulud', { kid: kid(), nimetus: 'Kommid', summa: '10', kuupaev: '2026-12-20', maksja_inimene_id: id('Ralf'), viis: 'inimesed', osalised: inimesed3 });
  v = await Y('GET', '/yritus');
  const kk = v.kulud.find(z => z.id === k10.id);
  assert.deepStrictEqual(kk.osad.map(o => o.summa), [334, 333, 333]);
  assert.strictEqual(kk.lisaja, 'Ralf (admin)');
  ok('10 € / 3 = 3,34 + 3,33 + 3,33 (admin lisas Ralfina)');

  // ── Topeltklikk ──
  const sama = kid();
  const keha = { kid: sama, nimetus: 'Kuusk', summa: '45', kuupaev: '2026-12-19', maksja_inimene_id: id('Ralf'), viis: 'koik_rahakotid' };
  const [t1, t2, t3] = await Promise.all([Y('POST', '/kulud', keha), Y('POST', '/kulud', keha), Y('POST', '/kulud', keha)]);
  assert.ok(t1.ok && t2.ok && t3.ok, JSON.stringify([t1, t2, t3]));
  v = await Y('GET', '/yritus');
  assert.strictEqual(v.kulud.filter(z => z.nimetus === 'Kuusk').length, 1);
  const kuusk = v.kulud.find(z => z.nimetus === 'Kuusk');
  assert.strictEqual(kuusk.osad.length, 3, 'kõik 3 rahakotti (pere, Ralf, Mari)');
  ok('topeltklikk (3 samaaegset salvestust) -> üks kulu');

  // ── Duplikaadi hoiatus ──
  x = await Y('POST', '/kulud', Object.assign({}, keha, { kid: kid() }));
  assert.ok(x.duplikaat && x.sarnased.length === 1);
  x = await Y('POST', '/kulud', Object.assign({}, keha, { kid: kid(), nimetus: 'Kuusk 2', kinnita_duplikaat: true }));
  assert.ok(x.ok);
  ok('võimaliku duplikaadi hoiatus, põhjendatud kordus lubatud');
  await Y('POST', `/kulud/${x.id}/tyhista`, { pohjus: 'test' });

  // ── Protsendid ──
  x = await Y('POST', '/kulud', { kid: kid(), nimetus: 'Kink', summa: '100', kuupaev: '2026-12-18', maksja_inimene_id: id('Ralf'), viis: 'protsendid', osalised: [{ rahakott_id: pere.id, protsent: '50' }, { rahakott_id: ralfRk, protsent: '30' }] });
  assert.ok(!x.ok && /100%/.test(x.veateade));
  const mariRk = (await mari2('GET', '/yritus')).mina.rahakott_id;
  x = await Y('POST', '/kulud', { kid: kid(), nimetus: 'Kink', summa: '100', kuupaev: '2026-12-18', maksja_inimene_id: id('Ralf'), viis: 'protsendid', osalised: [{ rahakott_id: pere.id, protsent: '33,33' }, { rahakott_id: ralfRk, protsent: '33,33' }, { rahakott_id: mariRk, protsent: '33,34' }] });
  assert.ok(x.ok, x.veateade);
  v = await Y('GET', '/yritus');
  assert.deepStrictEqual(v.kulud.find(z => z.id === x.id).osad.map(o => o.summa), [3333, 3333, 3334]);
  ok('protsendid: peavad olema 100%, jaotus sentides täpne');

  // ── Summad ja kulust välja jäetud maksja ──
  x = await Y('POST', '/kulud', { kid: kid(), nimetus: 'Pere takso', summa: '20', kuupaev: '2026-12-17', maksja_inimene_id: id('Ralf'), viis: 'summad', osalised: [{ rahakott_id: pere.id, summa: '19,99' }] });
  assert.ok(!x.ok && /vahe/.test(x.veateade));
  x = await Y('POST', '/kulud', { kid: kid(), nimetus: 'Pere takso', summa: '20', kuupaev: '2026-12-17', maksja_inimene_id: id('Ralf'), viis: 'summad', osalised: [{ rahakott_id: pere.id, summa: '20' }] });
  assert.ok(x.ok);
  v = await Y('GET', '/yritus');
  const takso = v.kulud.find(z => z.id === x.id);
  assert.deepStrictEqual(takso.osad.map(o => [o.rahakott_id, o.summa]), [[pere.id, 2000]]);
  ok('summad peavad täpselt klappima; maksja (Ralf) võib kulust välja jääda');

  // ── Valitud seltskond: Mari ja Ralf ──
  x = await mari2('POST', '/kulud', { kid: kid(), nimetus: 'Kino', summa: '24', kuupaev: '2026-12-16', maksja_inimene_id: id('Mari'), viis: 'rahakotid', osalised: [{ rahakott_id: mariRk }, { rahakott_id: ralfRk }] });
  assert.ok(x.ok, x.veateade);
  ok('valitud seltskond');

  // ── Tšekilugeja tõrge + käsitsi salvestus ──
  const fd = new FormData();
  fd.append('fail', new Blob([Buffer.from('/9j/4AAQSkZJRgABAQ==', 'base64')], { type: 'image/jpeg' }), 'tsekk.jpg');
  x = await req('POST', '/loe', fd, { 'x-kj-seanss': sA.token });
  assert.ok(!x.ok && x.veateade && x.rasi);
  const fd2 = new FormData();
  fd2.append('andmed', JSON.stringify({ kid: kid(), nimetus: 'Rimi', summa: '12,35', kuupaev: '2026-12-15', maksja_inimene_id: id('Annika'), viis: 'koik_rahakotid', tsekk_rasi: x.rasi }));
  fd2.append('tsekk', new Blob([Buffer.from('/9j/4AAQSkZJRgABAQ==', 'base64')], { type: 'image/jpeg' }), 'tsekk.jpg');
  const kr = await req('POST', '/kulud', fd2, { 'x-kj-seanss': sA.token });
  assert.ok(kr.ok, kr.veateade); assert.ok(kr.hoiatus);
  ok('tšekilugeja tõrge („' + x.veateade.slice(0, 50) + '…“) ei takista käsitsi salvestamist');
  // sama tšekk uuesti -> hoiatus
  const fd3 = new FormData(); fd3.append('fail', new Blob([Buffer.from('/9j/4AAQSkZJRgABAQ==', 'base64')], { type: 'image/jpeg' }), 'tsekk.jpg');
  x = await req('POST', '/loe', fd3, { 'x-kj-seanss': sR.token });
  assert.ok(x.sama_tsekk && x.sama_tsekk.nimetus === 'Rimi');
  ok('sama tšeki uuesti lugemisel hoiatus');
  // tšekipildi nähtavus: määrame testis URL-i otse
  await require('child_process').execSync(`psql -h localhost -p 5433 -U postgres royal -c "UPDATE kj_kulud SET tsekk_url='https://example.test/t.jpg' WHERE id=${kr.id}"`);
  const naeb = async (f) => (await f('GET', '/yritus')).kulud.find(z => z.id === kr.id);
  assert.ok((await naeb(annika)).tsekk_url); assert.ok(!(await naeb(raido)).tsekk_url); assert.ok((await naeb(raido)).tsekk); assert.ok((await naeb(Y)).tsekk_url);
  ok('tšekipilt nähtav ainult lisajale ja adminile');

  // ── Võõra ürituse ligipääs ──
  const y2 = await A('POST', '/admin/yritused', { nimi: 'Reis (TEST)', reziim: 'eraldi', nimed: 'Ott' });
  const v2 = await A('GET', '/yritus?yritus=' + y2.id);
  const ott = v2.inimesed[0];
  const k2 = await A('POST', '/kulud?yritus=' + y2.id, { kid: kid(), nimetus: 'Kütus', summa: '50', maksja_inimene_id: ott.id, viis: 'koik_rahakotid' });
  assert.ok(k2.ok, k2.veateade);
  x = await annika('PUT', '/kulud/' + k2.id, { nimetus: 'häkk', summa: '1', maksja_inimene_id: ott.id, viis: 'koik_rahakotid' }); assert.ok(!x.ok);
  x = await annika('POST', `/kulud/${k2.id}/tyhista`, {}); assert.ok(!x.ok);
  x = await annika('GET', '/yritus?yritus=' + y2.id); assert.strictEqual(x.yritus.id, yid);
  x = await annika('POST', '/kulud', { kid: kid(), nimetus: 'häkk', summa: '1', maksja_inimene_id: ott.id, viis: 'koik_rahakotid' }); assert.ok(!x.ok);
  x = await annika('GET', '/admin/yritused'); assert.strictEqual(x._s, 401);
  x = await annika('GET', '/csv'); assert.strictEqual(x._s, 401);
  x = await annika('POST', '/lopeta', {}); assert.strictEqual(x._s, 401);
  let r0 = await fetch(BASE + '/api/admin/tootajad', { headers: { 'x-kj-seanss': sA.token } }); assert.ok(r0.status >= 400);
  r0 = await fetch(BASE + '/api/arved', { headers: { 'x-session-token': sA.token } }); assert.ok(r0.status >= 400);
  ok('võõra ürituse ja Royalco äriandmete ligipääs keelatud');
  // Üksik osaleja
  v = await A('GET', '/lopeta/eelvaade?yritus=' + y2.id);
  assert.strictEqual(v.read.length, 0);
  x = await A('POST', '/lopeta?yritus=' + y2.id, { sorm: v.sorm }); assert.ok(x.ok);
  ok('üksik osaleja: tasakaalus, ülekandeid pole, lõpetamine töötab');

  // ── Ümbertõstmine ei muuda vanu kandeid ──
  v = await Y('GET', '/yritus');
  const enne = JSON.stringify(v.kulud.filter(z => !z.tyhistatud).map(z => [z.id, z.maksja_rahakott_id, z.osad]));
  const saldoEnne = v.rahakotid.map(r => r.id + ':' + r.saldo.saldo).join();
  x = await A('POST', `/admin/inimesed/${id('Raido')}/tosta`, { rahakott: 'oma' }); assert.ok(x.ok);
  v = await Y('GET', '/yritus');
  assert.strictEqual(JSON.stringify(v.kulud.filter(z => !z.tyhistatud).map(z => [z.id, z.maksja_rahakott_id, z.osad])), enne);
  ok('inimese ümbertõstmine ei muuda vanu kandeid vaikselt');
  const raidoRk = v.inimesed.find(i => i.nimi === 'Raido').rahakott_id;
  x = await A('POST', `/admin/inimesed/${id('Raido')}/tosta`, { rahakott: String(pere.id) }); assert.ok(x.ok);
  v = await Y('GET', '/yritus');
  assert.strictEqual(v.rahakotid.filter(r => saldoEnne.includes(r.id + ':')).map(r => r.id + ':' + r.saldo.saldo).join(), saldoEnne);
  assert.ok(v.ajalugu.filter(a => a.tegevus === 'inimene_tostetud').length >= 2);
  ok('tagasi tõstmine, saldod samad; tõstmised on ajaloos');
  void raidoRk;

  // ── IBAN ──
  x = await annika('PUT', '/mina', { iban: 'EE38 2200 2210 2014 5686' }); assert.ok(!x.ok, 'vigane kontrollnumber');
  x = await annika('PUT', '/mina', { iban: 'EE382200221020145685', iban_saaja: 'Annika Tamm' }); assert.ok(x.ok, x.veateade);

  // ── Lõpetamine ──
  const RALF = G((await req('POST', `/kutse/${(await A('POST', `/admin/inimesed/${id('Ralf')}/kutse`, {})).voti}/ava`, {})).token);
  let e = await Y('GET', '/lopeta/eelvaade');
  await annika('POST', '/kulud', { kid: kid(), nimetus: 'Hiline', summa: '1', kuupaev: '2026-12-01', maksja_inimene_id: id('Annika'), viis: 'koik_rahakotid' });
  x = await Y('POST', '/lopeta', { sorm: e.sorm }); assert.ok(!x.ok && x.muutus);
  ok('kui andmed muutusid pärast eelvaadet, lõpetamine keeldub');
  e = await Y('GET', '/lopeta/eelvaade');
  const [l1, l2] = await Promise.all([Y('POST', '/lopeta', { sorm: e.sorm }), Y('POST', '/lopeta', { sorm: e.sorm })]);
  assert.ok(l1.ok && l2.ok); assert.ok(l1.juba || l2.juba);
  let teated = await Y('GET', '/teated');
  const t1n = teated.teated.length;
  assert.strictEqual(t1n, 4);
  assert.ok(teated.teated.every(t => t.epost === 'pole_seadistatud' || t.epost === 'pole_aadressi'));
  const pereTeade = teated.teated.find(t => t.nimi === 'Annika');
  assert.ok(/ühine rahakott/i.test(pereTeade.tekst) && /üks makse/i.test(pereTeade.tekst), pereTeade.tekst);
  ok('lõpetamine: topeltklikk ei tekita topeltteateid; e-posti ei näidata saadetuna; ühise rahakoti kohustus ühe maksena');
  x = await annika('POST', '/kulud', { kid: kid(), nimetus: 'Liiga hilja', summa: '1', maksja_inimene_id: id('Annika'), viis: 'koik_rahakotid' }); assert.ok(!x.ok);
  x = await annika('PUT', '/kulud/' + k60.id, { nimetus: 'X', summa: '1', maksja_inimene_id: id('Annika'), viis: 'koik_rahakotid' }); assert.ok(!x.ok);
  ok('lõpetatud üritusel kulud lukus');

  // ── Maksed ──
  x = await RALF('PUT', '/mina', { iban: 'EE471000001020145685', iban_saaja: 'Ralf' }); assert.ok(x.ok, x.veateade);
  let vr = await annika('GET', '/yritus');
  const rida = vr.plaan.read.find(r => r.kellelt === pere.id && r.kellele === ralfRk);
  assert.ok(rida && rida.minu === 'maksan', JSON.stringify(vr.plaan.read));
  assert.deepStrictEqual(rida.iban.map(i => i.iban), ['EE471000001020145685']);
  assert.ok(rida.selgitus.includes('Annika ja Raido → Ralf'));
  const vMari = await mari2('GET', '/yritus');
  assert.ok(vMari.plaan.read.filter(r => !r.minu).every(r => r.iban.length === 0));
  const vAdm = await A('GET', '/yritus?yritus=' + y2.id);
  assert.ok(vAdm.plaan.read.every(r => r.iban.length === 0));
  ok('IBAN nähtav ainult makse tegijale ja saajale (Mari ei näe pere makse oma)');
  x = await RALF('POST', '/maksed', { kid: kid(), rida: rida.idx }); assert.ok(!x.ok, 'saaja ei saa märkida maksjana');
  const mk = kid();
  const [m1, m2] = await Promise.all([raido('POST', '/maksed', { kid: mk, rida: rida.idx }), raido('POST', '/maksed', { kid: mk, rida: rida.idx })]);
  assert.ok(m1.ok && m2.ok, JSON.stringify([m1, m2]));
  vr = await RALF('GET', '/yritus');
  assert.strictEqual(vr.maksed.length, 1);
  const makse = vr.maksed[0];
  x = await annika('POST', `/maksed/${makse.id}/kinnita`, {}); assert.ok(!x.ok, 'maksja pool ei saa ise kinnitada');
  x = await RALF('POST', `/maksed/${makse.id}/kinnita`, {}); assert.ok(x.ok, x.veateade);
  vr = await RALF('GET', '/yritus');
  const pereSaldo = vr.rahakotid.find(r => r.id === pere.id).saldo;
  assert.strictEqual(pereSaldo.saldo, pereSaldo.kulusaldo + rida.summa);
  assert.strictEqual(pereSaldo.saldo, 0);
  assert.strictEqual(vr.plaan.read.find(r => r.idx === rida.idx).jaak, 0);
  ok('„Kandsin üle“ (Raido pere eest, topeltklikk -> üks) ja „Kinnitan laekumise“ (Ralf); allesjäänud saldo õige');

  // ── Taasavamine pärast kinnitatud ülekannet ──
  x = await Y('POST', '/taasava', { pohjus: '' }); assert.ok(!x.ok);
  x = await Y('POST', '/taasava', { pohjus: 'Mari kino summa oli vale' }); assert.ok(x.ok);
  const kino = (await Y('GET', '/yritus')).kulud.find(z => z.nimetus === 'Kino');
  x = await mari2('PUT', '/kulud/' + kino.id, { nimetus: 'Kino', summa: '31', kuupaev: '2026-12-16', maksja_inimene_id: id('Mari'), viis: 'rahakotid', osalised: [{ rahakott_id: mariRk }, { rahakott_id: ralfRk }] });
  assert.ok(x.ok, x.veateade);
  e = await Y('GET', '/lopeta/eelvaade');
  x = await Y('POST', '/lopeta', { sorm: e.sorm }); assert.ok(x.ok); assert.strictEqual(x.versioon, 2);
  teated = await Y('GET', '/teated');
  const v2t = teated.teated.filter(t => t.versioon === 2).map(t => t.nimi).sort();
  vr = await RALF('GET', '/yritus');
  assert.strictEqual(vr.maksed.filter(m => m.olek === 'kinnitatud').length, 1);
  const kontroll = vr.rahakotid.reduce((a, r) => a + r.saldo.saldo, 0); assert.strictEqual(kontroll, 0);
  // Pere rida peab olema kinnitatud makse võrra väiksem / puuduma
  assert.ok(!vr.plaan.read.some(r => r.kellelt === pere.id), 'pere on juba tasunud: ' + JSON.stringify(vr.plaan.read));
  assert.ok(v2t.includes('Mari') && v2t.includes('Ralf'));
  assert.ok(!v2t.includes('Annika') && !v2t.includes('Raido'), 'pere juhis ei muutunud: ' + v2t);
  ok('taasavamine põhjendusega; kinnitatud makse säilis; v2 teated ainult neile, kelle juhis muutus (' + v2t.join(', ') + ')');

  // ── CSV ──
  const bait = Buffer.from(await (await fetch(BASE + `/api/kulujagaja/csv?yritus=${yid}`, { headers: { 'x-session-token': ADMIN } })).arrayBuffer());
  const csv = bait.toString('utf8');
  assert.ok(bait[0] === 0xEF && bait[1] === 0xBB && bait[2] === 0xBF && csv.includes('Kuupäev;Nimetus') && csv.includes('MAKSEPLAAN (versioon 2)'));
  ok('CSV eksport (BOM, semikoolon)');

  // ── Kutse tühistamine ──
  const kut = (await Y('GET', '/yritus')).haldus.kutsed.find(z => z.inimene_id === id('Annika'));
  await A('DELETE', '/admin/kutsed/' + kut.id);
  x = await annika('GET', '/yritus'); assert.strictEqual(x._s, 401);
  x = await req('GET', '/kutse/' + kA.voti); assert.ok(x.aegunud);
  ok('tühistatud kutse: link aegunud ja seadmed välja logitud');

  // ── Ralfi juhtum (16.12): segarežiim, teised rahakotita, kulu läks ainult Ralfile ──
  const y3 = await A('POST', '/admin/yritused', { nimi: 'Jõulud (Ralfi juhtum)', reziim: 'segatud', mina: 'Liisu/Ralf', nimed: 'Annika/Raido\nLiis/Raigo\nMerka/Riho', lase_valida: true });
  const Y3 = (m, t, k) => A(m, t + (t.includes('?') ? '&' : '?') + 'yritus=' + y3.id, k);
  let v3 = await Y3('GET', '/yritus');
  const ralf3 = v3.inimesed.find(i => i.nimi === 'Liisu/Ralf');
  await A('POST', `/admin/inimesed/${ralf3.id}/tosta`, { rahakott: 'oma' });
  const jaa = await Y3('POST', '/kulud', { kid: kid(), nimetus: 'Jää materjal', summa: '421', kuupaev: kpt, maksja_inimene_id: ralf3.id, viis: 'koik_rahakotid' });
  assert.ok(jaa.ok, jaa.veateade);
  x = await A('POST', `/admin/yritused/${y3.id}/anna-rahakotid`, {}); assert.strictEqual(x.n, 3);
  v3 = await Y3('GET', '/yritus');
  assert.strictEqual(v3.kulud[0].osad.length, 1, 'vana kanne ei muutunud vaikselt');
  x = await Y3('PUT', '/kulud/' + jaa.id, { nimetus: 'Jää materjal', summa: '421', kuupaev: kpt, maksja_inimene_id: ralf3.id, viis: 'koik_rahakotid', uuesti_koik: true });
  assert.ok(x.ok, x.veateade);
  v3 = await Y3('GET', '/yritus');
  assert.deepStrictEqual(v3.kulud[0].osad.map(o => o.summa), [10525, 10525, 10525, 10525]);
  assert.strictEqual(v3.plaan.read.length, 3); assert.ok(v3.plaan.read.every(r => r.summa === 10525));
  ok('„Anna kõigile oma rahakott“ + kulu ümberjagamine kõigi praeguste vahel: 421 € / 4 = 105,25 €');
  const y4 = await A('POST', '/admin/yritused', { nimi: 'Vaikimisi rahakotid', reziim: 'segatud', mina: 'A', nimed: 'B' });
  assert.ok((await A('GET', '/yritus?yritus=' + y4.id)).inimesed.every(i => i.rahakott_id));
  ok('segarežiimis saab igaüks vaikimisi kohe oma rahakoti');

  // ── Ürituse kustutamine ja taastamine ──
  const y5 = await A('POST', '/admin/yritused', { nimi: 'Kustutatav', reziim: 'eraldi', nimed: 'Kalle' });
  const v5 = await A('GET', '/yritus?yritus=' + y5.id);
  const k5 = await A('POST', `/admin/inimesed/${v5.inimesed[0].id}/kutse`, {});
  const s5 = G((await req('POST', `/kutse/${k5.voti}/ava`, {})).token);
  assert.ok((await s5('GET', '/yritus')).ok);
  x = await A('DELETE', '/admin/yritused/' + y5.id, { nimi: 'vale' }); assert.ok(!x.ok);
  x = await A('DELETE', '/admin/yritused/' + y5.id, { nimi: 'Kustutatav' }); assert.ok(x.ok);
  assert.ok(!(await A('GET', '/admin/yritused')).yritused.some(z => z.id === y5.id));
  assert.strictEqual((await s5('GET', '/yritus'))._s, 401);
  assert.ok((await req('GET', '/kutse/' + k5.voti)).aegunud);
  assert.strictEqual((await A('GET', '/yritus?yritus=' + y5.id))._s, 404);
  x = await A('POST', `/admin/yritused/${y5.id}/taasta`, {}); assert.ok(x.ok);
  assert.ok((await s5('GET', '/yritus')).ok);
  ok('ürituse kustutamine (nime kinnitusega) peatab lingid; taastamine toob tagasi');

  // ── Ralfi plaan (17.12): kõik 9 eraldi, enne lõpetamist leibkonnad ──
  const y6 = await A('POST', '/admin/yritused', { nimi: 'Jõulud 9 inimest', reziim: 'eraldi', mina: 'Ralf', nimed: 'Liisu\nRaido\nAnnika\nRiho\nMerka\nRaigo\nLiis\nRaul' });
  const Y6 = (m, t, k) => A(m, t + (t.includes('?') ? '&' : '?') + 'yritus=' + y6.id, k);
  let v6 = await Y6('GET', '/yritus');
  const i6 = n => v6.inimesed.find(i => i.nimi === n).id;
  x = await Y6('POST', '/kulud', { kid: kid(), nimetus: 'Jää', summa: '900', kuupaev: kpt, maksja_inimene_id: i6('Ralf'), viis: 'koik_rahakotid' }); assert.ok(x.ok, x.veateade);
  x = await Y6('POST', '/kulud', { kid: kid(), nimetus: 'Liha', summa: '90', kuupaev: '2026-12-10', maksja_inimene_id: i6('Annika'), viis: 'koik_rahakotid' }); assert.ok(x.ok, x.veateade);
  v6 = await Y6('GET', '/yritus');
  const saldoInim = n => v6.rahakotid.find(r => r.id === v6.inimesed.find(i => i.nimi === n).rahakott_id).saldo.saldo;
  assert.strictEqual(saldoInim('Raul'), -11000); assert.strictEqual(saldoInim('Ralf'), 90000 - 11000);
  const enne6 = { RL: saldoInim('Ralf') + saldoInim('Liisu'), RA: saldoInim('Raido') + saldoInim('Annika') };
  for (const [a, b] of [['Ralf', 'Liisu'], ['Raido', 'Annika'], ['Riho', 'Merka'], ['Raigo', 'Liis']]) {
    x = await Y6('POST', `/admin/yritused/${y6.id}/leibkond`, { inimesed: [i6(a), i6(b)] }); assert.ok(x.ok, x.veateade);
  }
  v6 = await Y6('GET', '/yritus');
  const lk = n => v6.rahakotid.find(r => r.nimi === n);
  assert.strictEqual(lk('Ralf ja Liisu').saldo.saldo, enne6.RL); assert.strictEqual(lk("Raido ja Annika").saldo.saldo, enne6.RA);
  assert.strictEqual(v6.plaan.read.length, 4, JSON.stringify(v6.plaan.read));   // 3 peret + Raul maksavad Ralfile/Liisule
  assert.ok(v6.plaan.read.every(r => r.kellele === lk('Ralf ja Liisu').id));
  assert.strictEqual(v6.plaan.read.find(r => r.kellelt === v6.inimesed.find(i => i.nimi === 'Raul').rahakott_id).summa, 11000);
  ok('9 inimest eraldi (Raul 1/9 = 110 €), leibkonnad enne lõpetamist: summad samad, pere maksab ühe maksena');
  x = await Y6('POST', `/admin/rahakotid/${lk('Riho ja Merka').id}/lahuta`, {}); assert.ok(x.ok, x.veateade);
  v6 = await Y6('GET', '/yritus');
  assert.strictEqual(saldoInim('Riho') + saldoInim('Merka'), -22000);
  ok('leibkonna lahutamine taastab eraldi arvestuse');

  // ── Kategooriad ──
  x = await Y6('POST', '/kulud', { kid: kid(), nimetus: 'Vein', summa: '30', kuupaev: '2026-12-11', maksja_inimene_id: i6('Raul'), viis: 'koik_rahakotid' }); assert.ok(x.ok, x.veateade);
  const kVein = x.id;
  x = await Y6('POST', '/kulud', { kid: kid(), nimetus: 'Asjad', summa: '20', kuupaev: '2026-12-12', maksja_inimene_id: i6('Raul'), viis: 'koik_rahakotid', kategooria: 'kingid' }); assert.ok(x.ok);
  v6 = await Y6('GET', '/yritus');
  const kv = v6.kulud.find(k => k.id === kVein), ka = v6.kulud.find(k => k.nimetus === 'Asjad');
  assert.strictEqual(kv.kategooria, 'jook'); assert.ok(kv.kategooria_auto);
  assert.strictEqual(ka.kategooria, 'kingid'); assert.ok(!ka.kategooria_auto);
  x = await Y6('PUT', `/kulud/${kVein}/kategooria`, { kategooria: 'toit' }); assert.ok(x.ok);
  v6 = await Y6('GET', '/yritus');
  assert.strictEqual(v6.kulud.find(k => k.id === kVein).kategooria, 'toit');
  ok('kategooria: valitud, automaatne arvamine nimetusest, hilisem parandus');

  // ── Kes mida toob ──
  x = await Y6('POST', '/laud', { nimed: 'Hapukapsas\nVerivorst\nPiparkoogid' }); assert.strictEqual(x.n, 3);
  const RAUL = G((await req('POST', `/kutse/${(await A('POST', `/admin/inimesed/${i6('Raul')}/kutse`, {})).voti}/ava`, {})).token);
  let L = (await RAUL('GET', '/yritus')).laud;
  assert.strictEqual(L.length, 3); assert.ok(L.every(a => !a.toojad.length && a.saab_kustutada));
  x = await RAUL('POST', `/laud/${L[0].id}/toon`, { markus: 'suur pott' }); assert.ok(x.ok);
  x = await RAUL('POST', '/laud', { nimed: 'Jõhvikamoos' }); assert.ok(x.ok);
  x = await Y6('POST', `/laud/${L[1].id}/toon`, { inimene_id: i6('Liisu') }); assert.ok(x.ok);
  L = (await RAUL('GET', '/yritus')).laud;
  assert.deepStrictEqual(L[0].toojad.map(t => [t.nimi, t.markus]), [['Raul', 'suur pott']]);
  assert.deepStrictEqual(L[1].toojad.map(t => t.nimi), ['Liisu']);
  const moos = L.find(a => a.nimi === 'Jõhvikamoos'); assert.ok(moos.saab_kustutada && moos.soovitas === 'Raul');
  x = await RAUL('DELETE', '/laud/' + L[1].id); assert.ok(!x.ok, 'Liisu juba toob -> Raul ei saa eemaldada');
  x = await RAUL('DELETE', '/laud/' + L[2].id); assert.ok(x.ok, 'võtmata asja võib eemaldada');
  assert.ok((await Y6('GET', '/yritus')).laud_eemaldatud.some(z => z.id === L[2].id));
  x = await Y6('POST', `/laud/${L[2].id}/taasta`, {}); assert.ok(x.ok);
  assert.ok(!(await RAUL('GET', '/yritus')).ajalugu.some(z => /eemaldati|taastati/.test(z.tekst)), 'osaleja ei näe eemaldamisi');
  assert.ok((await Y6('GET', '/yritus')).ajalugu.some(z => /nimekirjast eemaldati/.test(z.tekst)), 'admin näeb');
  x = await RAUL('DELETE', '/laud/' + L[2].id); assert.ok(x.ok);
  x = await RAUL('DELETE', '/laud/eemaldatud'); assert.strictEqual(x._s, 401);
  x = await Y6('DELETE', '/laud/eemaldatud'); assert.ok(x.ok && x.n === 1, JSON.stringify(x));
  let v6b = await Y6('GET', '/yritus');
  assert.strictEqual(v6b.laud_eemaldatud.length, 0); assert.ok(!v6b.ajalugu.some(z => z.tekst.endsWith(': ' + L[2].nimi) && /eemaldati|taastati/.test(z.tekst)));
  x = await Y6('POST', `/laud/${L[2].id}/taasta`, {}); assert.ok(!x.ok, 'jäädavalt kustutatut ei saa taastada');
  L = (await RAUL('GET', '/yritus')).laud;
  x = await RAUL('PUT', '/laud/' + L[1].id, { nimi: 'Hani' }); assert.ok(!x.ok, 'Raul ei too seda');
  x = await RAUL('POST', `/laud/${L[1].id}/toon`, {}); x = await RAUL('PUT', '/laud/' + L[1].id, { nimi: 'Hani' }); assert.ok(x.ok, x.veateade);
  v6b = await Y6('GET', '/yritus');
  assert.strictEqual(v6b.laud.find(z => z.id === L[1].id).nimi, 'Hani'); assert.ok(v6b.ajalugu.some(z => / → Hani$/.test(z.tekst)));
  x = await Y6('PUT', '/laud/' + L[1].id, { nimi: 'Hani ahjus' }); assert.ok(x.ok);
  ok('nimetuse muutmine: tooja ja admin saavad, teised mitte; ajalukku');
  x = await RAUL('POST', '/kulud', { kid: kid(), nimetus: 'Viljandiveemaksud', summa: '0,90', kuupaev: '2026-12-13', maksja_inimene_id: i6('Raul'), viis: 'koik_rahakotid' }); assert.ok(x.ok, x.veateade);
  const kVee = x.id;
  x = await Y6('DELETE', '/kulud/' + kVee); assert.ok(!x.ok, 'aktiivset ei kustuta');
  x = await RAUL('POST', `/kulud/${kVee}/tyhista`, { pohjus: 'vale' }); assert.ok(x.ok);
  const vRaul = await RAUL('GET', '/yritus');
  assert.ok(!vRaul.kulud.some(z => z.id === kVee), 'osaleja ei näe tühistatut'); assert.ok(!vRaul.ajalugu.some(z => z.kulu_id === kVee));
  assert.ok((await Y6('GET', '/yritus')).kulud.some(z => z.id === kVee && z.tyhistatud), 'admin näeb');
  x = await RAUL('DELETE', '/kulud/' + kVee); assert.strictEqual(x._s, 401);
  x = await Y6('DELETE', '/kulud/' + kVee); assert.ok(x.ok, x.veateade);
  assert.ok(!(await Y6('GET', '/yritus')).kulud.some(z => z.id === kVee));
  ok('tühistatud kulu: osalejad ei näe, admin kustutab jäädavalt');
  ok('admin kustutab eemaldatud asjad jäädavalt (koos eemaldamise ajalooga); osaleja ei saa');
  x = await RAUL('POST', `/laud/${L[0].id}/toon`, { ei: true }); assert.ok(x.ok);
  assert.strictEqual((await RAUL('GET', '/yritus')).laud[0].toojad.length, 0);
  x = await RAUL('POST', '/laud', { nimed: 'a\nb\nc\nd\ne\nf' }); assert.ok(!x.ok);
  ok('„Kes mida toob“: admin teeb nimekirja, osaleja märgib/loobub, soovitab, admin määrab teise eest');

  // ── Lühikesed lingid ──
  const kL = await A('POST', `/admin/inimesed/${i6('Raul')}/kutse`, {});
  assert.ok(/^raul-[a-z0-9]{6}$/.test(kL.kood), kL.kood);
  let rr = await fetch(BASE + '/k/' + kL.kood, { redirect: 'manual' });
  assert.strictEqual(rr.status, 302); assert.strictEqual(rr.headers.get('location'), '/kj/' + kL.voti);
  rr = await fetch(BASE + '/k/raul-zzzzzz', { redirect: 'manual' }); assert.strictEqual(rr.headers.get('location'), '/kj/' + '0'.repeat(32));
  const kut6 = (await Y6('GET', '/yritus')).haldus.kutsed.find(k => k.inimene_id === i6('Raul'));
  await A('DELETE', '/admin/kutsed/' + kut6.id);
  rr = await fetch(BASE + '/k/' + kL.kood, { redirect: 'manual' }); assert.strictEqual(rr.headers.get('location'), '/kj/' + '0'.repeat(32));
  const kLiisu = await A('POST', `/admin/inimesed/${i6('Liisu')}/kutse`, {}); assert.ok(kLiisu.kood.startsWith('liisu-'));
  ok('lühikesed kutselingid /k/<nimi-xxxxxx>: suunavad, tühistatud ei kehti');

  // Kontrollnäite andmed ekraanitestideks
  console.log('\nTESTI_ANDMED ' + JSON.stringify({ yid, ralf_voti: null }));
  console.log(`\n${n} kontrolli läbitud`);
})().catch(e => { console.error('\n✗ VIGA:', e && e.stack || e); process.exit(1); });
