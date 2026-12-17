-- Migration 620 (spec 124): a role do conector claude.ai (`enlite_mcp_ro`) vira BI por REVISAO DE COLUNA.
--
-- Decisoes (spec 124 §3): DF-3 PII em claro fica visivel · DF-4 texto clinico, texto livre de operacao,
-- segredo e diagnostico por paciente ficam NEGADOS · DF-5 coluna de TEXTO so e lida com linha 'libera'
-- em iam.mcp_ro_column_review (sem linha = negada: coluna nova nasce fechada) · DF-8 GRANT/REVOKE por
-- funcao idempotente · DF-10 RLS: policy de leitura para a role · DF-11 session_may_see_country nao levanta
-- 42501 para a role.
--
-- A funcao iam.mcp_ro_reconcile_grants() roda no fim desta migration e a cada boot (runner). No-op se a
-- role nao existe (CI/local sem a role). Relacao que o chamador nao possui (ex.: PostGIS) e ignorada.
-- ROLLBACK de camada: REVOKE SELECT ON ALL TABLES IN SCHEMA public, iam, attendance, agentes, terminology,
-- blockchain FROM enlite_mcp_ro (a funcao volta a conceder no proximo boot enquanto a 620 existir).

SET LOCAL lock_timeout = '5s';

CREATE TABLE iam.mcp_ro_column_review (
  schema_name  text NOT NULL,
  table_name   text NOT NULL,
  column_name  text,                       -- NULL = tabela inteira
  decisao      text NOT NULL CHECK (decisao IN ('libera','nega')),
  motivo       text NOT NULL CHECK (motivo IN ('clinico','operacional','segredo','saude-por-paciente','carga-inicial-124','revisado')),
  revisado_em  timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (schema_name, table_name, column_name)
);

COMMENT ON TABLE iam.mcp_ro_column_review IS
  '620 (spec 124): revisao de coluna do BI (enlite_mcp_ro). Coluna de TEXTO so e lida com decisao=libera; sem linha = negada. column_name NULL = tabela inteira.';

