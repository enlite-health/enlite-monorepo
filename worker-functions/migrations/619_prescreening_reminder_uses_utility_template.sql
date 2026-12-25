-- Migration 619 (spec 120, P-5): o lembrete de pré-screening incompleto passa a usar o template
-- `talentum_incomplete_reminder_v2` (HX0d728597…), já aprovado como UTILITY na Meta.
-- Por quê: as duas redações próprias (prescreening_incomplete_reminder e prescreening_pending_step)
-- foram aprovadas só como MARKETING em 16/12/2026; decisão do Gabriel = reaproveitar o utility, sem mexer no texto.
--
-- `body` é o CONTRATO DE ENVIO (migration 295): os placeholders nomeados viram {{1}}, {{2}}… na ordem.
-- O template aprovado só tem {{1}} = nome; com só {{worker_name}} no body, o `vacancy_link` que o use case
-- ainda passa é descartado no mapeamento e a Twilio recebe {"1": nome}. O link do texto é fixo (app.enlite.health).
-- `body_twilio` = texto aprovado na Meta (exibição). Os dois batem no `scripts/conferir-ordem-templates.ts`.
--
-- Nenhum código envia o slug talentum_incomplete_reminder_v2 (0 envios em worker_reminder_state e
-- whatsapp_bulk_dispatch_logs em prd, medido 16/12/2026); o T9 da Talentum envia outro template (HX90b0…).
UPDATE message_templates
SET content_sid = 'HX0d728597bf03483534edf04a32f69a3b',
    body = $body$¡Hola {{worker_name}}! Tu proceso de selección en EnLite quedó pendiente de completar. Ingresá a https://app.enlite.health para retomarlo. ¡Te esperamos!

_Si no querés recibir más mensajes, respondé BAJA._$body$,
    body_twilio = $body$¡Hola {{1}}! Tu proceso de selección en EnLite quedó pendiente de completar. Ingresá a https://app.enlite.health para retomarlo. ¡Te esperamos!

_Si no querés recibir más mensajes, respondé BAJA._$body$,
    updated_at = NOW()
WHERE slug = 'prescreening_incomplete_reminder';
