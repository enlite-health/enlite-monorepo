import { registry, z } from '../registry';
import { ErrorResponseSchema } from '../schemas/common';

const ScaleOption = z.object({
  code: z.string().openapi({ description: 'Chave estável da opção (rótulo da planilha em minúsculas, sem acento, "_").', example: 'no_lo_hizo' }),
  position: z.number().int(),
  label: z.string(),
  meaning: z.string(),
  score: z.number().int().nullable().openapi({ description: 'Nota da opção; null = a planilha não define nota (lacuna L1), nunca inventada.' }),
  alert: z.object({ kind: z.string(), text: z.string() }).nullable().openapi({ description: 'Aviso literal da planilha; só IMMEDIATE gera sinal no painel (DC-5). Nenhum envio automático.' }),
  asksReason: z.boolean(),
});

const Scale = z.object({
  code: z.string(),
  name: z.string(),
  answeredBy: z.enum(['AT', 'CAREGIVER']),
  answerKind: z.enum(['SINGLE_CHOICE', 'COUNT', 'MULTI_CHOICE']),
  options: z.array(ScaleOption),
  reasons: z.array(z.object({ code: z.string(), position: z.number().int(), label: z.string() })),
});

const OmListOption = z.object({
  id: z.string().uuid().openapi({ description: 'Id da opção da lista; vai em `pickIds` do PUT.' }),
  position: z.number().int(),
  label: z.string().openapi({ description: 'Sinal escrito pelo CTM no editor do PTI (texto clínico do paciente, decifrado só aqui): nunca logado.' }),
});
const itemOptions = z.array(OmListOption).min(1).optional().openapi({
  description: 'SÓ em item de escala `MULTI_CHOICE` (OM): a lista de sinais do item na versão do PTI, ordenada por `position`, SEMPRE não vazia. Item OM sem lista NÃO é enviado.',
});
const TemplateObjective = z.object({ id: z.string().uuid(), title: z.string(), question: z.string(), scaleCode: z.string(), options: itemOptions });
const TemplateActivity = z.object({
  id: z.string().uuid(), title: z.string(), description: z.string().nullable(), scaleCode: z.string(), frequency: z.string().nullable(), options: itemOptions,
});

const ReportTemplate = z.object({
  occurrenceId: z.string().uuid().openapi({ description: 'Mesmo occurrence_id do itinerário (uuid v5 de slot|data|worker).' }),
  ptiVersionId: z.string().uuid().nullable().openapi({ description: 'null = sem PTI vigente para o serviço da guarda na data (DC-4): informe só com relatório.' }),
  dueAt: z.string().openapi({ description: 'Prazo = fim programado da guarda + 24 h (DC-2). O servidor aceita até +7 dias.' }),
  acceptUntil: z.string().openapi({ description: 'Último instante em que o servidor aceita o informe = dueAt + 7 dias (ReportDue.acceptUntil). O app usa este valor; não soma 7 dias por conta própria.' }),
  objectives: z.array(TemplateObjective),
  activities: z.array(TemplateActivity),
  unaskedActivities: z.array(z.object({ id: z.string().uuid(), title: z.string(), frequency: z.string().nullable() })).openapi({
    description: 'Atividades do PTI vigente que o informe NÃO pergunta (OM sem lista de sinais): só o plano do paciente as mostra. `[]` = nenhuma.',
  }),
  serviceCode: z.string().openapi({ description: 'Serviço contratado da guarda.', example: 'AT' }),
  requiredProfessions: z.array(z.string()).min(1).nullable().openapi({ description: 'Profissão exigida pelo serviço; null = não informado, nunca `[]`.' }),
  ageRange: z.object({ min: z.number().int(), max: z.number().int().nullable() }).nullable().openapi({
    description: 'Década de idade do paciente; null = sem data de nascimento. De 90 em diante, `max` é null. A data nunca sai.', example: { min: 70, max: 79 },
  }),
});

const AnswerBody = z.object({
  objectiveId: z.string().uuid().optional(),
  activityId: z.string().uuid().optional(),
  scaleCode: z.string(),
  optionCode: z.string().optional(),
  countValue: z.number().int().min(0).max(999).optional(),
  reasonCode: z.string().optional(),
}).openapi({ description: 'Exatamente um de objectiveId/activityId e exatamente um de optionCode/countValue.' });

