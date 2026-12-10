-- 610 — spec 114 (prescreening-service, T049): a porta do serviço no monólito fecha em 6 tipos e 3 origens (DF-32, CA-45).
-- Estreita as duas CHECKs da 608: sai `STATUS_CHANGED` de `event_type` e `human` de `source`. As listas são
-- `PRESCREENING_EVENT_TYPES` e `PRESCREENING_EVENT_SOURCES` (src/modules/matching/domain/prescreeningEventContract.ts).
-- A 608 não se edita. Nenhuma coluna nem linha muda. Se já houver linha antiga violando, as CHECKs entram NOT VALID
-- (linha antiga não impede a migration; linha nova violando segue recusada).
-- Roda como enlite_app (dona da tabela): só ALTER, sem GRANT/REVOKE. Runner envolve em transação. Idempotente (2×).
-- ROLLBACK: migrations/pending/ROLLBACK_610_prescreening_event_receipt_tipos_e_origens.sql
SET LOCAL lock_timeout = '5s';
DO $$
DECLARE
  violam boolean;
  sufixo text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM prescreening_event_receipt WHERE event_type = 'STATUS_CHANGED' OR source = 'human') INTO violam;
  sufixo := CASE WHEN violam THEN ' NOT VALID' ELSE '' END;
  ALTER TABLE prescreening_event_receipt DROP CONSTRAINT IF EXISTS prescreening_event_receipt_type_check;
  ALTER TABLE prescreening_event_receipt DROP CONSTRAINT IF EXISTS prescreening_event_receipt_source_check;
  EXECUTE 'ALTER TABLE prescreening_event_receipt ADD CONSTRAINT prescreening_event_receipt_type_check '
    || 'CHECK (event_type IN (''INITIATED'',''IN_PROGRESS'',''COMPLETED'',''ANALYZED'',''EXPIRED'',''WITHDRAWN''))' || sufixo;
  EXECUTE 'ALTER TABLE prescreening_event_receipt ADD CONSTRAINT prescreening_event_receipt_source_check '
    || 'CHECK (source IN (''engine'',''timer'',''worker''))' || sufixo;
END $$;
