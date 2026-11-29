-- 600 — change reporte-diario-pendente-om-cifra (DC-3): o alerta à coordenação ganha o kind `DAILY_REPORT_PENDING` (informe da guarda sem envio
-- 4 h depois da SAÍDA). A idempotência por turno é a mesma (UNIQUE (kind, occurrence_id) da 597); a entrega é a mesma (`coordination_alert_delivery`).
-- O CHECK de kind da 597 é recriado com o kind novo; o tipo de notificação entra em `notification_types` (a FK do evento exige a linha).
-- Sem texto clínico, sem nome: o aviso carrega só ids e horários.
-- O runner envolve em transação. Idempotente (2×). ROLLBACK: migrations/pending/ROLLBACK_600_coordination_alert_kind_daily_report_pending.sql

INSERT INTO notification_types (code, description) VALUES
  ('DAILY_REPORT_PENDING', 'Aviso à coordenação: o informe da guarda segue sem envio 4 h depois da saída do prestador (só ids e horários)')
ON CONFLICT (code) DO NOTHING;

ALTER TABLE coordination_alert DROP CONSTRAINT IF EXISTS coordination_alert_kind_check;
ALTER TABLE coordination_alert ADD CONSTRAINT coordination_alert_kind_check
  CHECK (kind IN ('PRESENCE_OPEN_4H', 'CHECK_IN_REFUSED_NO_ENTRY', 'DAILY_REPORT_PENDING'));

