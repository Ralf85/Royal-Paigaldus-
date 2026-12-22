// Kohalik AI asendus „Mis meil puudu on?“ tšekitestide jaoks (ei kasuta päris AI-d ega raha).
// Käivita enne serverit:  node test/pere-ai-mock.js &   ja serverile  ANTHROPIC_API_URL=http://localhost:8098/v1/messages ANTHROPIC_API_KEY=test
// Vastus valitakse faili sisu järgi: fail, milles on tekst "EPOOD", on e-poe tellimus; muu on tavaline poe tšekk.
const http = require('http');
const PORT = process.env.MOCK_PORT || 8098;
http.createServer((req, res) => {
  let keha = '';
  req.on('data', c => { keha += c; });
  req.on('end', () => {
    let fail = '';
    // Retseptilugemine (lehe tekst, mitte pilt)
    try {
      const j0 = JSON.parse(keha);
      if (typeof j0.messages[0].content === 'string' && j0.messages[0].content.includes('toiduretsepti')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify({ leitud: true, nimi: 'Vanaema kapsahautis', aeg_min: 50, portsjonid: 4,
          koostis: ['1 kg hapukapsast', '500 g sealiha', '1 tl soola', '1 sibul'], juhis: 'Hauta kõike koos tund aega.' }) }] }));
      }
    } catch (e) {}
    try {
      const j = JSON.parse(keha);
      const blokk = j.messages[0].content.find(b => b.source && b.source.data);
      fail = Buffer.from(blokk.source.data, 'base64').toString('utf8');
    } catch (e) {}
    const epood = fail.includes('EPOOD');
    const vastus = epood ? {
      tyyp: 'epood', pood: 'Barbora', kuupaev: '2026-12-20', kellaaeg: '', tellimuse_nr: 'B-55821', kokku: 23.4,
      read: [{ nimi: 'Piim', kogus: 2, yhik: 'l', toit: true, kindel: true }, { nimi: 'Hapukoor', kogus: 200, yhik: 'g', toit: true, kindel: true },
        { nimi: 'Nõudepesuvahend', kogus: 1, yhik: 'tk', toit: false, kindel: true }, { nimi: 'Kr. sp. 4x', kogus: null, yhik: '', toit: true, kindel: false }]
    } : {
      tyyp: 'pood', pood: 'Rimi Saue', kuupaev: '2026-12-21', kellaaeg: fail.includes('TEINE') ? '18:02' : '17:45', tellimuse_nr: '', kokku: fail.includes('TEINE') ? 9.99 : 15.2,
      read: [{ nimi: 'Pasta', kogus: 500, yhik: 'g', toit: true, kindel: true }, { nimi: 'Munad', kogus: 10, yhik: 'tk', toit: true, kindel: true }]
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(vastus) }] }));
  });
}).listen(PORT, () => console.log('AI asendus pordil ' + PORT));

// Retseptilehed testile (http://localhost:8097/...) — üks masinloetava retseptiga, teine ainult tekstiga
const RETSEPT_LD = `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"Recipe","name":"Kõrvitsa-kanakarri","totalTime":"PT45M","recipeYield":"4 portsjonit",
  "recipeIngredient":["500 g kanafileed","400 g kõrvitsat","1 purk kookospiima","2 spl karripastat","1 tl soola"],"recipeInstructions":[{"@type":"HowToStep","text":"Pruunista kana."},{"@type":"HowToStep","text":"Lisa ülejäänu."}]}]}</script></head><body>Retsept</body></html>`;
http.createServer((req, res) => {
  if (req.url === '/ld') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(RETSEPT_LD); }
  if (req.url === '/tekst') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end('<html><body><h1>Vanaema kapsahautis</h1><p>Võta 1 kg hapukapsast...</p></body></html>'); }
  if (req.url === '/suuna') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); return res.end(); }
  res.writeHead(404); res.end();
}).listen(8097);

// Teavituste kogumine testile (server saadab siia päris teavitusteenuse asemel, kui PERE_PUSH_TEST_URL on seatud)
let teated = [];
http.createServer((req, res) => {
  if (req.method === 'POST') { let k = ''; req.on('data', c => { k += c; }); req.on('end', () => { try { teated.push(JSON.parse(k)); } catch (e) {} res.end('ok'); }); return; }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(teated)); teated = [];
}).listen(8096);
