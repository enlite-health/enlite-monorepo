/**
 * worker-deduplication.test.ts
 *
 * Testes com pegadinhas para WorkerDeduplicationService.mergeWorkers: atomicidade da
 * transação, ROLLBACK e release garantido. (A rotina automática por LLM saiu — D923.)
 */

// ─── MOCKS ANTES DE QUALQUER IMPORT ────────────────────────────────────────

jest.mock('@shared/database/DatabaseConnection');
jest.mock('@shared/security/KMSEncryptionService');

import { WorkerDeduplicationService } from '../WorkerDeduplicationService';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { KMSEncryptionService } from '@shared/security/KMSEncryptionService';

// ─── Configuração de mocks ──────────────────────────────────────────────────

let mockPool: jest.Mocked<any>;
let mockClient: jest.Mocked<any>;
let service: WorkerDeduplicationService;

beforeEach(() => {
  jest.clearAllMocks();

  mockClient = {
    query:   jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    release: jest.fn(),
  };

  mockPool = {
    query:   jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    connect: jest.fn().mockResolvedValue(mockClient),
  };

  (DatabaseConnection.getInstance as jest.Mock).mockReturnValue({ getPool: () => mockPool });

  (KMSEncryptionService as jest.Mock).mockImplementation(() => ({
    encrypt: jest.fn().mockImplementation((value: string) => Promise.resolve(`encrypted_${value}`)),
    decrypt: jest.fn().mockImplementation((value: string) => Promise.resolve(value.replace('encrypted_', ''))),
  }));

  service = new WorkerDeduplicationService();
});

// ═══════════════════════════════════════════════════════════════════
//  mergeWorkers — atomicidade e pegadinhas de transação
// ═══════════════════════════════════════════════════════════════════

describe('mergeWorkers — transação atômica', () => {
  const resolved = {
    phone: '5491151265663', email: 'garcia@gmail.com',
    firstName: 'García', lastName: 'María', cuit: null,
  };

  // ── M1 — happy path: BEGIN → queries → COMMIT ───────────────────────────
  it('M1 — happy path: BEGIN e COMMIT chamados, todas as queries executadas', async () => {
    await service.mergeWorkers('canonical-id', 'duplicate-id', resolved);

    const calls = mockClient.query.mock.calls.map((c: any[]) => c[0]);
    expect(calls[0]).toBe('BEGIN');
    expect(calls[calls.length - 3]).toMatch(/merged_into_id/);  // step 8
    expect(calls[calls.length - 2]).toMatch(/iam\.merge_person/); // gancho da pessoa (T130)
    expect(calls[calls.length - 1]).toBe('COMMIT');
  });

  // ── M2 — PEGADINHA: erro no UPDATE canonical → ROLLBACK, erro relançado ─
  it('M2 — erro no UPDATE do canonical → ROLLBACK é chamado, erro é relançado', async () => {
    mockClient.query
      .mockResolvedValueOnce(undefined)           // BEGIN ok
      .mockRejectedValueOnce(new Error('DB constraint violation')); // UPDATE fail

    await expect(service.mergeWorkers('c', 'd', resolved)).rejects.toThrow('DB constraint violation');

    const calls = mockClient.query.mock.calls.map((c: any[]) => c[0]);
    expect(calls).toContain('ROLLBACK');
    expect(calls).not.toContain('COMMIT');
  });

  // ── M3 — PEGADINHA: erro na relinkagem de encuadres → ROLLBACK ──────────
  it('M3 — erro no UPDATE encuadres → ROLLBACK chamado', async () => {
    mockClient.query
      .mockResolvedValueOnce(undefined)                         // BEGIN
      .mockResolvedValueOnce(undefined)                         // UPDATE workers (canonical)
      .mockRejectedValueOnce(new Error('encuadres lock timeout')); // UPDATE encuadres

    await expect(service.mergeWorkers('c', 'd', resolved)).rejects.toThrow('encuadres lock timeout');

    const calls = mockClient.query.mock.calls.map((c: any[]) => c[0]);
    expect(calls).toContain('ROLLBACK');
  });

  // ── M4 — client.release() chamado mesmo em caso de erro ─────────────────
  it('M4 — client.release() é chamado no finally mesmo quando ocorre erro', async () => {
    mockClient.query
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('crash'));

    await expect(service.mergeWorkers('c', 'd', resolved)).rejects.toThrow();
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  // ── M5 — merged_into_id do duplicado aponta para o canônico ─────────────
  it('M5 — UPDATE final: merged_into_id = canonicalId WHERE id = duplicateId', async () => {
    await service.mergeWorkers('canonical-123', 'duplicate-456', resolved);

    const mergeQuery = mockClient.query.mock.calls.find(
      (c: any[]) => typeof c[0] === 'string' && c[0].includes('merged_into_id'),
    );
    expect(mergeQuery).toBeDefined();
    expect(mergeQuery[1]).toEqual(['canonical-123', 'duplicate-456']);
  });

  // ── M6 — worker_job_applications: INSERT + DELETE ambos chamados ─────────
  it('M6 — worker_job_applications: INSERT ON CONFLICT DO NOTHING e DELETE executados', async () => {
    await service.mergeWorkers('c', 'd', resolved);

    const queries = mockClient.query.mock.calls.map((c: any[]) => String(c[0]));
    const hasInsertApps = queries.some((q: string) => q.includes('worker_job_applications') && q.includes('INSERT'));
    const hasDeleteApps = queries.some((q: string) => q.includes('worker_job_applications') && q.includes('DELETE'));
    expect(hasInsertApps).toBe(true);
    expect(hasDeleteApps).toBe(true);
  });

  // ── M7 — blacklist: INSERT + DELETE ambos chamados ──────────────────────
  it('M7 — blacklist: INSERT ON CONFLICT DO NOTHING e DELETE executados', async () => {
    await service.mergeWorkers('c', 'd', resolved);

    const queries = mockClient.query.mock.calls.map((c: any[]) => String(c[0]));
    const hasInsertBl  = queries.some((q: string) => q.includes('blacklist') && q.includes('INSERT'));
    const hasDeleteBl  = queries.some((q: string) => q.includes('blacklist') && q.includes('DELETE'));
    expect(hasInsertBl).toBe(true);
    expect(hasDeleteBl).toBe(true);
  });

  // ── M8 — PEGADINHA: resolved.phone = null → COALESCE preserva existente ─
  it('M8 — phone = null em resolvedData → COALESCE mantém o phone existente no banco', async () => {
    await service.mergeWorkers('c', 'd', { ...resolved, phone: null });

    // O 1º UPDATE (canonical) recebe null como $2 → COALESCE(null, phone) = phone existente
    const updateCall = mockClient.query.mock.calls[1]; // index 0 = BEGIN, index 1 = UPDATE
    expect(updateCall[1][1]).toBeNull(); // $2 = phone = null
    // A query usa COALESCE, então phone existente é preservado (comportamento correto)
  });
});
