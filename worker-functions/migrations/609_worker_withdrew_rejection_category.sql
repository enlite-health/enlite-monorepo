-- 609 — spec 114 (prescreening-service, T046): a desistência do prestador (`WITHDRAWN`, DF-21) vira recusa com categoria própria
-- `WORKER_WITHDREW`. Só o valor novo entra nas duas CHECKs; as listas são as da 596 (última que as define) + o valor.
-- Aditiva: nenhuma coluna ou linha muda. A categoria é só do sistema (fica fora de `REJECTION_REASON_CATEGORIES` e de `ALL_MOVE_REASONS`).
-- Roda como enlite_app em prd: só ALTER das tabelas dela, sem GRANT/REVOKE. Runner envolve em transação. Idempotente (2×).
-- ROLLBACK: migrations/pending/ROLLBACK_609_worker_withdrew_rejection_category.sql
SET LOCAL lock_timeout = '5s';

ALTER TABLE encuadres DROP CONSTRAINT IF EXISTS encuadres_rejection_reason_category_check;
ALTER TABLE encuadres ADD CONSTRAINT encuadres_rejection_reason_category_check
  CHECK (rejection_reason_category IN (
    'DISTANCE', 'SCHEDULE_INCOMPATIBLE', 'INSUFFICIENT_EXPERIENCE',
    'SALARY_EXPECTATION', 'WORKER_DECLINED', 'OVERQUALIFIED',
    'DEPENDENCY_MISMATCH', 'TALENTUM_NOT_QUALIFIED', 'TALENTUM_EXPIRED', 'WORKER_WITHDREW', 'OTHER'
  ));

ALTER TABLE worker_job_application_stage_history DROP CONSTRAINT IF EXISTS wjash_reason_category_check;
ALTER TABLE worker_job_application_stage_history ADD CONSTRAINT wjash_reason_category_check CHECK (
  reason_category IS NULL OR reason_category IN (
    'ENCUADRE_ANTECIPADO','REAPROVEITADO_DE_OUTRA_VAGA','INDICACAO_DA_EQUIPE',
    'DISTANCE','SCHEDULE_INCOMPATIBLE','INSUFFICIENT_EXPERIENCE','SALARY_EXPECTATION','WORKER_DECLINED',
    'OVERQUALIFIED','DEPENDENCY_MISMATCH','TALENTUM_NOT_QUALIFIED','TALENTUM_EXPIRED','WORKER_WITHDREW',
    'REAVALIACAO','REJEITADO_POR_ENGANO',
    'OTHER'
  )
);
