-- 612 — spec 116 (fase 6, D-22): âncora do extremo baixo da pergunta de pré-triagem = exemplo de resposta que NÃO cumpre,
-- escrito pelo recrutador (nunca copiado de resposta real) e que nunca vai para a Talentum. Aditiva, NULL por padrão;
-- vaga sem exemplo segue igual. Branco nunca chega ao banco (controller converte em NULL); o CHECK é a segunda trava.
-- ROLLBACK: migrations/pending/ROLLBACK_612_prescreening_question_low_anchor.sql
SET LOCAL lock_timeout = '5s';

ALTER TABLE job_posting_prescreening_questions
  ADD COLUMN IF NOT EXISTS low_anchor text NULL;

ALTER TABLE job_posting_prescreening_questions
  DROP CONSTRAINT IF EXISTS chk_prescreening_question_low_anchor_not_blank;
ALTER TABLE job_posting_prescreening_questions
  ADD CONSTRAINT chk_prescreening_question_low_anchor_not_blank
  CHECK (low_anchor IS NULL OR btrim(low_anchor) <> '');
