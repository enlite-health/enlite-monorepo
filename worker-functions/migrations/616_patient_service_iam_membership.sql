-- 616: membership do login IAM do patient-service em patient_runtime + reaplica o par da 614 (card #42a)
--
-- ADITIVA: só GRANT de membership em role de grupo. Nenhum OWNER TO, nenhum CREATEROLE, nenhum REVOKE.
-- Mesmo padrão da 614. Os usuários IAM nascem no `terraform apply` de 14/12/2026
-- (google_sql_user.patient_iam em stg e prd; google_sql_user.runtime_iam_functions em prd), DEPOIS das migrations.
--
--   patient-service@<projeto>.iam      → patient_runtime (SÓ ela, a role NOLOGIN NOINHERIT da 607; NÃO app_runtime,
--                                        NÃO patient_system: o caminho de jobs/webhooks é outro card).
--   enlite-functions-sa@<projeto>.iam  → app_runtime — o MESMO par da 614, aplicado de novo de propósito: em prd a 614
--                                        rodou ANTES do usuário existir (log de prd 14/12/2026 18:23:36Z) e pulou com NOTICE;
--                                        migration registrada não roda de novo. A 616 cobre esse buraco. Em stg o par já
--                                        está concedido: o GRANT é pulado por existência (no-op).
--
-- Nome do usuário IAM do Postgres = e-mail da SA sem `.gserviceaccount.com`. Cada GRANT é por existência
-- (usuário ausente = NOTICE e segue; o CI e o banco local nunca têm estes usuários).
-- ⚠️ "passou" NÃO é "concedido": se o usuário IAM for criado depois, esta migration já está registrada e não volta a
-- rodar — re-executar o corpo à mão (é idempotente).
--
-- Mesma tolerância da 607/614: executor sem ADMIN OPTION sobre a role de grupo não derruba o boot (WARNING).

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  -- (usuário IAM, role de grupo). Projetos: stg e prd (o mesmo arquivo roda nos dois).
  pares TEXT[][] := ARRAY[
    ['patient-service@enlite-stg.iam', 'patient_runtime'],
    ['patient-service@enlite-prd.iam', 'patient_runtime'],
    ['enlite-functions-sa@enlite-stg.iam', 'app_runtime'],
    ['enlite-functions-sa@enlite-prd.iam', 'app_runtime']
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
