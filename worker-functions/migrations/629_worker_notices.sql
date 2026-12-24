-- Migration 629: notices of the caregiver (spec 133, B3)
--
-- One row = this person was told of this fact, at this time, and has read it or not. Nothing shown is stored: the shift, the first name of
-- the patient, the state of the document and the answer of coordination are read from their owners when the list is drawn.
--
-- First table with FORCE ROW LEVEL SECURITY: production connects as `enlite_app`, which owns the tables, and without FORCE an owner
-- ignores the policies. Consequence: pg_dump and COPY FROM as the owner fail on this table, so every copy of the database skips it.
-- Only the functions below create a notice; no runtime role has INSERT. They declare the owner in `app.notice_worker_id`, for the
-- transaction only, and give the previous value back.
--
-- If a notice cannot be written, the change of the itinerary fails with it, on purpose: a notice lost in silence would be worse.
-- A migration that writes to patient_itinerary_absence and then ALTERs it must run SET CONSTRAINTS ALL IMMEDIATE in between: the trigger
-- of that table is deferred.
--
-- Additive and idempotent: no existing row is read or rewritten, and nothing of the past becomes a notice. The runner wraps it in a transaction.
-- Rollback: `migrations/pending/ROLLBACK_629_worker_notices.sql`, before ROLLBACK_628 and ROLLBACK_627.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS worker_notices (
  id                    UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
  worker_id             UUID           NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  addressed_to          UUID           NOT NULL,
  kind                  TEXT           NOT NULL,
  contracted_service_id UUID           NULL REFERENCES patient_contracted_services(id) ON DELETE CASCADE,
  weekday               SMALLINT       NULL,
  on_date               DATE           NULL,
  document_type         TEXT           NULL,
  document_expires_on   DATE           NULL,
  shift_request_id      UUID           NULL REFERENCES patient_itinerary_worker_request(id) ON DELETE CASCADE,
  occurred_at           TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  read_at               TIMESTAMPTZ    NULL,
  created_at            TIMESTAMPTZ    NOT NULL DEFAULT clock_timestamp(), -- write time, not transaction start: the undo of a merge depends on it
  CONSTRAINT wn_kind_check CHECK (kind IN ('SHIFT_CHANGED', 'DOCUMENT_EXPIRING', 'SHIFT_REQUEST_ANSWERED')),
  CONSTRAINT wn_weekday_range CHECK (weekday BETWEEN 0 AND 6),
  CONSTRAINT wn_document_type_check CHECK (document_type IN ('criminal_record', 'liability_insurance', 'professional_registration')),
  CONSTRAINT wn_shift_subject CHECK (kind <> 'SHIFT_CHANGED' OR (contracted_service_id IS NOT NULL
    AND num_nonnulls(weekday, on_date) = 1 AND num_nonnulls(document_type, document_expires_on, shift_request_id) = 0)),
  CONSTRAINT wn_document_subject CHECK (kind <> 'DOCUMENT_EXPIRING' OR (num_nonnulls(document_type, document_expires_on) = 2
    AND num_nonnulls(contracted_service_id, weekday, on_date, shift_request_id) = 0)),
  CONSTRAINT wn_shift_request_subject CHECK (kind <> 'SHIFT_REQUEST_ANSWERED' OR (shift_request_id IS NOT NULL
    AND num_nonnulls(contracted_service_id, weekday, on_date, document_type, document_expires_on) = 0))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wn_unread_shift ON worker_notices (addressed_to, contracted_service_id, weekday, on_date) NULLS NOT DISTINCT
  WHERE kind = 'SHIFT_CHANGED' AND read_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wn_document_cycle ON worker_notices (addressed_to, document_type, document_expires_on)
  WHERE kind = 'DOCUMENT_EXPIRING';
CREATE UNIQUE INDEX IF NOT EXISTS uq_wn_shift_request ON worker_notices (shift_request_id) WHERE shift_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wn_worker_recent ON worker_notices (worker_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_wn_service ON worker_notices (contracted_service_id) WHERE contracted_service_id IS NOT NULL;

-- True only inside the transaction that merges this account or undoes it (same equality with now() as fn_worker_merge_moves_owner, 627).
CREATE OR REPLACE FUNCTION fn_worker_in_merge_tx(p_worker UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM worker_merge_audit m
                  WHERE p_worker IN (m.survivor_id, m.absorbed_id) AND m.created_at = now())
      OR EXISTS (SELECT 1 FROM worker_merge_audit m JOIN worker_merge_snapshots s ON s.merge_audit_id = m.id
                  WHERE p_worker IN (m.survivor_id, m.absorbed_id) AND s.undone_at = now());
$$;

ALTER TABLE worker_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_notices FORCE ROW LEVEL SECURITY;
-- Permissive policies add up with OR; the restrictive one is ANDed, so a DELETE with no WHERE reaches only what expired.
DROP POLICY IF EXISTS wn_owner ON worker_notices;
CREATE POLICY wn_owner ON worker_notices
  USING      (worker_id = NULLIF(current_setting('app.notice_worker_id', true), '')::uuid)
  WITH CHECK (worker_id = NULLIF(current_setting('app.notice_worker_id', true), '')::uuid);
DROP POLICY IF EXISTS wn_account_merge ON worker_notices;
CREATE POLICY wn_account_merge ON worker_notices
  USING (fn_worker_in_merge_tx(worker_id)) WITH CHECK (fn_worker_in_merge_tx(worker_id));
DROP POLICY IF EXISTS wn_delete_only_expired ON worker_notices;
CREATE POLICY wn_delete_only_expired ON worker_notices AS RESTRICTIVE FOR DELETE
  USING (occurred_at < now() - interval '90 days' OR fn_worker_in_merge_tx(worker_id));
DROP POLICY IF EXISTS wn_expired_delete ON worker_notices;
CREATE POLICY wn_expired_delete ON worker_notices FOR DELETE USING (occurred_at < now() - interval '90 days');

-- One notice per subject: while it is unread, another change only moves its time.
CREATE OR REPLACE FUNCTION fn_worker_notice_shift(p_worker UUID, p_service UUID, p_weekday SMALLINT, p_on_date DATE) RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_previous TEXT := COALESCE(current_setting('app.notice_worker_id', true), '');
BEGIN
  PERFORM set_config('app.notice_worker_id', p_worker::text, true);
  UPDATE worker_notices SET occurred_at = now()
   WHERE worker_id = p_worker AND kind = 'SHIFT_CHANGED' AND read_at IS NULL AND contracted_service_id = p_service
     AND weekday IS NOT DISTINCT FROM p_weekday AND on_date IS NOT DISTINCT FROM p_on_date;
  IF NOT FOUND THEN
    INSERT INTO worker_notices (worker_id, addressed_to, kind, contracted_service_id, weekday, on_date)
    VALUES (p_worker, p_worker, 'SHIFT_CHANGED', p_service, p_weekday, p_on_date)
    -- Another transaction wrote it meanwhile: its time moves too, or marking the version already on screen would hide this change.
    -- WHERE: a notice that an account merge took to someone else is not hers to move, and the policy would raise.
    ON CONFLICT (addressed_to, contracted_service_id, weekday, on_date) WHERE kind = 'SHIFT_CHANGED' AND read_at IS NULL
    DO UPDATE SET occurred_at = EXCLUDED.occurred_at WHERE worker_notices.worker_id = EXCLUDED.worker_id;
  END IF;
  PERFORM set_config('app.notice_worker_id', v_previous, true);
END $$;

CREATE OR REPLACE FUNCTION fn_worker_notice_document(p_worker UUID, p_type TEXT, p_expires_on DATE) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_previous TEXT := COALESCE(current_setting('app.notice_worker_id', true), ''); v_created BOOLEAN;
BEGIN
  PERFORM set_config('app.notice_worker_id', p_worker::text, true);
  INSERT INTO worker_notices (worker_id, addressed_to, kind, document_type, document_expires_on)
  SELECT p_worker, p_worker, 'DOCUMENT_EXPIRING', p_type, p_expires_on
   WHERE NOT EXISTS (SELECT 1 FROM worker_notices WHERE worker_id = p_worker AND kind = 'DOCUMENT_EXPIRING'
                        AND document_type = p_type AND document_expires_on = p_expires_on)
  ON CONFLICT DO NOTHING;
  v_created := FOUND;
  PERFORM set_config('app.notice_worker_id', v_previous, true);
  RETURN v_created;
END $$;

CREATE OR REPLACE FUNCTION fn_assignment_notice() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_slot RECORD; v_today DATE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.status, NEW.valid_from, NEW.valid_to) IS NOT DISTINCT FROM (OLD.status, OLD.valid_from, OLD.valid_to) THEN RETURN NULL; END IF;
  END IF;
  SELECT s.contracted_service_id, s.weekday, s.country INTO v_slot FROM patient_itinerary_slot s WHERE s.id = NEW.slot_id;
  v_today := fn_operation_date(v_slot.country);
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ACTIVE' OR NEW.valid_to < v_today THEN RETURN NULL; END IF;
  ELSIF GREATEST(COALESCE(OLD.valid_to, 'infinity'), COALESCE(NEW.valid_to, 'infinity')) < v_today THEN RETURN NULL;
  END IF;
  PERFORM fn_worker_notice_shift(NEW.worker_id, v_slot.contracted_service_id, v_slot.weekday, NULL);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_assignment_notice ON patient_itinerary_assignment;
CREATE TRIGGER trg_assignment_notice AFTER INSERT OR UPDATE OF status, valid_from, valid_to ON patient_itinerary_assignment
  FOR EACH ROW EXECUTE FUNCTION fn_assignment_notice();

CREATE OR REPLACE FUNCTION fn_absence_notice() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_ctx RECORD; v_old_substitute UUID; v_cancelled_changed BOOLEAN := FALSE; v_answered UUID;
BEGIN
  SELECT a.worker_id, s.contracted_service_id, s.country INTO v_ctx
    FROM patient_itinerary_assignment a JOIN patient_itinerary_slot s ON s.id = a.slot_id WHERE a.id = NEW.assignment_id;
  IF NEW.on_date < fn_operation_date(v_ctx.country) THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN
    v_old_substitute := OLD.substitute_worker_id;
    v_cancelled_changed := NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at;
    IF NEW.substitute_worker_id IS DISTINCT FROM v_old_substitute
       AND fn_worker_merge_moves_owner(v_old_substitute, NEW.substitute_worker_id) THEN RETURN NULL; END IF;
  END IF;
  -- The caregiver whose own request this very absence answers, in this very transaction: the answer is her notice. The link alone is not
  -- enough because it never goes away: put back on the shift and removed again, she must be told. on_date is there for ix_piwr_queue.
  SELECT r.worker_id INTO v_answered FROM patient_itinerary_worker_request r
   WHERE r.on_date = NEW.on_date AND r.absence_id = NEW.id AND r.decision = 'RELEASED' AND r.decided_at = now();
  IF (TG_OP = 'INSERT' OR v_cancelled_changed) AND v_answered IS DISTINCT FROM v_ctx.worker_id THEN
    PERFORM fn_worker_notice_shift(v_ctx.worker_id, v_ctx.contracted_service_id, NULL, NEW.on_date);
  END IF;
  IF NEW.substitute_worker_id IS NOT NULL AND (NEW.substitute_worker_id IS DISTINCT FROM v_old_substitute OR v_cancelled_changed) THEN
    PERFORM fn_worker_notice_shift(NEW.substitute_worker_id, v_ctx.contracted_service_id, NULL, NEW.on_date);
  END IF;
  IF v_old_substitute IS NOT NULL AND v_old_substitute IS DISTINCT FROM NEW.substitute_worker_id AND v_answered IS DISTINCT FROM v_old_substitute THEN
    PERFORM fn_worker_notice_shift(v_old_substitute, v_ctx.contracted_service_id, NULL, NEW.on_date);
  END IF;
  RETURN NULL;
END $$;
-- Deferred: the absence is written before the answer that points at it. It still runs inside the transaction, at COMMIT.
DROP TRIGGER IF EXISTS trg_absence_notice ON patient_itinerary_absence;
CREATE CONSTRAINT TRIGGER trg_absence_notice AFTER INSERT OR UPDATE OF substitute_worker_id, cancelled_at ON patient_itinerary_absence
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fn_absence_notice();

CREATE OR REPLACE FUNCTION fn_shift_request_notice() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE v_previous TEXT := COALESCE(current_setting('app.notice_worker_id', true), '');
BEGIN
  PERFORM set_config('app.notice_worker_id', NEW.worker_id::text, true);
  INSERT INTO worker_notices (worker_id, addressed_to, kind, shift_request_id)
  VALUES (NEW.worker_id, NEW.worker_id, 'SHIFT_REQUEST_ANSWERED', NEW.id);
  PERFORM set_config('app.notice_worker_id', v_previous, true);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_shift_request_notice ON patient_itinerary_worker_request;
CREATE TRIGGER trg_shift_request_notice AFTER UPDATE OF decision ON patient_itinerary_worker_request
  FOR EACH ROW WHEN (OLD.decision IS NULL AND NEW.decision IS NOT NULL) EXECUTE FUNCTION fn_shift_request_notice();

REVOKE ALL ON FUNCTION fn_worker_in_merge_tx(UUID), fn_worker_notice_shift(UUID, UUID, SMALLINT, DATE),
  fn_worker_notice_document(UUID, TEXT, DATE), fn_assignment_notice(), fn_absence_notice(), fn_shift_request_notice() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_worker_in_merge_tx(UUID) TO app_runtime, app_system;
GRANT EXECUTE ON FUNCTION fn_worker_notice_document(UUID, TEXT, DATE) TO app_system;
REVOKE ALL ON worker_notices FROM app_runtime, app_system;
GRANT SELECT, DELETE, UPDATE (worker_id, read_at) ON worker_notices TO app_runtime, app_system;

COMMENT ON TABLE worker_notices IS
  'What each caregiver was told in the app (shift changed, document about to expire, shift change request answered), when, and whether she read it. Kept for 90 days.';
COMMENT ON COLUMN worker_notices.worker_id IS 'Whose notice it is today: follows the person through an account merge.';
COMMENT ON COLUMN worker_notices.addressed_to IS 'Account it was written for. Never changes, not even in a merge: the unique keys rest on it.';
COMMENT ON COLUMN worker_notices.document_expires_on IS 'Expiry cycle this notice is about. Identity only, never shown: the live date is in worker_documents.';
COMMENT ON COLUMN worker_notices.occurred_at IS 'Time of the fact (start of its transaction), to the millisecond: the app sends it back to say which version it had on screen.';
COMMENT ON COLUMN worker_notices.read_at IS 'When she read it. NULL = not read.';

-- Denied to the BI as a whole.
INSERT INTO iam.mcp_ro_column_review (schema_name, table_name, column_name, decisao, motivo)
VALUES ('public', 'worker_notices', NULL, 'nega', 'operacional') ON CONFLICT DO NOTHING;
