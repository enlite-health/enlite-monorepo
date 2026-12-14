-- ROLLBACK_616_patient_service_iam_membership.sql — par de rollback da migration 616. Só roda quando alguém aponta o caminho.
-- Tira as memberships dos logins IAM (patient-service → patient_runtime; functions-sa → app_runtime). Não apaga usuário
-- (isso é do terraform) nem toca em dado. ⚠️ O par do functions-sa também é o da 614: revogar aqui o tira da 614 também.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  pares TEXT[][] := ARRAY[
    ['patient-service@enlite-stg.iam', 'patient_runtime'],
    ['patient-service@enlite-prd.iam', 'patient_runtime'],
    ['enlite-functions-sa@enlite-stg.iam', 'app_runtime'],
    ['enlite-functions-sa@enlite-prd.iam', 'app_runtime']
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
