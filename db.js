const { Pool } = require('pg');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  // Ajapiirangud: ilma nendeta võis üks kinni jäänud päring panna kõik teised lõputult ootama.
  connectionTimeoutMillis: 10000,              // vaba ühendust oodatakse kuni 10 s, siis tuleb viga
  statement_timeout: 60000,                    // üks päring võib kesta kuni 60 s
  idle_in_transaction_session_timeout: 60000   // pooleli jäänud transaktsioon katkestatakse 60 s järel
});
// Kui Postgres katkestab ooteloleva ühenduse (nt andmebaasi taaskäivitus), annab pg sellest teada
// 'error' sündmusega — ilma kuulajata sulgus kogu server. Nüüd logime ja pool loob uue ühenduse.
pool.on('error', (err) => {
  console.error('⚠️ Andmebaasi ühenduse viga (pool):', err.message);
});

// Ühekordne parandus (10.12.2026, Ralfi soovil): TELJE 10 töödel km-hüvitist ei maksta. Võtab Raivo Rogovi
// TELJE 10 kirjetelt km-raha maha (km ise jääb alles). Vanad summad jäävad audit_log-i, et saaks taastada.
// Saldo arvutatakse alati töökirjetest, seega parandub see ise. Tehakse üks kord (märge audit_log-is).
async function eemaldaRaivoTelje10KmRaha(client) {
  const tehtud = await client.query(`SELECT 1 FROM audit_log WHERE tegevus='TELJE10_KM_EEMALDATUD' LIMIT 1`);
  if (tehtud.rowCount) return;
  await client.query('BEGIN');
  const r = await client.query(
    `SELECT t.id, t.worker_id, to_char(t.kuupaev,'YYYY-MM-DD') AS kuupaev, t.kilomeetrid, t.km_raha
     FROM tookirjed t JOIN workers w ON w.id = t.worker_id JOIN ettevotted e ON e.id = t.ettevote_id
     WHERE LOWER(TRIM(w.nimi)) = 'raivo rogov' AND UPPER(TRIM(e.nimi)) = 'TELJE 10' AND COALESCE(t.km_raha, 0) <> 0
     ORDER BY t.kuupaev, t.id FOR UPDATE OF t`);
  const tootajad = [...new Set(r.rows.map(x => x.worker_id))];
  for (const wid of tootajad) {
    const read = r.rows.filter(x => x.worker_id === wid);
    const summa = Math.round(read.reduce((s, x) => s + parseFloat(x.km_raha), 0) * 100) / 100;
    await client.query(`UPDATE tookirjed SET km_raha = 0 WHERE id = ANY($1::int[])`, [read.map(x => x.id)]);
    await client.query(`INSERT INTO audit_log (worker_id, tegevus, details) VALUES ($1, 'TELJE10_KM_EEMALDATUD', $2)`,
      [wid, JSON.stringify({ summa: -summa, kommentaar: `${read.length} töökirje km-raha`, read: read.map(x => ({ kirje_id: x.id, kuupaev: x.kuupaev, km: x.kilomeetrid, vana_km_raha: x.km_raha })) })]);
    console.log(`TELJE 10 km-raha parandus: töötaja ${wid}, ${read.length} kirjet, -${summa.toFixed(2)} € (${read.map(x => x.kuupaev + ' ' + x.km_raha).join(', ')})`);
  }
  await client.query('COMMIT');
  if (!tootajad.length) console.log('TELJE 10 km-raha parandus: Raivol pole km-rahaga kirjeid');
  const teised = await client.query(
    `SELECT t.worker_id, COUNT(*)::int AS arv, SUM(t.km_raha) AS summa FROM tookirjed t JOIN ettevotted e ON e.id = t.ettevote_id
     WHERE UPPER(TRIM(e.nimi)) = 'TELJE 10' AND COALESCE(t.km_raha, 0) <> 0 GROUP BY 1`);
  console.log('TELJE 10 km-raha teistel töötajatel (muutmata): ' + (teised.rows.map(x => `töötaja ${x.worker_id}: ${x.arv} kirjet, ${x.summa} €`).join('; ') || 'pole'));
  const lukk = await client.query(`SELECT aasta, kuu FROM kuu_lukud WHERE aasta = 2026 AND kuu >= 11`);
  if (lukk.rowCount) console.log('Suletud kuud: ' + lukk.rows.map(x => x.kuu + '.' + x.aasta).join(', '));
}

// Ühekordne parandus (10.12.2026, Ralfi soovil): Raivo Rogovi TELJE 10 töö 26.11.2026 13:30–17:00 oli kirjas kaks
// korda. Eemaldab kommentaari ja km-ita kirje, kui leidub täpselt üks selline ja täpselt üks päris kirje.
// Kogu eemaldatud kirje jääb audit_log-i (väli "kirje"), et saaks taastada.
async function eemaldaRaivoTopeltKirje(client) {
  const tehtud = await client.query(
    `SELECT 1 FROM audit_log WHERE tegevus='ADMIN_KUSTUTAS_TOOKIRJE' AND details::text LIKE '%raivo_topelt_2611%' LIMIT 1`);
  if (tehtud.rowCount) return;
  await client.query('BEGIN');
  const r = await client.query(
    `SELECT t.*, to_char(t.kuupaev,'YYYY-MM-DD') AS kp FROM tookirjed t JOIN workers w ON w.id = t.worker_id JOIN ettevotted e ON e.id = t.ettevote_id
     WHERE LOWER(TRIM(w.nimi)) = 'raivo rogov' AND UPPER(TRIM(e.nimi)) = 'TELJE 10'
       AND t.kuupaev = '2026-11-26' AND t.algus = '13:30' AND t.lopp = '17:00' FOR UPDATE OF t`);
  const tyhi = (x) => !String(x.kommentaar || '').trim() && !(parseFloat(x.kilomeetrid) > 0) && !(parseFloat(x.lisakulu_summa) > 0);
  const ara = r.rows.filter(tyhi), jaab = r.rows.filter(x => !tyhi(x));
  if (ara.length !== 1 || jaab.length !== 1 || ara[0].worker_id !== jaab[0].worker_id) {
    await client.query('ROLLBACK');
    console.log(`Raivo topeltkirje: ei muutnud midagi (leitud ${r.rowCount} kirjet, neist ${ara.length} tühja)`);
    return;
  }
  const x = ara[0], j = jaab[0];
  // Pildid ja kaaslaste seosed tõstame allesjäävale kirjele
  const pildid = await client.query('UPDATE tookirje_pildid SET tookirje_id=$1 WHERE tookirje_id=$2', [j.id, x.id]);
  if (x.koos_kirje_id !== undefined) await client.query('UPDATE tookirjed SET koos_kirje_id=$1 WHERE koos_kirje_id=$2 AND id<>$1', [j.id, x.id]);
  // Ralfi ja Kerttu jaotus: kui see oli märgitud ainult eemaldataval kirjel, läheb see allesjäävale üle
  let jaotus = null;
  if ((await client.query(`SELECT to_regclass('remont_too_jaotus') AS t`)).rows[0].t) {
    await client.query(
      `INSERT INTO remont_too_jaotus (tookirje_id, naabri_protsent) SELECT $1, naabri_protsent FROM remont_too_jaotus WHERE tookirje_id=$2
       ON CONFLICT (tookirje_id) DO NOTHING`, [j.id, x.id]);
    jaotus = (await client.query('SELECT naabri_protsent FROM remont_too_jaotus WHERE tookirje_id=$1', [j.id])).rows[0] || null;
  }
  if (!j.objekt_id && x.objekt_id) await client.query('UPDATE tookirjed SET objekt_id=$1 WHERE id=$2', [x.objekt_id, j.id]);
  await client.query('DELETE FROM tookirjed WHERE id=$1', [x.id]);
  await client.query(`INSERT INTO audit_log (worker_id, tegevus, details) VALUES ($1, 'ADMIN_KUSTUTAS_TOOKIRJE', $2)`,
    [x.worker_id, JSON.stringify({ kirje_id: x.id, kuupaev: x.kp, algus: x.algus, lopp: x.lopp, tunnid: x.tunnid, pohjus: 'raivo_topelt_2611', kirje: x })]);
  await client.query('COMMIT');
  console.log(`Raivo topeltkirje: eemaldatud kirje ${x.id} (${x.kp}, ${x.tunnid} h), alles kirje ${j.id}; pilte üle toodud ${pildid.rowCount}, Kerttu jaotus: ${jaotus ? jaotus.naabri_protsent + '%' : 'määramata/tööosa järgi'}`);
}

