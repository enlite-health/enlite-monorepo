-- 602 — reporte diario: a resposta da OM (múltipla escolha) e as seleções da lista (change reporte-diario-pendente-om-cifra, F4B, DC-8).
--
-- Desenho (modelar-dado, Conceito 2): UMA linha por item em `daily_report_answers` (mantém os `uq_daily_report_answers_*`, o XOR opção/contagem e as FK),
-- com `option_code ∈ {NINGUNA, LISTA}` (as 2 opções entram pela 601); as seleções da lista moram na tabela filha `daily_report_answer_picks`.
--   · `daily_report_answers.answer_id`  — identidade da linha-pai, alvo da FK das picks (NOT NULL DEFAULT gen_random_uuid(), único).
--   · pick só existe sob um pai `LISTA` (trigger); a opção pertence à MESMA versão do PTI do informe e ao MESMO item (trigger);
--     `LISTA` exige ≥ 1 pick no commit (constraint trigger DEFERRABLE INITIALLY DEFERRED); imutável como o informe (molde 590).
-- As mensagens de exceção NUNCA citam rótulo nem resposta (texto clínico): só o código da regra.
-- Aditiva e idempotente (IF NOT EXISTS / DROP IF EXISTS / CREATE OR REPLACE). O runner envolve em transação.
-- Rollback: migrations/pending/ROLLBACK_602_daily_report_answer_picks.sql (recusa se existir pick gravada; depois, conserto para frente).

-- ── 1. Identidade da resposta (alvo da FK das picks) ────────────────────────
-- `IF NOT EXISTS` + sem PK: a tabela não é reescrita por troca de chave, e re-rodar a migration não duplica nada.
ALTER TABLE daily_report_answers ADD COLUMN IF NOT EXISTS answer_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_report_answers_answer_id ON daily_report_answers (answer_id);

-- ── 2. Seleções da lista ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS daily_report_answer_picks (
  answer_id    uuid NOT NULL REFERENCES daily_report_answers (answer_id) ON DELETE CASCADE,
  om_option_id uuid NOT NULL REFERENCES therapeutic_project_om_options (id) ON DELETE CASCADE,
  CONSTRAINT daily_report_answer_picks_pkey PRIMARY KEY (answer_id, om_option_id)
);
CREATE INDEX IF NOT EXISTS idx_daily_report_answer_picks_option ON daily_report_answer_picks (om_option_id);

-- ── 3. A pick só vale sob pai LISTA, com opção da mesma versão e do mesmo item ─
CREATE OR REPLACE FUNCTION fn_602_pick_coerente()
RETURNS TRIGGER AS $$
DECLARE
  pai RECORD;
  opcao RECORD;
BEGIN
  SELECT a.scale_code, a.option_code, a.objective_id, a.activity_id, r.pti_version_id
    INTO pai
    FROM daily_report_answers a JOIN daily_reports r ON r.id = a.report_id
   WHERE a.answer_id = NEW.answer_id;
  IF NOT FOUND OR pai.scale_code IS DISTINCT FROM 'OM' OR pai.option_code IS DISTINCT FROM 'LISTA' THEN
    RAISE EXCEPTION 'daily_report_pick_pai_invalido: pick só existe sob uma resposta OM com opção LISTA' USING ERRCODE = '23514';
  END IF;
  SELECT o.pti_version_id, o.objective_id, o.activity_id INTO opcao FROM therapeutic_project_om_options o WHERE o.id = NEW.om_option_id;
  IF NOT FOUND
     OR opcao.pti_version_id IS DISTINCT FROM pai.pti_version_id
     OR opcao.objective_id IS DISTINCT FROM pai.objective_id
     OR opcao.activity_id IS DISTINCT FROM pai.activity_id THEN
    RAISE EXCEPTION 'daily_report_pick_opcao_alheia: a opção não é da lista deste item na versão do PTI do informe' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_602_pick_coerente ON daily_report_answer_picks;
