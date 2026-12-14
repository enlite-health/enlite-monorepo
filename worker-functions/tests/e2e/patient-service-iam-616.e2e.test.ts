import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SQL = readFileSync(join(__dirname, '..', '..', 'migrations', '616_patient_service_iam_membership.sql'), 'utf8');

/**
 * Migration 616 (card #42a): login IAM do patient-service → SÓ patient_runtime; reaplica o par da 614 (functions-sa →
 * app_runtime) porque em prd a 614 rodou antes do usuário existir. Os usuários IAM reais só existem depois do terraform
 * apply; aqui são simulados por roles de LOGIN com o mesmo nome (cluster-wide, apagadas no fim).
 *
 * ⚠️ `pg_has_role(.., 'MEMBER')` segue a cadeia sem olhar INHERIT: patient_runtime é membro de app_runtime (607), então o
 * login do patient é MEMBER TRANSITIVO de app_runtime. O que vale é a membership DIRETA (pg_auth_members) e o privilégio
 * efetivo (USAGE, que respeita o NOINHERIT de patient_runtime) — é o que se afirma abaixo.
 */
const PATIENT = 'patient-service@enlite-stg.iam';
const FUNCTIONS = 'enlite-functions-sa@enlite-stg.iam';

describe('migration 616 — membership dos logins IAM do patient-service e do functions-sa (banco real)', () => {
  let c: Client;

  const grupos = async (role: string): Promise<string[]> =>
    (
      await c.query<{ g: string }>(
        `SELECT r.rolname AS g FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid
         WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = $1) ORDER BY 1`,
        [role],
      )
    ).rows.map((x) => x.g);

  const usage = async (role: string, grupo: string): Promise<boolean> =>
    (await c.query<{ m: boolean }>(`SELECT pg_has_role($1, $2, 'USAGE') AS m`, [role, grupo])).rows[0].m;

  /** Roda `fn` como o login (SET LOCAL ROLE), sempre ROLLBACK; devolve o SQLSTATE do erro ou null se passou. */
  const sqlstateComo = async (role: string, sql: string): Promise<string | null> => {
    await c.query('BEGIN');
    try {
      await c.query(`SET LOCAL ROLE "${role}"`);
      await c.query(sql);
      return null;
    } catch (e) {
      return (e as { code?: string }).code ?? 'sem-code';
    } finally {
      await c.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    c = new Client({ connectionString: DATABASE_URL });
    await c.connect();
    await c.query(`CREATE ROLE "${PATIENT}" LOGIN`);
    await c.query(`CREATE ROLE "${FUNCTIONS}" LOGIN`);
  });

  afterAll(async () => {
    await c.query(`DROP ROLE IF EXISTS "${PATIENT}"`);
    await c.query(`DROP ROLE IF EXISTS "${FUNCTIONS}"`);
    await c.end();
  });

  it('🔒 controle: o oráculo enxerga os grupos (contagem zero = não medi)', async () => {
    const r = await c.query(
      `SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY($1)`,
      [['patient_runtime', 'patient_system', 'app_runtime', 'app_system']],
    );
    expect(r.rows[0].n).toBe(4);
  });

  it('patient-service → SÓ patient_runtime (direto); sem app_runtime/patient_system/app_system efetivos; idempotente; sem poder de cluster', async () => {
    await c.query(SQL);
    await c.query(SQL); // 2ª execução: no-op, não falha
    expect(await grupos(PATIENT)).toEqual(['patient_runtime']);
    expect(await usage(PATIENT, 'patient_runtime')).toBe(true);
    for (const g of ['app_runtime', 'patient_system', 'app_system']) expect([g, await usage(PATIENT, g)]).toEqual([g, false]);
    const p = await c.query(`SELECT rolcreaterole, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, [PATIENT]);
    expect(p.rows).toHaveLength(1);
    expect([p.rows[0].rolcreaterole, p.rows[0].rolsuper, p.rows[0].rolbypassrls]).toEqual([false, false, false]);
    const posse = await c.query(`SELECT count(*)::int AS n FROM pg_tables WHERE tableowner = ANY($1)`, [[PATIENT, FUNCTIONS]]);
    expect(posse.rows[0].n).toBe(0);
  });

  it('como o login do patient-service: service_types lê; workers e patient_addresses → 42501', async () => {
    await c.query(SQL);
    expect(await sqlstateComo(PATIENT, 'SELECT 1 FROM service_types LIMIT 1')).toBeNull();
    expect(await sqlstateComo(PATIENT, 'SELECT 1 FROM workers LIMIT 1')).toBe('42501'); // outro dono: não herda app_runtime
    expect(await sqlstateComo(PATIENT, 'SELECT 1 FROM patient_addresses LIMIT 1')).toBe('42501'); // retida pela 615
  });

  it('functions-sa → app_runtime e NÃO app_system (o par da 614 reaplicado)', async () => {
    await c.query(SQL);
    expect(await grupos(FUNCTIONS)).toEqual(['app_runtime']);
    const sys = await c.query(`SELECT pg_has_role($1, 'app_system', 'MEMBER') AS m`, [FUNCTIONS]);
    expect(sys.rows[0].m).toBe(false);
  });

  it('sem os usuários IAM (CI/local), a migration passa sem criar nada', async () => {
    await c.query(`DROP ROLE "${PATIENT}"`);
    await c.query(`DROP ROLE "${FUNCTIONS}"`);
    await expect(c.query(SQL)).resolves.toBeDefined();
    const r = await c.query(`SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY($1)`, [[PATIENT, FUNCTIONS]]);
    expect(r.rows[0].n).toBe(0);
  });
});
