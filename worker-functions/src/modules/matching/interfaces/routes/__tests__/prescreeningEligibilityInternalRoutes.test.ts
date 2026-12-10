/**
 * POST /api/internal/prescreening/eligibility — rota de serviço do prescreening-service (spec 114). Pela borda HTTP (supertest):
 * OIDC do Google com SA na allowlist `PRESCREENING_ALLOWED_SAS`; resposta IGUAL à da rota pública para o mesmo worker. Dados inventados.
 */
const mockQuery = jest.fn();
const mockVerify = jest.fn();

jest.mock('google-auth-library', () => ({ OAuth2Client: jest.fn().mockImplementation(() => ({ verifyIdToken: mockVerify })) }));
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: {
    getInstance: jest.fn().mockReturnValue({
      getPool: jest.fn().mockReturnValue((require('@shared/database/poolMockSupport') as typeof import('@shared/database/poolMockSupport')).poolMockWithConnect(mockQuery)),
    }),
  },
}));

import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import type { AuthMiddleware } from '@modules/identity';
import { WorkerApplicationsController } from '../../controllers/WorkerApplicationsController';
import type { ReadPrescreeningEligibilityUseCase } from '../../../application/ReadPrescreeningEligibilityUseCase';
import { createPrescreeningEligibilityInternalRoutes } from '../prescreeningEligibilityInternalRoutes';
import { createWorkerApplicationsRoutes } from '../workerApplicationsRoutes';

const SA = 'prescreening-inventada@p-inventado.iam.gserviceaccount.com';
const UID = 'uid-inventado-1';
const JOB = '11111111-1111-4111-8111-111111111111';
const PATH = '/api/internal/prescreening/eligibility';
const RESULT = { worker: { id: 'worker-uuid-1', canApply: false, missingFields: ['phone'] }, vacancy: { accepts: true, reason: 'APPLICABLE' } };
const WORKER_ROW = {
  id: 'worker-uuid-1', auth_uid: UID, email: 'w@inventado.test', registration_step: 5, phone: '+5491100000000', whatsapp_phone: null, country: 'AR',
  first_name_encrypted: 'enc', last_name_encrypted: 'enc', created_at: new Date(), updated_at: new Date(),
};

// Só o worker de UID existe; qualquer outra consulta volta vazia.
const workerByUid = (_sql: unknown, params?: unknown[]) => Promise.resolve({ rows: params?.includes(UID) ? [WORKER_ROW] : [] });

const execute = jest.fn();
const controller = () => new WorkerApplicationsController({ execute } as unknown as ReadPrescreeningEligibilityUseCase);

function internalApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/internal', createPrescreeningEligibilityInternalRoutes(controller()));
  return app;
}

// Rota pública com o login trocado por um falso que põe `req.user.uid` (o que o requireAuth real faz com o JWT).
function publicApp(uid: string) {
  const pass = (req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user?: { uid: string } }).user = { uid };
    next();
  };
  const auth = { requireAuth: () => pass, requirePermission: () => pass } as unknown as AuthMiddleware;
  const app = express();
  app.use('/api', createWorkerApplicationsRoutes(controller(), auth));
  return app;
}

const oidc = (email: string, verified = true) => mockVerify.mockResolvedValue({ getPayload: () => ({ email, email_verified: verified }) });
const post = (body: unknown, auth = 'Bearer oidc-inventado') => request(internalApp()).post(PATH).set('Authorization', auth).send(body as object);

describe('POST /api/internal/prescreening/eligibility', () => {
  const env = { ...process.env };
  beforeEach(() => {
    mockQuery.mockReset().mockImplementation(workerByUid);
    mockVerify.mockReset();
    execute.mockReset().mockResolvedValue(RESULT);
    process.env.PRESCREENING_ALLOWED_SAS = SA;
    process.env.CLOUD_RUN_SERVICE_URL = 'https://wf-inventado.example.test';
  });
  afterAll(() => void (process.env = env));

  it('sem Authorization → 403 e 0 consulta', async () => {
    const res = await request(internalApp()).post(PATH).send({ uid: UID, jobPostingId: JOB });
    expect(res.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('OIDC que o Google não reconhece → 403', async () => {
    mockVerify.mockRejectedValue(new Error('Wrong recipient'));
    expect((await post({ uid: UID, jobPostingId: JOB })).status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  });

  it('OIDC de SA fora da allowlist, e-mail não verificado ou allowlist vazia → 403', async () => {
    oidc('outra-sa@p-inventado.iam.gserviceaccount.com');
    expect((await post({ uid: UID, jobPostingId: JOB })).status).toBe(403);
    oidc(SA, false);
    expect((await post({ uid: UID, jobPostingId: JOB })).status).toBe(403);
    oidc(SA);
    process.env.PRESCREENING_ALLOWED_SAS = '';
    expect((await post({ uid: UID, jobPostingId: JOB })).status).toBe(403);
    expect(execute).not.toHaveBeenCalled();
  });

  it('a audience exigida é a URL do próprio monólito (CLOUD_RUN_SERVICE_URL)', async () => {
    oidc(SA);
    await post({ uid: UID, jobPostingId: JOB });
    expect(mockVerify).toHaveBeenCalledWith({ idToken: 'oidc-inventado', audience: 'https://wf-inventado.example.test' });
  });

  it('SA permitida → 200 com a MESMA resposta da rota pública para o mesmo worker', async () => {
    oidc(SA);
    const internal = await post({ uid: UID, jobPostingId: JOB });
    const pub = await request(publicApp(UID)).get(`/api/worker-applications/prescreening-eligibility?jobPostingId=${JOB}`);
    expect(internal.status).toBe(200);
    expect(pub.status).toBe(200);
    expect(internal.body).toEqual(pub.body);
    expect(internal.body).toEqual(RESULT);
    expect(execute.mock.calls[0][1]).toEqual({ workerId: 'worker-uuid-1', jobPostingId: JOB });
    expect(execute.mock.calls[1][1]).toEqual(execute.mock.calls[0][1]);
  });

  it('worker inexistente → 404 igual ao da rota pública', async () => {
    oidc(SA);
    const internal = await post({ uid: 'uid-sem-cadastro', jobPostingId: JOB });
    const pub = await request(publicApp('uid-sem-cadastro')).get(`/api/worker-applications/prescreening-eligibility?jobPostingId=${JOB}`);
    expect(internal.status).toBe(404);
    expect([pub.status, pub.body]).toEqual([internal.status, internal.body]);
  });

  it('corpo inválido (sem uid, vaga não uuid, campo extra) → 400 sem ecoar o uid', async () => {
    oidc(SA);
    for (const body of [{ jobPostingId: JOB }, { uid: UID, jobPostingId: 'nao-uuid' }, { uid: UID, jobPostingId: JOB, extra: 1 }, { uid: '', jobPostingId: JOB }]) {
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).not.toContain(UID);
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it('erro inesperado → 500 genérico, sem uid na resposta', async () => {
    oidc(SA);
    execute.mockRejectedValue(new Error(`falha com ${UID}`));
    const res = await post({ uid: UID, jobPostingId: JOB });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain(UID);
  });
});
