import { HttpAttendancePresenceTimeGateway } from '../HttpAttendancePresenceTimeGateway';
import { PresenceTimeUpstreamError, type RequestAdjustmentInput } from '../../application/ports/PresenceTimePorts';

const UUID_A = 'a1b2c3d4-0000-4000-8000-000000000001';
const UUID_B = 'a1b2c3d4-0000-4000-8000-000000000002';
const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const build = (fetchImpl: jest.Mock) =>
  new HttpAttendancePresenceTimeGateway({ baseUrl: 'http://att/', idToken: async () => ({ Authorization: 'Bearer tok' }), fetchImpl: fetchImpl as never });
const pending = (over: Record<string, unknown> = {}) => ({
  adjustment_id: UUID_A, occurrence_id: UUID_A, worker_id: UUID_B, country: 'AR', on_date: '2026-11-25', adjusted_from: '2026-11-25T11:00:00Z', adjusted_to: '2026-11-25T15:00:00Z',
  reason_code: 'OTHER', note: null, requested_by_uid: 'u1', received_at: '2026-11-25T16:00:00Z', ...over,
});
const input: RequestAdjustmentInput = {
  adjustmentId: UUID_A, occurrenceId: UUID_A, slotId: UUID_B, onDate: '2026-11-25', workerId: UUID_B, country: 'AR', adjustedFrom: '2026-11-25T08:00:00-03:00',
  adjustedTo: '2026-11-25T12:00:00-03:00', reasonCode: 'EXTRA_TIME', note: null, requestedByUid: 'u1',
};

describe('HttpAttendancePresenceTimeGateway (spec 126 F5)', () => {
  it('pending: GET com country e o ID token; devolve camelCase', async () => {
    const f = jest.fn().mockResolvedValue(json(200, [pending()]));
    const out = await build(f).pending({ country: 'AR' });
    expect(f).toHaveBeenCalledWith('http://att/internal/v1/presence/time/pending?country=AR', expect.objectContaining({ method: 'GET', headers: { Authorization: 'Bearer tok' } }));
    expect(out).toEqual([expect.objectContaining({ adjustmentId: UUID_A, requestedByUid: 'u1', receivedAt: '2026-11-25T16:00:00Z', note: null })]);
  });

  it.each([
    ['não é array', { items: [] }],
    ['item sem received_at', [pending({ received_at: undefined })]],
    ['adjustment_id que não é uuid', [pending({ adjustment_id: 'x' })]],
  ])('pending: resposta fora do contrato (%s) → resposta_invalida', async (_n, body) => {
    await expect(build(jest.fn().mockResolvedValue(json(200, body))).pending({ country: 'AR' })).rejects.toMatchObject({ reason: 'resposta_invalida' });
  });

  it('request: POST com o corpo do contrato (snake_case, requested_by_uid do ator) e devolve o recibo', async () => {
    const f = jest.fn().mockResolvedValue(json(200, { adjustment_id: UUID_A, state: 'PENDING' }));
    expect(await build(f).request(input)).toEqual({ adjustmentId: UUID_A, state: 'PENDING' });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('http://att/internal/v1/presence/time/adjustments');
    expect(JSON.parse(init.body)).toEqual({
      adjustment_id: UUID_A, occurrence_id: UUID_A, slot_id: UUID_B, on_date: '2026-11-25', worker_id: UUID_B, country: 'AR', adjusted_from: '2026-11-25T08:00:00-03:00',
      adjusted_to: '2026-11-25T12:00:00-03:00', reason_code: 'EXTRA_TIME', note: null, requested_by_uid: 'u1',
    });
  });

  it('decide: POST em /adjustments/{id}/decision com state, decided_by_uid e countries', async () => {
    const f = jest.fn().mockResolvedValue(json(200, { adjustment_id: UUID_A, state: 'APPROVED' }));
    await build(f).decide({ adjustmentId: UUID_A, state: 'APPROVED', decidedByUid: 'u2', countries: ['AR'] });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(`http://att/internal/v1/presence/time/adjustments/${UUID_A}/decision`);
    expect(JSON.parse(init.body)).toEqual({ state: 'APPROVED', decided_by_uid: 'u2', countries: ['AR'] });
  });

  it.each([
    [422, 'ADJUSTMENT_SAME_ACTOR', 'ADJUSTMENT_SAME_ACTOR'],
    [422, 'CODIGO_DESCONHECIDO', 'ADJUSTMENT_REFUSED'],
    [404, 'ADJUSTMENT_NOT_FOUND', 'ADJUSTMENT_NOT_FOUND'],
    [409, 'ADJUSTMENT_ALREADY_DECIDED', 'ADJUSTMENT_ALREADY_DECIDED'],
    [400, 'qualquer coisa com texto livre', 'BAD_REQUEST'],
  ])('%i com code %s → PresenceTimeUpstreamError com code de conjunto fechado (%s)', async (status, code, esperado) => {
    const f = jest.fn().mockResolvedValue(json(status, { code, message: 'texto do attendance' }));
    const err = await build(f).request(input).catch((e) => e);
    expect(err).toBeInstanceOf(PresenceTimeUpstreamError);
    expect(err).toMatchObject({ status, code: esperado });
    expect(String(err.message)).not.toContain('texto do attendance');
  });

  it('5xx → http_5xx; rede → rede; recibo fora do contrato → resposta_invalida; sem URL → sem_url', async () => {
    await expect(build(jest.fn().mockResolvedValue(json(503, {}))).request(input)).rejects.toMatchObject({ reason: 'http_503' });
    await expect(build(jest.fn().mockRejectedValue(new Error('x'))).request(input)).rejects.toMatchObject({ reason: 'rede' });
    await expect(build(jest.fn().mockResolvedValue(json(200, { adjustment_id: UUID_A, state: 'X' }))).request(input)).rejects.toMatchObject({ reason: 'resposta_invalida' });
    await expect(new HttpAttendancePresenceTimeGateway({ idToken: async () => ({}), fetchImpl: jest.fn() as never }).pending({ country: 'AR' })).rejects.toMatchObject({ reason: 'sem_url' });
  });
});
