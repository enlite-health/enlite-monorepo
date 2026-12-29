/**
 * src/modules/identity/permissions/domain/PermissionCell.ts
 *
 * A CÉLULA da matriz — `recurso:ação` — é a unidade de capacidade do sistema
 * (D115, conceito (a)). Ela é GLOBAL: não carrega país (isso é o eixo (b),
 * `group_country_scopes`) nem disponibilidade (eixo (c), `iam.country_features`).
 *
 * O catálogo de células é DERIVADO do código (design 1b): a rota declara a
 * célula que exige e o scanner sincroniza `iam.permissions` no boot. Este
 * arquivo é o vocabulário compartilhado dessa derivação — formato da chave,
 * categoria do recurso — e não conhece banco nem Express.
 */

import { PermissionError } from './PermissionError';

/** Categoria de tela do painel (agrupa as células na matriz). Seed da mig 206. */
export const PERMISSION_CATEGORIES = [
  'Trabalhadores',
  'Vagas e Funil',
  'Pacientes',
  'Recrutamento',
  'Analytics',
  'Operações',
  'Comunicação',
  'Importação',
  'Administração',
] as const;

export type PermissionCategory = (typeof PERMISSION_CATEGORIES)[number];

/**
 * Recurso sem categoria declarada. Aparece assim na tela DE PROPÓSITO: jogar o
 * desconhecido em "Operações" esconderia a decisão que falta ser tomada.
 */
export const UNCATEGORIZED = 'Não categorizado';

/**
 * Recurso → categoria. Espelha o seed da migration 206 (41 células / 9
 * categorias) mais as 4 células novas da D116 (`patient:delete`,
 * `integration:execute`, `test_fixtures:execute`, `api_docs:read`).
 *
 * É um mapa por RECURSO (não por célula) porque a categoria é propriedade do
 * recurso: `worker:read` e `worker:delete` moram na mesma linha da matriz.
 */
export const RESOURCE_CATEGORY: Readonly<Record<string, PermissionCategory>> = {
  worker: 'Trabalhadores',
  worker_pii: 'Trabalhadores',
  worker_contact: 'Trabalhadores',
  worker_address: 'Trabalhadores',
  worker_document: 'Trabalhadores',
  vacancy: 'Vagas e Funil',
  funnel: 'Vagas e Funil',
  interview: 'Vagas e Funil',
  match: 'Vagas e Funil',
  patient: 'Pacientes',
  // D286 (05/09/2026): um recurso por CONTAINER da ficha do paciente — célula por DADO, tela é
  // só agrupamento no painel. Ver `case/application/patientContainerAccess.ts`.
  patient_identity: 'Pacientes',
  patient_clinical: 'Pacientes',
  patient_care_team: 'Pacientes',
  patient_family: 'Pacientes',
  patient_chat: 'Pacientes',
  patient_conversation: 'Pacientes',
  // Spec 031 (D463): aba "Documentos" da ficha — arquivos do paciente (subidos na aba ou vindos do chat).
  patient_document: 'Pacientes',
  // Spec 049 (F3): aba "Admissão" da ficha — agenda da entrevista de admissão, selos de mensagem e resumo.
  patient_admission: 'Pacientes',
  // Spec 052 (F2): aba "Enquadre" da vaga — o evento (data, entrevistadora, convocados) e o resultado de cada convocado.
  enquadre_event: 'Vagas e Funil',
  enquadre_result: 'Vagas e Funil',
  // Spec 052 (F3): o RESUMO do evento (selo na linha e PDF para baixar) — célula própria: sem ela nem o selo aparece.
  enquadre_summary: 'Vagas e Funil',
  // Spec 051 (F1): trocar o status do paciente por fora do fluxo — uma célula por destino.
  patient_status: 'Pacientes',
  patient_coverage: 'Pacientes',
  patient_address: 'Pacientes',
  patient_services: 'Pacientes',
  patient_contract_value: 'Pacientes',
  // Spec 058 (Parte A): cadastro de obra social, contatos, contratos/termos e a lista de pacientes por obra social.
  // Escritas de E1/E2/E3 só admin (sem célula nova além destas); o valor-hora/imposto de contrato é `patient_contract_value`.
  catalog_insurance_providers: 'Administração',
  insurance_provider_contacts: 'Administração',
  insurance_contracts: 'Administração',
  insurance_provider_patients: 'Pacientes',
  // patient_consent_documents (spec 018, PR-4) foi REMOVIDA por completo
  // (fix/018-remover-documentos-consentimento) — documento (prova) e consentimento de imagem
  // saíram; só a foto fica, sob patient_identity:read/write, sem célula própria.
  // Spec 017 (D299.3): o projeto terapêutico e os seus 2 catálogos, na MESMA família admin.patients.
  // `catalog_pathology_types` SAIU (08/09): tipo de patologia deriva do CID-11 — o sync marca a célula deprecada.
  patient_therapeutic_project: 'Pacientes',
  // Spec 092 (F2): informe da guarda enviado pelo prestador. A estrutura e o TEXTO clínico têm células separadas (o texto é dado de saúde livre).
  daily_report: 'Pacientes',
  daily_report_narrative: 'Pacientes',
  catalog_therapeutic_objectives: 'Pacientes',
  catalog_therapeutic_activities: 'Pacientes',
  // Motivos de saída do serviço (migration 492): catálogo global de categorias genéricas, sem dado de saúde.
  catalog_service_exit_reasons: 'Pacientes',
  // Guardias predefinidas (migration 550, spec 074): catálogo global de modelos de turnos, sem dado de saúde.
  catalog_service_shift_templates: 'Pacientes',
  // Spec `anacare-conferencia-de-horas`, fase 1 (D344/D345): célula PRÓPRIA, fora de qualquer
  // grupo padrão — vizinho de paciente (turnos/horas do Ana Care), não um container da ficha.
  anacare_hours: 'Pacientes',
  // Cadeia Fase 10 (DX-10.1): rejeitar/reverter no quadro C (Servicio Contratado). Recurso novo
  // com ação de domínio (`update`, nunca `write` — ressalva (b')); não entra em SPLIT_RESOURCES.
  patient_service_team: 'Pacientes',
  // Fase 11 (DX-11.1): montar o itinerário (slots, alocações, montado). Recurso novo com ação de
  // domínio (`update`, nunca `write` — mesma ressalva da Fase 10); não entra em SPLIT_RESOURCES.
  patient_itinerary: 'Pacientes',
  recruitment: 'Recrutamento',
  talentum: 'Recrutamento',
  prescreening: 'Recrutamento',
  // Texto das respostas da prestadora na pré-seleção: ver o Kanban não basta.
  prescreening_answers: 'Recrutamento',
  analytics: 'Analytics',
  dedup: 'Operações',
  dashboard: 'Operações',
  // D286 (06/09): os blocos da Gestión a la Vista, um a um.
  dashboard_numbers: 'Operações',
  dashboard_team: 'Operações',
  dashboard_priorities: 'Operações',
  dashboard_registrations: 'Operações',
  dashboard_funnel: 'Operações',
  dashboard_zones: 'Operações',
  integration: 'Operações',
  // Spec 029 — mesma casa do `integration`: as rotas vivem no módulo `integration` e na família
  // `admin.integrations`. Sem esta linha o painel mostraria a permissão como "Não categorizado".
  ai_prompt: 'Operações',
  // Spec 078 (pedidos do Sol) — mesma casa do `ai_prompt`: rotas na família `admin.integrations`.
  pedidos_ia: 'Operações',
  // Spec 124 (conector claude.ai de BI) — mesma casa do `ai_prompt`; sem rota REST (a porta MCP checa a célula por chamada).
  mcp_db_query: 'Operações',
  // Spec 078 (M2, decisões do lote 0) — categoria das 2 células NOVAS da Luz como agente no ABAC (`worker_application:create`,
  // `handover:create`). A DESCRIÇÃO (CELL_DESCRIPTION) entra no Lote 2 junto com o consumidor (a porta MCP): `catalogo-sem-orfao.test`
  // reprova chave de CELL_DESCRIPTION sem consumidor real. A candidatura em nome do prestador mora com o prestador; o aviso, com a comunicação.
  worker_application: 'Trabalhadores',
  handover: 'Comunicação',
  // Spec 082 (painel de custos) — Acesso Master only; rota em `adminCostsRoutes.ts`, família `admin.integrations`.
  platform_costs: 'Operações',
  // Spec 081 (D602a) — atividade do funil por recrutadora e semana; Acesso Master only. Rota em `recruitmentRoutes.ts`.
  recruitment_activity_per_person: 'Operações',
  // Spec 080 (assistants in the app) — same home as `pedidos_ia`: routes in the `admin.integrations` family.
  // Spec 086 (Luz em prueba) — Acesso Master only; rota em `adminLuzPruebaRoutes.ts`, família `admin.integrations`.
  luz_prueba: 'Operações',
  // Emenda 077 §5.4 (F-g) — aviso de presença sem furo à coordenação; consumidor: `PresenceAlertRecipients` (`cells.includes`), sem rota.
  presence_alert: 'Operações',
  // Change reporte-diario-pendente-om-cifra (D840/DC-4) — aviso do informe da guarda pendente à coordenação; consumidor: `DailyReportPendingRecipients` (`cells.includes`), sem rota.
  daily_report_pending: 'Operações',
  // Emenda 077 §6 — fila de revisão de presença da coordenação (painel); rotas em `adminPresenceReviewRoutes.ts`, família `admin.patients`.
  presence_exception: 'Operações',
  // Spec 126 F5 — ajuste de hora da coordenação (lançar / decidir); rotas em `adminPresenceTimeRoutes.ts`, família `admin.patients`.
  presence_time: 'Operações',
  // Spec 126 F8 — fechar e reabrir o período da folha (reabrir em duas etapas, 2 pessoas); rotas em `adminPayrollPeriodRoutes.ts`, família `admin.patients`.
  payroll_period: 'Operações',
  assistant_maria: 'Operações',
  assistant_lucero: 'Operações',
  assistant_candela: 'Operações',
  assistant_scoreboard: 'Operações',
  assistant_escalation: 'Operações',
  knowledge_public: 'Operações',
  knowledge_recruitment: 'Operações',
  knowledge_clinical: 'Operações',
  knowledge_financial: 'Operações',
  knowledge_management: 'Operações',
  knowledge_coordination: 'Operações',
  knowledge_technical: 'Operações',
  knowledge_product_meetings: 'Operações',
  test_fixtures: 'Operações',
  api_docs: 'Operações',
  messaging: 'Comunicação',
  upload: 'Importação',
  user_management: 'Administração',
  permission_management: 'Administração',
  staff_directory: 'Administração',
  own_notifications: 'Administração',
  // Change 022-ux-mencao-e-notificacao, Rodada 2 (R2-B): heartbeat de presença do painel admin.
  own_presence: 'Administração',
  // Spec 049 (F4): o operador vê/gerencia o PRÓPRIO vínculo com o Tactiq (célula own_*).
  own_tactiq_link: 'Administração',
  // Spec 055: tela "Entrevistadores" — quem atende enquadre e admissão (tabela interview_hosts).
  interview_host: 'Administração',
  // acesso-do-cliente (F1, T111): registro de vínculos pessoa × área × papel (`/api/admin/area-memberships`).
  area_membership: 'Administração',
  // Spec 077 (D795): "Celular perdido" na ficha da cuidadora — rota em `workerDeviceRoutes.ts`, família `admin.workers`.
  worker_device: 'Trabalhadores',
};

