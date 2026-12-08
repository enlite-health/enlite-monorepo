-- 606 — spec 111 (rastreabilidade do webhook Talentum): a linha da inbox ganha `card_outcome`, o que o evento fez no card do Kanban.
-- Hoje `state = PROCESSED` diz só "o processador terminou"; não diz se o card andou, ficou parado ou foi pulado. A coluna é gravada
-- pelo código novo na MESMA transação que marca PROCESSED. Linhas antigas ficam NULL (sem backfill: não há como reconstruir o motivo).
-- A lista do CHECK é a mesma de `TALENTUM_CARD_OUTCOMES` (src/modules/matching/domain/TalentumCardOutcome.ts); o teste
-- tests/e2e/talentum-card-outcome-check.e2e.test.ts trava os dois lados.
-- Runner envolve em transação. Idempotente (2×). Sem GRANT/REVOKE (a tabela já é do enlite_app).
-- ROLLBACK: migrations/pending/ROLLBACK_606_talentum_inbox_card_outcome.sql
SET LOCAL lock_timeout = '5s';

ALTER TABLE talentum_webhook_inbox ADD COLUMN IF NOT EXISTS card_outcome TEXT NULL;

ALTER TABLE talentum_webhook_inbox DROP CONSTRAINT IF EXISTS talentum_webhook_inbox_card_outcome_check;
ALTER TABLE talentum_webhook_inbox ADD CONSTRAINT talentum_webhook_inbox_card_outcome_check CHECK (
  card_outcome IS NULL OR card_outcome IN (
    'CARD_MOVED', 'CARD_SAME_STAGE', 'CARD_KEPT_HIGHER_STAGE',
    'SKIPPED_NO_WORKER_OR_JOB', 'SKIPPED_UNMAPPED_LABEL', 'SKIPPED_LATE_EXPIRED', 'SKIPPED_HUMAN_CONFLICT',
    'SKIPPED_AFTER_MANUAL', 'SKIPPED_HUMAN_LAST', 'SKIPPED_NO_VERDICT', 'SKIPPED_VACANCY_INACTIVE',
    'JOB_POSTING_EVENT'
  )
);

COMMENT ON COLUMN talentum_webhook_inbox.card_outcome IS
  'What the event did to the Kanban card (written with state=PROCESSED). CARD_MOVED includes a card created by the upsert (no previous stage) and the revert of an automatic rejection. NULL = row older than migration 606 or not PROCESSED. No PII.';
