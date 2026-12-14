-- ROLLBACK_607_patient_service_roles.sql — par de rollback da migration 607. Só roda quando alguém aponta o caminho.
-- Tira os GRANTs, as memberships e as 3 roles. Nada de dado muda (a 607 não toca em tabela nem em dono).
-- ⚠️ Roles são cluster-wide: se OUTRO banco do mesmo cluster ainda tem GRANT para elas, o DROP ROLE falha
-- (2BP01) — rodar este arquivo nesse banco também. Se alguém já usa estas roles (login membro, tabela com
-- OWNER TO patient_owner da Fase 3e), o DROP falha de propósito: desfazer o uso antes.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  rel RECORD;
  nome TEXT;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('patient_owner', 'patient_runtime', 'patient_system')) THEN
    RAISE NOTICE '[patient-roles] nenhuma das 3 roles existe — nada a desfazer';
    RETURN;
  END IF;

  -- Só relações em que o executor pode revogar (dono ou membro do dono), como na ida.
  FOR rel IN
    SELECT c.oid::regclass AS r, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'S') AND pg_has_role(current_user, c.relowner, 'MEMBER')
  LOOP
    FOREACH nome IN ARRAY ARRAY['patient_owner', 'patient_runtime', 'patient_system'] LOOP
      CONTINUE WHEN NOT EXISTS (SELECT FROM pg_roles WHERE rolname = nome);
      EXECUTE format('REVOKE ALL ON %s %s FROM %I', CASE WHEN rel.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, rel.r, nome);
    END LOOP;
  END LOOP;

  FOREACH nome IN ARRAY ARRAY['patient_owner', 'patient_runtime', 'patient_system'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT FROM pg_roles WHERE rolname = nome);
    EXECUTE format('REVOKE ALL ON SCHEMA public FROM %I', nome);
    EXECUTE format('REVOKE ALL ON SCHEMA iam FROM %I', nome);
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'patient_runtime') THEN
    EXECUTE 'REVOKE app_runtime FROM patient_runtime';
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'patient_system') THEN
    EXECUTE 'REVOKE app_system FROM patient_system';
  END IF;
END
$$;

DROP ROLE IF EXISTS patient_runtime;
DROP ROLE IF EXISTS patient_system;
DROP ROLE IF EXISTS patient_owner;

COMMIT;
