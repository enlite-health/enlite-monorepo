-- ROLLBACK_609_worker_withdrew_rejection_category.sql — par de rollback da migration 609 (spec 114, T046). Só roda quando alguém aponta o caminho.
-- Recria as duas listas sem `WORKER_WITHDREW`. Antes, desligar a rota de eventos (o código que grava o valor) e conferir que ele não existe mais:
-- se existir linha com o valor, o ADD CONSTRAINT falharia; por isso o bloco recusa de saída (a transação inteira desfaz).
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF (SELECT count(*) FROM encuadres WHERE rejection_reason_category = 'WORKER_WITHDREW') > 0
     OR (SELECT count(*) FROM worker_job_application_stage_history WHERE reason_category = 'WORKER_WITHDREW') > 0 THEN
    RAISE EXCEPTION 'ROLLBACK_609: ainda há linhas com WORKER_WITHDREW; tratar antes de reverter';
  END IF;
END $$;

ALTER TABLE encuadres DROP CONSTRAINT IF EXISTS encuadres_rejection_reason_category_check;
ALTER TABLE encuadres ADD CONSTRAINT encuadres_rejection_reason_category_check
  CHECK (rejection_reason_category IN (
    'DISTANCE', 'SCHEDULE_INCOMPATIBLE', 'INSUFFICIENT_EXPERIENCE',
    'SALARY_EXPECTATION', 'WORKER_DECLINED', 'OVERQUALIFIED',
    'DEPENDENCY_MISMATCH', 'TALENTUM_NOT_QUALIFIED', 'TALENTUM_EXPIRED', 'OTHER'
  ));

ALTER TABLE worker_job_application_stage_history DROP CONSTRAINT IF EXISTS wjash_reason_category_check;
ALTER TABLE worker_job_application_stage_history ADD CONSTRAINT wjash_reason_category_check CHECK (
  reason_category IS NULL OR reason_category IN (
    'ENCUADRE_ANTECIPADO','REAPROVEITADO_DE_OUTRA_VAGA','INDICACAO_DA_EQUIPE',
    'DISTANCE','SCHEDULE_INCOMPATIBLE','INSUFFICIENT_EXPERIENCE','SALARY_EXPECTATION','WORKER_DECLINED',
    'OVERQUALIFIED','DEPENDENCY_MISMATCH','TALENTUM_NOT_QUALIFIED','TALENTUM_EXPIRED',
    'REAVALIACAO','REJEITADO_POR_ENGANO',
    'OTHER'
  )
);
COMMIT;