-- Lista DF-4 (inventario prd 17/12/2026, secao "Colunas negadas"), uma linha por coluna.
INSERT INTO iam.mcp_ro_column_review (schema_name, table_name, column_name, decisao, motivo) VALUES
  -- texto clinico livre ou copia de campo clinico
  ('public','patients','diagnosis','nega','clinico'),
  ('public','patients','clinical_segments','nega','clinico'),
  ('public','patients','additional_comments','nega','clinico'),
  ('public','patients','emergency_instructions','nega','clinico'),
  ('public','patients','on_hold_note','nega','clinico'),
  ('public','patients','clinical_specialty','nega','clinico'),
  ('public','patients','insurance_informed','nega','clinico'),
  ('public','patient_therapeutic_projects','diagnoses','nega','clinico'),
  ('public','patient_therapeutic_projects','clinical_context','nega','clinico'),
  ('public','patient_therapeutic_projects','pathology_types','nega','clinico'),
  ('public','patient_therapeutic_projects','diagnosis_plans','nega','clinico'),
  ('public','patient_therapeutic_projects','activities','nega','clinico'),
  ('public','patient_therapeutic_projects','general_objective','nega','clinico'),
  ('public','patient_therapeutic_projects','specific_objectives','nega','clinico'),
  ('public','therapeutic_activities','description','nega','clinico'),
  ('public','therapeutic_specific_objectives','description','nega','clinico'),
  ('public','daily_reports','narrative','nega','clinico'),
  ('public','patient_contracted_services','daily_obs','nega','clinico'),
  ('public','patient_addresses','access_notes','nega','clinico'),
  ('public','patient_field_overrides_audit','old_value','nega','clinico'),
  ('public','patient_field_overrides_audit','new_value','nega','clinico'),
  ('public','patient_reconciliation_items','value_anacare','nega','clinico'),
  ('public','patient_reconciliation_items','value_clickup','nega','clinico'),
  ('public','patient_reconciliation_decisions','chosen_value','nega','clinico'),
  ('public','patient_source_snapshots','canonical','nega','clinico'),
  ('public','job_postings','diagnosis','nega','clinico'),
  ('public','job_postings','description','nega','clinico'),
  ('public','job_postings','talentum_description','nega','clinico'),
  ('public','job_postings','last_clickup_comment','nega','clinico'),
  ('public','job_postings_clickup_sync','last_clickup_comment','nega','clinico'),
  ('public','job_postings_llm_enrichment_deprecated_20260417','llm_required_diagnoses','nega','clinico'),
  ('public','job_posting_notes','body','nega','clinico'),
  ('public','job_posting_comments','comment_text','nega','clinico'),
  ('public','worker_job_applications','internal_notes','nega','clinico'),
  ('public','worker_job_applications','interview_response','nega','clinico'),
  ('public','insurance_contracts','scope_description','nega','clinico'),
  -- texto livre de operacao (pode carregar clinico)
  ('public','service_team_contact_log','note','nega','operacional'),
  ('public','interview_slots','notes','nega','operacional'),
  ('public','wja_contact_notes','note_text','nega','operacional'),
  ('public','worker_documents','review_notes','nega','operacional'),
  ('public','worker_employment_history','notes','nega','operacional'),
  ('public','v_workers_current_employment','employment_notes','nega','operacional'),
  ('public','worker_payment_info','verification_notes','nega','operacional'),
  ('public','worker_phone_collisions','notes','nega','operacional'),
  ('public','worker_placement_audits','observations','nega','operacional'),
  ('public','publications','observations','nega','operacional'),
  ('public','enquadre_event_participants','worker_response','nega','operacional'),
  ('attendance','adjustment','note','nega','operacional'),
  ('agentes','reportes','observacao','nega','operacional'),
  ('agentes','reportes','regra_proposta','nega','operacional'),
  ('agentes','pedido_eventos','comentario','nega','operacional'),
  ('agentes','pedidos','descricao','nega','operacional'),
  ('agentes','pedido_atitudes','conteudo','nega','operacional'),
  -- segredo
  ('public','tactiq_link_secrets',NULL,'nega','segredo'),
  ('public','calendar_watch_channels','sync_token','nega','segredo'),
  ('public','worker_devices','fcm_token_enc','nega','segredo'),
  ('public','messaging_variable_tokens','token','nega','segredo'),
  -- diagnostico estruturado por paciente (DF-4; ADR pendente, spec 124 §12.2)
  ('public','patient_diagnoses','concept_title','nega','saude-por-paciente'),
  ('public','patient_diagnoses','concept_uri','nega','saude-por-paciente'),
  ('public','patient_diagnoses','concept_group','nega','saude-por-paciente'),
  ('public','patients','attention_reasons','nega','saude-por-paciente'),
  ('public','patients','dependency_level','nega','saude-por-paciente');

-- Carga (DF-6): toda OUTRA coluna de texto (DF-5) dos 6 schemas, lida do catalogo agora. Inclui as colunas
-- da propria tabela de revisao. Tabela inteira negada (tactiq_link_secrets) domina estas linhas.
INSERT INTO iam.mcp_ro_column_review (schema_name, table_name, column_name, decisao, motivo)
SELECT n.nspname, c.relname, a.attname, 'libera', 'carga-inicial-124'
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
 WHERE n.nspname IN ('public','iam','attendance','agentes','terminology','blockchain')
   AND c.relkind IN ('r','p','v','m','f')
   AND a.attnum > 0 AND NOT a.attisdropped
   AND pg_catalog.format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying|character|citext|json|jsonb|xml)(\(.*\))?(\[\])?$'
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION iam.mcp_ro_reconcile_grants() RETURNS integer
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $fn$
DECLARE
  v_role     CONSTANT pg_catalog.name := 'enlite_mcp_ro';
  v_schemas  CONSTANT text[] := ARRAY['public','iam','attendance','agentes','terminology','blockchain'];
  v_oid      oid;
  v_n        integer := 0;
  r          record;
  v_rel      text;
  v_col      pg_catalog.name;
  v_allowed  pg_catalog.name[];
  v_denied   pg_catalog.name[];
  v_cgrant   pg_catalog.name[];
