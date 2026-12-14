/**
 * Porta do Google Directions (T287, card #72): a rota POST /map/corridor recebe o
 * use case pronto — e o adapter real (`GoogleTransitDirections`) só nasce na
 * montagem (`index.ts`). Este teste injeta um STUB e prova 0 chamada real.
 *
 * 💸 Directions custa dinheiro: a chave é setada de propósito para que, se alguém
 * voltar a instanciar o adapter dentro do handler, ele TENTASSE sair — e é o
 * `fetch` espiado (nunca a rede) que acusa. Nada aqui chega ao Google.
 *
 * Morre se: o controller/rota criar `new GoogleTransitDirections()` (ou o use case
 * default) em vez de usar o que veio de fora.
 */
import express from 'express';
import request from 'supertest';

jest.mock('@shared/logging', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: () => ({ info: jest.fn() }) },
  reportError: jest.fn(),
}));

// Pool falso: devolve um ponto para cada leitura (prestador, paciente, linha reta).
jest.mock('@shared/database/DatabaseConnection', () => {
  const query = jest.fn()
    .mockResolvedValueOnce({ rows: [{ lat: '-34.6094', lng: '-58.3923' }] })
    .mockResolvedValueOnce({ rows: [{ lat: '-34.6037', lng: '-58.3816' }] })
    .mockResolvedValueOnce({ rows: [{ m: '1167.4' }] })
    .mockResolvedValue({ rows: [] });
  return { DatabaseConnection: { getInstance: () => ({ getPool: () => ({ query }) }) } };
});

import { Pool } from 'pg';
import { createTransitCorridorRoutes } from '../transitCorridorRoutes';
import { GetTransitCorridorUseCase } from '../../../application/GetTransitCorridorUseCase';
import { GoogleTransitDirections } from '../../../infrastructure/GoogleTransitDirections';

const BODY = {
  country: 'AR',
  workerId: '11111111-1111-4111-8111-111111111111',
  patientAddressId: '22222222-2222-4222-8222-222222222222',
};

const pass = (_req: unknown, _res: unknown, next: () => void) => next();
const permissions = { family: () => ({ require: () => pass }) } as never;

describe('rota /map/corridor — adapter do Google injetado, nunca instanciado no handler', () => {
  const realFetch = global.fetch;
  const fetchSpy = jest.fn().mockRejectedValue(new Error('REDE REAL PROIBIDA NO TESTE'));
  let realTransit: jest.SpyInstance;

  beforeEach(() => {
    process.env.GOOGLE_DIRECTIONS_API_KEY = 'chave-falsa-so-para-armar-o-adapter';
    global.fetch = fetchSpy as unknown as typeof fetch;
    realTransit = jest.spyOn(GoogleTransitDirections.prototype, 'transit');
    fetchSpy.mockClear();
  });

  afterEach(() => {
    global.fetch = realFetch;
    realTransit.mockRestore();
    delete process.env.GOOGLE_DIRECTIONS_API_KEY;
  });

  it('usa o stub injetado e faz 0 chamada ao adapter real / ao Google', async () => {
    const stubTransit = jest.fn().mockResolvedValue([]);
    const pool = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ lat: '-34.6094', lng: '-58.3923' }] })
        .mockResolvedValueOnce({ rows: [{ lat: '-34.6037', lng: '-58.3816' }] })
        .mockResolvedValueOnce({ rows: [{ m: '1167.4' }] })
        .mockResolvedValue({ rows: [] }),
    } as unknown as Pool;
    const useCase = new GetTransitCorridorUseCase(pool, { transit: stubTransit });

    const app = express().use(express.json()).use('/api/admin', createTransitCorridorRoutes(pass, permissions, useCase));
    const res = await request(app).post('/api/admin/map/corridor').send(BODY);

    expect(res.status).toBe(200);
    expect(res.body.data.outcome).toBe('sem_ruta');
    expect(stubTransit).toHaveBeenCalledTimes(1);       // o stub foi o usado
    expect(realTransit).toHaveBeenCalledTimes(0);        // 0 chamada ao adapter real
    expect(fetchSpy).toHaveBeenCalledTimes(0);           // 0 saída para o Google
  });
});
