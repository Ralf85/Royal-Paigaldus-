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
