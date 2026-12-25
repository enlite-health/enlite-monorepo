/**
 * PayrollPeriodController (spec 126 F8/T805) — fechar o período (`payroll_period:close`) e reabrir em duas etapas, pedir e aprovar (`payroll_period:reopen`).
 * Router de VERDADE com o `PermissionMiddleware` REAL enforçado, caso de uso real e um attendance falso (regra "outro uid aprova") só na borda. Prova: células
 * LITERAIS que o scanner do catálogo vê; sem token 401; sem célula 403 (uma célula não serve à outra); mesmo uid nas duas etapas 409; 409 PERIOD_HAS_PENDING
 * repassado com SÓ ids e contagens; uid do token (nunca do corpo); país do escopo; log sem PII.
 */
import express from 'express';
import request from 'supertest';
import { scanExpressRouter, cellKey, undeclaredRoutes } from '@modules/identity/permissions';
import { PermissionMiddleware } from '@modules/identity/interfaces/middleware/PermissionMiddleware';
import { authDouble } from '@modules/identity/interfaces/middleware/__tests__/permissionFamilyDoubles';
import type { AuthMiddleware } from '@modules/identity';
import { logger } from '@shared/logging';
import { PayrollPeriodController } from '../PayrollPeriodController';
import { createAdminPayrollPeriodRoutes } from '../../routes/adminPayrollPeriodRoutes';
import { PayrollPeriodUseCase } from '../../../application/PayrollPeriodUseCase';
import { PresenceUnavailableError } from '../../../application/ports/PresenceReaderPort';
import { PayrollPendingError, PresenceTimeUpstreamError, type PayrollPeriodGateway } from '../../../application/ports/PresenceTimePorts';

jest.mock('@shared/logging', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  loggingAls: { getStore: () => undefined },
  reportError: jest.fn(),
  toSafeError: (e: unknown) => e,
}));

jest.setTimeout(20_000);

const CLOSE = 'payroll_period:close';
const REOPEN = 'payroll_period:reopen';
const PEDE = 'coord-a';
const APROVA = 'coord-b';
const OCC = 'a1b2c3d4-0000-4000-8000-000000000001';
const body = { country: 'AR', period: '2026-11-01' };
const URL_CLOSE = '/api/admin/presence-time/period/close';
const URL_REQ = '/api/admin/presence-time/period/reopen/request';
const URL_APP = '/api/admin/presence-time/period/reopen/approve';

/** Attendance falso com a regra real: quem aprova a reabertura tem de ser OUTRO uid (409 REOPEN_SAME_ACTOR). */
function fakeAttendance(over: Partial<PayrollPeriodGateway> = {}): PayrollPeriodGateway {
  let requester = '';
  return {
    closePeriod: jest.fn().mockResolvedValue({ country: 'AR', period: '2026-11-01', state: 'CLOSED', lines: 3 }),
    requestReopen: jest.fn().mockImplementation(async (i: { actorUid: string }) => { requester = i.actorUid; return { country: 'AR', period: '2026-11-01', state: 'REOPENING' }; }),
    approveReopen: jest.fn().mockImplementation(async (i: { actorUid: string }) => {
      if (i.actorUid === requester) throw new PresenceTimeUpstreamError(409, 'REOPEN_SAME_ACTOR');
      return { country: 'AR', period: '2026-11-01', state: 'OPEN' };
    }),
    periodState: jest.fn().mockResolvedValue({
      country: 'AR', period: '2026-11-01', state: 'REOPENING', closedAt: '2026-12-01T10:00:00.000Z', lineCount: 128, reopenRequestedByUid: PEDE, reopenRequestedAt: '2026-12-02T10:00:00.000Z',
    }),
    ...over,
  };
}

