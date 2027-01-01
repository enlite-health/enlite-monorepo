import { registry, z } from '../registry';
import { ErrorResponseSchema, OkMessage } from '../schemas/common';

registry.registerPath({
  method: 'post',
  path: '/api/internal/events/process',
  tags: ['Internal · Events'],
  summary: 'Processa domain events pendentes',
  description:
    'Disparado por Cloud Tasks para processar domain events da fila. ' +
    'Autenticado via X-API-Key interna. Não deve ser chamado diretamente pelo frontend.',
  security: [{ internalApiKey: [] }],
  responses: {
    200: { description: 'Events processados.', content: { 'application/json': { schema: OkMessage } } },
    401: { description: 'X-API-Key ausente ou inválida.', content: { 'application/json': { schema: ErrorResponseSchema } } },
    500: { description: 'Erro interno.', content: { 'application/json': { schema: ErrorResponseSchema } } },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/internal/events/sweep',
  tags: ['Internal · Events'],
  summary: 'Varre events travados para reprocessamento',
  description:
    'Identifica domain events em estado stuck (processando há mais de X minutos) e os repõe na fila. ' +
    'Autenticado via X-API-Key interna.',
  security: [{ internalApiKey: [] }],
  responses: {
    200: { description: 'Sweep concluído.', content: { 'application/json': { schema: OkMessage } } },
    401: { description: 'X-API-Key ausente ou inválida.', content: { 'application/json': { schema: ErrorResponseSchema } } },
    500: { description: 'Erro interno.', content: { 'application/json': { schema: ErrorResponseSchema } } },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/internal/events/sweep-safe',
  tags: ['Internal · Events'],
  summary: 'Sweep escopado a um allowlist explícito de eventos (SWEEP_SAFE_EVENTS)',
  description:
    'Safety net escopado ao allowlist `worker.mirror_requested` + `worker.registration_completed` ' +
    '(os eventos do chat ficam fora: são só do `sweep-chat`) ' +
    '— NUNCA um sweep genérico de "todos os pendentes" (evitaria reprocessar `vacancy.created`, ' +
    'que reenviaria convites WhatsApp). Fluxo: (1) apaga eventos `worker.mirror_requested` pending ' +
    'provadamente redundantes (worker já sincronizado via ana_care_synced_at, ou superado por um ' +
    'evento mais novo do mesmo worker) sem chamar o AnaCare; (2) reprocessa o backlog pendente de ' +
    'cada evento do allowlist, um de cada vez. Retorna also `byEvent` com processed/total por tipo. ' +
    'Autenticado via X-API-Key interna.',
  security: [{ internalApiKey: [] }],
  responses: {
    200: { description: 'Sweep concluído.', content: { 'application/json': { schema: OkMessage } } },
    401: { description: 'X-API-Key ausente ou inválida.', content: { 'application/json': { schema: ErrorResponseSchema } } },
    500: { description: 'Erro interno.', content: { 'application/json': { schema: ErrorResponseSchema } } },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/internal/events/sweep-chat',
  tags: ['Internal · Events'],
  summary: 'Varre só os eventos do chat (Cloud Scheduler, a cada 10 minutos)',
  description:
    'Única varredura agendada dos eventos `patient_chat.sync_requested` e `chat_access.revoke_requested`: até 50 por evento, ' +
    'pendentes há mais de 1 minuto. `chat_access.revoke_requested` que falhou é tentado de novo por 24 horas; depois disso ' +
    'sai um log de erro com o id do evento, uma vez (`expired`). Não toca nenhum outro evento. ' +
    'Autenticado via token OIDC ou segredo interno.',
  security: [{ internalApiKey: [] }],
  responses: {
    200: { description: 'Sweep concluído (processed, total, expired, byEvent).', content: { 'application/json': { schema: OkMessage } } },
    403: { description: 'Sem credencial interna.', content: { 'application/json': { schema: ErrorResponseSchema } } },
    500: { description: 'Erro interno.', content: { 'application/json': { schema: ErrorResponseSchema } } },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/internal/events/health',
  tags: ['Internal · Events'],
  summary: 'Backlog/idade do outbox domain_events por tipo de evento',
  description:
    'Diagnóstico read-only: agrega domain_events por tipo de evento e reporta backlog pendente, ' +
    'backlog "recente" (dentro de recentWindowHours) e a idade do pending recente mais antigo. ' +
    'Loga WARN estruturado para cada grupo stuck (idade > stuckThresholdMinutes). ' +
    'Autenticado via X-API-Key interna.',
  security: [{ internalApiKey: [] }],
  responses: {
    200: { description: 'Summary calculado com sucesso.', content: { 'application/json': { schema: OkMessage } } },
    401: { description: 'X-API-Key ausente ou inválida.', content: { 'application/json': { schema: ErrorResponseSchema } } },
    500: { description: 'Erro interno.', content: { 'application/json': { schema: ErrorResponseSchema } } },
  },
});
