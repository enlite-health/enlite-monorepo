/**
 * PresenceTimeController (spec 126 F5) — o ajuste de hora da coordenação: lançar (`presence_time:request`), ver pendentes e decidir (`presence_time:decide`).
 * Roda o router de VERDADE com o `PermissionMiddleware` REAL em modo enforçado, o caso de uso real e um attendance falso (com a regra "outro uid decide")
 * só na borda. Prova: as células LITERAIS que o scanner do catálogo enxerga; sem token 401; sem célula 403; só `request` não aprova; só `decide` não lança;
 * aprovador = solicitante 409; controle positivo 200; uid do ator (nunca do corpo); país do escopo; log sem PII.
 */
import express from 'express';
import request from 'supertest';
import { scanExpressRouter, cellKey, undeclaredRoutes } from '@modules/identity/permissions';
import { PermissionMiddleware } from '@modules/identity/interfaces/middleware/PermissionMiddleware';
import { authDouble } from '@modules/identity/interfaces/middleware/__tests__/permissionFamilyDoubles';
import type { AuthMiddleware } from '@modules/identity';
import { logger } from '@shared/logging';
import { PresenceTimeController } from '../PresenceTimeController';
import { createAdminPresenceTimeRoutes } from '../../routes/adminPresenceTimeRoutes';
import { PresenceTimeUseCase } from '../../../application/PresenceTimeUseCase';
import { ListWorkerShiftsUseCase } from '../../../application/ListWorkerShiftsUseCase';
import { PresenceUnavailableError } from '../../../application/ports/PresenceReaderPort';
import { PresenceTimeUpstreamError, type PendingAdjustment, type PresenceTimeGateway, type TimeMirror } from '../../../application/ports/PresenceTimePorts';

jest.mock('@shared/logging', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  loggingAls: { getStore: () => undefined },
  reportError: jest.fn(),
  toSafeError: (e: unknown) => e,
}));

jest.setTimeout(20_000);

const REQUEST = 'presence_time:request';
const DECIDE = 'presence_time:decide';
const SOLICITANTE = 'coord-a';
const APROVADOR = 'coord-b';
const ADJ = '5b0f1f0e-3a1c-4f55-9a43-0d2d4a3a9c11';
const NOTE = 'texto-curto-de-teste-neutro';
const body = {
  adjustment_id: ADJ, occurrence_id: 'a1b2c3d4-0000-4000-8000-000000000001', slot_id: 'a1b2c3d4-0000-4000-8000-000000000003', on_date: '2026-11-25',
  worker_id: 'a1b2c3d4-0000-4000-8000-000000000002', country: 'AR', adjusted_from: '2026-11-25T08:00:00-03:00', adjusted_to: '2026-11-25T12:00:00-03:00',
  reason_code: 'OTHER', note: NOTE,
};
const pendingItem = (): PendingAdjustment => ({
  adjustmentId: ADJ, occurrenceId: body.occurrence_id, workerId: body.worker_id, country: 'AR', onDate: body.on_date, adjustedFrom: '2026-11-25T11:00:00.000Z',
  adjustedTo: '2026-11-25T15:00:00.000Z', reasonCode: 'OTHER', note: NOTE, requestedByUid: SOLICITANTE, receivedAt: '2026-11-25T16:00:00.000Z',
});

const MIRROR: TimeMirror = {
  occurrenceId: 'a1b2c3d4-0000-4000-8000-000000000001', asOf: '2026-11-25T16:00:00.000Z', countedSeconds: 14400, incomplete: 'NONE',
  lines: [{ type: 'MEASURED', from: '2026-11-25T11:00:00.000Z', to: '2026-11-25T15:00:00.000Z', state: 'COUNTED', counts: true }],
};

