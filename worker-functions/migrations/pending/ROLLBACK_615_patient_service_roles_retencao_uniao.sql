-- ROLLBACK_615_patient_service_roles_retencao_uniao.sql — par de rollback da migration 615. Só roda quando alguém aponta o caminho.
-- Re-concede nas 5 tabelas exatamente o que a 607 dava: por role, o DML (e USAGE/SELECT nas sequences) que o GRUPO
-- (app_runtime / app_system) tem hoje nelas — mesmo espelho da 607, herda os REVOKEs append-only da 269.
-- Nada de dado muda. Roda como a 607: executor dono (ou membro do dono) das tabelas.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  tabelas TEXT[] := ARRAY[
    'admission_events', 'conversation_messages', 'patient_addresses', 'patient_contracted_services', 'service_team_contact_log'
  ];
  pares TEXT[][] := ARRAY[['patient_runtime', 'app_runtime'], ['patient_system', 'app_system']];
  par TEXT[];
  t TEXT;
  priv TEXT;
  seq REGCLASS;
  rel REGCLASS;
BEGIN
  FOREACH t IN ARRAY tabelas LOOP
    rel := to_regclass(format('public.%I', t));
    IF rel IS NULL THEN
      RAISE WARNING '[patient-roles] tabela public.% não existe neste banco — pulada', t;
      CONTINUE;
    END IF;
    IF NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = rel), 'MEMBER') THEN
      RAISE WARNING '[patient-roles] % não pode conceder em public.% (outro dono) — pulada', current_user, t;
      CONTINUE;
    END IF;
    FOREACH par SLICE 1 IN ARRAY pares LOOP
      CONTINUE WHEN NOT EXISTS (SELECT FROM pg_roles WHERE rolname = par[1]);
      FOREACH priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
        IF has_table_privilege(par[2], rel, priv) THEN
          EXECUTE format('GRANT %s ON %s TO %I', priv, rel, par[1]);
        END IF;
      END LOOP;
      FOR seq IN
        SELECT d.objid::regclass FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
        WHERE d.refobjid = rel AND d.deptype IN ('a', 'i')
      LOOP
        FOREACH priv IN ARRAY ARRAY['USAGE', 'SELECT'] LOOP
          IF has_sequence_privilege(par[2], seq, priv) THEN
            EXECUTE format('GRANT %s ON SEQUENCE %s TO %I', priv, seq, par[1]);
          END IF;
        END LOOP;
      END LOOP;
    END LOOP;
  END LOOP;
END
$$;

COMMIT;
