// loginkaitse.js — PIN-i äraarvamise kaitse.
// Pärast liiga palju valesid PIN-e samalt IP-aadressilt lukustatakse sisselogimine 15 minutiks.
// Katsed hoitakse andmebaasis (tabel login_katsed), nii et lukk ei kao serveri taaskäivitusel.
const crypto = require('crypto');
const { pool } = require('./db');

const LUKU_MINUTID = 15;
// Lubatud valede katsete arv 15 minuti jooksul. Töötajatel on piir veidi kõrgem, sest ühe objekti
// WiFi taga on mitu inimest sama IP-aadressiga — muidu lukustaks ühe inimese näpuviga kõik teised.
const MAX_KATSEID = { admin: 3, graafik: 3, latvia: 3, tootaja: 5 };

// Kliendi päris IP. Railway lisab X-Real-IP päise ise; X-Forwarded-For esimest väärtust saab
// klient võltsida, seepärast seda ei usalda.
function kliendiIp(req) {
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real.trim()) return real.trim().slice(0, 64);
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',').pop().trim().slice(0, 64);
  return String((req.socket && req.socket.remoteAddress) || 'tundmatu').slice(0, 64);
}

// Ühe IP katsed võetakse ette ükshaaval, mitte korraga: muidu jõuaks hulk samaaegseid
// päringuid lukust mööda, enne kui esimene vale katse kirja saab.
const jarjekorrad = new Map();
function jarjest(voti, too) {
  const eelmine = jarjekorrad.get(voti) || Promise.resolve();
  const see = eelmine.then(too, too);
  const saba = see.catch(() => {});
  jarjekorrad.set(voti, saba);
  saba.then(() => { if (jarjekorrad.get(voti) === saba) jarjekorrad.delete(voti); });
  return see;
}

// Alusta sisselogimise katset ENNE PIN-i kontrollimist. Katse läheb kohe valena kirja ja
// võetakse tagasi alles siis, kui PIN oli õige (margiOige).
// Tagastab, mitu minutit on sisselogimine veel lukus (0 = võib PIN-i kontrollida).
function alustaKatse(req, tyyp) {
  const ip = kliendiIp(req);
  const max = MAX_KATSEID[tyyp] || 3;
  return jarjest(tyyp + '|' + ip, async () => {
    try {
      const r = await pool.query(
        `SELECT aeg, EXTRACT(EPOCH FROM (aeg + ($3 || ' minutes')::interval - NOW()))::float AS jaanud
         FROM login_katsed
         WHERE ip=$1 AND tyyp=$2 AND aeg > NOW() - ($3 || ' minutes')::interval
         ORDER BY aeg DESC, id DESC LIMIT $4`,
        [ip, tyyp, String(LUKU_MINUTID), max]
      );
      if (r.rows.length >= max) return Math.max(1, Math.ceil(r.rows[max - 1].jaanud / 60));
      const uus = await pool.query('INSERT INTO login_katsed (ip, tyyp) VALUES ($1,$2) RETURNING id', [ip, tyyp]);
      req.loginKatse = { id: uus.rows[0].id, alles: max - r.rows.length - 1 };
      return 0;
    } catch (err) {
      // Kui kaitse ise ei tööta (nt tabel puudub), ei tohi see sisselogimist täielikult blokeerida.
      console.error('Login-kaitse kontroll ebaõnnestus:', err.message);
      return 0;
    }
  });
}

// PIN oli vale: katse on juba kirjas. Tagastab, mitu katset on enne lukku veel alles.
async function margiVale(req) {
  return req.loginKatse ? req.loginKatse.alles : null;
}

// PIN oli õige: võetakse tagasi AINULT see katse. Varasemad valed katsed jäävad alles — muidu saaks
// oma õige PIN-iga vahepeal lugeja nullida ja teiste PIN-e lõputult proovida.
async function margiOige(req) {
  if (!req.loginKatse) return;
  try {
    await pool.query('DELETE FROM login_katsed WHERE id=$1', [req.loginKatse.id]);
  } catch (err) {
    console.error('Login-kaitse puhastus ebaõnnestus:', err.message);
  }
}

function lukuTeade(minuteid) {
  return `Liiga palju valesid katseid. Proovi uuesti ${minuteid} minuti pärast.`;
}
function valeTeade(alus, alles) {
  if (alles === 0) return `${alus}. Sisselogimine on ${LUKU_MINUTID} minutiks lukus.`;
  if (alles === 1) return `${alus}. Veel 1 katse, siis läheb sisselogimine ${LUKU_MINUTID} minutiks lukku.`;
  return alus;
}

// Võrdleb kahte teksti nii, et vastamise aeg ei reeda, mitu märki oli õige.
function turvalineVordlus(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

module.exports = { kliendiIp, alustaKatse, margiVale, margiOige, lukuTeade, valeTeade, turvalineVordlus, LUKU_MINUTID };
