import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SQL = readFileSync(join(__dirname, '..', '..', 'migrations', '614_runtime_iam_logins_membership.sql'), 'utf8');

/**
 * Migration 614 (card #57): usuário IAM de runtime recebe SÓ membership. Os usuários IAM reais só existem depois do
 * terraform apply; aqui são simulados por roles com o mesmo nome (cluster-wide, apagadas no fim).
 */
const FUNCTIONS = 'enlite-functions-sa@enlite-stg.iam';
const MCP = 'enlite-mcp-sa@enlite-stg.iam';

describe('migration 614 — membership dos logins IAM de runtime (banco real)', () => {
  let c: Client;
  let criouMcpRo = false;

  const grupos = async (role: string): Promise<string[]> =>
    (
      await c.query<{ g: string }>(
        `SELECT r.rolname AS g FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid
         WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = $1) ORDER BY 1`,
        [role],
      )
    ).rows.map((x) => x.g);

  beforeAll(async () => {
    c = new Client({ connectionString: DATABASE_URL });
    await c.connect();
    for (const r of [FUNCTIONS, MCP]) await c.query(`CREATE ROLE "${r}" LOGIN`);
    const tem = await c.query(`SELECT 1 FROM pg_roles WHERE rolname = 'enlite_mcp_ro'`);
    if (tem.rowCount === 0) {
      await c.query('CREATE ROLE enlite_mcp_ro NOLOGIN');
      criouMcpRo = true;
    }
  });

  afterAll(async () => {
    for (const r of [FUNCTIONS, MCP]) await c.query(`DROP ROLE IF EXISTS "${r}"`);
    if (criouMcpRo) await c.query('DROP ROLE IF EXISTS enlite_mcp_ro');
    await c.end();
  });

  it('worker-functions → app_runtime + app_system; MCP → só enlite_mcp_ro; idempotente; sem poder de cluster', async () => {
    await c.query(SQL);
    await c.query(SQL); // 2ª execução: no-op, não falha
    expect(await grupos(FUNCTIONS)).toEqual(['app_runtime', 'app_system']);
    expect(await grupos(MCP)).toEqual(['enlite_mcp_ro']);
    const p = await c.query(
      `SELECT rolname, rolcreaterole, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ANY($1) ORDER BY 1`,
      [[FUNCTIONS, MCP]],
    );
    expect(p.rows).toHaveLength(2);
    for (const r of p.rows) expect([r.rolcreaterole, r.rolsuper, r.rolbypassrls]).toEqual([false, false, false]);
    const posse = await c.query(`SELECT count(*)::int AS n FROM pg_tables WHERE tableowner = ANY($1)`, [[FUNCTIONS, MCP]]);
    expect(posse.rows[0].n).toBe(0);
  });

  it('sem os usuários IAM (CI/local), a migration passa sem criar nada', async () => {
    await c.query(`DROP ROLE "${FUNCTIONS}"`);
    await c.query(`DROP ROLE "${MCP}"`);
    await expect(c.query(SQL)).resolves.toBeDefined();
    const r = await c.query(`SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY($1)`, [[FUNCTIONS, MCP]]);
    expect(r.rows[0].n).toBe(0);
  });
});