BEGIN
  SELECT o.oid INTO v_oid FROM pg_catalog.pg_roles o WHERE o.rolname = v_role;
  IF v_oid IS NULL THEN
    RETURN 0;  -- role ainda nao existe: nada a reconciliar
  END IF;

  FOR r IN
    SELECT n.nspname AS nsp FROM pg_catalog.pg_namespace n
     WHERE n.nspname = ANY (v_schemas) AND NOT pg_catalog.has_schema_privilege(v_role, n.oid, 'USAGE')
  LOOP
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA %I TO %I', r.nsp, v_role);
    v_n := v_n + 1;
  END LOOP;

  FOR r IN
    SELECT c.oid, n.nspname AS nsp, c.relname AS rel, c.relkind, c.relrowsecurity AS rls,
           EXISTS (SELECT 1 FROM iam.mcp_ro_column_review v
                    WHERE v.schema_name = n.nspname AND v.table_name = c.relname
                      AND v.column_name IS NULL AND v.decisao = 'nega') AS whole,
           EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) x
                    WHERE x.grantee = v_oid AND x.privilege_type = 'SELECT') AS tbl_granted
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = ANY (v_schemas)
       AND c.relkind IN ('r','p','v','m','f')
       AND pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')   -- so o que o chamador pode conceder
     ORDER BY n.nspname, c.relname
  LOOP
    v_rel := pg_catalog.format('%I.%I', r.nsp, r.rel);

    -- colunas: negada = linha 'nega' OU (tipo de texto E sem linha 'libera'); estado atual por attacl
    SELECT COALESCE(pg_catalog.array_agg(a.attname ORDER BY a.attnum) FILTER (WHERE NOT d.denied), '{}'),
           COALESCE(pg_catalog.array_agg(a.attname ORDER BY a.attnum) FILTER (WHERE d.denied), '{}'),
           COALESCE(pg_catalog.array_agg(a.attname ORDER BY a.attnum) FILTER (WHERE g.granted), '{}')
      INTO v_allowed, v_denied, v_cgrant
      FROM pg_catalog.pg_attribute a
     CROSS JOIN LATERAL (
       SELECT EXISTS (SELECT 1 FROM iam.mcp_ro_column_review v
                       WHERE v.schema_name = r.nsp AND v.table_name = r.rel
                         AND v.column_name = a.attname AND v.decisao = 'nega')
              OR (pg_catalog.format_type(a.atttypid, a.atttypmod) ~ '^(text|character varying|character|citext|json|jsonb|xml)(\(.*\))?(\[\])?$'
                  AND NOT EXISTS (SELECT 1 FROM iam.mcp_ro_column_review v
                                   WHERE v.schema_name = r.nsp AND v.table_name = r.rel
                                     AND v.column_name = a.attname AND v.decisao = 'libera')) AS denied
     ) d
     CROSS JOIN LATERAL (
       SELECT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(a.attacl) x
                       WHERE x.grantee = v_oid AND x.privilege_type = 'SELECT') AS granted
     ) g
     WHERE a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped;

    IF r.whole THEN
      -- tabela inteira negada; REVOKE na tabela leva junto os GRANTs por coluna
      IF r.tbl_granted OR pg_catalog.cardinality(v_cgrant) > 0 THEN
        EXECUTE pg_catalog.format('REVOKE SELECT ON %s FROM %I', v_rel, v_role);
        v_n := v_n + 1;
      END IF;
    ELSIF pg_catalog.cardinality(v_denied) = 0 THEN
      IF NOT r.tbl_granted THEN
        EXECUTE pg_catalog.format('GRANT SELECT ON %s TO %I', v_rel, v_role);
        v_n := v_n + 1;
      END IF;
    ELSE
      IF r.tbl_granted THEN
        EXECUTE pg_catalog.format('REVOKE SELECT ON %s FROM %I', v_rel, v_role);
        v_n := v_n + 1;
        v_cgrant := '{}';   -- REVOKE de tabela revoga tambem os GRANTs por coluna
      END IF;
      FOREACH v_col IN ARRAY v_allowed LOOP
        IF NOT (v_col = ANY (v_cgrant)) THEN
          EXECUTE pg_catalog.format('GRANT SELECT (%I) ON %s TO %I', v_col, v_rel, v_role);
          v_n := v_n + 1;
        END IF;
      END LOOP;
      FOREACH v_col IN ARRAY v_denied LOOP
        IF v_col = ANY (v_cgrant) THEN
          EXECUTE pg_catalog.format('REVOKE SELECT (%I) ON %s FROM %I', v_col, v_rel, v_role);
          v_n := v_n + 1;
        END IF;
      END LOOP;
    END IF;

    -- DF-10: policy permissiva de leitura (policies somam por OR); tabela inteira negada nao ganha
    IF r.rls AND NOT r.whole AND r.relkind IN ('r','p')
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid = r.oid AND p.polname = 'mcp_ro_bi_read') THEN
      EXECUTE pg_catalog.format('CREATE POLICY mcp_ro_bi_read ON %s FOR SELECT TO %I USING (true)', v_rel, v_role);
      v_n := v_n + 1;
    END IF;
  END LOOP;

  RETURN v_n;
