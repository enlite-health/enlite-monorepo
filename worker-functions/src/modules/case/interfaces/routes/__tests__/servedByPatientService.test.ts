/**
 * Card #42a (D948, S42.dev.6) — as 11 rotas de catálogo do piloto saem do `ownership.json` REAL como `servedBy: patient-service`,
 * e os 2 routers que as declaram (adminPatientsRoutes, adminTherapeuticProjectsRoutes) as entregam ao serviço pelo gate
 * `withServedByGate` — DEPOIS de `staffOnly`/`perm.require` — em vez de chamar o handler do monólito.
 *
 * Routers REAIS (fábricas de produção, dublês só nos controllers e na auth), gate com a config de produção (ownership.json + env
 * `ROUTE_UPSTREAM_PATIENT_SERVICE`); só o `fetch` e o token Google são trocados. Controle: `PATCH /patient-chat-roles/:code` NÃO
 * foi extraída e continua no monólito.
 */
import express from 'express';
import request from 'supertest';
import { authDouble, permissionsDouble } from '@modules/identity/interfaces/middleware/__tests__/permissionFamilyDoubles';
import { createAdminPatientsRoutes } from '../adminPatientsRoutes';
import { createAdminTherapeuticProjectsRoutes } from '../adminTherapeuticProjectsRoutes';
import { loadRouteOwnership } from '@shared/http/routeOwnership';
import type { AdminPatientChatRolesController } from '../../controllers/AdminPatientChatRolesController';
import type { AdminTherapeuticProjectsController } from '../../controllers/AdminTherapeuticProjectsController';
import type { AdminServiceShiftTemplatesController } from '../../controllers/AdminServiceShiftTemplatesController';

jest.mock('@shared/logging', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  loggingAls: { getStore: () => undefined },
}));
jest.mock('@modules/identity/interfaces/middleware/countryScopeGuard', () => ({
  requireCountryScope: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('@shared/audit/resourceAccessLog', () => ({
  logResourceAccess: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
jest.mock('google-auth-library', () => ({
  ...jest.requireActual('google-auth-library'),
  GoogleAuth: class {
    getIdTokenClient = async () => ({ getRequestHeaders: async () => new Headers({ authorization: 'Bearer id-token-do-teste' }) });
  },
}));

const SERVICO = 'patient-service';
const UPSTREAM = 'http://patient-service.test';
const CHAT_ROLES = '/api/admin/patient-chat-roles';
const MOTIVOS = '/api/admin/therapeutic-catalogs/service-exit-reasons';
const GUARDIAS = '/api/admin/therapeutic-catalogs/service-shift-templates';
const ID = '3f2b8c1e-9d4a-4e6f-8a1b-2c3d4e5f6a7b';

/** As 11 rotas: [método, path do ownership.json, path concreto da chamada]. */
const ONZE: ReadonlyArray<readonly [string, string, string]> = [
  ['GET', MOTIVOS, MOTIVOS],
  ['GET', `${MOTIVOS}/options`, `${MOTIVOS}/options`],
  ['GET', GUARDIAS, GUARDIAS],
  ['GET', `${GUARDIAS}/options`, `${GUARDIAS}/options`],
  ['GET', CHAT_ROLES, CHAT_ROLES],
  ['POST', CHAT_ROLES, CHAT_ROLES],
  ['DELETE', `${CHAT_ROLES}/:code`, `${CHAT_ROLES}/CRC_X`],
  ['POST', MOTIVOS, MOTIVOS],
  ['PATCH', `${MOTIVOS}/:itemId`, `${MOTIVOS}/${ID}`],
  ['POST', GUARDIAS, GUARDIAS],
  ['PATCH', `${GUARDIAS}/:itemId`, `${GUARDIAS}/${ID}`],
];

const monolito = (nome: string) => (_req: express.Request, res: express.Response) => res.json({ servidoPor: 'monolito', m: nome });

/** Todo método que o router chama responde "monolito": se a resposta vier assim, o gate NÃO desviou. */
function controllerDuble<T>(metodos: string[]): T {
  return Object.fromEntries(metodos.map((m) => [m, monolito(m)])) as unknown as T;
}

function montar(): express.Express {
  const therapeutic = createAdminTherapeuticProjectsRoutes(
    controllerDuble<AdminTherapeuticProjectsController>(['listCatalog', 'createCatalogItem', 'updateCatalogItem', 'listServiceExitReasonOptions']),
    authDouble(),
    permissionsDouble(),
    controllerDuble<AdminServiceShiftTemplatesController>(['listShiftTemplates', 'createShiftTemplate', 'updateShiftTemplate', 'listShiftTemplateOptions']),
  );
  const nada = {} as never;
  const patients = createAdminPatientsRoutes(
    nada, authDouble(), permissionsDouble(), nada,
    controllerDuble<AdminPatientChatRolesController>(['list', 'create', 'update', 'delete']),
    nada, nada, nada, nada, nada, nada,
    nada, nada, nada, nada, nada, nada, nada,
  );
  const app = express();
  app.use(express.json());
  app.use('/api/admin', patients);
  app.use('/api/admin', therapeutic);
  return app;
}

describe('piloto D944 — 11 rotas servedBy=patient-service no ownership.json real + gate D948 nos 2 routers', () => {
  const envAntes = process.env.ROUTE_UPSTREAM_PATIENT_SERVICE;
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env.ROUTE_UPSTREAM_PATIENT_SERVICE = UPSTREAM;
    fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(
      async () => new Response(JSON.stringify({ servidoPor: SERVICO }), { status: 200, headers: { 'content-type': 'application/json' } }),
    );
  });
  afterEach(() => {
    fetchSpy.mockRestore();
    if (envAntes === undefined) delete process.env.ROUTE_UPSTREAM_PATIENT_SERVICE; else process.env.ROUTE_UPSTREAM_PATIENT_SERVICE = envAntes;
  });

  it.each(ONZE)('%s %s resolve para servedBy=patient-service no ownership.json real', (metodo, path) => {
    const rota = loadRouteOwnership(undefined, jest.fn()).find((r) => r.method === metodo && r.path === path);
    expect(rota?.servedBy).toBe(SERVICO);
    expect(rota?.parallelRun).toBeUndefined();
  });

  it.each(ONZE)('%s %s: o router real entrega ao serviço (com o path real e o ID token) e o handler do monólito não roda', async (metodo, _path, concreto) => {
    const res = await request(montar())[metodo.toLowerCase() as 'get' | 'post' | 'patch' | 'delete'](concreto).set('Authorization', 'Bearer token-do-usuario').send(metodo === 'GET' || metodo === 'DELETE' ? undefined : { label: 'x' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ servidoPor: SERVICO });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${UPSTREAM}${concreto}`);
    expect(init.method).toBe(metodo);
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer id-token-do-teste');
  });

  it('controle: PATCH /patient-chat-roles/:code não foi extraída — o handler do monólito responde e o serviço não é chamado', async () => {
    const res = await request(montar()).patch(`${CHAT_ROLES}/CRC_X`).set('Authorization', 'Bearer token-do-usuario').send({ labelEs: 'x' });
    expect(res.body).toEqual({ servidoPor: 'monolito', m: 'update' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
