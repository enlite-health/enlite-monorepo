-- Migration 631: cell `patient_chat:join`, being a participant of the patient's chat group (spec 134, F12-04)
--
-- No group receives it here; the operation grants it in the panel. The Acesso Master does NOT receive it either (Gabriel, 29/12):
-- joining gives access to clinical conversation. Same mechanism as `pedidos_ia:decidir` (557): the boot grant function of the
-- catalog sync skips the cell. The function is the one of 557 plus this one exception; nothing is removed.
--
-- Placeholder row (mould of 507): the boot sync owns the description afterwards. Until the code declares the cell, that sync
-- marks it deprecated.
--
-- Additive and idempotent. The runner wraps it in a transaction.
-- Rollback: `migrations/pending/ROLLBACK_631_patient_chat_join_cell.sql`.

SET LOCAL lock_timeout = '5s';

DO $outer$
BEGIN
  IF to_regclass('iam.permission_groups') IS NOT NULL THEN
    EXECUTE $ddl$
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
           AND NOT (p.resource = 'patient_chat' AND p.action = 'join')   -- 631: only who the operation grants joins the chat
        ON CONFLICT DO NOTHING;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        RETURN v_n;
      END;
      $fn$
    $ddl$;

    EXECUTE $c$COMMENT ON FUNCTION iam.grant_active_permissions_to_master() IS
      'D338: o Acesso Master (id fixo) recebe automaticamente toda célula ATIVA do catálogo, a cada sync de boot, '
      'EXCETO pedidos_ia:decidir (557) e patient_chat:join (631: entrar no chat do paciente é concedido pela operação). '
      'INSERT idempotente (ON CONFLICT DO NOTHING) — nunca remove grant, nunca concede a outro grupo.'$c$;
  END IF;
END
$outer$;

DO $$
BEGIN
  IF to_regclass('iam.permissions') IS NOT NULL THEN
    INSERT INTO iam.permissions (resource, action, description, category, owner_service, deprecated_at)
    VALUES ('patient_chat', 'join',
            '[631 placeholder — synced at boot] Be a participant of the patient''s chat group.',
            'Pacientes', 'worker-functions', NULL)
    ON CONFLICT (resource, action) DO NOTHING;
  END IF;
END
$$;