/**
 * DEFINIÇÃO das células — o que cada uma protege, em uma frase que uma pessoa do
 * time entende ao marcar a caixa na tela.
 *
 * Existe porque a célula sem definição escrita é promessa que ninguém consegue
 * conferir: `worker_pii:read` estava no seed da 206 desde o início com o texto
 * "Visualizar PII sensível de workers (CPF, endereço)" — errado no país onde a
 * empresa opera (é DNI, não CPF) e CALADO justamente sobre o que torna a célula
 * sensível: raça, religião e orientação sexual (Ley 25.326 art. 2 e 7.3;
 * LGPD art. 6 III). Ninguém podia decidir quem recebe uma célula assim.
 *
 * O catálogo é DERIVADO do código (D115): o `sync_permission_cell` faz
 * `COALESCE(EXCLUDED.description, iam.permissions.description)`, então o texto
 * daqui SOBRESCREVE o do seed quando existe, e o seed permanece quando não.
 * Por isso a definição mora aqui e não numa migration: migration é história,
 * definição é vocabulário vivo.
 *
 * ⚠️ Os TRÊS níveis de prestador não são graus do mesmo acesso — são coisas
 * diferentes, e é por isso que telefone e raça não podem compartilhar chave.
 * Dar `worker_pii:read` a toda recrutadora para que ela veja um telefone
 * esvazia a célula: quem abre o Kanban passa a ver o dossiê de brinde.
 */
