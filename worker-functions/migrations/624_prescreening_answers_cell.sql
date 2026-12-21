-- Migration 624: célula para ler as respostas da prestadora na pré-seleção (modal "Ver respuestas" do Kanban)
--
--   prescreening_answers:read  Ver pergunta, resposta e conclusão da IA no card
--
-- Concessão pedida pelo Gabriel (21/12/2026): time de recrutamento + Acesso Master. Molde 555: o sync do catálogo está
-- desligado em produção, então a concessão é semeada AQUI. Idempotente (2x). Sem BEGIN/COMMIT próprio (o runner envolve).
-- Rollback: `migrations/pending/ROLLBACK_624_prescreening_answers_cell.sql`.

DO $$
DECLARE
  -- Acesso Master e "Reclutamiento - AR" (grupo da operação; só existe em produção: onde não existe, o SELECT não o acha).
  v_group_ids CONSTANT UUID[] := ARRAY['a0000000-0000-0000-0000-000000000001', '4a3155a6-263b-4421-9194-80557ca469b7']::uuid[];
BEGIN
  IF to_regclass('iam.permissions') IS NOT NULL THEN
    INSERT INTO iam.permissions (resource, action, description, category, owner_service, deprecated_at)
    VALUES
      ('prescreening_answers', 'read',
       '[624 placeholder — sincronizado no boot] Ver as respostas da prestadora na pré-seleção e a conclusão da IA.',
       'Recrutamento', 'worker-functions', NULL)
    ON CONFLICT (resource, action) DO NOTHING;

    INSERT INTO iam.group_permissions (group_id, permission_id)
    SELECT g.id, p.id
      FROM iam.permissions p
      JOIN iam.permission_groups g ON g.id = ANY(v_group_ids) AND g.archived_at IS NULL
     WHERE p.resource = 'prescreening_answers' AND p.action = 'read'
    ON CONFLICT DO NOTHING;
  END IF;

  -- Espelho em public.* só se for tabela física (mesmo guard da 550).
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = 'permissions' AND c.relkind = 'r'
  ) THEN
    INSERT INTO public.permissions (resource, action, description, category)
    VALUES
      ('prescreening_answers', 'read',
       '[624 placeholder — sincronizado no boot] Ver as respostas da prestadora na pré-seleção e a conclusão da IA.',
       'Recrutamento')
    ON CONFLICT (resource, action) DO NOTHING;

    INSERT INTO public.group_permissions (group_id, permission_id)
    SELECT g.id, p.id
      FROM public.permissions p
      JOIN public.permission_groups g ON g.id = ANY(v_group_ids) AND g.archived_at IS NULL
     WHERE p.resource = 'prescreening_answers' AND p.action = 'read'
    ON CONFLICT DO NOTHING;
  END IF;
END
$$;
