-- ROLLBACK_629_worker_notices.sql: rollback pair of migration 629 (spec 133, B3).
-- Lives in `migrations/pending/`: the runner reads `migrations/` without recursion. Revert the code first.
-- LOSES every notice and who read it. Run BEFORE ROLLBACK_628 (this table points at its requests) and BEFORE ROLLBACK_627 (it drops
-- fn_worker_merge_moves_owner, which fn_absence_notice calls: in the other order every swap of a substitute would fail).
SET LOCAL lock_timeout = '5s';
DROP TRIGGER IF EXISTS trg_assignment_notice ON patient_itinerary_assignment;
DROP TRIGGER IF EXISTS trg_absence_notice ON patient_itinerary_absence;
DROP TRIGGER IF EXISTS trg_shift_request_notice ON patient_itinerary_worker_request;
DROP FUNCTION IF EXISTS fn_assignment_notice(), fn_absence_notice(), fn_shift_request_notice();
DROP FUNCTION IF EXISTS fn_worker_notice_shift(UUID, UUID, SMALLINT, DATE), fn_worker_notice_document(UUID, TEXT, DATE);
DROP TABLE IF EXISTS worker_notices;
DROP FUNCTION IF EXISTS fn_worker_in_merge_tx(UUID);
DELETE FROM iam.mcp_ro_column_review WHERE schema_name = 'public' AND table_name = 'worker_notices';
