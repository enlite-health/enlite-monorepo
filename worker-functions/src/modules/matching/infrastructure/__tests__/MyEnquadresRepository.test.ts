import type { PoolClient } from 'pg';
import { MyEnquadresRepository } from '../MyEnquadresRepository';

// O helper vira um marcador: o SQL das rotas tem de conter O QUE O HELPER DEVOLVE (dono único, DF-6), não uma cópia do predicado.
jest.mock('../activeEnquadreParticipation', () => ({ activeEnquadreParticipationSql: (a: string) => `${a}.__PREDICADO_DO_HELPER__` }));

const fake = () => {
  const query = jest.fn().mockResolvedValue({ rows: [] });
  return { query, client: { query } as unknown as PoolClient };
};
const sqlOf = (q: jest.Mock) => String(q.mock.calls[0][0]).replace(/\s+/g, ' ');

describe('MyEnquadresRepository (spec 119 §9.2)', () => {
  it('GET: participação ativa vem do helper e o evento não terminou (ends_at > now())', async () => {
    const { query, client } = fake();
    await new MyEnquadresRepository().list(client, 'uid-1');
    const sql = sqlOf(query);
    expect(sql).toContain('ep.__PREDICADO_DO_HELPER__');
    expect(sql).not.toContain('released_at');
    expect(sql).toContain('ev.ends_at > now()');
    expect(sql).toContain('ORDER BY ev.starts_at');
    expect(query.mock.calls[0][1]).toEqual(['uid-1']);
  });

  it('PUT: um único UPDATE ... FROM ... RETURNING, helper único, evento aberto, now() < starts_at (borda estrita)', async () => {
    const { query, client } = fake();
    await new MyEnquadresRepository().respond(client, 'uid-1', 'e-1', 'confirmed');
    const sql = sqlOf(query);
    expect(query).toHaveBeenCalledTimes(1);
    expect(sql).toMatch(/^UPDATE enquadre_event_participants ep SET .* FROM enquadre_events ev WHERE .* RETURNING /);
    expect(sql).toContain('ep.__PREDICADO_DO_HELPER__');
    expect(sql).not.toContain('released_at IS NULL');
    expect(sql).toContain("ev.status = 'open'");
    expect(sql).toContain('now() < ev.starts_at');
    expect(sql).not.toContain('<= ev.starts_at');
    expect(query.mock.calls[0][1]).toEqual(['uid-1', 'e-1', 'confirmed']);
  });

  it('diagnóstico roda SEM o helper (enxerga participação liberada) e devolve a ordem 1-4', async () => {
    const q = (row: unknown) => ({ query: jest.fn().mockResolvedValue({ rows: row ? [row] : [] }) } as unknown as PoolClient);
    const repo = new MyEnquadresRepository();
    const c = q(null);
    expect(await repo.diagnose(c, 'u', 'e')).toBe('ENQUADRE_NOT_FOUND');
    expect(String((c.query as jest.Mock).mock.calls[0][0])).not.toContain('__PREDICADO_DO_HELPER__');
    expect(await repo.diagnose(q({ status: 'cancelled', released_at: new Date(), started: false }), 'u', 'e')).toBe('ENQUADRE_NOT_OPEN');
    expect(await repo.diagnose(q({ status: 'open', released_at: new Date(), started: true }), 'u', 'e')).toBe('ENQUADRE_NOT_FOUND');
    expect(await repo.diagnose(q({ status: 'open', released_at: null, started: true }), 'u', 'e')).toBe('ENQUADRE_STARTED');
  });
});
