/**
 * CleanupTestFixturesByIdsUseCase.test.ts
 *
 * Cliente gravador: guarda cada SQL enviado e responde rowCount/rows configurados.
 * O que se prova aqui é o CONTRATO do SQL por id (o que o Postgres recebe):
 *   - todo DELETE carrega `is_test = true` E o filtro `IN (<só os ids pedidos>)`;
 *   - filhos antes dos pais (job_postings, workers por último);
 *   - lista vazia nunca vira "tudo" (`AND false`);
 *   - id que não é UUID é recusado antes de qualquer query;
 *   - `remaining` volta o que ainda existe; falha de SQL faz ROLLBACK.
 *   - efeitos externos: GCS do worker e despublicação Talentum da vaga rodam ANTES da transação, só para
 *     id confirmado is_test pelo banco; falha deixa o id vivo (e em `remaining`), nunca engolida;
 *   - `domain_events` do payload (workerId/jobPostingId) some só para id efetivamente apagável.
 * A execução real contra o Postgres é do e2e (docker) e do e2e-prod — não simulada aqui.
 */

import type { Pool, PoolClient } from 'pg';
import { CleanupTestFixturesByIdsUseCase } from '../CleanupTestFixturesByIdsUseCase';

jest.mock('@shared/logging', () => ({
  logger: { child: jest.fn().mockReturnValue({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }) },
  reportError: jest.fn(),
}));

const W1 = '11111111-1111-4111-8111-111111111111';
const W2 = '22222222-2222-4222-8222-222222222222';
const J1 = '33333333-3333-4333-8333-333333333333';
const J2 = '44444444-4444-4444-8444-444444444444';

const rowsOf = (ids: string[] = []) => ({ rows: ids.map((id) => ({ id })), rowCount: 0 });

function makeClient(
  opts: {
    remaining?: { workers?: string[]; jobs?: string[] };
    /** o que o banco confirma is_test/sem alocação (pré-passo) */
    eligible?: { workers?: string[]; jobs?: string[]; talentumJobs?: string[] };
    /** presos por uma fusão (com worker real, ou com a conta absorvida fora do pedido) */
    heldByMerge?: string[];
    failOn?: RegExp;
  } = {},
) {
  const sqls: string[] = [];
  const params: Record<string, unknown[] | undefined> = {};
  const client = {
    release: jest.fn(),
    query: jest.fn(async (sql: string, p?: unknown[]) => {
      const t = sql.trim();
      sqls.push(t);
      params[t] = p;
      if (opts.failOn?.test(t)) throw new Error('boom');
      if (t.startsWith('SELECT jp.id FROM job_postings jp WHERE true')) return rowsOf(opts.remaining?.jobs);
      if (t.startsWith('SELECT w.id FROM workers w WHERE true')) return rowsOf(opts.remaining?.workers);
      if (t.startsWith('SELECT t.id, t.talentum_project_id')) return { rows: (opts.eligible?.talentumJobs ?? []).map((id) => ({ id, talentum_project_id: `proj-${id}` })), rowCount: 0 };
      if (t.startsWith('SELECT jp.id')) return rowsOf(opts.eligible?.jobs);
      if (t.includes('merged_into_id = w.id')) return rowsOf((p?.[0] as string[]).filter((id) => !opts.heldByMerge?.includes(id)));
      if (t.startsWith('SELECT w.id')) return rowsOf(opts.eligible?.workers);
      return { rows: [], rowCount: t.startsWith('DELETE') ? 1 : 0 };
    }),
  };
  const pool = { connect: jest.fn().mockResolvedValue(client) } as unknown as Pool;
  return { pool, client: client as unknown as PoolClient, sqls, params };
}

/** Portas dubladas com registro de ordem: `calls` mostra o que saiu para fora e em que momento (via `sqls.length`). */
function makePorts(sqls: string[], fail: { workers?: string[]; jobs?: string[] } = {}) {
  const calls: Array<{ kind: 'gcs' | 'talentum'; id: string; sqlsSoFar: string[] }> = [];
  const workerObjects = {
    deleteAllObjects: jest.fn(async (id: string) => {
      calls.push({ kind: 'gcs', id, sqlsSoFar: [...sqls] });
      if (fail.workers?.includes(id)) throw new Error('gcs boom');
      return 3;
    }),
  };
  const talentum = {
    unpublish: jest.fn(async (id: string, _projectId: string) => {
      calls.push({ kind: 'talentum', id, sqlsSoFar: [...sqls] });
      if (fail.jobs?.includes(id)) throw new Error('talentum boom');
    }),
  };
  return { calls, workerObjects, talentum };
}

const build = (pool: Pool, sqls: string[], fail?: { workers?: string[]; jobs?: string[] }) => {
  const ports = makePorts(sqls, fail);
  return { ...ports, useCase: new CleanupTestFixturesByIdsUseCase(pool, ports.workerObjects, ports.talentum) };
};

const deletes = (sqls: string[]) => sqls.filter((s) => s.startsWith('DELETE'));

