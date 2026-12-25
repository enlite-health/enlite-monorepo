/**
 * POST /api/internal/prescreening/reminders — DF-7 (spec 123 T053): o lembrete antigo foi desligado. A rota segue de pé só para
 * não quebrar task já enfileirada: guarda de serviço + corpo válido → 204 sem efeito (o sender NUNCA é chamado). Dados inventados.
 */
const mockVerify = jest.fn();
jest.mock('google-auth-library', () => ({ OAuth2Client: jest.fn().mockImplementation(() => ({ verifyIdToken: mockVerify })) }));

import express from 'express';
import request from 'supertest';
import { createPrescreeningReminderInternalRoutes } from '../prescreeningReminderInternalRoutes';

const SA = 'prescreening-inventada@p-inventado.iam.gserviceaccount.com';
const PATH = '/api/internal/prescreening/reminders';
const BODY = { sessionId: '11111111-1111-4111-8111-111111111111', workerId: '22222222-2222-4222-8222-222222222222', jobPostingId: '33333333-3333-4333-8333-333333333333', whatsapp_allowed: true };

const execute = jest.fn();
const env = { ...process.env };
const app = () => {
  const a = express();
  a.use(express.json());
  a.use('/api/internal', createPrescreeningReminderInternalRoutes({ execute }));
  return a;
};

describe('POST /api/internal/prescreening/reminders (desligada, DF-7)', () => {
  beforeAll(() => {
    process.env.PRESCREENING_ALLOWED_SAS = SA;
    process.env.CLOUD_RUN_SERVICE_URL = 'https://wf-inventado.example.test';
    mockVerify.mockResolvedValue({ getPayload: () => ({ email: SA, email_verified: true }) });
  });
  beforeEach(() => execute.mockReset());
  afterAll(() => { process.env = env; });

  it('corpo válido de SA permitida → 204 e o sender nunca é chamado', async () => {
    const res = await request(app()).post(PATH).set('Authorization', 'Bearer oidc-inventado').send(BODY);
    expect(res.status).toBe(204);
    expect(execute).not.toHaveBeenCalled();
  });

  it('sem token → 403 e corpo inválido → 400 (a guarda e a validação continuam)', async () => {
    expect((await request(app()).post(PATH).send(BODY)).status).toBe(403);
    expect((await request(app()).post(PATH).set('Authorization', 'Bearer oidc-inventado').send({ workerId: 'nao-uuid' })).status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });
});
