-- 614: membership dos logins IAM de runtime que NÃO são dono (DEC PR-2E, card #57, S57.dba.3)
--
-- ADITIVA: só GRANT de membership em role de grupo. Nenhum OWNER TO, nenhum CREATEROLE, nenhum REVOKE.
-- Nada conecta como estes usuários ainda: trocar DB_USER dos serviços é ato do Gabriel (S57.infra.4).
--
--   enlite-functions-sa@<projeto>.iam  (worker-functions)      → app_runtime + app_system
--   enlite-mcp-sa@<projeto>.iam        (worker-functions-mcp)  → enlite_mcp_ro (SÓ ela)
--
-- Nome do usuário IAM do Postgres = e-mail da SA sem `.gserviceaccount.com`. Os usuários nascem no
-- `terraform apply` (terraform/environments/{stg,prd}/cloud_sql_runtime_iam_users.tf), DEPOIS desta
-- migration na primeira vez: por isso cada GRANT é por existência (role ausente = NOTICE e segue; o CI
-- e o banco local nunca têm estes usuários). ⚠️ "passou" NÃO é "concedido": se o usuário IAM for criado
-- depois, esta migration já está registrada e não volta a rodar — re-executar o corpo à mão (é idempotente).
--
-- Mesma tolerância da 607: executor sem ADMIN OPTION sobre a role de grupo não derruba o boot (WARNING).
-- enlite_mcp_ro é criada fora de migration (create-mcp-ro-role.sql): se não existir, o GRANT é pulado.

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  -- (usuário IAM, role de grupo). Projetos: stg e prd (o mesmo arquivo roda nos dois).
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
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = par[1]) THEN
      RAISE NOTICE '[runtime-iam] usuário % não existe neste banco — pulado', par[1];
      CONTINUE;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = par[2]) THEN
      RAISE WARNING '[runtime-iam] role de grupo % não existe — GRANT para % pulado', par[2], par[1];
      CONTINUE;
    END IF;
    IF EXISTS (SELECT FROM pg_auth_members m WHERE m.member = quote_ident(par[1])::regrole AND m.roleid = quote_ident(par[2])::regrole) THEN
      CONTINUE;
    END IF;
    BEGIN
      EXECUTE format('GRANT %I TO %I', par[2], par[1]);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE WARNING '[runtime-iam] % sem permissão para GRANT % TO % — rodar como admin', current_user, par[2], par[1];
    END;
  END LOOP;
END
$$;
