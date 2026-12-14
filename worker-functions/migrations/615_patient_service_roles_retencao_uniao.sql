-- 615: união das retenções do patient-service (D943, decisão do Gabriel em 14/12/2026) — REVOKE em 5 tabelas que a 607 concedeu
--
-- A 607 reteve 10 tabelas até o corte da PHI (PR-E, #41). O card D910 classificou OUTRAS como clínicas/ambíguas. A decisão
-- "união das retenções": fica retido tudo o que QUALQUER das duas classificações marcou. Falta reter as 5 que a 607 concedeu
-- e o card marca:
--   admission_events, conversation_messages, patient_addresses, patient_contracted_services, service_team_contact_log.
-- Resultado: patient_runtime / patient_system ficam com acesso em 44 das 59 tabelas do patient (as 15 fora: patients + as 10 da
-- 607 + estas 5). As 4 que o card NÃO retém e a 607 já retém (patient_professionals, patient_source_snapshots,
-- patient_reconciliation_items, patient_reconciliation_decisions) seguem SEM grant — esta migration não concede nada.
--
-- REVOKE-only e idempotente (REVOKE do que não está concedido é no-op). Revoga também as sequences dependentes (a 607 as
-- espelhava do grupo). Mesma salvaguarda da 607: só relações em que o executor pode revogar (dono ou membro do dono);
-- role ausente (607 que terminou com WARNING) → pula. Os REVOKEs append-only da 269/607 não são tocados.
-- Par de rollback: migrations/pending/ROLLBACK_615_patient_service_roles_retencao_uniao.sql (re-concede o que a 607 dava).

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  tabelas TEXT[] := ARRAY[
    'admission_events', 'conversation_messages', 'patient_addresses', 'patient_contracted_services', 'service_team_contact_log'
  ];
  roles TEXT[] := ARRAY['patient_runtime', 'patient_system'];
  t TEXT;
  r TEXT;
  rel REGCLASS;
  seq REGCLASS;
BEGIN
  FOREACH t IN ARRAY tabelas LOOP
    rel := to_regclass(format('public.%I', t));
    IF rel IS NULL THEN
      RAISE WARNING '[patient-roles] tabela public.% não existe neste banco — pulada', t;
      CONTINUE;
    END IF;
    IF NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = rel), 'MEMBER') THEN
      RAISE WARNING '[patient-roles] % não pode revogar em public.% (outro dono) — pulada', current_user, t;
      CONTINUE;
    END IF;
    FOREACH r IN ARRAY roles LOOP
      CONTINUE WHEN NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r);
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', rel, r);
      FOR seq IN
        SELECT d.objid::regclass FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
        WHERE d.refobjid = rel AND d.deptype IN ('a', 'i')
      LOOP
        EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM %I', seq, r);
      END LOOP;
    END LOOP;
  END LOOP;
END
$$;
