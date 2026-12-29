-- Migration 630: ask for a sync of the patient's chat group (spec 134, F12-04)
--
-- A write that can change who belongs to the group (an allocation of the itinerary, the status of the patient) leaves one
-- `patient_chat.sync_requested` event in the `domain_events` outbox, carrying only the patient id. A database trigger because
-- the allocation and the status each have more than one writer. An update that leaves the watched values as they were emits
-- nothing: the ClickUp sync rewrites `status` without changing it.
--
-- SECURITY DEFINER: the writer of those tables is not required to hold INSERT on `domain_events` (the patient roles of 607 do not).
--
-- Additive and idempotent. The runner wraps it in a transaction.
-- Rollback: `migrations/pending/ROLLBACK_630_patient_chat_sync_requested.sql`.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION fn_patient_chat_sync_request()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_patient_id UUID;
BEGIN
  IF TG_TABLE_NAME = 'patients' THEN
    IF TG_OP = 'UPDATE' THEN
      IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NULL; END IF;
    END IF;
    v_patient_id := NEW.id;
  ELSE
    IF TG_OP = 'UPDATE' THEN
      IF NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.valid_to IS NOT DISTINCT FROM OLD.valid_to THEN RETURN NULL; END IF;
    END IF;
    SELECT pcs.patient_id INTO v_patient_id
      FROM patient_itinerary_slot s
      JOIN patient_contracted_services pcs ON pcs.id = s.contracted_service_id
     WHERE s.id = NEW.slot_id;
  END IF;

  INSERT INTO domain_events (event, payload)
  VALUES ('patient_chat.sync_requested', jsonb_build_object('patientId', v_patient_id));
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS trg_patient_chat_sync_assignment ON patient_itinerary_assignment;
CREATE TRIGGER trg_patient_chat_sync_assignment
  AFTER INSERT OR UPDATE OF status, valid_to ON patient_itinerary_assignment
  FOR EACH ROW EXECUTE FUNCTION fn_patient_chat_sync_request();

DROP TRIGGER IF EXISTS trg_patient_chat_sync_patient ON patients;
CREATE TRIGGER trg_patient_chat_sync_patient
  AFTER INSERT OR UPDATE OF status ON patients
  FOR EACH ROW EXECUTE FUNCTION fn_patient_chat_sync_request();
