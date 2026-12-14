import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool, PoolClient } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

/**
 * Migration 607 (DEC PR-2D, card #26): roles patient_owner / patient_runtime / patient_system.
 *
 * ORÁCULO FORA DO CÓDIGO: a lista de tabelas esperadas vem de `architecture/ownership.json` (dono `patient`), NÃO da
 * lista literal dentro da migration — se alguém editar uma das duas, o teste acusa. O DML esperado por (role × tabela)
 * é o do GRUPO (app_runtime / app_system) naquela tabela: a role do patient nunca é mais larga que o grupo, e herda
 * os REVOKEs append-only da 269.
 *
 * ⚠️ O CI roda este arquivo como superuser; a migration em prd roda como `enlite_app`. A prova "como enlite_app" é
 * manual/local (PR, seção Evidência) — esta suíte prova o ESTADO resultante, que é igual nos dois executores.
 */
type Priv = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
const PRIVS: Priv[] = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];
const PARES: Array<[string, string]> = [
  ['patient_runtime', 'app_runtime'],
  ['patient_system', 'app_system'],
];
const ROLES = ['patient_owner', 'patient_runtime', 'patient_system'];

const ownership = JSON.parse(
  readFileSync(join(__dirname, '..', '..', '..', 'architecture', 'ownership.json'), 'utf8'),
) as { tables: Record<string, { owner: string | null }> };
const TABELAS_PATIENT = Object.entries(ownership.tables)
  .filter(([, v]) => v.owner === 'patient')
  .map(([k]) => k.replace(/^public\./, ''))
  .sort();
// D868 / conformidade PR-5: `patients` ainda tem colunas clínicas vivas — só ganha GRANT depois do corte da PHI.
const RETIDAS = [
  'daily_reports', // narrative: texto clínico livre (mig 590)
  'patient_documents', // dado sensível-saúde (mig 497)
  'patient_field_overrides_audit', // old/new_value TEXT recebe o diagnóstico (mig 151)
  'patient_professionals', // specialty: dado de saúde (mig 427)
  'patient_reconciliation_decisions', // chosen_value: valor clínico até a purga (mig 440)
  'patient_reconciliation_items', // value_*: valor clínico até a purga (mig 440)
  'patient_source_label_rejections', // rótulo literal de campo clínico (mig 329)
  'patient_source_labels', // rótulo literal de campo clínico (mig 304)
  'patient_source_snapshots', // canonical carrega diagnosis/additionalComments (mig 438)
  'patients', // colunas clínicas vivas
];
// A 607 concede 49 (lista literal dela). A 615 (D943, 14/12/2026: união das retenções) revoga 5 delas — o ESTADO final
// tem 44. O detalhe da 615 é provado em patient-service-roles-615.e2e.test.ts; aqui só se desconta a lista.
const RETIDAS_615 = [
  'admission_events',
  'conversation_messages',
  'patient_addresses',
  'patient_contracted_services',
  'service_team_contact_log',
];
const CONCEDIDAS_607 = TABELAS_PATIENT.filter((t) => !RETIDAS.includes(t));
const CONCEDIDAS = CONCEDIDAS_607.filter((t) => !RETIDAS_615.includes(t));

