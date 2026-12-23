-- Migration 627: the account merge may move the owner of immutable rows (spec 133, C5)
--
-- The merge moves every foreign key to `workers` with an UPDATE. Three BEFORE UPDATE triggers refused it and the whole merge was
-- rolled back: daily_reports (590, 55000), patient_itinerary_substitution_request (548, 55000) and patient_itinerary_absence
-- (484, 23514, cancelled absence or assignment that already ended). Each function below is the previous body in full, plus the
-- merge exception. Content stays immutable, DELETE stays refused, and the owner changes ONLY inside the transaction of the merge
-- (or of its undo), recognized by one predicate: fn_worker_merge_moves_owner.
--
-- picl_request_fk carries the outgoing worker of the request and of its log: two tables, two UPDATEs. It becomes DEFERRABLE, still
-- INITIALLY IMMEDIATE, so nobody else sees a difference; the merge defers it and checks it again before the end.
--
-- Additive and idempotent. No table rewrite and no row read (ALTER CONSTRAINT only touches the catalog). The runner wraps it in a
-- transaction. Rollback: `migrations/pending/ROLLBACK_627_worker_merge_moves_immutable_rows.sql`.

SET LOCAL lock_timeout = '5s';

-- created_at DEFAULT now() and undone_at = now() are the START of the transaction, so equality with now() is only true inside the
-- transaction that wrote the row. DEFINER: the answer cannot depend on the caller's grants on the merge tables.
-- pg_temp last: left out, it is searched first and a temporary table with the same name would answer for the real one.
-- shortcut: trusts whoever can write worker_merge_audit/worker_merge_snapshots; tighten the grants if runtime roles stop merging.
CREATE OR REPLACE FUNCTION fn_worker_merge_moves_owner(p_from UUID, p_to UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM worker_merge_audit m
     WHERE m.absorbed_id = p_from AND m.survivor_id = p_to AND m.created_at = now()
  ) OR EXISTS (
    SELECT 1 FROM worker_merge_audit m
      JOIN worker_merge_snapshots s ON s.merge_audit_id = m.id
     WHERE m.survivor_id = p_from AND m.absorbed_id = p_to AND s.undone_at = now()
  );
