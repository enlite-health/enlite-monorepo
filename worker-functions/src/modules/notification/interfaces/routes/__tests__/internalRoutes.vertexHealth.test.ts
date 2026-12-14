/**
 * T287 (rota #426, GET /api/internal/vertex-health) — porta do Vertex AI (Gemini).
 * A sonda chega de fora (composition root passa `pingVertex`); o teste injeta stub e prova
 * que o handler chama o stub e NUNCA `generateContentVertex` (0 chamada real).
 */
const mockGenerateContentVertex = jest.fn();
jest.mock('@modules/integration/infrastructure/vertex-gemini', () => ({
  generateContentVertex: (...args: unknown[]) => mockGenerateContentVertex(...args),
}));
jest.mock('../../middleware/InternalAuthMiddleware', () => ({
  internalAuthMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import express from 'express';
import request from 'supertest';
import { createInternalRoutes } from '../internalRoutes';

function appWith(ping: jest.Mock) {
  const app = express();
  app.use('/api/internal', createInternalRoutes({} as never, ping));
  return app;
}

describe('GET /api/internal/vertex-health — porta do Vertex (T287 #426)', () => {
  beforeEach(() => {
    mockGenerateContentVertex.mockReset();
    jest.spyOn(console, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('200 com o resultado da sonda injetada; 0 chamada real ao Vertex', async () => {
    const ping = jest.fn().mockResolvedValue({ model: 'modelo-stub', ms: 7 });

    const res = await request(appWith(ping)).get('/api/internal/vertex-health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', model: 'modelo-stub', ms: 7 });
    expect(ping).toHaveBeenCalledTimes(1);
    expect(mockGenerateContentVertex).not.toHaveBeenCalled();
  });

  it('503 com a mensagem do erro quando a sonda injetada falha (mesmo tratamento de antes)', async () => {
    const ping = jest.fn().mockRejectedValue(new Error('falha-sintetica'));

    const res = await request(appWith(ping)).get('/api/internal/vertex-health');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'error', error: 'falha-sintetica' });
    expect(mockGenerateContentVertex).not.toHaveBeenCalled();
  });
});
