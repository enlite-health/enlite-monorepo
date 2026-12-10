/** GET /api/worker-applications/prescreening-eligibility — consulta só de leitura (114, T024). Dados inventados. */
const mockQuery = jest.fn();

jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockReturnValue((require('@shared/database/poolMockSupport') as typeof import('@shared/database/poolMockSupport')).poolMockWithConnect(mockQuery)),
    }),
  },
}));

import { Request, Response } from 'express';
import { WorkerApplicationsController } from '../WorkerApplicationsController';
import { EligibilityUnavailableError, type ReadPrescreeningEligibilityUseCase } from '../../../application/ReadPrescreeningEligibilityUseCase';

const JOB = '11111111-1111-4111-8111-111111111111';

function mockReqRes(query: Record<string, unknown>, authUid?: string): [Request, Response] {
  const req = { body: {}, params: {}, query, user: authUid ? { uid: authUid } : undefined, headers: {} } as unknown as Request;
  const res = { json: jest.fn().mockReturnThis(), status: jest.fn().mockReturnThis() } as unknown as Response;
  return [req, res];
}
function mockWorkerFound(workerId = 'worker-uuid-1') {
  mockQuery.mockResolvedValueOnce({
    rows: [{ id: workerId, auth_uid: 'uid-1', email: 'w@test.com', registration_step: 5, phone: '+5491155001122', whatsapp_phone: null, country: 'AR',
      first_name_encrypted: 'enc', last_name_encrypted: 'enc', created_at: new Date(), updated_at: new Date() }],
  });
}
function build(execute: jest.Mock) {
  return new WorkerApplicationsController({ execute } as unknown as ReadPrescreeningEligibilityUseCase);
}

describe('WorkerApplicationsController.prescreeningEligibility', () => {
  beforeEach(() => mockQuery.mockReset());

  it('sem login → 401 e 0 query', async () => {
    const [req, res] = mockReqRes({ jobPostingId: JOB });
    await build(jest.fn()).prescreeningEligibility(req, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(mockQuery).toHaveBeenCalledTimes(0);
  });

  it('jobPostingId ausente → 400', async () => {
    const execute = jest.fn();
    const [req, res] = mockReqRes({}, 'uid-1');
    await build(execute).prescreeningEligibility(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(execute).toHaveBeenCalledTimes(0);
  });

  it('jobPostingId que não é uuid → 400', async () => {
    const execute = jest.fn();
    const [req, res] = mockReqRes({ jobPostingId: 'nao-e-uuid' }, 'uid-1');
    await build(execute).prescreeningEligibility(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(execute).toHaveBeenCalledTimes(0);
  });

  it('prestadora não encontrada → 404', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const execute = jest.fn();
    const [req, res] = mockReqRes({ jobPostingId: JOB }, 'uid-1');
    await build(execute).prescreeningEligibility(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Worker not found' });
    expect(execute).toHaveBeenCalledTimes(0);
  });

  it('feliz → 200 com exatamente { worker, vacancy } vindos do caso de uso, sem envelope', async () => {
    mockWorkerFound('worker-uuid-1');
    const result = { worker: { canApply: false, missingFields: ['phone'] }, vacancy: { accepts: true, reason: 'APPLICABLE' } };
    const execute = jest.fn().mockResolvedValue(result);
    const [req, res] = mockReqRes({ jobPostingId: JOB }, 'uid-1');
    await build(execute).prescreeningEligibility(req, res);
    expect(execute).toHaveBeenCalledWith(expect.anything(), { workerId: 'worker-uuid-1', jobPostingId: JOB });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(result);
  });

  it('EligibilityUnavailableError → 503 com error eligibility_unavailable', async () => {
    mockWorkerFound();
    const execute = jest.fn().mockRejectedValue(new EligibilityUnavailableError('x'));
    const [req, res] = mockReqRes({ jobPostingId: JOB }, 'uid-1');
    await build(execute).prescreeningEligibility(req, res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'eligibility_unavailable' });
  });

  it('erro de banco → 500', async () => {
    mockWorkerFound();
    const execute = jest.fn().mockRejectedValue(new Error('db down'));
    const [req, res] = mockReqRes({ jobPostingId: JOB }, 'uid-1');
    await build(execute).prescreeningEligibility(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
  });
});