export const CELL_DESCRIPTION: Readonly<Record<string, string>> = {
  'worker:read':
    'Ver o prestador em operação: identificador, status, ocupação, zona de trabalho e etapa do '
    + 'funil. NÃO inclui nome, telefone nem documento.',
  'worker_contact:read':
    'Ver e usar o CONTATO do prestador: nome, telefone, WhatsApp e e-mail. É o instrumento diário '
    + 'de quem recruta — a operação liga para a pessoa.',
  'worker_pii:read':
    'Ver o DOSSIÊ do prestador: documento (DNI), data de nascimento, fotos e os dados sensíveis de '
    + 'raça, religião e orientação sexual. Acesso de auditoria e RH, não de operação.',
  // Spec 025 (Fase 6, D402 item 4, 21/09): editar o dossiê pelo painel. Hoje só `birthDate`
  // (PATCH /api/admin/workers/:id/profile) — célula cumulativa a `worker:update`, checada em
  // código de aplicação (não em `perm.require` de rota), porque o campo sensível viaja dentro do
  // PATCH de OUTRO recurso (mesmo mecanismo de `patient_clinical:write`, ver
  // `worker/application/workerContainerAccess.ts`). NÃO é `worker_pii:update` — `worker_pii` não
  // está em `SPLIT_RESOURCES`, não tem CRUD própria.
  'worker_pii:write':
    'Editar o DOSSIÊ do prestador: hoje só a data de nascimento (birthDate) do PATCH '
    + '/api/admin/workers/:id/profile. Célula cumulativa a `worker:update`; sem ela o campo é '
    + 'rejeitado com 403, nunca gravado.',
  // D286 fase 2 (06/09): o endereço sai do dossiê e vira célula própria, espelho de `patient_address` —
  // a MESMA célula vale no card de endereço da ficha e na aba Prestadores do mapa (coordenada é
  // endereço, `lex` P2; abrir o mapa não pode exigir raça e religião).
  // D286 (06/09) — Gestión a la Vista por bloco. Só contagens e percentuais; a célula existe para
  // o painel dizer o que cada grupo vê da gestão. `dashboard:read` continua sendo abrir a tela.
  'dashboard_numbers:read':
    'Ver o bloco NÚMEROS CLAVE da Gestión a la Vista: pacientes ativos, horas, percentuais de '
    + 'resposta rápida e de capacidade, o que está rodando e o que está chegando.',
  'dashboard_team:read':
    'Ver o bloco EQUIPO ARMADO Y HORAS: classificação dos casos por equipe armada e as horas '
    + 'cobertas por semana.',
  'dashboard_priorities:read':
    'Ver o bloco PRIORIDADES DE CONTACTO: quem a operação precisa contatar primeiro, por urgência.',
  'dashboard_registrations:read':
    'Ver o bloco REGISTROS: cadastros de prestadores e pacientes entrados no período.',
  'dashboard_funnel:read':
    'Ver o bloco TOTALIZACIÓN DEL EMBUDO: candidaturas por etapa e por prestador, com o filtro de '
    + 'período, e os encuadres da semana.',
  'dashboard_zones:read':
    'Ver o bloco ZONAS: pacientes e prestadores por zona e sexo, demanda contra disponibilidade, '
    + 'com filtro por profissão.',
  'worker_address:read':
    'Ver o ENDEREÇO do prestador: linha de endereço, coordenada e raio de atendimento — na ficha e '
    + 'no mapa. Cidade e zona de trabalho não precisam desta célula.',
  'worker:disable':
    'Dar e reverter a baixa do prestador — as transições DE e PARA o estado DISABLED. Exige motivo '
    + 'e não vem em nenhum grupo por padrão.',

  // ── As 5 células da D116, declaradas por rota e nascidas no sync (nunca estiveram no seed 206).
  //    Definição escrita aqui pelo mesmo motivo das outras: o painel mostra o texto ao conceder,
  //    e a fixture de paridade do front (seed ∪ descrições) precisa conhecê-las.
  'patient:delete':
    'Purgar paciente de TESTE (só `is_test`; paciente real responde 409). Ferramenta do monitoramento sintético.',
  // `messaging:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`, fase 1, F8/F9):
  // órfã, sem consumidor (`cells.includes`/`perm.require`), e todo grupo que a tinha já possui
  // `messaging:create`/`messaging:update` explícitos. O sync deprecia no boot seguinte (D115).
  'integration:execute':
    'Disparar integrações à mão (espelho Ana Care, sync do ClickUp). Operação, não leitura.',
  'test_fixtures:execute':
    'Criar e apagar dados de teste. Ferramenta do monitoramento sintético (e2e-prod).',
  // `api_docs:read` REMOVIDA (régua Fase 2 da change `catalogo-de-permissoes-derivado-do-codigo`,
  // fatos-medidos F-catalogo-sem-orfao 20/09): SEM consumidor em nenhuma camada — a rota real de
  // `/api/docs` usa só `authMiddleware.requireStaff()`, sem `perm.require`/checagem de célula; e a
  // feature `api_docs` já está em remoção (branches `chore/remover-api-docs`) e já não existe no
  // catálogo de prd.

  // ── Paciente por CONTAINER (D286; `lex` 06/09 CONDICIONADO, C11: definição escrita no mesmo
  //    commit que cria a célula). `patient:read` fica sendo o OPERACIONAL: id, status, funil de
  //    admissão, caso, SLA, país — nada que identifique a pessoa. Nenhuma destas entra em grupo
  //    por padrão (`lex` P5/E).
  'patient_identity:read':
    'Ver QUEM é o paciente: nome, documento, data de nascimento, sexo, telefone e e-mail de contato. '
    + 'Sem ela a lista e a ficha mostram só o operacional (status, caso, funil).',
  // `patient_identity:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`, fase 1,
  // F8/F9): órfã — coberta por `patient_identity:create`/`update` explícitos nos grupos que a tinham.
  'patient_clinical:read':
    'Ver o quadro CLÍNICO do paciente: patologías (CID-11) e diagnóstico legado, nível de dependência, '
    + 'especialidade, dispositivos, observações, CUD, proteção judicial, consentimento e os textos '
    + 'restritos (instruções de emergência, nota de espera). Dado sensível de saúde — Ley 25.326 art. 2.',
  'patient_clinical:write':
    'Editar o quadro clínico do paciente, inclusive registrar e dar baixa em patologías CID-11.',
  'patient_care_team:read':
    'Ver a EQUIPE TRATANTE do paciente: nome, papel, telefone e e-mail dos profissionais — dado de terceiro.',
  // `patient_care_team:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`, fase 1,
  // F8/F9): órfã — coberta por `patient_care_team:create`/`update` explícitos nos grupos que a tinham.
  'patient_family:read':
    'Ver FAMILIARES e responsáveis do paciente: nome, vínculo, telefone, e-mail e documento — dado de '
    + 'terceiro, com base legal própria; revela por inferência que há paciente de home care na família.',
  // `patient_family:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`, fase 1,
  // F8/F9): órfã — coberta por `patient_family:create`/`update` explícitos nos grupos que a tinham.
  'patient_chat:read':
    'Ver os IDs dos grupos de WhatsApp do caso (família, prestadores). O id é a CHAVE de acesso a uma '
    + 'conversa com contexto clínico — não é dado técnico.',
  // `patient_chat:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`, fase 1,
  // F8/F9): órfã — coberta por `patient_chat:create`/`update` explícitos nos grupos que a tinham.
  'patient_coverage:read':
    'Ver a COBERTURA médica do paciente: obra social ou plano informado, número de afiliado e a '
    + 'verificação de cobertura. Também decide quem vê QUAL obra social e contrato paga cada serviço contratado, '
    + 'o tipo do pagador (obra social, prepaga ou particular) e se ele coincide com a cobertura verificada.',
  // `patient_coverage:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`, fase 1,
  // F8/F9): órfã — coberta por `patient_coverage:create`/`update` explícitos nos grupos que a tinham.
  'patient_address:read':
    'Ver os ENDEREÇOS e a localidade do paciente — inclusive no mapa (a mesma célula vale nos dois '
    + 'lugares: coordenada de domicílio + home care é dado de saúde).',
  // `patient_address:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`, fase 1,
  // F8/F9): órfã — coberta por `patient_address:create`/`update` explícitos nos grupos que a tinham.
  'patient_services:read':
    'Ver os SERVIÇOS CONTRATADOS do paciente: serviço, profissão requerida, prestadores associados, '
    + 'início. O valor-hora tem portão próprio e NÃO vem com esta célula.',
  // `patient_services:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`, fase 1,
  // F8/F9): órfã — coberta por `patient_services:create`/`update` explícitos nos grupos que a tinham.
  // 07/09/2026 — era "papel admin"; virou célula de DADO (D286). Não é portão de rota: a
  // rota abre com `patient_services:*`, só o preço depende dela (`contractedServiceHourlyValueAccess`).
  'patient_contract_value:read':
    'Ver e editar o VALOR-HORA dos serviços contratados: o preço do contrato cobrado à família ou '
    + 'obra social. Quem não tem a célula vê o campo redigido e não consegue gravá-lo.',
  // ── Spec 017 (D299; lex 08/09 C7): projeto terapêutico versionado e os seus catálogos ──
  'daily_report:read':
    'Ver os INFORMES DA GUARDA do paciente enviados pelos prestadores: data, prestador, respostas por objetivo e atividade, nota, atraso e o sinal '
    + 'de aviso imediato. O RELATÓRIO DESCRITIVO (texto livre) só sai com `daily_report_narrative:read`. Dado sensível de saúde.',
  'daily_report_narrative:read':
    'Ler o TEXTO do relatório descritivo do informe da guarda (texto clínico livre escrito ou ditado pelo prestador). Exige também `daily_report:read`. '
    + 'Sem esta célula o informe aparece com o texto oculto. Dado sensível de saúde.',
  'patient_therapeutic_project:read':
    'Ver o PROJETO TERAPÊUTICO do paciente: versões (major.minor), prazos, autor, serviço contratado '
    + 'escolhido, objetivos e atividades. A síntese clínica, o objetivo geral, o CID-11 e o tipo de patologia '
    + '(capítulo CID-11 derivado dos diagnósticos) só saem com `patient_clinical:read` (célula cumulativa). Dado sensível de saúde.',
  // `patient_therapeutic_project:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`,
  // fase 1, F8/F9): órfã — coberta por `patient_therapeutic_project:create`/`update` explícitos nos
  // grupos que a tinham.
  // `exportGate` fica dentro de closure condicional (`?purpose=export`) em
  // `adminTherapeuticProjectsRoutes.ts` — o scanner de rota não vê essa chamada de
  // `perm.require`, então esta célula só chega ao catálogo por `cellsForaDeRota`.
  'patient_therapeutic_project:export':
    'Exportar o PDF de uma versão do projeto terapêutico (vigente ou antiga). Exige também '
    + '`patient_therapeutic_project:read` — a leitura da versão é pré-requisito do export.',
  // spec 048: as 2 células abaixo NÃO estão em `perm.require` de rota (a 1ª é checada no repositório do PT com
  // `cells.includes`, a 2ª pelo job de lembretes com `iam.effective_permissions`) — por isso entram aqui.
  'patient_therapeutic_project:waive_contact':
    'Ver e escolher "No necesita" nos campos de contato do projeto terapêutico (campo que não se aplica ao '
    + 'paciente: tira o campo do prazo de 15 dias e dos lembretes). Sem a célula a opção nem aparece e o servidor recusa (403).',
  'patient_therapeutic_project:incomplete_alert':
    'Receber no sino o aviso do 12º dia de que um paciente está com contatos do projeto terapêutico ainda marcados '
    + '"Todavía no hay registro" (cadastro incompleto).',
  'catalog_therapeutic_objectives:read':
    'Ver o catálogo de OBJETIVOS ESPECÍFICOS do projeto terapêutico (lista global, sem dado de paciente).',
  // `catalog_therapeutic_objectives:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`,
  // fase 1, F8/F9): órfã — coberta por `catalog_therapeutic_objectives:create`/`update` explícitos.
  'catalog_therapeutic_activities:read':
    'Ver o catálogo de ROTINA E ATIVIDADES do projeto terapêutico (lista global, sem dado de paciente).',
  // `catalog_therapeutic_activities:write` REMOVIDA (change `catalogo-de-permissoes-derivado-do-codigo`,
  // fase 1, F8/F9): órfã — coberta por `catalog_therapeutic_activities:create`/`update` explícitos.
  'catalog_service_exit_reasons:read':
    'Ver o catálogo de MOTIVOS DE SAÍDA do serviço (lista global de categorias genéricas, sem dado de paciente).',
  'catalog_service_shift_templates:read':
    'Ver o catálogo de GUARDIAS PREDEFINIDAS (modelos globais de turnos, sem dado de paciente).',

  // ── spec 018, PR-8b (ADR-2, SUP-30): split `<recurso>:write` → `<recurso>:create` +
  // `<recurso>:update` para os 19 recursos com `write` LITERAL na rota (20 − permission_management)
  // mais os 4 recursos cuja rota declara a célula por VARIÁVEL (projeto terapêutico e os 3
  // catálogos) — 23 no total. `permission_management` NÃO splita (fica `write`, contracts/
  // permissions-split.md linha 11). Nesta rodada (A1) as ROTAS continuam pedindo `write` — as
  // células novas só entram no catálogo (via `cellsForaDeRota`, já que nenhuma rota as declara
  // ainda) e ficam disponíveis para o painel conceder; a rota passa a exigi-las no round 8b.4.
  'patient:create': 'Criar pacientes e vínculos administrativos (papéis do chat, convênios do catálogo).',
  'patient:update': 'Editar status e vínculos administrativos do paciente (papéis do chat, convênios, status do funil).',
  'patient_address:create': 'Cadastrar um endereço novo do paciente.',
  'patient_address:update': 'Editar um endereço existente do paciente.',
  // Spec 044 (migration 501): remoção definitiva de uma Localización — só sem vaga nem serviço apontando.
  'patient_address:delete': 'Remover um endereço (Localización) do paciente, em definitivo. Só funciona quando nenhuma vaga nem serviço contratado aponta para ele.',
  'patient_chat:create': 'Vincular um novo grupo de WhatsApp do caso ao paciente.',
  'patient_chat:update': 'Trocar os IDs dos grupos de WhatsApp já vinculados ao caso.',
  'patient_chat:join': 'Participar do grupo de chat de prestadores dos pacientes (lê e escreve no grupo).',
  'patient_conversation:read':
    'Ver o chat INTERNO da equipe SOBRE o paciente: histórico de mensagens, autores e timestamps. '
    + 'O paciente NÃO participa nem vê essa conversa. Dado de saúde — base legal própria (Ley 25.326 art. 2).',
  'patient_conversation:create':
    'Postar mensagem (de topo ou resposta) no chat interno da equipe sobre o paciente (não é conversa COM o paciente).',
  'patient_conversation:update':
    'Editar a própria mensagem já enviada no chat interno da equipe sobre o paciente (retração, correção).',
  'patient_conversation:delete':
    'Apagar a própria mensagem do chat interno da equipe sobre o paciente (soft delete; nunca cascateia para a thread).',
  'patient_document:read':
    'Ver a lista de documentos do paciente (aba Documentos) e abrir cada arquivo, inclusive os que entraram pelo chat '
    + 'mesmo sem acesso à conversa. Dado de saúde (Ley 25.326 art. 2 e 8); toda abertura deixa trilha.',
  'patient_document:create':
    'Subir um documento do paciente pela aba Documentos, com nome livre. Anexar no chat não exige esta célula.',
  'patient_document:update':
    'Renomear um documento do paciente na lista da aba Documentos (só o nome na lista; o arquivo não muda).',
  'patient_document:delete':
    'Excluir um documento do paciente da aba Documentos. DEFINITIVO: some a linha e o arquivo; no chat a mensagem passa a mostrar documento eliminado.',
  'patient_admission:read':
    'Ver a aba Admissão do paciente: reuniões de admissão (marcadas pelo painel e pelo site), responsável, horário e os '
    + 'selos de Confirmação, Lembrete, Importação e Documento. Só estados e datas — sem texto clínico nem telefone.',
  'patient_admission:create':
    'Marcar a reunião de admissão pelo painel e listar os responsáveis disponíveis do país. Marcar cria evento no '
    + 'Google Calendar com Meet e dispara o WhatsApp de confirmação à família.',
  'patient_admission:update':
    'Cancelar a reunião de admissão pelo painel: apaga o evento no Google Calendar (a família é avisada pelo Google).',
  'patient_admission:resend_message':
    'Reenviar o WhatsApp da reunião de admissão que FALHOU (confirmação ou lembrete). Cada reenvio manda uma mensagem '
    + 'à família; teto de 2 reenvios por mensagem. Quais perfis recebem esta célula é decisão do Diego.',
  'patient_admission:release_paid_rehearsal':
    'Liberar o ENSAIO PAGO de uma reunião de admissão de paciente de TESTE, por 48 h: só então a reunião usa Meet, Tactiq, '
    + 'Vertex e WhatsApp reais (custa dinheiro e manda mensagem de verdade); a transcrição vai a um bucket separado que '
    + 'expira. Não existe para paciente real. Fica na trilha quem liberou e quando. Só o Acesso Master.',
  'patient_admission:retry_summary':
    'Autorizar uma NOVA rodada do resumo da reunião de admissão depois que as 3 tentativas pagas se esgotaram: cada rodada '
    + 'custa até 3 chamadas ao Vertex. Teto de 2 autorizações por reunião; fica na trilha quem autorizou e quando. '
    + 'Acesso Master e Admisión y Supervisión.',
  'enquadre_event:read':
    'Ver a aba Enquadre da vaga: os eventos de enquadre (data, entrevistadora, código ENC, estado), quem foi convocado e em que '
    + 'coluna está. Só nomes, estados e datas — sem texto clínico, telefone ou e-mail.',
  'enquadre_event:create':
    'Criar o evento de enquadre da vaga: escolher entrevistadora, horário e convocados. Cria o evento no Google Calendar com '
    + 'Meet e o Google MANDA o convite por e-mail a cada convocado. Também lista as entrevistadoras e os horários livres.',
  'enquadre_event:update':
    'Acrescentar ou tirar convocado e cancelar o evento de enquadre: altera a lista de convidados no Google Calendar (o Google '
    + 'avisa os convidados) e, ao cancelar, apaga o evento e deixa uma anotação automática no card de cada convocado.',
  'enquadre_result:update':
    'Marcar o resultado de cada convocado do evento (Selecionado, Equipe de resposta rápida, Rechazado ou de volta a '
    + 'Convocados) e encerrar o evento. Marcar MOVE o estágio da candidatura na vaga, o mesmo do Recrutamento; encerrar carimba '
    + 'cada convocado e anota quem não foi marcado.',
  'enquadre_summary:read':
    'Ver o selo do resumo do evento de enquadre e baixar o resumo (PDF) gerado a partir da transcrição da call. Sem esta célula '
    + 'a linha do evento não mostra o selo do resumo nem o botão de baixar, e o download responde 403. '
    + 'Só o Acesso Master por enquanto.',
  'interview_host:read':
    'Ver a tela Entrevistadores: quem atende enquadre e admissão, em que países, quais fluxos e se já vinculou o Tactiq. '
    + 'Mostra nome e e-mail do usuário. Só o Acesso Master por enquanto.',
  'interview_host:update':
    'Agregar, editar e quitar entrevistadores de enquadre e admissão (escolhidos entre os usuários staff ativos). Mexe em '
    + 'quem aparece na lista de entrevistadora do enquadre e da admissão na próxima abertura. Só o Acesso Master por enquanto.',
  'own_tactiq_link:read':
    'Ver o estado do PRÓPRIO vínculo com o Tactiq (vinculado, caído, conta errada ou sem vínculo) e a data da última '
    + 'verificação. Nunca devolve o token. Quem não está vinculado não pode ser responsável de agenda de admissão.',
  'own_tactiq_link:create':
    'Vincular a PRÓPRIA conta do Tactiq (OAuth no navegador). O token fica cifrado e só o teste diário o usa; nunca '
    + 'vincula a conta de outro usuário. Quais perfis recebem esta célula é decisão do Diego.',
  'area_membership:read':
    'Ver a lista de pessoas da aba "Vínculos de área" e os vínculos de ÁREA vivos de cada uma (cuidado·família, '
    + 'aprendizado·aluno/professor/gestor): qual área e qual papel. Mostra NOME e E-MAIL de staff, prestadores e contas só de login '
    + '(estas vêm do Firebase) e aceita busca por nome, e-mail ou telefone e por e-mail exato. Não devolve telefone, documento '
    + 'nem dado clínico.',
  'area_membership:write':
    'Conceder e revogar o vínculo de ÁREA de uma pessoa. Conceder abre o acesso à área na próxima renovação do token; revogar encerra '
    + 'as sessões dela já (motivo obrigatório). Quais perfis recebem esta célula é decisão da operação, nunca de migration.',
  'worker_device:revoke':
    'Marcar o celular da cuidadora como perdido: o aparelho ativo é revogado, as sessões dela caem e o app recebe a ordem de '
    + 'apagar os dados do aparelho (sem aviso na tela). Não desativa a conta. Registra quem pediu e quando. Quais perfis recebem '
    + 'esta célula é decisão dos C-levels, nunca de migration.',
  'staff_directory:read':
    'Buscar staff ativo por nome ou e-mail para o autocomplete de menção do chat interno do paciente. '
    + 'Devolve apenas UID e nome de exibição — nunca e-mail, telefone ou papel (D-06).',
  'own_notifications:read':
    'Ver as PRÓPRIAS notificações do sino (menção/resposta no chat interno de paciente) e a contagem '
    + 'de não lidas. Nasce concedida a TODO staff ativo (D-07) — nunca vê notificação de outro uid.',
  'own_notifications:update':
    'Marcar a(s) PRÓPRIA(s) notificação(ões) do sino como lida(s). Nasce concedida a TODO staff ativo '
    + '(D-07) — nunca marca notificação de outro uid (isolamento entre destinatários, D-24).',
  'own_presence:update':
    'Marcar a PRÓPRIA presença como ativa (heartbeat do painel admin, a cada ~60s). Nasce '
    + 'concedida a TODO staff ativo (mesma regra de own_notifications, D-07) — nunca grava '
    + '`last_seen_at` de outro uid.',
  'patient_identity:create':
    'Cadastrar a identidade do paciente (nome, documento, nascimento, sexo, telefone, e-mail de '
    + 'contato) e subir a primeira foto/consentimento de imagem.',
  'patient_identity:update':
    'Editar a identidade do paciente já cadastrada; trocar/apagar a foto e revogar consentimento '
    + 'de imagem (spec 018, PR-4).',
  'patient_clinical:create': 'Registrar um diagnóstico (CID-11) novo do paciente.',
  'patient_clinical:update': 'Editar o quadro clínico do paciente, inclusive dar baixa em diagnósticos.',
  'patient_care_team:create': 'Adicionar um profissional novo à equipe tratante do paciente.',
  'patient_care_team:update': 'Editar ou dar baixa em profissional já cadastrado na equipe tratante.',
  'patient_family:create': 'Cadastrar um familiar, responsável ou contato externo novo do paciente.',
  'patient_family:update': 'Editar ou dar baixa em familiar, responsável ou contato externo já cadastrado; trocar a marca de emergência.',
  'patient_coverage:create': 'Cadastrar a cobertura do paciente ou um contato de emergência da cobertura novo.',
  'patient_coverage:update': 'Editar a cobertura do paciente ou dar baixa em contato de emergência da cobertura já cadastrado.',
  'patient_services:create': 'Contratar um serviço novo para o paciente.',
  // ── Spec 058 (Parte A): cadastro de obra social por cartões ──
  'catalog_insurance_providers:read':
    'Ver o cadastro das OBRAS SOCIAIS (Dados gerais): nome, razão social, CUIT/CNPJ, endereço, chat de gestão e o tipo do pagador '
    + '(obra social, prepaga ou particular).',
  'catalog_insurance_providers:create': 'Cadastrar uma obra social nova no catálogo (vale para o select de todos os pacientes).',
  'catalog_insurance_providers:update':
    'Editar os Dados gerais de uma obra social, classificar ou reclassificar o tipo do pagador e aposentar a obra social.',
  'insurance_provider_contacts:read':
    'Ver as PESSOAS DE CONTATO da obra social (cartão Empregados): telefone, e-mail e número do documento — dado pessoal de terceiro. '
    + 'Sem esta célula o contato aparece sem esses campos.',
  'insurance_provider_contacts:create': 'Cadastrar uma pessoa de contato nova numa obra social.',
  'insurance_provider_contacts:update': 'Editar ou aposentar uma pessoa de contato já cadastrada numa obra social.',
  'insurance_contracts:read':
    'Ver os CONTRATOS de uma obra social (nome, país, abrangência) e a vigência dos termos. O valor-hora só sai com `patient_contract_value:read`; '
    + 'o imposto em % é visível a quem lê o contrato. Também alimenta a escolha do contrato no serviço contratado.',
  'insurance_contracts:create': 'Cadastrar um contrato novo numa obra social. Exige também `patient_contract_value:create` (a rota grava o 1º valor-hora e imposto).',
  'insurance_contracts:update': 'Renomear um contrato ou editar a abrangência dele (país e obra social não mudam).',
  'patient_contract_value:create':
    'Registrar o VALOR-HORA e o imposto de um contrato da obra social: contrato novo com o 1º termo, termo novo, reajuste ou correção de termo.',
  'insurance_provider_patients:read':
    'Ver quais PACIENTES têm vínculo vigente com uma obra social (nº do caso, serviço contratado e contrato). Lista identificadora: '
    + 'revela quem tem cobertura naquela obra social.',
  'patient_services:update':
    'Editar serviço contratado já existente, ativar recrutamento e associar/editar prestadores do serviço.',
  'patient_therapeutic_project:create':
    'Criar uma nova versão MAJOR do projeto terapêutico ("Novo"). Exige também `patient_clinical:create`.',
  'patient_therapeutic_project:update':
    'Anular uma versão do projeto terapêutico. "Editar" (versão MINOR) NÃO usa esta célula: entra pela rota de criação e exige `patient_therapeutic_project:create` + `patient_clinical:update`.',
  'catalog_therapeutic_objectives:create': 'Adicionar objetivo específico novo ao catálogo (backoffice).',
  'catalog_therapeutic_objectives:update': 'Renomear e desativar objetivo específico do catálogo (backoffice).',
  'catalog_therapeutic_activities:create': 'Adicionar atividade nova ao catálogo (backoffice).',
  'catalog_therapeutic_activities:update': 'Renomear e desativar atividade do catálogo (backoffice).',
  'catalog_service_exit_reasons:create': 'Adicionar motivo de saída novo ao catálogo (backoffice).',
  'catalog_service_exit_reasons:update': 'Renomear e desativar motivo de saída do catálogo (backoffice).',
  'catalog_service_shift_templates:create': 'Adicionar guardia predefinida ao catálogo (backoffice).',
  'catalog_service_shift_templates:update': 'Renomear, trocar os turnos e desativar guardia predefinida (backoffice).',
  'user_management:create': 'Criar conta nova de staff.',
  'user_management:update': 'Resetar a senha de uma conta de staff existente.',
  'vacancy:create': 'Criar vaga nova, gerar link social e conteúdo por IA no momento da criação.',
  'vacancy:update':
    'Editar vaga existente: resolver revisão de endereço, gerar/editar conteúdo por IA e links de reunião.',
  'funnel:create': 'Registrar nota de contato com prestador no funil.',
  'funnel:update': 'Mover/editar etapa do funil, resultado de encuadre e bloqueio de candidatura.',
  'talentum:create': 'Gerar descrição/conteúdo novo do Talentum para a vaga.',
  'talentum:update': 'Publicar, despublicar, editar descrição ou sincronizar vagas/prestadores com o Talentum.',
  'prescreening:create': 'Criar a configuração de pré-seleção de uma vaga.',
  'prescreening:update': 'Editar a configuração de pré-seleção de uma vaga já existente.',
  'prescreening_answers:read':
    'Ver, no card do Kanban, o que a prestadora respondeu em cada pergunta da pré-seleção e a conclusão da IA. Sem esta célula '
    + 'o botão "Ver respuestas" não aparece. Cada abertura fica registrada na trilha de leitura.',
  'interview:create': 'Criar um horário de entrevista novo para a vaga.',
  'interview:update': 'Reservar um horário de entrevista já criado.',
  'messaging:create': 'Criar template, rascunho de mensagem ou validar rascunho novo.',
  'messaging:update':
    'Editar/enviar template ou rascunho de mensagem já existente, configurar mensageria por etapa e '
    + 'o convite à apresentação.',
  // `recruitment:create`/`recruitment:update` REMOVIDAS junto com o dashboard de recrutamento
  // (`POST /admin/recruitment/calculate-reemplazos` e as 5 rotas `recruitment:read` saíram): SEM consumidor
  // no backend, e o recurso `recruitment` saiu de `SPLIT_RESOURCES`. Mesmo caminho de `api_docs:read`
  // (commit 8991d6708): só código, sem migration — o sync do boot marca `deprecated_at`, nunca apaga linha
  // nem mexe em `iam.group_permissions`.
  'worker:update': 'Editar status, ocupação, área de serviço, perfil e tags de um prestador já cadastrado.',
  'worker_document:create': 'Subir um documento novo do prestador (ou o link de ingestão a partir de URL).',
  'worker_document:update': 'Editar o prazo de validade de um documento já cadastrado do prestador.',

  // ── Spec `anacare-conferencia-de-horas`, fase 1 (D344/D345) — duas células distintas, NASCEM
  //    sem grupo (fora de qualquer grupo padrão), descrição no mesmo commit que as cria.
  'anacare_hours:read':
    'Ver a conferência de horas do Ana Care: turnos, horas, origem do check-in e status de '
    + 'validação — SEM nome de paciente/prestador (esses seguem sob patient_identity:read/'
    + 'worker_contact:read) e sem o texto da nota de contestação (sob patient_clinical:read).',
  'anacare_hours:validate':
    'Validar um turno, validar em lote e contestar (com motivo e nota opcional) na conferência '
    + 'de horas do Ana Care. Exige também anacare_hours:read para ver o que está validando.',
  'anacare_hours:export':
    'Exportar em planilha (xlsx, abas Sintético e Analítico) as horas de um paciente num período, '
    + 'para o financeiro. Exige também anacare_hours:read; o NOME do paciente no arquivo segue sob '
    + 'patient_identity:read e o do prestador sob worker_contact:read (sem elas, sai "Sin vínculo · ID").',

  // ── Cadeia Fase 10 (DX-10.1) — quadro C (Servicio Contratado): recurso novo, ação de domínio.
  'patient_service_team:update':
    'Rejeitar e reverter a rejeição de um prestador no quadro de ENCUADRE de um serviço '
    + 'contratado (sempre com motivo de lista fechada). Não aloca nem desaloca, não move a '
    + 'candidatura na vaga e não adiciona prestador.',

  // ── Fase 11 (DX-11.1) — montar o itinerário do paciente: faixas semanais, alocação/desalocação
  //    de prestador em Selecionado (C), e a marca de montado.
  'patient_itinerary:update':
    'Montar o itinerário do paciente: criar, editar e encerrar faixas semanais de um serviço '
    + 'contratado, alocar e encerrar a alocação de um prestador que está em Selecionado (C) '
    + 'daquele serviço, e marcar o itinerário como montado. Não move o paciente de coluna nem '
    + 'rejeita prestador. Também ver e responder os pedidos de mudança ou cancelamento de turno '
    + 'feitos pela cuidadora.',

  // ── Spec 024 (D1/D401, 21/09) — o catálogo de Etiquetas é DADO diferente do perfil do
  //    prestador: `tag:*` sai de `worker:*`. Atribuir/remover etiqueta DE UM prestador
  //    continua em `worker:update` — ali o dado é o prestador, não o catálogo. `worker:create`
  //    REMOVIDO daqui (era só "criar uma tag" — texto acima, linha do `worker:update`): órfão,
  //    coberto por `tag:create`. `worker` também SAIU de `SPLIT_RESOURCES` (nunca teve rota de
  //    criação própria — quem criava era a tag).
  'tag:read': 'Ver o catálogo de ETIQUETAS de prestador (lista global de etiquetas, não o prestador em si).',
  'tag:create': 'Criar uma etiqueta nova no catálogo de etiquetas de prestador.',
  'tag:update':
    'Editar uma etiqueta já existente no catálogo (nome/cor). Atribuir/remover uma etiqueta DE UM '
    + 'prestador continua sob `worker:update` — é dado do prestador, não do catálogo.',
  'tag:delete': 'Excluir uma etiqueta do catálogo de etiquetas de prestador.',

  // ── Spec 024 (D2/D401, 21/09) — Postulações bloqueadas é LOG administrativo, dado diferente
  //    do funil de recrutamento: célula própria, fora de `recruitment:*`.
  'recruitment_blocked:read':
    'Ver o log de POSTULAÇÕES BLOQUEADAS: tentativas de um prestador se postular a uma vaga e '
    + 'serem bloqueadas antes de completar a aplicação (cadastro incompleto, prestador '
    + 'desativado ou não encontrado). Tela só leitura — sem ação.',

  // ── Spec 029 (prompts de IA editáveis) — as 2 células que `adminAiPromptRoutes` cobra.
  //    `ai_prompt:restore` (migration 488) NÃO entra: nenhuma rota a cobra ainda (Fase 5).
  'ai_prompt:read': 'Ler o conteúdo e o histórico dos prompts de IA da plataforma, e comparar versões.',
  'ai_prompt:update': 'Salvar e desfazer a última alteração de um prompt de IA.',

  // ── Spec 078 (M3b-1) — as 2 células que `adminPedidosIaRoutes` cobra. Grupo "Decisores de pedidos IA" é da operação (a migration 552 não concede).
  'pedidos_ia:read': 'Ver os pedidos do Sol e dos gestores.',
  'pedidos_ia:decidir': 'Aceitar, negar ou redirecionar um pedido.',
  // ── Spec 082 — Acesso Master only: painel de custos da plataforma (só valores de faturamento, sem dado de pessoa).
  'platform_costs:read': 'Ver el panel de costos de la plataforma (facturación de GCP por servicio, recurso, sector y llamador de IA).',
  // ── Spec 081 (T064, D602a) — Acesso Master only: contagens de atividade do funil POR RECRUTADORA e semana.
  'recruitment_activity_per_person:read':
    'Ver a atividade do funil de recrutamento POR RECRUTADORA e por semana (movimentos de etapa, trocas de status e edições de perfil — só contagens, sem nome de prestador).',
  // ── Spec 080 — chat with the assistants in the app. Acesso Master only (phase A).
  // ── Spec 086 — Acesso Master only: conversar com a Luz real no papel da prestadora sintética (modo prueba, nada sai a WhatsApp).
  'luz_prueba:chat': 'Luz (prueba): conversar como la prestadora sintética',
  // ── Emenda 077 §5.4 — recebe o alerta de presença (turno sem saída 4 h depois do fim; entrada recusada sem entrada aceita). Só este aviso; NÃO é patient_itinerary:update.
  'presence_alert:receive': 'Recibir el aviso a coordinación cuando un turno queda sin salida registrada o con la entrada rechazada y sin entrada aceptada (solo ids y horarios, sin datos de persona).',
  // ── Change reporte-diario-pendente-om-cifra (D840) — recebe o aviso do informe da guarda sem envio 4 h depois da saída. Só este aviso; nenhum grupo a recebe até a operação conceder.
  'daily_report_pending:receive': 'Recibir el aviso a coordinación cuando el informe de una guardia sigue sin enviarse 4 horas después de la salida del prestador (solo ids y horarios, sin datos de persona).',
  // ── Emenda 077 §6 — ver a fila de revisão de presença (nome do prestador e nº do caso) e decidir as exceções de lugar (aprobar/rechazar com código de resolução).
  'presence_exception:review': 'Revisar la fila de presencia: ver prestador y caso de cada turno y aprobar o rechazar las excepciones de lugar con un código de resolución.',
  // ── Spec 126 F5 — lançar um ajuste de hora (entrada/saída esquecida, tempo extra) sobre um turno; só lança, nunca aprova.
  'presence_time:request': 'Cargar un ajuste de horario sobre un turno (entrada o salida olvidada, tiempo extra); no permite aprobarlo.',
  // ── Spec 126 F5 — ver os ajustes pendentes (com o texto curto) e aprovar ou rechazar; só decide, nunca lança. Quem decide é OUTRA pessoa que quem lançou.
  'presence_time:decide': 'Ver los ajustes de horario pendientes y aprobarlos o rechazarlos (una persona distinta de quien los cargó); no permite cargarlos.',
  // ── Spec 126 F8 — fechar o período da folha (congela a foto das horas); só fecha, nunca reabre. Recusado com pendências (a tela lista quais).
  'payroll_period:close': 'Cerrar el período de la planilla de horas (congela la foto del mes); no permite reabrirlo. Se rechaza si quedan pendientes.',
  // ── Spec 126 F8 — pedir e aprovar a reabertura do período em duas etapas; quem aprova é OUTRA pessoa que quem pediu. Só reabre, nunca fecha.
  'payroll_period:reopen': 'Pedir y aprobar la reapertura de un período cerrado (dos personas distintas); no permite cerrarlo.',
  'assistant_maria:chat': 'Conversar con la asistente de gestión de reclutamiento',
  'assistant_lucero:chat': 'Conversar con Lucero (gestora clínica, solo estados y conteos)',
  'assistant_candela:chat': 'Conversar con Candela (gestora de coordinación)',
  'assistant_scoreboard:read': 'Ver el placar de los agentes (reportes por operador)',
  'assistant_escalation:register': 'Registrar el reporte de un asistente en el placar',
  'knowledge_public:read': 'Leer la gaveta de conocimiento pública',
  'knowledge_recruitment:read': 'Leer la gaveta de conocimiento de reclutamiento',
  'knowledge_clinical:read': 'Leer la gaveta de conocimiento clínico (solo estados y conteos)',
  'knowledge_financial:read': 'Leer la gaveta de conocimiento financiera',
  'knowledge_management:read': 'Leer la gaveta de conocimiento de gestión',
  'knowledge_coordination:read': 'Leer la gaveta de conocimiento de coordinación',
  'knowledge_technical:read': 'Leer la gaveta de conocimiento técnico',
  'knowledge_product_meetings:read': 'Leer la gaveta de conocimiento de reuniones de producto',
  // ── Spec 051 (F1 / PR-A): trocar o status do paciente por FORA do fluxo normal de transições.
  //    Uma célula por DESTINO HUMANO (on_hold, suspended, alta, discharged). Consumidor: a função pura
  //    `decidirTrocaForaDoFluxo` (`case/domain/trocaForaDoFluxo.ts`), via `avaliarTroca` no escritor.
  //    Nenhuma entra em grupo por padrão; o Acesso Master as recebe pelo sync do catálogo.
  //    estado-automatico-do-paciente F5: `move_to_{searching,active,replacement}` deixaram de ser declaradas — esses três estados só
  //    saem do fluxo automático; o sync do boot marca `deprecated_at` nas linhas antigas de `iam.permissions`.
  'patient_status:move_to_on_hold':
    'Trocar o paciente para EN ESPERA por FORA do fluxo normal de transições, a partir de qualquer '
    + 'estado clínico. Continua exigindo o motivo da espera. Não vem em nenhum grupo por padrão.',
  'patient_status:move_to_suspended':
    'Trocar o paciente para SUSPENSO (internação, viagem) por FORA do fluxo normal de transições, '
    + 'a partir de qualquer estado clínico. Não vem em nenhum grupo por padrão.',
  'patient_status:move_to_alta':
    'Trocar o paciente para ALTA por FORA do fluxo normal de transições, a partir de qualquer '
    + 'estado clínico. Não vem em nenhum grupo por padrão.',
  'patient_status:move_to_discharged':
    'Trocar o paciente para BAJA (desligado) por FORA do fluxo normal de transições, a partir de '
    + 'qualquer estado clínico. Não vem em nenhum grupo por padrão.',

  // ── Spec 078 (M2, decisões do lote 0) — a Luz como AGENTE no ABAC. As 2 células nascem com o consumidor (a porta MCP do agente,
  //    `mcp/domain/AgentCapabilityCells.ts` + `AgentCellGuard`), sem rota REST. Nascem com 0 grupos: a operação as concede ao
  //    espelho da Luz em /admin/access antes de ligar a identidade do agente.
  'worker_application:create':
    'Postular um prestador a uma vaga em nome dele, com a mesma elegibilidade do app; devolve o link do pré-screening '
    + 'só quando aprovado. Não move etapa nem rejeita.',
  'handover:create':
    'Avisar a equipe no Periskope (grupo, ticket e nota interna) que um prestador precisa de atendimento humano. '
    + 'Não envia mensagem ao prestador.',

  // ── Spec 124 — célula da ferramenta `db_query_readonly` do conector claude.ai (BI), sem rota REST; checada por chamada no guard da porta MCP.
  'mcp_db_query:read': 'Consultar o banco em SQL de leitura pelo conector claude.ai (BI)',
};

