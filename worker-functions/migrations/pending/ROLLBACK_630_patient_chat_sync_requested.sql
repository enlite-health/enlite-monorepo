-- Rollback of 630. Events already in `domain_events` stay.
SET lock_timeout = '5s';
DROP TRIGGER IF EXISTS trg_patient_chat_sync_assignment ON patient_itinerary_assignment;
DROP TRIGGER IF EXISTS trg_patient_chat_sync_patient ON patients;
DROP FUNCTION IF EXISTS fn_patient_chat_sync_request();
