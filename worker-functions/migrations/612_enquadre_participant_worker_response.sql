-- 612 — spec 119 (§9.2): resposta do prestador à convocatória de encuadre, guardada na PARTICIPAÇÃO (uma dona só), e a tabela
-- de canais de watch do Google Calendar (sincronização do convite). Aditiva e idempotente (2×), sem backfill: NULL = sem resposta.
-- A resposta NÃO é desistência da vaga e NÃO é presença (attendance). Sem RLS (molde 518: filhas de job_postings).
-- Runner envolve em transação; SET LOCAL como a 611.
-- ROLLBACK: migrations/pending/ROLLBACK_612_enquadre_participant_worker_response.sql
SET LOCAL lock_timeout = '5s';

ALTER TABLE enquadre_event_participants
  ADD COLUMN IF NOT EXISTS worker_response TEXT NULL,
  ADD COLUMN IF NOT EXISTS worker_responded_at TIMESTAMPTZ NULL;
ALTER TABLE enquadre_event_participants DROP CONSTRAINT IF EXISTS enquadre_participant_worker_response_chk;
ALTER TABLE enquadre_event_participants ADD CONSTRAINT enquadre_participant_worker_response_chk
  CHECK (worker_response IS NULL OR worker_response IN ('confirmed','declined'));
ALTER TABLE enquadre_event_participants DROP CONSTRAINT IF EXISTS enquadre_participant_worker_response_pair_chk;
ALTER TABLE enquadre_event_participants ADD CONSTRAINT enquadre_participant_worker_response_pair_chk
  CHECK ((worker_response IS NULL) = (worker_responded_at IS NULL));
COMMENT ON COLUMN enquadre_event_participants.worker_response IS
  'confirmed | declined. NULL = sem resposta no app nem aceite/recusa no convite do Google (needsAction e tentative também ficam NULL). NÃO é desistência da vaga e não é a presença (attendance).';
COMMENT ON COLUMN enquadre_event_participants.worker_responded_at IS
  'Hora do SERVIDOR na última gravação. NULL <=> worker_response NULL.';
ALTER TABLE enquadre_event_participants ADD COLUMN IF NOT EXISTS calendar_rsvp_seen TEXT NULL;
ALTER TABLE enquadre_event_participants DROP CONSTRAINT IF EXISTS enquadre_participant_calendar_rsvp_seen_chk;
ALTER TABLE enquadre_event_participants ADD CONSTRAINT enquadre_participant_calendar_rsvp_seen_chk
  CHECK (calendar_rsvp_seen IS NULL OR calendar_rsvp_seen IN ('needsAction','accepted','declined','tentative'));
COMMENT ON COLUMN enquadre_event_participants.calendar_rsvp_seen IS
  'Cursor de sincronização: último attendees[].responseStatus VISTO no Google para este convidado. NULL = nunca lido. NÃO é a resposta (a resposta é worker_response); serve só para agir quando o Google MUDA (anti-eco, DF-11).';

CREATE TABLE IF NOT EXISTS calendar_watch_channels (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  calendar_id   TEXT NOT NULL,
  channel_id    TEXT NOT NULL UNIQUE,
  resource_id   TEXT NOT NULL,
  token_sha256  TEXT NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  sync_token    TEXT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  stopped_at    TIMESTAMPTZ NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS calendar_watch_channels_one_live
  ON calendar_watch_channels (calendar_id) WHERE stopped_at IS NULL;
ALTER TABLE calendar_watch_channels DROP CONSTRAINT IF EXISTS calendar_watch_channels_expiry_chk;
ALTER TABLE calendar_watch_channels ADD CONSTRAINT calendar_watch_channels_expiry_chk CHECK (expires_at > created_at);
GRANT SELECT, INSERT, UPDATE ON calendar_watch_channels TO app_runtime, app_system;
REVOKE DELETE ON calendar_watch_channels FROM app_runtime, app_system;

COMMENT ON TABLE calendar_watch_channels IS
  'Canais de notificação (events.watch) do Google Calendar, um vivo por agenda dedicada do encuadre. Renovar = linha nova + stopped_at na antiga.';
COMMENT ON COLUMN calendar_watch_channels.id IS 'Identificador interno do canal.';
COMMENT ON COLUMN calendar_watch_channels.calendar_id IS 'Agenda dedicada do encuadre observada (ENQUADRE_CALENDAR_ID_<país>).';
COMMENT ON COLUMN calendar_watch_channels.channel_id IS 'ID do canal enviado ao Google no watch; único.';
COMMENT ON COLUMN calendar_watch_channels.resource_id IS 'resourceId devolvido pelo Google; necessário para channels.stop.';
COMMENT ON COLUMN calendar_watch_channels.token_sha256 IS 'Hash do token randomBytes(32) que só o Google recebe; a notificação é validada contra ele.';
COMMENT ON COLUMN calendar_watch_channels.expires_at IS 'Vencimento do canal informado pelo Google; renovar com folga de 48 h.';
COMMENT ON COLUMN calendar_watch_channels.sync_token IS 'syncToken da leitura incremental de events.list. NULL = próxima leitura é completa.';
COMMENT ON COLUMN calendar_watch_channels.created_at IS 'Hora do servidor em que o canal foi criado.';
COMMENT ON COLUMN calendar_watch_channels.stopped_at IS 'NULL = canal vivo; preenchido quando o canal foi renovado ou parado.';