/**
 * Recursos cujo `<recurso>:write` é SPLITADO em `<recurso>:create` + `<recurso>:update`
 * (spec 018, PR-8b, ADR-2/SUP-30). `permission_management` fica de fora de propósito —
 * é a ÚNICA rota que continua sob `write` (contracts/permissions-split.md linha 11).
 *
 * (`recruitment` SAIU em out/2026, com o dashboard de recrutamento — sem rota nem célula `create`/`update`.)
 * Os 17 primeiros são os recursos com `perm.require('<recurso>', 'write', …)` LITERAL
 * (`git grep -n "perm\.require([^)]*'write'" -- worker-functions/src | grep -v test` menos
 * `permission_management`, 93 hits medidos em 15/09 (excluindo por CAMINHO `__tests__`, não por
 * substring da linha — correção do coordenador: o filtro por substring "test" cortava
 * `/workers/:id/test-flag` e `/patients/:id/test-flag`, ambos `update`) contra a 108 rotas do
 * mapa nominal —
 * loops/middleware expandem). Os 4 últimos declaram a célula por VARIÁVEL (o mapa nominal,
 * `pr8b-mapa-rotas.tsv`, linhas 36-43) e por isso o grep literal não os alcança.
 *
 * `worker` SAIU deste set em 21/09 (spec 024, D401): nunca teve rota `perm.require('worker',
 * 'create', …)` própria — quem usava `worker:create` era a tag (`POST /worker-tags`, texto
 * "Criar uma tag de prestador nova"), migrada pra célula própria `tag:create`. `worker` mantém
 * `:update` (perfil/status/tags do prestador) fora do split — não é mais recurso com par
 * create+update, então `expandWriteCells('worker:write', …)` não expande mais.
 */
