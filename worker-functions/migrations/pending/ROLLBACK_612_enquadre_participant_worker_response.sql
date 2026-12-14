-- ROLLBACK da 612 (spec 119). Perde as respostas já gravadas (worker_response, worker_responded_at, calendar_rsvp_seen)
-- e os canais de watch. Antes: SELECT count(*) FROM enquadre_event_participants WHERE worker_response IS NOT NULL;
-- Rodar manualmente, nunca pelo runner.
BEGIN;
DROP TABLE IF EXISTS calendar_watch_channels;
ALTER TABLE enquadre_event_participants
  DROP CONSTRAINT IF EXISTS enquadre_participant_worker_response_chk,
  DROP CONSTRAINT IF EXISTS enquadre_participant_worker_response_pair_chk,
  DROP CONSTRAINT IF EXISTS enquadre_participant_calendar_rsvp_seen_chk,
  DROP COLUMN IF EXISTS worker_response,
  DROP COLUMN IF EXISTS worker_responded_at,
  DROP COLUMN IF EXISTS calendar_rsvp_seen;
COMMIT;
