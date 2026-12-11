-- ROLLBACK_612_prescreening_question_low_anchor.sql — par de rollback da migration 612 (spec 116, T605a). Só roda quando alguém aponta o caminho.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE job_posting_prescreening_questions DROP CONSTRAINT IF EXISTS chk_prescreening_question_low_anchor_not_blank;
ALTER TABLE job_posting_prescreening_questions DROP COLUMN IF EXISTS low_anchor;
COMMIT;
