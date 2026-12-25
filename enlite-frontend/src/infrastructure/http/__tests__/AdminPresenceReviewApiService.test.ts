import { describe, it, expect, vi, afterEach } from 'vitest';

// Spec 126 F6 (T602) — a junta com as rotas `/api/admin/presence-time/*` do WF. `request()` é REAL; só `fetch` e o token são dublados,
// e os corpos de 200/erro são os LITERAIS do `PresenceTimeController` (`{ success: true, data }` / `{ success: false, code }`).
// Nenhum dado real: ids e textos são neutros.

vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: vi.fn().mockImplementation(() => ({ getIdToken: vi.fn().mockResolvedValue('token-de-teste') })),
}));

import { ApiError } from '../ApiError';
import { ADJUSTMENT_REASONS, AdminPresenceReviewApiService as Api, PeriodPendingError, REVIEW_KINDS } from '../AdminPresenceReviewApiService';

const ADJ = '5b0f1f0e-3a1c-4f55-9a43-0d2d4a3a9c11';
const OCC = 'a1b2c3d4-0000-4000-8000-000000000001';

function stubFetch(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const lastCall = (f: ReturnType<typeof vi.fn>) => {
  const [url, init] = f.mock.calls[0] as [string, RequestInit];
  return { url, method: init.method, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined };
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('AdminPresenceReviewApiService — ajuste de hora (spec 126)', () => {
  it('getPendingAdjustments: GET /pending com o token; sem país não manda query; com país manda ?country', async () => {
    const page = { country: 'AR', countries: ['AR'], items: [{ adjustmentId: ADJ, requestedByUid: 'u1', note: null }] };
    const f = stubFetch(200, { success: true, data: page });
    await expect(Api.getPendingAdjustments()).resolves.toEqual(page);
    expect(lastCall(f)).toMatchObject({ method: 'GET', headers: { Authorization: 'Bearer token-de-teste' } });
    expect(lastCall(f).url).toMatch(/\/api\/admin\/presence-time\/pending$/);

    const g = stubFetch(200, { success: true, data: page });
    await Api.getPendingAdjustments('BR');
    expect(lastCall(g).url).toMatch(/\/api\/admin\/presence-time\/pending\?country=BR$/);
  });

  it('requestAdjustment: POST em snake_case, motivo em reason_code, e NUNCA leva uid do solicitante', async () => {
    const f = stubFetch(200, { success: true, data: { adjustmentId: ADJ, state: 'PENDING' } });
    const out = await Api.requestAdjustment({
      adjustmentId: ADJ, occurrenceId: OCC, slotId: OCC, onDate: '2026-11-25', workerId: OCC, country: 'AR',
      adjustedFrom: '2026-11-25T08:00:00-03:00', adjustedTo: '2026-11-25T12:00:00-03:00', reason: 'OTHER', note: 'texto-curto-neutro',
    });
    expect(out).toEqual({ adjustmentId: ADJ, state: 'PENDING' });
    const c = lastCall(f);
    expect(c.url).toMatch(/\/api\/admin\/presence-time\/adjustments$/);
    expect(c.method).toBe('POST');
    expect(c.body).toEqual({
      adjustment_id: ADJ, occurrence_id: OCC, slot_id: OCC, on_date: '2026-11-25', worker_id: OCC, country: 'AR',
      adjusted_from: '2026-11-25T08:00:00-03:00', adjusted_to: '2026-11-25T12:00:00-03:00', reason_code: 'OTHER', note: 'texto-curto-neutro',
    });
    expect(Object.keys(c.body).some((k) => /uid/i.test(k))).toBe(false);
  });

  it('decideAdjustment: POST em /adjustments/{id}/decision com { state } e nada mais', async () => {
    const f = stubFetch(200, { success: true, data: { adjustmentId: ADJ, state: 'REFUSED' } });
    await expect(Api.decideAdjustment(ADJ, 'REFUSED')).resolves.toEqual({ adjustmentId: ADJ, state: 'REFUSED' });
    const c = lastCall(f);
    expect(c.url).toMatch(new RegExp(`/api/admin/presence-time/adjustments/${ADJ}/decision$`));
    expect(c.body).toEqual({ state: 'REFUSED' });
  });

  it('getTimeMirror: GET /mirror/{occurrence} e devolve o espelho como veio', async () => {
    const mirror = { occurrenceId: OCC, asOf: '2026-11-25T16:00:00.000Z', countedSeconds: 14400, incomplete: 'NONE', lines: [{ type: 'MEASURED', from: '2026-11-25T11:00:00.000Z', to: null, state: 'OPEN', counts: true }] };
    const f = stubFetch(200, { success: true, data: mirror });
    await expect(Api.getTimeMirror(OCC)).resolves.toEqual(mirror);
    expect(lastCall(f)).toMatchObject({ method: 'GET' });
    expect(lastCall(f).url).toMatch(new RegExp(`/api/admin/presence-time/mirror/${OCC}$`));
  });

  it('getWorkerShifts: GET /shifts com workerId, date e country na query e devolve a lista como veio', async () => {
    const shifts = [{ occurrenceId: OCC, slotId: ADJ, start: '08:00', end: '16:00', caseNumber: 12 }];
    const f = stubFetch(200, { success: true, data: shifts });
    await expect(Api.getWorkerShifts({ workerId: OCC, date: '2026-11-25', country: 'AR' })).resolves.toEqual(shifts);
    expect(lastCall(f)).toMatchObject({ method: 'GET' });
    expect(lastCall(f).url).toMatch(new RegExp(`/api/admin/presence-time/shifts\\?workerId=${OCC}&date=2026-11-25&country=AR$`));
  });

  it.each([
    ['decideAdjustment', 409, 'ADJUSTMENT_SAME_ACTOR', () => Api.decideAdjustment(ADJ, 'APPROVED')],
    ['requestAdjustment', 422, 'ADJUSTMENT_OVERLAP', () => Api.requestAdjustment({ adjustmentId: ADJ, occurrenceId: OCC, slotId: OCC, onDate: '2026-11-25', workerId: OCC, country: 'AR', adjustedFrom: 'a', adjustedTo: 'b', reason: 'EXTRA_TIME', note: null })],
    ['getTimeMirror', 404, 'OCCURRENCE_NOT_FOUND', () => Api.getTimeMirror(OCC)],
    ['getPendingAdjustments', 403, 'COUNTRY_SCOPE_REQUIRED', () => Api.getPendingAdjustments()],
  ])('%s: recusa %i com code %s vira ApiError com o status e o code (a tela traduz o code)', async (_n, status, code, call) => {
    stubFetch(status, { success: false, code });
    const err = await call().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status, code });
  });

  it('a lista de motivos é a do servidor (6, com OTHER e EXTRA_TIME) e a fila tem só os 3 tipos atuais', () => {
    expect([...ADJUSTMENT_REASONS]).toEqual(['FORGOT_CHECK_IN', 'FORGOT_CHECK_OUT', 'DEVICE_FAILURE', 'WRONG_SHIFT', 'OTHER', 'EXTRA_TIME']);
    expect([...REVIEW_KINDS]).toEqual(['EXCEPTION_PENDING', 'CLOCK_UNVERIFIED', 'ENTRY_REFUSED_NO_ENTRY']);
  });
});

