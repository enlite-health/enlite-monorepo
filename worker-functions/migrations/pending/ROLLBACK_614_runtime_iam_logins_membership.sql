-- ROLLBACK_614_runtime_iam_logins_membership.sql — par de rollback da migration 614. Só roda quando alguém aponta o caminho.
-- Tira as memberships dos logins IAM de runtime. Não apaga usuário (isso é do terraform) nem toca em dado.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  pares TEXT[][] := ARRAY[
    ['enlite-functions-sa@enlite-stg.iam', 'app_runtime'],
    ['enlite-functions-sa@enlite-stg.iam', 'app_system'],
    ['enlite-functions-sa@enlite-prd.iam', 'app_runtime'],
    ['enlite-functions-sa@enlite-prd.iam', 'app_system'],
    ['enlite-mcp-sa@enlite-stg.iam',       'enlite_mcp_ro'],
    ['enlite-mcp-sa@enlite-prd.iam',       'enlite_mcp_ro']
  ];
  par TEXT[];
BEGIN
  FOREACH par SLICE 1 IN ARRAY pares LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = par[1]) AND EXISTS (SELECT FROM pg_roles WHERE rolname = par[2])
       AND EXISTS (SELECT FROM pg_auth_members m WHERE m.member = quote_ident(par[1])::regrole AND m.roleid = quote_ident(par[2])::regrole) THEN
      EXECUTE format('REVOKE %I FROM %I', par[2], par[1]);
    END IF;
  END LOOP;
END
$$;

COMMIT;
