/**
 * Card #42a (T307a, DS-2.3) — comparador do Parallel Run. Sem rede real: `fetch` e ID token são dublês.
 * O log é lido DEPOIS do `finish` (fire-and-forget), por isso `logged()` espera.
 */
import { randomUUID } from 'crypto';
import express from 'express';
import request from 'supertest';
import { logger } from '../../logging/Logger';
import { routeOwnership, type OwnershipRoute, type RouteOwnershipOptions } from '../routeOwnership';
import type { ParallelRunLogEntry } from '../parallelRun';
import { compareResponses, type RemoteSide } from '../parallelRunCompare';
import { validateNormalization, type NormalizationTable } from '../parallelRunNormalization';

const side = (body: unknown, status = 200): RemoteSide => ({ status, contentType: 'application/json', body: Buffer.from(JSON.stringify(body)) });

describe('compareResponses (puro)', () => {
  it('iguais → divergencias 0 e hash igual', () => {
    const r = compareResponses(side({ a: 1, b: [1, 2] }), side({ b: [1, 2], a: 1 }));
    expect(r).toEqual({ divergencias: 0, bodiesEqual: true });
  });

  it('CONTROLE POSITIVO: 1 campo alterado → divergencias ≥ 1 e hash diferente', () => {
    const r = compareResponses(side({ a: 1, b: 'x' }), side({ a: 1, b: 'y' }));
    expect(r.divergencias).toBeGreaterThanOrEqual(1);
    expect(r.bodiesEqual).toBe(false);
  });

  it('status diferente conta 1 mesmo com corpo igual', () => {
    expect(compareResponses(side({ a: 1 }, 200), side({ a: 1 }, 404)).divergencias).toBe(1);
  });

  it('campo ignorado (com motivo) some dos dois lados; sem a regra a mesma diferença diverge', () => {
    const rule = { version: 1, ignore: [{ path: 'items.generated_at', motivo: 'carimbo gerado na resposta' }] };
    const a = side({ items: [{ id: 1, generated_at: 't1' }] });
    const b = side({ items: [{ id: 1, generated_at: 't2' }] });
    expect(compareResponses(a, b, rule).divergencias).toBe(0);
    expect(compareResponses(a, b).divergencias).toBeGreaterThanOrEqual(1);
  });

  it('dado de negócio que NÃO está na regra continua divergindo', () => {
    const rule = { version: 1, ignore: [{ path: 'items.generated_at', motivo: 'carimbo' }] };
    const r = compareResponses(side({ items: [{ id: 1, generated_at: 't1' }] }), side({ items: [{ id: 2, generated_at: 't2' }] }), rule);
    expect(r.divergencias).toBe(1);
  });

  it('unordered: mesma lista em ordem outra = 0; sem a declaração = ≥ 1; conteúdo outro = ≥ 1 mesmo declarado', () => {
    const rule = { version: 1, ignore: [], unordered: ['items'] };
    const a = side({ items: [{ id: 1 }, { id: 2 }] });
    expect(compareResponses(a, side({ items: [{ id: 2 }, { id: 1 }] }), rule).divergencias).toBe(0);
    expect(compareResponses(a, side({ items: [{ id: 2 }, { id: 1 }] })).divergencias).toBeGreaterThanOrEqual(1);
    expect(compareResponses(a, side({ items: [{ id: 2 }, { id: 3 }] }), rule).divergencias).toBeGreaterThanOrEqual(1);
  });

  it('unordered `$` ordena o array raiz', () => {
    expect(compareResponses(side([3, 1, 2]), side([1, 2, 3]), { version: 1, ignore: [], unordered: ['$'] }).divergencias).toBe(0);
  });

  it('não altera o corpo recebido', () => {
    const a = side({ items: [{ id: 2, t: 1 }, { id: 1, t: 1 }] });
    const before = a.body.toString();
    compareResponses(a, a, { version: 1, ignore: [{ path: 'items.t', motivo: 'm' }], unordered: ['items'] });
    expect(a.body.toString()).toBe(before);
  });

  it('corpo não-JSON compara byte a byte', () => {
    const t = (s: string): RemoteSide => ({ status: 200, contentType: 'text/plain', body: Buffer.from(s) });
    expect(compareResponses(t('ok'), t('ok')).divergencias).toBe(0);
    expect(compareResponses(t('ok'), t('no')).divergencias).toBe(1);
  });
});