function harness(opts: { cells: string[]; uid?: string; countries?: string[]; gateway?: PayrollPeriodGateway; auth?: AuthMiddleware }) {
  const uid = opts.uid ?? PEDE;
  const gateway = opts.gateway ?? fakeAttendance();
  const staff = { staffNames: jest.fn().mockImplementation(async (uids: string[]) => new Map(uids.filter((u) => u === PEDE).map((u) => [u, 'Mengano Ejemplo']))) };
  const useCase = new PayrollPeriodUseCase(gateway, async () => opts.countries ?? ['AR'], staff);
  const permissions = new PermissionMiddleware({
    client: {
      resolve: jest.fn().mockResolvedValue({
        uid, tenantId: 't', status: 'ACTIVE', permissions: opts.cells, countries: ['AR'], groups: [{ id: 'g0', name: 'Coordinación' }], canSimulate: false, simulation: null,
      }),
      can: jest.fn(), isFeatureAvailable: jest.fn(), featureConfig: jest.fn(), invalidate: jest.fn(),
    },
    audit: { record: jest.fn() },
    env: { PERMISSION_ENGINE_ENABLED: 'true', PERMISSION_ENFORCED_ROUTES: 'admin.patients' },
  });
  const router = createAdminPayrollPeriodRoutes(new PayrollPeriodController(useCase), opts.auth ?? authDouble(), permissions);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.authContext = { principal: { id: uid, roles: ['admin'] } } as never; next(); });
  app.use('/api/admin', router);
  return { app, router, gateway, staff };
}

describe('PayrollPeriodController — as células declaradas', () => {
  it('as 4 rotas declaram payroll_period:close / payroll_period:reopen LITERAIS no array, e o scanner do catálogo as vê (nunca em closure)', () => {
    const { router } = harness({ cells: [CLOSE] });
    const rotas = scanExpressRouter(router);
    expect(undeclaredRoutes(rotas, () => true)).toEqual([]);
    expect(rotas.map((r) => `${r.method} ${r.path} ${(r.cells ?? []).map((c) => cellKey(c.resource, c.action)).join(' + ')}`)).toEqual([
      `POST /presence-time/period/close ${CLOSE}`,
      `POST /presence-time/period/reopen/request ${REOPEN}`,
      `POST /presence-time/period/reopen/approve ${REOPEN}`,
      `GET /presence-time/period/state ${CLOSE}`,
    ]);
  });
});

describe('PayrollPeriodController — sem token e sem célula', () => {
  it('sem token → 401 nas 3 rotas e o attendance nunca é chamado', async () => {
    const semToken = { requireStaff: () => (_q: unknown, res: express.Response) => { res.status(401).json({ success: false }); } } as unknown as AuthMiddleware;
    const { app, gateway } = harness({ cells: [CLOSE, REOPEN], auth: semToken });
    await request(app).post(URL_CLOSE).send(body).expect(401);
    await request(app).post(URL_REQ).send(body).expect(401);
    await request(app).post(URL_APP).send(body).expect(401);
    expect(gateway.closePeriod).not.toHaveBeenCalled();
    expect(gateway.requestReopen).not.toHaveBeenCalled();
  });

  it('sem nenhuma célula → 403 nas 3 rotas e o attendance nunca é chamado', async () => {
    const { app, gateway } = harness({ cells: [] });
    await request(app).post(URL_CLOSE).send(body).expect(403);
    await request(app).post(URL_REQ).send(body).expect(403);
    await request(app).post(URL_APP).send(body).expect(403);
    expect(gateway.closePeriod).not.toHaveBeenCalled();
    expect(gateway.requestReopen).not.toHaveBeenCalled();
    expect(gateway.approveReopen).not.toHaveBeenCalled();
  });

  it('só close não reabre; só reopen não fecha (nenhuma serve à outra)', async () => {
    const soClose = harness({ cells: [CLOSE] });
    await request(soClose.app).post(URL_CLOSE).send(body).expect(200);
    await request(soClose.app).post(URL_REQ).send(body).expect(403);
    await request(soClose.app).post(URL_APP).send(body).expect(403);
    const soReopen = harness({ cells: [REOPEN] });
    await request(soReopen.app).post(URL_CLOSE).send(body).expect(403);
    await request(soReopen.app).post(URL_REQ).send(body).expect(200);
    expect(soReopen.gateway.closePeriod).not.toHaveBeenCalled();
  });
});