$$;
REVOKE ALL ON FUNCTION fn_worker_merge_moves_owner(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fn_worker_merge_moves_owner(UUID, UUID) TO app_runtime, app_system;

COMMENT ON FUNCTION fn_worker_merge_moves_owner(UUID, UUID) IS
  'TRUE only inside the transaction that is merging p_from into p_to, or undoing the merge that had p_from as survivor and p_to as absorbed. Single predicate for every trigger that guards the owner of an immutable row.';

CREATE OR REPLACE FUNCTION fn_092_daily_report_imutavel()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Account merge (and its undo): only the owner may change. Nested IF: EXECUTE on the helper is needed only here.
    IF NEW.worker_id IS DISTINCT FROM OLD.worker_id AND to_jsonb(NEW) - 'worker_id' = to_jsonb(OLD) - 'worker_id' THEN
      IF fn_worker_merge_moves_owner(OLD.worker_id, NEW.worker_id) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'daily_report_imutavel: informe recebido não se edita (DC-7)' USING ERRCODE = '55000';
  END IF;
  -- DELETE: só quando a cadeia faixa → serviço → paciente já está QUEBRADA (o que o CASCADE do purge faz, em qualquer ordem entre
  -- faixa, serviço e versão do PTI); direto, nunca.
  IF EXISTS (
    SELECT 1 FROM patient_itinerary_slot s
      JOIN patient_contracted_services c ON c.id = s.contracted_service_id
      JOIN patients p ON p.id = c.patient_id
     WHERE s.id = OLD.slot_id
  ) THEN
    RAISE EXCEPTION 'daily_report_imutavel: informe recebido não se apaga (DC-7)' USING ERRCODE = '55000';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION fn_pisr_imutavel()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.contracted_service_id IS DISTINCT FROM OLD.contracted_service_id
     OR NEW.reason_code IS DISTINCT FROM OLD.reason_code
     OR NEW.country IS DISTINCT FROM OLD.country
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'pisr_imutavel: o cabeçalho do pedido só aceita undone_at/undone_by' USING ERRCODE = '55000';
  END IF;
  -- Account merge (and its undo): the outgoing worker may change. Nested IF: EXECUTE on the helper is needed only here.
  IF NEW.outgoing_worker_id IS DISTINCT FROM OLD.outgoing_worker_id THEN
    IF NOT fn_worker_merge_moves_owner(OLD.outgoing_worker_id, NEW.outgoing_worker_id) THEN
      RAISE EXCEPTION 'pisr_imutavel: o cabeçalho do pedido só aceita undone_at/undone_by' USING ERRCODE = '55000';
    END IF;
  END IF;
  IF OLD.undone_at IS NOT NULL
     AND (NEW.undone_at IS DISTINCT FROM OLD.undone_at OR NEW.undone_by IS DISTINCT FROM OLD.undone_by) THEN
    RAISE EXCEPTION 'pisr_desfeito_nao_reabre: pedido desfeito não se reabre nem se reescreve' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION fn_patient_itinerary_absence_validate()
RETURNS TRIGGER AS $$
DECLARE
  v_worker_id     UUID;
  v_status        TEXT;
  v_valid_from    DATE;
  v_valid_to      DATE;
  v_weekday       SMALLINT;
  v_service_id    UUID;
  v_wja_worker_id UUID;
  v_jp_service_id UUID;
  v_is_merge      BOOLEAN := FALSE;
BEGIN
  -- imutabilidade e "cancelada não volta" só fazem sentido com OLD (UPDATE).
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.assignment_id, NEW.on_date) IS DISTINCT FROM (OLD.assignment_id, OLD.on_date) THEN
      RAISE EXCEPTION 'piab_chave_imutavel' USING ERRCODE = '23514';
    END IF;

    -- Account merge (and its undo): the substitute's account changed, not the absence. A cancelled absence, or one whose
    -- assignment already ended, still has to follow its owner. Nested IF: EXECUTE on the helper is needed only here.
    IF NEW.substitute_worker_id IS DISTINCT FROM OLD.substitute_worker_id
       AND to_jsonb(NEW) - 'substitute_worker_id' = to_jsonb(OLD) - 'substitute_worker_id' THEN
      v_is_merge := fn_worker_merge_moves_owner(OLD.substitute_worker_id, NEW.substitute_worker_id);
    END IF;

    IF OLD.cancelled_at IS NOT NULL THEN
      IF v_is_merge THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'piab_cancelada' USING ERRCODE = '23514';
    END IF;

    -- Gate parcial #1: cancelar é SEMPRE permitido — mesmo quando a alocação do titular já foi
    -- encerrada/cancelada ou a data saiu da vigência. Vale só para o UPDATE que muda
    -- exclusivamente cancelled_at/cancelled_by/updated_by/updated_at (e de fato cancela);
    -- qualquer outra mudança segue para a validação completa abaixo.
    IF NEW.cancelled_at IS NOT NULL
       AND (to_jsonb(NEW) - ARRAY['cancelled_at', 'cancelled_by', 'updated_by', 'updated_at'])
         = (to_jsonb(OLD) - ARRAY['cancelled_at', 'cancelled_by', 'updated_by', 'updated_at']) THEN
      RETURN NEW;
    END IF;
  END IF;

  -- deferências às constraints nativas (molde 480:167-182): esta trigger roda BEFORE ROW,
  -- antes do NOT NULL/FK da própria linha — se lançar exceção aqui sem checar isso, o
  -- Postgres nunca chega a avaliar 23502/23503.
  IF NEW.assignment_id IS NULL OR NEW.on_date IS NULL THEN
    RETURN NEW; -- deixa o NOT NULL decidir
  END IF;

  SELECT a.worker_id, a.status, a.valid_from, a.valid_to, s.weekday, s.contracted_service_id
    INTO v_worker_id, v_status, v_valid_from, v_valid_to, v_weekday, v_service_id
    FROM patient_itinerary_assignment a
    JOIN patient_itinerary_slot s ON s.id = a.slot_id
    WHERE a.id = NEW.assignment_id;

  IF NOT FOUND THEN
    RETURN NEW; -- deixa a FK de assignment_id decidir
  END IF;

  IF NOT v_is_merge
     AND (v_status <> 'ACTIVE' OR NEW.on_date < v_valid_from OR NEW.on_date > COALESCE(v_valid_to, 'infinity'::date)) THEN
    RAISE EXCEPTION 'piab_fora_da_vigencia' USING ERRCODE = '23514';
  END IF;

  IF extract(dow FROM NEW.on_date) <> v_weekday THEN
    RAISE EXCEPTION 'piab_dia_da_semana' USING ERRCODE = '23514';
  END IF;

  IF NEW.substitute_worker_id IS NOT NULL AND NEW.substitute_application_id IS NOT NULL THEN
    SELECT wja.worker_id, jp.contracted_service_id
      INTO v_wja_worker_id, v_jp_service_id
      FROM worker_job_applications wja
      JOIN job_postings jp ON jp.id = wja.job_posting_id
      WHERE wja.id = NEW.substitute_application_id;

    IF FOUND THEN
      -- a candidatura tem de ser do MESMO worker e da vaga do MESMO serviço do slot (molde
      -- 480:174-193).
      IF v_wja_worker_id IS DISTINCT FROM NEW.substitute_worker_id THEN
        RAISE EXCEPTION 'piab_candidatura_de_outro_prestador' USING ERRCODE = '23514';
      END IF;

      IF v_jp_service_id IS DISTINCT FROM v_service_id THEN
        RAISE EXCEPTION 'piab_candidatura_de_outra_vaga' USING ERRCODE = '23514';
      END IF;

      IF NEW.substitute_worker_id = v_worker_id THEN
        RAISE EXCEPTION 'piab_substituto_e_o_titular' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

ALTER TABLE patient_itinerary_change_log ALTER CONSTRAINT picl_request_fk DEFERRABLE INITIALLY IMMEDIATE;
