// Stub do prescreening-service para os e2e (spec 118/120). O serviço real não existe no CI: este servidor ocupa o lugar dele NA FRONTEIRA DE SAÍDA do
// worker-functions (`PRESCREENING_SERVICE_URL`), então publicar vaga / mudar perguntas roda a carga do questionário de verdade e grava o recibo.
// Sobe UMA vez por stack (serviço `prescreening-stub` de docker-compose.test.yml): serve os e2e do backend (jest) E os da UI (playwright).
// Contrato: `PUT /internal/v1/job-postings/:id/questionnaire` `{questions}` → `{jobPostingId, version, publishedAt, questions}` (ecoa as perguntas).
// Controle (só o teste de carga usa): `GET /_puts` (o que chegou), `PUT /_status {status}` (responde esse HTTP status; padrão 200), `DELETE /_state`.
// Zero dependência.
import http from 'node:http';

const PORT = Number(process.env.PORT || 9916);
const PUT_PATH = /^\/internal\/v1\/job-postings\/([0-9a-f-]{36})\/questionnaire$/;
let puts = [];
let status = 200;

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const readBody = (req, cb) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    try { cb(JSON.parse(raw || '{}')); } catch { cb(null); }
  });
};

http
  .createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') return json(res, 200, { ok: true });
    if (req.method === 'GET' && req.url === '/_puts') return json(res, 200, puts);
    if (req.method === 'DELETE' && req.url === '/_state') { puts = []; status = 200; return json(res, 200, { ok: true }); }
    if (req.method === 'PUT' && req.url === '/_status') {
      return readBody(req, (b) => {
        if (!b || !Number.isInteger(b.status)) return json(res, 400, { codigo: 'REQUISICAO_INVALIDA' });
        status = b.status;
        json(res, 200, { ok: true });
      });
    }
    const m = req.method === 'PUT' && PUT_PATH.exec(req.url ?? '');
    if (!m) { res.writeHead(404).end(); return; }
    readBody(req, (b) => {
      if (!b || !Array.isArray(b.questions)) return json(res, 400, { codigo: 'REQUISICAO_INVALIDA' });
      puts.push({ jobPostingId: m[1], questions: b.questions });
      if (status !== 200) { res.writeHead(status).end(); return; }
      const questions = b.questions.map((q) => ({
        position: q.position, text: q.text, expectedResponse: q.expectedResponse, weight: q.weight,
        required: q.required, analyzed: q.analyzed, earlyStoppage: q.earlyStoppage, responseTypes: q.responseTypes,
      }));
      json(res, 200, { jobPostingId: m[1], version: 1, publishedAt: new Date().toISOString(), questions });
    });
  })
  .listen(PORT, '0.0.0.0', () => console.log(`prescreening-service stub na porta ${PORT}`));
