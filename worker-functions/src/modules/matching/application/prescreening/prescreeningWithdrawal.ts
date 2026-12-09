/**
 * Desistência do prestador (spec 114, DF-20/DF-21): o serviço manda `WITHDRAWN` e o card vira recusa com categoria
 * própria. Molde de `applyExpiredTransition`, em arquivo separado: o teste da expiração exige o literal
 * `TALENTUM_EXPIRED` no SQL dela, então ela não é parametrizada.
 */
interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, any>> }>;
}

/** Motivo da trilha (`app.move_reason`, lido pelo gatilho da migration 478) e do encuadre. Categoria só do sistema: fora das listas humanas. */
export const PRESCREENING_WITHDRAWN_REASON = 'WORKER_WITHDREW';
export const PRESCREENING_WITHDRAWN_SOURCE = 'worker_withdrew';

/**
 * Recusa o encuadre (RECHAZADO/WORKER_WITHDREW), leva o WJA a REJECTED e grava o evento de auditoria (nasce `processed`:
 * sem consumidor, portanto sem mensagem ao prestador). `true` se recusou; `false` se o card já estava REJECTED ou acima de
 * QUALIFIED (SELECTED/QRT ficam com a operação; mesma ordem da `funnel_stage_precedence` do upsert).
 * O autor `worker_self:<id>` e o motivo são carimbados pelo chamador ANTES do upsert do WJA (o gatilho da trilha os lê ali).
 */
export async function applyWithdrawnTransition(
  client: Queryable, workerId: string, jobPostingId: string, previousStage: string | null, sessionId: string,
): Promise<boolean> {
  if (previousStage === 'REJECTED') return false;
  if (previousStage !== null) {
    const above = await client.query(
      `SELECT funnel_stage_precedence($1) > funnel_stage_precedence('QUALIFIED') AS above`, [previousStage],
    );
    if (above.rows[0]?.above === true) return false;
  }

  await client.query(
    `UPDATE encuadres
     SET resultado = 'RECHAZADO', rejection_reason_category = '${PRESCREENING_WITHDRAWN_REASON}', updated_at = NOW()
     WHERE worker_id = $1 AND job_posting_id = $2 AND resultado IS NULL`,
    [workerId, jobPostingId],
  );
  await client.query(
    `UPDATE worker_job_applications
     SET application_funnel_stage = 'REJECTED', updated_at = NOW()
     WHERE worker_id = $1 AND job_posting_id = $2`,
    [workerId, jobPostingId],
  );
  await client.query(
    `INSERT INTO domain_events (event, payload, status, processed_at) VALUES ('funnel_stage.rejected', $1::jsonb, 'processed', NOW())`,
    [JSON.stringify({ workerId, jobPostingId, prescreeningId: sessionId, source: PRESCREENING_WITHDRAWN_SOURCE })],
  );
  return true;
}
