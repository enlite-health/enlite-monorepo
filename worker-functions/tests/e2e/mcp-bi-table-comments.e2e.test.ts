/**
 * mcp-bi-table-comments.e2e.test.ts @integration — spec 125 (§2.2): o BI (enlite_mcp_ro) lê o catálogo,
 * então toda tabela de conceito precisa de COMMENT com o que uma linha significa.
 *
 * Banco REAL do stack, SEM mock. A falha lista os nomes sem comentário.
 * Lista fixa de propósito: tabela de conceito nova entra aqui junto com o COMMENT dela (migration 622+).
 */
import { Pool } from 'pg';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

// Comentadas pela 622 + as que já tinham comentário.
const TABELAS_DE_CONCEITO = [
  'encuadres',
  'patients',
  'enquadre_event_participants',
  'workers',
  'worker_job_applications',
  'job_postings',
  'enquadre_events',
  'job_posting_audit_log',
];

const TABELAS_NAO_CONTAR = ['encuadres_backup_pre_f5', 'encuadres_consolidation_audit'];

describe('Descrição de negócio nas tabelas do BI (spec 125) @integration', () => {
  let admin: Pool;

  beforeAll(() => {
    admin = new Pool({ connectionString: DATABASE_URL });
  });

  afterAll(async () => {
    await admin.end();
  });

  it('toda tabela de conceito tem COMMENT não vazio', async () => {
    const { rows } = await admin.query<{ tabela: string; comentario: string | null }>(
      `SELECT t AS tabela, obj_description(to_regclass('public.' || t), 'pg_class') AS comentario
         FROM unnest($1::text[]) AS t`,
      [TABELAS_DE_CONCEITO],
    );
    expect(rows).toHaveLength(TABELAS_DE_CONCEITO.length); // contagem zero/curta = não medi
    const semComentario = rows.filter((r) => !r.comentario || r.comentario.trim() === '').map((r) => r.tabela);
    expect(semComentario).toEqual([]);
  });

  it('backup e auditoria do encuadre têm comentário que começa com "NÃO usar para contagem"', async () => {
    const { rows } = await admin.query<{ tabela: string; comentario: string | null }>(
      `SELECT t AS tabela, obj_description(to_regclass('public.' || t), 'pg_class') AS comentario
         FROM unnest($1::text[]) AS t`,
      [TABELAS_NAO_CONTAR],
    );
    expect(rows).toHaveLength(TABELAS_NAO_CONTAR.length);
    const errado = rows.filter((r) => !r.comentario?.startsWith('NÃO usar para contagem')).map((r) => r.tabela);
    expect(errado).toEqual([]);
  });
});
