/**
 * Card #42a (S42.qa.1) — auditoria INDEPENDENTE do comparador do Parallel Run: 8 mutantes do corpo B em relação ao A
 * (cada um DEVE dar divergencias >= 1), auditoria da lista de campos ignorados e sentinela de log sem corpo.
 * Escrito a partir do contrato do card, não do teste do implementador. Dados sintéticos; sem rede real.
 */
import { randomUUID } from 'crypto';
import express from 'express';
import request from 'supertest';
import { logger } from '../../logging/Logger';
import { routeOwnership, type OwnershipRoute } from '../routeOwnership';
import { compareResponses, type RemoteSide } from '../parallelRunCompare';
import { NORMALIZATION, validateNormalization, type NormalizationTable, type RouteNormalization } from '../parallelRunNormalization';

const raw = (text: string, status = 200): RemoteSide => ({ status, contentType: 'application/json; charset=utf-8', body: Buffer.from(text) });
const side = (body: unknown, status = 200): RemoteSide => raw(JSON.stringify(body), status);

// Rota com regra REAL de produção do comparador: 1 campo volátil declarado (`updated_at`) e SEM `unordered`.
const RULE_SEM_UNORDERED: RouteNormalization = { version: 1, ignore: [{ path: 'items.updated_at', motivo: 'carimbo gerado na resposta' }] };