/** Attendance falso com a regra real: o ajuste nasce PENDING e quem decide tem de ser OUTRO uid (422 ADJUSTMENT_SAME_ACTOR). */
function fakeAttendance(over: Partial<PresenceTimeGateway> = {}): PresenceTimeGateway & { requests: unknown[]; decisions: unknown[] } {
  const requests: unknown[] = [];
  const decisions: unknown[] = [];
  let requester = '';
  return {
    requests, decisions,
    pending: jest.fn().mockResolvedValue([pendingItem()]),
    mirror: jest.fn().mockResolvedValue(MIRROR),
    request: jest.fn().mockImplementation(async (i: { requestedByUid: string; adjustmentId: string }) => { requests.push(i); requester = i.requestedByUid; return { adjustmentId: i.adjustmentId, state: 'PENDING' }; }),
    decide: jest.fn().mockImplementation(async (i: { decidedByUid: string; adjustmentId: string; state: 'APPROVED' | 'REFUSED' }) => {
      if (i.decidedByUid === requester) throw new PresenceTimeUpstreamError(422, 'ADJUSTMENT_SAME_ACTOR');
      decisions.push(i);
      return { adjustmentId: i.adjustmentId, state: i.state };
    }),
    ...over,
  };
}

const SHIFT = { occurrenceId: 'a1b2c3d4-0000-4000-8000-000000000001', slotId: 'a1b2c3d4-0000-4000-8000-000000000003', patientId: 'p1', country: 'AR', startTime: '08:00', endTime: '16:00' };

function harness(opts: { cells: string[]; uid?: string; countries?: string[]; gateway?: PresenceTimeGateway; auth?: AuthMiddleware }) {
  const uid = opts.uid ?? SOLICITANTE;
  const gateway = opts.gateway ?? fakeAttendance();
  const useCase = new PresenceTimeUseCase(gateway, async () => opts.countries ?? ['AR'], { enrichKeyed: async () => new Map(), staffNames: async () => new Map() });
  const lister = { listForWorkerDay: jest.fn().mockResolvedValue([SHIFT]) };
  const shifts = new ListWorkerShiftsUseCase(lister, { caseNumbers: async () => new Map([['p1', 1234]]) }, async () => opts.countries ?? ['AR']);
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
  const router = createAdminPresenceTimeRoutes(new PresenceTimeController(useCase, shifts), opts.auth ?? authDouble(), permissions);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.authContext = { principal: { id: uid, roles: ['admin'] } } as never; next(); });
  app.use('/api/admin', router);
  return { app, router, lister, gateway: gateway as ReturnType<typeof fakeAttendance> };
}

const URL_REQ = '/api/admin/presence-time/adjustments';
const URL_DEC = `/api/admin/presence-time/adjustments/${ADJ}/decision`;
const URL_PEND = '/api/admin/presence-time/pending';
const URL_SHIFTS = `/api/admin/presence-time/shifts?workerId=${body.worker_id}&date=${body.on_date}&country=AR`;
const URL_MIR = `/api/admin/presence-time/mirror/${MIRROR.occurrenceId}`;

describe('PresenceTimeController — as células declaradas', () => {
  it('as 5 rotas declaram presence_time:request / presence_time:decide LITERAIS no array, e o scanner do catálogo as vê (nunca em closure)', () => {
    const { router } = harness({ cells: [REQUEST] });
    const rotas = scanExpressRouter(router);
    expect(undeclaredRoutes(rotas, () => true)).toEqual([]);
    expect(rotas.map((r) => `${r.method} ${r.path} ${(r.cells ?? []).map((c) => cellKey(c.resource, c.action)).join(' + ')}`)).toEqual([
      `GET /presence-time/pending ${DECIDE}`,
      `POST /presence-time/adjustments ${REQUEST}`,
      `POST /presence-time/adjustments/:id/decision ${DECIDE}`,
      `GET /presence-time/mirror/:occurrence ${DECIDE}`,
      `GET /presence-time/shifts ${REQUEST}`,
    ]);
  });
});

