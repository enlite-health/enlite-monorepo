import type { PoolClient } from 'pg';
import { vacancyApplicableSql } from '../domain/vacancyApplicable';

// O prestador sai SEMPRE do auth_uid do token ($1); fundido não tem sessão sua.
const ME = `(SELECT w.id FROM workers w WHERE w.auth_uid = $1 AND w.merged_into_id IS NULL)`;

/**
 * Sessão ABERTA = o ÚLTIMO recibo da sessão (occurred_at, received_at) é INITIATED/IN_PROGRESS; os demais tipos
 * (ANALYZED, COMPLETED, WITHDRAWN, EXPIRED) fecham. A vaga tem de ser a que a página do questionário
 * abre (`vacancyApplicableSql`, o dono de `can_apply`): vaga despublicada/apagada/sem cópia não vira destino.
 * Com mais de uma aberta, a mais recente.
 *
 * Subquery e não CTE: o `sql-schema-sync` só resolve alias de tabela real (a CTE `last_event le` virava "tabela inexistente").
 */
const OPEN_SESSION = `
  SELECT le.job_posting_id
    FROM (
      SELECT DISTINCT ON (r.session_id) r.job_posting_id, r.event_type, r.occurred_at, r.received_at
        FROM prescreening_event_receipt r
       WHERE r.worker_id = ${ME}
       ORDER BY r.session_id, r.occurred_at DESC, r.received_at DESC
    ) le
    JOIN job_postings jp ON jp.id = le.job_posting_id
    LEFT JOIN patients p ON p.id = jp.patient_id
   WHERE le.event_type IN ('INITIATED', 'IN_PROGRESS')
     AND ${vacancyApplicableSql('jp', 'p')}
   ORDER BY le.occurred_at DESC, le.received_at DESC
   LIMIT 1`;

/** Leitura pura de `prescreening_event_receipt` (só ids e enums, sem PII). */
export class MyOpenPrescreeningRepository {
  async findOpenJobPostingId(client: PoolClient, authUid: string): Promise<string | null> {
    const { rows } = await client.query<{ job_posting_id: string }>(OPEN_SESSION, [authUid]);
    return rows[0]?.job_posting_id ?? null;
  }
}
