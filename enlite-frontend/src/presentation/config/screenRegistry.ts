/**
 * screenRegistry — a árvore Tela → Container → Células, como o time pensa e como o painel de
 * grupos passa a mostrar (D286, 05/09/2026).
 *
 * ── O que É e o que NÃO é ────────────────────────────────────────────────────────────────────
 *  · É um AGRUPAMENTO DE EXIBIÇÃO: diz em qual tela e em qual container cada célula é consumida.
 *    A célula continua sendo por DADO (`patient_family:read`), nunca "da tela" — a mesma célula
 *    aparece em toda tela que a consome e é UMA só (marcar num lugar marca no outro).
 *  · NÃO é fonte de verdade de existência: quem diz que uma célula existe é o catálogo do back
 *    (derivado do código). O teste `screenRegistry.test.ts` mede este arquivo contra a fixture
 *    do catálogo nos dois sentidos — célula daqui que o back não conhece reprova; célula do back
 *    que nenhuma tela lista cai no bloco "Outras células" do painel, nunca some.
 *  · NÃO é enforcement: quem esconde card/aba é `ContainerGate`/`useContainerAccess`, e quem nega
 *    dado é a rota (a resposta já vem projetada). Aqui só se declara o mapa.
 *
 * ── Regras (D286 + adendos) ──────────────────────────────────────────────────────────────────
 *  · Tela sem container (uma lista) recebe as ações direto (`cells` no nível da tela).
 *  · Tela com containers pode TAMBÉM ter ação própria (exportar a lista) — o trio Ver/Editar/
 *    Remover é a base, não o teto: a ação existe se o código a expõe.
 *  · Card placeholder (projeto terapêutico, supervisão, relatórios, enquadre) NÃO entra: célula
 *    sem consumidor é dívida (`lex` P2).
 *  · País é eixo do GRUPO (escopo), não ação — não aparece aqui.
 */

export interface ScreenContainer {
  /** id estável, usado nas chaves de i18n `admin.access.screens.<screen>.containers.<id>`. */
  id: string;
  /** Recurso das células do container (`patient_family` → `patient_family:read|write`). */
  resource: string;
  /** Abas da tela onde o container vive (quando a tela tem abas) — pode ser mais de uma. */
  tabs?: readonly string[];
  /** Células que o container consome — sempre `resource:action`. */
  cells: readonly string[];
}

export interface ScreenDef {
  /** id estável (`patients.detail`), chave de i18n `admin.access.screens.<id>.label`. */
  id: string;
  /** Rota do painel — o teste confere que ela existe em `App.tsx`. */
  route: string;
  /** Ações da própria tela (lista, exportar, sincronizar…). */
  cells?: readonly string[];
  containers?: readonly ScreenContainer[];
  /** Abas da tela, na ordem — uma aba só existe se algum container dela for legível. */
  tabs?: readonly string[];
  /**
   * Como as `cells` da tela abrem o menu e a rota: `'all'` = EXIGE TODAS (o "E"); ausente = basta UMA (o "OU", o de toda
   * tela existente). Só vale para `cells` — containers e abas seguem no OU. Spec 076: a lista global lê duas coisas.
   */
  openWith?: 'all';
}

import { ADMIN_USERS_PATH } from './adminHome';

const c = (id: string, resource: string, actions: readonly string[], ...tabs: readonly string[]): ScreenContainer => ({
  id,
  resource,
  tabs: tabs.length > 0 ? tabs : undefined,
  cells: actions.map((a) => `${resource}:${a}`),
});