const A = {
  total: 2,
  nota: 'x',
  opcional: 'presente',
  vazio: null,
  items: [
    { id: 'a1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', preco: 10 },
    { id: 'a2', created_at: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', preco: 20 },
  ],
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe('controle: A contra A (o instrumento não acusa à toa)', () => {
  it('idêntico, com e sem regra → divergencias 0 e hash igual', () => {
    expect(compareResponses(side(A), side(A))).toEqual({ divergencias: 0, bodiesEqual: true });
    expect(compareResponses(side(A), side(A), RULE_SEM_UNORDERED)).toEqual({ divergencias: 0, bodiesEqual: true });
  });
  it('controle da regra: updated_at DECLARADO volátil muda e NÃO diverge (a regra está viva)', () => {
    const b = clone(A);
    b.items[0].updated_at = '2030-12-31T23:59:59Z';
    expect(compareResponses(side(A), side(b), RULE_SEM_UNORDERED).divergencias).toBe(0);
  });
});

describe('8 mutantes do corpo B (cada um >= 1 divergência)', () => {
  const rodar = (b: unknown, status = 200) => compareResponses(side(A), side(b, status), RULE_SEM_UNORDERED);

  it('M1 campo alterado', () => {
    const b = clone(A); b.nota = 'y';
    const r = rodar(b);
    expect(r.divergencias).toBeGreaterThanOrEqual(1);
    expect(r.bodiesEqual).toBe(false);
  });

  it('M2 campo removido (de topo e dentro de elemento de array)', () => {
    const b1 = clone(A) as Record<string, unknown>; delete b1.opcional;
    expect(rodar(b1).divergencias).toBeGreaterThanOrEqual(1);
    const b2 = clone(A); delete (b2.items[1] as Record<string, unknown>).preco;
    expect(rodar(b2).divergencias).toBeGreaterThanOrEqual(1);
  });

  it('M3 null × ausente (nos dois sentidos)', () => {
    const semVazio = clone(A) as Record<string, unknown>; delete semVazio.vazio; // A tem vazio:null, B não tem a chave
    expect(rodar(semVazio).divergencias).toBeGreaterThanOrEqual(1);
    expect(compareResponses(side(semVazio), side(A), RULE_SEM_UNORDERED).divergencias).toBeGreaterThanOrEqual(1);
    expect(rodar({ ...clone(A), vazio: 'algo' }).divergencias).toBeGreaterThanOrEqual(1);
  });

  it('M4 ordem de array em rota SEM `unordered`', () => {
    const b = clone(A); b.items.reverse();
    const r = rodar(b);
    expect(r.divergencias).toBeGreaterThanOrEqual(1);
    expect(r.bodiesEqual).toBe(false);
    // e no array raiz, sem regra nenhuma
    expect(compareResponses(side([1, 2, 3]), side([3, 2, 1])).divergencias).toBeGreaterThanOrEqual(1);
  });

  it('M5a tipo: número 1 × string "1" e "1.0" × 1', () => {
    expect(compareResponses(side({ n: 1 }), side({ n: '1' })).divergencias).toBeGreaterThanOrEqual(1);
    expect(compareResponses(side({ n: 1 }), side({ n: '1.0' })).divergencias).toBeGreaterThanOrEqual(1);
    expect(compareResponses(side({ n: 1 }), side({ n: true })).divergencias).toBeGreaterThanOrEqual(1);
  });

  // DEFEITO REGISTRADO (relatado, não consertado): o literal JSON `1.0` e `1` viram o mesmo number no JSON.parse, então o
  // comparador os considera iguais (divergencias 0). `it.failing` = este teste PASSA enquanto o mutante escapa; quando
  // o comparador passar a distingui-los, ele fica vermelho e deve ser trocado por `it`.
  it.failing('M5b literal 1.0 × 1 (texto do JSON) deveria divergir — ESCAPA hoje', () => {
    expect(compareResponses(raw('{"n":1.0}'), raw('{"n":1}')).divergencias).toBeGreaterThanOrEqual(1);
  });

  it('M6 timestamp diferente em campo NÃO declarado volátil (created_at) com updated_at declarado', () => {
    const b = clone(A); b.items[0].created_at = '2031-05-05T05:05:05Z';
    const r = rodar(b);
    expect(r.divergencias).toBeGreaterThanOrEqual(1);
    expect(r.bodiesEqual).toBe(false);
    // timestamp em campo de topo também
    expect(compareResponses(side({ gerado_em: 't1' }), side({ gerado_em: 't2' }), RULE_SEM_UNORDERED).divergencias).toBeGreaterThanOrEqual(1);
  });

  it('M7 id novo num array (elemento a mais, e elemento trocado)', () => {
    const mais = clone(A); mais.items.push({ id: 'a3', created_at: 'c', updated_at: 'u', preco: 30 });
    expect(rodar(mais).divergencias).toBeGreaterThanOrEqual(1);
    expect(compareResponses(side(mais), side(A), RULE_SEM_UNORDERED).divergencias).toBeGreaterThanOrEqual(1);
    const trocado = clone(A); trocado.items[1].id = 'zzz';
    expect(rodar(trocado).divergencias).toBeGreaterThanOrEqual(1);
    // mesmo com `unordered` declarado, id novo continua divergindo
    const un: RouteNormalization = { ...RULE_SEM_UNORDERED, unordered: ['items'] };
    expect(compareResponses(side(A), side(mais), un).divergencias).toBeGreaterThanOrEqual(1);
    expect(compareResponses(side(A), side(trocado), un).divergencias).toBeGreaterThanOrEqual(1);
  });

  it('M8 status HTTP diferente com corpo idêntico', () => {
    const r = rodar(clone(A), 500);
    expect(r.divergencias).toBeGreaterThanOrEqual(1);
    expect(r.bodiesEqual).toBe(true); // só o status diverge: o corpo é o mesmo
    expect(compareResponses(side(A, 200), side(A, 404)).divergencias).toBeGreaterThanOrEqual(1);
  });
});

describe('auditoria da lista de campos ignorados (NORMALIZATION)', () => {
  // Heurística: nome de campo clínico/de negócio que NUNCA pode ser ignorado. Controle abaixo prova que ela acha.
  const CLINICO = /(diagn|cid|patolog|medic|prescri|sintom|evolu|informe|relat|observ|nota_clin|tratament|alergia|dose|terap|queixa|historia|anamnes|nombre|name|dni|cpf|phone|telefone|email)/i;
  const motivoOk = (m: string): boolean => m.trim().length >= 8;
  const auditar = (t: NormalizationTable): string[] =>
    Object.entries(t).flatMap(([rota, r]) => r.ignore.flatMap((f) => [
      ...(!motivoOk(f.motivo) ? [`${rota} :: ${f.path} sem motivo`] : []),
      ...(CLINICO.test(f.path) ? [`${rota} :: ${f.path} parece campo clínico/PII`] : []),
    ]));

  it('CONTROLE: o auditor ACHA campo clínico e motivo vazio numa tabela sabotada (>= 1)', () => {
    const ruim: NormalizationTable = { 'GET /x': { version: 1, ignore: [{ path: 'items.diagnostico', motivo: 'gerado' }, { path: 'a.updated_at', motivo: '' }] } };
    expect(auditar(ruim).length).toBeGreaterThanOrEqual(2);
    expect(() => validateNormalization(ruim)).toThrow(/sem motivo/);
  });

  it('produção: toda entrada de NORMALIZATION tem motivo, 0 campo clínico/PII (n campos ignorados reportado)', () => {
    const total = Object.values(NORMALIZATION).reduce((n, r) => n + r.ignore.length, 0);
    expect(() => validateNormalization(NORMALIZATION)).not.toThrow();
    expect(auditar(NORMALIZATION)).toEqual([]);
    // Contagem zero = "nada a auditar", não "auditado": registra o n para o relatório (hoje a tabela está vazia por desenho).
    process.stdout.write(`[S42.qa.1] NORMALIZATION: rotas=${Object.keys(NORMALIZATION).length} campos_ignorados=${total}\n`);
  });
});

describe('log sem corpo: X-SENTINELA 0 com controle >= 1', () => {
  const BASE = 'https://other-service.example.test';
  const ROTAS: OwnershipRoute[] = [{ method: 'GET', path: '/api/things/:thingId', owner: 'thing', parallelRun: 'other-service' }];

  it('sentinela em corpo A, corpo B, header de A, header de B, query e header do request → 0 no logger inteiro; linha existe', async () => {
    const sentinela = `X-SENTINELA-${randomUUID()}`;
    const spies = (['info', 'warn', 'error', 'debug'] as const).map((l) => jest.spyOn(logger, l).mockImplementation((() => undefined) as never));
    try {
      const app = express();
      app.use(routeOwnership({
        routes: ROTAS,
        upstreamUrl: () => BASE,
        idTokenHeaders: async () => ({ Authorization: 'Bearer t' }),
        fetchImpl: (async () => new Response(JSON.stringify({ nota: sentinela, v: 'b' }), { status: 200, headers: { 'content-type': 'application/json', 'x-sentinela': sentinela } })) as unknown as typeof fetch,
      }));
      app.get('/api/things/:thingId', (_req, res) => { res.setHeader('x-sentinela', sentinela); res.json({ nota: sentinela, v: 'a' }); });
      const res = await request(app).get(`/api/things/abc-1?q=${sentinela}`).set('x-sentinela', sentinela).set('Authorization', `Bearer ${sentinela}`);
      expect(res.text).toContain(sentinela);
      const t0 = Date.now();
      while (!spies.some((s) => s.mock.calls.length > 0)) { if (Date.now() - t0 > 2000) throw new Error('timeout esperando o log'); await new Promise((r) => setTimeout(r, 5)); }
      const tudo = JSON.stringify(spies.map((s) => s.mock.calls));
      expect(tudo).toContain('parallel_run_comparado'); // a linha existe (0 não é "não loguei")
      expect(tudo.split(sentinela).length - 1).toBe(0);
    } finally { spies.forEach((s) => s.mockRestore()); }
  });

  it('CONTROLE: o mesmo detector, sobre um log que grava corpo/query, acha a sentinela (>= 1)', async () => {
    const sentinela = `X-SENTINELA-${randomUUID()}`;
    const sink: string[] = [];
    const app = express();
    app.use(routeOwnership({
      routes: ROTAS,
      upstreamUrl: () => BASE,
      idTokenHeaders: async () => ({ Authorization: 'Bearer t' }),
      fetchImpl: (async () => new Response(JSON.stringify({ nota: sentinela }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch,
      parallelLog: (e) => { sink.push(JSON.stringify({ ...e, corpo: { nota: sentinela }, query: `q=${sentinela}` })); },
    }));
    app.get('/api/things/:thingId', (_req, res) => res.json({ nota: 'a' }));
    await request(app).get(`/api/things/abc-1?q=${sentinela}`).set('Authorization', 'Bearer user-token');
    const t0 = Date.now();
    while (sink.length === 0) { if (Date.now() - t0 > 2000) throw new Error('timeout esperando o log'); await new Promise((r) => setTimeout(r, 5)); }
    expect(sink.join('').split(sentinela).length - 1).toBeGreaterThanOrEqual(1);
  });
});