describe('PresenceTimeController — sem token e sem célula', () => {
  it('sem token → 401 nas 3 rotas e o attendance nunca é chamado', async () => {
    const semToken = { requireStaff: () => (_q: unknown, res: express.Response) => { res.status(401).json({ success: false }); } } as unknown as AuthMiddleware;
    const { app, gateway } = harness({ cells: [REQUEST, DECIDE], auth: semToken });
    await request(app).get(URL_PEND).expect(401);
    await request(app).post(URL_REQ).send(body).expect(401);
    await request(app).post(URL_DEC).send({ state: 'APPROVED' }).expect(401);
    expect(gateway.pending).not.toHaveBeenCalled();
    expect(gateway.requests).toEqual([]);
    expect(gateway.decisions).toEqual([]);
  });

  it('sem nenhuma célula → 403 nas 3 rotas, sem pendentes (com o texto) na resposta e nada chega ao attendance', async () => {
    const { app, gateway } = harness({ cells: ['patient_itinerary:update'] });
    const r = await request(app).get(URL_PEND).expect(403);
    expect(JSON.stringify(r.body)).not.toContain(NOTE);
    await request(app).post(URL_REQ).send(body).expect(403);
    await request(app).post(URL_DEC).send({ state: 'APPROVED' }).expect(403);
    expect(gateway.pending).not.toHaveBeenCalled();
    expect(gateway.request).not.toHaveBeenCalled();
    expect(gateway.decide).not.toHaveBeenCalled();
  });

  it('só presence_time:request NÃO aprova (nem recusa, nem vê os pendentes) → 403, mas lança → 200', async () => {
    const { app, gateway } = harness({ cells: [REQUEST] });
    await request(app).post(URL_DEC).send({ state: 'APPROVED' }).expect(403);
    await request(app).post(URL_DEC).send({ state: 'REFUSED' }).expect(403);
    await request(app).get(URL_PEND).expect(403);
    expect(gateway.decide).not.toHaveBeenCalled();
    await request(app).post(URL_REQ).send(body).expect(200);
    expect(gateway.requests).toHaveLength(1);
  });

  it('só presence_time:decide NÃO lança → 403, mas vê os pendentes e decide → 200', async () => {
    const { app, gateway } = harness({ cells: [DECIDE], uid: APROVADOR });
    await request(app).post(URL_REQ).send(body).expect(403);
    expect(gateway.request).not.toHaveBeenCalled();
    const p = await request(app).get(URL_PEND).expect(200);
    expect(p.body.data.items[0]).toMatchObject({ adjustmentId: ADJ, note: NOTE, requestedByUid: SOLICITANTE });
    await request(app).post(URL_DEC).send({ state: 'REFUSED' }).expect(200);
  });
});