describe('PayrollPeriodController — fechar', () => {
  it('controle positivo: com a célula, 200, e o uid enviado é o do TOKEN (nunca o do corpo)', async () => {
    const { app, gateway } = harness({ cells: [CLOSE] });
    const res = await request(app).post(URL_CLOSE).send(body).expect(200);
    expect(res.body).toEqual({ success: true, data: { country: 'AR', period: '2026-11-01', state: 'CLOSED', lines: 3 } });
    expect(gateway.closePeriod).toHaveBeenCalledWith({ country: 'AR', period: '2026-11-01', actorUid: PEDE });
  });

  it('corpo com actor_uid, período que não é dia 1 ou país fora do escopo do ator → recusado sem chamar o attendance', async () => {
    const { app, gateway } = harness({ cells: [CLOSE] });
    await request(app).post(URL_CLOSE).send({ ...body, actor_uid: 'outro' }).expect(400);
    await request(app).post(URL_CLOSE).send({ ...body, period: '2026-11-15' }).expect(400);
    await request(app).post(URL_CLOSE).send({ country: 'BR', period: '2026-11-01' }).expect(403);
    expect(gateway.closePeriod).not.toHaveBeenCalled();
  });

  it('409 PERIOD_HAS_PENDING do attendance chega à tela com SÓ os ids e as contagens por espécie', async () => {
    const gateway = fakeAttendance({
      closePeriod: jest.fn().mockRejectedValue(new PayrollPendingError({ PLACE_PENDING: 1, OCCURRENCE_OPEN: 2 }, { PLACE_PENDING: [OCC], OCCURRENCE_OPEN: [OCC, OCC] })),
    });
    const res = await request(harness({ cells: [CLOSE], gateway }).app).post(URL_CLOSE).send(body).expect(409);
    expect(res.body).toEqual({
      success: false, code: 'PERIOD_HAS_PENDING', counts: { PLACE_PENDING: 1, OCCURRENCE_OPEN: 2 }, ids: { PLACE_PENDING: [OCC], OCCURRENCE_OPEN: [OCC, OCC] },
    });
  });

  it.each([['PERIOD_NOT_OPEN'], ['PERIOD_CLOSED']])('409 %s do attendance sai com o código e nada mais', async (code) => {
    const gateway = fakeAttendance({ closePeriod: jest.fn().mockRejectedValue(new PresenceTimeUpstreamError(409, code)) });
    const res = await request(harness({ cells: [CLOSE], gateway }).app).post(URL_CLOSE).send(body).expect(409);
    expect(res.body).toEqual({ success: false, code });
  });

  it('attendance fora do ar → 503 UPSTREAM_UNAVAILABLE', async () => {
    const gateway = fakeAttendance({ closePeriod: jest.fn().mockRejectedValue(new PresenceUnavailableError('rede')) });
    const res = await request(harness({ cells: [CLOSE], gateway }).app).post(URL_CLOSE).send(body).expect(503);
    expect(res.body).toEqual({ success: false, code: 'UPSTREAM_UNAVAILABLE' });
  });
});

describe('PayrollPeriodController — reabrir em duas etapas', () => {
  it('2 uids diferentes: pedir (REOPENING) e aprovar (OPEN) → 200; o uid de cada etapa é o do token', async () => {
    const gateway = fakeAttendance();
    const a = harness({ cells: [REOPEN], uid: PEDE, gateway });
    const b = harness({ cells: [REOPEN], uid: APROVA, gateway });
    expect((await request(a.app).post(URL_REQ).send(body).expect(200)).body.data.state).toBe('REOPENING');
    expect((await request(b.app).post(URL_APP).send(body).expect(200)).body.data.state).toBe('OPEN');
    expect(gateway.requestReopen).toHaveBeenCalledWith({ country: 'AR', period: '2026-11-01', actorUid: PEDE });
    expect(gateway.approveReopen).toHaveBeenCalledWith({ country: 'AR', period: '2026-11-01', actorUid: APROVA });
  });

  it('o MESMO uid nas duas etapas → 409 REOPEN_SAME_ACTOR (a regra de duas pessoas chega à tela)', async () => {
    const gateway = fakeAttendance();
    const a = harness({ cells: [REOPEN], uid: PEDE, gateway });
    await request(a.app).post(URL_REQ).send(body).expect(200);
    const res = await request(a.app).post(URL_APP).send(body).expect(409);
    expect(res.body).toEqual({ success: false, code: 'REOPEN_SAME_ACTOR' });
  });

  it.each([['PERIOD_NOT_CLOSED', URL_REQ, 'requestReopen'], ['REOPEN_NOT_REQUESTED', URL_APP, 'approveReopen']] as const)('409 %s do attendance sai com o código', async (code, url, method) => {
    const gateway = fakeAttendance({ [method]: jest.fn().mockRejectedValue(new PresenceTimeUpstreamError(409, code)) });
    const res = await request(harness({ cells: [REOPEN], gateway }).app).post(url).send(body).expect(409);
    expect(res.body).toEqual({ success: false, code });
  });
});

