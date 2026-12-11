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

function makeClient(opts: { remaining?: { workers?: string[]; jobs?: string[] }; failOn?: RegExp } = {}) {
  const sqls: string[] = [];
  const client = {
    release: jest.fn(),
    query: jest.fn(async (sql: string) => {
      const t = sql.trim();
      sqls.push(t);
      if (opts.failOn?.test(t)) throw new Error('boom');
      if (t.startsWith('SELECT jp.id')) return { rows: (opts.remaining?.jobs ?? []).map((id) => ({ id })), rowCount: 0 };
      if (t.startsWith('SELECT w.id')) return { rows: (opts.remaining?.workers ?? []).map((id) => ({ id })), rowCount: 0 };
      return { rows: [], rowCount: t.startsWith('DELETE') ? 1 : 0 };
    }),
  };
  const pool = { connect: jest.fn().mockResolvedValue(client) } as unknown as Pool;
  return { pool, client: client as unknown as PoolClient, sqls };
}

const deletes = (sqls: string[]) => sqls.filter((s) => s.startsWith('DELETE'));

describe('CleanupTestFixturesByIdsUseCase', () => {
  it('todo DELETE é blindado por is_test e filtrado SÓ pelos ids pedidos', async () => {
    const { pool, sqls } = makeClient();
    await new CleanupTestFixturesByIdsUseCase(pool).execute({ workers: [W1, W2], jobPostings: [J1] });

    const d = deletes(sqls);
    expect(d).toHaveLength(9); // 7 filhos + job_postings + workers
    for (const sql of d) {
      expect(sql).toContain('is_test = true');
      expect(sql).toMatch(new RegExp(`IN \\('${W1}', '${W2}'\\)|IN \\('${J1}'\\)`));
    }
    expect(d[7]).toMatch(/^DELETE FROM job_postings jp WHERE jp\.is_test = true[\s\S]*jp\.id IN \('3333/);
    expect(d[8]).toMatch(/^DELETE FROM workers w WHERE w\.is_test = true[\s\S]*w\.id IN \('1111[\s\S]*'2222/);
  });

  it('ordem: filhos antes dos pais, remaining lido por último e dentro da transação', async () => {
    const { pool, sqls } = makeClient();
    await new CleanupTestFixturesByIdsUseCase(pool).execute({ workers: [W1], jobPostings: [J1] });

    const idx = (re: RegExp) => sqls.findIndex((s) => re.test(s));
    expect(sqls[0]).toBe('BEGIN');
    expect(idx(/^DELETE FROM messaging_outbox/)).toBeLessThan(idx(/^DELETE FROM job_postings/));
    expect(idx(/^DELETE FROM job_postings/)).toBeLessThan(idx(/^DELETE FROM workers/));
    expect(idx(/^DELETE FROM workers/)).toBeLessThan(idx(/^SELECT w\.id/));
    expect(idx(/^SELECT w\.id/)).toBeLessThan(sqls.indexOf('COMMIT'));
  });

  it('lista vazia nunca vira "tudo": AND false, e nenhum SELECT de remaining', async () => {
    const { pool, sqls } = makeClient();
    await new CleanupTestFixturesByIdsUseCase(pool).execute({});

    for (const sql of deletes(sqls)) expect(sql).toContain('AND false');
    expect(sqls.some((s) => s.startsWith('SELECT'))).toBe(false);
  });

  it('devolve remaining com o que ainda existe', async () => {
    const { pool } = makeClient({ remaining: { workers: [W2], jobs: [] } });
    const res = await new CleanupTestFixturesByIdsUseCase(pool).execute({ workers: [W1, W2], jobPostings: [J1] });

    expect(res.remaining).toEqual({ jobPostings: [], workers: [W2] });
    expect(res.deleted.workers).toBe(1);
  });

  it('recusa id que não é UUID antes de abrir transação (sem injeção por id)', async () => {
    const { pool } = makeClient();
    await expect(
      new CleanupTestFixturesByIdsUseCase(pool).execute({ workers: [`${W1}') OR true --`] }),
    ).rejects.toThrow('id não é UUID');
    expect(pool.connect).not.toHaveBeenCalled();
  });

  it('erro de SQL faz ROLLBACK, libera a conexão e propaga (não engole)', async () => {
    const { pool, client, sqls } = makeClient({ failOn: /^DELETE FROM workers/ });
    await expect(new CleanupTestFixturesByIdsUseCase(pool).execute({ workers: [W1] })).rejects.toThrow('boom');

    expect(sqls).toContain('ROLLBACK');
    expect(sqls).not.toContain('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });
});
