/**
 * D948 — `withServedByGate`/`serveFrom`: proxy do `servedBy` DEPOIS da auth, trocando só o handler final da rota.
 * Sem rede real: ID token e `fetch` do upstream são dublês; o supertest só fala com o app em processo.
 */
import express, { Router, type RequestHandler } from 'express';
import request from 'supertest';
import { withServedByGate, type ServedByOptions } from '../serveFrom';
import type { OwnershipRoute } from '../routeOwnership';

const BASE = 'https://patient-service.example.test';
const EXTRACTED: OwnershipRoute[] = [
  { method: 'GET', path: '/api/admin/patients/:id', owner: 'patient', servedBy: 'patient-service' },
  { method: 'POST', path: '/api/admin/patients', owner: 'patient', servedBy: 'patient-service' },
  { method: 'GET', path: '/api/admin/patients/stats', owner: 'patient' },
];

interface Call { url: string; init: RequestInit & { headers: Record<string, string> } }
const upstreamOk = (calls: Call[], status = 200, body = '{"ok":true}'): typeof fetch => (async (url: string, init: Call['init']) => {
  calls.push({ url, init });
  return new Response(body, { status, headers: { 'content-type': 'application/json', 'x-upstream': 'sim' } });
}) as unknown as typeof fetch;

// Auth de mentira com a mesma forma da real: 401 sem usuário, 403 sem staff (`x-user: staff|worker`).
const authenticate: RequestHandler = (req, res, next) => {
  const who = req.header('x-user');
  if (!who) { res.status(401).json({ error: 'sem token' }); return; }
  req.user = { uid: `uid-${who}`, country: 'AR', roles: who === 'staff' ? ['admin', 'ops'] : ['worker'], accountType: who };
  next();
};
const staffOnly: RequestHandler = (req, res, next) => (req.user?.accountType === 'staff' ? next() : void res.status(403).json({ error: 'staff' }));

function build(routes: OwnershipRoute[], extra: Partial<ServedByOptions> = {}) {
  const idTokenHeaders = jest.fn(async (aud: string) => ({ Authorization: `Bearer idtoken-for-${aud}` }));
  const log = jest.fn();
  const calls: Call[] = [];
  const monolith = jest.fn();
  const router = Router();
  router.get('/patients/stats', authenticate, staffOnly, (_req, res) => res.json({ from: 'monolith', stats: true }));
  router.get('/patients/:id', authenticate, staffOnly, (req, res) => { monolith(); res.json({ from: 'monolith', id: req.params.id }); });
  router.post('/patients', authenticate, staffOnly, (_req, res) => { monolith(); res.status(201).json({ from: 'monolith' }); });
  const opts: ServedByOptions = { routes, upstreamUrl: (s) => (s === 'patient-service' ? BASE : undefined), idTokenHeaders, fetchImpl: upstreamOk(calls), log, ...extra };
  const app = express();
  app.use(express.json());
  app.use('/api/admin', withServedByGate(router, opts));
  return { app, idTokenHeaders, log, calls, monolith, router, opts };
}
const STAFF = { 'x-user': 'staff' };

