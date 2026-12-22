/**
 * prescreeningSessionSql
 *
 * "A sessão de pré-entrevista MAIS RECENTE do par (prestador, vaga)" num lugar só. O status do pré-screening é
 * DERIVADO dos recibos (`prescreening_event_receipt`, 608), não é coluna. Alimenta o selo do Kanban (svs do
 * WJAFunnelController) e o `prescreening_completed` do feed do prestador (WorkerJobsByRadiusReader).
 * Escolhe a sessão por `occurred_at DESC, received_at DESC`; vale por SESSÃO, não pelo tipo do último recibo
 * (COMPLETED e ANALYZED têm o mesmo occurred_at e chegam em qualquer ordem).
 */

/** Escalar: `session_id` da sessão mais recente do par; NULL quando o par não tem recibo. */
export function latestPrescreeningSessionIdSql(workerId: string, jobPostingId: string): string {
  return `(SELECT r2.session_id FROM prescreening_event_receipt r2
                                     WHERE r2.worker_id = ${workerId} AND r2.job_posting_id = ${jobPostingId}
                                     ORDER BY r2.occurred_at DESC, r2.received_at DESC LIMIT 1)`;
}

/** Escalar boolean: a sessão mais recente do par tem recibo COMPLETED. Sem sessão = false (nunca NULL). */
export function latestPrescreeningSessionCompletedSql(workerId: string, jobPostingId: string): string {
  return `COALESCE((SELECT bool_or(r.event_type = 'COMPLETED') FROM prescreening_event_receipt r
              WHERE r.session_id = ${latestPrescreeningSessionIdSql(workerId, jobPostingId)}), false)`;
}
