-- ROLLBACK_628_patient_itinerary_worker_request.sql: rollback pair of migration 628 (spec 133, B2).
-- Lives in `migrations/pending/`: the runner reads `migrations/` without recursion. Revert the code first.
-- LOSES every stored request. Run BEFORE ROLLBACK_627: that one drops fn_worker_merge_moves_owner, which this trigger calls.
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS patient_itinerary_worker_request;
DROP FUNCTION IF EXISTS fn_piwr_guard_update();
DELETE FROM iam.mcp_ro_column_review WHERE schema_name = 'public' AND table_name = 'patient_itinerary_worker_request';
