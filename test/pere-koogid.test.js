// KULINAARIA teistele peredele: admin lubab töötajale (Liisi) Kulinaaria -> Liisi loob oma köögi -> pereliikmed liituvad
// lingiga ilma kontota, Liisi kinnitab („Luba“). Admin näeb ainult köökide nimekirja, mitte sisu.
// AINULT lokaalse arendusserveri vastu:  BASE=http://localhost:8099 DATABASE_URL=... ADMIN_PIN=1234 node test/pere-koogid.test.js
const assert = require('assert');
const { Pool } = require('pg');
const BASE = process.env.BASE || 'http://localhost:8099';
if (!/^http:\/\/(localhost|127\.0\.0\.1)/.test(BASE) || !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL || '')) { console.error('Ainult lokaalses keskkonnas!'); process.exit(1); }
const db = new Pool({ connectionString: process.env.DATABASE_URL });
let n = 0; const ok = (t) => { n++; console.log('✓', t); };
const opid = () => 'op-' + Math.random().toString(36).slice(2, 14);
const uid = () => 'r' + Math.random().toString(36).slice(2, 14);
async function req(h, meetod, tee, keha) {
  const p = Object.assign({}, h);
  if (keha !== undefined) p['Content-Type'] = 'application/json';
  const r = await fetch(BASE + '/api/pere' + tee, { method: meetod, headers: p, body: keha !== undefined ? JSON.stringify(keha) : undefined });
  const t = await r.text(); try { return Object.assign(JSON.parse(t), { _s: r.status }); } catch (e) { return { _s: r.status }; }
}
const konto = (tok) => (m, t, k) => req({ 'x-session-token': tok }, m, t, k);
const seanss = (s) => (m, t, k) => req({ 'x-pere-seanss': s }, m, t, k);
const avalik = (m, t, k) => req({}, m, t, k);
async function login(nimi, pin) {
  await db.query(`INSERT INTO workers (nimi, pin, aktiivne) VALUES ($1,$2,true) ON CONFLICT (pin) DO UPDATE SET nimi=EXCLUDED.nimi, aktiivne=true`, [nimi, pin]);
  return (await (await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }) })).json()).token;
}
(async () => {
  await fetch(BASE + '/api/pere/kontroll');
  const ADMIN = (await (await fetch(BASE + '/api/auth/admin-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: process.env.ADMIN_PIN || '1234' }) })).json()).token;
  const LIISI = await login('Liisi Palk (TEST)', '987003'), MART = await login('Mart Töötaja (TEST)', '987004');
  const wid = (await db.query(`SELECT id FROM workers WHERE pin='987003'`)).rows[0].id;
  const mid = (await db.query(`SELECT id FROM workers WHERE pin='987004'`)).rows[0].id;
  await db.query(`DELETE FROM pere_leibkonnad WHERE id IN (SELECT leibkond_id FROM pere_liikmed WHERE kasutaja IN ($1,$2))`, ['w' + wid, 'w' + mid]);
  await db.query(`DELETE FROM pere_lubatud WHERE worker_id IN ($1,$2)`, [wid, mid]);
  const A = konto(ADMIN), L = konto(LIISI), M = konto(MART);

  // Admini oma köök (kui puudub) — et kontrollida, et admin Liisi kööki ei näe
  if (!(await A('GET', '/mina')).liige) await A('POST', '/leibkond', { nimi: 'Ralfi köök (TEST2)', minu_nimi: 'Ralf' });

  assert.strictEqual((await L('GET', '/kontroll')).lubatud, false);
  assert.strictEqual((await L('POST', '/leibkond', { nimi: 'Liisi köök' }))._s, 403);
  assert.strictEqual((await L('GET', '/admin/lubatud'))._s, 401, 'töötaja ei saa õigusi jagada');
  const lub = await A('GET', '/admin/lubatud');
  assert.ok(lub.tootajad.some(t => t.id === wid && !t.lubatud));
  assert.ok((await A('POST', '/admin/lubatud/' + wid, { lubatud: true })).ok);
  let r = await L('GET', '/kontroll');
  assert.ok(r.lubatud && !r.liige, 'Liisi näeb kaarti „loo oma köök“');
  assert.strictEqual((await M('POST', '/leibkond', { nimi: 'Mardi köök' }))._s, 403, 'lubamata töötaja ei saa kööki luua');
  r = await L('POST', '/leibkond', { nimi: 'Palgi köök (TEST2)', minu_nimi: 'Liisi' });
  assert.ok(r.ok);
  const lmaitsed = await L('GET', '/maitsed');
  assert.ok(lmaitsed.road.length >= 79 && lmaitsed.road.every(x => x.juhis), 'Liisi köögis on 79 rooga retseptidega');
  ok('admin lubas Liisile Kulinaaria; Liisi lõi oma köögi (79 rooga retseptidega); lubamata töötaja kööki luua ei saa');

  // Liisi lisab kauba — admin ei näe seda oma köögis ega saa Liisi köögi sisu lugeda
  await L('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'Liisi salajane juust' } }] });
  const aList = await A('GET', '/nimekiri');
  assert.ok(!aList.read.some(x => /salajane/.test(x.nimi)), 'admini nimekirjas pole Liisi kaupa');
  const koogid = await A('GET', '/admin/koogid');
  const lk = koogid.koogid.find(x => x.nimi === 'Palgi köök (TEST2)');
  assert.ok(lk && lk.omanik === 'Liisi Palk (TEST)' && lk.liikmeid === 1);
  assert.deepStrictEqual(Object.keys(lk).sort(), ['id', 'liikmeid', 'loodud', 'nimi', 'omanik'], 'ülevaates ainult nimi, omanik, liikmete arv');
  ok('admin näeb ainult köökide nimekirja (nimi, omanik, liikmete arv) — Liisi köögi sisu ei näe');

  // Pereliige liitub lingiga ilma kontota
  const kutse = await L('POST', '/kutse');
  const info = await avalik('GET', '/kutse/' + kutse.voti + '/info');
  assert.ok(info.ok && info.pere === 'Palgi köök (TEST2)');
  const t1 = await avalik('POST', '/kutse/' + kutse.voti + '/taotle', { nimi: 'Kaspar' });
  assert.ok(t1.ok && /^[a-f0-9]{48}$/.test(t1.voti));
  assert.strictEqual((await avalik('GET', '/taotlus/' + t1.voti)).olek, 'ootel');
  assert.strictEqual((await avalik('GET', '/nimekiri'))._s, 401, 'link üksi ligipääsu ei anna');
  assert.strictEqual((await A('GET', '/taotlused')).taotlused.filter(x => x.nimi === 'Kaspar').length, 0, 'admin ei näe Liisi köögi liitujaid');
  const soovid = await L('GET', '/taotlused');
  const kaspariSoov = soovid.taotlused.find(x => x.nimi === 'Kaspar');
  assert.ok(kaspariSoov);
  assert.ok((await L('POST', '/taotlused/' + kaspariSoov.id + '/luba', {})).ok);
  r = await avalik('GET', '/taotlus/' + t1.voti);
  assert.strictEqual(r.olek, 'lubatud'); assert.ok(/^[a-f0-9]{64}$/.test(r.seanss));
  const KASPAR = r.seanss;
  assert.strictEqual((await avalik('GET', '/taotlus/' + t1.voti)).olek, 'kasutatud', 'seanss antakse kätte ainult üks kord');
  const K = seanss(KASPAR);
  const kMina = await K('GET', '/mina');
  assert.ok(kMina.ok && kMina.konto.kerge && kMina.liige.nimi === 'Kaspar' && kMina.leibkond.nimi === 'Palgi köök (TEST2)');
  assert.ok((await K('GET', '/nimekiri')).read.some(x => /salajane/.test(x.nimi)), 'Kaspar näeb Liisi köögi nimekirja');
  await K('POST', '/toimingud', { toimingud: [{ op_id: opid(), tyyp: 'lisa', id: uid(), valjad: { nimi: 'Kaspari piim' } }] });
  assert.ok((await L('GET', '/nimekiri')).read.some(x => x.nimi === 'Kaspari piim'));
  assert.strictEqual((await K('POST', '/kutse'))._s, 403, 'lingiga liige kutseid ei tee');
  assert.strictEqual((await K('POST', '/leibkond', { nimi: 'x' }))._s, 403, 'lingiga liige kööki ei loo');
  assert.strictEqual((await K('GET', '/admin/koogid'))._s, 401);
  const vr = await fetch(BASE + '/api/pere/voog?_pere=' + KASPAR, { signal: AbortSignal.timeout(1500) }).then(x => x.status).catch(() => 0);
  assert.strictEqual(vr, 200, 'reaalajas uuendused töötavad ka lingiga liikmel');
  ok('Kaspar liitus lingiga ilma kontota pärast Liisi „Luba“; näeb ja muudab ainult Liisi kööki; kutseid ega kööki teha ei saa');

  // Keelatud soov ja sama inimene uue telefoniga
  const t2 = await avalik('POST', '/kutse/' + kutse.voti + '/taotle', { nimi: 'Võõras' });
  const s2 = (await L('GET', '/taotlused')).taotlused.find(x => x.nimi === 'Võõras');
  await L('POST', '/taotlused/' + s2.id + '/keela');
  assert.strictEqual((await avalik('GET', '/taotlus/' + t2.voti)).olek, 'keelatud');
  await K('POST', '/inimesed', { nimi: 'Kaspar', lemmikud: ['Pitsa'] });
  const t3 = await avalik('POST', '/kutse/' + kutse.voti + '/taotle', { nimi: 'Kaspar' });
  const s3 = (await L('GET', '/taotlused'));
  const kaspariLiige = s3.lingiga_liikmed.find(x => x.nimi === 'Kaspar');
  await L('POST', '/taotlused/' + s3.taotlused.find(x => x.nimi === 'Kaspar').id + '/luba', { liige_id: kaspariLiige.id });
  const K2 = seanss((await avalik('GET', '/taotlus/' + t3.voti)).seanss);
  const prof = (await K2('GET', '/maitsed')).inimesed.find(x => x.mina);
  assert.ok(prof && prof.nimi === 'Kaspar' && prof.lemmikud.includes('Pitsa'), 'uus telefon, sama profiil ja lemmikud');
  assert.strictEqual((await L('GET', '/mina')).liikmed.filter(x => x.nimi === 'Kaspar').length, 1, 'topelt-Kasparit ei teki');
  ok('keelatud soov ei saa ligipääsu; sama inimene uue telefoniga seotakse vana liikmega (profiil alles)');

  // Väljalogimine, eemaldamine, tühistatud kutse
  await K2('DELETE', '/seanss');
  assert.strictEqual((await K2('GET', '/nimekiri'))._s, 401);
  const kid = (await L('GET', '/mina')).liikmed.find(x => x.nimi === 'Kaspar').id;
  await L('DELETE', '/liikmed/' + kid);
  assert.strictEqual((await K('GET', '/nimekiri'))._s, 401, 'eemaldatud liikme seanss ei kehti');
  await L('DELETE', '/kutse');
  assert.ok((await avalik('POST', '/kutse/' + kutse.voti + '/taotle', { nimi: 'Hiline' })).aegunud);
  ok('väljalogimine ja eemaldamine lõpetavad ligipääsu kohe; tühistatud kutsega liituda ei saa');

  // Admin võtab loa ära -> olemasolev köök jääb Liisile alles, uut luua ei saa
  await A('POST', '/admin/lubatud/' + wid, { lubatud: false });
  assert.ok((await L('GET', '/nimekiri')).ok, 'olemasolev köök jääb alles');
  ok('loa äravõtmine ei kustuta Liisi köögi andmeid');
  await db.end();
  console.log(`\n${n} testi läbitud`);
  process.exit(0);
})().catch(e => { console.error('✗', e); process.exit(1); });