END;
$fn$;

COMMENT ON FUNCTION iam.mcp_ro_reconcile_grants() IS
  '620 (spec 124): leva os privilegios de enlite_mcp_ro ao que iam.mcp_ro_column_review manda (DF-5/8/10). Devolve o numero de mudancas; 0 = ja alinhado ou role inexistente.';

-- DF-11: o OR das policies avalia a policy de pais de patients; para a role de BI a funcao devolve false
-- em vez de levantar 42501 (a policy mcp_ro_bi_read decide). Corpo vigente = mig 411:89-133 (unica
-- definicao em migrations/), copiado sem alteracao exceto o IF no topo do BEGIN.
CREATE OR REPLACE FUNCTION iam.session_may_see_country(p_country TEXT, p_role NAME, p_honor_claim BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, iam, public
AS $$
DECLARE
  v_uid     TEXT := NULLIF(current_setting('app.user_uid', true), '');
  v_country TEXT := NULLIF(current_setting('app.user_country', true), '');
  v_system  TEXT := NULLIF(current_setting('app.system_context', true), '');
BEGIN
  IF p_role = 'enlite_mcp_ro' THEN RETURN false; END IF;

  -- Gate por ROLE, recebido da policy (`current_user` lá é o chamador; aqui dentro seria a dona).
  -- Só as roles do app carregam identidade de sessão VERIFICADA (o middleware seta as GUCs a
  -- partir do token). Qualquer outra role — mcp_ro, psql, uma role futura — pode rodar
  -- `SELECT set_config('app.user_country', 'BR', true)` e declarar o próprio país: para ela a
  -- GUC não é identidade, é auto-declaração. Recusa em voz alta, nunca "vazio" nem "confiar".
  IF NOT (pg_has_role(p_role, 'app_runtime', 'MEMBER') OR pg_has_role(p_role, 'app_system', 'MEMBER')) THEN
    RAISE EXCEPTION 'rls_role_without_session_identity: a role % não carrega identidade de sessão verificada (não é app_runtime nem app_system) — a policy de país de patients não decide para ela', p_role
      USING ERRCODE = '42501';
  END IF;

  IF v_uid IS NULL AND v_country IS NULL AND v_system IS NULL THEN
    -- Sessão sem identidade: NÃO é "zero pacientes", é "ninguém está perguntando".
    -- Mensagem sem dado pessoal; código 42501 (insufficient_privilege) — a mesma classe que
    -- o app já mapeia para "sem permissão".
    RAISE EXCEPTION 'rls_session_without_identity: a sessão não carrega app.user_uid, app.user_country nem app.system_context — a policy de país de patients não decide sem identidade'
      USING ERRCODE = '42501';
  END IF;

  -- Ramo 2 (claim de país do IdP). A 278 (grant-only, F14) chama com p_honor_claim = false.
  IF p_honor_claim AND v_country IS NOT NULL AND v_country = p_country THEN
    RETURN TRUE;
  END IF;

  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Ramo 3: grant de país pelos grupos VIVOS — a MESMA função que o precheck da 278 e o painel
  -- usam (`iam.effective_countries`, 276, inalterada). Fonte única do predicado: policy, precheck e
  -- tela não podem discordar sobre quem vê o quê.
  RETURN p_country = ANY (iam.effective_countries(v_uid, iam.current_tenant_id()));
END;
$$;

COMMENT ON FUNCTION iam.session_may_see_country(TEXT, NAME, BOOLEAN) IS
  '411: ramos 2 (claim, se p_honor_claim) e 3 (uid em grupo com escopo) da policy de país de patients, avaliados com o privilégio da dona de iam.*; recusa 42501 nomeada para role fora do app e para sessão sem identidade. 620: a role de BI (enlite_mcp_ro) recebe false, sem erro.';

GRANT EXECUTE ON FUNCTION iam.session_may_see_country(TEXT, NAME, BOOLEAN) TO PUBLIC;

SELECT iam.mcp_ro_reconcile_grants();