describe('PresenceTimeController — com as duas células', () => {
  it('aprovador = solicitante → 409 ADJUSTMENT_SAME_ACTOR e nada decidido; controle positivo: outro uid, as duas células → 200', async () => {
    const att = fakeAttendance();
    const mesmo = harness({ cells: [REQUEST, DECIDE], uid: SOLICITANTE, gateway: att });
    await request(mesmo.app).post(URL_REQ).send(body).expect(200);
    const r = await request(mesmo.app).post(URL_DEC).send({ state: 'APPROVED' }).expect(409);
    expect(r.body).toEqual({ success: false, code: 'ADJUSTMENT_SAME_ACTOR' });
    expect(att.decisions).toEqual([]);

    const outro = harness({ cells: [REQUEST, DECIDE], uid: APROVADOR, gateway: att });
    const ok = await request(outro.app).post(URL_DEC).send({ state: 'APPROVED' }).expect(200);
    expect(ok.body.data).toEqual({ adjustmentId: ADJ, state: 'APPROVED' });
    expect(att.decisions).toHaveLength(1);
  });

  it('o uid do ajuste é o do ATOR autenticado; uid no corpo (requested_by_uid / decided_by_uid) → 400 e nada chega ao attendance', async () => {
    const { app, gateway } = harness({ cells: [REQUEST, DECIDE] });
    await request(app).post(URL_REQ).send(body).expect(200);
    expect(gateway.request).toHaveBeenCalledWith(expect.objectContaining({ requestedByUid: SOLICITANTE, adjustmentId: ADJ, note: NOTE }));
    await request(app).post(URL_REQ).send({ ...body, requested_by_uid: 'outro' }).expect(400);
    await request(app).post(URL_DEC).send({ state: 'APPROVED', decided_by_uid: 'outro' }).expect(400);
    expect(gateway.request).toHaveBeenCalledTimes(1);
    expect(gateway.decide).not.toHaveBeenCalled();
  });

  it('corpo fora da forma (sem fuso, motivo fora da lista, note > 280, id que não é uuid, decisão desconhecida) → 400', async () => {
    const { app, gateway } = harness({ cells: [REQUEST, DECIDE] });
    await request(app).post(URL_REQ).send({ ...body, adjusted_from: '2026-11-25T08:00:00' }).expect(400);
    await request(app).post(URL_REQ).send({ ...body, reason_code: 'QUALQUER' }).expect(400);
    await request(app).post(URL_REQ).send({ ...body, note: 'x'.repeat(281) }).expect(400);
    await request(app).post(URL_REQ).send({ ...body, adjustment_id: 'nao-e-uuid' }).expect(400);
    await request(app).post(URL_DEC).send({ state: 'MAYBE' }).expect(400);
    await request(app).post('/api/admin/presence-time/adjustments/nao-e-uuid/decision').send({ state: 'APPROVED' }).expect(400);
    await request(app).get(`${URL_PEND}?nome=x`).expect(400);
    expect(gateway.request).not.toHaveBeenCalled();
    expect(gateway.decide).not.toHaveBeenCalled();
  });

  it('país: lançar em país fora do escopo do ator → 403 e nada gravado; ator sem país → 403; decisão manda TODOS os países efetivos, ordenados', async () => {
    const { app, gateway } = harness({ cells: [REQUEST, DECIDE], countries: ['BR', 'AR'] });
    await request(app).post(URL_REQ).send({ ...body, country: 'CL' }).expect(403);
    expect(gateway.request).not.toHaveBeenCalled();
    await request(app).post(URL_DEC).send({ state: 'APPROVED' }).expect(200);
    expect((gateway.decide as jest.Mock).mock.calls[0][0].countries).toEqual(['AR', 'BR']);
    expect((gateway.decide as jest.Mock).mock.calls[0][0].decidedByUid).toBe(SOLICITANTE);
    await request(app).get(`${URL_PEND}?country=CL`).expect(403);
    await request(harness({ cells: [REQUEST, DECIDE], countries: [] }).app).post(URL_REQ).send(body).expect(403);
  });

  it('pendentes: sem ?country usa o 1º país do escopo', async () => {
    const { app, gateway } = harness({ cells: [DECIDE], countries: ['BR', 'AR'] });
    await request(app).get(URL_PEND).expect(200);
    expect(gateway.pending).toHaveBeenCalledWith({ country: 'AR' });
  });

  it('recusas de regra do attendance (422) chegam à tela com o código; ajuste desconhecido 404; chave reusada 409; attendance fora do ar 503 sem corpo', async () => {
    const mk = (err: unknown) => harness({ cells: [REQUEST, DECIDE], gateway: fakeAttendance({ request: jest.fn().mockRejectedValue(err), decide: jest.fn().mockRejectedValue(err) }) }).app;
    const r422 = await request(mk(new PresenceTimeUpstreamError(422, 'ADJUSTMENT_OVERLAP'))).post(URL_REQ).send(body).expect(422);
    expect(r422.body).toEqual({ success: false, code: 'ADJUSTMENT_OVERLAP' });
    await request(mk(new PresenceTimeUpstreamError(404, 'UNKNOWN_OCCURRENCE'))).post(URL_REQ).send(body).expect(404);
    await request(mk(new PresenceTimeUpstreamError(409, 'ADJUSTMENT_ID_CONFLICT'))).post(URL_REQ).send(body).expect(409);
    await request(mk(new PresenceTimeUpstreamError(409, 'ADJUSTMENT_ALREADY_DECIDED'))).post(URL_DEC).send({ state: 'APPROVED' }).expect(409);
    const r503 = await request(mk(new PresenceUnavailableError('timeout'))).post(URL_REQ).send(body).expect(503);
    expect(r503.body).toEqual({ success: false, code: 'UPSTREAM_UNAVAILABLE' });
  });
});

