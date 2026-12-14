-- Migration 614 (spec 120 T608): template do lembrete de pré-screening incompleto (chat novo).
-- content_sid NULL ATÉ a aprovação WABA (P-5): sem content_sid a rota de lembrete responde
-- `skipped: template_not_approved` e NUNCA cai em texto livre. Ops popula content_sid por UPDATE depois da aprovação.
-- Variáveis (ordem de aparição = posicional 1, 2): {{worker_name}} nome, {{vacancy_link}} link do chat da vaga.
INSERT INTO message_templates (slug, name, body, category, is_active, content_sid, language, base_name)
VALUES (
  'prescreening_incomplete_reminder',
  'Lembrete de pré-screening incompleto',
  '¡Hola {{worker_name}}! Te quedó pendiente terminar tu postulación en Enlite. Retomala cuando puedas desde acá: {{vacancy_link}}',
  'auto_reminder',
  true,
  NULL,
  'es-AR',
  'prescreening_incomplete_reminder'
)
ON CONFLICT (slug) DO NOTHING;