CREATE TRIGGER trg_602_pick_coerente
  BEFORE INSERT ON daily_report_answer_picks
  FOR EACH ROW EXECUTE FUNCTION fn_602_pick_coerente();

-- ── 4. LISTA exige ≥ 1 pick no commit (a pick entra DEPOIS da linha-pai, na mesma transação) ─
CREATE OR REPLACE FUNCTION fn_602_lista_exige_pick()
RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM daily_report_answer_picks p WHERE p.answer_id = NEW.answer_id) THEN
    RAISE EXCEPTION 'daily_report_lista_sem_pick: resposta OM com opção LISTA exige ao menos uma pick' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_602_lista_exige_pick ON daily_report_answers;
CREATE CONSTRAINT TRIGGER trg_602_lista_exige_pick
  AFTER INSERT ON daily_report_answers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.scale_code = 'OM' AND NEW.option_code = 'LISTA')
  EXECUTE FUNCTION fn_602_lista_exige_pick();

-- ── 5. Imutabilidade (molde 590): UPDATE nunca; DELETE só com a cadeia quebrada (o que o CASCADE do purge faz) ─
CREATE OR REPLACE FUNCTION fn_602_pick_imutavel()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'daily_report_imutavel: pick de informe recebido não se edita (DC-7)' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM daily_report_answers a WHERE a.answer_id = OLD.answer_id)
     AND EXISTS (SELECT 1 FROM therapeutic_project_om_options o WHERE o.id = OLD.om_option_id) THEN
    RAISE EXCEPTION 'daily_report_imutavel: pick de informe recebido não se apaga (DC-7)' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_602_pick_imutavel ON daily_report_answer_picks;
CREATE TRIGGER trg_602_pick_imutavel
  BEFORE UPDATE OR DELETE ON daily_report_answer_picks
  FOR EACH ROW EXECUTE FUNCTION fn_602_pick_imutavel();

-- ── 6. RLS: segue a resposta (molde 590) ─────────────────────────────────────
ALTER TABLE daily_report_answer_picks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS daily_report_answer_picks_follow_answer ON daily_report_answer_picks;
CREATE POLICY daily_report_answer_picks_follow_answer ON daily_report_answer_picks FOR ALL USING (
  (
    NULLIF(current_setting('app.system_context', true), '') IS NOT NULL
    AND pg_has_role(current_user, 'app_system', 'MEMBER')
  )
  OR EXISTS (SELECT 1 FROM daily_report_answers a WHERE a.answer_id = daily_report_answer_picks.answer_id)
);

-- ── 7. COMMENTs ──────────────────────────────────────────────────────────────
COMMENT ON COLUMN daily_report_answers.answer_id IS 'Identidade da linha de resposta (alvo da FK de daily_report_answer_picks). Gerada pelo banco; não é dado do informe.';
COMMENT ON TABLE daily_report_answer_picks IS
  'Seleções da lista de sinais numa resposta OM com opção LISTA (DC-8): UMA linha por sinal marcado. Imutável como o informe. '
  'DADO CLÍNICO (qual sinal foi observado): só o id da opção aqui; o rótulo está cifrado em therapeutic_project_om_options e só sai com daily_report_narrative:read. REVOGADA do enlite_mcp_ro.';
COMMENT ON COLUMN daily_report_answer_picks.om_option_id IS 'Opção da lista da MESMA versão do PTI do informe e do MESMO item da resposta (trigger trg_602_pick_coerente).';

-- ── 8. Privilégios: SELECT + INSERT (imutável); enlite_mcp_ro sem acesso ─────
DO $$
DECLARE
  r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_runtime', 'app_system', 'enlite_runtime', 'enlite_system'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT SELECT, INSERT ON daily_report_answer_picks TO %I', r);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON daily_report_answer_picks FROM %I', r);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'enlite_mcp_ro') THEN
    EXECUTE 'REVOKE ALL ON daily_report_answer_picks FROM enlite_mcp_ro';
  END IF;
END
$$;