describe('PresenceTimeController — o espelho (GET /presence-time/mirror/:occurrence)', () => {
  it('sem token → 401; sem a célula presence_time:decide → 403 (só `request` não vê o espelho); o attendance nunca é chamado', async () => {
    const semToken = { requireStaff: () => (_q: unknown, res: express.Response) => { res.status(401).json({ success: false }); } } as unknown as AuthMiddleware;
    const a = harness({ cells: [REQUEST, DECIDE], auth: semToken });
    await request(a.app).get(URL_MIR).expect(401);
    const b = harness({ cells: [REQUEST] });
    await request(b.app).get(URL_MIR).expect(403);
    const c = harness({ cells: ['patient_itinerary:update'] });
    await request(c.app).get(URL_MIR).expect(403);
    for (const h of [a, b, c]) expect(h.gateway.mirror).not.toHaveBeenCalled();
  });

  it('com presence_time:decide → 200 com o espelho, sem `note`; ator sem país → 403; occurrence que não é uuid → 400', async () => {
    const { app, gateway } = harness({ cells: [DECIDE], uid: APROVADOR });
    const r = await request(app).get(URL_MIR).expect(200);
    expect(r.body).toEqual({ success: true, data: MIRROR });
    expect(JSON.stringify(r.body)).not.toContain('note');
    expect(gateway.mirror).toHaveBeenCalledWith(MIRROR.occurrenceId);
    await request(app).get('/api/admin/presence-time/mirror/nao-e-uuid').expect(400);
    await request(harness({ cells: [DECIDE], countries: [] }).app).get(URL_MIR).expect(403);
  });

  it('ocorrência desconhecida (404 do attendance) chega com o code; attendance fora do ar → 503 sem corpo', async () => {
    const mk = (err: unknown) => harness({ cells: [DECIDE], gateway: fakeAttendance({ mirror: jest.fn().mockRejectedValue(err) }) }).app;
    const r404 = await request(mk(new PresenceTimeUpstreamError(404, 'OCCURRENCE_NOT_FOUND'))).get(URL_MIR).expect(404);
    expect(r404.body).toEqual({ success: false, code: 'OCCURRENCE_NOT_FOUND' });
    const r503 = await request(mk(new PresenceUnavailableError('timeout'))).get(URL_MIR).expect(503);
    expect(r503.body).toEqual({ success: false, code: 'UPSTREAM_UNAVAILABLE' });
  });
});

