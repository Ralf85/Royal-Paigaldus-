// Käivita: node test/kulujagaja-arvutus.test.js — kulujagaja arvutuste kontroll (ei vaja andmebaasi).
const assert = require('assert');
const KJ = require('../public/kulujagaja-arvutus');
let n = 0; const t = (nimi, f) => { f(); n++; console.log('✓', nimi); };

t('10 € / 3 = 3,34 + 3,33 + 3,33', () => assert.deepStrictEqual(KJ.jaotaVordselt(1000, 3), [334, 333, 333]));
t('sentideks', () => {
  assert.strictEqual(KJ.sentideks('12,5'), 1250); assert.strictEqual(KJ.sentideks('1 234,56 €'), 123456);
  assert.strictEqual(KJ.sentideks('0.1'), 10); assert.strictEqual(KJ.sentideks('1,234'), null); assert.strictEqual(KJ.sentideks('abc'), null);
});
t('eur', () => { assert.strictEqual(KJ.eur(123456), '1\u00a0234,56'); assert.strictEqual(KJ.eur(-5), '-0,05'); });
t('protsendid: jääk suurima murdosa järgi', () => {
  const r = KJ.arvutaJaotus({ summa: 1000, viis: 'protsendid', osalised: [{ rahakott_id: 1, protsent: 3333 }, { rahakott_id: 2, protsent: 3333 }, { rahakott_id: 3, protsent: 3334 }] });
  assert.ok(r.ok); assert.deepStrictEqual(r.osad.map(o => o.summa), [333, 333, 334]);
});
t('protsendid peavad olema 100%', () => assert.ok(!KJ.arvutaJaotus({ summa: 1000, viis: 'protsendid', osalised: [{ rahakott_id: 1, protsent: 5000 }, { rahakott_id: 2, protsent: 4000 }] }).ok));
t('summad peavad klappima', () => {
  assert.ok(!KJ.arvutaJaotus({ summa: 1000, viis: 'summad', osalised: [{ rahakott_id: 1, summa: 500 }, { rahakott_id: 2, summa: 499 }] }).ok);
  assert.ok(KJ.arvutaJaotus({ summa: 1000, viis: 'summad', osalised: [{ rahakott_id: 1, summa: 1000 }, { rahakott_id: 2, summa: 0 }] }).ok);
});
// Kontrollnäide: pere (rahakott 1: Annika=11, Raido=12), Ralf (rahakott 2, inimene 13)
const rk = [{ id: 1 }, { id: 2 }];
function kulu(summa, maksja, viis) {
  const osalised = viis === 'inimesed' ? [{ inimene_id: 11, rahakott_id: 1 }, { inimene_id: 12, rahakott_id: 1 }, { inimene_id: 13, rahakott_id: 2 }]
    : [{ rahakott_id: 1 }, { rahakott_id: 2 }];
  const j = KJ.arvutaJaotus({ summa, viis, osalised });
  assert.ok(j.ok, j.viga);
  return { summa, maksja_rahakott_id: maksja, osad: j.osad };
}
t('rahakottide järgi: Ralf maksab perele 45 €', () => {
  const s = KJ.saldod(rk, [kulu(6000, 1, 'koik_rahakotid'), kulu(3000, 1, 'koik_rahakotid')], []);
  assert.deepStrictEqual(KJ.makseplaan(s, [1, 2]), [{ kellelt: 2, kellele: 1, summa: 4500 }]);
});
t('kolme inimese vahel: Ralf maksab perele 30 €, pere sees ülekannet pole', () => {
  const s = KJ.saldod(rk, [kulu(6000, 1, 'inimesed'), kulu(3000, 1, 'inimesed')], []);
  const p = KJ.makseplaan(s, [1, 2]);
  assert.deepStrictEqual(p, [{ kellelt: 2, kellele: 1, summa: 3000 }]);
});
t('kinnitatud makse vähendab saldot', () => {
  const s = KJ.saldod(rk, [kulu(6000, 1, 'koik_rahakotid'), kulu(3000, 1, 'koik_rahakotid')], [{ kellelt: 2, kellele: 1, summa: 2000 }]);
  assert.strictEqual(s[2].saldo, -2500); assert.strictEqual(s[1].saldo, 2500);
});
t('vastassuunalised võlad tasaarveldatakse', () => {
  const k1 = { summa: 1000, maksja_rahakott_id: 1, osad: [{ rahakott_id: 2, summa: 1000 }] };
  const k2 = { summa: 600, maksja_rahakott_id: 2, osad: [{ rahakott_id: 1, summa: 600 }] };
  assert.deepStrictEqual(KJ.makseplaan(KJ.saldod(rk, [k1, k2], []), [1, 2]), [{ kellelt: 2, kellele: 1, summa: 400 }]);
});
t('juhuslikud kulud: saldod nullis, plaan tasandab kõik', () => {
  let seed = 7; const r = (m) => (seed = (seed * 1103515245 + 12345) % 2147483648) % m;
  for (let k = 0; k < 300; k++) {
    const nRk = 2 + r(6), rahakotid = Array.from({ length: nRk }, (_, i) => ({ id: i + 1 })), kulud = [];
    for (let j = 0; j < 1 + r(15); j++) {
      const summa = 1 + r(50000), os = rahakotid.filter(() => r(3)).map(x => ({ rahakott_id: x.id }));
      if (!os.length) continue;
      const jj = KJ.arvutaJaotus({ summa, viis: 'rahakotid', osalised: os });
      assert.strictEqual(jj.osad.reduce((a, b) => a + b.summa, 0), summa);
      kulud.push({ summa, maksja_rahakott_id: 1 + r(nRk), osad: jj.osad });
    }
    const s = KJ.saldod(rahakotid, kulud, []), plaan = KJ.makseplaan(s, rahakotid.map(x => x.id));
    const jaak = {}; Object.keys(s).forEach(id => jaak[id] = s[id].saldo);
    plaan.forEach(p => { jaak[p.kellelt] += p.summa; jaak[p.kellele] -= p.summa; assert.ok(p.summa > 0); });
    Object.values(jaak).forEach(v => assert.strictEqual(v, 0));
    assert.ok(plaan.length <= nRk - 1);
    assert.deepStrictEqual(plaan, KJ.makseplaan(s, rahakotid.map(x => x.id)));   // deterministlik
  }
});
console.log(`\n${n} testi läbitud`);
