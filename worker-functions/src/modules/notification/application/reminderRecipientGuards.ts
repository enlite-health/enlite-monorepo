/**
 * Guardas de destinatário de lembrete por WhatsApp (spec 120 §9.3): fonte única, usada pelo T9
 * (BulkDispatchTalentumIncompleteUseCase) e pela rota de lembrete do pré-screening (T608).
 * Extraído do T9 sem mudar a regra: teste/DISABLED/opt-out, >= UNDELIVERED_THRESHOLD undelivered em 30 dias, 1 envio por dia (qualquer dos dois slugs de incompleto).
 * Fragmento de WHERE: espera o alias `w` = workers. Sem PII, só ids/flags.
 */
export const UNDELIVERED_THRESHOLD = 3;

/** DF-8: 1 lembrete de incompleto por prestador por dia, somando os dois slugs (T9 Talentum + rota do pré-screening). */
export const INCOMPLETE_REMINDER_SLUGS = ['talentum_incomplete_reminder', 'prescreening_incomplete_reminder'] as const;

export function reminderRecipientGuardsSql(): string {
  const slugs = INCOMPLETE_REMINDER_SLUGS.map(s => `'${s}'`).join(', ');
  return `w.status != 'DISABLED'
    AND COALESCE(w.is_test, false) = false
    AND NOT EXISTS (
      SELECT 1 FROM worker_reminder_state wrs
      WHERE wrs.worker_id = w.id
        AND wrs.template_slug IN (${slugs})
        AND wrs.sent_date = CURRENT_DATE
    )
    -- Excluir números com ${UNDELIVERED_THRESHOLD}+ undelivered (bloqueado/inativo)
    AND (
      SELECT COUNT(*) FROM whatsapp_bulk_dispatch_logs wbl
      WHERE wbl.worker_id = w.id
        AND wbl.delivery_status = 'undelivered'
        AND wbl.dispatched_at > NOW() - INTERVAL '30 days'
    ) < ${UNDELIVERED_THRESHOLD}
    -- Excluir opt-out
    AND NOT EXISTS (
      SELECT 1 FROM messaging_opt_out moo
      WHERE moo.worker_id = w.id AND moo.opted_in_at IS NULL
    )`;
}