export const SCREEN_REGISTRY: readonly ScreenDef[] = [
  {
    id: 'dashboard',
    route: '/admin/dashboard',
    // Abrir a tela é `dashboard:read` (célula da rota de `management`); cada BLOCO da tela tem a sua,
    // e a rota projeta o payload por bloco (`dashboardContainerAccess` no back). Zonas é rota própria.
    cells: ['dashboard:read'],
    containers: [
      c('numbers', 'dashboard_numbers', ['read']),
      c('team', 'dashboard_team', ['read']),
      c('priorities', 'dashboard_priorities', ['read']),
      c('registrations', 'dashboard_registrations', ['read']),
      c('funnel', 'dashboard_funnel', ['read']),
      c('zones', 'dashboard_zones', ['read']),
      c('patients', 'patient', ['read']),
    ],
  },
  {
    id: 'users',
    route: ADMIN_USERS_PATH,
    cells: ['user_management:read', 'user_management:create', 'user_management:update', 'user_management:delete', 'permission_management:write'],
  },

  // ── Pacientes ──────────────────────────────────────────────────────────────────────────────
  {
    id: 'patients.list',
    route: '/admin/patients',
    // `patient:read` é o OPERACIONAL (status, funil, caso); nome e documento na lista vêm da
    // identidade, e as colunas clínicas da clínica — a lista é projetada pelo back (`lex` P1).
    cells: ['patient:read', 'patient:create', 'patient:update', 'patient:delete', 'patient_identity:read', 'patient_clinical:read'],
  },
  { id: 'patients.kanban', route: '/admin/patients/kanban', cells: ['patient:read', 'patient:create', 'patient:update', 'patient_identity:read'] },
  {
    id: 'patients.detail',
    route: '/admin/patients/:id',
    tabs: ['clinicalData', 'supportNetwork', 'documents', 'admission', 'contractedService', 'itinerary', 'dailyReports', 'history'],
    containers: [
      c('identity', 'patient_identity', ['read', 'create', 'update']),
      c('clinical', 'patient_clinical', ['read', 'create', 'update'], 'clinicalData'),
      c('careTeam', 'patient_care_team', ['read', 'create', 'update'], 'clinicalData'),
      // Spec 017: o projeto terapêutico deixa de ser placeholder — container próprio, na aba clínica.
      // `export` entra: o botão de exportar (`TherapeuticProjectDrawer.tsx:188`,
      // `<ActionButton resource="patient_therapeutic_project" action="export">`) passa por
      // `useActionGate` (`ActionButton.tsx:58`) — célula com consumidor e gate reais, só faltava
      // ser declarada.
      // Spec 048: `waive_contact` entra (a opção "No necesita" do formulário passa por `useHasCell` em
      // `TherapeuticProjectContactField.tsx`). `incomplete_alert` NÃO: é o destinatário do aviso do 12º dia
      // (consulta por célula no job), não controla nenhum elemento de tela — fica em "Outras células".
      c('therapeuticProject', 'patient_therapeutic_project', ['read', 'create', 'update', 'export', 'waive_contact'], 'clinicalData'),
      c('family', 'patient_family', ['read', 'create', 'update'], 'supportNetwork'),
      c('chat', 'patient_chat', ['read', 'create', 'update'], 'supportNetwork'),
      c('conversation', 'patient_conversation', ['read', 'create', 'update', 'delete']),
      // Spec 031 (D463): a aba "Documentos" — subir, ver, renomear e excluir. A leitura é desta célula e
      // NÃO da `patient_conversation:read`, mesmo para o anexo vindo do chat (Q11).
      c('documents', 'patient_document', ['read', 'create', 'update', 'delete'], 'documents'),
      // Spec 049 (F7): a aba "Admisión" — container próprio. `write` = agendar/cancelar; `resend_message` = reenviar o WhatsApp
      // que falhou (célula separada: quais perfis a recebem é decisão do Diego, H7). Spec 050 (F3): `release_paid_rehearsal` = liberar
      // o ensaio pago de uma reunião de paciente de teste (custa dinheiro; só o Acesso Master a recebe, migration 509). Spec 050 (F11):
      // `retry_summary` = autorizar +1 rodada do resumo depois de esgotadas as 3 chamadas pagas (Master + Admisión y Supervisión, migration 514).
      c('admission', 'patient_admission', ['read', 'create', 'update', 'resend_message', 'release_paid_rehearsal', 'retry_summary'], 'admission'),
      c('coverage', 'patient_coverage', ['read', 'create', 'update'], 'contractedService'),
      c('address', 'patient_address', ['read', 'create', 'update', 'delete'], 'contractedService'),
      c('services', 'patient_services', ['read', 'create', 'update'], 'contractedService', 'itinerary'),
      // O VALOR-HORA do serviço contratado é dado próprio (era "só admin" por papel; D293): quem
      // tem `patient_services:read` vê o serviço, mas o preço só sai com esta célula.
      c('contractValue', 'patient_contract_value', ['read'], 'contractedService'),
      // cadeia Fase 12 (D442): a ação de alocar; a leitura é `patient_services:read`.
      c('itinerary', 'patient_itinerary', ['update'], 'itinerary'),
      // Spec 092 (T501): a aba "Informes diarios". `daily_report:read` = estrutura (data, prestador, respostas, sinal); o TEXTO é
      // `daily_report_narrative:read` (container próprio na MESMA aba: o servidor redige o campo sem ela).
      c('dailyReports', 'daily_report', ['read'], 'dailyReports'),
      c('dailyReportNarrative', 'daily_report_narrative', ['read'], 'dailyReports'),
      // Spec 047 (F1): a aba Vacante saiu; o bloco desce para Serviço Contratado, abaixo dos serviços.
      // Célula e container NÃO mudam — só a aba a que pertencem (o card 5 cria a aba Admissão, com container próprio).
      c('vacancies', 'vacancy', ['read'], 'contractedService'),
      // O operacional da tela numa linha só: cabeçalho (status, ativar, completude) e a aba de
      // histórico — mesmo recurso `patient`, uma célula de leitura e uma de escrita.
      c('operational', 'patient', ['read', 'create', 'update'], 'history'),
    ],
  },
  // Spec 049 (F7): seção Tactiq (vincular) da página Perfil — a conta do PRÓPRIO operador. `own_` = toda conta com grupo recebe (auto-grant 471).
  { id: 'account.tactiq', route: '/admin/mi-cuenta', cells: ['own_tactiq_link:read', 'own_tactiq_link:create'] },
  { id: 'patients.chatRoles', route: '/admin/patient-chat-roles', cells: ['patient:read', 'patient:create', 'patient:update'] },
  // Spec 017 (D299.3): os 2 catálogos do projeto terapêutico — uma tela e uma célula por lista (tipo de patologia deriva do CID-11, sem tela).
  { id: 'patients.catalogObjectives', route: '/admin/catalogos/objetivos-especificos', cells: ['catalog_therapeutic_objectives:read', 'catalog_therapeutic_objectives:create', 'catalog_therapeutic_objectives:update'] },
  { id: 'patients.catalogActivities', route: '/admin/catalogos/actividades', cells: ['catalog_therapeutic_activities:read', 'catalog_therapeutic_activities:create', 'catalog_therapeutic_activities:update'] },
  { id: 'patients.catalogServiceExitReasons', route: '/admin/catalogos/motivos-de-salida', cells: ['catalog_service_exit_reasons:read', 'catalog_service_exit_reasons:create', 'catalog_service_exit_reasons:update'] },
  { id: 'patients.catalogServiceShiftTemplates', route: '/admin/catalogos/guardias', cells: ['catalog_service_shift_templates:read', 'catalog_service_shift_templates:create', 'catalog_service_shift_templates:update'] },
  // Spec 058 (Parte A): cadastro da obra social. A lista abre e cria (só o nome); o detalhe é uma página de CARTÕES, um container por
  // dado — cada um com a célula do que ele lê/escreve. O valor-hora do termo é `patient_contract_value` (a mesma da ficha do paciente).
  { id: 'insurance.providers', route: '/admin/obras-sociales', cells: ['catalog_insurance_providers:read', 'catalog_insurance_providers:create'] },
  {
    id: 'insurance.providerDetail',
    route: '/admin/obras-sociales/:code',
    containers: [
      c('general', 'catalog_insurance_providers', ['read', 'update']),
      c('employees', 'insurance_provider_contacts', ['read', 'create', 'update']),
      c('contracts', 'insurance_contracts', ['read', 'create', 'update']),
      c('termValue', 'patient_contract_value', ['read', 'create']),
      c('patients', 'insurance_provider_patients', ['read']),
    ],
  },
  {
    id: 'map',
    route: '/admin/mapa',
    // Cada aba é um container com a célula de ENDEREÇO do titular — a mesma da ficha dele. O nome
    // do pino segue contato (prestador) / identidade (paciente), projetado pela rota.
    // A âncora da aba Prestadores é um paciente (e vice-versa): usar uma aba pede as duas células.
    tabs: ['workers', 'patients'],
    containers: [c('workers', 'worker_address', ['read'], 'workers'), c('patients', 'patient_address', ['read'], 'patients')],
  },

  // ── Prestadores ────────────────────────────────────────────────────────────────────────────
  {
    id: 'workers.list',
    route: '/admin/workers',
    cells: ['worker:read', 'worker_contact:read', 'worker:export', 'talentum:create', 'talentum:update'],
  },
  {
    id: 'workers.detail',
    route: '/admin/workers/:id',
    // `financial` e `history` são placeholders ("Próximamente"): sem container, existem sempre.
    tabs: ['encuadres', 'documents', 'availability', 'financial', 'history'],
    containers: [
      // O operacional numa linha só: perfil profissional, etiquetas, conta de teste, edição e a
      // aba de disponibilidade. `worker:disable` fica fora: a baixa é decidida no back pela
      // transição de status e não tem botão próprio no front (cai em "Outras células").
      // `create` REMOVIDO em 21/09 (spec 024, D401): não existia botão nenhum que criasse
      // "worker" por aqui — era só a tag (agora `tag:create`, tela própria `/admin/tags`).
      c('profile', 'worker', ['read', 'update'], 'availability'),
      c('contact', 'worker_contact', ['read']),
      // Dossiê = nascimento, sexo, DNI, raça, religião… (célula da C3/F2). Endereço é célula própria
      // (linha, coordenada, raio) — a MESMA que vale na aba Prestadores do mapa.
      // `write` (spec 025, Fase 6, D402 item 4, 21/09): hoje só edição de `birthDate` pelo admin,
      // gate cumulativo a `worker:update` — checado em código (WorkerEditModal + backend), não é
      // rota própria. Fica na linha do dossiê (visível), diferente de `patient_clinical:write` que
      // cai em "Outras células" por escolha do PR-7 original.
      c('dossier', 'worker_pii', ['read', 'write']),
      c('address', 'worker_address', ['read']),
      c('documents', 'worker_document', ['read', 'create', 'update', 'delete', 'validate'], 'documents'),
      c('encuadres', 'match', ['read'], 'encuadres'),
      // "Celular perdido" (spec 077, D795): o botão e a linha de status usam a MESMA célula. Quem a recebe é
      // decisão dos C-levels (nenhum grupo por migration); o botão exige a célula de verdade (`useHasCell`).
      c('lostDevice', 'worker_device', ['revoke']),
    ],
  },
  // ── Vagas ──────────────────────────────────────────────────────────────────────────────────
  { id: 'vacancies.list', route: '/admin/vacancies', cells: ['vacancy:read', 'vacancy:create', 'vacancy:update', 'talentum:create', 'talentum:update'] },
  { id: 'vacancies.create', route: '/admin/vacancies/new', cells: ['vacancy:read', 'vacancy:create', 'vacancy:update'] },
  { id: 'vacancies.addressReview', route: '/admin/vacancies/pending-address-review', cells: ['vacancy:read', 'vacancy:create', 'vacancy:update'] },
  {
    id: 'vacancies.talentum',
    route: '/admin/vacancies/:id/talentum',
    cells: ['vacancy:read', 'vacancy:create', 'vacancy:update', 'talentum:create', 'talentum:update', 'prescreening:create', 'prescreening:update'],
  },
  {
    id: 'vacancies.detail',
    route: '/admin/vacancies/:id',
    tabs: ['encuadres', 'enquadre', 'talentum', 'links', 'notes'],
    containers: [
      // `vacancy:delete` sem botão (ui-gate-debt.json): arquivar é status CLOSED via write. O caso
      // cobre cabeçalho, perfil requerido, links de reunião, a aba Links e a aba Anotações (tudo
      // dado da vaga).
      c('case', 'vacancy', ['read', 'create', 'update'], 'links', 'notes'),
      // O card Paciente mostra o NOME do paciente — dado de outro titular, célula de identidade
      // dele (a rota projeta; sem ela vem "Contato restrito").
      c('patient', 'patient_identity', ['read']),
      c('funnel', 'funnel', ['read', 'create', 'update'], 'encuadres'),
      c('match', 'match', ['read', 'execute'], 'encuadres'),
      c('invites', 'messaging', ['send'], 'encuadres'),
      // Botão "Ver respuestas" do card do Kanban: célula própria, ver o funil não basta.
      c('prescreeningAnswers', 'prescreening_answers', ['read'], 'encuadres'),
      c('prescreening', 'prescreening', ['read', 'create', 'update'], 'talentum'),
      c('talentum', 'talentum', ['read', 'create', 'update'], 'talentum'),
      // Aba Enquadre (spec 052): ler/criar/acrescentar-tirar-cancelar o evento; marcar o resultado e encerrar.
      c('enquadreEvent', 'enquadre_event', ['read', 'create', 'update'], 'enquadre'),
      c('enquadreResult', 'enquadre_result', ['update'], 'enquadre'),
      // Quinta célula (Fase 3): o selo do resumo na linha do evento e o botão de baixar o PDF só existem para quem a tem.
      c('enquadreSummary', 'enquadre_summary', ['read'], 'enquadre'),
    ],
  },

  // ── Recrutamento e mensageria ──────────────────────────────────────────────────────────────
  { id: 'messaging.stageMessages', route: '/admin/mensajes-por-etapa', cells: ['messaging:read', 'messaging:create', 'messaging:update'] },
  { id: 'messaging.templates', route: '/admin/plantillas', cells: ['messaging:read', 'messaging:create', 'messaging:update'] },
  { id: 'messaging.presentationInvite', route: '/admin/invitacion-presentacion', cells: ['messaging:read', 'messaging:create', 'messaging:update', 'messaging:send'] },

  // ── Postulações bloqueadas (spec 024 D2/D401) ─────────────────────────────────────────────
  // LOG administrativo, dado diferente do funil de recrutamento — título e célula PRÓPRIOS,
  // fora das seções de Pacientes/Vagas/Prestadores/Recrutamento. Rota e item de menu não mudam.
  { id: 'recruitment.blocked', route: '/admin/recruitment/blocked-attempts', cells: ['recruitment_blocked:read'] },

  // ── Configuração (spec 024 D1/D401) ───────────────────────────────────────────────────────
  // Catálogo de Etiquetas de prestador: DADO diferente do perfil do prestador — tópico próprio,
  // com as quatro células Ver/Criar/Editar/Deletar.
  { id: 'tags', route: '/admin/tags', cells: ['tag:read', 'tag:create', 'tag:update', 'tag:delete'] },

  // Prompts de IA (spec 029): o texto de instrução que o modelo recebe. Células PRÓPRIAS
  // (`ai_prompt:*`), as mesmas que `adminAiPromptRoutes` cobra no backend — `restore` é da Fase 5
  // e por isso não entra aqui ainda: o menu não anuncia o que a tela ainda não faz.
  { id: 'integration.aiPrompts', route: '/admin/prompts-ia', cells: ['ai_prompt:read', 'ai_prompt:update'] },

  // ── Ana Care ───────────────────────────────────────────────────────────────────────────────
  // Fase 1 da conferência de horas (D344, 15/09/2026) — duas células PRÓPRIAS, fora de qualquer
  // grupo padrão: `anacare_hours:read` (turnos, horas, origem, status — sem nome e sem nota) e
  // `anacare_hours:validate` (validar, validar em lote, contestar). Spec 032: `anacare_hours:export`
  // (exportar as horas de um paciente num período, xlsx) — o botão "Exportar" existe na lista e no
  // detalhe. Nome de paciente/prestador
  // continua cumulativo às células já existentes (`patient_identity:read`/`worker_contact:read`),
  // não repetido aqui — são dados de OUTRO titular, não desta tela.
  { id: 'anacareHours.list', route: '/admin/anacare/horas', cells: ['anacare_hours:read', 'anacare_hours:export'] },
  {
    id: 'anacareHours.detail',
    route: '/admin/anacare/horas/:patientId',
    cells: ['anacare_hours:read', 'anacare_hours:validate', 'anacare_hours:export'],
    containers: [
      // Lançar comprobante no Axonico (`AxonicoComprobanteHttpService.enviarComprobante` →
      // POST /api/admin/integrations/axonico/comprobante, `adminIntegrationsRoutes.ts:84`) e
      // registrar o documento do paciente no Ana Care (`AnaCarePatientDocumentHttpService.
      // registerDocument` → POST /api/admin/integrations/anacare/patient-document, célula
      // `patient_identity:create`, já coberta noutro container) — os dois instanciados em
      // `AnaCareHoursPatientPage.tsx:21,23`. Só `execute` entra: é a única ação de `integration`
      // que o front consome (backfill e o lote do Axonico, mesma célula, não têm consumidor —
      // `interview:*` ao lado segue o mesmo motivo e por isso não ganhou container).
      c('integration', 'integration', ['execute']),
    ],
  },

  // ── Administração ──────────────────────────────────────────────────────────────────────────
  { id: 'dedup', route: '/admin/dedup', cells: ['dedup:read', 'dedup:execute'] },
  // Spec 055: quem atende enquadre e admissão (tabela interview_hosts). `update` cobre a busca de candidatos, agregar, editar e quitar.
  { id: 'interviewHosts', route: '/admin/entrevistadores', cells: ['interview_host:read', 'interview_host:update'] },
  // Spec 076: lista global de enquadres. O endpoint exige AS DUAS células (cruza evento e vaga) — por isso `openWith: 'all'`.
  { id: 'enquadres', route: '/admin/enquadres', cells: ['enquadre_event:read', 'vacancy:read'], openWith: 'all' },
  // Spec 078 (M3b-1): pedidos do Sol. `read` abre a tela; `decidir` mostra Aceitar / Negar / Descrever o que fazer.
  { id: 'pedidosIa', route: '/admin/pedidos-ia', cells: ['pedidos_ia:read', 'pedidos_ia:decidir'] },
  // Emenda 077 §6: fila de revisão de presença da coordenação. A mesma célula abre a tela e libera Aprobar/Rechazar da exceção de lugar.
  { id: 'presenceReview', route: '/admin/presencia/revision', cells: ['presence_exception:review'] },
  // Spec 133 (B2): the caregivers' shift change requests. Same cell as the itinerary: who can change the shift is who answers.
  { id: 'shiftChangeRequests', route: '/admin/turnos/pedidos', cells: ['patient_itinerary:update'] },
  // Spec 134: staff chat inbox.
  { id: 'chat', route: '/admin/chat', cells: ['patient_chat:join'] },
  // Spec 082: painel de custos. Só-Master; NÃO entra em `adminNavigation.tsx` (DF-2) — acesso só pela URL digitada.
  { id: 'custos', route: '/admin/custos', cells: ['platform_costs:read'] },
  { id: 'access', route: '/admin/access', cells: ['permission_management:read', 'permission_management:write', 'area_membership:read', 'area_membership:write'] },
];

