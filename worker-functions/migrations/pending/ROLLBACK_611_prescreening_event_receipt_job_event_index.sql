-- ROLLBACK_611_prescreening_event_receipt_job_event_index.sql — par de rollback da migration 611 (spec 116, T307). Só roda quando alguém aponta o caminho.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS idx_prescreening_event_receipt_job_event;
COMMIT;
