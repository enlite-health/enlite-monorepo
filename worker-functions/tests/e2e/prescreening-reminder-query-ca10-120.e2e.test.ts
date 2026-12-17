/**
 * Guardas de destinatário do lembrete do pré-screening — spec 120 T606 / CA-10.
 * Sem banco, sem envio. (O lado T9 da Talentum saiu com o lote L15.)
 */
import { reminderRecipientGuardsSql } from '../../src/modules/notification/application/reminderRecipientGuards';

describe('guardas de destinatário do lembrete (SQL gerada)', () => {
  it('snapshot: as guardas do T9 são as de antes da extração', () => {
    expect(reminderRecipientGuardsSql()).toMatchInlineSnapshot(`
"w.status != 'DISABLED'
    AND COALESCE(w.is_test, false) = false
    AND NOT EXISTS (
      SELECT 1 FROM worker_reminder_state wrs
      WHERE wrs.worker_id = w.id
        AND wrs.template_slug IN ('talentum_incomplete_reminder', 'prescreening_incomplete_reminder')
        AND wrs.sent_date = CURRENT_DATE
    )
    -- Excluir números com 3+ undelivered (bloqueado/inativo)
    AND (
      SELECT COUNT(*) FROM whatsapp_bulk_dispatch_logs wbl
      WHERE wbl.worker_id = w.id
        AND wbl.delivery_status = 'undelivered'
        AND wbl.dispatched_at > NOW() - INTERVAL '30 days'
    ) < 3
    -- Excluir opt-out
    AND NOT EXISTS (
      SELECT 1 FROM messaging_opt_out moo
      WHERE moo.worker_id = w.id AND moo.opted_in_at IS NULL
    )"
`);
  });
});
