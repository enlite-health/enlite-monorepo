-- 607: roles do patient-service (DEC PR-2D, card #26) — patient_owner / patient_runtime / patient_system
--
-- ADITIVA: só CREATE ROLE + GRANT. Nenhum REVOKE, nenhum OWNER TO, nenhum DROP. O que enlite_app,
-- app_runtime e app_system podem hoje não muda — nada conecta como estas roles ainda (login e troca
-- de connection são outros cards). A troca de DONO das tabelas é a Fase 3e e NÃO está aqui.
--
--   patient_owner   NOLOGIN — futuro dono das tabelas do patient (sem privilégio nenhum por ora).
--   patient_runtime NOLOGIN NOINHERIT — caminho de request; membro de app_runtime SEM herdar.
--   patient_system  NOLOGIN NOINHERIT — jobs/webhooks;     membro de app_system  SEM herdar.
--
-- Por que NOINHERIT: a membership em app_runtime/app_system existe só para a policy de país passar
-- (pg_has_role(current_user, 'app_*', 'MEMBER') — 411/271 — vale com ou sem herança). Sem herdar, a role
-- do patient NÃO leva os GRANTs que app_runtime tem em tabelas de OUTROS donos: SELECT em workers →
-- 42501. Medido no spike do card #20 (specs/decompor-worker-functions/evidencias/prisma-rls-spike).
-- PG15 não tem GRANT ... WITH INHERIT FALSE (só PG16): o atributo NOINHERIT da role é o mecanismo.
--
-- Quem conecta é um usuário de LOGIN (IAM) membro de patient_runtime/patient_system — padrão da 269/273
-- (grupo NOLOGIN + login membro). Criar o login e a senha/IAM NÃO é desta migration (nenhuma senha em arquivo).
--
-- GRANTs: as tabelas com dono 'patient' em architecture/ownership.json MENOS as 10 com conteúdo clínico (49 de 59; o teste
-- tests/e2e/patient-service-roles-607.e2e.test.ts compara esta lista com o JSON). Retidas até o corte da PHI (D868;
-- conformidade PR-5): patients (colunas clínicas vivas), daily_reports (narrative = texto clínico livre, mig 590),
-- patient_documents (dado sensível-saúde, mig 497), patient_professionals (specialty = dado de saúde, mig 427),
-- patient_source_labels / patient_source_label_rejections (rótulo literal dos campos clínicos da origem, mig 304/329),
-- patient_field_overrides_audit (old/new_value TEXT recebe o diagnóstico, mig 151), patient_source_snapshots (canonical
-- carrega diagnosis/additionalComments, mig 438), patient_reconciliation_items / _decisions (value_* e chosen_value
-- guardam valor clínico até a purga, mig 440). Sem GRANT em patients, o
-- controle do card é `SELECT 1 FROM patients` como patient_runtime → permission denied. Cada role recebe,
-- por tabela, SÓ o DML que o seu grupo (app_runtime / app_system) tem hoje nela — herda os REVOKEs
-- append-only da 269 (trilhas de auditoria) em vez de reabri-los. GRANT direto é obrigatório com NOINHERIT.
--
-- Roda no BOOT do worker-functions como enlite_app (dono das tabelas; CREATEROLE como na 269/273).
-- Tolerância: se o executor não puder CREATE ROLE, a migration NÃO FALHA o boot — emite WARNING e passa.
-- ⚠️ "passou" então NÃO é "concedido": ela é registrada e não volta a rodar. O passo autoritativo,
-- re-executável e que FALHA se algo não estiver de pé, é  scripts/assert-patient-roles.sql  (ver cabeçalho).

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  tabelas TEXT[] := ARRAY[
    '_patient_address_match_audit', 'admission_appointments', 'admission_chrome_reports',
    'admission_events', 'admission_messages', 'ana_care_patient_document',
    'contracted_service_devices', 'contracted_service_providers', 'contracted_service_rejections',
    'conversation_message_attachments', 'conversation_message_mentions', 'conversation_messages',
    'conversation_read_marks', 'conversations', 'coordinator_weekly_schedules',
    'coordinators', 'device_type_aliases',
    'device_types', 'itinerary_daily_run', 'patient_address_audit_log',
    'patient_addresses', 'patient_chat_id_changes', 'patient_chat_ids',
    'patient_chat_roles', 'patient_contracted_services', 'patient_coverage_emergency_contacts',
    'patient_device_types', 'patient_external_contacts',
    'patient_field_provenance', 'patient_identity_links',
    'patient_itinerary_absence', 'patient_itinerary_assembly', 'patient_itinerary_assignment',
    'patient_itinerary_change_log', 'patient_itinerary_slot', 'patient_itinerary_substitution_request', 'patient_reconciliation_bulk_rules',
    'patient_responsibles', 'patient_source_runs',
    'patient_status_history', 'patient_status_transitions',
    'service_exit_reasons', 'service_shift_template_items', 'service_shift_templates',
    'service_team_contact_log', 'service_types', 'tactiq_link_secrets',
    'tactiq_links', 'tactiq_oauth_states'
  ];
  pares TEXT[][] := ARRAY[['patient_runtime', 'app_runtime'], ['patient_system', 'app_system']];
  nome TEXT;
  par TEXT[];
  t TEXT;
  priv TEXT;
  seq REGCLASS;
  rel REGCLASS;
  pode_criar BOOLEAN;
  pendente INT := 0;
BEGIN
  SELECT rolcreaterole OR rolsuper INTO pode_criar FROM pg_roles WHERE rolname = current_user;

  -- 1. Roles (cluster-wide: idempotente por existência, como a 269).
  FOREACH nome IN ARRAY ARRAY['patient_owner', 'patient_runtime', 'patient_system'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = nome) THEN
      IF pode_criar THEN
        EXECUTE format('CREATE ROLE %I NOLOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE %s', nome,
                       CASE WHEN nome = 'patient_owner' THEN '' ELSE 'NOINHERIT' END);
      ELSE
        pendente := pendente + 1;
        RAISE WARNING '[patient-roles] role % NÃO criada: % sem CREATEROLE. Rodar scripts/assert-patient-roles.sql como admin.', nome, current_user;
      END IF;
    END IF;
  END LOOP;

  IF pendente > 0 THEN
    RAISE WARNING '[patient-roles] 607 terminou com % role(s) PENDENTE(S): nada concedido. A migration será registrada e NÃO volta a rodar.', pendente;
    RETURN;
  END IF;

  -- 2. NOINHERIT + membership nos grupos de RLS (idempotente: GRANT de membership existente é no-op).
  -- (ALTER sem SUPERUSER/BYPASSRLS: exigiria superuser; o CREATE acima já os nega e o teste confere.)
  -- Só mexe no que falta: re-execução por um dono com CREATEROLE mas sem ADMIN OPTION sobre a role (criada por
  -- outro admin — CI, PG16+) daria "permission denied to alter role" num ALTER/GRANT que não mudaria nada.
  FOREACH nome IN ARRAY ARRAY['patient_runtime', 'patient_system'] LOOP
    IF (SELECT rolinherit FROM pg_roles WHERE rolname = nome) THEN
      EXECUTE format('ALTER ROLE %I NOINHERIT', nome);
    END IF;
  END LOOP;
  FOREACH par SLICE 1 IN ARRAY pares LOOP
    IF NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member = par[1]::regrole AND m.roleid = par[2]::regrole) THEN
      EXECUTE format('GRANT %I TO %I', par[2], par[1]);
    END IF;
  END LOOP;

  -- 3. Schemas: a policy de país chama iam.session_may_see_country (spike #20: sem USAGE em iam, nega).
  --    Só se o executor é dono do schema (enlite_app é; um admin de Cloud SQL não é: pula com WARNING).
  FOREACH nome IN ARRAY ARRAY['public', 'iam'] LOOP
    IF pg_has_role(current_user, (SELECT nspowner FROM pg_namespace WHERE nspname = nome), 'MEMBER') THEN
      EXECUTE format('GRANT USAGE ON SCHEMA %I TO %s', nome,
                     CASE nome WHEN 'public' THEN 'patient_owner, patient_runtime, patient_system' ELSE 'patient_runtime, patient_system' END);
    ELSE
      RAISE WARNING '[patient-roles] % não é dono do schema % — USAGE pulado', current_user, nome;
    END IF;
  END LOOP;

  -- 4. DML por tabela do patient, espelhando o grupo. Só relações que o executor pode conceder (dono ou
  --    membro do dono): um GRANT cru abortaria o boot por UMA tabela de outro dono (comentário da 269).
  FOREACH t IN ARRAY tabelas LOOP
    rel := to_regclass(format('public.%I', t));
    IF rel IS NULL THEN
      RAISE WARNING '[patient-roles] tabela public.% do ownership.json não existe neste banco — pulada', t;
      CONTINUE;
    END IF;
    IF NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = rel), 'MEMBER') THEN
      RAISE WARNING '[patient-roles] % não pode conceder em public.% (outro dono) — pulada', current_user, t;
      CONTINUE;
    END IF;
    FOREACH par SLICE 1 IN ARRAY pares LOOP
      FOREACH priv IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
        IF has_table_privilege(par[2], rel, priv) THEN
          EXECUTE format('GRANT %s ON %s TO %I', priv, rel, par[1]);
        END IF;
      END LOOP;
      -- sequences dependentes (serial/identity): INSERT precisa; mesmo espelho.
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