describe('validateNormalization', () => {
  it('recusa campo ignorado sem motivo ou version inválida; aceita tabela vazia e completa', () => {
    expect(() => validateNormalization({})).not.toThrow();
    expect(() => validateNormalization({ 'GET /x': { version: 1, ignore: [{ path: 'a', motivo: 'gerado' }] } })).not.toThrow();
    expect(() => validateNormalization({ 'GET /x': { version: 1, ignore: [{ path: 'a', motivo: '  ' }] } })).toThrow(/sem motivo/);
    expect(() => validateNormalization({ 'GET /x': { version: 0, ignore: [] } })).toThrow(/version/);
  });
});

const BASE = 'https://other-service.example.test';
const PARALLEL: OwnershipRoute[] = [
  { method: 'GET', path: '/api/things/:thingId', owner: 'thing', parallelRun: 'other-service' },
  { method: 'POST', path: '/api/things', owner: 'thing', parallelRun: 'other-service' },
  { method: 'GET', path: '/api/moved/:id', owner: 'thing', servedBy: 'other-service', parallelRun: 'other-service' },
];

interface Call { url: string; init: RequestInit & { headers: Record<string, string> } }
type Upstream = (call: Call) => Promise<Response>;
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function build(upstream: Upstream, extra: Partial<RouteOwnershipOptions> = {}, routes = PARALLEL) {
  const calls: Call[] = [];
  const entries: ParallelRunLogEntry[] = [];
  const warns: unknown[] = [];
  const idTokenHeaders = jest.fn(async (aud: string) => ({ Authorization: `Bearer idtoken-for-${aud}` }));
  const app = express();
  app.use(routeOwnership({
    routes,
    upstreamUrl: (s) => (s === 'other-service' ? BASE : undefined),
    idTokenHeaders,
    fetchImpl: (async (url: string, init: Call['init']) => { calls.push({ url, init }); return upstream({ url, init }); }) as unknown as typeof fetch,
    log: (e) => warns.push(e),
    parallelLog: (e) => entries.push(e),
    ...extra,
  }));
  app.get('/api/things/:thingId', (req, res) => res.json({ from: 'monolith', thingId: req.params.thingId, n: 1 }));
  app.post('/api/things', (_req, res) => res.status(201).json({ from: 'monolith' }));
  app.get('/api/moved/:id', (_req, res) => res.json({ from: 'monolith' }));
  return { app, calls, entries, warns, idTokenHeaders };
}

async function until(pred: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) { if (Date.now() - t0 > ms) throw new Error('timeout esperando o log'); await new Promise((r) => setTimeout(r, 5)); }
}

