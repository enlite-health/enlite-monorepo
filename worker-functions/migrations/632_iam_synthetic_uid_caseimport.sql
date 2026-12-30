-- Migration 632: `caseimport_` is a synthetic auth_uid for iam (incident 2026-12-30)
--
-- The case-file import wrote workers with auth_uid `caseimport_<phone or name>`. Its generator was removed in 04/2026 and
-- the prefix left the application lists with it, but the records stayed. Migration 580 froze the list without it, so iam
-- treats those uids as real logins: `iam.merge_person` unites a fake login with a real person.
--
-- This redefines ONLY iam._is_synthetic_uid, with the same signature, volatility and search_path, plus the one prefix.
-- The list must equal SYNTHETIC_AUTH_UID_PREFIXES (syntheticPrefixesParity.test.ts dies if they diverge).
-- CREATE OR REPLACE keeps the owner and the EXECUTE grants of 580. No table is touched: rows that the 580 backfill already
-- wrote to iam.person / iam.person_login for `caseimport_` uids stay as they are (removing data is a separate decision).
--
-- Additive and idempotent. The runner wraps it in a transaction.
-- Rollback: `migrations/pending/ROLLBACK_632_iam_synthetic_uid_caseimport.sql`.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION iam._is_synthetic_uid(p_uid TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, iam, public
AS $$
  SELECT p_uid IS NULL OR p_uid = '' OR EXISTS (
    SELECT 1
    FROM unnest(ARRAY[
      'anacareimport_',
      'candidatoimport_',
      'pretalnimport_',
      'base1import_',
      'clickup_encuadre_',
      'talentum_',
      'caseimport_'
    ]) AS prefix
    WHERE starts_with(p_uid, prefix)
  );
$$;
