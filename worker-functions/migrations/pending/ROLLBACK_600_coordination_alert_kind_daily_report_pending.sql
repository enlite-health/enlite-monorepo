-- ROLLBACK_600_coordination_alert_kind_daily_report_pending.sql — par de rollback da migration 600.
-- Mora em `migrations/pending/`; só roda quando alguém aponta o caminho. RECUSA se existir alerta do kind novo (apagar o histórico de alertas
-- emitidos não é desfazer um CHECK): nesse caso o caminho é conserto para frente.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM coordination_alert WHERE kind = 'DAILY_REPORT_PENDING') THEN
    RAISE EXCEPTION 'rollback_600_recusado: existe coordination_alert com kind DAILY_REPORT_PENDING (conserto para frente)';
  END IF;
END $$;
ALTER TABLE coordination_alert DROP CONSTRAINT IF EXISTS coordination_alert_kind_check;
ALTER TABLE coordination_alert ADD CONSTRAINT coordination_alert_kind_check CHECK (kind IN ('PRESENCE_OPEN_4H', 'CHECK_IN_REFUSED_NO_ENTRY'));
-- O tipo só some se nenhum evento o usa (FK):
DELETE FROM notification_types WHERE code = 'DAILY_REPORT_PENDING'
  AND NOT EXISTS (SELECT 1 FROM notification_events e WHERE e.type_code = notification_types.code);
COMMIT;
