-- Rollback of migration 632: iam._is_synthetic_uid back to the list of migration 580 (without `caseimport_`).
-- Only run together with reverting SYNTHETIC_AUTH_UID_PREFIXES in the application (the parity test ties the two).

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
      'talentum_'
    ]) AS prefix
    WHERE starts_with(p_uid, prefix)
  );
$$;
