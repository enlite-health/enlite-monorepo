import { HttpAttendancePresenceTimeGateway } from '../HttpAttendancePresenceTimeGateway';
import { PayrollPendingError, PresenceTimeUpstreamError, type RequestAdjustmentInput } from '../../application/ports/PresenceTimePorts';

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

  describe('mirror (GET .../time/mirror/{occurrence})', () => {
    const mirror = (over: Record<string, unknown> = {}) => ({
      occurrence_id: UUID_A, as_of: '2026-11-25T16:00:00Z', counted_seconds: 14400, incomplete: 'NONE',
      lines: [{ type: 'MEASURED', from: '2026-11-25T11:00:00Z', to: '2026-11-25T15:00:00Z', state: 'COUNTED', counts: true }], ...over,
    });

    it('GET com o ID token; devolve camelCase e COPIA campo a campo: um `note` que o attendance mandasse por engano não sai', async () => {
      const f = jest.fn().mockResolvedValue(json(200, mirror({ note: 'texto-que-nao-pode-sair', lines: [{ type: 'ADJUSTMENT', from: '2026-11-25T15:00:00Z', to: null, state: 'PENDING', counts: false, note: 'outro-texto' }] })));
      const out = await build(f).mirror(UUID_A);
      expect(f).toHaveBeenCalledWith(`http://att/internal/v1/presence/time/mirror/${UUID_A}`, expect.objectContaining({ method: 'GET', headers: { Authorization: 'Bearer tok' } }));
      expect(out).toEqual({ occurrenceId: UUID_A, asOf: '2026-11-25T16:00:00Z', countedSeconds: 14400, incomplete: 'NONE', lines: [{ type: 'ADJUSTMENT', from: '2026-11-25T15:00:00Z', to: null, state: 'PENDING', counts: false }] });
      expect(JSON.stringify(out)).not.toContain('note');
    });

    it('`lines: []` é um espelho válido (determinado, nada conta)', async () => {
      expect((await build(jest.fn().mockResolvedValue(json(200, mirror({ lines: [], counted_seconds: 0 })))).mirror(UUID_A)).lines).toEqual([]);
    });

    it.each([
      ['occurrence_id que não é uuid', mirror({ occurrence_id: 'x' })],
      ['counted_seconds negativo', mirror({ counted_seconds: -1 })],
      ['incomplete desconhecido', mirror({ incomplete: 'X' })],
      ['linha com estado desconhecido', mirror({ lines: [{ type: 'MEASURED', from: '2026-11-25T11:00:00Z', to: null, state: 'X', counts: true }] })],
      ['lines que não é array', mirror({ lines: null })],
    ])('fora do contrato (%s) → resposta_invalida', async (_n, body) => {
      await expect(build(jest.fn().mockResolvedValue(json(200, body))).mirror(UUID_A)).rejects.toMatchObject({ reason: 'resposta_invalida' });
    });

    it('404 OCCURRENCE_NOT_FOUND → PresenceTimeUpstreamError com o code', async () => {
      const err = await build(jest.fn().mockResolvedValue(json(404, { code: 'OCCURRENCE_NOT_FOUND', message: 'x' }))).mirror(UUID_A).catch((e) => e);
      expect(err).toBeInstanceOf(PresenceTimeUpstreamError);
      expect(err).toMatchObject({ status: 404, code: 'OCCURRENCE_NOT_FOUND' });
    });
  });
});

