/**
 * Spec 123 T061 (DF-14): o Kanban da vaga traz os sinais ABERTOS da régua em cada card (`reguaSignals`), sem mover coluna.
 * A leitura é da porta `ReguaSignalStore` (dublê aqui); o formato é o `KanbanReguaSignal` (id, kind, createdAt) e nada de contato (DF-25).
 */
const mockQuery = jest.fn();
const mockListSignals = jest.fn();
const mockReportError = jest.fn();
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: { getInstance: jest.fn().mockReturnValue({ getPool: jest.fn().mockReturnValue({ query: mockQuery }) }) },
}));
jest.mock('@shared/security/KMSEncryptionService', () => ({
  KMSEncryptionService: jest.fn().mockImplementation(() => ({ decrypt: jest.fn().mockResolvedValue('Ficticio') })),
}));
jest.mock('@shared/logging', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn().mockReturnThis() },
  loggingAls: { getStore: () => undefined },
  reportError: (...args: unknown[]) => mockReportError(...args),
}));
jest.mock('../../../infrastructure/BlockedApplicationQueryRepository', () => ({
  ...jest.requireActual('../../../infrastructure/BlockedApplicationQueryRepository'),
  BlockedApplicationQueryRepository: jest.fn().mockImplementation(() => ({ listByVacancy: jest.fn().mockResolvedValue([]) })),
}));
jest.mock('../../../infrastructure/BlockedApplicationRepository', () => ({
  BlockedApplicationRepository: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('@modules/regua/infrastructure/PgReguaSignalStore', () => ({
  PgReguaSignalStore: jest.fn().mockImplementation(() => ({ listOpenForVacancy: (...a: unknown[]) => mockListSignals(...a) })),
}));
import type { Request, Response } from 'express';
import { WJAFunnelController } from '../WJAFunnelController';

function row(id: string, workerId: string, stage = 'COMPLETED') {
  return {
    id, worker_id: workerId, first_name_encrypted: 'encrypted:a', last_name_encrypted: 'encrypted:b', worker_phone: null,
    occupation_raw: 'AT', funnel_stage: stage, source: 'manual', messaged_at: '2026-10-01T10:00:00Z', worker_apto: true,
  };
}
const SIGNAL = (over: Record<string, unknown> = {}) => ({
  id: 'sig-qa-1', instanceId: 'inst-1', workerId: 'w-qa-1', jobPostingId: 'vaga-1', kind: 'VALIDATE_SHIFTS',
  openedAt: new Date('2026-12-17T15:00:00.000Z'), resolvedAt: null, ...over,
});
async function funnel(rows: Record<string, unknown>[]) {
  mockQuery.mockResolvedValueOnce({ rows });
  const req = { params: { id: 'vaga-1' }, body: {}, query: {} } as unknown as Request;
  const res = { json: jest.fn().mockReturnThis(), status: jest.fn().mockReturnThis() } as unknown as Response;
  await new WJAFunnelController().getEncuadreFunnel(req, res);
  return (res.json as jest.Mock).mock.calls[0][0].data.stages as Record<string, Array<Record<string, unknown>>>;
}
beforeEach(() => { mockQuery.mockReset(); mockListSignals.mockReset(); mockReportError.mockReset(); });

describe('getEncuadreFunnel — reguaSignals (T061)', () => {
  it('o card do AT com sinal aberto traz { id, kind, createdAt } e a coluna não muda', async () => {
    mockListSignals.mockResolvedValueOnce([SIGNAL()]);
    const stages = await funnel([row('c1', 'w-qa-1'), row('c2', 'w-qa-2')]);
    expect(mockListSignals).toHaveBeenCalledWith('vaga-1');
    expect(stages.COMPLETED[0].reguaSignals).toEqual([{ id: 'sig-qa-1', kind: 'VALIDATE_SHIFTS', createdAt: '2026-12-17T15:00:00.000Z' }]);
    expect(stages.COMPLETED[1].reguaSignals).toEqual([]);
    expect(stages.COMPLETED).toHaveLength(2);
  });

  it('o sinal não carrega telefone, e-mail nem nome do AT (DF-25)', async () => {
    mockListSignals.mockResolvedValueOnce([SIGNAL()]);
    const stages = await funnel([row('c1', 'w-qa-1')]);
    expect(Object.keys((stages.COMPLETED[0].reguaSignals as object[])[0]).sort()).toEqual(['createdAt', 'id', 'kind']);
  });

  it('o sinal da R02 (sem vaga) aparece no card do AT mesmo assim, e dois sinais do mesmo AT vêm em ordem de abertura', async () => {
    mockListSignals.mockResolvedValueOnce([
      SIGNAL({ id: 'sig-a', kind: 'CALL_PROFILE', jobPostingId: null }),
      SIGNAL({ id: 'sig-b', kind: 'CALL_PRESCREENING' }),
    ]);
    const stages = await funnel([row('c1', 'w-qa-1')]);
    expect((stages.COMPLETED[0].reguaSignals as Array<{ id: string }>).map((s) => s.id)).toEqual(['sig-a', 'sig-b']);
  });

  it('falha ao ler os sinais não derruba o Kanban: cards sem sinal e erro reportado (só o nome)', async () => {
    mockListSignals.mockRejectedValueOnce(Object.assign(new Error('relation x com dado pessoal'), { name: 'PgError' }));
    const stages = await funnel([row('c1', 'w-qa-1')]);
    expect(stages.COMPLETED[0].reguaSignals).toEqual([]);
    expect(mockReportError).toHaveBeenCalledTimes(1);
    expect((mockReportError.mock.calls[0][0] as Error).message).toBe('ReguaSignalsReadFailed');
  });
});
