-- 601_daily_report_om_opcoes.sql — change reporte-diario-pendente-om-cifra, F4A (D842, DC-9, DC-19..DC-22).
-- (1) A escala OM (MULTI_CHOICE) ganha suas 2 opções: NINGUNA e LISTA (aviso IMEDIATO à coordenação) — textos da planilha da 092 (E2 OM).
-- (2) A LISTA DE SINAIS da OM por paciente: `therapeutic_project_om_options`, UMA linha por (versão do PTI, item, posição), rótulo CIFRADO.
--     Nasce no editor do PTI (único escritor: TherapeuticProjectRepository.createVersion). Imutável como a versão do PTI.
-- Fora da cópia prd→stg: a versão do PTI já está em SKIP_TABLES (bin/prd_para_stg_allowlist.py); a lista é filha dela.

-- ── 1. Opções da escala OM ───────────────────────────────────────────────────
INSERT INTO daily_report_scale_options (scale_code, option_code, position, label_es, meaning_es, score, alert_kind, alert_text_es, asks_reason) VALUES
  ('OM', 'NINGUNA', 1, 'Ninguna', 'No se observó ninguna de las señales de la lista del PT durante la guardia.', NULL, NULL, NULL, false),
  ('OM', 'LISTA', 2, 'Opciones de la lista', 'Se observó al menos una de las señales de la lista del PT durante la guardia.', NULL, 'IMMEDIATE', 'Cualquier opción marcada avisa a coordinación', false)
ON CONFLICT (scale_code, option_code) DO NOTHING;

-- ── 2. Lista de sinais por versão do PTI ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS therapeutic_project_om_options (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pti_version_id  uuid NOT NULL REFERENCES patient_therapeutic_projects(id) ON DELETE CASCADE,
  objective_id    uuid REFERENCES therapeutic_specific_objectives(id),
  activity_id     uuid REFERENCES therapeutic_activities(id),
  position        smallint NOT NULL,
  label_encrypted text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT therapeutic_project_om_options_item_um
    CHECK ((objective_id IS NULL) <> (activity_id IS NULL)),
  CONSTRAINT therapeutic_project_om_options_position
    CHECK (position BETWEEN 1 AND 20),
  CONSTRAINT therapeutic_project_om_options_label_len
    CHECK (char_length(btrim(label_encrypted)) > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_tp_om_options_objective
  ON therapeutic_project_om_options (pti_version_id, objective_id, position) WHERE objective_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_tp_om_options_activity
  ON therapeutic_project_om_options (pti_version_id, activity_id, position) WHERE activity_id IS NOT NULL;

-- ── 3. RLS: segue a versão do PTI (molde 590) ────────────────────────────────
ALTER TABLE therapeutic_project_om_options ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS therapeutic_project_om_options_follow_version ON therapeutic_project_om_options;
CREATE POLICY therapeutic_project_om_options_follow_version ON therapeutic_project_om_options FOR ALL USING (
  (
    NULLIF(current_setting('app.system_context', true), '') IS NOT NULL
    AND pg_has_role(current_user, 'app_system', 'MEMBER')
  )
  OR EXISTS (SELECT 1 FROM patient_therapeutic_projects v WHERE v.id = therapeutic_project_om_options.pti_version_id)
);

-- ── 4. Imutabilidade (a lista é tão imutável quanto a versão do PTI) ─────────
-- A mensagem NUNCA cita o rótulo (texto clínico): só o código da regra.
CREATE OR REPLACE FUNCTION fn_601_tp_om_option_imutavel()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'tp_om_option_imutavel: sinal da lista do PTI não se edita' USING ERRCODE = '55000';
  END IF;
  -- DELETE: só quando a cadeia versão → paciente já está QUEBRADA (o que o CASCADE do purge faz); direto, nunca.
  IF EXISTS (
    SELECT 1 FROM patient_therapeutic_projects v
      JOIN patients p ON p.id = v.patient_id
     WHERE v.id = OLD.pti_version_id
  ) THEN
    RAISE EXCEPTION 'tp_om_option_imutavel: sinal da lista do PTI não se apaga' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_601_tp_om_option_imutavel ON therapeutic_project_om_options;
CREATE TRIGGER trg_601_tp_om_option_imutavel
  BEFORE UPDATE OR DELETE ON therapeutic_project_om_options
  FOR EACH ROW EXECUTE FUNCTION fn_601_tp_om_option_imutavel();

-- ── 5. COMMENTs ──────────────────────────────────────────────────────────────
COMMENT ON TABLE therapeutic_project_om_options IS
  'Lista de sinais da escala OM por versão do PTI (D842). Uma linha por (versão, objetivo OU atividade, posição). IMUTÁVEL como a versão. '
  'DADO CLÍNICO: label_encrypted é texto clínico cifrado, NUNCA em log. Satélite da versão do PTI: RLS segue a versão, purge por CASCADE. REVOGADA do enlite_mcp_ro.';
COMMENT ON COLUMN therapeutic_project_om_options.label_encrypted IS 'Texto clínico cifrado (KMS, chave worker-data-key), NUNCA em log/erro. A unicidade do texto é do domínio (só existe cifrado).';
COMMENT ON COLUMN therapeutic_project_om_options.position IS '1..20, ordem em que o CTM escreveu os sinais do item.';
COMMENT ON COLUMN therapeutic_project_om_options.objective_id IS 'Item da lista: objetivo OU atividade (exatamente um).';

-- ── 6. Privilégios: SELECT + INSERT (sem UPDATE/DELETE/TRUNCATE); enlite_mcp_ro sem acesso ──
DO $$
DECLARE
  r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_runtime', 'app_system', 'enlite_runtime', 'enlite_system'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT SELECT, INSERT ON therapeutic_project_om_options TO %I', r);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON therapeutic_project_om_options FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'enlite_mcp_ro') THEN
    EXECUTE 'REVOKE ALL ON therapeutic_project_om_options FROM enlite_mcp_ro';
  END IF;
END
$$;