const SubmitBody = z.object({
  occurrenceId: z.string().uuid(),
  ptiVersionId: z.string().uuid().nullable(),
  narrative: z.string().min(1).max(8000).openapi({ description: 'Relatório descritivo — TEXTO CLÍNICO. Nunca logado nem devolvido em erro.' }),
  narrativeSource: z.enum(['TYPED', 'DICTATED', 'MIXED']),
  deviceSubmittedAt: z.string().datetime({ offset: true }),
  appVersion: z.string().min(1).max(64),
  answers: z.array(AnswerBody).max(600),
});

const err = (description: string) => ({ description, content: { 'application/json': { schema: ErrorResponseSchema } } });
const security = [{ firebaseAuth: [] }];
const inactive = { description: 'Conta inativa.', content: { 'application/json': { schema: z.object({ code: z.literal('ACCOUNT_INACTIVE') }) } } };

registry.registerPath({
  method: 'get',
  path: '/api/workers/me/daily-report-scales',
  tags: ['Worker · Informe da guarda'],
  summary: 'Catálogo de escalas do registro diário (18 escalas, opções, motivos)',
  description: 'Catálogo global, sem PHI. `ETag` = hash do conteúdo; `If-None-Match` igual → 304.',
  security,
  responses: {
    200: { description: 'Escalas.', content: { 'application/json': { schema: z.object({ version: z.string(), scales: z.array(Scale) }) } } },
    304: { description: 'Sem mudança desde o ETag informado.' },
    401: err('Não autenticado.'),
    500: err('Erro interno.'),
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/workers/me/daily-report-templates',
  tags: ['Worker · Informe da guarda'],
  summary: 'Molde do informe por guarda do prestador (janela máx. 9 dias)',
  description:
    'Uma entrada por guarda do prestador (expansão do itinerário). PTI vigente do SERVIÇO da guarda na data. Sem patient_id, diagnóstico nem contexto clínico (DF-7). '
    + 'Objetivo sem pergunta fica de fora (DC-4); item OM só vem quando o PTI tem a lista de sinais dele (`options`, DC-9).',
  security,
  request: { query: z.object({ from: z.string().openapi({ example: '2026-11-17' }), to: z.string().openapi({ example: '2026-11-25' }) }) },
  responses: {
    200: { description: 'Moldes.', content: { 'application/json': { schema: z.object({ items: z.array(ReportTemplate) }) } } },
    400: err('Janela inválida (from > to ou mais de 9 dias).'),
    401: err('Não autenticado.'),
    403: inactive,
    500: err('Erro interno.'),
  },
});

registry.registerPath({
  method: 'put',
  path: '/api/workers/me/daily-reports/{reportId}',
  tags: ['Worker · Informe da guarda'],
  summary: 'Envia o informe da guarda (idempotente pelo id, imutável depois de recebido)',
  description:
    '201 criado · 200 mesmo id e mesmo corpo (retry) · 409 `daily_report_conflict` (mesmo id, corpo diferente) · 409 `daily_report_exists` (outro id para a guarda) · 409 `daily_report_presence_open` (sem saída aceita nem declarada; retentável) · 409 `daily_report_template_outdated` (molde ≠ PTI vigente; retentável) · 503 `UPSTREAM_UNAVAILABLE` (attendance fora) · '
    + '422 com `code` ∈ occurrence_unknown, daily_report_window_closed, pti_version_mismatch, item_not_in_pti, scale_mismatch, option_unknown, reason_required, '
    + 'reason_not_allowed, objective_answer_missing. O corpo de erro NUNCA ecoa narrativa nem respostas.',
  security,
  request: {
    params: z.object({ reportId: z.string().uuid() }),
    body: { required: true, content: { 'application/json': { schema: SubmitBody } } },
  },
  responses: {
    200: { description: 'Retry do mesmo informe.', content: { 'application/json': { schema: z.object({ id: z.string().uuid() }) } } },
    201: { description: 'Criado.', content: { 'application/json': { schema: z.object({ id: z.string().uuid() }) } } },
    400: err('Corpo inválido (details = só os caminhos dos campos).'),
    401: err('Não autenticado.'),
    403: inactive,
    409: err('daily_report_conflict | daily_report_exists.'),
    422: err('Regra do informe violada (code nomeado).'),
    500: err('Erro interno.'),
  },
});