/** Todas as células que alguma tela lista, com as telas que as consomem. */
export function screensByCell(registry: readonly ScreenDef[] = SCREEN_REGISTRY): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (cell: string, screen: string) => out.set(cell, [...(out.get(cell) ?? []), screen]);
  for (const s of registry) {
    for (const cell of s.cells ?? []) add(cell, s.id);
    for (const ct of s.containers ?? []) for (const cell of ct.cells) add(cell, s.id);
  }
  return out;
}

/** Recursos dos containers de uma aba — a aba existe se QUALQUER um deles for legível. */
export function containersOfTab(screen: ScreenDef, tab: string): readonly ScreenContainer[] {
  return (screen.containers ?? []).filter((ct) => ct.tabs?.includes(tab));
}

/** Todas as células de uma tela — as próprias (lista, exportar…) e as de todos os containers. */
export function cellsOfScreen(screen: ScreenDef): string[] {
  return [...(screen.cells ?? []), ...(screen.containers ?? []).flatMap((ct) => [...ct.cells])];
}

/**
 * A tela cuja rota é EXATAMENTE `route` (o `href` de um item de menu) — `undefined` se nenhuma tela
 * a declara. Aceita `undefined` (item sem href, ex. cabeçalho de seção): não tem tela.
 */
export function screenByRoute(route: string | undefined, registry: readonly ScreenDef[] = SCREEN_REGISTRY): ScreenDef | undefined {
  return registry.find((x) => x.route === route);
}

export function screenById(id: string, registry: readonly ScreenDef[] = SCREEN_REGISTRY): ScreenDef {
  const s = registry.find((x) => x.id === id);
  if (!s) throw new Error(`tela desconhecida no registro: ${id}`);
  return s;
}
