-- Rollback of 631: the cell is deprecated (never deleted: groups may point to it) and the function goes back to the 557 version.
SET lock_timeout = '5s';
UPDATE iam.permissions SET deprecated_at = now() WHERE resource = 'patient_chat' AND action = 'join';

CREATE OR REPLACE FUNCTION iam.grant_active_permissions_to_master()
RETURNS INT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, iam, public
AS $fn$
DECLARE
  v_master_id CONSTANT UUID := 'a0000000-0000-0000-0000-000000000001';
  v_n INT;
BEGIN
  IF NOT iam._is_system_context() THEN
    RAISE EXCEPTION USING ERRCODE = '42501',
      MESSAGE = '[iam] conceder ao Acesso Master exige app.system_context declarado';
  END IF;

  INSERT INTO iam.group_permissions (group_id, permission_id)
  SELECT v_master_id, p.id
    FROM iam.permissions p
   WHERE p.deprecated_at IS NULL
     AND NOT (p.resource = 'pedidos_ia' AND p.action = 'decidir')  -- 557: decisor é grupo próprio (Marcel)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$fn$
;