describe('HttpAttendancePresenceTimeGateway — fechamento do período (spec 126 F8/T805)', () => {
  const cmd = { country: 'AR', period: '2026-11-01', actorUid: 'u1' };

  it.each([
    ['closePeriod', '/internal/v1/payroll/close', { country: 'AR', period: '2026-11-01', state: 'CLOSED', lines: 3, lines_digest: 'abc' }, 'CLOSED'],
    ['requestReopen', '/internal/v1/payroll/reopen/request', { country: 'AR', period: '2026-11-01', state: 'REOPENING' }, 'REOPENING'],
    ['approveReopen', '/internal/v1/payroll/reopen/approve', { country: 'AR', period: '2026-11-01', state: 'OPEN' }, 'OPEN'],
  ] as const)('%s: POST em %s com {country, period, actor_uid} (sem countries) e devolve o estado', async (method, path, resp, state) => {
    const f = jest.fn().mockResolvedValue(json(200, resp));
    const out = await build(f)[method](cmd);
    expect(out).toMatchObject({ country: 'AR', period: '2026-11-01', state });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(`http://att${path}`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ country: 'AR', period: '2026-11-01', actor_uid: 'u1' });
  });

  it('409 PERIOD_HAS_PENDING → PayrollPendingError com SÓ espécies conhecidas, contagens e uuids (message e campos estranhos descartados)', async () => {
    const f = jest.fn().mockResolvedValue(json(409, {
      code: 'PERIOD_HAS_PENDING', message: 'texto do attendance', counts: { OCCURRENCE_OPEN: 2, OUTRA_COISA: 9 },
      ids: { OCCURRENCE_OPEN: [UUID_A, 'nao-uuid'], OUTRA_COISA: [UUID_B] }, nome: 'fulano',
    }));
    const err = await build(f).closePeriod(cmd).catch((e) => e);
    expect(err).toBeInstanceOf(PayrollPendingError);
    expect(err).toMatchObject({ status: 409, code: 'PERIOD_HAS_PENDING', counts: { OCCURRENCE_OPEN: 2 }, ids: { OCCURRENCE_OPEN: [UUID_A] } });
    expect(JSON.stringify(err)).not.toContain('fulano');
    expect(String(err.message)).not.toContain('texto do attendance');
  });

  it.each([
    ['PERIOD_NOT_OPEN'], ['PERIOD_NOT_CLOSED'], ['REOPEN_SAME_ACTOR'], ['REOPEN_NOT_REQUESTED'], ['PERIOD_CLOSED'],
  ])('409 %s passa com o código; código desconhecido vira o genérico', async (code) => {
    const err = await build(jest.fn().mockResolvedValue(json(409, { code }))).approveReopen(cmd).catch((e) => e);
    expect(err).toMatchObject({ status: 409, code });
    const gen = await build(jest.fn().mockResolvedValue(json(409, { code: 'TEXTO LIVRE' }))).approveReopen(cmd).catch((e) => e);
    expect(gen).toBeInstanceOf(PresenceTimeUpstreamError);
    expect(gen.code).toBe('ADJUSTMENT_ID_CONFLICT');
  });

  it('recibo fora do contrato (estado inválido) → resposta_invalida', async () => {
    await expect(build(jest.fn().mockResolvedValue(json(200, { country: 'AR', period: '2026-11-01', state: 'X' }))).closePeriod(cmd)).rejects.toMatchObject({ reason: 'resposta_invalida' });
  });
});

describe('HttpAttendancePresenceTimeGateway — estado do período (spec 126 F10)', () => {
  it('GET internal/v1/payroll/state?country=&period= e copia os campos novos campo a campo', async () => {
    const f = jest.fn().mockResolvedValue(json(200, {
      country: 'AR', period: '2026-11-01', state: 'REOPENING', closedAt: '2026-12-01T10:00:00.000Z', lineCount: 128,
      reopenRequestedByUid: 'coord-a', reopenRequestedAt: '2026-12-02T10:00:00.000Z', extra: 'fora',
    }));
    const out = await build(f).periodState({ country: 'AR', period: '2026-11-01' });
    expect(f.mock.calls[0][0]).toBe('http://att/internal/v1/payroll/state?country=AR&period=2026-11-01');
    expect(f.mock.calls[0][1].method).toBe('GET');
    expect(out).toEqual({
      country: 'AR', period: '2026-11-01', state: 'REOPENING', closedAt: '2026-12-01T10:00:00.000Z', lineCount: 128,
      reopenRequestedByUid: 'coord-a', reopenRequestedAt: '2026-12-02T10:00:00.000Z',
    });
  });

  it('attendance antigo (só state) → campos novos null', async () => {
    const out = await build(jest.fn().mockResolvedValue(json(200, { country: 'AR', period: '2026-11-01', state: 'OPEN' }))).periodState({ country: 'AR', period: '2026-11-01' });
    expect(out).toEqual({ country: 'AR', period: '2026-11-01', state: 'OPEN', closedAt: null, lineCount: null, reopenRequestedByUid: null, reopenRequestedAt: null });
  });

  it('estado fora do contrato → resposta_invalida', async () => {
    await expect(build(jest.fn().mockResolvedValue(json(200, { country: 'AR', period: '2026-11-01', state: 'X' }))).periodState({ country: 'AR', period: '2026-11-01' })).rejects.toMatchObject({ reason: 'resposta_invalida' });
  });
});
