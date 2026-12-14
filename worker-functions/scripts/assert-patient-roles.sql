-- assert-patient-roles.sql — passo AUTORITATIVO das roles do patient-service (migration 607, card #26)
--
-- Uso, da pasta worker-functions/ (o \i abaixo é relativo), SEM senha em arquivo:
--
--     psql "$DATABASE_URL" -v VERBOSITY=terse -f scripts/assert-patient-roles.sql
--
-- Quando rodar: (a) o boot da 607 emitiu "[patient-roles] role ... NÃO criada" (enlite_app sem CREATEROLE) —
-- rodar PRIMEIRO como admin (cria as roles e a membership), DEPOIS de novo como enlite_app (concede nas tabelas,
-- que são dele); (b) para conferir o estado em qualquer ambiente: sai com erro se algo não estiver de pé.
--
-- Mesmo desenho do scripts/assert-abac-membership.sql (273): a migration é registrada em schema_migrations
-- mesmo quando passou sem conceder; este script é re-executável e NÃO toca em schema_migrations.
-- Aplica o MESMO corpo da migration (\i) — não há segunda cópia da lista de tabelas — e VERIFICA em seguida.
-- Como admin que não é dono das tabelas, a parte de GRANT sai como WARNING e a verificação de GRANT vira NOTICE
-- (o dono ainda tem que rodar); a de roles/membership/NOINHERIT é sempre obrigatória.

BEGIN;
\i migrations/607_patient_service_roles.sql
\i migrations/615_patient_service_roles_retencao_uniao.sql

DO $$
DECLARE
  nome TEXT;
  dono_ok BOOLEAN;
BEGIN
  FOREACH nome IN ARRAY ARRAY['patient_owner', 'patient_runtime', 'patient_system'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = nome AND NOT rolcanlogin AND NOT rolbypassrls AND NOT rolsuper) THEN
      RAISE EXCEPTION '[patient-roles] role % ausente, com LOGIN, BYPASSRLS ou superuser', nome;
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname IN ('patient_runtime', 'patient_system') AND rolinherit) THEN
    RAISE EXCEPTION '[patient-roles] patient_runtime/patient_system devem ser NOINHERIT';
  END IF;
  IF (SELECT count(*) FROM pg_auth_members am
        JOIN pg_roles r ON r.oid = am.roleid JOIN pg_roles m ON m.oid = am.member
       WHERE (m.rolname, r.rolname) IN (('patient_runtime', 'app_runtime'), ('patient_system', 'app_system'))) <> 2 THEN
    RAISE EXCEPTION '[patient-roles] membership patient_runtime→app_runtime / patient_system→app_system não está de pé';
  END IF;

  SELECT pg_has_role(current_user, c.relowner, 'MEMBER') INTO dono_ok FROM pg_class c WHERE c.oid = 'public.patients'::regclass;
  IF dono_ok THEN
    IF NOT (has_table_privilege('patient_runtime', 'public.service_types', 'SELECT')
        AND has_table_privilege('patient_system', 'public.service_types', 'SELECT')) THEN
      RAISE EXCEPTION '[patient-roles] GRANT em public.service_types não está de pé';
    END IF;
    -- D868 / PR-5: patients (colunas clínicas vivas) só depois do corte da PHI
    -- D943, 14/12/2026: as 5 da 615 (união das retenções) entram na lista de retidas
    IF EXISTS (SELECT FROM unnest(ARRAY['patients','daily_reports','patient_documents','patient_professionals',
                                        'patient_source_labels','patient_source_label_rejections',
                                        'patient_field_overrides_audit','patient_source_snapshots',
                                        'patient_reconciliation_items','patient_reconciliation_decisions',
                                        'admission_events','conversation_messages','patient_addresses',
                                        'patient_contracted_services','service_team_contact_log']) t,
                          unnest(ARRAY['patient_runtime','patient_system','patient_owner']) r
                WHERE has_table_privilege(r, 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE')) THEN
      RAISE EXCEPTION '[patient-roles] role do patient lê tabela com conteúdo clínico antes do corte da PHI (D868)';
    END IF;
    IF has_table_privilege('patient_runtime', 'public.workers', 'SELECT')
       OR has_table_privilege('patient_system', 'public.workers', 'SELECT') THEN
      RAISE EXCEPTION '[patient-roles] role do patient lê public.workers (tabela de outro dono) — NOINHERIT furado';
    END IF;
    RAISE NOTICE '[patient-roles] OK: 3 roles, NOINHERIT, membership, GRANT nas tabelas do patient, negação em patients (D868) e em workers';
  ELSE
    RAISE NOTICE '[patient-roles] roles+membership OK; GRANT de tabela NÃO verificado: % não é dono — rodar de novo como enlite_app', current_user;
  END IF;
END
$$;
COMMIT;
