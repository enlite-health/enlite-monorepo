/**
 * AdminWorkerTestFlagController.test.ts
 *
 * Testes unitários para PATCH /api/admin/workers/:id/test-flag.
 *
 * Cenários cobertos:
 *   1. Happy path — marca worker como conta de teste (200 + { isTest })
 *   2. Happy path — desmarca (isTest: false)
 *   3. 400 — body inválido (isTest ausente)
 *   4. 400 — body inválido (isTest não-booleano)
 *   5. 401 — sem uid no request
 *   6. 404 — worker inexistente (UPDATE retorna 0 linhas)
 *   7. 500 — erro de banco
 *   8. Dispensa de celular verificado gravada junto: recalcula o status e audita o flag
 *
 * O SQL (is_test + phone_verification_waived_at) é provado pela borda, com Postgres real, em
 * tests/e2e/test-flag-dispensa-otp.e2e.test.ts — aqui o repositório é dublê.
 */

const mockUpdateTestFlag = jest.fn();
const mockRecalculateStatus = jest.fn();
const mockRecordFieldChanges = jest.fn();

jest.mock('@shared/logging', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
  reportError: jest.fn(),
}));

jest.mock('../../../infrastructure/WorkerRepository', () => ({
  WorkerRepository: jest.fn().mockImplementation(() => ({
    updateTestFlag: mockUpdateTestFlag,
    recalculateStatus: mockRecalculateStatus,
  })),
}));

jest.mock('../../../infrastructure/WorkerAuditRepository', () => ({
  WorkerAuditRepository: jest.fn().mockImplementation(() => ({ recordFieldChanges: mockRecordFieldChanges })),
  extractWorkerAuditActor: jest.fn().mockReturnValue({ userId: 'admin-uid' }),
}));

import { AdminWorkerTestFlagController } from '../AdminWorkerTestFlagController';
import { Request, Response } from 'express';

const WORKER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function mockReqRes(body: unknown, withUid = true): [Request, Response] {
  const req = {
    params: { id: WORKER_ID },
    body,
    user: withUid ? { uid: 'admin-uid' } : undefined,
  } as unknown as Request;
  const res = {
    json: jest.fn().mockReturnThis(),
    status: jest.fn().mockReturnThis(),
  } as unknown as Response;
  return [req, res];
}

describe('AdminWorkerTestFlagController.updateTestFlag', () => {
  let controller: AdminWorkerTestFlagController;

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new AdminWorkerTestFlagController();
  });

  it('marks a worker as test account (200)', async () => {
    mockUpdateTestFlag.mockResolvedValueOnce({ isTest: true, waiverGranted: false });
    const [req, res] = mockReqRes({ isTest: true });

    await controller.updateTestFlag(req, res);

    expect(mockUpdateTestFlag).toHaveBeenCalledWith(WORKER_ID, true, { source: 'admin_panel', id: 'staff:admin-uid' });
    expect(mockRecalculateStatus).not.toHaveBeenCalled();
    expect(mockRecordFieldChanges).toHaveBeenCalledWith(
      expect.objectContaining({ fields: [{ field: 'isTest', before: null, after: true }] }),
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { isTest: true } });
  });

  it('dispensa de celular gravada agora: recalcula status (TEST_FIXTURE) e audita só o flag', async () => {
    mockUpdateTestFlag.mockResolvedValueOnce({ isTest: true, waiverGranted: true });
    const [req, res] = mockReqRes({ isTest: true });

    await controller.updateTestFlag(req, res);

    expect(mockRecalculateStatus).toHaveBeenCalledWith(WORKER_ID, expect.objectContaining({ flow: 'TEST_FIXTURE' }));
    expect(mockRecordFieldChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        fields: [
          { field: 'isTest', before: null, after: true },
          { field: 'phoneVerificationWaived', before: null, after: true },
        ],
      }),
    );
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { isTest: true } });
  });

  it('unmarks a worker (isTest: false)', async () => {
    mockUpdateTestFlag.mockResolvedValueOnce({ isTest: false, waiverGranted: false });
    const [req, res] = mockReqRes({ isTest: false });

    await controller.updateTestFlag(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, data: { isTest: false } });
  });

  it('returns 400 when isTest is missing', async () => {
    const [req, res] = mockReqRes({});
    await controller.updateTestFlag(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockUpdateTestFlag).not.toHaveBeenCalled();
  });

  it('returns 400 when isTest is not a boolean', async () => {
    const [req, res] = mockReqRes({ isTest: 'yes' });
    await controller.updateTestFlag(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mockUpdateTestFlag).not.toHaveBeenCalled();
  });

  it('returns 401 when there is no authenticated uid', async () => {
    const [req, res] = mockReqRes({ isTest: true }, false);
    await controller.updateTestFlag(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(mockUpdateTestFlag).not.toHaveBeenCalled();
  });

  it('returns 404 when the worker does not exist', async () => {
    mockUpdateTestFlag.mockResolvedValueOnce(null);
    const [req, res] = mockReqRes({ isTest: true });

    await controller.updateTestFlag(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Worker not found' });
  });

  it('returns 500 on database error', async () => {
    mockUpdateTestFlag.mockRejectedValueOnce(new Error('db down'));
    const [req, res] = mockReqRes({ isTest: true });

    await controller.updateTestFlag(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
  });
});