export const SPLIT_RESOURCES: ReadonlySet<string> = new Set([
  'patient',
  'patient_address',
  'patient_chat',
  'patient_identity',
  'patient_clinical',
  'patient_care_team',
  'patient_family',
  'patient_coverage',
  'patient_services',
  'user_management',
  'vacancy',
  'funnel',
  'talentum',
  'prescreening',
  'interview',
  'messaging',
  'worker_document',
  'patient_therapeutic_project',
  'catalog_therapeutic_objectives',
  'catalog_therapeutic_activities',
  'catalog_service_exit_reasons',
  'catalog_service_shift_templates',
]);

export function isSplitResource(resource: string): boolean {
  return SPLIT_RESOURCES.has(resource);
}

/**
 * Expande `<recurso>:write` de um recurso SPLITADO em `<recurso>:create` +
 * `<recurso>:update`; qualquer outra chave (inclusive `permission_management:write`
 * e qualquer `:write` de recurso não splitado) passa intacta. Dedup por `Set` — não
 * ordena (quem chama decide se ordena; `normalizeSnapshot` já ordena por conta própria).
 *
 * Ponto ÚNICO da expansão (fix-once): usado na gravação de grupo
 * (`SetGroupPermissionsUseCase`, durante a janela de transição, SUP-31), na leitura do
 * contrato de authz (`GetMyAuthzUseCase` — o painel nunca vê `write` de recurso
 * splitado) e no export/import de configuração IAM (`iamConfig/snapshot.ts` —
 * `normalizeSnapshot` roda dos dois lados: export de um banco já migrado nunca mostra
 * `write` residual, e import de um arquivo ANTIGO com `write` expande antes do diff).
 */
