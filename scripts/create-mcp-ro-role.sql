-- scripts/create-mcp-ro-role.sql — cria/ajusta a role do MCP (db.query.readonly) e manda alinhar os GRANTs.
--
-- Spec 124 (BI por revisao de coluna): este script NAO lista tabela nem coluna. A role le o que
-- `iam.mcp_ro_column_review` (migration 620) manda: coluna de TEXTO so com decisao='libera'; sem linha =
-- negada (patients/patient_* inclusive). O fim do script chama `iam.mcp_ro_reconcile_grants()`, que leva os
-- privilegios da role a essa tabela (a mesma funcao roda no boot do runner). A view de pacientes da versao anterior saiu:
-- coluna nao clinica de `patients` passa a ser lida direto, texto clinico e negado pelo banco.
--
-- USO — numa transacao (-1), como superuser; a funcao e SECURITY DEFINER e exige a migration 620 aplicada.
--   Local:    psql -v ON_ERROR_STOP=1 -1 -f scripts/create-mcp-ro-role.sql            (role ja existe)
--   Role nova ou senha a trocar: acrescentar `-v mcp_ro_password=...` (senha de prd: secret enlite-mcp-ro-db-password).
--   Sem `-v mcp_ro_password=...` a senha NAO e tocada e a role tem de existir.
-- IDEMPOTENTE. Producao e ato do Gabriel (cloud-sql-proxy de prd).
--
-- PROVA (como enlite_mcp_ro): ver tests/e2e/mcp-ro-role.e2e.test.ts.
-- PRIVILEGIO RESIDUAL, como superuser, tem de vir VAZIO:
--   SELECT r.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles g ON g.oid=m.member WHERE g.rolname='enlite_mcp_ro';

\set ON_ERROR_STOP on
\set VERBOSITY terse

-- 1. A role existe; senha só se fornecida (variável de psql não entra em bloco DO — por isso \gexec).
\if :{?mcp_ro_password}
SELECT format('CREATE ROLE enlite_mcp_ro WITH LOGIN PASSWORD %L', :'mcp_ro_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'enlite_mcp_ro') \gexec
ALTER ROLE enlite_mcp_ro WITH LOGIN PASSWORD :'mcp_ro_password';
\else
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'enlite_mcp_ro') THEN
    RAISE EXCEPTION 'enlite_mcp_ro não existe e nenhuma senha foi passada (-v mcp_ro_password=...)';
  END IF;
END
$$;
\endif

-- 2. Sai do privilégio herdado: privilégio é aditivo, REVOKE de coluna não vence pg_read_all_data.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid
              JOIN pg_roles g ON g.oid = m.member
             WHERE g.rolname = 'enlite_mcp_ro' AND r.rolname = 'pg_read_all_data') THEN
    REVOKE pg_read_all_data FROM enlite_mcp_ro;
  END IF;
END
$$;

-- 3. Alinha os GRANTs a iam.mcp_ro_column_review (devolve o numero de mudancas; 0 = ja alinhado).
SELECT iam.mcp_ro_reconcile_grants();