describe('withServedByGate — depois da auth', () => {
  it('sem Authorization (anônimo): 401 do monólito e o upstream NÃO é chamado', async () => {
    const { app, calls, idTokenHeaders } = build(EXTRACTED);
    const res = await request(app).get('/api/admin/patients/42');
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
    expect(idTokenHeaders).not.toHaveBeenCalled();
  });

  it('usuário sem staff/célula: 403 do monólito e o upstream NÃO é chamado (GET e POST)', async () => {
    const { app, calls } = build(EXTRACTED);
    expect((await request(app).get('/api/admin/patients/42').set('x-user', 'worker')).status).toBe(403);
    expect((await request(app).post('/api/admin/patients').set('x-user', 'worker').send({ a: 1 })).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it('staff: o proxy responde, o handler do monólito NÃO roda; ID token com audience = URL do serviço', async () => {
    const { app, calls, idTokenHeaders, monolith } = build(EXTRACTED);
    const res = await request(app).get('/api/admin/patients/42?x=1').set({ ...STAFF, Authorization: 'Bearer firebase-user' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(res.headers['x-upstream']).toBe('sim');
    expect(monolith).not.toHaveBeenCalled();
    expect(idTokenHeaders).toHaveBeenCalledWith(BASE);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/api/admin/patients/42?x=1`);
    expect(calls[0].init.headers.authorization).toBe(`Bearer idtoken-for-${BASE}`);
    expect(calls[0].init.headers['x-forwarded-authorization']).toBe('Bearer firebase-user');
  });

  it('ator vem do req.user autenticado; header de ator forjado e cookie não passam', async () => {
    const { app, calls } = build(EXTRACTED);
    await request(app).get('/api/admin/patients/42').set({ ...STAFF, 'X-Actor-Uid': 'forjado', 'X-Actor-Country': 'BR', 'X-Actor-Roles': 'root', Cookie: 'sessao=segredo', 'X-Forwarded-Authorization': 'Bearer forjado' });
    const h = calls[0].init.headers;
    expect(h['x-actor-uid']).toBe('uid-staff');
    expect(h['x-actor-country']).toBe('AR');
    expect(h['x-actor-roles']).toBe('admin,ops');
    expect(h.cookie).toBeUndefined();
    expect(h['x-forwarded-authorization']).toBeUndefined();
  });

  it('repassa método e corpo JSON re-serializado, e não repassa host', async () => {
    const { app, calls } = build(EXTRACTED);
    await request(app).post('/api/admin/patients').set({ ...STAFF, Host: 'quem-chamou.test' }).send({ a: 1 });
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBe('{"a":1}');
    expect(calls[0].init.headers['content-type']).toBe('application/json');
    expect(calls[0].init.headers.host).toBeUndefined();
  });

  it('rota sem servedBy segue no monólito: /patients/stats não vai ao upstream e outro método no mesmo path também não', async () => {
    const { app, calls } = build(EXTRACTED);
    expect((await request(app).get('/api/admin/patients/stats').set(STAFF)).body).toEqual({ from: 'monolith', stats: true });
    const so = build([EXTRACTED[0]]);
    expect((await request(so.app).post('/api/admin/patients').set(STAFF).send({})).status).toBe(201);
    expect(calls).toHaveLength(0);
    expect(so.calls).toHaveLength(0);
  });

  it('sem nenhuma rota extraída o router responde como antes e nada é chamado', async () => {
    const { app, calls, idTokenHeaders } = build([{ method: 'GET', path: '/api/admin/patients/:id', owner: 'patient', servedBy: 'monolith' }]);
    const res = await request(app).get('/api/admin/patients/7').set(STAFF);
    expect(res.body).toEqual({ from: 'monolith', id: '7' });
    expect(calls).toHaveLength(0);
    expect(idTokenHeaders).not.toHaveBeenCalled();
  });

  it('servedBy sem URL configurada cai no monólito (fail-open) e avisa 1 vez', async () => {
    const { app, calls, log } = build(EXTRACTED, { upstreamUrl: () => undefined });
    expect((await request(app).get('/api/admin/patients/1').set(STAFF)).body.from).toBe('monolith');
    await request(app).get('/api/admin/patients/2').set(STAFF);
    expect(calls).toHaveLength(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatchObject({ event: 'route_ownership_sem_upstream', servedBy: 'patient-service' });
  });

  it('upstream com erro de rede → 502 SEM corpo, e o log só tem método, template e serviço (sem path real nem mensagem)', async () => {
    const { app, log } = build(EXTRACTED, { fetchImpl: (async () => { throw new Error('ECONNRESET https://x/api/admin/patients/42?cpf=1'); }) as unknown as typeof fetch });
    const res = await request(app).get('/api/admin/patients/42?cpf=123').set(STAFF);
    expect(res.status).toBe(502);
    expect(res.text).toBe('');
    expect(log).toHaveBeenCalledTimes(1);
    const entry = log.mock.calls[0][0];
    expect(entry).toEqual({ event: 'route_ownership_proxy_falhou', method: 'GET', route: '/api/admin/patients/:id', servedBy: 'patient-service', reason: 'upstream_error' });
    expect(JSON.stringify(entry)).not.toMatch(/42|cpf|ECONNRESET/);
  });

  it('timeout → 502 sem corpo', async () => {
    const hang = ((_url: string, init: { signal: AbortSignal }) =>
      new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))))) as unknown as typeof fetch;
    const { app, log } = build(EXTRACTED, { fetchImpl: hang, timeoutMs: 20 });
    const res = await request(app).get('/api/admin/patients/42').set(STAFF);
    expect(res.status).toBe(502);
    expect(res.text).toBe('');
    expect(log.mock.calls[0][0]).toMatchObject({ reason: 'timeout' });
  });

  it('falha ao obter o ID token → 502 sem corpo e sem chamar o upstream', async () => {
    const { app, calls, log } = build(EXTRACTED, { idTokenHeaders: async () => { throw new Error('sem ADC'); } });
    const res = await request(app).get('/api/admin/patients/42').set(STAFF);
    expect(res.status).toBe(502);
    expect(calls).toHaveLength(0);
    expect(log.mock.calls[0][0]).toMatchObject({ reason: 'sem_id_token' });
  });

  it('status do upstream (403, 404) passa como está — só falha de transporte vira 502', async () => {
    const calls: Call[] = [];
    const { app } = build(EXTRACTED, { fetchImpl: upstreamOk(calls, 403, '{"e":1}') });
    const res = await request(app).get('/api/admin/patients/42').set(STAFF);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ e: 1 });
  });

  it('instalar duas vezes no mesmo router não embrulha duas vezes (1 chamada ao upstream)', async () => {
    const { app, router, opts, calls } = build(EXTRACTED);
    withServedByGate(router, opts);
    await request(app).get('/api/admin/patients/42').set(STAFF);
    expect(calls).toHaveLength(1);
  });
});