describe('PresenceTimeController — turnos do prestador no dia (GET /presence-time/shifts)', () => {
  it('sem token → 401; sem a célula presence_time:request → 403 (só `decide` não monta o ajuste); o itinerário nunca é lido', async () => {
    const semToken = { requireStaff: () => (_q: unknown, res: express.Response) => { res.status(401).json({ success: false }); } } as unknown as AuthMiddleware;
    const a = harness({ cells: [REQUEST, DECIDE], auth: semToken });
    await request(a.app).get(URL_SHIFTS).expect(401);
    const b = harness({ cells: [DECIDE] });
    await request(b.app).get(URL_SHIFTS).expect(403);
    const c = harness({ cells: ['patient_itinerary:update'] });
    await request(c.app).get(URL_SHIFTS).expect(403);
    for (const h of [a, b, c]) expect(h.lister.listForWorkerDay).not.toHaveBeenCalled();
  });

  it('com presence_time:request → 200 com ids, horário e nº do caso (nada de nome); o itinerário é lido com prestador e dia da query', async () => {
    const { app, lister } = harness({ cells: [REQUEST] });
    const r = await request(app).get(URL_SHIFTS).expect(200);
    expect(r.body).toEqual({ success: true, data: [{ occurrenceId: SHIFT.occurrenceId, slotId: SHIFT.slotId, start: '08:00', end: '16:00', caseNumber: 1234 }] });
    expect(lister.listForWorkerDay).toHaveBeenCalledWith(body.worker_id, body.on_date);
  });

  it('query fora da forma (workerId não-uuid, data torta, país minúsculo, chave extra, faltando) → 400 e nada é lido', async () => {
    const { app, lister } = harness({ cells: [REQUEST] });
    const ok = `workerId=${body.worker_id}&date=${body.on_date}&country=AR`;
    await request(app).get(`/api/admin/presence-time/shifts?${ok.replace(body.worker_id, 'nao-e-uuid')}`).expect(400);
    await request(app).get(`/api/admin/presence-time/shifts?${ok.replace(body.on_date, '25/11/2026')}`).expect(400);
    await request(app).get(`/api/admin/presence-time/shifts?${ok.replace('AR', 'ar')}`).expect(400);
    await request(app).get(`/api/admin/presence-time/shifts?${ok}&nome=x`).expect(400);
    await request(app).get(`/api/admin/presence-time/shifts?workerId=${body.worker_id}&date=${body.on_date}`).expect(400);
    expect(lister.listForWorkerDay).not.toHaveBeenCalled();
  });

  it('data com forma certa mas inexistente no calendário (2026-13-45, 2026-02-30) → 400 e nada é lido; 2028-02-29 (bissexto) passa', async () => {
    const { app, lister } = harness({ cells: [REQUEST] });
    const ok = `workerId=${body.worker_id}&date=${body.on_date}&country=AR`;
    await request(app).get(`/api/admin/presence-time/shifts?${ok.replace(body.on_date, '2026-13-45')}`).expect(400);
    await request(app).get(`/api/admin/presence-time/shifts?${ok.replace(body.on_date, '2026-02-30')}`).expect(400);
    expect(lister.listForWorkerDay).not.toHaveBeenCalled();
    await request(app).get(`/api/admin/presence-time/shifts?${ok.replace(body.on_date, '2028-02-29')}`).expect(200);
  });

  it('país fora do escopo do ator → 403; ator sem país → 403', async () => {
    const { app, lister } = harness({ cells: [REQUEST], countries: ['BR'] });
    await request(app).get(URL_SHIFTS).expect(403);
    expect(lister.listForWorkerDay).not.toHaveBeenCalled();
    await request(harness({ cells: [REQUEST], countries: [] }).app).get(URL_SHIFTS).expect(403);
  });
});

describe('PresenceTimeController — log sem PII', () => {
  it('o log leva só códigos e contagens: nunca o texto (note), uid, id do ajuste nem do turno', async () => {
    const { app } = harness({ cells: [REQUEST, DECIDE], uid: APROVADOR });
    await request(app).get(URL_PEND).expect(200);
    await request(app).post(URL_DEC).send({ state: 'REFUSED' }).expect(200);
    await request(app).post(URL_REQ).send(body).expect(200);
    const logged = JSON.stringify([...(logger.info as jest.Mock).mock.calls, ...(logger.warn as jest.Mock).mock.calls]);
    expect(logged).toContain('[presence/time] pending');
    for (const proibido of [NOTE, SOLICITANTE, APROVADOR, ADJ, body.occurrence_id, body.worker_id]) expect(logged).not.toContain(proibido);
  });
});