export function expandWriteCells(cellKeys: readonly string[]): string[] {
  const out = new Set<string>();
  for (const key of cellKeys) {
    const parsed = parseCellKey(key);
    if (parsed && parsed.action === 'write' && isSplitResource(parsed.resource)) {
      out.add(cellKey(parsed.resource, 'create'));
      out.add(cellKey(parsed.resource, 'update'));
      continue;
    }
    out.add(key);
  }
  return [...out];
}

/** Célula do catálogo — o que `iam.permissions` guarda de uma linha. */
export interface PermissionCell {
  resource: string;
  action: string;
  category: string;
  description?: string | null;
  /** Serviço dono da declaração (D115 §7: catálogo distribuído). */
  ownerService: string;
  /** Preenchido quando a célula sumiu do código — nunca apagamos linha. */
  deprecatedAt?: Date | null;
  /**
   * Spec 078 (decisão do Gabriel, 30/10): célula que só pode existir no grupo Acesso Master.
   * Derivado de `SOMENTE_ACESSO_MASTER_CELLS` (a lista é do código, não do banco) — o painel
   * esconde a célula dos demais grupos e o `SetGroupPermissionsUseCase` recusa a concessão.
   */
  somenteAcessoMaster?: boolean;
}

/** `recurso` e `ação` aceitos: minúsculas, dígitos e `_` (o formato do seed 206). */
const SEGMENT = /^[a-z][a-z0-9_]*$/;

