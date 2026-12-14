import { randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

/**
 * Migration 615 (D943, decisão do Gabriel em 14/12/2026 — "união das retenções"): patient_runtime / patient_system
 * ficam com SELECT em exatamente 44 das 59 tabelas do patient.
 *
 * ORÁCULO FORA DO CÓDIGO: as 59 vêm de `architecture/ownership.json` (dono `patient`); as 15 retidas são a união das
 * duas classificações clínicas — a da 607 (10) e a do card D910 (7 clínicas + 3 NÃO SEI; 5 delas a 607 tinha concedido).
 * As listas abaixo são literais DE PROPÓSITO: se alguém mexer na migration, o teste acusa.
 */
const ownership = JSON.parse(
  readFileSync(join(__dirname, '..', '..', '..', 'architecture', 'ownership.json'), 'utf8'),
) as { tables: Record<string, { owner: string | null }> };
const TABELAS_PATIENT = Object.entries(ownership.tables)
  .filter(([, v]) => v.owner === 'patient')
  .map(([k]) => k.replace(/^public\./, ''))
  .sort();

// Retidas pela 607 (607_patient_service_roles.sql:20-27) — patients + 9 clínicas, até o corte da PHI (PR-E, #41).
const RETIDAS_607 = [
  'daily_reports',
  'patient_documents',
  'patient_field_overrides_audit',
  'patient_professionals',
  'patient_reconciliation_decisions',
  'patient_reconciliation_items',
  'patient_source_label_rejections',
  'patient_source_labels',
  'patient_source_snapshots',
  'patients',
];
// Retidas pelo card D910 e que a 607 tinha concedido — REVOKE da 615.
const RETIDAS_615 = [
  'admission_events',
  'conversation_messages',
  'patient_addresses',
  'patient_contracted_services',
  'service_team_contact_log',
];
const RETIDAS = [...RETIDAS_607, ...RETIDAS_615].sort();
const CONCEDIDAS = TABELAS_PATIENT.filter((t) => !RETIDAS.includes(t));
const ROLES = ['patient_runtime', 'patient_system'];

describe('migration 615 — união das retenções do patient-service (banco real)', () => {
  let pool: Pool;
  let login: Pool | undefined;
  const LOGIN = 'test_login_615';

  const select = async (role: string, t: string): Promise<boolean> =>
    (await pool.query<{ t: boolean }>(`SELECT has_table_privilege($1, $2::regclass, 'SELECT') AS t`, [role, `public.${t}`])).rows[0].t;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
    // login descartável, membro de patient_runtime (padrão 269/273: grupo NOLOGIN + login membro); senha aleatória, só nesta suíte
    const senha = randomBytes(16).toString('hex');
    await pool.query(`DROP ROLE IF EXISTS ${LOGIN}`);
    await pool.query(`CREATE ROLE ${LOGIN} LOGIN PASSWORD '${senha}' IN ROLE patient_runtime`);
    const u = new URL(DATABASE_URL);
    u.username = LOGIN;
    u.password = senha;
    login = new Pool({ connectionString: u.toString(), max: 1 });
  });
  afterAll(async () => {
    await login?.end();
    await pool.query(`DROP ROLE IF EXISTS ${LOGIN}`);
    await pool.end();
  });

  it('🔒 controle: o oráculo enxerga 59 do patient, 15 retidas (todas existentes) e 44 concedidas', () => {
    expect(TABELAS_PATIENT.length).toBe(59);
    expect(RETIDAS.length).toBe(15);
    expect(new Set(RETIDAS).size).toBe(15);
    expect(RETIDAS.filter((t) => !TABELAS_PATIENT.includes(t))).toEqual([]);
    expect(CONCEDIDAS.length).toBe(44);
  });

  it('SELECT de patient_runtime e patient_system: true exatamente nas 44, false nas 15', async () => {
    const divergencias: string[] = [];
    for (const t of TABELAS_PATIENT) {
      const esperado = CONCEDIDAS.includes(t);
      for (const r of ROLES) {
        const real = await select(r, t);
        if (real !== esperado) divergencias.push(`${r} SELECT ${t}: esperado ${esperado} real ${real}`);
      }
    }
    expect(divergencias).toEqual([]);
  });

  it('as 5 da 615 ficam sem nenhum privilégio (tabela e sequences dependentes) para as 2 roles', async () => {
    const { rows } = await pool.query<{ role: string; obj: string }>(
      `SELECT r AS role, c.relname AS obj
         FROM unnest($2::text[]) r, pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND (c.relname = ANY($1)
               OR (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
                                                WHERE d.objid = c.oid AND d.deptype IN ('a','i') AND t.relname = ANY($1))))
          AND (c.relkind = 'S' AND (has_sequence_privilege(r, c.oid, 'USAGE') OR has_sequence_privilege(r, c.oid, 'SELECT'))
               OR c.relkind <> 'S' AND EXISTS (SELECT 1 FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
                                                WHERE has_table_privilege(r, c.oid, p)))`,
      [RETIDAS_615, ROLES],
    );
    expect(rows).toEqual([]);
    const { rows: n } = await pool.query(`SELECT count(*)::int AS n FROM pg_class WHERE relname = ANY($1) AND relkind = 'r'`, [RETIDAS_615]);
    expect(n[0].n).toBe(5); // controle: as 5 existem
  });

  it('append-only preservado: patient_status_history INSERT sim, UPDATE/DELETE não', async () => {
    expect((await pool.query(`SELECT has_table_privilege('patient_runtime','public.patient_status_history','INSERT') AS i`)).rows[0].i).toBe(true);
    for (const r of ROLES) {
      for (const p of ['UPDATE', 'DELETE']) {
        expect((await pool.query(`SELECT has_table_privilege($1,'public.patient_status_history',$2) AS t`, [r, p])).rows[0].t).toBe(false);
      }
    }
  });

  it('login membro de patient_runtime: SELECT em uma das 44 ok; workers e patient_addresses → permission denied', async () => {
    expect(CONCEDIDAS).toContain('service_types');
    await expect(login!.query('SELECT 1 FROM service_types LIMIT 1')).resolves.toBeDefined();
    await expect(login!.query('SELECT 1 FROM workers LIMIT 1')).rejects.toThrow(/permission denied/);
    await expect(login!.query('SELECT 1 FROM patient_addresses LIMIT 1')).rejects.toThrow(/permission denied/);
  });

  it('idempotência: re-aplicar a 615 não erra e não muda as ACLs', async () => {
    const snap = async () =>
      (await pool.query(`SELECT relname, relacl::text FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY 1`, [TABELAS_PATIENT])).rows;
    const antes = await snap();
    await pool.query(readFileSync(join(__dirname, '..', '..', 'migrations', '615_patient_service_roles_retencao_uniao.sql'), 'utf8'));
    expect(antes.length).toBe(59);
    expect(await snap()).toEqual(antes);
  });

  it('a lista literal da migration 615 = as 5 do teste', () => {
    const sql = readFileSync(join(__dirname, '..', '..', 'migrations', '615_patient_service_roles_retencao_uniao.sql'), 'utf8');
    const ini = sql.indexOf('tabelas TEXT[] := ARRAY[');
    const bloco = sql.slice(ini, sql.indexOf('];', ini));
    expect([...bloco.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]).sort()).toEqual([...RETIDAS_615].sort());
  });
});
