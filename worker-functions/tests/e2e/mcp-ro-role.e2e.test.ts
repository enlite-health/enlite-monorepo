/**
 * mcp-ro-role.e2e.test.ts @integration — spec 124 (RF-3, CA-4): a role do conector claude.ai é BI.
 *
 * Banco REAL do stack, SEM mock. O teste cria `enlite_mcp_ro` se não existir e chama
 * `iam.mcp_ro_reconcile_grants()` (migration 620) — não depende do script de criação da role.
 * Prova, como `enlite_mcp_ro` (SET LOCAL ROLE a partir do usuário do e2e):
 *   1. dado de negócio e PII em claro são lidos (count em workers, email de workers);
 *   2. coluna clínica de patients é negada pelo BANCO (coluna nomeada e to_jsonb(p));
 *   3. count(*) de patients passa: a RLS de país não derruba a role (DF-10/DF-11), sem app.user_country.
 */
import { Pool, PoolClient } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

describe('Role enlite_mcp_ro — BI por revisão de coluna (spec 124) @integration', () => {
  let admin: Pool;

  /** Cada statement na própria transação: um erro aborta a transação e o client volta limpo ao pool. */
  async function asRole(sql: string): Promise<{ rows: Record<string, unknown>[] }> {
    const client: PoolClient = await admin.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE enlite_mcp_ro');
      return await client.query(sql);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    await admin.query(
      `DO $$ BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'enlite_mcp_ro') THEN
           CREATE ROLE enlite_mcp_ro NOLOGIN;
         END IF;
       END $$`,
    );
    await admin.query('SELECT iam.mcp_ro_reconcile_grants()');
  });

  afterAll(async () => {
    await admin.end();
  });

  it('lê negócio e PII em claro: count(*) de workers é número e `SELECT email FROM workers` não dá erro', async () => {
    const n = await asRole('SELECT count(*) AS n FROM workers');
    expect(n.rows[0].n).toMatch(/^\d+$/);
    await expect(asRole('SELECT email FROM workers LIMIT 1')).resolves.toBeDefined();
  });

  it('não lê clínico: `SELECT diagnosis FROM patients` e to_jsonb(p) → permission denied', async () => {
    await expect(asRole('SELECT diagnosis FROM patients LIMIT 1')).rejects.toThrow(/permission denied/);
    await expect(asRole('SELECT to_jsonb(p) FROM patients p LIMIT 1')).rejects.toThrow(/permission denied/);
  });

  it('atravessa a RLS de país: count(*) de patients é número, sem app.user_country (DF-10/DF-11)', async () => {
    const n = await asRole('SELECT count(*) AS n FROM patients');
    expect(n.rows[0].n).toMatch(/^\d+$/);
  });
});