// Ühekordne märge töötajale ("Sinu teated" tema avalehel) eemaldatud topeltkirje kohta.
async function lisaTopeltKirjeMarge(client) {
  const pealkiri = 'Topeltkirje eemaldatud (26.11.2026)';
  const r = await client.query(
    `INSERT INTO worker_teated (worker_id, pealkiri, sonum)
     SELECT a.worker_id, $1::varchar, $2::text FROM audit_log a
     WHERE a.tegevus = 'ADMIN_KUSTUTAS_TOOKIRJE' AND a.details::text LIKE '%raivo_topelt_2611%' AND a.worker_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM worker_teated x WHERE x.worker_id = a.worker_id AND x.pealkiri = $1::varchar)
     LIMIT 1 RETURNING worker_id`,
    [pealkiri, 'Sinu TELJE 10 töö 26.11.2026 kell 13:30–17:00 oli kirjas kaks korda. Üks kirje (3,5 h, 56 €) on maha võetud, teine jäi alles. Kui see polnud topelt, anna Ralfile teada.']);
  if (r.rowCount) console.log('Topeltkirje märge lisatud töötajale ' + r.rows[0].worker_id);
}

// Ühekordne märge Raivole ("Sinu teated") TELJE 10 km-raha mahavõtmise kohta.
async function lisaKmRahaMarge(client) {
  const r = await client.query(
    `INSERT INTO worker_teated (worker_id, pealkiri, sonum)
     SELECT a.worker_id, $1::varchar, $2::text FROM audit_log a JOIN workers w ON w.id = a.worker_id
     WHERE a.tegevus = 'TELJE10_KM_EEMALDATUD' AND LOWER(TRIM(w.nimi)) = 'raivo rogov'
       AND NOT EXISTS (SELECT 1 FROM worker_teated x WHERE x.worker_id = a.worker_id AND x.pealkiri = $1::varchar)
     LIMIT 1 RETURNING worker_id`,
    ['TELJE 10 km-raha maha võetud', 'TELJE 10 töödel kilomeetrite eest lisatasu ei maksta. Sinu kirjetelt on maha võetud km-raha kokku 22,80 €: 23.11, 25.11, 26.11, 30.11 ja 01.12 (igaüks 2,64 €) ning 03.12 ja 07.12 (kumbki 4,80 €). Tunnid ja kilomeetrid jäid kirja. Lidli km-raha see ei muuda.']);
  if (r.rowCount) console.log('Km-raha märge lisatud töötajale ' + r.rows[0].worker_id);
}