describe('migration 607 — roles do patient-service (banco real)', () => {
  let pool: Pool;

  const priv = async (role: string, tabela: string, p: string): Promise<boolean> =>
    (await pool.query<{ t: boolean }>(`SELECT has_table_privilege($1, $2::regclass, $3) AS t`, [role, `public.${tabela}`, p]))
      .rows[0].t;

  /** Roda `fn` numa transação com `SET LOCAL ROLE`, sempre ROLLBACK. */
  async function como<T>(role: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL ROLE ${role}`);
      return await fn(c);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  }

  beforeAll(() => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  });
  afterAll(async () => {
    await pool.end();
  });

  it('🔒 controle: o oráculo enxerga as 59 tabelas do patient (contagem zero = não medi)', () => {
    expect(TABELAS_PATIENT.length).toBe(59);
    expect(TABELAS_PATIENT).toContain('patients');
  });

  it('as 3 roles existem: NOLOGIN, sem BYPASSRLS, sem superuser; runtime/system NOINHERIT', async () => {
    const { rows } = await pool.query(
      `SELECT rolname, rolcanlogin, rolinherit, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb
         FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname`,
      [ROLES],
    );
    expect(rows.map((r) => r.rolname)).toEqual([...ROLES].sort());
    for (const r of rows) {
      expect([r.rolname, r.rolcanlogin, r.rolbypassrls, r.rolsuper, r.rolcreaterole, r.rolcreatedb]).toEqual([
        r.rolname, false, false, false, false, false,
      ]);
    }
    const inh = Object.fromEntries(rows.map((r) => [r.rolname, r.rolinherit]));
    expect(inh.patient_runtime).toBe(false);
    expect(inh.patient_system).toBe(false);
  });

  it('membership: runtime ∈ app_runtime, system ∈ app_system (e só isso) — a policy de país exige MEMBER', async () => {
    const { rows } = await pool.query<{ m: string; g: string }>(
      `SELECT m.rolname AS m, r.rolname AS g FROM pg_auth_members am
         JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member
        WHERE m.rolname = ANY($1) ORDER BY 1, 2`,
      [ROLES],
    );
    expect(rows).toEqual([
      { m: 'patient_runtime', g: 'app_runtime' },
      { m: 'patient_system', g: 'app_system' },
    ]);
    const { rows: pg } = await pool.query(
      `SELECT pg_has_role('patient_runtime','app_runtime','MEMBER') AS membro,
              pg_has_role('patient_runtime','app_runtime','USAGE') AS herda`,
    );
    expect(pg[0]).toEqual({ membro: true, herda: false });
  });

  it('matriz: para cada tabela do patient (ownership.json) × role × DML, o real = o do grupo', async () => {
    const divergencias: string[] = [];
    let verificadas = 0;
    for (const t of CONCEDIDAS) {
      for (const [role, grupo] of PARES) {
        for (const p of PRIVS) {
          const esperado = await priv(grupo, t, p);
          const real = await priv(role, t, p);
          verificadas++;
          if (esperado !== real) divergencias.push(`${role} ${p} ${t}: esperado ${esperado} real ${real}`);
        }
      }
    }
    expect(CONCEDIDAS.length).toBe(44);
    expect(verificadas).toBe(44 * 2 * 4);
    expect(divergencias).toEqual([]);
    // controle positivo da matriz: o espelho não é vazio (senão "0 divergências" seria "não medi")
    // service_types (catálogo, sem RLS, nenhuma das 2 classificações clínicas a marca): uma das 44 que seguem concedidas.
    // patient_addresses saiu daqui porque a 615 a retém (D943).
    expect(await priv('patient_runtime', 'service_types', 'SELECT')).toBe(true);
    expect(await priv('patient_system', 'service_types', 'SELECT')).toBe(true);
    // append-only da 269 preservado: INSERT sim, UPDATE/DELETE não
    expect(await priv('patient_runtime', 'patient_status_history', 'INSERT')).toBe(true);
    expect(await priv('patient_runtime', 'patient_status_history', 'UPDATE')).toBe(false);
    expect(await priv('patient_system', 'patient_status_history', 'DELETE')).toBe(false);
  });

  it('D868: as 10 tabelas com conteúdo clínico NÃO são concedidas a nenhuma role do patient antes do corte da PHI', async () => {
    let n = 0;
    for (const t of RETIDAS) {
      for (const r of ROLES) {
        for (const p of PRIVS) {
          expect([t, r, p, await priv(r, t, p)]).toEqual([t, r, p, false]);
          n++;
        }
      }
    }
    expect(RETIDAS.length).toBe(10);
    expect(n).toBe(10 * 3 * 4);
  });

  it('nenhuma tabela fora das 44 concedidas recebe grant: nem SELECT nem INSERT nem UPDATE nem DELETE (inclui patients)', async () => {
    const { rows } = await pool.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m') AND NOT (c.relname = ANY($1))
          -- PUBLIC concede por conta própria (ex.: spatial_ref_sys do PostGIS): não é grant da 607
          AND NOT EXISTS (SELECT 1 FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a WHERE a.grantee = 0)
          AND EXISTS (SELECT 1 FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p,
                              unnest(ARRAY['patient_owner','patient_runtime','patient_system']) r
                       WHERE has_table_privilege(r, c.oid, p))`,
      [CONCEDIDAS],
    );
    const total = (await pool.query(`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                                      WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m')`)).rows[0].n;
    expect(total).toBeGreaterThan(200); // controle: o universo varrido não é vazio
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it('comportamento (par): tabela de outro dono → 42501; tabela do serviço → permitido (sob RLS, com identidade)', async () => {
    for (const role of ['patient_runtime', 'patient_system']) {
      await como(role, async (c) => {
        await expect(c.query('SELECT 1 FROM workers LIMIT 1')).rejects.toMatchObject({ code: '42501' });
      });
      await como(role, async (c) => {
        await c.query(`SELECT set_config('app.user_country', 'AR', true), set_config('app.system_context', 'on', true)`);
        // catálogo do patient sem RLS: as filhas de `patients` (ex.: patient_addresses) têm policy que lê `patients` e,
        // sem o GRANT nela (D868), também negam — o serviço só opera de verdade depois do corte da PHI.
        await expect(c.query('SELECT count(*) FROM service_types')).resolves.toBeDefined();
      });
      await como(role, async (c) => {
        await expect(c.query('SELECT 1 FROM patients LIMIT 1')).rejects.toMatchObject({ code: '42501' });
      });
    }
    // patient_owner ainda não tem nada: não é o dono de tabela alguma nesta migration
    await como('patient_owner', async (c) => {
      await expect(c.query('SELECT 1 FROM patients LIMIT 1')).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('idempotência: re-aplicar a 607 (que re-concede as 5) seguida da 615 não erra e não muda a matriz', async () => {
    const snap = async () =>
      (await pool.query(
        `SELECT c.relname, c.relacl::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = ANY($1) ORDER BY 1`,
        [TABELAS_PATIENT],
      )).rows;
    const antes = await snap();
    const migr = (f: string) => readFileSync(join(__dirname, '..', '..', 'migrations', f), 'utf8');
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(migr('607_patient_service_roles.sql'));
      await c.query(migr('615_patient_service_roles_retencao_uniao.sql'));
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
    expect(antes.length).toBe(59);
    expect(await snap()).toEqual(antes);
  });

  it('a lista literal da migration = as tabelas do patient no ownership.json (sem lista paralela)', () => {
    const sql = readFileSync(join(__dirname, '..', '..', 'migrations', '607_patient_service_roles.sql'), 'utf8');
    const bloco = sql.slice(sql.indexOf('tabelas TEXT[] := ARRAY['), sql.indexOf('];', sql.indexOf('tabelas TEXT[] := ARRAY[')));
    const naMigration = [...bloco.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]).sort();
    expect(naMigration).toEqual(CONCEDIDAS_607);
  });
});
