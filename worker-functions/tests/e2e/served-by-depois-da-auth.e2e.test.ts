/**
 * D948 — `servedBy` DEPOIS da auth e das células, pela borda HTTP, SEM dublê do candidato.
 *
 * O candidato é um servidor HTTP local de verdade (porta efêmera). O router é o REAL `createAdminTherapeuticProjectsRoutes`
 * (a cadeia `staffOnly` → `perm.require(célula)` → trilha → handler declarada no arquivo de produção); só as três
 * dependências de identidade são stubs com o mesmo contrato (401 sem token, 403 sem staff, 403 sem célula) e a trilha é
 * neutra (sem banco). O `routeOwnership` global é o real, montado ANTES, como em `src/index.ts`.
 * Prova: sem Authorization → 401 do monólito; sem staff/célula → 403 do monólito; staff+célula → corpo do candidato;
 * em todos os casos negados o candidato recebe 0 chamadas. Rota sem servedBy e `parallelRun` seguem como antes.
 */
import express, { type RequestHandler } from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { routeOwnership, type OwnershipRoute } from '../../src/shared/http/routeOwnership';
import type { ParallelRunLogEntry } from '../../src/shared/http/parallelRun';

jest.mock('@shared/audit/resourceAccessLog', () => ({ logResourceAccess: () => (_q: unknown, _s: unknown, next: () => void) => next() }));
// eslint-disable-next-line import/first
import { createAdminTherapeuticProjectsRoutes } from '../../src/modules/case/interfaces/routes/adminTherapeuticProjectsRoutes';

const LISTA = '/api/admin/patients/:id/therapeutic-projects';
const CANDIDATE_BODY = { origem: 'candidato', itens: [9] };
const MONOLITO_BODY = { origem: 'monolito' };

// Mesma forma do contrato real: quem não tem token = 401; não-staff = 403; sem a célula = 403.
const bearer: RequestHandler = (req, _res, next) => {
  const t = req.header('authorization')?.replace('Bearer ', '');
  if (t === 'staff-com-celula' || t === 'staff-sem-celula') req.user = { uid: `uid-${t}`, country: 'AR', roles: ['admin'], accountType: 'staff', permissionCells: t === 'staff-com-celula' ? ['patient_therapeutic_project:read'] : [] } as never;
  else if (t === 'worker') req.user = { uid: 'uid-worker', accountType: 'worker' };
  next();
};
const authStub = {
  requireStaff: (): RequestHandler => (req, res, next) => {
    if (!req.header('authorization')) { res.status(401).json({ error: 'sem token' }); return; }
    if (req.user?.accountType !== 'staff') { res.status(403).json({ error: 'staff' }); return; }
    next();
  },
};
const permStub = {
  family: () => ({
    require: (resource: string, action: string): RequestHandler => (req, res, next) =>
      ((req.user as { permissionCells?: string[] } | undefined)?.permissionCells ?? []).includes(`${resource}:${action}`) ? next() : void res.status(403).json({ error: 'celula' }),
  }),
};

describe('servedBy depois da auth — borda HTTP com candidato local real', () => {
  let candidate: http.Server;
  let candidateCalls: Array<{ url: string; actor?: string; cookie?: string }>;
  let app: express.Express;
  let logs: ParallelRunLogEntry[];

  const montar = (routes: OwnershipRoute[]): express.Express => {
    const a = express();
    const upstreamUrl = (s: string): string | undefined => (s === 'patient-service' || s === 'candidato-teste' ? `http://127.0.0.1:${(candidate.address() as AddressInfo).port}` : undefined);
    const idTokenHeaders = async (): Promise<Record<string, string>> => ({ Authorization: 'Bearer id-token-de-teste' });
    a.use(routeOwnership({ routes, upstreamUrl, idTokenHeaders, parallelLog: (e) => logs.push(e) }));
    a.use(express.json());
    a.use(bearer);
    const router = createAdminTherapeuticProjectsRoutes(
      { list: (_req: unknown, res: express.Response) => res.json(MONOLITO_BODY) } as never,
      authStub as never, permStub as never, {} as never, { routes, upstreamUrl, idTokenHeaders },
    );
    a.use('/api/admin', router);
    return a;
  };

  beforeAll(async () => {
    candidate = http.createServer((req, res) => {
      candidateCalls.push({ url: req.url ?? '', actor: req.headers['x-actor-uid'] as string | undefined, cookie: req.headers.cookie });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(CANDIDATE_BODY));
    });
    await new Promise<void>((ok) => candidate.listen(0, '127.0.0.1', ok));
  });
  afterAll(async () => { await new Promise<void>((ok) => candidate.close(() => ok())); });
  beforeEach(() => { candidateCalls = []; logs = []; });

  describe('rota com servedBy', () => {
    beforeEach(() => { app = montar([{ method: 'GET', path: LISTA, owner: 'patient', servedBy: 'patient-service' }]); });

    it('SEM Authorization → 401 do monólito e o candidato NÃO é chamado', async () => {
      const res = await request(app).get('/api/admin/patients/p-1/therapeutic-projects');
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'sem token' });
      expect(candidateCalls).toHaveLength(0);
    });

    it('usuário não-staff → 403 do monólito e o candidato NÃO é chamado', async () => {
      const res = await request(app).get('/api/admin/patients/p-1/therapeutic-projects').set('Authorization', 'Bearer worker');
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: 'staff' });
      expect(candidateCalls).toHaveLength(0);
    });

    it('staff SEM a célula → 403 do monólito e o candidato NÃO é chamado', async () => {
      const res = await request(app).get('/api/admin/patients/p-1/therapeutic-projects').set('Authorization', 'Bearer staff-sem-celula');
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: 'celula' });
      expect(candidateCalls).toHaveLength(0);
    });

    it('staff COM a célula → 200 vindo do candidato (1 chamada, com o ator do req.user e sem cookie)', async () => {
      const res = await request(app).get('/api/admin/patients/p-1/therapeutic-projects?x=1').set({ Authorization: 'Bearer staff-com-celula', Cookie: 'sessao=segredo' });
      expect(res.status).toBe(200);
      expect(res.body).toEqual(CANDIDATE_BODY);
      expect(candidateCalls).toEqual([{ url: '/api/admin/patients/p-1/therapeutic-projects?x=1', actor: 'uid-staff-com-celula', cookie: undefined }]);
    });
  });

  it('rota SEM servedBy: o monólito responde para quem tem a célula e o candidato nunca é chamado', async () => {
    app = montar([{ method: 'GET', path: LISTA, owner: 'patient' }]);
    const res = await request(app).get('/api/admin/patients/p-1/therapeutic-projects').set('Authorization', 'Bearer staff-com-celula');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(MONOLITO_BODY);
    expect(candidateCalls).toHaveLength(0);
  });

  it('parallelRun inalterado: o monólito responde e o candidato recebe a chamada sombra (só com Authorization)', async () => {
    app = montar([{ method: 'GET', path: LISTA, owner: 'patient', parallelRun: 'candidato-teste' }]);
    const anon = await request(app).get('/api/admin/patients/p-1/therapeutic-projects');
    expect(anon.status).toBe(401);
    const res = await request(app).get('/api/admin/patients/p-1/therapeutic-projects').set('Authorization', 'Bearer staff-com-celula');
    expect(res.body).toEqual(MONOLITO_BODY);
    for (let i = 0; i < 50 && logs.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: 'parallel_run_comparado', route: LISTA, candidate: 'candidato-teste', status_a: 200, status_b: 200 });
    expect(candidateCalls).toHaveLength(1);
  });
});
