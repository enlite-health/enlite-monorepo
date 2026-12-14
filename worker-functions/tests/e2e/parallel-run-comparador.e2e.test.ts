/**
 * Card #42a — Parallel Run pela borda HTTP, SEM dublê do candidato.
 *
 * O candidato é um servidor HTTP local de verdade (porta efêmera); o `routeOwnership` é o middleware real, montado numa
 * `express()` do teste com uma rota GET marcada `parallelRun` (injeção por `opts.routes`, sem `ownership.json`). O único
 * ponto injetado é o provedor de ID token (`idTokenHeaders`), para não chamar o metadata server do GCP.
 * Prova: (a) o cliente recebe o corpo do monólito intacto; (b) sai 1 linha `parallel_run_comparado` com divergências
 * 0 (igual) ou ≥ 1 (difere); (c) o candidato recebeu a chamada; e a decisão de 14/12: pedido sem `Authorization`
 * não dispara a chamada sombra.
 */
import express from 'express';
import http from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { routeOwnership } from '../../src/shared/http/routeOwnership';
import type { ParallelRunLogEntry } from '../../src/shared/http/parallelRun';

const ROTA = '/api/teste-parallel-run/:itemId';
const MONOLITO_BODY = { origem: 'monolito', itens: [1, 2, 3] };

describe('Parallel Run — borda HTTP com candidato local real', () => {
  let candidate: http.Server;
  let app: express.Express;
  let calls: Array<{ url: string; authorization?: string; forwarded?: string }>;
  let candidateBody: unknown;
  let logs: ParallelRunLogEntry[];

  beforeAll(async () => {
    candidate = http.createServer((req, res) => {
      calls.push({ url: req.url ?? '', authorization: req.headers.authorization, forwarded: req.headers['x-forwarded-authorization'] as string | undefined });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(candidateBody));
    });
    await new Promise<void>((ok) => candidate.listen(0, '127.0.0.1', ok));
  });
  afterAll(async () => { await new Promise<void>((ok) => candidate.close(() => ok())); });

  beforeEach(() => {
    calls = [];
    logs = [];
    candidateBody = MONOLITO_BODY;
    app = express();
    app.use(routeOwnership({
      routes: [{ method: 'GET', path: ROTA, owner: 'teste', parallelRun: 'candidato-teste' }],
      upstreamUrl: (s) => (s === 'candidato-teste' ? `http://127.0.0.1:${(candidate.address() as AddressInfo).port}` : undefined),
      idTokenHeaders: async () => ({ Authorization: 'Bearer id-token-de-teste' }),
      parallelLog: (e) => logs.push(e),
    }));
    app.get(ROTA, (_req, res) => res.json(MONOLITO_BODY));
  });

  const esperaLinha = async (): Promise<void> => {
    for (let i = 0; i < 50 && logs.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
  };
  const naoChegaNada = (): Promise<void> => new Promise((r) => setTimeout(r, 300));

  it('candidato igual: corpo do monólito intacto, 1 linha com divergencias=0 e o candidato foi chamado', async () => {
    const res = await request(app).get('/api/teste-parallel-run/abc-1?q=1').set('Authorization', 'Bearer token-do-usuario');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(MONOLITO_BODY);
    await esperaLinha();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      event: 'parallel_run_comparado', method: 'GET', route: ROTA, candidate: 'candidato-teste',
      status_a: 200, status_b: 200, bodies_equal: true, divergencias: 0, resource_ids: { itemId: 'abc-1' },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: '/api/teste-parallel-run/abc-1?q=1', authorization: 'Bearer id-token-de-teste', forwarded: 'Bearer token-do-usuario' });
  });

  it('candidato diferente: corpo do monólito intacto e a linha acusa divergencias >= 1', async () => {
    candidateBody = { origem: 'candidato', itens: [1, 2, 4] };
    const res = await request(app).get('/api/teste-parallel-run/abc-2').set('Authorization', 'Bearer token-do-usuario');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(MONOLITO_BODY);
    await esperaLinha();
    expect(logs).toHaveLength(1);
    expect(logs[0].bodies_equal).toBe(false);
    expect(logs[0].divergencias).toBeGreaterThanOrEqual(1);
    expect(calls).toHaveLength(1);
  });

  it('pedido anônimo (sem Authorization): monólito responde, candidato NÃO é chamado e nenhuma linha sai', async () => {
    const res = await request(app).get('/api/teste-parallel-run/abc-3');
    expect(res.status).toBe(200);
    expect(res.body).toEqual(MONOLITO_BODY);
    await naoChegaNada();
    expect(calls).toHaveLength(0);
    expect(logs).toHaveLength(0);
  });
});