describe('AdminPresenceReviewApiService — fechar e reabrir o período (spec 126 F8)', () => {
  it.each([
    ['closePeriod', '/api/admin/presence-time/period/close', () => Api.closePeriod('AR', '2026-11-01')],
    ['requestPeriodReopen', '/api/admin/presence-time/period/reopen/request', () => Api.requestPeriodReopen('AR', '2026-11-01')],
    ['approvePeriodReopen', '/api/admin/presence-time/period/reopen/approve', () => Api.approvePeriodReopen('AR', '2026-11-01')],
  ] as const)('%s: POST em %s com {country, period} e o token — nunca uid no corpo', async (_n, path, call) => {
    const f = stubFetch(200, { success: true, data: { country: 'AR', period: '2026-11-01', state: 'CLOSED', lines: 3 } });
    expect(await call()).toMatchObject({ state: 'CLOSED', lines: 3 });
    const c = lastCall(f);
    expect(c.url).toMatch(new RegExp(`${path}$`));
    expect(c.method).toBe('POST');
    expect(c.headers.Authorization).toBe('Bearer token-de-teste');
    expect(c.body).toEqual({ country: 'AR', period: '2026-11-01' });
  });

  it('estado do período: GET em /period/state?country=&period= com o token (spec 126 F10)', async () => {
    const data = { country: 'AR', period: '2026-11-01', state: 'CLOSED', closedAt: null, lineCount: 3, reopenRequestedAt: null, reopenRequestedByName: null, isRequester: false };
    const f = stubFetch(200, { success: true, data });
    expect(await Api.getPeriodState('AR', '2026-11-01')).toEqual(data);
    const c = lastCall(f);
    expect(c.url).toMatch(/\/api\/admin\/presence-time\/period\/state\?country=AR&period=2026-11-01$/);
    expect(c.method).toBe('GET');
    expect(c.headers.Authorization).toBe('Bearer token-de-teste');
  });

  it('409 PERIOD_HAS_PENDING vira PeriodPendingError com as contagens e os ids por espécie (corpo LITERAL do WF)', async () => {
    stubFetch(409, { success: false, code: 'PERIOD_HAS_PENDING', counts: { OCCURRENCE_OPEN: 2 }, ids: { OCCURRENCE_OPEN: [OCC, ADJ] } });
    const err = await Api.closePeriod('AR', '2026-11-01').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PeriodPendingError);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: 'PERIOD_HAS_PENDING', counts: { OCCURRENCE_OPEN: 2 }, ids: { OCCURRENCE_OPEN: [OCC, ADJ] } });
  });

  it('outro 409 (REOPEN_SAME_ACTOR) segue como ApiError com o code, não como pendência', async () => {
    stubFetch(409, { success: false, code: 'REOPEN_SAME_ACTOR' });
    const err = await Api.approvePeriodReopen('AR', '2026-11-01').catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(PeriodPendingError);
    expect(err).toMatchObject({ status: 409, code: 'REOPEN_SAME_ACTOR' });
  });
});
