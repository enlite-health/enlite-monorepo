-- Migration 628: what the caregiver asks about a shift that has not started, and the answer (spec 133, phase 7, B2)
--
-- One row per request: another time, cancel, or other reason. No free text: the reasons are a closed list (D1040). The status of a
-- request is derived, never stored. That she does not come on a day is still a fact of patient_itinerary_absence.
--
-- Everything but the answer and `replaced_at` is immutable. `worker_id` changes only inside the transaction of an account merge or of
-- its undo, by the predicate of migration 627 (fn_worker_merge_moves_owner), which must exist before this one.
--
-- Additive and idempotent. The runner wraps it in a transaction. Rollback, which must run BEFORE the one of 627:
-- `migrations/pending/ROLLBACK_628_patient_itinerary_worker_request.sql`.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS patient_itinerary_worker_request (
  id                  uuid        PRIMARY KEY,            -- created by the app (= op_id); no DEFAULT on purpose
  worker_id           uuid        NOT NULL REFERENCES workers(id),
  slot_id             uuid        NOT NULL REFERENCES patient_itinerary_slot(id) ON DELETE CASCADE,
  on_date             date        NOT NULL,
  kind                text        NOT NULL,
  device_submitted_at timestamptz NOT NULL,
  received_at         timestamptz NOT NULL DEFAULT now(),
  app_version         text        NOT NULL,
  decision            text        NULL,
  decided_at          timestamptz NULL,
  decided_by          text        NULL,
  absence_id          uuid        NULL REFERENCES patient_itinerary_absence(id) ON DELETE CASCADE,
  replaced_at         timestamptz NULL,
  CONSTRAINT piwr_kind_check     CHECK (kind IN ('TIME', 'CANCEL', 'OTHER')),
  CONSTRAINT piwr_app_version_check CHECK (app_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'),
  CONSTRAINT piwr_decision_check CHECK (decision IN ('RELEASED', 'DECLINED')),
  CONSTRAINT piwr_decision_trio  CHECK ((decision IS NULL) = (decided_at IS NULL) AND (decision IS NULL) = (decided_by IS NULL)),
  CONSTRAINT piwr_release_effect CHECK ((decision IS NOT DISTINCT FROM 'RELEASED') = (absence_id IS NOT NULL)),
  CONSTRAINT piwr_replaced_undecided CHECK (replaced_at IS NULL OR decision IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_piwr_open ON patient_itinerary_worker_request (worker_id, slot_id, on_date) WHERE decision IS NULL AND replaced_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_piwr_queue ON patient_itinerary_worker_request (on_date, id);

-- DEFINER: the trigger must see the request of the other account whatever the RLS of who merges (same as fn_pisr_desfazer, 548).
-- pg_temp last: left out, it is searched first and a temporary table named after the audit would answer for the real one.
-- now() on purpose, never clock_timestamp(): the undo recognizes the replaced_at of the merge by equality with its created_at.
CREATE OR REPLACE FUNCTION fn_piwr_guard_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_other patient_itinerary_worker_request%ROWTYPE;
BEGIN
  IF (NEW.id, NEW.slot_id, NEW.on_date, NEW.kind, NEW.device_submitted_at, NEW.received_at, NEW.app_version)
       IS DISTINCT FROM (OLD.id, OLD.slot_id, OLD.on_date, OLD.kind, OLD.device_submitted_at, OLD.received_at, OLD.app_version)
     OR (OLD.decision IS NOT NULL AND (NEW.decision, NEW.decided_at, NEW.decided_by, NEW.absence_id)
       IS DISTINCT FROM (OLD.decision, OLD.decided_at, OLD.decided_by, OLD.absence_id))
     OR (OLD.replaced_at IS NOT NULL AND NEW.replaced_at IS DISTINCT FROM OLD.replaced_at) THEN
    RAISE EXCEPTION 'piwr_immutable' USING ERRCODE = '55000';
  END IF;

  IF NEW.worker_id IS DISTINCT FROM OLD.worker_id THEN
    -- Account merge (and its undo): only the owner may change, and only inside that transaction (migration 627).
    IF to_jsonb(NEW) - 'worker_id' IS DISTINCT FROM to_jsonb(OLD) - 'worker_id'
       OR NOT fn_worker_merge_moves_owner(OLD.worker_id, NEW.worker_id) THEN
      RAISE EXCEPTION 'piwr_worker_change_outside_merge' USING ERRCODE = '55000';
    END IF;
    -- Undo: the replaced_at this very merge wrote goes back to null (both are now() of the merge transaction).
    IF OLD.replaced_at IS NOT NULL AND EXISTS (
         SELECT 1 FROM worker_merge_audit m JOIN worker_merge_snapshots s ON s.merge_audit_id = m.id
          WHERE m.survivor_id = OLD.worker_id AND m.absorbed_id = NEW.worker_id
            AND s.undone_at = now() AND m.created_at = OLD.replaced_at) THEN
      NEW.replaced_at := NULL;
    END IF;
    IF NEW.decision IS NULL AND NEW.replaced_at IS NULL THEN
      SELECT * INTO v_other FROM patient_itinerary_worker_request o
       WHERE o.worker_id = NEW.worker_id AND o.slot_id = OLD.slot_id AND o.on_date = OLD.on_date
         AND o.decision IS NULL AND o.replaced_at IS NULL FOR UPDATE;
      IF FOUND THEN
        IF (v_other.received_at, v_other.id) > (OLD.received_at, OLD.id) THEN
          NEW.replaced_at := now();
        ELSE
          UPDATE patient_itinerary_worker_request SET replaced_at = now() WHERE id = v_other.id;
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION fn_piwr_guard_update() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_piwr_guard_update ON patient_itinerary_worker_request;
CREATE TRIGGER trg_piwr_guard_update BEFORE UPDATE ON patient_itinerary_worker_request
  FOR EACH ROW EXECUTE FUNCTION fn_piwr_guard_update();

-- RLS: follows the slot (same as 590)
ALTER TABLE patient_itinerary_worker_request ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS patient_itinerary_worker_request_follow_slot ON patient_itinerary_worker_request;
CREATE POLICY patient_itinerary_worker_request_follow_slot ON patient_itinerary_worker_request FOR ALL USING (
  (
    NULLIF(current_setting('app.system_context', true), '') IS NOT NULL
    AND pg_has_role(current_user, 'app_system', 'MEMBER')
  )
  OR EXISTS (SELECT 1 FROM patient_itinerary_slot s WHERE s.id = patient_itinerary_worker_request.slot_id)
);

COMMENT ON TABLE patient_itinerary_worker_request IS
  'Request of a caregiver about one shift that has not started (another time, cancel, other), and the answer of the coordination. It holds no free text, from anyone. The status is derived, never stored. Who does not come on a day is a fact of patient_itinerary_absence, not of this table.';
COMMENT ON COLUMN patient_itinerary_worker_request.id IS 'Created by the app, once per request: idempotency key of the PUT.';
COMMENT ON COLUMN patient_itinerary_worker_request.on_date IS 'Civil date of the shift, together with slot_id.';
COMMENT ON COLUMN patient_itinerary_worker_request.decision IS 'RELEASED = she was taken off this shift. DECLINED = the shift stays as it was. NULL = nobody answered.';
COMMENT ON COLUMN patient_itinerary_worker_request.decided_at IS 'When it was answered. NULL = nobody answered.';
COMMENT ON COLUMN patient_itinerary_worker_request.decided_by IS 'uid of the staff member who answered, written by the server. NULL = nobody answered.';
COMMENT ON COLUMN patient_itinerary_worker_request.absence_id IS 'Absence that released her from the shift. NULL = no shift was released by this request.';
COMMENT ON COLUMN patient_itinerary_worker_request.replaced_at IS 'When a newer request of hers for the same shift took the place of this one. NULL = no newer request took its place.';

-- The default privileges of 269 also grant DELETE: a request is never deleted by the application.
DO $$
DECLARE
  r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_runtime', 'app_system', 'enlite_runtime', 'enlite_system'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON patient_itinerary_worker_request TO %I', r);
      EXECUTE format('REVOKE DELETE, TRUNCATE ON patient_itinerary_worker_request FROM %I', r);
    END IF;
  END LOOP;
END
$$;

-- BI column review (620, same as 621). decided_by identifies a staff member. Grants come from iam.mcp_ro_reconcile_grants() on boot.
INSERT INTO iam.mcp_ro_column_review (schema_name, table_name, column_name, decisao, motivo) VALUES
  ('public','patient_itinerary_worker_request','kind','libera','revisado'),
  ('public','patient_itinerary_worker_request','decision','libera','revisado'),
  ('public','patient_itinerary_worker_request','app_version','libera','revisado'),
  ('public','patient_itinerary_worker_request','decided_by','nega','operacional')
ON CONFLICT DO NOTHING;
