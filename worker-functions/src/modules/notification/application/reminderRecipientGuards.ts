/**
 * Guardas de destinatário de lembrete por WhatsApp (spec 120 §9.3): fonte única, usada pelo T9
 * (BulkDispatchTalentumIncompleteUseCase) e pela rota de lembrete do pré-screening (T608).
 * Extraído do T9 sem mudar a regra: teste/DISABLED/opt-out, >= UNDELIVERED_THRESHOLD undelivered em 30 dias, 1 envio por dia.
 * Fragmento de WHERE: espera o alias `w` = workers. Sem PII, só ids/flags.
 */
export const UNDELIVERED_THRESHOLD = 3;

export function reminderRecipientGuardsSql(templateSlug: string): string {
  if (!/^[a-z0-9_]+$/.test(templateSlug)) throw new Error('templateSlug inválido');
  return `w.status != 'DISABLED'
    AND COALESCE(w.is_test, false) = false
    AND NOT EXISTS (
      SELECT 1 FROM worker_reminder_state wrs
      WHERE wrs.worker_id = w.id
        AND wrs.template_slug = '${templateSlug}'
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
