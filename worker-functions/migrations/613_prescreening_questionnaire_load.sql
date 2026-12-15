-- 613 — recibo da carga do questionário no prescreening-service (spec 120, §9.2).
-- "Pode postular" passa a exigir este recibo: ele prova que o serviço tem a versão ATUAL das perguntas da vaga.
-- Gravado só por LoadJobPostingQuestionnaireUseCase sob lockQuestionnaireWrite; apagado pelo trigger abaixo a cada
-- escrita em job_posting_prescreening_questions (a edição invalida o recibo; só uma nova carga o recria).
-- Roda como `enlite_app` (dona da tabela em prd); no CI roda como superuser. Idempotente (2×). Sem BEGIN/COMMIT (o runner envolve).

CREATE TABLE IF NOT EXISTS prescreening_questionnaire_load (
  job_posting_id uuid PRIMARY KEY REFERENCES job_postings(id) ON DELETE CASCADE,
  loaded_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE prescreening_questionnaire_load IS
  'cache: o serviço (dono: prescreening-service, prescreening.questionnaire_version) tem a versão das perguntas ATUAIS desta vaga. Apagado por trigger a cada escrita em job_posting_prescreening_questions; gravado só por LoadJobPostingQuestionnaireUseCase sob lockQuestionnaireWrite.';

-- FOR EACH ROW com COALESCE(NEW,OLD), sem REFERENCING (molde das migrations 310 e 321): no DELETE a linha nova não existe.
CREATE OR REPLACE FUNCTION fn_invalidate_prescreening_questionnaire_load()
RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM prescreening_questionnaire_load
   WHERE job_posting_id = COALESCE(NEW.job_posting_id, OLD.job_posting_id);
  RETURN NULL;  -- AFTER trigger: o retorno é ignorado.
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_invalidate_prescreening_questionnaire_load ON job_posting_prescreening_questions;
CREATE TRIGGER trg_invalidate_prescreening_questionnaire_load
  AFTER INSERT OR UPDATE OR DELETE ON job_posting_prescreening_questions
  FOR EACH ROW
  EXECUTE FUNCTION fn_invalidate_prescreening_questionnaire_load();

-- Guardado por existência do role: local/CI não têm `enlite_app` (em prd ela é dona e o GRANT é no-op).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'enlite_app') THEN
    GRANT SELECT, INSERT, DELETE ON prescreening_questionnaire_load TO enlite_app;
  END IF;
END $$;

-- Em prd o app roda como app_runtime/app_system (mig 269), não como a dona: o UoW faz UPSERT no recibo e o trigger (invoker)
-- faz DELETE a cada escrita de pergunta. Sem este GRANT toda escrita de pergunta quebra. Sem guarda de role (molde 608).
GRANT SELECT, INSERT, UPDATE, DELETE ON prescreening_questionnaire_load TO app_runtime, app_system;
