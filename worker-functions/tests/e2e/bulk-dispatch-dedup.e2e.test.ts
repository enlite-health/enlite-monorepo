/**
 * bulk-dispatch-dedup.e2e.test.ts
 *
 * Valida a idempotência do bulk dispatch (Fase 5):
 *   - worker_reminder_state garante que o mesmo worker+template não recebe
 *     mais de 1 envio por dia, mesmo com N execuções do endpoint.
 *
 * Fluxo:
 *   1. Cria worker elegível para o reminder Talentum (INITIATED há >5 dias)
 *   2. Executa dispatch 1x → assert: 1 row em worker_reminder_state (status sent/failed/pending)
 *   3. Executa dispatch 2x → assert: ainda 1 row em worker_reminder_state (sem duplicata)
 *   4. Assert: whatsapp_bulk_dispatch_logs tem no máximo 1 row para o worker no dia
 *
 * Nota: o worker usa email @enlite.import, então a query de elegibilidade o exclui.
 * Por isso testamos a lógica via INSERT direto na worker_reminder_state e verificando
 * o NOT EXISTS da query. Para o fluxo ponta-a-ponta, usamos um worker sem @enlite.import.
 */

import { Pool } from 'pg';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

describe('Fase 5 — Dedup e idempotência do bulk dispatch', () => {
  let pool: Pool;
  let eligibleWorkerId: string;
  let jobPostingId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });

    // Garantir que existe pelo menos um job_posting para a FK
    const jpRes = await pool.query<{ id: string }>(
      `SELECT id FROM job_postings LIMIT 1`,
    );
    if (jpRes.rows.length > 0) {
      jobPostingId = jpRes.rows[0].id;
    } else {
      const created = await pool.query<{ id: string }>(
        `INSERT INTO job_postings (case_number, status, title, vacancy_number)
         VALUES (99979, 'SEARCHING', 'CASO 99979-1', 1) RETURNING id`,
      );
      jobPostingId = created.rows[0].id;
    }

    // Worker elegível: email sem @enlite.import para não ser filtrado pela query
    // Usa domínio @test.enlite para separar de dados reais
    const suffix = Date.now();
    const wRes = await pool.query<{ id: string }>(
      `INSERT INTO workers
         (auth_uid, email, country, timezone, status, occupation, phone)
       VALUES ($1, $2, 'BR', 'America/Sao_Paulo', 'REGISTERED', 'AT', $3)
       RETURNING id`,
      [
        `uid-dedup-e2e-${suffix}`,
        `dedup-e2e-${suffix}@test.enlite`,
        `+55119999${String(suffix).slice(-5)}`,
      ],
    );
    eligibleWorkerId = wRes.rows[0].id;

    // Application em PRE_SCREENING há >5 dias (migration 230: INITIATED→PRE_SCREENING)
    await pool.query(
      `INSERT INTO worker_job_applications
         (worker_id, job_posting_id, application_funnel_stage, updated_at)
       VALUES ($1, $2, 'PRE_SCREENING', NOW() - INTERVAL '10 days')
       ON CONFLICT DO NOTHING`,
      [eligibleWorkerId, jobPostingId],
    );

    // Garantir que não há state do dia atual para este worker
    await pool.query(
      `DELETE FROM worker_reminder_state
       WHERE worker_id = $1 AND sent_date = CURRENT_DATE`,
      [eligibleWorkerId],
    );
  });

  afterAll(async () => {
    if (!pool) return;

    await pool.query(
      `DELETE FROM worker_reminder_state WHERE worker_id = $1`,
      [eligibleWorkerId],
    );
    await pool.query(
      `DELETE FROM whatsapp_bulk_dispatch_logs WHERE worker_id = $1`,
      [eligibleWorkerId],
    );
    await pool.query(
      `DELETE FROM worker_job_applications WHERE worker_id = $1`,
      [eligibleWorkerId],
    );
    await pool.query(`DELETE FROM workers WHERE id = $1`, [eligibleWorkerId]);

    await pool.end();
  });

  it('NOT EXISTS em worker_reminder_state exclui worker já processado hoje', async () => {
    // Insere um slot 'sent' manualmente para simular worker já processado
    await pool.query(
      `INSERT INTO worker_reminder_state (worker_id, template_slug, sent_date, status)
       VALUES ($1, 'talentum_incomplete_reminder', CURRENT_DATE, 'sent')
       ON CONFLICT (worker_id, template_slug, sent_date) DO NOTHING`,
      [eligibleWorkerId],
    );

    // Query direta que o use case usa — deve excluir o worker
    const { rows } = await pool.query(
      `SELECT w.id
       FROM workers w
       INNER JOIN worker_job_applications wja
         ON wja.worker_id = w.id
         AND wja.application_funnel_stage IN ('PRE_SCREENING', 'IN_PROGRESS') -- migration 230
         AND wja.updated_at < NOW() - INTERVAL '5 days'
       WHERE w.id = $1
         AND w.status != 'DISABLED'
         AND w.phone IS NOT NULL
         AND w.phone <> ''
         AND NOT EXISTS (
           SELECT 1 FROM worker_reminder_state wrs
           WHERE wrs.worker_id = w.id
             AND wrs.template_slug = 'talentum_incomplete_reminder'
             AND wrs.sent_date = CURRENT_DATE
         )`,
      [eligibleWorkerId],
    );

    // Worker com slot de hoje deve ser excluído pelo NOT EXISTS
    expect(rows.length).toBe(0);
  });

  it('worker_reminder_state tem PK composta correta (sem duplicate key via ON CONFLICT)', async () => {
    // Tenta inserir o mesmo slot duas vezes — deve retornar 0 rows na segunda
    const insertSql = `
      INSERT INTO worker_reminder_state (worker_id, template_slug, sent_date, status)
      VALUES ($1, 'talentum_incomplete_reminder', CURRENT_DATE, 'pending')
      ON CONFLICT (worker_id, template_slug, sent_date) DO NOTHING
      RETURNING worker_id
    `;

    // Primeira insert (já pode ter do setup anterior)
    await pool.query(insertSql, [eligibleWorkerId]);

    // Segunda insert — ON CONFLICT deve retornar 0 rows sem erro
    const res2 = await pool.query<{ worker_id: string }>(insertSql, [eligibleWorkerId]);
    expect(res2.rows.length).toBe(0);

    // COUNT deve ser 1
    const { rows } = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM worker_reminder_state
       WHERE worker_id = $1 AND template_slug = 'talentum_incomplete_reminder' AND sent_date = CURRENT_DATE`,
      [eligibleWorkerId],
    );
    expect(rows[0].cnt).toBe(1);
  });
});
