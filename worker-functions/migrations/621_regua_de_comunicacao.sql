-- 621 — spec 123 (régua de comunicação, T010): schema da régua. DDL literal da spec §9.2 (gate modelar-dado, 2ª proposta).
-- regua_instances/regua_steps/regua_recruiter_signals são donas do estado da régua; a entrega é derivada de
-- messaging_outbox via outbox_id (sem FK: retenção de 90 d). invite_decline_reasons.stage_history_id é uuid
-- (worker_job_application_stage_history.id é UUID, mig 169): INVITED->REJECTED aceito (F9), forma principal.
-- btree_gist já existe (mig 526). Runner envolve em transação. GRANT no fim (SUP-19, padrão da 608): em prd o serviço roda como app_runtime/app_system.
-- ROLLBACK: migrations/pending/ROLLBACK_621_regua_de_comunicacao.sql
SET LOCAL lock_timeout = '5s';

-- 2ª proposta, aprovada pelo gate modelar-dado (evidencias/modelar-dado.md)
CREATE TABLE regua_instances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  regua text NOT NULL CHECK (regua IN ('R01_INVITE','R02_PENDING_PROFILE','R03_PRESCREENING','R04_ENCUADRE')),
  worker_id uuid NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  job_posting_id uuid REFERENCES job_postings(id) ON DELETE CASCADE,  -- NULL = não se aplica (R02 é por AT)
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,                                                 -- NULL = aberta
  end_reason text CHECK (end_reason IN ('SEQUENCE_FINISHED','STOPPED_BY_EVENT')),
  CHECK ((regua = 'R02_PENDING_PROFILE') = (job_posting_id IS NULL)),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CHECK (ended_at IS NULL OR ended_at > started_at)
);
ALTER TABLE regua_instances ADD CONSTRAINT regua_r02_no_overlap EXCLUDE USING gist
  (worker_id WITH =, tstzrange(started_at, ended_at) WITH &&) WHERE (regua = 'R02_PENDING_PROFILE');
ALTER TABLE regua_instances ADD CONSTRAINT regua_vacancy_no_overlap EXCLUDE USING gist
  (regua WITH =, worker_id WITH =, job_posting_id WITH =, tstzrange(started_at, ended_at) WITH &&)
  WHERE (job_posting_id IS NOT NULL);

CREATE TABLE regua_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id uuid NOT NULL REFERENCES regua_instances(id) ON DELETE CASCADE,
  step_code text NOT NULL,
  medium text NOT NULL CHECK (medium IN ('WHATSAPP','EMAIL','TIMER')),  -- TIMER = passo sem mensagem (SUP-22)
  variant text NOT NULL CHECK (variant IN ('NONE','A','B','URGENT','MULTI')),
  due_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('SCHEDULED','QUEUED','SKIPPED','CANCELLED','FIRED')),
  skip_reason text,                     -- dono das decisões de pulo DA RÉGUA (opt-out, sem e-mail, janela, etc.)
  outbox_id uuid,                       -- sem FK: outbox tem retenção de 90 d (padrão mig 292); entrega = messaging_outbox
  email_message_id text,                -- EMAIL: não há outbox de e-mail; o passo é o dono do envio
  offered_slots timestamptz[],          -- S2/S2_RE/S4B: os 3 horários oferecidos; a escolha 1/2/3 lê daqui (SUP-24)
  CHECK ((status = 'SKIPPED') = (skip_reason IS NOT NULL)),
  CHECK ((medium = 'WHATSAPP' AND status = 'QUEUED') = (outbox_id IS NOT NULL)),
  CHECK ((medium = 'EMAIL' AND status = 'QUEUED') = (email_message_id IS NOT NULL)),
  CHECK (status <> 'FIRED' OR medium = 'TIMER'),                              -- SUP-22: FIRED só com TIMER
  CHECK (medium <> 'TIMER' OR status IN ('SCHEDULED','CANCELLED','FIRED')),   -- SUP-22: TIMER nunca QUEUED/SKIPPED
  CHECK (offered_slots IS NULL OR cardinality(offered_slots) = 3),
  UNIQUE (instance_id, step_code, medium)
);

