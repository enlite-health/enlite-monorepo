-- 618: contagem de pacientes por papel de chat, para o patient-service (DELETE /api/admin/patient-chat-roles/:code)
--
-- Por que existe: a policy de patient_chat_ids "segue o paciente" (EXISTS em patients — 271) e a de patients lê
-- user_groups/users/group_country_scopes. A 607 NÃO dá GRANT em patients ao patient_runtime de propósito (colunas
-- clínicas retidas até o corte da PHI). Resultado medido em stg (14/12/2026): SELECT em patient_chat_ids como
-- patient_runtime = 42501 "permission denied for table patients" -> o DELETE do papel (que confere "em uso") dava 500.
-- O monólito não sente: conecta como enlite_app, dono da tabela, e o dono não está sob FORCE RLS.
--
-- A função devolve SÓ um número (pacientes DISTINTOS com o papel, soft-deleted inclusos: não há FK de
-- patient_chat_ids.role) — mesma conta do monólito. SECURITY DEFINER roda como o dono (quem executa a migration:
-- enlite_app); search_path fixado (public, pg_temp). Nenhum GRANT novo em tabela.
-- ADITIVA: só CREATE OR REPLACE FUNCTION + REVOKE/GRANT de EXECUTE. Idempotente.
--
-- Tolerância (mesmo padrão da 607/616): sem a role patient_runtime (CI, banco local) o GRANT é pulado com NOTICE.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION patient_chat_role_usage_count(p_code text) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT COUNT(DISTINCT patient_id)::int FROM patient_chat_ids WHERE role = p_code $$;

REVOKE ALL ON FUNCTION patient_chat_role_usage_count(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'patient_runtime') THEN
    GRANT EXECUTE ON FUNCTION patient_chat_role_usage_count(text) TO patient_runtime;
  ELSE
    RAISE NOTICE '[618] role patient_runtime não existe neste banco — GRANT EXECUTE pulado';
  END IF;
END $$;
