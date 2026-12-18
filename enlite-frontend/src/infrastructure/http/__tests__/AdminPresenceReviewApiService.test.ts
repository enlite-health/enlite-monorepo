import { describe, it, expect, vi, afterEach } from 'vitest';

// Spec 126 F6 (T602) — a junta com as rotas `/api/admin/presence-time/*` do WF. `request()` é REAL; só `fetch` e o token são dublados,
// e os corpos de 200/erro são os LITERAIS do `PresenceTimeController` (`{ success: true, data }` / `{ success: false, code }`).
// Nenhum dado real: ids e textos são neutros.

vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: vi.fn().mockImplementation(() => ({ getIdToken: vi.fn().mockResolvedValue('token-de-teste') })),
}));

import { ApiError } from '../ApiError';
import { ADJUSTMENT_REASONS, AdminPresenceReviewApiService as Api, REVIEW_KINDS } from '../AdminPresenceReviewApiService';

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
