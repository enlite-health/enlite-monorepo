-- 608 — spec 114 (prescreening-service, T021): recibo dos eventos de pré-screening que o serviço nos manda (§9.2).
-- Dona de "o que o serviço nos mandou e o que isso fez no card". O serviço é dono da sessão; aqui só ids e enums, sem PII.
-- O status do pré-screening é DERIVADO destes recibos na leitura, não é coluna (um dono por conceito).
-- A lista de `card_outcome` é `PRESCREENING_EVENT_OUTCOMES` (src/modules/matching/domain/prescreeningEventContract.ts);
-- tests/e2e/prescreening-service-events.e2e.test.ts trava os dois lados.
-- Runner envolve em transação. Idempotente (2×). Sem RLS (tabela de integração). Sem DELETE: retenção depende dos advogados.
-- ROLLBACK: migrations/pending/ROLLBACK_608_prescreening_event_receipt.sql
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS prescreening_event_receipt (
  event_id       UUID         PRIMARY KEY,
  session_id     UUID         NOT NULL,
  worker_id      UUID         NOT NULL,   -- só rastreio, sem FK: o evento pode apontar worker já removido; não entra no repasse de merge
  job_posting_id UUID         NOT NULL,   -- idem
  event_type     TEXT         NOT NULL CONSTRAINT prescreening_event_receipt_type_check
    CHECK (event_type IN ('INITIATED','IN_PROGRESS','COMPLETED','ANALYZED','EXPIRED','STATUS_CHANGED','WITHDRAWN')),
  verdict        TEXT         NULL CONSTRAINT prescreening_event_receipt_verdict_check
    CHECK (verdict IS NULL OR verdict IN ('QUALIFIED','NOT_QUALIFIED','IN_DOUBT','PENDING','EXPIRED')),
  score          NUMERIC(4,2) NULL CONSTRAINT prescreening_event_receipt_score_check
    CHECK (score IS NULL OR (score >= 0 AND score <= 10)),
  source         TEXT         NOT NULL CONSTRAINT prescreening_event_receipt_source_check
    CHECK (source IN ('engine','human','timer','worker')),
  occurred_at    TIMESTAMPTZ  NOT NULL,
  received_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  card_outcome   TEXT         NOT NULL CONSTRAINT prescreening_event_receipt_card_outcome_check
    CHECK (card_outcome IN ('CARD_MOVED','CARD_SAME_STAGE','CARD_KEPT_HIGHER_STAGE','SKIPPED_NO_WORKER_OR_JOB',
      'SKIPPED_UNMAPPED_LABEL','SKIPPED_LATE_EXPIRED','SKIPPED_HUMAN_CONFLICT','SKIPPED_AFTER_MANUAL',
      'SKIPPED_HUMAN_LAST','SKIPPED_NO_VERDICT','SKIPPED_VACANCY_INACTIVE','SKIPPED_STALE_EVENT','SKIPPED_WITHDRAWN'))
);

CREATE INDEX IF NOT EXISTS idx_prescreening_event_receipt_session
  ON prescreening_event_receipt (session_id, occurred_at);

COMMENT ON TABLE prescreening_event_receipt IS
  'Recibo de cada evento de pré-screening recebido do serviço (spec 114): só ids e enums, sem PII. O status do pré-screening é derivado daqui, não é coluna. Só INSERT: o recibo é fato.';

REVOKE ALL ON prescreening_event_receipt FROM PUBLIC;
GRANT SELECT, INSERT ON prescreening_event_receipt TO app_runtime, app_system;
