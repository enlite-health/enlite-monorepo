// lb-probe (BSO F3, T306): alvo mínimo para provar a borda em stg. GET /ok -> 200; GET /sleep?s=N -> 200 após N s
// (prova que o LB aguenta > 60 s, o corte do Firebase Hosting). Sem dependência externa.
const http = require('node:http');

const MAX_SLEEP_S = 300; // shortcut: teto fixo de 300 s, suficiente para o probe de 90 s

function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://probe');
    if (url.pathname === '/ok') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('ok\n');
    }
    if (url.pathname === '/sleep') {
      const s = Math.min(Math.max(Number(url.searchParams.get('s')) || 0, 0), MAX_SLEEP_S);
      return setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(`slept ${s}\n`);
      }, s * 1000);
    }
    res.writeHead(404);
    res.end();
  });
}

if (require.main === module) {
  createServer().listen(Number(process.env.PORT) || 8080);
}

module.exports = { createServer };