export function isValidResource(value: string): boolean {
  return SEGMENT.test(value);
}

export function isValidAction(value: string): boolean {
  return SEGMENT.test(value);
}

/** Chave canônica da célula, o formato que `iam.effective_permissions` devolve. */
export function cellKey(resource: string, action: string): string {
  return `${resource}:${action}`;
}

/** Inverso de `cellKey`. Chave malformada → `null` (nunca lança na borda). */
export function parseCellKey(key: string): { resource: string; action: string } | null {
  const parts = key.split(':');
  if (parts.length !== 2) return null;
  const [resource, action] = parts;
  if (!isValidResource(resource) || !isValidAction(action)) return null;
  return { resource, action };
}

export function isValidCellKey(key: string): boolean {
  return parseCellKey(key) !== null;
}

/**
 * Prefixo canônico das células "sobre o PRÓPRIO usuário" (`own_*` — heartbeat de presença,
 * marcar a própria notificação como lida), nunca acesso a dado de terceiro. Espelha, LITERAL,
 * o filtro SQL `p.resource LIKE 'own\_%' ESCAPE '\'` das migrations 464/466/467/468/469/470
 * (spec 022) — aplica-se ao RESOURCE (antes do `:`), nunca à chave inteira.
 *
 * ⚠️ É `own_` COM underscore, não `own`: `ownership:read` e `owner:update` NÃO são células
 * `own_*` — só compartilham o prefixo textual "own", sem o boundary que o `_` marca no SQL
 * (`ESCAPE '\'` força o `_` literal, não o wildcard de 1 caractere do LIKE).
 * `ownCellsAutoGrantRuleDerivadaDoCatalogo.test.ts` prova que este literal não diverge do SQL.
 */