CREATE TABLE regua_recruiter_signals (  -- tarefa do recrutador (DF-14)
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id uuid NOT NULL REFERENCES regua_instances(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('CALL_PROFILE','CALL_PRESCREENING','BLOCKED_PRESCREENING','VALIDATE_SHIFTS','MANUAL_OUT_OF_RADIUS')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid,
  resolution text CHECK (resolution IN ('CALL_DONE','APPROVED','DISMISSED')),
  CHECK ((resolved_at IS NULL) = (resolution IS NULL))
);
CREATE UNIQUE INDEX regua_signal_one_open ON regua_recruiter_signals (instance_id, kind) WHERE resolved_at IS NULL;

-- motivo do declínio do convite: fato distinto e posterior ao declínio (que mora no WJA REJECTED + stage_history)
CREATE TABLE invite_decline_reasons (
  stage_history_id uuid PRIMARY KEY REFERENCES worker_job_application_stage_history(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('HORARIO','DISTANCIA','PERFIL_PACIENTE','OUTRO')),
  answered_at timestamptz NOT NULL DEFAULT now()
);

-- SUP-19: só o que os adapters usam. REVOKE do default privilege (mig 269 dá arwd a toda tabela nova).
-- DELETE só onde a retenção da DF-23 apaga (regua_instances, invite_decline_reasons); a cascata cuida dos filhos.
REVOKE ALL ON regua_instances, regua_steps, regua_recruiter_signals, invite_decline_reasons FROM PUBLIC, app_runtime, app_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON regua_instances TO app_runtime, app_system;
GRANT SELECT, INSERT, UPDATE ON regua_steps TO app_runtime, app_system;
GRANT SELECT, INSERT, UPDATE ON regua_recruiter_signals TO app_runtime, app_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON invite_decline_reasons TO app_runtime, app_system;

-- DF-23 (T091): retenção de 90 d, mesma janela do outbox (mig 087:24-27). regua_instances some 90 d após ended_at
-- (steps e sinais vão por ON DELETE CASCADE); instância aberta (ended_at NULL) nunca é apagada. invite_decline_reasons
-- some 90 d após answered_at. SECURITY INVOKER: roda com o DELETE que o SUP-19 deu a app_runtime/app_system.
-- Chamada por MessagingRetentionService (job semanal da mig 087).
CREATE OR REPLACE FUNCTION fn_purge_regua_retention()
RETURNS TABLE(instances_deleted BIGINT, reasons_deleted BIGINT) AS $$
DECLARE
  v_instances BIGINT;
  v_reasons BIGINT;
BEGIN
  DELETE FROM regua_instances WHERE ended_at < now() - interval '90 days';
  GET DIAGNOSTICS v_instances = ROW_COUNT;

  DELETE FROM invite_decline_reasons WHERE answered_at < now() - interval '90 days';
  GET DIAGNOSTICS v_reasons = ROW_COUNT;

  RETURN QUERY SELECT v_instances, v_reasons;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION fn_purge_regua_retention IS 'DF-23: apaga regua_instances (cascata em steps/sinais) 90 d após ended_at e invite_decline_reasons 90 d após answered_at.';
GRANT EXECUTE ON FUNCTION fn_purge_regua_retention() TO app_runtime, app_system;

-- Revisão de coluna do BI (spec 124, mig 620: iam.mcp_ro_column_review): coluna de TEXTO sem linha 'libera' nasce
-- negada à enlite_mcp_ro e o CA-5(a) acusa. Liberado = código fechado (CHECK ou union do domínio), sem PII e sem
-- texto livre. email_message_id fica negado: id opaco do provedor de e-mail, sem valor de BI e pode trazer host
-- do remetente — fechado por padrão. Os GRANTs saem do iam.mcp_ro_reconcile_grants() no boot (runner).
INSERT INTO iam.mcp_ro_column_review (schema_name, table_name, column_name, decisao, motivo) VALUES
  ('public','regua_instances','regua','libera','revisado'),
  ('public','regua_instances','end_reason','libera','revisado'),
  ('public','regua_steps','step_code','libera','revisado'),
  ('public','regua_steps','medium','libera','revisado'),
  ('public','regua_steps','variant','libera','revisado'),
  ('public','regua_steps','status','libera','revisado'),
  ('public','regua_steps','skip_reason','libera','revisado'),
  ('public','regua_steps','email_message_id','nega','operacional'),
  ('public','regua_recruiter_signals','kind','libera','revisado'),
  ('public','regua_recruiter_signals','resolution','libera','revisado'),
  ('public','invite_decline_reasons','reason','libera','revisado')
ON CONFLICT DO NOTHING;