describe('PayrollPeriodController — log sem PII', () => {
  it('o log leva só códigos e contagens: nem uid, nem ids, nem período', async () => {
    const gateway = fakeAttendance({ closePeriod: jest.fn().mockRejectedValue(new PayrollPendingError({ OCCURRENCE_OPEN: 1 }, { OCCURRENCE_OPEN: [OCC] })) });
    await request(harness({ cells: [CLOSE], gateway }).app).post(URL_CLOSE).send(body).expect(409);
    const logged = JSON.stringify([(logger.info as jest.Mock).mock.calls, (logger.warn as jest.Mock).mock.calls]);
    expect(logged).not.toContain(PEDE);
    expect(logged).not.toContain(OCC);
  });
});

describe('PayrollPeriodController — estado do período (spec 126 F10)', () => {
  const URL_STATE = '/api/admin/presence-time/period/state?country=AR&period=2026-11-01';

  it('quem pediu a reabertura lê isRequester=true e o próprio nome; o uid de quem pediu NUNCA sai', async () => {
    const { app, gateway } = harness({ cells: [CLOSE], uid: PEDE });
    const res = await request(app).get(URL_STATE).expect(200);
    expect(gateway.periodState).toHaveBeenCalledWith({ country: 'AR', period: '2026-11-01' });
    expect(res.body).toEqual({ success: true, data: {
      country: 'AR', period: '2026-11-01', state: 'REOPENING', closedAt: '2026-12-01T10:00:00.000Z', lineCount: 128,
      reopenRequestedAt: '2026-12-02T10:00:00.000Z', reopenRequestedByName: 'Mengano Ejemplo', isRequester: true,
    } });
    expect(JSON.stringify(res.body)).not.toContain(PEDE);
  });

  it('outra pessoa lê isRequester=false; sem pedido de reabertura não consulta nome', async () => {
    const outra = harness({ cells: [CLOSE], uid: APROVA });
    expect((await request(outra.app).get(URL_STATE).expect(200)).body.data.isRequester).toBe(false);
    const fechado = harness({ cells: [CLOSE], gateway: fakeAttendance({ periodState: jest.fn().mockResolvedValue({ country: 'AR', period: '2026-11-01', state: 'CLOSED', closedAt: null, lineCount: 3, reopenRequestedByUid: null, reopenRequestedAt: null }) }) });
    const res = await request(fechado.app).get(URL_STATE).expect(200);
    expect(res.body.data).toMatchObject({ state: 'CLOSED', lineCount: 3, reopenRequestedByName: null, isRequester: false });
    expect(fechado.staff.staffNames).not.toHaveBeenCalled();
  });

  it('sem a célula de fechar → 403; query fora da forma → 400; país fora do escopo → 403; nada chega ao attendance', async () => {
    const semCel = harness({ cells: [REOPEN] });
    await request(semCel.app).get(URL_STATE).expect(403);
    const { app, gateway } = harness({ cells: [CLOSE] });
    await request(app).get('/api/admin/presence-time/period/state?country=AR&period=2026-11-15').expect(400);
    await request(app).get('/api/admin/presence-time/period/state?country=BR&period=2026-11-01').expect(403);
    expect(gateway.periodState).not.toHaveBeenCalled();
    expect(semCel.gateway.periodState).not.toHaveBeenCalled();
  });
});