export const OWN_CELL_RESOURCE_PREFIX = 'own_';

/**
 * Célula `own_*` (ver `OWN_CELL_RESOURCE_PREFIX`) — migration 470 a tornou não-removível por
 * `iam.set_group_permissions` (REPLACE TOTAL protege a família). `planIamConfigImport` usa
 * este predicado para ignorá-las NA COMPARAÇÃO (não no export/hash): um diff que aponta o que
 * o aplicador nunca escreve faria o plano nunca convergir.
 */
export function isOwnCell(key: string): boolean {
  // `split(':', 1)[0]` sem ternário/branch: com ou sem ':' na string, o índice 0 sempre existe
  // (é o próprio `key` inteiro quando não há ':'), então não há ramo para cobrir.
  return key.split(':', 1)[0].startsWith(OWN_CELL_RESOURCE_PREFIX);
}

/**
 * Id FIXO do grupo Acesso Master (seed 206) — o mesmo UUID que `iam.is_master_member` e
 * `iam._require_master_membership` (mig 456/458) usam para identificá-lo. Nunca por nome.
 */
export const ACESSO_MASTER_GROUP_ID = 'a0000000-0000-0000-0000-000000000001';

/** Spec 080 — chat with the assistants (Master-only, phase A). Order from contract §5. */
export const ASSISTANT_CHAT_CELLS: readonly string[] = [
  'assistant_maria:chat',
  'assistant_lucero:chat',
  'assistant_candela:chat',
];

/**
 * Spec 086 — Luz (prueba): a pessoa logada conversa com a Luz REAL no papel da prestadora sintética. Célula própria e FORA de
 * `ASSISTANT_CHAT_CELLS` de propósito: a aba não é "assistente" do assistants-service (`AssistantReachUseCase` só itera aquele conjunto).
 */
export const LUZ_PRUEBA_CHAT_CELLS: readonly string[] = ['luz_prueba:chat'];

/** Spec 080 — one cell per Sol compartment (never `default`). Order from contract §5. */
export const KNOWLEDGE_CELLS: readonly string[] = [
  'knowledge_public:read',
  'knowledge_recruitment:read',
  'knowledge_clinical:read',
  'knowledge_financial:read',
  'knowledge_management:read',
  'knowledge_coordination:read',
  'knowledge_technical:read',
  'knowledge_product_meetings:read',
];

/**
 * Células que SÓ o Acesso Master pode ter (decisão do Gabriel, 30/10, spec 078). O sync do boot continua
 * concedendo ao Acesso Master; a concessão a qualquer outro grupo é recusada no
 * `SetGroupPermissionsUseCase` (422 `master_only_cell`) e o painel nem as lista.
 * `pedidos_ia:decidir` SAIU daqui em 03/11 (migration 557): decidir é de um grupo decisor só com o Marcel, criado e
 * concedido pela operação; o Acesso Master só LÊ os pedidos (`pedidos_ia:read`).
 */
export const SOMENTE_ACESSO_MASTER_CELLS: ReadonlySet<string> = new Set([
  'pedidos_ia:read',
  'platform_costs:read',
  'recruitment_activity_per_person:read',
  ...ASSISTANT_CHAT_CELLS,
  ...LUZ_PRUEBA_CHAT_CELLS,
  'assistant_scoreboard:read',
  'assistant_escalation:register',
  ...KNOWLEDGE_CELLS,
]);

export function isSomenteAcessoMaster(key: string): boolean {
  return SOMENTE_ACESSO_MASTER_CELLS.has(key);
}

/**
 * Recusa (`master_only_cell`, HTTP 422) a concessão de célula `somenteAcessoMaster` a grupo que
 * não é o Acesso Master. Único ponto da regra — o use case da matriz e o import da configuração
 * IAM chamam ESTA função, nunca reimplementam.
 */
export function assertCellsAllowedForGroup(groupId: string, cellKeys: readonly string[]): void {
  if (groupId === ACESSO_MASTER_GROUP_ID) return;
  const proibidas = cellKeys.filter(isSomenteAcessoMaster);
  if (proibidas.length > 0) {
    throw new PermissionError(
      'master_only_cell',
      `Célula(s) exclusiva(s) do Acesso Master: ${proibidas.join(', ')}`,
    );
  }
}

/**
 * Categoria do recurso. Desconhecido → `UNCATEGORIZED` (a tela mostra que falta
 * decidir), nunca uma categoria "quase certa".
 */
export function categoryFor(resource: string): string {
  return RESOURCE_CATEGORY[resource] ?? UNCATEGORIZED;
}
