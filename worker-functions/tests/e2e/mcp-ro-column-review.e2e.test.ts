/**
 * mcp-ro-column-review.e2e.test.ts @integration — spec 124 (CA-5, CA-6): revisão de coluna do BI.
 *
 * Banco REAL do stack, SEM mock. Prova:
 *   (a) varredura: nenhuma coluna de TEXTO dos 6 schemas sem linha em iam.mcp_ro_column_review
 *       (a falha lista schema.tabela.coluna) — é o que obriga migration futura a revisar a coluna nova;
 *   (b) coluna de texto nova nasce NEGADA para enlite_mcp_ro depois do reconcile, e a varredura a acusa;
 *   (c) tabela nova nasce VISÍVEL depois do reconcile.
 * Mesma regra da migration 620: relkind r/p/v/m/f, tipo de texto por format_type (spec §9.2); uma linha
 * com column_name NULL (tabela inteira) cobre as colunas da tabela. A 620 não exclui relação de extensão
 * (a carga já registra as colunas de texto delas), então a varredura também não exclui.
 */
import { Pool } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

const VARREDURA_SQL = `
  SELECT n.nspname || '.' || c.relname || '.' || a.attname AS coluna
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
   WHERE n.nspname IN ('public','iam','attendance','agentes','terminology','blockchain')
     AND c.relkind IN ('r','p','v','m','f')
     AND c.relname !~ '^e2e_'  -- tabela de fixture criada por helper de teste (ex.: e2e_country_grants), não por migration
     AND a.attnum > 0 AND NOT a.attisdropped
     AND pg_catalog.format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying|character|citext|json|jsonb|xml)(\\(.*\\))?(\\[\\])?$'
     AND NOT EXISTS (
       SELECT 1 FROM iam.mcp_ro_column_review v
        WHERE v.schema_name = n.nspname AND v.table_name = c.relname
          AND (v.column_name = a.attname OR v.column_name IS NULL))
   ORDER BY 1`;

describe('Revisão de coluna do BI — iam.mcp_ro_column_review (spec 124) @integration', () => {
  let admin: Pool;

  const semRevisao = async (): Promise<string[]> =>
    (await admin.query<{ coluna: string }>(VARREDURA_SQL)).rows.map((r) => r.coluna);

  const limpar = async (): Promise<void> => {
    await admin.query('ALTER TABLE public.workers DROP COLUMN IF EXISTS t124');
    await admin.query('DROP TABLE IF EXISTS public.t124x');
    await admin.query('SELECT iam.mcp_ro_reconcile_grants()');
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    await admin.query(
      `DO $$ BEGIN
         IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'enlite_mcp_ro') THEN
           CREATE ROLE enlite_mcp_ro NOLOGIN;
         END IF;
       END $$`,
    );
    await limpar();
  });

  afterAll(async () => {
    await limpar();
    await admin.end();
  });

  it('CA-5(a): 0 colunas de texto sem linha em iam.mcp_ro_column_review', async () => {
    const orfas = await semRevisao();
    expect(orfas).toEqual([]);
  });

  it('CA-5(b): coluna de texto nova em workers nasce negada à role e a varredura a acusa', async () => {
    await admin.query('ALTER TABLE public.workers ADD COLUMN t124 text');
    await admin.query('SELECT iam.mcp_ro_reconcile_grants()');
    const priv = await admin.query<{ c: boolean }>(
      `SELECT has_column_privilege('enlite_mcp_ro', 'public.workers', 't124', 'SELECT') AS c`,
    );
    expect(priv.rows[0].c).toBe(false);
    expect(await semRevisao()).toContain('public.workers.t124');
  });

  it('CA-6: tabela nova (sem coluna de texto) fica visível à role depois do reconcile', async () => {
    await admin.query('CREATE TABLE public.t124x (id int)');
    await admin.query('SELECT iam.mcp_ro_reconcile_grants()');
    const priv = await admin.query<{ t: boolean }>(
      `SELECT has_table_privilege('enlite_mcp_ro', 'public.t124x', 'SELECT') AS t`,
    );
    expect(priv.rows[0].t).toBe(true);
  });
});