describe('CleanupTestFixturesByIdsUseCase', () => {
  it('todo DELETE é blindado por is_test e filtrado SÓ pelos ids pedidos', async () => {
    const { pool, sqls } = makeClient();
    await build(pool, sqls).useCase.execute({ workers: [W1, W2], jobPostings: [J1] });

    const d = deletes(sqls);
    expect(d).toHaveLength(9); // 7 filhos + job_postings + workers
    for (const sql of d) {
      expect(sql).toContain('is_test = true');
      expect(sql).toMatch(new RegExp(`IN \\('${W1}', '${W2}'\\)|IN \\('${J1}'\\)`));
    }
    expect(d[7]).toMatch(/^DELETE FROM job_postings jp WHERE jp\.is_test = true[\s\S]*jp\.id IN \('3333/);
    expect(d[8]).toMatch(/^DELETE FROM workers w WHERE w\.is_test = true[\s\S]*w\.id IN \('1111[\s\S]*'2222/);
  });

  it('Talentum: apaga o projeto PELO ID DO PROJETO (vaga soft-deleted não fica presa), sem filtro de deleted_at', async () => {
    const { pool, sqls } = makeClient({ eligible: { jobs: [J1], talentumJobs: [J1] } });
    const b = build(pool, sqls);
    await b.useCase.execute({ workers: [], jobPostings: [J1] });

    expect(b.talentum.unpublish).toHaveBeenCalledWith(J1, `proj-${J1}`);
    const pre = sqls.find((q) => q.startsWith('SELECT t.id, t.talentum_project_id'));
    expect(pre).toBeDefined();
    expect(pre).not.toMatch(/deleted_at/);
  });

  it('ordem: filhos antes dos pais, remaining lido por último e dentro da transação', async () => {
    const { pool, sqls } = makeClient();
    await build(pool, sqls).useCase.execute({ workers: [W1], jobPostings: [J1] });

    const idx = (re: RegExp) => sqls.findIndex((s) => re.test(s));
    expect(sqls.indexOf('BEGIN')).toBeGreaterThanOrEqual(0);
    expect(idx(/^DELETE FROM messaging_outbox/)).toBeLessThan(idx(/^DELETE FROM job_postings/));
    expect(idx(/^DELETE FROM job_postings/)).toBeLessThan(idx(/^DELETE FROM workers/));
    expect(idx(/^DELETE FROM workers/)).toBeLessThan(idx(/^SELECT w\.id FROM workers w WHERE true/));
    expect(idx(/^SELECT w\.id FROM workers w WHERE true/)).toBeLessThan(sqls.indexOf('COMMIT'));
  });

  it('worker preso por uma fusão: nem storage, nem filhos, nem rastro, nem a linha; o outro do pedido sai com o rastro dele', async () => {
    const { pool, sqls, params } = makeClient({ eligible: { workers: [W1, W2] }, heldByMerge: [W1], remaining: { workers: [W1] } });
    const b = build(pool, sqls);
    const res = await b.useCase.execute({ workers: [W1, W2] });

    expect(b.calls.map((c) => c.id)).toEqual([W2]);
    for (const sql of deletes(sqls)) expect(sql).not.toContain(W1);
    const trail = sqls.find((s) => s.includes('DELETE FROM worker_merge_audit'))!;
    expect(params[trail]).toEqual([[W2]]);
    expect(sqls.indexOf(trail)).toBeLessThan(sqls.findIndex((s) => s.startsWith('DELETE FROM workers')));
    expect(res.remaining.workers).toEqual([W1]);
  });

  it('lista vazia nunca vira "tudo": AND false, e nenhum SELECT de remaining', async () => {
    const { pool, sqls } = makeClient();
    await build(pool, sqls).useCase.execute({});

    for (const sql of deletes(sqls)) expect(sql).toContain('AND false');
    expect(sqls.some((s) => s.startsWith('SELECT'))).toBe(false);
  });

  it('devolve remaining com o que ainda existe', async () => {
    const { pool, sqls } = makeClient({ remaining: { workers: [W2], jobs: [] } });
    const res = await build(pool, sqls).useCase.execute({ workers: [W1, W2], jobPostings: [J1] });

    expect(res.remaining).toEqual({ jobPostings: [], workers: [W2] });
    expect(res.deleted.workers).toBe(1);
  });

  it('recusa id que não é UUID antes de abrir transação (sem injeção por id)', async () => {
    const { pool } = makeClient();
    await expect(
      build(pool, []).useCase.execute({ workers: [`${W1}') OR true --`] }),
    ).rejects.toThrow('id não é UUID');
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it('erro de SQL faz ROLLBACK, libera a conexão e propaga (não engole)', async () => {
    const { pool, client, sqls } = makeClient({ failOn: /^DELETE FROM workers/ });
    await expect(build(pool, sqls).useCase.execute({ workers: [W1] })).rejects.toThrow('boom');

    expect(sqls).toContain('ROLLBACK');
    expect(sqls).not.toContain('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });

  describe('efeitos externos (item 1 GCS, item 2 domain_events, item 3 Talentum)', () => {
    it('GCS: apaga os objetos SÓ do worker confirmado is_test, ANTES da transação, e conta', async () => {
      const { pool, sqls } = makeClient({ eligible: { workers: [W1] } }); // W2 pedido mas o banco NÃO confirma (real/protegido)
      const { useCase, calls, workerObjects } = build(pool, sqls);
      const res = await useCase.execute({ workers: [W1, W2] });

      expect(workerObjects.deleteAllObjects).toHaveBeenCalledTimes(1);
      expect(calls).toEqual([expect.objectContaining({ kind: 'gcs', id: W1 })]);
      expect(calls[0].sqlsSoFar).not.toContain('BEGIN');
      const pre = sqls.find((q) => q.startsWith('SELECT w.id') && q.includes('is_test = true'))!;
      expect(pre).toContain('w.auth_uid <> $1'); // prestadora sintética da Luz fica: o objeto dela também
      expect(res.deleted.gcs_objects).toBe(3);
    });

    it('GCS falha: worker NÃO é apagado (linhas ficam de ponteiro), segue em remaining, o resto do lote segue', async () => {
      const { pool, sqls } = makeClient({ eligible: { workers: [W1, W2] }, remaining: { workers: [W1] } });
      const { useCase } = build(pool, sqls, { workers: [W1] });
      const res = await useCase.execute({ workers: [W1, W2] });

      const d = deletes(sqls);
      const workersDelete = d.find((q) => q.startsWith('DELETE FROM workers'))!;
      const docsDelete = d.find((q) => q.startsWith('DELETE FROM worker_documents'))!;
      for (const q of [workersDelete, docsDelete]) {
        expect(q).toContain(W2);
        expect(q).not.toContain(W1);
      }
      const remainingSql = sqls.find((q) => q.startsWith('SELECT w.id FROM workers w WHERE true'))!;
      expect(remainingSql).toContain(W1); // o bloqueado entra no que se confere
      expect(res.remaining.workers).toEqual([W1]);
      const ev = d.find((q) => q.startsWith('DELETE FROM domain_events'))!;
      expect(ev).toBeDefined();
    });

    it('domain_events: apaga por payload workerId/jobPostingId dos ids apagáveis, dentro da transação e antes dos pais', async () => {
      const { pool, sqls, params } = makeClient({ eligible: { workers: [W1], jobs: [J1] } });
      const res = await build(pool, sqls).useCase.execute({ workers: [W1, W2], jobPostings: [J1] });

      const ev = sqls.find((q) => q.startsWith('DELETE FROM domain_events'))!;
      expect(ev).toContain("payload->>'workerId' = ANY($1::text[])");
      expect(ev).toContain("payload->>'jobPostingId' = ANY($2::text[])");
      expect(params[ev]).toEqual([[W1], [J1]]); // W2 não é apagável: o evento dele fica
      expect(sqls.indexOf('BEGIN')).toBeLessThan(sqls.indexOf(ev));
      expect(sqls.indexOf(ev)).toBeLessThan(sqls.findIndex((q) => q.startsWith('DELETE FROM job_postings')));
      expect(sqls.indexOf(ev)).toBeLessThan(sqls.indexOf('COMMIT'));
      expect(res.deleted.domain_events).toBe(1);
    });

    it('domain_events: nenhum id apagável = nenhum DELETE de eventos (nunca "todos")', async () => {
      const { pool, sqls } = makeClient();
      await build(pool, sqls).useCase.execute({ workers: [W1], jobPostings: [J1] });
      expect(sqls.some((q) => q.startsWith('DELETE FROM domain_events'))).toBe(false);
    });

    it('Talentum: despublica a vaga publicada ANTES da transação, só as confirmadas is_test', async () => {
      const { pool, sqls } = makeClient({ eligible: { talentumJobs: [J1] } });
      const { useCase, calls } = build(pool, sqls);
      await useCase.execute({ jobPostings: [J1, J2] });

      expect(calls).toEqual([expect.objectContaining({ kind: 'talentum', id: J1 })]);
      expect(calls[0].sqlsSoFar).not.toContain('BEGIN');
      const pre = sqls.find((q) => q.includes('talentum_project_id IS NOT NULL'))!;
      expect(pre).toContain('jp.is_test = true');
    });

    it('Talentum falha: a vaga NÃO é apagada (ponteiro fica), segue em remaining, sem apagar o evento dela', async () => {
      const { pool, sqls, params } = makeClient({
        eligible: { talentumJobs: [J1], jobs: [J2] },
        remaining: { jobs: [J1] },
      });
      const res = await build(pool, sqls, { jobs: [J1] }).useCase.execute({ jobPostings: [J1, J2] });

      const jobDelete = deletes(sqls).find((q) => q.startsWith('DELETE FROM job_postings'))!;
      expect(jobDelete).toContain(J2);
      expect(jobDelete).not.toContain(J1);
      const remainingSql = sqls.find((q) => q.startsWith('SELECT jp.id FROM job_postings jp WHERE true'))!;
      expect(remainingSql).toContain(J1);
      expect(res.remaining.jobPostings).toEqual([J1]);
      const ev = sqls.find((q) => q.startsWith('DELETE FROM domain_events'))!;
      expect(params[ev]).toEqual([[], [J2]]);
    });
  });
});