describe('Parallel Run no routeOwnership', () => {
  it('iguais: serve o monólito, chama o serviço com ID token e loga divergencias 0 (ids do path, sem corpo)', async () => {
    const { app, calls, entries, idTokenHeaders } = build(async () => json({ from: 'monolith', thingId: 'abc-1', n: 1 }));
    const res = await request(app).get('/api/things/abc-1?q=segredo').set('Authorization', 'Bearer user-token');
    expect(res.status).toBe(200);
    expect(res.body.from).toBe('monolith');
    await until(() => entries.length === 1);
    expect(entries[0]).toEqual({
      event: 'parallel_run_comparado', method: 'GET', route: '/api/things/:thingId', candidate: 'other-service',
      status_a: 200, status_b: 200, bodies_equal: true, divergencias: 0, resource_ids: { thingId: 'abc-1' }, normalization_version: null,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/api/things/abc-1?q=segredo`);
    expect(idTokenHeaders).toHaveBeenCalledWith(BASE);
    expect(calls[0].init.headers.authorization).toBe(`Bearer idtoken-for-${BASE}`);
    expect(calls[0].init.headers['x-forwarded-authorization']).toBe('Bearer user-token');
  });

  it('CONTROLE POSITIVO: serviço devolve 1 campo alterado → divergencias ≥ 1', async () => {
    const { app, entries } = build(async () => json({ from: 'monolith', thingId: 'abc-1', n: 2 }));
    await request(app).get('/api/things/abc-1').set('Authorization', 'Bearer user-token');
    await until(() => entries.length === 1);
    expect(entries[0].divergencias).toBeGreaterThanOrEqual(1);
    expect(entries[0].bodies_equal).toBe(false);
  });

  it('regra da rota (versionada) é aplicada e a versão vai no log', async () => {
    const table: NormalizationTable = { 'GET /api/things/:thingId': { version: 3, ignore: [{ path: 'n', motivo: 'contador gerado na resposta' }] } };
    const { app, entries } = build(async () => json({ from: 'monolith', thingId: 'abc-1', n: 999 }), { parallelNormalization: table });
    await request(app).get('/api/things/abc-1').set('Authorization', 'Bearer user-token');
    await until(() => entries.length === 1);
    expect(entries[0]).toMatchObject({ divergencias: 0, bodies_equal: true, normalization_version: 3 });
  });

  it('tabela de normalização inválida derruba o boot (campo ignorado sem motivo)', () => {
    expect(() => build(async () => json({}), { parallelNormalization: { 'GET /x': { version: 1, ignore: [{ path: 'a', motivo: '' }] } } })).toThrow(/sem motivo/);
  });

  it('log sem corpo: sentinela no corpo e no header de AMBOS e no request → 0 ocorrências em TODO log (default logger incluso)', async () => {
    const sentinela = `X-SENTINELA-${randomUUID()}`;
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((l) => jest.spyOn(logger, l).mockImplementation((() => undefined) as never));
    try {
      const calls: Call[] = [];
      const app = express();
      const idTokenHeaders = async () => ({ Authorization: 'Bearer t' });
      app.use(routeOwnership({
        routes: PARALLEL, upstreamUrl: () => BASE, idTokenHeaders,
        // sem `log`/`parallelLog`: exercita o caminho DEFAULT (logger real)
        fetchImpl: (async (url: string, init: Call['init']) => {
          calls.push({ url, init });
          return new Response(JSON.stringify({ nota: sentinela, v: 'b' }), { status: 200, headers: { 'content-type': 'application/json', 'x-sentinela': sentinela } });
        }) as unknown as typeof fetch,
      }));
      app.get('/api/things/:thingId', (_req, res) => { res.setHeader('x-sentinela', sentinela); res.json({ nota: sentinela, v: 'a' }); });
      const res = await request(app).get('/api/things/abc-1').set('Authorization', 'Bearer user-token').set('x-sentinela', sentinela);
      expect(res.text).toContain(sentinela); // o monólito segue devolvendo o corpo inteiro ao cliente
      await until(() => spies[0].mock.calls.length === 1);
      const tudo = JSON.stringify(spies.map((s) => s.mock.calls));
      expect(tudo.split(sentinela).length - 1).toBe(0);
      expect(tudo).toContain('parallel_run_comparado'); // a linha existe (não é 0 por não ter logado nada)
      expect(JSON.stringify(calls[0].init.headers)).toContain(sentinela); // e o header do request chegou ao serviço
    } finally { spies.forEach((s) => s.mockRestore()); }
  });

  it('CONTROLE do detector: um log que grava o corpo ACHA a sentinela (≥ 1)', async () => {
    const sentinela = `X-SENTINELA-${randomUUID()}`;
    const sink: string[] = [];
    const bodyB = { nota: sentinela, v: 'b' };
    const { app, entries } = build(async () => json(bodyB), { parallelLog: (e) => { entries.push(e); sink.push(JSON.stringify({ ...e, corpo: bodyB })); } });
    await request(app).get('/api/things/abc-1').set('Authorization', 'Bearer user-token');
    await until(() => sink.length === 1);
    expect(sink.join('').split(sentinela).length - 1).toBeGreaterThanOrEqual(1);
  });

  it('serviço lento: a resposta do monólito NÃO espera o timeout e a linha registra status_b=timeout', async () => {
    const hang: Upstream = ({ init }) => new Promise((_, reject) => {
      (init.signal as AbortSignal).addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })));
    });
    const { app, entries } = build(hang, { parallelTimeoutMs: 1500 });
    const t0 = Date.now();
    const res = await request(app).get('/api/things/abc-1').set('Authorization', 'Bearer user-token');
    const elapsed = Date.now() - t0;
    expect(res.status).toBe(200);
    expect(elapsed).toBeLessThan(700);
    expect(entries).toHaveLength(0); // ainda pendente: o log só sai depois do timeout
    await until(() => entries.length === 1, 4000);
    expect(entries[0]).toMatchObject({ status_a: 200, status_b: 'timeout', bodies_equal: null, divergencias: null });
  });

  it('serviço caído: monólito responde normal e a linha registra status_b=erro', async () => {
    const { app, entries } = build(async () => { throw new TypeError('fetch failed'); });
    const res = await request(app).get('/api/things/abc-1').set('Authorization', 'Bearer user-token');
    expect(res.status).toBe(200);
    await until(() => entries.length === 1);
    expect(entries[0]).toMatchObject({ status_b: 'erro', bodies_equal: null, divergencias: null });
  });

  it('sem ID token → status_b=erro e o serviço não é chamado', async () => {
    const { app, entries, calls } = build(async () => json({}), { idTokenHeaders: async () => { throw new Error('sem adc'); } });
    const res = await request(app).get('/api/things/abc-1').set('Authorization', 'Bearer user-token');
    expect(res.status).toBe(200);
    await until(() => entries.length === 1);
    expect(entries[0].status_b).toBe('erro');
    expect(calls).toHaveLength(0);
  });

  it('param que não parece id não vai ao log', async () => {
    const { app, entries } = build(async () => json({}));
    await request(app).get('/api/things/' + encodeURIComponent('Maria Silva')).set('Authorization', 'Bearer user-token');
    await until(() => entries.length === 1);
    expect(entries[0].resource_ids).toEqual({});
  });

  it('parallelRun em rota não-GET: monólito serve, serviço NÃO é chamado, aviso no boot', async () => {
    const { app, calls, entries, warns } = build(async () => json({}));
    const res = await request(app).post('/api/things').send({ a: 1 });
    expect(res.status).toBe(201);
    expect(calls).toHaveLength(0);
    expect(entries).toHaveLength(0);
    expect(warns).toContainEqual(expect.objectContaining({ event: 'route_ownership_parallel_run_so_get', route: '/api/things' }));
  });

  it('servedBy ≠ monolith vence o parallelRun: sem comparação sombra e sem proxy aqui (o proxy é o gate depois da auth, D948)', async () => {
    const { app, entries, calls } = build(async () => json({ from: 'service' }));
    const res = await request(app).get('/api/moved/9').set('Authorization', 'Bearer user-token');
    expect(res.body.from).toBe('monolith');
    expect(calls).toHaveLength(0);
    expect(entries).toHaveLength(0);
  });

  it('serviço sem URL configurada: monólito serve, nada é chamado, aviso uma vez', async () => {
    const { app, calls, warns, entries } = build(async () => json({}), { upstreamUrl: () => undefined });
    await request(app).get('/api/things/a').set('Authorization', 'Bearer user-token');
    await request(app).get('/api/things/b').set('Authorization', 'Bearer user-token');
    expect(calls).toHaveLength(0);
    expect(entries).toHaveLength(0);
    expect(warns.filter((w) => (w as { event: string }).event === 'route_ownership_sem_upstream')).toHaveLength(1);
  });
});
