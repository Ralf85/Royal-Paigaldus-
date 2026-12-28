// „Mis meil puudu on?“ API läbitest — vastuvõtutestid 1–3. AINULT lokaalse arendusserveri vastu (loob testandmeid,
// lisab kolm testtöötajat ja kustutab admini pere-liikmesuse kohalikus andmebaasis).
//   node test/pere-ai-mock.js &
//   ANTHROPIC_API_URL=http://localhost:8098/v1/messages ANTHROPIC_API_KEY=test DATABASE_URL=... ADMIN_PIN=1234 PORT=8099 node server.js &
//   BASE=http://localhost:8099 DATABASE_URL=... ADMIN_PIN=1234 node test/pere-api.test.js
const assert = require('assert');
const { Pool } = require('pg');
const BASE = process.env.BASE || 'http://localhost:8099';
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE) || !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || '')) {
  console.error('Ainult lokaalses keskkonnas!'); process.exit(1);
}
const db = new Pool({ connectionString: process.env.DATABASE_URL });
let n = 0;
const ok = (nimi) => { n++; console.log('✓', nimi); };
const uid = () => 'r' + Math.random().toString(36).slice(2, 14);
const opid = () => 'op-' + Math.random().toString(36).slice(2, 14);
const oota = (ms) => new Promise(r => setTimeout(r, ms));

async function req(tok, meetod, tee, keha) {
  const h = { 'x-session-token': tok };
  let body;
  if (keha instanceof FormData) body = keha;
  else if (keha !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(keha); }
  const r = await fetch(BASE + '/api/pere' + tee, { method: meetod, headers: h, body });
  const t = await r.text();
  try { return Object.assign(JSON.parse(t), { _s: r.status }); } catch (e) { return { _s: r.status, _t: t }; }
}
const K = (tok) => (m, t, k) => req(tok, m, t, k);

// Kuulab reaalajas uuendusi (SSE) nagu teine telefon
function kuula(tok) {
  const syndmused = [];
  const ctrl = new AbortController();
  const valmis = fetch(BASE + '/api/pere/voog?_token=' + tok, { signal: ctrl.signal }).then(async r => {
    if (r.status !== 200) { syndmused.push({ viga: r.status }); return; }
    const lugeja = r.body.getReader();
    const dek = new TextDecoder();
    let puhver = '';
    for (;;) {
      const { value, done } = await lugeja.read().catch(() => ({ done: true }));
      if (done) { syndmused.push({ suletud: true }); break; }
      puhver += dek.decode(value, { stream: true });
      let i;
      while ((i = puhver.indexOf('\n\n')) !== -1) {
        const plokk = puhver.slice(0, i); puhver = puhver.slice(i + 2);
        const ev = (plokk.match(/^event: (.*)$/m) || [])[1];
        const data = (plokk.match(/^data: (.*)$/m) || [])[1];
        if (ev) syndmused.push({ ev, data: data ? JSON.parse(data) : null });
      }
    }
  }).catch(() => {});
  return { syndmused, sulge: () => ctrl.abort(), valmis };
}
async function ootaSyndmust(k, tingimus, ms) {
  const lopp = Date.now() + (ms || 3000);
  while (Date.now() < lopp) { const s = k.syndmused.find(tingimus); if (s) return s; await oota(50); }
  return null;
}
async function loginTootaja(nimi, pin) {
  await db.query(`INSERT INTO workers (nimi, pin, aktiivne) VALUES ($1,$2,true) ON CONFLICT (pin) DO UPDATE SET nimi=EXCLUDED.nimi, aktiivne=true`, [nimi, pin]);
  const r = await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) })).json();
  assert.ok(r.token, 'sisselogimine ' + nimi);
  return r.token;
}
function fail(sisu, nimi) {
  const fd = new FormData();
  fd.append('fail', new Blob([sisu], { type: 'image/png' }), nimi || 'tsekk.png');
  return fd;
}

