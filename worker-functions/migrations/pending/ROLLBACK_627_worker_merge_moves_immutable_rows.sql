-- ROLLBACK_627_worker_merge_moves_immutable_rows.sql: rollback pair of migration 627 (spec 133, C5).
--
-- Lives in `migrations/pending/`: the runner reads `migrations/` without recursion. Restores the LITERAL bodies of 590, 548 and 484.
-- Loses no data. Revert the code first: the merge and its undo run SET CONSTRAINTS picl_request_fk DEFERRED, which fails when the
-- constraint is not deferrable.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION fn_092_daily_report_imutavel()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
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
     OR NEW.outgoing_worker_id IS DISTINCT FROM OLD.outgoing_worker_id
     OR NEW.reason_code IS DISTINCT FROM OLD.reason_code
     OR NEW.country IS DISTINCT FROM OLD.country
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'pisr_imutavel: o cabeçalho do pedido só aceita undone_at/undone_by' USING ERRCODE = '55000';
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
BEGIN
  -- imutabilidade e "cancelada não volta" só fazem sentido com OLD (UPDATE).
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.assignment_id, NEW.on_date) IS DISTINCT FROM (OLD.assignment_id, OLD.on_date) THEN
      RAISE EXCEPTION 'piab_chave_imutavel' USING ERRCODE = '23514';
    END IF;

    IF OLD.cancelled_at IS NOT NULL THEN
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

  IF v_status <> 'ACTIVE' OR NEW.on_date < v_valid_from OR NEW.on_date > COALESCE(v_valid_to, 'infinity'::date) THEN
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

ALTER TABLE patient_itinerary_change_log ALTER CONSTRAINT picl_request_fk NOT DEFERRABLE;

DROP FUNCTION IF EXISTS fn_worker_merge_moves_owner(UUID, UUID);