async function initDB() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS ettevotted (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(50) NOT NULL UNIQUE,
        tyyp VARCHAR(20) NOT NULL DEFAULT 'muu',
        aktiivne BOOLEAN DEFAULT true
      );
      CREATE TABLE IF NOT EXISTS workers (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(100) NOT NULL,
        pin VARCHAR(10) NOT NULL UNIQUE,
        aktiivne BOOLEAN DEFAULT true,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS objektid (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(200) NOT NULL,
        pood_number VARCHAR(20),
        ettevote_id INTEGER REFERENCES ettevotted(id),
        aktiivne BOOLEAN DEFAULT true,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS worker_ettevotted (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        ettevote_id INTEGER REFERENCES ettevotted(id) ON DELETE CASCADE,
        tunnitasu DECIMAL(10,2) NOT NULL DEFAULT 0,
        UNIQUE(worker_id, ettevote_id)
      );
      CREATE TABLE IF NOT EXISTS tookirjed (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id),
        objekt_id INTEGER REFERENCES objektid(id),
        ettevote_id INTEGER REFERENCES ettevotted(id),
        kuupaev DATE NOT NULL,
        algus TIME NOT NULL,
        lopp TIME NOT NULL,
        tunnid DECIMAL(4,2) NOT NULL,
        kommentaar TEXT,
        kilomeetrid DECIMAL(8,1) DEFAULT 0,
        km_raha DECIMAL(8,2) DEFAULT 0,
        loodud TIMESTAMP DEFAULT NOW()
      );
      ALTER TABLE tookirjed ADD COLUMN IF NOT EXISTS kilomeetrid DECIMAL(8,1) DEFAULT 0;
      ALTER TABLE tookirjed ADD COLUMN IF NOT EXISTS muudetud_tootaja TIMESTAMP;
      ALTER TABLE tookirjed ADD COLUMN IF NOT EXISTS km_raha DECIMAL(8,2) DEFAULT 0;
      CREATE TABLE IF NOT EXISTS tulevased_tood (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id),
        ettevote_id INTEGER REFERENCES ettevotted(id),
        objekt_id INTEGER REFERENCES objektid(id),
        kuupaev DATE NOT NULL,
        algus_kell VARCHAR(5),
        lopp_kell VARCHAR(5),
        kirjeldus TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS maksed (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id),
        summa DECIMAL(10,2) NOT NULL,
        kuupaev DATE NOT NULL,
        kommentaar TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    // Töötaja arhiveerimine — endised töötajad saab peita nimekirjast andmeid kaotamata.
    // Arhiveerimine lülitab automaatselt välja ka aktiivne (sisselogimisõiguse), vt routes/admin.js.
    await client.query(`ALTER TABLE workers ADD COLUMN IF NOT EXISTS arhiveeritud BOOLEAN DEFAULT false;`);
    // Töötajate e-posti aadress (kasutusel routes/admin.js "Töötajad" haldusvaates).
    await client.query(`ALTER TABLE workers ADD COLUMN IF NOT EXISTS email VARCHAR(200);`);
    // Konto tüüp: 'too' = töötaja (vaikimisi, kõik senised kontod), 'pere' = ainult eraelu (pereliige) — pole töötajate
    // nimekirjas, kokkuvõttes ega raportites ning ei pääse tööandmete API-dele (vt server.js tooKaitse).
    await client.query(`ALTER TABLE workers ADD COLUMN IF NOT EXISTS konto_tyyp VARCHAR(10) NOT NULL DEFAULT 'too';`);
    // AVAKUVA VÕTMED: töötaja/pereliikme isiklik võti telefoni avakuva ikooni aadressis (iPhone'i avakuva äpil on
    // Safarist eraldi mälu). Esimesel avamisel vahetatakse võti tavaliseks sessiooniks — PIN-i pole vaja.
    // Hoitakse ainult räsi. PIN-i vahetus, konto sulgemine ja arhiveerimine kustutavad võtmed (routes/admin.js).
    await client.query(`CREATE TABLE IF NOT EXISTS avakuva_votmed (
      id SERIAL PRIMARY KEY,
      worker_id INTEGER NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
      rasi VARCHAR(64) NOT NULL UNIQUE,
      moodul VARCHAR(20) NOT NULL DEFAULT '',
      loodud TIMESTAMPTZ DEFAULT NOW(),
      kasutatud TIMESTAMPTZ
    );`);

    // ── SISSELOGIMISE SESSIOONID + AUDIT LOG ──────────────────────────
    // Neid tabeleid kasutavad server.js (igal päringul, sessiooni kontrollimiseks) ja
    // routes/auth.js, routes/admin.js, routes/tood.js (sisselogimine, väljalogimine, audit).
    // Need on kunagi käsitsi andmebaasi loodud, aga ei olnud siin skeemis kirjas — kui rakendus
    // kunagi tühjale/uuele andmebaasile käivitatakse, ilma selle lisata ebaõnnestuks sisselogimine täielikult.
    await client.query(`
      CREATE TABLE IF NOT EXISTS admin_sessions (
        id SERIAL PRIMARY KEY,
        token VARCHAR(100) NOT NULL UNIQUE,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS worker_sessions (
        id SERIAL PRIMARY KEY,
        token VARCHAR(100) NOT NULL UNIQUE,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        worker_nimi VARCHAR(100),
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS audit_log (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE SET NULL,
        tegevus VARCHAR(100) NOT NULL,
        details TEXT,
        ip_aadress VARCHAR(100),
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);

    // Käsitsi saadetud vabas vormis sõnumid — kuvatakse töötaja pealehel "Sinu teated" all,
    // et sõnum jääks alles ka pärast telefoni teavituse kadumist.
    await client.query(`
      CREATE TABLE IF NOT EXISTS worker_teated (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        pealkiri VARCHAR(200) NOT NULL,
        sonum TEXT NOT NULL,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);

    // ── LIDL PROJEKTID ─────────────────────────────────────────────────
    // Kasutusel routes/tood.js ja routes/kristo.js — struktureeritud projektide nimekiri
    // Lidl töökirjete jaoks (vt tookirjed.lidl_projekt_id allpool). Samuti kunagi käsitsi loodud,
    // aga db.js-is seni kirjas ei olnud.
    await client.query(`
      CREATE TABLE IF NOT EXISTS lidl_projektid (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(200) NOT NULL UNIQUE,
        jrk_nr INTEGER DEFAULT 0,
        aktiivne BOOLEAN DEFAULT true,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    // Töökirje seos Lidl projektiga + lisakulu väljad (kasutusel routes/tood.js-is,
    // aga puudusid siin skeemis).
    await client.query(`ALTER TABLE tookirjed ADD COLUMN IF NOT EXISTS lidl_projekt_id INTEGER REFERENCES lidl_projektid(id);`);
    await client.query(`ALTER TABLE tookirjed ADD COLUMN IF NOT EXISTS lisakulu_summa DECIMAL(10,2) DEFAULT 0;`);
    await client.query(`ALTER TABLE tookirjed ADD COLUMN IF NOT EXISTS lisakulu_selgitus TEXT;`);
    await client.query(`
      INSERT INTO ettevotted (nimi, tyyp) VALUES
        ('EDGF 2026', 'edgf'),
        ('LIDL', 'lidl'),
        ('CRAMO', 'cramo'),
        ('MUU', 'muu'),
        ('MEREKOHVIK', 'muu')
      ON CONFLICT (nimi) DO NOTHING;
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS tookirje_pildid (
        id SERIAL PRIMARY KEY,
        tookirje_id INTEGER REFERENCES tookirjed(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        public_id TEXT NOT NULL,
        nimi TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE UNIQUE,
        subscription TEXT NOT NULL,
        uuendatud TIMESTAMP DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS graafik_adminid (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(100) NOT NULL,
        pin VARCHAR(10) NOT NULL UNIQUE,
        aktiivne BOOLEAN DEFAULT true,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS graafik_admin_sessions (
        id SERIAL PRIMARY KEY,
        token VARCHAR(100) NOT NULL UNIQUE,
        nimi VARCHAR(100) NOT NULL,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS merekohvik_graafik (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id),
        kuupaev DATE NOT NULL,
        algus VARCHAR(5) NOT NULL,
        lopp VARCHAR(5) NOT NULL,
        "märkus" TEXT DEFAULT '',
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS merekohvik_paevad (
        id SERIAL PRIMARY KEY,
        kuupaev DATE NOT NULL UNIQUE,
        staatus VARCHAR(20) DEFAULT 'tavaline',
        "märkus" TEXT DEFAULT '',
        lukustatud BOOLEAN DEFAULT false
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS lisakulud (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        kuupaev DATE NOT NULL,
        summa DECIMAL(10,2) NOT NULL,
        selgitus TEXT NOT NULL,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS edgf_kulud (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        kuupaev DATE NOT NULL,
        summa DECIMAL(10,2) NOT NULL,
        selgitus TEXT NOT NULL,
        foto_url TEXT,
        foto_public_id TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS edgf_lubatud (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE UNIQUE
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS xseeria_events (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(200) NOT NULL,
        kuupaev DATE NOT NULL,
        hooaeg VARCHAR(20) DEFAULT 'suvi',
        aktiivne BOOLEAN DEFAULT true,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS xseeria_rajad (
        id SERIAL PRIMARY KEY,
        event_id INTEGER REFERENCES xseeria_events(id) ON DELETE CASCADE,
        nimi VARCHAR(200) NOT NULL DEFAULT 'Rada',
        jrk_nr INTEGER DEFAULT 0,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS xseeria_asukohad (
        id SERIAL PRIMARY KEY,
        event_id INTEGER REFERENCES xseeria_events(id) ON DELETE CASCADE,
        nimi VARCHAR(200) NOT NULL,
        korvide_arv INTEGER NOT NULL DEFAULT 0,
        viskekohtade_arv INTEGER DEFAULT 0,
        jrk_nr INTEGER DEFAULT 0,
        paigaldus_staatus VARCHAR(20) DEFAULT 'ootel',
        paigaldas_id INTEGER REFERENCES workers(id),
        paigaldas_nimi VARCHAR(100),
        paigaldatud_kell TIMESTAMP,
        puhastus_staatus VARCHAR(20) DEFAULT 'ootel',
        puhastas_id INTEGER REFERENCES workers(id),
        puhastas_nimi VARCHAR(100),
        puhastatud_kell TIMESTAMP,
        markused TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS xseeria_lubatud (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE UNIQUE
      );
    `);
    // X-seeria: terve võistluse ühine rajakaardi link (nt Google Maps/PDF), näidatakse töötaja vaates suure nupuna
    await client.query(`ALTER TABLE xseeria_events ADD COLUMN IF NOT EXISTS rajakaart_url TEXT;`);
    // Võistluse kaanepilt — kuvatakse adminni "Projektid"/X-seeria valikus suure ruudukujulise pildina
    // pelga tekstinupu asemel (nt Tallinna Vanalinna Openi/Tartu foto).
    await client.query(`ALTER TABLE xseeria_events ADD COLUMN IF NOT EXISTS kaas_foto_url TEXT;`);
    await client.query(`ALTER TABLE xseeria_events ADD COLUMN IF NOT EXISTS kaas_foto_public_id TEXT;`);
    // X-seeria: rada tase + korvide (üksikute) tase + rajakaardi foto — lisatud olemasolevale skeemile
    await client.query(`ALTER TABLE xseeria_asukohad ADD COLUMN IF NOT EXISTS rada_id INTEGER REFERENCES xseeria_rajad(id) ON DELETE CASCADE;`);
    await client.query(`ALTER TABLE xseeria_asukohad ADD COLUMN IF NOT EXISTS foto_url TEXT;`);
    await client.query(`ALTER TABLE xseeria_asukohad ADD COLUMN IF NOT EXISTS foto_public_id TEXT;`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS xseeria_korvid (
        id SERIAL PRIMARY KEY,
        asukoht_id INTEGER REFERENCES xseeria_asukohad(id) ON DELETE CASCADE,
        number VARCHAR(20) NOT NULL,
        jrk_nr INTEGER DEFAULT 0,
        paigaldus_staatus VARCHAR(20) DEFAULT 'ootel',
        paigaldas_id INTEGER REFERENCES workers(id),
        paigaldas_nimi VARCHAR(100),
        paigaldatud_kell TIMESTAMP,
        puhastus_staatus VARCHAR(20) DEFAULT 'ootel',
        puhastas_id INTEGER REFERENCES workers(id),
        puhastas_nimi VARCHAR(100),
        puhastatud_kell TIMESTAMP,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    // Rajakaardi foto käib nüüd iga üksiku korvi (raja numbri) kohta, mitte terve pargi kohta
    await client.query(`ALTER TABLE xseeria_korvid ADD COLUMN IF NOT EXISTS foto_url TEXT;`);
    await client.query(`ALTER TABLE xseeria_korvid ADD COLUMN IF NOT EXISTS foto_public_id TEXT;`);
    // Ühekordne migratsioon: varem loodud asukohad (enne rada-taset) said default "Rada" külge
    const orbud = await client.query(`SELECT DISTINCT event_id FROM xseeria_asukohad WHERE rada_id IS NULL AND event_id IS NOT NULL`);
    for (const row of orbud.rows) {
      const uusRada = await client.query(`INSERT INTO xseeria_rajad (event_id, nimi) VALUES ($1, 'Rada') RETURNING id`, [row.event_id]);
      await client.query(`UPDATE xseeria_asukohad SET rada_id=$1 WHERE event_id=$2 AND rada_id IS NULL`, [uusRada.rows[0].id, row.event_id]);
    }
    // Ühekordne migratsioon: asukohtadele, millel on korvide_arv aga veel ühtki korvi-kirjet, luuakse numbritatud korvid (1..N)
    const tyhjad = await client.query(`
      SELECT a.id, a.korvide_arv
      FROM xseeria_asukohad a
      LEFT JOIN xseeria_korvid k ON k.asukoht_id = a.id
      WHERE a.korvide_arv > 0 AND k.id IS NULL
    `);
    for (const a of tyhjad.rows) {
      for (let n = 1; n <= a.korvide_arv; n++) {
        await client.query(`INSERT INTO xseeria_korvid (asukoht_id, number, jrk_nr) VALUES ($1, $2, $3)`, [a.id, String(n), n]);
      }
    }
    // X-seeria: organisatoorne pool — ülesanded (checklist per võistlus) + sponsorid (üldine nimekiri, mis kandub
    // ise iga võistluse alla, kuna sponsorid ei kao, vaid lisanduvad etapp-etapilt)
    await client.query(`
      CREATE TABLE IF NOT EXISTS xseeria_ulesanded (
        id SERIAL PRIMARY KEY,
        event_id INTEGER REFERENCES xseeria_events(id) ON DELETE CASCADE,
        tekst TEXT NOT NULL,
        kategooria VARCHAR(100),
        tahtaeg DATE,
        vastutaja_id INTEGER REFERENCES workers(id) ON DELETE SET NULL,
        tehtud BOOLEAN NOT NULL DEFAULT false,
        tehtud_kell TIMESTAMP,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS xseeria_sponsorid (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(200) NOT NULL,
        kontakt VARCHAR(200),
        tooted TEXT,
        markused TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS xseeria_event_sponsorid (
        id SERIAL PRIMARY KEY,
        event_id INTEGER REFERENCES xseeria_events(id) ON DELETE CASCADE,
        sponsor_id INTEGER REFERENCES xseeria_sponsorid(id) ON DELETE CASCADE,
        staatus VARCHAR(20) NOT NULL DEFAULT 'ootel',
        jargi_kp DATE,
        tagastatud_kp DATE,
        markused TEXT,
        uuendatud TIMESTAMP DEFAULT NOW(),
        UNIQUE(event_id, sponsor_id)
      );
    `);
    // Sponsori per-event staatusele lisandub vastutaja (töötaja, kes selle eest vastutab) — nii saab
    // nii admin kui ka määratud töötaja ise oma X-seeria vaates staatust (ootel/käes/tagastatud) märkida.
    await client.query(`ALTER TABLE xseeria_event_sponsorid ADD COLUMN IF NOT EXISTS vastutaja_id INTEGER REFERENCES workers(id) ON DELETE SET NULL;`);

    // Logistilised tegevused (korvide pealelaadimine, bussi toomine, tankimine jne) — kuupäev+kellaaeg,
    // ja mitu inimest saab korraga määrata (paljudele tegevustele on vaja rohkem kui üht töötajat).
    await client.query(`
      CREATE TABLE IF NOT EXISTS xseeria_tegevused (
        id SERIAL PRIMARY KEY,
        event_id INTEGER REFERENCES xseeria_events(id) ON DELETE CASCADE,
        tegevus VARCHAR(300) NOT NULL,
        kuupaev DATE,
        kellaaeg TIME,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS xseeria_tegevuse_inimesed (
        id SERIAL PRIMARY KEY,
        tegevus_id INTEGER REFERENCES xseeria_tegevused(id) ON DELETE CASCADE,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        UNIQUE(tegevus_id, worker_id)
      );
    `);

    // Kulude raport — päris kulud selle võistluse kohta (toode, kogus, hind/tk). Ainult adminnile,
    // et üritusele järgi vaadata, mis tegelikult maksma läks.
    await client.query(`
      CREATE TABLE IF NOT EXISTS xseeria_kulud (
        id SERIAL PRIMARY KEY,
        event_id INTEGER REFERENCES xseeria_events(id) ON DELETE CASCADE,
        toode VARCHAR(300) NOT NULL,
        kogus NUMERIC(10,2) NOT NULL DEFAULT 1,
        hind NUMERIC(10,2) NOT NULL DEFAULT 0,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    // Kas see kulurida on juba tasutud — lubab adminil eristada, mis on veel maksmata.
    await client.query(`ALTER TABLE xseeria_kulud ADD COLUMN IF NOT EXISTS makstud BOOLEAN NOT NULL DEFAULT false;`);

    // Pargi vastutajad — mitu töötajat saab korraga määrata ühe pargi eest vastutama
    // (asendab admin.html üksiku pargi vormis endist "Viskekohti" välja, mida keegi ei kasutanud).
    await client.query(`
      CREATE TABLE IF NOT EXISTS xseeria_asukoha_vastutajad (
        id SERIAL PRIMARY KEY,
        asukoht_id INTEGER REFERENCES xseeria_asukohad(id) ON DELETE CASCADE,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        UNIQUE(asukoht_id, worker_id)
      );
    `);

    // Töötaja ISIKLIKUD kulud (kütus, toit, tööriistad jne) konkreetse X-seeria võistluse kohta —
    // sama põhimõte mis Rally Estonia/EDGF "Minu kulud", aga siin veel eraldi iga võistluse (event) kaupa.
    // Eraldi adminni "xseeria_kulud" (toode/kogus/hind) raportist, mis on adminni enda kuluarvestus.
    await client.query(`
      CREATE TABLE IF NOT EXISTS xseeria_omakulud (
        id SERIAL PRIMARY KEY,
        event_id INTEGER REFERENCES xseeria_events(id) ON DELETE CASCADE,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        kuupaev DATE NOT NULL,
        summa DECIMAL(10,2) NOT NULL,
        selgitus TEXT NOT NULL,
        foto_url TEXT,
        foto_public_id TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    // Kas admin on selle töötaja isikliku kulu talle juba tagasi maksnud.
    await client.query(`ALTER TABLE xseeria_omakulud ADD COLUMN IF NOT EXISTS makstud BOOLEAN NOT NULL DEFAULT false;`);
    // ── ARVED (invoice-moodul) ──────────────────────────────────────────
    // Ettevõtete (Lidl/Cramo/...) arvele minevad püsiandmed — aadress, registrikood, KMKR, maksetähtaeg.
    // Ad-hoc (kolmanda osapoole) arvete puhul jäävad need ostja väljad arve enda peal (ettevote_id on siis null).
    await client.query(`ALTER TABLE ettevotted ADD COLUMN IF NOT EXISTS arve_aadress TEXT;`);
    await client.query(`ALTER TABLE ettevotted ADD COLUMN IF NOT EXISTS arve_rg_kood VARCHAR(20);`);
    await client.query(`ALTER TABLE ettevotted ADD COLUMN IF NOT EXISTS arve_kmkr VARCHAR(20);`);
    await client.query(`ALTER TABLE ettevotted ADD COLUMN IF NOT EXISTS arve_maksetahtaeg_paevad INTEGER DEFAULT 14;`);
    // Vabas vormis mall kontaktisiku/lisainfo rea jaoks (nt Lidl: "Kristo Allikas - GK Projekt ...",
    // Cramo: "Osakond: 5002 Tellija - Andres Rammo") — täidetakse arve loomisel käsitsi, siin ainult viimati kasutatud väärtus.
    await client.query(`ALTER TABLE ettevotted ADD COLUMN IF NOT EXISTS arve_kontakt_viimane TEXT;`);
    // Ostja täisnimi arvel (nt "Cramo Estonia AS"), eristub külgmenüü lühinimest ("CRAMO").
    await client.query(`ALTER TABLE ettevotted ADD COLUMN IF NOT EXISTS arve_nimi VARCHAR(200);`);
    // Kliendile ESITATAV tunnihind (nt Cramo 25€/h) — eraldi töötaja enda PALGAMÄÄRAST
    // (worker_ettevotted.tunnitasu). Neid kahte ei tohi arvete koostamisel omavahel segi ajada.
    await client.query(`ALTER TABLE ettevotted ADD COLUMN IF NOT EXISTS arve_tunnihind DECIMAL(10,2);`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS arved (
        id SERIAL PRIMARY KEY,
        number VARCHAR(20) NOT NULL UNIQUE,
        kuupaev DATE NOT NULL,
        maksetahtaeg DATE NOT NULL,
        viitenumber VARCHAR(20) NOT NULL,
        ettevote_id INTEGER REFERENCES ettevotted(id),
        ostja_nimi VARCHAR(200) NOT NULL,
        ostja_aadress TEXT,
        ostja_rg_kood VARCHAR(20),
        ostja_kmkr VARCHAR(20),
        kontaktisik TEXT,
        po_number VARCHAR(100),
        algus DATE,
        lopp DATE,
        summa_km_ta DECIMAL(10,2) NOT NULL DEFAULT 0,
        kaibemaks_protsent DECIMAL(5,2) NOT NULL DEFAULT 24,
        kaibemaks DECIMAL(10,2) NOT NULL DEFAULT 0,
        kokku DECIMAL(10,2) NOT NULL DEFAULT 0,
        staatus VARCHAR(20) NOT NULL DEFAULT 'maksmata',
        kreedit_algne_arve_id INTEGER REFERENCES arved(id) ON DELETE SET NULL,
        fail_url TEXT,
        fail_public_id TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS arve_read (
        id SERIAL PRIMARY KEY,
        arve_id INTEGER REFERENCES arved(id) ON DELETE CASCADE,
        jrk_nr INTEGER DEFAULT 0,
        kirjeldus TEXT NOT NULL,
        kogus DECIMAL(10,2) NOT NULL DEFAULT 1,
        uhik VARCHAR(20) DEFAULT '',
        hind DECIMAL(10,2) NOT NULL DEFAULT 0,
        summa DECIMAL(10,2) NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS arve_paeva_loendur (
        paev VARCHAR(6) PRIMARY KEY,
        jargmine_jrk INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS arve_valikud (
        id SERIAL PRIMARY KEY,
        ettevote_id INTEGER REFERENCES ettevotted(id),
        tyyp VARCHAR(20) NOT NULL,
        vaartus VARCHAR(300) NOT NULL,
        silt VARCHAR(200),
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS arve_sisse (
        id SERIAL PRIMARY KEY,
        kuupaev DATE NOT NULL,
        tahtaeg DATE,
        ettevote_id INTEGER REFERENCES ettevotted(id),
        kirjeldus TEXT,
        summa DECIMAL(10,2) NOT NULL DEFAULT 0,
        kaibemaks DECIMAL(10,2) NOT NULL DEFAULT 0,
        staatus VARCHAR(20) NOT NULL DEFAULT 'ootel',
        fail_url TEXT,
        fail_public_id TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
      -- Kumb minu enda ettevõte (müüja) selle sissetuleva kulu kandis — eraldi sinu enda
      -- OÜ-de (Royal Paigaldus / Five Under Series / Throw Far) eristamiseks kliendiprojektist.
      CREATE TABLE IF NOT EXISTS arve_muujad (
        id SERIAL PRIMARY KEY,
        ettevote_nimi VARCHAR(200) NOT NULL,
        aadress TEXT,
        rg_kood VARCHAR(50),
        kmkr VARCHAR(50),
        pangakonto VARCHAR(50),
        swift VARCHAR(20),
        telefon VARCHAR(50),
        epost VARCHAR(200),
        km_kohuslane BOOLEAN DEFAULT true,
        vaikimisi BOOLEAN DEFAULT false,
        logo_url TEXT
      );
      CREATE TABLE IF NOT EXISTS arve_lubatud (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE UNIQUE,
        muuja_id INTEGER REFERENCES arve_muujad(id) ON DELETE SET NULL
      );
    `);
    await client.query(`ALTER TABLE arve_lubatud ADD COLUMN IF NOT EXISTS muuja_id INTEGER REFERENCES arve_muujad(id) ON DELETE SET NULL;`);
    await client.query(`ALTER TABLE arve_sisse ADD COLUMN IF NOT EXISTS muuja_id INTEGER REFERENCES arve_muujad(id);`);
    // Müüja muutmine ja logo kasutavad neid veerge (routes/arved.js) — lisame, kui puuduvad
    await client.query(`ALTER TABLE arve_muujad ADD COLUMN IF NOT EXISTS uuendatud TIMESTAMP;`);
    await client.query(`ALTER TABLE arve_muujad ADD COLUMN IF NOT EXISTS logo_url TEXT;`);
    await client.query(`ALTER TABLE arve_muujad ADD COLUMN IF NOT EXISTS logo_public_id TEXT;`);
    // Vana deploy võis arve_sisse juba luua ilma nende veergudeta — lisame eraldi, et need kindlasti tekiks.
    await client.query(`ALTER TABLE arve_sisse ADD COLUMN IF NOT EXISTS kaibemaks DECIMAL(10,2) NOT NULL DEFAULT 0;`);
    await client.query(`ALTER TABLE arve_sisse ADD COLUMN IF NOT EXISTS tahtaeg DATE;`);
    await client.query(`ALTER TABLE arve_sisse ADD COLUMN IF NOT EXISTS staatus VARCHAR(20) NOT NULL DEFAULT 'ootel';`);
    // Vanad kirjed, mis loodi enne vaikeväärtuse muutmist, jäävad 'makstud' juurde — see puudutab ainult UUSI kirjeid.
    // Väljaminevate arvete jaoks (tagantjärele üleslaaditud vanad arved, millel pole meie enda arveridu).
    await client.query(`ALTER TABLE arved ADD COLUMN IF NOT EXISTS fail_url TEXT;`);
    await client.query(`ALTER TABLE arved ADD COLUMN IF NOT EXISTS fail_public_id TEXT;`);
    // Cloudinay resource_type ('raw' PDF-idele, 'image' piltidele) — vajalik õigeks kustutamiseks
    // ning selleks, et vältida Cloudinary vaikimisi PDF-delivery piirangut ("tühi leht" viga).
    await client.query(`ALTER TABLE arved ADD COLUMN IF NOT EXISTS fail_resource_type VARCHAR(10);`);
    await client.query(`ALTER TABLE arve_sisse ADD COLUMN IF NOT EXISTS fail_resource_type VARCHAR(10);`);
    // MAKSEKAARDID — millise kaardiga tšekk maksti (4 viimast numbrit). Isikliku kaardiga makstud tšekid
    // tuleb omanikule hüvitada (arve_sisse.huvitatud); firma kaardi maksed on pangaväljavõttel (/pank).
    await client.query(`
      CREATE TABLE IF NOT EXISTS maksekaardid (
        id SERIAL PRIMARY KEY,
        last4 VARCHAR(4) NOT NULL UNIQUE,
        nimi VARCHAR(120) NOT NULL,
        omanik VARCHAR(120) NOT NULL,
        tyyp VARCHAR(10) NOT NULL DEFAULT 'isiklik',
        aktiivne BOOLEAN DEFAULT true,
        loodud TIMESTAMP DEFAULT NOW()
      );
      INSERT INTO maksekaardid (last4, nimi, omanik, tyyp) VALUES
        ('6501', 'Ralfi isiklik (Swedbank)', 'Ralf', 'isiklik'),
        ('2450', 'Liis Rogov isiklik (Swedbank)', 'Liis Rogov', 'isiklik'),
        ('4645', 'Royal Paigaldus OÜ ettevõttekaart', 'Royal Paigaldus OÜ', 'firma')
      ON CONFLICT (last4) DO NOTHING;
    `);
    await client.query(`ALTER TABLE arve_sisse ADD COLUMN IF NOT EXISTS kaart_id INTEGER REFERENCES maksekaardid(id) ON DELETE SET NULL;`);
    await client.query(`ALTER TABLE arve_sisse ADD COLUMN IF NOT EXISTS huvitatud BOOLEAN NOT NULL DEFAULT false;`);
    await client.query(`ALTER TABLE arve_sisse ADD COLUMN IF NOT EXISTS huvitatud_kp DATE;`);
    // Reg-kood/KMKR väljad olid VARCHAR(20) — liiga kitsas, kui kellegi salvestatud kliendiandmetesse
    // sattus kogemata pikem tekst (nt osakonna nimi reg-koodi asemel). Sellest tuli "value too long"
    // viga arve salvestamisel. Laiendame, et see enam terve arve loomist ei blokeeriks.
    await client.query(`ALTER TABLE arved ALTER COLUMN ostja_rg_kood TYPE VARCHAR(200);`);
    await client.query(`ALTER TABLE arved ALTER COLUMN ostja_kmkr TYPE VARCHAR(200);`);
    // Kolmandad osapooled (ostjad, kes pole Lidl/Cramo/Merekohvik/Muu) — kord käsitsi sisestatud, jäävad meelde,
    // et Klient rippmenüüst saaks nad tulevikus kiirelt uuesti valida.
    await client.query(`
      CREATE TABLE IF NOT EXISTS arve_kliendid (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(200) NOT NULL UNIQUE,
        aadress TEXT,
        rg_kood VARCHAR(200),
        kmkr VARCHAR(200),
        maksetahtaeg_paevad INTEGER DEFAULT 14,
        kontaktisik TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    // NB: need peavad olema PÄRAST tabeli loomist — muidu ei käivitu rakendus tühja andmebaasi peal.
    await client.query(`ALTER TABLE arve_kliendid ALTER COLUMN rg_kood TYPE VARCHAR(200);`);
    await client.query(`ALTER TABLE arve_kliendid ALTER COLUMN kmkr TYPE VARCHAR(200);`);
    // Lidl ja Cramo arve baasandmed (registrikoodid/aadressid varasematelt arvetelt) — täidame ainult siis,
    // kui pole veel käsitsi/administ seadistatud (ei kirjuta hiljem tehtud muudatusi üle).
    await client.query(`
      UPDATE ettevotted SET
        arve_aadress = 'A. H. Tammsaare tee 47, Kristiine linnaosa, Tallinn, 11316 Harju maakond',
        arve_rg_kood = '14131773',
        arve_kmkr = 'EE101924962',
        arve_maksetahtaeg_paevad = 21
      WHERE nimi = 'LIDL' AND arve_rg_kood IS NULL;
    `);
    await client.query(`
      UPDATE ettevotted SET
        arve_aadress = 'Kadaka tee 131/4, Mustamäe linnaosa, Tallinn, 12915 Harju maakond',
        arve_rg_kood = '10166658',
        arve_kmkr = 'EE100244326',
        arve_maksetahtaeg_paevad = 14
      WHERE nimi = 'CRAMO' AND arve_rg_kood IS NULL;
    `);
    // Ostja täisnimi (eraldi guard arve_nimi järgi, sest arve_rg_kood võib eelmisest deploy'st juba täidetud olla).
    await client.query(`UPDATE ettevotted SET arve_nimi = 'Lidl Eesti OÜ' WHERE nimi = 'LIDL' AND (arve_nimi IS NULL OR arve_nimi = '');`);
    await client.query(`UPDATE ettevotted SET arve_nimi = 'Cramo Estonia AS' WHERE nimi = 'CRAMO' AND (arve_nimi IS NULL OR arve_nimi = '');`);

    // ── PROJEKTID (üldistatud EDGF/Rally Estonia + tulevased üritused, routes/projektid.js) ──
    // Need tabelid puudusid seni täielikult — moodul oli koodis olemas, aga andmebaasis mitte,
    // mistõttu iga päring (nt "Loo projekt") lõppes veaga.
    await client.query(`
      CREATE TABLE IF NOT EXISTS projektid (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(200) NOT NULL,
        ikoon VARCHAR(10) DEFAULT '📁',
        varv VARCHAR(20) DEFAULT '#7c3aed',
        jrk_nr INTEGER DEFAULT 0,
        aktiivne BOOLEAN DEFAULT true,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS projekti_kulud (
        id SERIAL PRIMARY KEY,
        projekt_id INTEGER REFERENCES projektid(id) ON DELETE CASCADE,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        kuupaev DATE NOT NULL,
        summa DECIMAL(10,2) NOT NULL,
        selgitus TEXT NOT NULL,
        foto_url TEXT,
        foto_public_id TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS projekti_lubatud (
        id SERIAL PRIMARY KEY,
        projekt_id INTEGER REFERENCES projektid(id) ON DELETE CASCADE,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        UNIQUE(projekt_id, worker_id)
      );
    `);

    // ── OMA ARVED (töötaja isiklik arvete moodul, routes/omaarved.js) ──
    // Samuti täiesti puudu olnud tabelid — vt eelmine märkus.
    await client.query(`
      CREATE TABLE IF NOT EXISTS omaarve_muujad (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        ettevote_nimi VARCHAR(200) NOT NULL,
        aadress TEXT,
        rg_kood VARCHAR(20),
        kmkr VARCHAR(20),
        pangakonto VARCHAR(50),
        pank VARCHAR(100),
        telefon VARCHAR(50),
        epost VARCHAR(200),
        km_kohuslane BOOLEAN DEFAULT true,
        vaikimisi BOOLEAN DEFAULT false,
        logo_url TEXT,
        logo_public_id TEXT,
        loodud TIMESTAMP DEFAULT NOW(),
        uuendatud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS omaarve_saajad (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        nimi VARCHAR(200) NOT NULL,
        aadress TEXT,
        rg_kood VARCHAR(20),
        kmkr VARCHAR(20),
        kontaktisik TEXT,
        epost VARCHAR(200),
        maksetahtaeg_paevad INTEGER DEFAULT 14,
        UNIQUE(worker_id, nimi)
      );
      CREATE TABLE IF NOT EXISTS omaarved (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        muuja_id INTEGER REFERENCES omaarve_muujad(id),
        number VARCHAR(20) NOT NULL,
        kuupaev DATE NOT NULL,
        maksetahtaeg DATE NOT NULL,
        saaja_nimi VARCHAR(200) NOT NULL,
        saaja_aadress TEXT,
        saaja_rg_kood VARCHAR(20),
        saaja_kmkr VARCHAR(20),
        saaja_kontaktisik TEXT,
        saaja_epost VARCHAR(200),
        summa_km_ta DECIMAL(10,2) NOT NULL DEFAULT 0,
        kaibemaks_protsent DECIMAL(5,2) NOT NULL DEFAULT 24,
        kaibemaks DECIMAL(10,2) NOT NULL DEFAULT 0,
        kokku DECIMAL(10,2) NOT NULL DEFAULT 0,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS omaarve_read (
        id SERIAL PRIMARY KEY,
        arve_id INTEGER REFERENCES omaarved(id) ON DELETE CASCADE,
        jrk_nr INTEGER DEFAULT 0,
        kirjeldus TEXT NOT NULL,
        kogus DECIMAL(10,2) NOT NULL DEFAULT 1,
        uhik VARCHAR(20) DEFAULT '',
        hind DECIMAL(10,2) NOT NULL DEFAULT 0,
        summa DECIMAL(10,2) NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS omaarve_lubatud (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE UNIQUE
      );
      CREATE TABLE IF NOT EXISTS omaarve_paeva_loendur (
        paev VARCHAR(6) PRIMARY KEY,
        jargmine_jrk INTEGER NOT NULL DEFAULT 1
      );
    `);

    // ── PADEL ──────────────────────────────────────────────────────────
    // Kes tohib Padel moodulit näha (sama muster nagu arve_lubatud) —
    // eraldi ligipääsuõigus, nii et mängijad ei näe muid tööalaseid mooduleid.
    await client.query(`
      CREATE TABLE IF NOT EXISTS padel_lubatud (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE UNIQUE
      );
      -- Üks grupp = üks nädalapäev (nt "Esmaspäev", "Kolmapäev") koos oma 4 fikseeritud mängijaga.
      CREATE TABLE IF NOT EXISTS padel_ryhmad (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(100) NOT NULL,
        hind DECIMAL(10,2) NOT NULL DEFAULT 15.50,
        vaikimisi_kellaaeg TIME,
        aktiivne BOOLEAN DEFAULT true,
        loodud TIMESTAMP DEFAULT NOW()
      );
      -- Makseajalugu inimese (mitte grupi/koha) kaupa — ülekanne vähendab tema koguvõlga
      -- kõigi gruppide peale kokku, olenemata sellest, milliste konkreetsete trennide eest see oli.
      CREATE TABLE IF NOT EXISTS padel_maksed (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        summa DECIMAL(10,2) NOT NULL,
        kuupaev DATE NOT NULL DEFAULT CURRENT_DATE,
        kommentaar TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
      -- Grupi fikseeritud liikmed, jrk_nr määrab paaride rotatsiooni järjekorra (A,B,C,D).
      CREATE TABLE IF NOT EXISTS padel_liikmed (
        id SERIAL PRIMARY KEY,
        ryhm_id INTEGER REFERENCES padel_ryhmad(id) ON DELETE CASCADE,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        jrk_nr INTEGER NOT NULL DEFAULT 0,
        foto_url TEXT,
        foto_public_id TEXT,
        UNIQUE(ryhm_id, worker_id)
      );
      -- Varem kasutatud asendajate nimed grupi kohta, et need rippmenüüs uuesti pakkuda.
      CREATE TABLE IF NOT EXISTS padel_asendajad (
        id SERIAL PRIMARY KEY,
        ryhm_id INTEGER REFERENCES padel_ryhmad(id) ON DELETE CASCADE,
        nimi VARCHAR(100) NOT NULL,
        UNIQUE(ryhm_id, nimi)
      );
      -- Üks nädala trenn ühe grupi kohta.
      CREATE TABLE IF NOT EXISTS padel_nadalad (
        id SERIAL PRIMARY KEY,
        ryhm_id INTEGER REFERENCES padel_ryhmad(id) ON DELETE CASCADE,
        kuupaev DATE NOT NULL,
        kellaaeg TIME,
        paar1_geimid INTEGER,
        paar2_geimid INTEGER,
        ukse_kood VARCHAR(4),
        uksekoodi_teavitus_saadetud BOOLEAN NOT NULL DEFAULT false,
        tulemus_sisestas INTEGER REFERENCES workers(id) ON DELETE SET NULL,
        loodud TIMESTAMP DEFAULT NOW(),
        UNIQUE(ryhm_id, kuupaev)
      );
      -- Iga fikseeritud liikme "koht" konkreetsel nädalal: osaleb ise või asendaja, millises paaris ja makse.
      -- "paar" (1 või 2) määrab, kumba nädala tulemuse poolt (padel_nadalad.paar1_geimid/paar2_geimid)
      -- see koht saab oma edetabeli-geimid. Geimid lähevad ALATI liige_id (fikseeritud mängija) edetabelisse,
      -- ka siis, kui tegelikult mängis asendaja. Makse kuulub aga sellele, kes TEGELIKULT mängis.
      CREATE TABLE IF NOT EXISTS padel_kohad (
        id SERIAL PRIMARY KEY,
        nadal_id INTEGER REFERENCES padel_nadalad(id) ON DELETE CASCADE,
        liige_id INTEGER REFERENCES padel_liikmed(id) ON DELETE CASCADE,
        paar INTEGER CHECK (paar IS NULL OR paar IN (1,2)),
        osaleb BOOLEAN NOT NULL DEFAULT true,
        kinnitatud BOOLEAN NOT NULL DEFAULT true,
        asendaja_nimi VARCHAR(100),
        makstud BOOLEAN NOT NULL DEFAULT false,
        summa DECIMAL(10,2),
        UNIQUE(nadal_id, liige_id)
      );
      -- Iga trenn võib koosneda mitmest geimist/setist (nt 6:3, 7:5, 1:6) — kokkuvõttes
      -- võrreldakse GEIMIDE SUMMAT: rohkem geime kogunud paar saab trenni eest 2 punkti,
      -- viigi korral mõlemad paarid 1 punkti. Punktid (mitte geimid) on peamine edetabeli näitaja.
      CREATE TABLE IF NOT EXISTS padel_setid (
        id SERIAL PRIMARY KEY,
        nadal_id INTEGER REFERENCES padel_nadalad(id) ON DELETE CASCADE,
        jrk_nr INTEGER NOT NULL DEFAULT 0,
        paar1_geimid INTEGER NOT NULL,
        paar2_geimid INTEGER NOT NULL
      );
    `);
    // Kui padel_kohad on juba varem loodud (ilma kinnitatud veeruta), lisame selle siia.
    await client.query(`ALTER TABLE padel_kohad ADD COLUMN IF NOT EXISTS kinnitatud BOOLEAN NOT NULL DEFAULT false;`);
    // Suur ümberkorraldus (sept 2026): asendajate asemel registreerivad mängijad end nüüd ise
    // ja paare saab käsitsi vabalt muuta — "paar" peab seetõttu saama olla ka NULL (ootel/waitlist).
    await client.query(`ALTER TABLE padel_kohad ALTER COLUMN paar DROP NOT NULL;`);
    await client.query(`ALTER TABLE padel_kohad ALTER COLUMN paar DROP DEFAULT;`);
    await client.query(`ALTER TABLE padel_kohad DROP CONSTRAINT IF EXISTS padel_kohad_paar_check;`);
    await client.query(`ALTER TABLE padel_kohad ADD CONSTRAINT padel_kohad_paar_check CHECK (paar IS NULL OR paar IN (1,2));`);
    await client.query(`ALTER TABLE padel_nadalad ADD COLUMN IF NOT EXISTS ukse_kood VARCHAR(4);`);
    await client.query(`ALTER TABLE padel_liikmed ADD COLUMN IF NOT EXISTS foto_url TEXT;`);
    await client.query(`ALTER TABLE padel_liikmed ADD COLUMN IF NOT EXISTS foto_public_id TEXT;`);
    await client.query(`ALTER TABLE padel_nadalad ADD COLUMN IF NOT EXISTS meeldetuletus_saadetud BOOLEAN NOT NULL DEFAULT false;`);
    await client.query(`ALTER TABLE padel_ryhmad ADD COLUMN IF NOT EXISTS vaikimisi_kellaaeg TIME;`);
    await client.query(`ALTER TABLE padel_nadalad ADD COLUMN IF NOT EXISTS kellaaeg TIME;`);
    await client.query(`ALTER TABLE padel_nadalad ADD COLUMN IF NOT EXISTS uksekoodi_teavitus_saadetud BOOLEAN NOT NULL DEFAULT false;`);
    // Külalismängijad (okt 2026): ühekordne asendaja vms, kellel POLE rakenduses kontot.
    // Admin paneb kirja ainult nime. Külaline on grupis "liige" ilma worker_id-ta
    // (padel_liikmed.kylaline_id), nii et ta läheb trenni, edetabelisse, statistikasse ja maksetesse
    // täpselt nagu kontoga mängija — ainult sisse logida ta ei saa.
    await client.query(`
      CREATE TABLE IF NOT EXISTS padel_kylalised (
        id SERIAL PRIMARY KEY,
        nimi VARCHAR(100) NOT NULL,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS padel_kylalised_nimi_uniq ON padel_kylalised (LOWER(nimi));`);
    await client.query(`ALTER TABLE padel_liikmed ADD COLUMN IF NOT EXISTS kylaline_id INTEGER REFERENCES padel_kylalised(id) ON DELETE CASCADE;`);
    await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS padel_liikmed_ryhm_kylaline_uniq ON padel_liikmed (ryhm_id, kylaline_id) WHERE kylaline_id IS NOT NULL;`);
    await client.query(`ALTER TABLE padel_maksed ADD COLUMN IF NOT EXISTS kylaline_id INTEGER REFERENCES padel_kylalised(id) ON DELETE CASCADE;`);
    // Püsimängijad + nädalapäev (dets 2026): grupil on kindel nädalapäev (1=E ... 7=P) ja liikmel võib
    // olla püsikoht (pysi_paar 1/2) — ta pannakse igale selle grupi tulevasele trennile automaatselt kirja.
    // padel_kohad.vaikimisi = koht tekkis püsikoosseisust (mitte käsitsi lisamisest).
    await client.query(`ALTER TABLE padel_ryhmad ADD COLUMN IF NOT EXISTS nadalapaev INTEGER CHECK (nadalapaev BETWEEN 1 AND 7);`);
    await client.query(`ALTER TABLE padel_liikmed ADD COLUMN IF NOT EXISTS pysi_paar INTEGER CHECK (pysi_paar IN (1,2));`);
    await client.query(`ALTER TABLE padel_kohad ADD COLUMN IF NOT EXISTS vaikimisi BOOLEAN NOT NULL DEFAULT false;`);
    // Püsimängija on lihtsalt jah/ei — paarid segab süsteem iga trenni jaoks ise (pysi_paar enam ei kasutata).
    await client.query(`ALTER TABLE padel_liikmed ADD COLUMN IF NOT EXISTS pysi BOOLEAN NOT NULL DEFAULT false;`);
    await client.query(`UPDATE padel_liikmed SET pysi = true, pysi_paar = NULL WHERE pysi_paar IS NOT NULL;`);
    await client.query(`
      UPDATE padel_ryhmad SET nadalapaev = CASE
        WHEN nimi ILIKE '%esmasp%' THEN 1 WHEN nimi ILIKE '%teisip%' THEN 2 WHEN nimi ILIKE '%kolmap%' THEN 3
        WHEN nimi ILIKE '%neljap%' THEN 4 WHEN nimi ILIKE '%reede%' THEN 5 WHEN nimi ILIKE '%laup%' THEN 6
        WHEN nimi ILIKE '%pühap%' THEN 7 END
      WHERE nadalapaev IS NULL;
    `);
    // ÜHEKORDNE: trennid mõlemale grupile kuni 30.04.2027 (täidab ka vahele jäänud 21.12.2026).
    // Märge tabelis padel_yhekordsed tagab, et hiljem kustutatud trenn järgmisel käivitusel tagasi ei tule.
    await client.query(`CREATE TABLE IF NOT EXISTS padel_yhekordsed (nimi VARCHAR(60) PRIMARY KEY, tehtud TIMESTAMP DEFAULT NOW());`);
    const padelUusi = await client.query(`
      WITH esimene AS (INSERT INTO padel_yhekordsed (nimi) VALUES ('trennid-kuni-2027-04-30') ON CONFLICT DO NOTHING RETURNING 1)
      INSERT INTO padel_nadalad (ryhm_id, kuupaev, kellaaeg)
      SELECT r.id, p::date, r.vaikimisi_kellaaeg
      FROM esimene, padel_ryhmad r, generate_series('2026-12-10'::timestamp, '2027-04-30'::timestamp, INTERVAL '1 day') AS p
      WHERE r.aktiivne = true AND r.nadalapaev = EXTRACT(ISODOW FROM p)
      ON CONFLICT (ryhm_id, kuupaev) DO NOTHING
      RETURNING ryhm_id, to_char(kuupaev,'YYYY-MM-DD') AS kp;
    `);
    if (padelUusi.rowCount) console.log('🎾 Padel: lisatud ' + padelUusi.rowCount + ' trenni: ' + padelUusi.rows.map(x => x.ryhm_id + ':' + x.kp).join(', '));
    await client.query(`ALTER TABLE arved ADD COLUMN IF NOT EXISTS kreedit_algne_arve_id INTEGER REFERENCES arved(id) ON DELETE SET NULL;`);
    await client.query(`ALTER TABLE objektid ADD COLUMN IF NOT EXISTS pood_number VARCHAR(20);`);

    // ── FACE ID / SÕRMEJÄLG (WebAuthn) ────────────────────────────────
    // Salvestab ainult krüptograafilise avaliku võtme, MITTE kunagi näofotot/biomeetriat —
    // see jääb alati kasutaja enda telefoni/arvutisse (Face ID, Touch ID, Windows Hello).
    await client.query(`
      CREATE TABLE IF NOT EXISTS worker_webauthn (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        credential_id TEXT NOT NULL UNIQUE,
        public_key TEXT NOT NULL,
        counter BIGINT NOT NULL DEFAULT 0,
        device_name VARCHAR(100),
        transports TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);

    // Admini Face ID seadmed. Erinevalt töötajatest pole siin worker_id'd —
    // admin on üks konto (ADMIN_PIN), aga seadmeid võib olla mitu (telefon + arvuti).
    await client.query(`
      CREATE TABLE IF NOT EXISTS admin_webauthn (
        id SERIAL PRIMARY KEY,
        credential_id TEXT NOT NULL UNIQUE,
        public_key TEXT NOT NULL,
        counter BIGINT NOT NULL DEFAULT 0,
        device_name VARCHAR(100),
        transports TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);

    // ── MOODULID / ÕIGUSED (üldistatud ligipääsu-tase per moodul/alammoodul) ──────────
    // Erinevalt vanadest "kas lubatud jah/ei" tabelitest (xseeria_lubatud, arve_lubatud jne)
    // saab siin määrata KONKREETSE mooduli/alammooduli kohta taseme: 'vaata' või 'muuda'.
    // Esialgu kasutusel X-seeria sponsorite/tegevuste jaoks (routes/xseeria.js) — plaan on
    // hiljem sama süsteemi peale viia ka teised moodulid (Arved, Omaarved, Projektid).
    await client.query(`
      CREATE TABLE IF NOT EXISTS moodulid (
        id SERIAL PRIMARY KEY,
        kood VARCHAR(50) NOT NULL UNIQUE,
        nimi VARCHAR(200) NOT NULL,
        grupp VARCHAR(50),
        jrk_nr INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS worker_moodul_oigused (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        moodul_kood VARCHAR(50) NOT NULL REFERENCES moodulid(kood) ON DELETE CASCADE,
        tase VARCHAR(10) NOT NULL DEFAULT 'vaata',
        UNIQUE(worker_id, moodul_kood)
      );
    `);
    await client.query(`
      INSERT INTO moodulid (kood, nimi, grupp, jrk_nr) VALUES
        ('xseeria_sponsorid', 'X-seeria — Sponsorid', 'xseeria', 1),
        ('xseeria_tegevused', 'X-seeria — Tegevused', 'xseeria', 2)
      ON CONFLICT (kood) DO NOTHING;
    `);

    // ── TÖÖTAJATE PROFIILIPILDID (ainult admini vaates) ─────────────────
    // Eraldi tabel, mitte workers tabeli veerg — nii ei saa pilt kogemata ühegi
    // töötaja-poolse päringu (SELECT * FROM workers) kaudu töötajatele lekkida.
    await client.query(`
      CREATE TABLE IF NOT EXISTS tootaja_admin_fotod (
        worker_id INTEGER PRIMARY KEY REFERENCES workers(id) ON DELETE CASCADE,
        foto_url TEXT NOT NULL,
        foto_public_id TEXT,
        muudetud TIMESTAMP DEFAULT NOW()
      );
    `);

    // ── TABELID JA VEERUD, MIS OLID SENI AINULT PÄRIS ANDMEBAASIS (kunagi käsitsi loodud) ──
    // Kood kasutab neid, aga siin neid ei loodud — tühja andmebaasi peal (nt varukoopiast taastamisel)
    // andsid raportid ja kokkuvõte seetõttu vea. Olemasolevas andmebaasis ei muuda need käsud midagi.
    await client.query(`
      CREATE TABLE IF NOT EXISTS re_kulud (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE,
        kuupaev DATE NOT NULL,
        summa DECIMAL(10,2) NOT NULL,
        selgitus TEXT NOT NULL,
        foto_url TEXT,
        foto_public_id TEXT,
        loodud TIMESTAMP DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS re_lubatud (
        id SERIAL PRIMARY KEY,
        worker_id INTEGER REFERENCES workers(id) ON DELETE CASCADE UNIQUE
      );
      CREATE TABLE IF NOT EXISTS kristo_kommentaarid (
        id SERIAL PRIMARY KEY,
        objekt_id INTEGER REFERENCES objektid(id) ON DELETE CASCADE,
        kirjeldus TEXT,
        tekst TEXT NOT NULL,
        loetud BOOLEAN DEFAULT false,
        lahendatud BOOLEAN DEFAULT false,
        loodud TIMESTAMP DEFAULT NOW()
      );
    `);
    await client.query(`ALTER TABLE tookirjed ADD COLUMN IF NOT EXISTS muu_tunnitasu DECIMAL(10,2);`);
    await client.query(`ALTER TABLE maksed ADD COLUMN IF NOT EXISTS ettevote_id INTEGER REFERENCES ettevotted(id);`);
    await client.query(`ALTER TABLE arved ADD COLUMN IF NOT EXISTS muuja_id INTEGER REFERENCES arve_muujad(id);`);
    await client.query(`ALTER TABLE arved ADD COLUMN IF NOT EXISTS viide_tyyp VARCHAR(20) DEFAULT 'po';`);
    // Millal arvet viimati parandati (arve muutmine sama numbriga, ilma kreeditarveta).
    await client.query(`ALTER TABLE arved ADD COLUMN IF NOT EXISTS muudetud TIMESTAMP;`);

    // ── SISSELOGIMISE KAITSE (valed PIN-katsed IP kaupa, vt loginkaitse.js) ──
    await client.query(`
      CREATE TABLE IF NOT EXISTS login_katsed (
        id SERIAL PRIMARY KEY,
        ip VARCHAR(64) NOT NULL,
        tyyp VARCHAR(20) NOT NULL,
        aeg TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS login_katsed_ip_idx ON login_katsed (ip, tyyp, aeg);`);
    await client.query(`DELETE FROM login_katsed WHERE aeg < NOW() - INTERVAL '1 day';`);

    // X-seeria võistlust ei kustutata (koos sellega kaoksid töötajate omakulud ja saldo muutuks) — see arhiveeritakse
    await client.query(`ALTER TABLE xseeria_events ADD COLUMN IF NOT EXISTS arhiveeritud BOOLEAN DEFAULT false`);

    // Kreeditarve põhjus (trükitakse kreeditarve PDF-ile)
    await client.query(`ALTER TABLE arved ADD COLUMN IF NOT EXISTS kreedit_pohjus TEXT`);

    // Töökirje kordussaatmise kaitse (ootejärjekord nõrga levi jaoks, vt public/ootel.js)
    await client.query(`ALTER TABLE tookirjed ADD COLUMN IF NOT EXISTS klient_id VARCHAR(40)`);
    await client.query(`CREATE INDEX IF NOT EXISTS tookirjed_klient_id_idx ON tookirjed (worker_id, klient_id) WHERE klient_id IS NOT NULL`);

    // Töökirje km: millega sõideti — 'isiklik' (töötaja auto, saab km-hüvitist 12 €/100 km) või 'kaubik'
    // (ettevõtte kaubik: töötaja km-hüvitist ei saa, km tulu jääb ettevõttele). Vaikimisi isiklik.
    await client.query(`ALTER TABLE tookirjed ADD COLUMN IF NOT EXISTS km_soiduk VARCHAR(10) NOT NULL DEFAULT 'isiklik'`);

    // Tulevase töö manused (tööde kirjeldused, plaanid, joonised — PDF või pilt Cloudinarys).
    // Massiiv kujul [{ url, public_id, nimi, tyyp }]. Sama töö kõigil töötajatel on samad failid.
    await client.query(`ALTER TABLE tulevased_tood ADD COLUMN IF NOT EXISTS failid JSONB NOT NULL DEFAULT '[]'::jsonb`);

    // Kuu sulgemine (vt kuulukk.js)
    await client.query(`
      CREATE TABLE IF NOT EXISTS kuu_lukud (
        aasta INTEGER NOT NULL,
        kuu INTEGER NOT NULL,
        lukustatud TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (aasta, kuu)
      )
    `);

    // Indeksid sagedamini filtreeritavatele veergudele (kokkuvõte, töötaja vaade, Lidli fotovaade).
    // IF NOT EXISTS — ohutu iga käivitusega; üks puuduv tabel ei takista teisi.
    const indeksid = [
      'CREATE INDEX IF NOT EXISTS tookirjed_worker_kp_idx ON tookirjed (worker_id, kuupaev)',
      'CREATE INDEX IF NOT EXISTS tookirjed_ettevote_kp_idx ON tookirjed (ettevote_id, kuupaev)',
      'CREATE INDEX IF NOT EXISTS tookirjed_lidl_idx ON tookirjed (lidl_projekt_id, objekt_id)',
      'CREATE INDEX IF NOT EXISTS tookirje_pildid_kirje_idx ON tookirje_pildid (tookirje_id)',
      'CREATE INDEX IF NOT EXISTS maksed_worker_kp_idx ON maksed (worker_id, kuupaev)',
      'CREATE INDEX IF NOT EXISTS lisakulud_worker_kp_idx ON lisakulud (worker_id, kuupaev)',
      'CREATE INDEX IF NOT EXISTS edgf_kulud_worker_kp_idx ON edgf_kulud (worker_id, kuupaev)',
      'CREATE INDEX IF NOT EXISTS re_kulud_worker_kp_idx ON re_kulud (worker_id, kuupaev)',
      'CREATE INDEX IF NOT EXISTS xseeria_omakulud_worker_kp_idx ON xseeria_omakulud (worker_id, kuupaev)',
      'CREATE INDEX IF NOT EXISTS merekohvik_graafik_kp_idx ON merekohvik_graafik (kuupaev)',
      'CREATE INDEX IF NOT EXISTS audit_log_loodud_idx ON audit_log (loodud)',
      'CREATE INDEX IF NOT EXISTS worker_ettevotted_we_idx ON worker_ettevotted (worker_id, ettevote_id)'
    ];
    for (const sql of indeksid) {
      try { await client.query(sql); } catch (e) { console.warn('Indeksi loomine jäi vahele:', e.message); }
    }

    try { await eemaldaRaivoTelje10KmRaha(client); }
    catch (e) { await client.query('ROLLBACK').catch(() => {}); console.error('TELJE 10 km-raha parandus:', e.message); }

    try { await eemaldaRaivoTopeltKirje(client); }
    catch (e) { await client.query('ROLLBACK').catch(() => {}); console.error('Raivo topeltkirje:', e.message); }

    try { await lisaKmRahaMarge(client); }
    catch (e) { console.error('Km-raha märge:', e.message); }
    try { await lisaTopeltKirjeMarge(client); }
    catch (e) { console.error('Topeltkirje märge:', e.message); }

    console.log('✅ Andmebaas valmis');
  } finally {
    client.release();
  }
}

module.exports = { pool, initDB };
