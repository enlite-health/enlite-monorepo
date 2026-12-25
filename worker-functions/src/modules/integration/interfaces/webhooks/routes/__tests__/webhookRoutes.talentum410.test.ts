/**
 * Spec 120 (T906a): a Talentum foi desligada. O webhook responde 410 ANTES do partnerAuth,
 * com ou sem X-Partner-Key — o auth nem chega a ser consultado.
 */
import express from 'express';
import request from 'supertest';

// Os controllers de webhook abrem conexão com o banco no construtor; aqui só a montagem importa.
jest.mock('@modules/notification/interfaces/controllers/TwilioWebhookController', () => ({ TwilioWebhookController: class {} }));
jest.mock('@shared/database/DatabaseConnection', () => ({
  DatabaseConnection: { getInstance: () => ({ getPool: () => ({ query: jest.fn() }) }) },
}));

import { createWebhookRoutes } from '../webhookRoutes';

describe('POST /talentum/prescreening — 410 TALENTUM_DISABLED', () => {
  const requirePartnerKey = jest.fn(() => (_req: unknown, _res: unknown, next: () => void) => next());
  const app = express().use(express.json());
  app.use('/', createWebhookRoutes({ requirePartnerKey } as never));

  it.each([
    ['sem X-Partner-Key', {}],
    ['com X-Partner-Key', { 'X-Partner-Key': 'qualquer' }],
  ])('%s → 410 e o partnerAuth não é usado', async (_nome, headers) => {
    const res = await request(app).post('/talentum/prescreening').set(headers).send({});
    expect(res.status).toBe(410);
    expect(res.body).toEqual({ success: false, error: 'TALENTUM_DISABLED' });
  });
});
