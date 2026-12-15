/**
 * DEC PR-2C (T207) — middleware `routeOwnership` (DF-4/DF-5).
 * Sem rede real: o ID token e o `fetch` do upstream são dublês injetados; o supertest só fala com o app em processo.
 */
import { createHash } from 'crypto';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import express from 'express';
import request from 'supertest';
import {
  findUnownedRoutes,
  loadRouteOwnership,
  routeOwnership,
  upstreamUrlFromEnv,
  type OwnershipRoute,
  type RouteOwnershipOptions,
} from '../routeOwnership';

const MONOLITH: OwnershipRoute[] = [
  { method: 'GET', path: '/api/admin/patients/:id', owner: 'patient' },
  { method: 'GET', path: '/api/admin/patients/stats', owner: 'patient' },
  { method: 'GET', path: '/api/pending', owner: null },
];
const EXTRACTED: OwnershipRoute[] = [
  { method: 'GET', path: '/api/admin/patients/:id', owner: 'patient', servedBy: 'patient-service' },
  { method: 'POST', path: '/api/admin/patients', owner: 'patient', servedBy: 'patient-service' },
  { method: 'GET', path: '/api/admin/patients/stats', owner: 'patient' },
];
const BASE = 'https://patient-service.example.test';

interface Call { url: string; init: RequestInit & { headers: Record<string, string> } }

function upstreamOk(calls: Call[], status = 200, body = '{"ok":true}'): typeof fetch {
  return (async (url: string, init: Call['init']) => {
    calls.push({ url, init });
    return new Response(body, { status, headers: { 'content-type': 'application/json', 'x-upstream': 'sim' } });
  }) as unknown as typeof fetch;
}

function build(routes: OwnershipRoute[], extra: Partial<RouteOwnershipOptions> = {}) {
  const idTokenHeaders = jest.fn(async (aud: string) => ({ Authorization: `Bearer idtoken-for-${aud}` }));
  const log = jest.fn();
  const calls: Call[] = [];
  const app = express();
  app.use(routeOwnership({
    routes,
    upstreamUrl: (s) => (s === 'patient-service' ? BASE : undefined),
    idTokenHeaders,
    fetchImpl: upstreamOk(calls),
    log,
    ...extra,
  }));
  app.get('/api/admin/patients/stats', (_req, res) => res.json({ from: 'monolith', stats: true }));
  app.get('/api/admin/patients/:id', (req, res) => res.json({ from: 'monolith', id: req.params.id }));
  app.post('/api/admin/patients', (_req, res) => res.status(201).json({ from: 'monolith' }));
  return { app, idTokenHeaders, log, calls };
}

describe('routeOwnership — no-op (servedBy ausente = monolith)', () => {
  it('rota do monolito passa direto: nenhum ID token, nenhum fetch, resposta do monolito', async () => {
    const { app, idTokenHeaders, calls, log } = build(MONOLITH);
    const res = await request(app).get('/api/admin/patients/7');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ from: 'monolith', id: '7' });
    expect(idTokenHeaders).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
  });

  it('servedBy: "monolith" explícito também é no-op', async () => {
    const { app, calls } = build([{ method: 'GET', path: '/api/admin/patients/:id', owner: 'patient', servedBy: 'monolith' }]);
    const res = await request(app).get('/api/admin/patients/7');
    expect(res.body.from).toBe('monolith');
    expect(calls).toHaveLength(0);
  });

  it('sem nenhuma rota extraída o middleware devolve o mesmo status e o mesmo corpo (sha256) que o app sem ele', async () => {
    const sha = (b: unknown) => createHash('sha256').update(JSON.stringify(b)).digest('hex');
    const bare = express();
    bare.get('/api/admin/patients/:id', (req, res) => res.json({ from: 'monolith', id: req.params.id }));
    const { app } = build(MONOLITH);
    const [a, b] = [await request(bare).get('/api/admin/patients/9'), await request(app).get('/api/admin/patients/9')];
    expect([b.status, sha(b.body)]).toEqual([a.status, sha(a.body)]);
  });

  it('servedBy NÃO é repassado aqui (D948: este middleware roda antes da auth): o monólito responde, sem ID token nem fetch', async () => {
    const { app, idTokenHeaders, calls, log } = build(EXTRACTED);
    const res = await request(app).get('/api/admin/patients/42').set('Authorization', 'Bearer firebase-user');
    expect(res.body).toEqual({ from: 'monolith', id: '42' });
    expect((await request(app).post('/api/admin/patients').send({ a: 1 })).status).toBe(201);
    expect(idTokenHeaders).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
  });
});

describe('upstreamUrlFromEnv', () => {
  it('ROUTE_UPSTREAM_<SERVICO> (traço vira _), sem a variável = undefined', () => {
    const f = upstreamUrlFromEnv({ ROUTE_UPSTREAM_PATIENT_SERVICE: BASE });
    expect(f('patient-service')).toBe(BASE);
    expect(f('payer-service')).toBeUndefined();
  });
});

describe('loadRouteOwnership', () => {
  const write = (c: string) => { const f = join(mkdtempSync(join(tmpdir(), 'own-')), 'o.json'); writeFileSync(f, c); return f; };

  it('lê as rotas do entry index e ignora jobs-only', () => {
    const f = write(JSON.stringify({ routes: [
      { entry: 'index', method: 'GET', path: '/a', owner: 'x' },
      { entry: 'jobs-only', method: 'POST', path: '/b', owner: 'y' },
    ] }));
    expect(loadRouteOwnership(f, jest.fn()).map((r) => r.path)).toEqual(['/a']);
  });

  it.each([['arquivo ausente', '/nao/existe.json'], ['JSON quebrado', write('{')], ['sem routes', write('{}')]])(
    '%s → [] (no-op) e avisa, nunca derruba o boot',
    (_n, f) => {
      const warn = jest.fn();
      expect(loadRouteOwnership(f, warn)).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
    },
  );

  it('o ownership.json REAL do repo carrega com > 0 rotas; só as 11 do piloto (parallelRunPiloto.test) estão extraídas, para patient-service', () => {
    const rotas = loadRouteOwnership(undefined, jest.fn());
    expect(rotas.length).toBeGreaterThan(400);
    const extraidas = rotas.filter((r) => r.servedBy && r.servedBy !== 'monolith');
    expect(extraidas).toHaveLength(11);
    expect(extraidas.every((r) => r.servedBy === 'patient-service')).toBe(true);
  });
});

describe('findUnownedRoutes — rota registrada no Express sem entrada no ownership.json', () => {
  it('path escapado como regex do Express (/\\.well-known) casa com a entrada sem escape', () => {
    const routes = [{ method: 'GET', path: '/.well-known/permissions', owner: 'permission' }] as never;
    expect(findUnownedRoutes([{ method: 'GET', path: '/\\.well-known/permissions' }], routes)).toEqual([]);
  });

  it('lista só as que faltam (método + path), e rota com owner null + pendência conta como tendo entrada', () => {
    const registered = [
      { method: 'GET', path: '/api/admin/patients/:id' },
      { method: 'GET', path: '/api/pending' },
      { method: 'POST', path: '/api/nova-sem-dono' },
      { method: 'POST', path: '/api/admin/patients/:id' },
    ];
    expect(findUnownedRoutes(registered, MONOLITH)).toEqual(['POST /api/nova-sem-dono', 'POST /api/admin/patients/:id']);
  });

  it('barra final e caixa não criam falso positivo', () => {
    expect(findUnownedRoutes([{ method: 'get', path: '/api/pending/' }], MONOLITH)).toEqual([]);
  });
});
