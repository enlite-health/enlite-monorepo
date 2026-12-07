// Stub do attendance para o e2e do informe da guarda (emenda 077 F5). O attendance real não existe no CI: este servidor ocupa o lugar dele
// NA FRONTEIRA DE SAÍDA do worker-functions (`ATTENDANCE_SERVICE_URL`), então o PUT do informe roda de verdade, com o gate de presença.
// Contrato: `POST /internal/v1/presence/lookup` `{occurrence_ids}` → `[{occurrence_id, worker_id, status, exit_source}]` (attendance `contracts/internal-v1.openapi.yaml`).
// Ocorrência desconhecida responde `CLOSED` (default: os e2e que não tratam de presença seguem verdes); o teste muda o estado por
// `PUT /_presence/:occurrence_id {status}`, fixa as saídas fechadas de `GET /internal/v1/presence/closed?since=` por `PUT /_closed {items}` (change reporte-diario-pendente-om-cifra), e lê o que chegou em `GET /_requests` (inclui se veio `Authorization`). Zero dependência.
import http from 'node:http';

const PORT = Number(process.env.PORT || 9070);
const STATUSES = new Set(['NONE', 'OPEN', 'CLOSED', 'CLOSED_DECLARED']);
const presence = new Map();
const requests = [];
let closed = [];
// Caracterização L1 (card #72, T283 — rotas de presença do monólito): fila de revisão, decisão e os leitores do alerta à coordenação.
// ADITIVO: só SERVE o que os testes `caracterizacao-l1-presenca` fixam; vazio por padrão, e todo pedido novo entra em `requests` (o contador de
// "o canal real não foi chamado": o único destino de saída dessas rotas é este stub).
let reviewQueue = [];
let openPresence = [];
let refusedNoEntry = [];
const exceptions = new Map(); // event_id -> 'PENDING' | 'DECIDED'

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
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
    if (req.method === 'GET' && req.url === '/_requests') return json(res, 200, requests);
    if (req.method === 'DELETE' && req.url === '/_state') { presence.clear(); requests.length = 0; closed = []; reviewQueue = []; openPresence = []; refusedNoEntry = []; exceptions.clear(); return json(res, 200, { ok: true }); }
    if (req.method === 'PUT' && req.url === '/_closed') {
      return readBody(req, (b) => {
        if (!b || !Array.isArray(b.items)) return json(res, 400, { codigo: 'REQUISICAO_INVALIDA' });
        closed = b.items;
        json(res, 200, { ok: true });
      });
    }
    if (req.method === 'GET' && (req.url ?? '').startsWith('/internal/v1/presence/closed')) {
      const since = new URL(req.url, 'http://stub').searchParams.get('since');
      if (!since || Number.isNaN(Date.parse(since))) return json(res, 400, { codigo: 'REQUISICAO_INVALIDA' });
      requests.push({ path: '/internal/v1/presence/closed', auth: Boolean(req.headers.authorization), since });
      return json(res, 200, closed.filter((c) => Date.parse(c.closed_at) >= Date.parse(since)).sort((a, b) => Date.parse(a.closed_at) - Date.parse(b.closed_at)));
    }
    const set = req.method === 'PUT' && /^\/_presence\/([0-9a-f-]{36})$/.exec(req.url ?? '');
    if (set) {
      return readBody(req, (b) => {
        if (!b || !STATUSES.has(b.status)) return json(res, 400, { codigo: 'REQUISICAO_INVALIDA' });
        presence.set(set[1], b.status);
        json(res, 200, { ok: true });
      });
    }
    if (req.method === 'POST' && req.url === '/internal/v1/presence/lookup') {
      return readBody(req, (b) => {
        if (!b || !Array.isArray(b.occurrence_ids)) return json(res, 400, { codigo: 'REQUISICAO_INVALIDA' });
        requests.push({ path: req.url, auth: Boolean(req.headers.authorization), occurrence_ids: b.occurrence_ids });
        json(res, 200, b.occurrence_ids.map((id) => {
          const status = presence.get(id) ?? 'CLOSED';
          return { occurrence_id: id, worker_id: status === 'NONE' ? null : 'stub-worker', status, exit_source: status === 'CLOSED' ? 'APP' : status === 'CLOSED_DECLARED' ? 'DECLARED' : null };
        }));
      });
    }
    const putList = req.method === 'PUT' && /^\/_(review_queue|open|refused)$/.exec(req.url ?? '');
    if (putList) {
      return readBody(req, (b) => {
        if (!b || !Array.isArray(b.items)) return json(res, 400, { codigo: 'REQUISICAO_INVALIDA' });
        if (putList[1] === 'review_queue') reviewQueue = b.items;
        else if (putList[1] === 'open') openPresence = b.items;
        else refusedNoEntry = b.items;
        json(res, 200, { ok: true });
      });
    }
    const putException = req.method === 'PUT' && /^\/_exceptions\/([0-9a-f-]{36})$/.exec(req.url ?? '');
    if (putException) { exceptions.set(putException[1], 'PENDING'); return json(res, 200, { ok: true }); }
    if (req.method === 'GET' && (req.url ?? '').startsWith('/internal/v1/presence/review-queue')) {
      const q = new URL(req.url, 'http://stub').searchParams;
      requests.push({ path: '/internal/v1/presence/review-queue', auth: Boolean(req.headers.authorization), country: q.get('country'), kind: q.get('kind'), cursor: q.get('cursor') });
      return json(res, 200, { items: reviewQueue, next_cursor: null });
    }
    if (req.method === 'GET' && (req.url ?? '').startsWith('/internal/v1/presence/open')) {
      requests.push({ path: '/internal/v1/presence/open', auth: Boolean(req.headers.authorization), on_date_from: new URL(req.url, 'http://stub').searchParams.get('on_date_from') });
      return json(res, 200, openPresence);
    }
    if (req.method === 'GET' && (req.url ?? '').startsWith('/internal/v1/presence/refused-without-entry')) {
      requests.push({ path: '/internal/v1/presence/refused-without-entry', auth: Boolean(req.headers.authorization), since: new URL(req.url, 'http://stub').searchParams.get('since') });
      return json(res, 200, refusedNoEntry);
    }
    const decision = req.method === 'POST' && /^\/internal\/v1\/presence\/exceptions\/([0-9a-f-]{36})\/decision$/.exec(req.url ?? '');
    if (decision) {
      return readBody(req, (b) => {
        requests.push({ path: `/internal/v1/presence/exceptions/${decision[1]}/decision`, auth: Boolean(req.headers.authorization), body: b });
        const state = exceptions.get(decision[1]);
        if (state === undefined) return json(res, 404, { code: 'EXCEPTION_NOT_FOUND' });
        if (state === 'DECIDED') return json(res, 409, { code: 'EXCEPTION_ALREADY_DECIDED' });
        exceptions.set(decision[1], 'DECIDED');
        json(res, 200, { event_id: decision[1], decision: b?.decision, resolution_code: b?.resolution_code });
      });
    }
    json(res, 404, { codigo: 'NAO_ENCONTRADO' });
  })
  .listen(PORT, '0.0.0.0', () => console.log(`attendance-presence-stub em :${PORT}`));
