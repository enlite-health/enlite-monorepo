-- ROLLBACK_610_prescreening_event_receipt_tipos_e_origens.sql — par de rollback da migration 610 (spec 114, T049). Só roda quando alguém aponta o caminho.
-- Devolve as listas LARGAS da 608 (7 tipos, 4 origens). Alargar nunca viola, então não há pré-checagem.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE prescreening_event_receipt DROP CONSTRAINT IF EXISTS prescreening_event_receipt_type_check;
ALTER TABLE prescreening_event_receipt DROP CONSTRAINT IF EXISTS prescreening_event_receipt_source_check;
ALTER TABLE prescreening_event_receipt ADD CONSTRAINT prescreening_event_receipt_type_check
  CHECK (event_type IN ('INITIATED','IN_PROGRESS','COMPLETED','ANALYZED','EXPIRED','STATUS_CHANGED','WITHDRAWN'));
ALTER TABLE prescreening_event_receipt ADD CONSTRAINT prescreening_event_receipt_source_check
  CHECK (source IN ('engine','human','timer','worker'));
COMMIT;