(async () => {
  // Puhas algus: eemaldame eelmise testi pere (esimene päring loob tabelid)
  await fetch(BASE + '/api/pere/kontroll');
  await db.query(`DELETE FROM pere_leibkonnad WHERE nimi LIKE '%(TEST)%'`).catch(() => {});
  await db.query(`DELETE FROM pere_liikmed WHERE kasutaja='admin'`).catch(() => {});
  const ADMIN = (await (await fetch(BASE + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: process.env.ADMIN_PIN || '1234' }) })).json()).token;
  assert.ok(ADMIN, 'admini sisselogimine');
  const LIISU = await loginTootaja('Liisu (TEST)', '987001');
  const VOORAS = await loginTootaja('Võõras (TEST)', '987002');
  const A = K(ADMIN), B = K(LIISU), V = K(VOORAS);
  await db.query(`DELETE FROM pere_liikmed WHERE kasutaja IN (SELECT 'w'||id FROM workers WHERE pin IN ('987001','987002'))`);

  // ═══ 1. JAGATUD POENIMEKIRI ═══
  let r = await A('POST', '/leibkond', { nimi: 'Meie pere (TEST)', minu_nimi: 'Ralf' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual((await B('GET', '/nimekiri'))._s, 403);
  ok('pere loodud; kutsumata konto ei näe nimekirja (403)');

  const kutse = await A('POST', '/kutse');
  assert.ok(kutse.ok && /^\/pere\/kutse\/[a-f0-9]{32}$/.test(kutse.url));
  assert.strictEqual((await B('POST', '/kutse'))._s, 403);
  const linkInfo = await fetch(BASE + '/api/pere/kutse/' + kutse.voti);
  assert.strictEqual(linkInfo.status, 401);
  ok('kutselink tehtud; link ilma kontota pere andmeid ei näita (401)');

  r = await B('GET', '/kutse/' + kutse.voti);
  assert.ok(r.ok && r.pere === 'Meie pere (TEST)' && !r.juba_liige);
  r = await B('POST', '/kutse/' + kutse.voti + '/liitu', { nimi: 'Liisu' });
  assert.ok(r.ok);
  r = await B('GET', '/mina');
  assert.strictEqual(r.leibkond.nimi, 'Meie pere (TEST)'); assert.strictEqual(r.liige.roll, 'liige');
  assert.strictEqual(r.kutse, null, 'liige ei näe kutselinki');
  ok('B liitus olemasoleva kontoga ja jõuab ühisele nimekirjale');

  // B lisab kodust piima — A näeb kohe (ilma värskenduseta)
  const aVoog = kuula(ADMIN), bVoog = kuula(LIISU);
  assert.ok(await ootaSyndmust(aVoog, s => s.ev === 'tere'));
  assert.ok(await ootaSyndmust(bVoog, s => s.ev === 'tere'));
  const piimId = uid();
  r = await B('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'lisa', id: piimId, valjad: { nimi: 'Piim', kogus: 2, yhik: 'l' } }] });
  assert.ok(r.tulemused[0].ok && r.tulemused[0].rida.kategooria === 'Piimatooted ja munad');
  let s = await ootaSyndmust(aVoog, x => x.ev === 'read' && x.data.read.some(q => q.id === piimId));
  assert.ok(s, 'A sai piima kohe kätte');
  ok('B lisab piima -> A näeb seda kohe (reaalajas, ilma värskenduseta)');

  r = await A('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'ostetud', id: piimId, ostetud: true }] });
  assert.ok(r.tulemused[0].rida.ostetud);
  s = await ootaSyndmust(bVoog, x => x.ev === 'read' && x.data.read.some(q => q.id === piimId && q.ostetud && q.ostetud_kes === 'Ralf'));
  assert.ok(s, 'B näeb ostetuks märkimist');
  ok('A märgib ostetuks -> B näeb tulemust');

  // Samaaegsed muudatused: eri ridadel ja sama rea eri väljadel ei kirjuta üksteist üle
  const leibId = uid(), munadId = uid();
  await A('POST', '/toimingud', { toimingud: [
    { op_id: opid(), tyyp: 'lisa', id: leibId, valjad: { nimi: 'Leib' } },
    { op_id: opid(), tyyp: 'lisa', id: munadId, valjad: { nimi: 'Munad', kogus: 10, yhik: 'tk' } }] });
  await Promise.all([
    A('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'muuda', id: leibId, valjad: { kogus: 2 } }] }),
    B('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'muuda', id: munadId, valjad: { markus: 'vabapidamise' } }] }),
    B('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'muuda', id: leibId, valjad: { markus: 'rukkileib' } }] })
  ]);
  let list = (await B('GET', '/nimekiri')).read;
  const leib = list.find(x => x.id === leibId), munad = list.find(x => x.id === munadId);
  assert.strictEqual(leib.kogus, 2); assert.strictEqual(leib.markus, 'rukkileib'); assert.strictEqual(munad.markus, 'vabapidamise'); assert.strictEqual(munad.kogus, 10);
  ok('samaaegsed muudatused eri ridadel (ja sama rea eri väljadel) jäävad mõlemad alles');

  // Ühendus katkes: telefon saadab ootel muudatused taastumisel — kaks korda (vastus jäi tulemata). Topeltridu ei teki.
  const ootel = [{ op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'Banaanid', kogus: 1, yhik: 'kg' } },
    { op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'Õunad' } }];
  const r1 = await B('POST', '/toimingud', { toimingud: ootel });
  const r2 = await B('POST', '/toimingud', { toimingud: ootel });
  assert.ok(r1.tulemused.every(x => x.ok)); assert.ok(r2.tulemused.every(x => x.korduv));
  // ka uue op_id-ga sama rida (sama rea id) ei teki teist korda
  await B('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'lisa', id: ootel[0].id, valjad: { nimi: 'Banaanid' } }] });
  list = (await A('GET', '/nimekiri')).read;
  assert.strictEqual(list.filter(x => x.nimi === 'Banaanid').length, 1); assert.strictEqual(list.filter(x => x.nimi === 'Õunad').length, 1);
  ok('ühenduse taastumisel sünkroonitakse ootel muudatused ilma topeltridadeta');

  // Sama toode juba ostmata nimekirjas -> näita olemasolevat rida, ära liida
  r = await A('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'munad', kogus: 6, yhik: 'tk' } }] });
  assert.ok(r.tulemused[0].olemas && r.tulemused[0].olemas.id === munadId && r.tulemused[0].olemas.kogus === 10);
  const tav = await A('POST', '/tavalised', { nimi: 'Munad', kogus: 10, yhik: 'tk' });
  r = await A('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'tavaline_lisa', id: uid(), tavaline_id: tav.id }] });
  assert.ok(r.tulemused[0].olemas, '„Meie tavalised“ näitab olemasolevat rida');
  r = await A('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'Munad laktoosivabad' } }] });
  assert.ok(r.tulemused[0].rida, 'eri variant lisatakse eraldi');
  const tavP = await A('POST', '/tavalised', { nimi: 'Kohv' });
  r = await B('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'tavaline_lisa', id: uid(), tavaline_id: tavP.id }] });
  assert.ok(r.tulemused[0].rida && r.tulemused[0].rida.nimi === 'Kohv');
  ok('„Meie tavalised“ ühe puudutusega; sama toode -> olemasolev rida, eri variante ei liideta');

  // „Eemalda ostetud“ jätab ostmata alles
  r = await A('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'eemalda_ostetud', ids: [piimId] }] });
  assert.strictEqual(r.tulemused[0].eemaldatud, 1);
  list = (await A('GET', '/nimekiri')).read;
  assert.ok(!list.some(x => x.id === piimId)); assert.ok(list.some(x => x.id === leibId));
  ok('„Eemalda ostetud“ jätab ostmata read alles');

  // Võõras konto: ei loe, ei muuda, ei kuula
  assert.strictEqual((await V('GET', '/nimekiri'))._s, 403);
  assert.strictEqual((await V('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'kustuta', id: leibId }] }))._s, 403);
  assert.strictEqual((await V('GET', '/varu'))._s, 403);
  assert.strictEqual((await V('GET', '/maitsed'))._s, 403);
  const vVoog = kuula(VOORAS);
  assert.ok(await ootaSyndmust(vVoog, x => x.viga === 403));
  assert.ok((await A('GET', '/nimekiri')).read.some(x => x.id === leibId));
  ok('võõras konto ei saa lugeda, muuta ega uuendusi kuulata');

  // Tühistatud kutse ei tööta; eemaldatud liige kaotab ligipääsu kohe
  await A('DELETE', '/kutse');
  r = await V('POST', '/kutse/' + kutse.voti + '/liitu', {});
  assert.ok(!r.ok && r.aegunud);
  assert.strictEqual((await V('GET', '/nimekiri'))._s, 403);
  const kutse2 = await A('POST', '/kutse');
  assert.ok((await V('POST', '/kutse/' + kutse2.voti + '/liitu', {})).ok);
  const vVoog2 = kuula(VOORAS);
  assert.ok(await ootaSyndmust(vVoog2, x => x.ev === 'tere'));
  const liikmed = (await A('GET', '/mina')).liikmed;
  const vId = liikmed.find(x => /Võõras/.test(x.nimi)).id;
  assert.ok(!(await B('DELETE', '/liikmed/' + vId)).ok);
  assert.ok((await A('DELETE', '/liikmed/' + vId)).ok);
  assert.strictEqual((await V('GET', '/nimekiri'))._s, 403);
  assert.ok(await ootaSyndmust(vVoog2, x => x.suletud), 'eemaldatu voog suleti');
  await A('DELETE', '/kutse');
  ok('tühistatud kutse ei anna ligipääsu; eemaldatud liige kaotab ligipääsu ja uuendused kohe');

  // ═══ 2. TŠEKIST KODUVARUSSE ═══
  const epood = fail('EPOOD tellimus B-55821 pilt 1');
  r = await B('POST', '/tsekk/loe', epood);
  assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(r.tsekk.tyyp, 'epood');
  const ebakindel = r.tsekk.read.find(x => !x.kindel); const mittetoit = r.tsekk.read.find(x => !x.toit);
  assert.ok(ebakindel && mittetoit, 'ebakindel ja mittetoidu rida on märgitud');
  // Kasutaja: parandab nime, jätab ebakindla ja nõudepesuvahendi vahele
  const valitud = r.tsekk.read.filter(x => x.kindel && x.toit).map(x => x.nimi === 'Hapukoor' ? Object.assign({}, x, { nimi: 'Hapukoor 20%' }) : x);
  const kinn = await B('POST', `/tsekk/${r.tsekk.id}/kinnita`, { read: valitud, tyyp: 'epood', kohal: false });
  assert.ok(kinn.ok && kinn.ootab);
  let varu = await A('GET', '/varu');
  assert.strictEqual(varu.varu.length, 0, 'enne kättesaamist ei lähe midagi varusse');
  assert.strictEqual(varu.tellimused[0].olek, 'ootab');
  r = await A('POST', '/tsekk/loe', fail('EPOOD tellimus B-55821 pilt 1'));
  assert.ok(r.duplikaat, 'sama fail');
  r = await A('POST', '/tsekk/loe', fail('EPOOD tellimus B-55821 teine foto'));
  assert.ok(r.duplikaat, 'sama tellimus teise pildina');
  const tsekkId = varu.tellimused[0].id;
  const [k1, k2] = await Promise.all([A('POST', `/tsekk/${tsekkId}/kohale`), B('POST', `/tsekk/${tsekkId}/kohale`)]);
  assert.ok(k1.ok && k2.ok && (k1.juba || k2.juba), 'teine kinnitus ei lisa uuesti');
  varu = (await A('GET', '/varu')).varu;
  assert.deepStrictEqual(varu.map(v => v.nimi).sort(), ['Hapukoor 20%', 'Piim']);
  assert.strictEqual(varu.find(v => v.nimi === 'Piim').kogus, 2);
  assert.ok(!varu.some(v => /Nõude|Kr\./.test(v.nimi)), 'vahele jäetud read ei läinud varusse');
  ok('TEST 2: sama e-poe tšekk kaks korda -> varusse ainult üks kord ja alles pärast kättesaamist');

  // Pere vaates pole tšekipilti ega makseinfot
  const varuToores = JSON.stringify(await B('GET', '/varu'));
  assert.ok(!/23[.,]4|kokku|rasi|sormejalg|url/i.test(varuToores), 'makseinfo/pilt ei lähe pere vaatesse');
  ok('pere ühises vaates on tooted, mitte tšekipilt ega makseinfo');

  // Kontrollivahemik
  const hapuk = varu.find(v => v.nimi === 'Hapukoor 20%');
  await A('PATCH', '/varu/' + hapuk.id, { kontroll_paevi: 3 });
  await db.query(`UPDATE pere_varu SET viimati_kontrollitud = NOW() - INTERVAL '4 days' WHERE id=$1`, [hapuk.id]);
  varu = (await B('GET', '/varu')).varu;
  let h = varu.find(v => v.id === hapuk.id);
  assert.strictEqual(h.tegelik_olek, 'kontrolli'); assert.strictEqual(h.olek, 'olemas');
  ok('TEST 2: kontrollivahemik möödus -> „Kontrolli“, mitte „Otsas“');
  await B('PATCH', '/varu/' + hapuk.id, { olek: 'olemas' });
  h = (await B('GET', '/varu')).varu.find(v => v.id === hapuk.id);
  assert.strictEqual(h.tegelik_olek, 'olemas');
  r = await B('PATCH', '/varu/' + hapuk.id, { olek: 'otsas' });
  assert.strictEqual(r.rida.tegelik_olek, 'otsas'); assert.strictEqual(r.rida.kogus, null);
  await B('PATCH', '/varu/' + hapuk.id, { olek: 'olemas' });
  ok('olek muutub ühe vajutusega („Olemas“ nullib kontrolliaja); kogus teadmata on NULL');

  // Tavaline poe tšekk läheb kohe (pärast ülevaatust) varusse; sama ostu teine foto on duplikaat
  r = await A('POST', '/tsekk/loe', fail('POOD Rimi'));
  assert.strictEqual(r.tsekk.tyyp, 'pood');
  await A('POST', `/tsekk/${r.tsekk.id}/kinnita`, { read: r.tsekk.read });
  assert.ok((await A('POST', `/tsekk/${r.tsekk.id}/kinnita`, { read: r.tsekk.read })).juba);
  assert.ok((await A('POST', '/tsekk/loe', fail('POOD Rimi teine pilt'))).duplikaat);
  varu = (await A('GET', '/varu')).varu;
  assert.strictEqual(varu.filter(v => v.nimi === 'Pasta').length, 1);
  ok('poe tšekk -> varusse pärast ülevaatust, uuesti kinnitamine ega teine foto ei duubelda');

  // ═══ 3. PERE MAITSED JA ÕHTUSÖÖK ═══
  r = await A('POST', '/inimesed', { nimi: 'Ralf', lemmikud: ['Spagetid bolognese'], ei_meeldi: [], ei_tohi: [] });
  assert.ok(r.ok);
  const ralf = r.inimene.id;
  const gren = (await A('POST', '/inimesed', { nimi: 'Gren', laps: true, lemmikud: ['Makaronid hakklihaga'], ei_meeldi: ['sibul'] })).inimene.id;
  const lauren = (await B('POST', '/inimesed', { nimi: 'Lauren', laps: true, lemmikud: 'Makaronid hakklihaga, Pannkoogid moosiga' })).inimene.id;
  const liisu = (await B('POST', '/inimesed', { nimi: 'Liisu', ei_tohi: ['pähklid'] })).inimene.id;
  assert.strictEqual((await A('PATCH', '/inimesed/' + liisu, { ei_tohi: [] }))._s, 403, 'teise täiskasvanu profiili ei muuda');
  assert.ok((await A('PATCH', '/inimesed/' + lauren, { ei_meeldi: ['seened'] })).ok, 'lapse profiili muudab iga täiskasvanu');
  assert.ok(!(await A('POST', '/inimesed', { nimi: 'Ralf 2' })).ok, 'üks oma profiil konto kohta');
  ok('profiilid: täiskasvanu oma + lapsed ilma kontota; „Lemmikud“, „Ei meeldi“, „Ei tohi süüa“ eraldi');
  // Ralf tegi kogemata Liisule lapse profiili -> muudab täiskasvanuks; Liisu seob selle hiljem oma kontoga
  await B('DELETE', '/inimesed/' + liisu);
  const liisuLaps = (await A('POST', '/inimesed', { nimi: 'Liisu', laps: true, ei_meeldi: ['koriander'] })).inimene.id;
  r = await A('PATCH', '/inimesed/' + liisuLaps, { laps: false });
  assert.ok(r.ok && r.inimene.laps === false && r.inimene.taiskasvanu === false);
  const vaba = (await A('POST', '/inimesed', { nimi: 'Vanaema', laps: false, kontota: true })).inimene;
  assert.ok(!vaba.laps && !vaba.taiskasvanu, 'kontota täiskasvanu');
  assert.ok(!(await A('POST', '/inimesed/' + liisuLaps + '/mina')).ok, 'Ralfil on juba oma profiil');
  r = await B('POST', '/inimesed/' + liisuLaps + '/mina');
  assert.ok(r.ok && r.inimene.mina && !r.inimene.laps);
  assert.strictEqual((await A('PATCH', '/inimesed/' + liisuLaps, { ei_meeldi: [] }))._s, 403, 'nüüd muudab ainult Liisu ise');
  assert.ok(!(await B('POST', '/inimesed/' + vaba.id + '/mina')).ok, 'teist profiili enda omaks ei seo');
  assert.strictEqual((await B('GET', '/maitsed')).inimesed.filter(x => x.nimi === 'Liisu').length, 1);
  await B('PATCH', '/inimesed/' + liisuLaps, { ei_tohi: ['pähklid'] });
  await A('DELETE', '/inimesed/' + vaba.id);
  ok('lapse profiil -> täiskasvanu; Liisu seob olemasoleva profiili „See olen mina“ nupuga, topelt-Liisut ei teki');

  let m = await A('GET', '/maitsed');
  const mak = m.road.find(x => x.nimi === 'Makaronid hakklihaga');
  assert.ok((await B('PATCH', '/road/' + mak.id, { sagedus: '1k2' })).ok);
  r = await A('POST', '/soovitused', { sojad: [gren, lauren, ralf], aeg: 30 });
  assert.ok(r.soovitused.length >= 1 && r.soovitused.length <= 3);
  assert.strictEqual(r.soovitused[0].nimi, 'Makaronid hakklihaga'); assert.strictEqual(r.soovitused[0].silt, 'Pere lemmik');
  assert.ok(r.soovitused[0].kohandused.some(x => /sibul eraldi \(Gren\)/.test(x)), 'sibul eraldi Grenile');
  assert.ok(r.soovitused.every(x => !x.aeg_min || x.aeg_min <= 30), 'ajapiir');
  // Soovituse vaatamine ja koostisosade nimekirja lisamine EI lähe kordusena kirja
  await A('POST', '/lisa-puuduvad', { op_id: opid(), read: [{ nimi: 'Hakkliha', kogus: 500, yhik: 'g' }] });
  assert.strictEqual((await db.query('SELECT COUNT(*)::int AS n FROM pere_tehtud WHERE roog_id=$1', [mak.id])).rows[0].n, 0);
  const eile = (await A('GET', '/maitsed')).tana.split('-').map(Number);
  const eileKp = new Date(Date.UTC(eile[0], eile[1] - 1, eile[2] - 1)).toISOString().slice(0, 10);
  const op = opid();
  assert.ok((await B('POST', `/road/${mak.id}/tehtud`, { kuupaev: eileKp, op_id: op })).ok);
  assert.ok((await B('POST', `/road/${mak.id}/tehtud`, { kuupaev: eileKp, op_id: op })).juba, 'topeltvajutus ei lähe kaks korda');
  r = await A('POST', '/soovitused', { sojad: [gren, lauren, ralf] });
  assert.ok(!r.soovitused.some(x => x.id === mak.id), 'täna ei tule soovitustesse');
  const kasitsi = r.koik.find(x => x.id === mak.id);
  assert.strictEqual(kasitsi.olek, 'sagedus_tais'); assert.strictEqual(kasitsi.kasitsi, true); assert.strictEqual(kasitsi.viimati, eileKp);
  ok('TEST 3: laste lemmik, sagedus 1× 2 nädala jooksul, tehtud eile -> täna ei soovitata, käsitsi saab valida');
  m = await A('GET', '/maitsed');
  assert.strictEqual(m.road.find(x => x.id === mak.id).viimati, eileKp);
  ok('roa juures on näha, millal viimati tehti');

  // Range välistus
  await A('PATCH', '/inimesed/' + gren, { ei_tohi: ['gluteen'] });
  r = await A('POST', '/soovitused', { sojad: [gren, lauren] });
  const pastad = ['Makaronid hakklihaga', 'Kanapasta hapukoorekastmes', 'Spagetid bolognese', 'Pannkoogid moosiga'];
  assert.ok(!r.soovitused.some(x => pastad.includes(x.nimi)), 'gluteeniga roog ei tule soovitusse');
  assert.ok(r.koik.filter(x => pastad.includes(x.nimi)).every(x => x.olek === 'valistatud' && !x.kasitsi));
  assert.ok(!r.soovitused.some(x => x.nimi === 'Kanasupp' || x.nimi === 'Pelmeenid hapukoorega'), 'kontrollimata liittootega rooga ei paku');
  assert.ok(r.koik.find(x => x.nimi === 'Kanasupp').olek === 'kinnitamata');
  r = await A('POST', '/soovitused', { sojad: [lauren] });
  assert.ok(r.soovitused.some(x => pastad.includes(x.nimi)), 'kui Gren ei söö, arvestatakse ainult valitud inimestega');
  await A('PATCH', '/inimesed/' + gren, { ei_tohi: [] });
  ok('TEST 3: range välistus — sobimatut ega kontrollimata koostisega rooga ei pakuta; arvestatakse ainult valitud sööjaid');

  // Roa vaade: pasta olemas, hapukoor kontrolli, kana puudu; kasutaja kinnitab hapukoore -> nimekirja ainult kana
  const kp = m.road.find(x => x.nimi === 'Kanapasta hapukoorekastmes');
  await A('POST', '/varu', { nimi: 'Riivjuust', kogus: 200, yhik: 'g' });
  await db.query(`UPDATE pere_varu SET viimati_kontrollitud = NOW() - INTERVAL '5 days' WHERE nimi='Hapukoor 20%'`);
  let vaade = await B('GET', `/road/${kp.id}?sojaid=4`);
  const o = (nimi) => vaade.koostis.find(x => x.nimi === nimi);
  assert.strictEqual(o('pasta').olek, 'olemas'); assert.strictEqual(o('hapukoor').olek, 'kontrolli'); assert.ok(o('hapukoor').kysi);
  assert.strictEqual(o('kanafilee').olek, 'puudu'); assert.ok(vaade.roog.aeg_min > 0);
  await B('POST', '/varu-kinnita', { nimi: 'hapukoor', varu_id: o('hapukoor').varu.id });
  vaade = await B('GET', `/road/${kp.id}?sojaid=4`);
  assert.strictEqual(vaade.koostis.find(x => x.nimi === 'hapukoor').olek, 'olemas');
  const puuduvad = vaade.koostis.filter(x => x.olek === 'puudu' && x.pohi !== false).map(x => ({ nimi: x.nimi, kogus: x.kogus, yhik: x.yhik }));
  assert.deepStrictEqual(puuduvad.map(x => x.nimi), ['kanafilee']);
  // Mõlemad pereliikmed vajutavad samal ajal „Lisa puuduvad“
  const [l1, l2] = await Promise.all([A('POST', '/lisa-puuduvad', { op_id: opid(), read: puuduvad }), B('POST', '/lisa-puuduvad', { op_id: opid(), read: puuduvad })]);
  assert.strictEqual(l1.lisatud.length + l2.lisatud.length, 1);
  list = (await B('GET', '/nimekiri')).read;
  assert.strictEqual(list.filter(x => /^kanafilee$/i.test(x.nimi)).length, 1);
  assert.ok(!list.some(x => /hapukoor/i.test(x.nimi)), 'kinnitatud hapukoor ei läinud nimekirja');
  s = await ootaSyndmust(bVoog, x => x.ev === 'read' && x.data.read.some(q => /kanafilee/i.test(q.nimi)));
  assert.ok(s, 'teine pereliige sai kana kohe');
  ok('TEST 3: hapukoor kinnitatud, nimekirja läks ainult kana — teise pereliikme nimekirjas täpselt üks kord');

  // ═══ LAIENDUS 2: kataloog, kategooriad, üllatus, nädalamenüü, kommentaarid, retsept lingist ═══
  // Olemasolev pere saab kataloogi juurde; peidetud rooga tagasi ei tooda
  const lk = (await A('GET', '/mina')).leibkond.id;
  await db.query(`UPDATE pere_road SET aktiivne=false WHERE leibkond_id=$1 AND nimi='Omlett'`, [lk]);
  await db.query(`DELETE FROM pere_road WHERE leibkond_id=$1 AND nimi IN ('Tomatisupp','Seljanka')`, [lk]);
  await db.query(`UPDATE pere_leibkonnad SET kataloog_versioon=0 WHERE id=$1`, [lk]);
  m = await A('GET', '/maitsed');
  assert.ok(m.road.length >= 75, 'road: ' + m.road.length);
  assert.ok(m.road.some(r => r.nimi === 'Tomatisupp') && !m.road.some(r => r.nimi === 'Omlett'));
  assert.strictEqual((await db.query(`SELECT COUNT(*)::int AS n FROM pere_road WHERE leibkond_id=$1 AND LOWER(nimi)='omlett'`, [lk])).rows[0].n, 1);
  await Promise.all([A('GET', '/maitsed'), B('GET', '/maitsed')]);
  assert.strictEqual((await db.query(`SELECT COUNT(*) - COUNT(DISTINCT LOWER(nimi)) AS d FROM pere_road WHERE leibkond_id=$1`, [lk])).rows[0].d, '0');
  ok('olemasolev pere sai 79 roaga kataloogi; peidetud rooga tagasi ei tulnud, topelt road puuduvad');
  assert.ok(m.road.every(r => r.juhis && r.juhis.split('\n').length >= 3), 'kõigil kataloogiroogadel on valmistamisjuhis');
  const supp = m.road.find(r => r.nimi === 'Kanasupp');
  assert.ok((await A('PATCH', '/road/' + supp.id, { juhis: 'Meie viis: keeda vanaema moodi', link: 'https://nami-nami.ee/retseptid/kanasupp' })).ok);
  await db.query(`UPDATE pere_leibkonnad SET kataloog_versioon=0 WHERE id=$1`, [lk]);
  m = await A('GET', '/maitsed');
  vaade = await B('GET', `/road/${supp.id}`);
  assert.strictEqual(vaade.roog.juhis, 'Meie viis: keeda vanaema moodi', 'pere enda juhist üle ei kirjutata');
  assert.strictEqual(vaade.roog.link, 'https://nami-nami.ee/retseptid/kanasupp');
  await A('PATCH', '/road/' + supp.id, { link: 'javascript:alert(1)' });
  assert.strictEqual((await B('GET', `/road/${supp.id}`)).roog.link, null, 'ohtlik link ei salvestu');
  ok('retseptid: kõigil 79 roal juhis; pere enda juhis ja „Meie retsept“ (nami-nami) link jäävad alles');

  r = await A('POST', '/soovitused', { sojad: [gren, lauren, ralf], kategooria: 'supp' });
  assert.strictEqual(r.reziim, 'kategooria'); assert.ok(r.koik.length >= 12 && r.koik.every(x => x.kategooriad.includes('supp')));
  r = await A('POST', '/soovitused', { sojad: [gren, lauren, ralf], kategooria: 'kana' });
  assert.ok(r.koik.length >= 10 && r.koik.every(x => x.kategooriad.includes('kana')));
  r = await A('POST', '/soovitused', { sojad: [gren, lauren, ralf], kategooria: 'kiire' });
  assert.ok(r.koik.every(x => x.aeg_min <= 30));
  r = await A('POST', '/soovitused', { sojad: [gren, lauren, ralf], yllata: true });
  assert.ok(r.soovitused.length >= 3 && r.soovitused.length <= 4 && r.soovitused.every(x => x.olek === 'sobib'));
  ok('„Mida täna teed?“: Supp / Kana / Kiire näitavad oma roogi; „Üllata“ annab 3–4 sobivat');

  // Oma roog ja nädalamenüü
  r = await B('POST', '/road', { nimi: 'Liisu kanasalat', aeg_min: 20, kategooriad: ['kana', 'vale'], koostis: [{ nimi: 'kanafilee', kogus: 300, yhik: 'g' }, { nimi: 'salat', kogus: 1, yhik: 'tk' }] });
  assert.ok(r.ok);
  const omaId = r.id;
  m = await A('GET', '/maitsed');
  const oma = m.road.find(x => x.id === omaId);
  assert.deepStrictEqual(oma.kategooriad, ['kana']); assert.strictEqual(oma.allikas, 'oma');
  const kotl = m.road.find(x => x.nimi === 'Kotletid kartulipudruga');
  await A('POST', '/plaan', { roog_id: mak.id, sojaid: 4 });
  await B('POST', '/plaan', { roog_id: kotl.id, sojaid: 8 });
  await A('POST', '/plaan', { roog_id: omaId, sojaid: 4 });
  const pl = await B('GET', '/plaan/ostunimekiri');
  const hakk = pl.read.find(x => x.nimi === 'hakkliha');
  assert.strictEqual(hakk.kogus, 1500); assert.strictEqual(hakk.road.length, 2);
  assert.ok(hakk.nimekirjas, 'hakkliha on juba poenimekirjas (lisati varem)');
  assert.ok(pl.read.some(x => x.nimi === 'salat'));
  assert.strictEqual((await V('GET', '/plaan/ostunimekiri'))._s, 403);
  ok('oma roog kategooriaga; nädalamenüü ühine ostunimekiri liidab kogused ja näitab, mis on juba nimekirjas');

  // Tegime seda + kommentaar -> analüüs -> järgmisel korral roa vaates; retsepti muudatus
  r = await B('POST', `/road/${mak.id}/tehtud`, { op_id: opid(), hinne: 0, kommentaar: 'Liiga palju sibulat ja natuke liiga vürtsine' });
  assert.ok(r.ok && r.analuus.probleemid.some(p => p.tyyp === 'vahem' && p.koostis === 'sibul') && r.analuus.probleemid.some(p => p.tyyp === 'vurtsikas'));
  assert.strictEqual((await A('GET', '/plaan')).plaan.filter(x => x.roog_id === mak.id).length, 0, 'tehtud roog läks menüüst maha');
  vaade = await A('GET', `/road/${mak.id}`);
  const mk = vaade.roog.markused[0];
  assert.ok(mk && /sibulat/.test(mk.kommentaar) && mk.kes === 'Liisu');
  r = await A('POST', '/soovitused', { sojad: [gren, lauren, ralf], kategooria: 'liha' });
  assert.strictEqual(r.koik.find(x => x.id === mak.id).markusi, 1);
  const mud = mk.analuus.probleemid.find(p => p.muudatus).muudatus;
  assert.ok((await A('POST', `/road/${mak.id}/muudatus`, { tehtud_id: mk.id, koostis: mud.koostis, uus: mud.uus })).ok);
  vaade = await A('GET', `/road/${mak.id}`);
  assert.strictEqual(vaade.koostis.find(x => x.nimi === 'sibul').kogus, 0.5);
  assert.strictEqual(vaade.roog.markused.length, 0, 'lahendatud märkus ei näita enam');
  const aj = await A('GET', '/ajalugu');
  assert.ok(aj.ajalugu.some(x => x.nimi === 'Makaronid hakklihaga' && x.kes === 'Liisu' && x.hinne === 0));
  ok('kommentaar „liiga palju sibulat, liiga vürtsine“ -> analüüs, meeldetuletus roa juures, kokk muutis retsepti (sibul 0,5 tk); ajaloos näha');

  // Retsept lingist
  r = await A('POST', '/retsept-link', { url: 'http://localhost:8097/ld' });
  assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(r.allikas, 'leht');
  assert.strictEqual(r.retsept.nimi, 'Kõrvitsa-kanakarri'); assert.strictEqual(r.retsept.aeg_min, 45); assert.strictEqual(r.retsept.portsjonid, 4);
  assert.deepStrictEqual(r.retsept.koostis.map(k => [k.nimi, k.kogus, k.yhik]), [['kanafileed', 500, 'g'], ['kõrvitsat', 400, 'g'], ['kookospiima', 1, 'purk'], ['karripastat', 2, 'spl'], ['soola', 1, 'tl']]);
  assert.ok(r.retsept.koostis.find(k => k.nimi === 'karripastat').liit, 'karripasta on valmistoode');
  assert.strictEqual(r.retsept.koostis.find(k => k.nimi === 'soola').pohi, false);
  r = await A('POST', '/retsept-link', { url: 'http://localhost:8097/tekst' });
  assert.ok(r.ok && r.allikas === 'ai' && r.retsept.nimi === 'Vanaema kapsahautis' && r.retsept.koostis.length === 4);
  r = await A('POST', '/retsept-link', { url: 'http://localhost:8097/suuna' });
  assert.ok(!r.ok && /ei saa lugeda/.test(r.veateade), 'ümbersuunamine pilve metaandmetele blokeeritud');
  r = await A('POST', '/retsept-link', { url: 'http://192.168.1.1/' });
  assert.ok(!r.ok, 'sisevõrk blokeeritud');
  r = await A('POST', '/retsept-link', { url: 'file:///etc/passwd' });
  assert.ok(!r.ok);
  assert.strictEqual((await V('POST', '/retsept-link', { url: 'http://localhost:8097/ld' }))._s, 403);
  ok('retsept lingist: masinloetav leht ja tekstileht (AI) loetud; sisevõrgu ja ümbersuunamise aadressid blokeeritud');

  // ═══ TEAVITUSED ═══
  const teated = async () => (await fetch('http://localhost:8096/')).json();
  await oota(5000);   // varasemad lisamised (enne teavituste sisselülitamist) saavad oma kogumise lõpetada
  await teated();
  const sub = (nimi) => ({ endpoint: 'https://push.test/' + nimi + '-' + Date.now(), keys: { p256dh: 'BPk' + nimi, auth: 'a' + nimi } });
  const liisuSub = sub('liisu'), ralfSub = sub('ralf');
  assert.ok((await A('GET', '/teavitused/voti')).voti);
  assert.ok((await B('POST', '/teavitused', { subscription: liisuSub })).ok);
  assert.ok((await A('POST', '/teavitused', { subscription: ralfSub })).ok);
  assert.ok(!(await B('POST', '/teavitused', { subscription: { endpoint: 'http://10.0.0.1/x', keys: { p256dh: 'a', auth: 'b' } } })).ok, 'ainult https teavitusteenus');
  assert.strictEqual((await V('POST', '/teavitused', { subscription: sub('vooras') }))._s, 403);
  assert.strictEqual((await B('POST', '/teavitused/olek', { endpoint: liisuSub.endpoint })).sees, true);
  const korduvOp = opid();
  await A('POST', '/toimingud', { toimingud: [{ op_id: korduvOp, tyyp: 'lisa', id: uid(), valjad: { nimi: 'Jogurt' } }] });
  await oota(300);
  await A('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'Kurk' } }, { op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'Tomatid' } }] });
  await A('POST', '/toimingud', { toimingud: [{ op_id: korduvOp, tyyp: 'lisa', id: uid(), valjad: { nimi: 'Jogurt' } }] });   // korduv saatmine
  await A('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'muuda', id: leibId, valjad: { kogus: 3 } }] });     // muutmine ei teavita
  assert.strictEqual((await teated()).length, 0, 'enne kogumisaja lõppu ei saadeta');
  await oota(2200);
  let t = await teated();
  assert.strictEqual(t.length, 1, 'üks teade: ' + JSON.stringify(t));
  assert.strictEqual(t[0].endpoint, liisuSub.endpoint, 'teade läks Liisule, mitte lisajale endale');
  assert.strictEqual(t[0].sisu.body, 'Ralf lisas: jogurt, kurk, tomatid'); assert.strictEqual(t[0].sisu.url, '/pere');
  ok('Ralf lisas 3 kaupa -> Liisu sai ÜHE teate „Ralf lisas: jogurt, kurk, tomatid“, Ralf ise mitte; muutmine ei teavita');
  await B('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'Šokolaad' } }] });
  await oota(2200);
  t = await teated();
  assert.ok(t.length === 1 && t[0].endpoint === ralfSub.endpoint && t[0].sisu.body === 'Liisu lisas: šokolaad');
  await B('DELETE', '/teavitused', { endpoint: liisuSub.endpoint });
  assert.strictEqual((await B('POST', '/teavitused/olek', { endpoint: liisuSub.endpoint })).sees, false);
  await A('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'Mesi' } }] });
  await oota(2200);
  assert.strictEqual((await teated()).length, 0, 'väljalülitatud telefon teadet ei saa');
  ok('Liisu lisab -> Ralf saab teate; teavituse väljalülitamise järel teateid ei tule');

  aVoog.sulge(); bVoog.sulge(); vVoog.sulge(); vVoog2.sulge();
  await db.end();
  console.log(`\n${n} testi läbitud`);
  process.exit(0);
})().catch(e => { console.error('✗', e); process.exit(1); });
