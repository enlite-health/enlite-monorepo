/**
 * O ORÁCULO COMPLETO do deny-when-undeclared (task 3.4, spec
 * permission-enforcement: "rota nova sem declaração → o teste de rotas falha
 * listando a rota").
 *
 * Por que aqui e não num teste unitário: `src/index.ts` monta a app com efeito
 * colateral (abre pools, chama `listen`), então nada consegue importá-lo para
 * varrer o router. A varredura VERDADEIRA só existe com o app de pé — e é
 * exatamente ela que este arquivo lê, pelo inventário publicado em
 * `/.well-known/permissions/routes` do container do e2e.
 *
 * Cobertura por camada, para ninguém confiar demais em uma só:
 *   · `admin<Familia>Routes.test.ts` (unit) — a família declarada, rápido, no CI;
 *   · ESTE (e2e)                            — as 226 rotas do app inteiro;
 *   · `denyUndeclaredRoutes.test.ts`        — o comportamento do guard.
 *
 * ⚠️ ARMADILHA DE AMBIENTE LOCAL (medida em 19/08/2026, 2ª família da task 3.5):
 * como este arquivo lê o app pela REDE, ele reflete o BINÁRIO DO CONTAINER, não o
 * código da sua árvore — e `npm run test:e2e:reset` **não passa `--build`**, então
 * o compose sobe a imagem em CACHE. Declarei 21 rotas novas, rodei a suíte e ela
 * ficou VERDE lendo o app antigo, que só conhecia `admin.users`. No CI isso não
 * acontece (runner limpo, sem cache, build do código do PR) — ou seja, o falso
 * verde é local e vira vermelho no CI. Antes de confiar neste arquivo na sua
 * máquina, reconstrua:
 *   docker compose -f docker-compose.yml -f docker-compose.test.yml up -d --build api
 */

const BASE_URL = process.env.API_BASE_URL || 'http://localhost:8080';
const INTERNAL_SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';

interface InventarioRota {
  method: string;
  path: string;
  cell: string | null;
  /** TODAS as células da rota (achado pós-#391) — `cell` é só `cells[0]`. */
  cells: string[];
  status: string;
}

interface Inventario {
  totalRoutes: number;
  governedRoutes: InventarioRota[];
  /** A varredura INTEIRA — a mesma fonte que o sync do catálogo consome. */
  declaredCells: string[];
  undeclared: string[];
}

async function buscarInventario(headers: Record<string, string>): Promise<Response> {
  return fetch(`${BASE_URL}/.well-known/permissions/routes`, { headers });
}

describe('inventário de rotas governadas (app real de pé)', () => {
  let inventario: Inventario;

  beforeAll(async () => {
    const res = await buscarInventario({ 'X-Internal-Secret': INTERNAL_SECRET });
    expect(res.status).toBe(200);
    inventario = (await res.json()) as Inventario;
  });

  it('exige credencial de serviço (lex C14 — a lista conta topologia)', async () => {
    const semSegredo = await buscarInventario({});
    expect(semSegredo.status).toBe(403);
  });

  it('NENHUMA rota administrativa ficou sem declaração fora das listas conhecidas', () => {
    // Se este teste falhar, a mensagem já traz o que fazer: ou a rota nova
    // declara célula (`perm.require(...)`), ou entra em EXEMPT_ROUTES com
    // justificativa de produto.
    expect(inventario.undeclared).toEqual([]);
  });

  // A lista CRESCE a cada família da task 3.5, e é exaustiva de propósito: uma
  // célula trocada por engano numa refatoração aparece aqui como diff de linha,
  // não como "um número mudou".
  it('as famílias já viradas estão declaradas, rota a rota, com a célula certa', () => {
    const declaradas = inventario.governedRoutes.filter((r) => r.status === 'declared');
    // `cells.join('+')` em vez de `r.cell`: a rota `activate-recruitment` tem
    // DUAS células de recursos diferentes (guards encadeados) e a 2ª ficava
    // invisível a este teste quando ele só lia a 1ª (achado pós-#391).
    expect(declaradas.map((r) => `${r.method} ${r.path} → ${(r.cells ?? [r.cell]).filter(Boolean).join('+')}`).sort()).toEqual(
      [
        // ── admin.users (6) — a 1ª família virada
        'DELETE /api/admin/users/:id → user_management:delete',
        'DELETE /api/admin/users/by-email → user_management:delete',
        'GET /api/admin/insurance-providers → catalog_insurance_providers:read',
        'GET /api/admin/insurance-providers/:code → catalog_insurance_providers:read',
        'GET /api/admin/insurance-providers/:code/contacts → insurance_provider_contacts:read',
        'GET /api/admin/insurance-providers/:code/contracts → insurance_contracts:read',
        'GET /api/admin/insurance-providers/:code/patients → insurance_provider_patients:read',
        'GET /api/admin/insurance-providers/for-service → insurance_contracts:read',
        'GET /api/admin/users → user_management:read',
        'PATCH /api/admin/insurance-contracts/:id → insurance_contracts:update',
        'PATCH /api/admin/insurance-providers/:code → catalog_insurance_providers:update',
        'PATCH /api/admin/insurance-providers/:code/contacts/:contactId → insurance_provider_contacts:update',
        'POST /api/admin/insurance-contracts/:id/terms → patient_contract_value:create',
        'POST /api/admin/insurance-contracts/:id/terms/:termId/supersede → patient_contract_value:create',
        'POST /api/admin/insurance-providers/:code/contacts → insurance_provider_contacts:create',
        'POST /api/admin/insurance-providers/:code/contacts/:contactId/retire → insurance_provider_contacts:update',
        'POST /api/admin/insurance-providers/:code/contracts → insurance_contracts:create+patient_contract_value:create',
        'POST /api/admin/patients/:id/contracted-services/:sid/contract-link → patient_services:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/contract-link/end → patient_services:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/contract-link/supersede → patient_services:update',
        'POST /api/admin/users → user_management:create',
        'POST /api/admin/users/:id/reset-password → user_management:update',
        // ── admin.permissions (8) — a leitura do painel (F3) + o POST de
        // leitura da C6 + o histórico de mudanças (substitui a Auditoría
        // ALLOW/DENY na UI, mig 458). São estas linhas que mantêm
        // `permission_management:read` viva no catálogo: sem nenhuma delas o
        // sync descontinua a célula e `iam.query_audit`/`iam.
        // query_permission_history` responde 42501 para todos. Ordenadas como
        // o `.sort()` acima devolve.
        'GET /api/admin/country-features → permission_management:read',
        'GET /api/admin/permission-audit → permission_management:read',
        'GET /api/admin/permission-groups → permission_management:read',
        'GET /api/admin/permission-groups/:id → permission_management:read',
        'GET /api/admin/permission-groups/:id/members → permission_management:read',
        'GET /api/admin/permission-history → permission_management:read',
        'GET /api/admin/permissions/catalog → permission_management:read',
        // POST na FORMA (a C6 tira `userId` da query), `:read` na REGRA — a
        // exceção declarada à convenção "POST é sempre `:write`" desta família.
        'POST /api/admin/permission-audit/query → permission_management:read',
        // ── admin.permissions, ESCRITA (9) — a F4. Todas `:write`, e o portão
        // real delas é o `SECURITY DEFINER` da mig 279, não este `perm.require`.
        'DELETE /api/admin/permission-groups/:id → permission_management:write',
        'DELETE /api/admin/permission-groups/:id/countries/:country → permission_management:write',
        'DELETE /api/admin/permission-groups/:id/members → permission_management:write',
        'PATCH /api/admin/permission-groups/:id → permission_management:write',
        'POST /api/admin/permission-groups → permission_management:write',
        'POST /api/admin/permission-groups/:id/countries → permission_management:write',
        'POST /api/admin/permission-groups/:id/members → permission_management:write',
        'PUT /api/admin/country-features/:country/:featureKey → permission_management:write',
        'PUT /api/admin/permission-groups/:id/permissions → permission_management:write',
        // ── admin.patients (18 — fix/018-remover-documentos-consentimento tirou 6 rotas de
        //    documento/consentimento de imagem) — a 2ª
        'DELETE /api/admin/patient-chat-roles/:code → patient:update',
        'DELETE /api/admin/patients/:id → patient:delete',
        // Marca de emergência (spec 018, PR-2, D-A; contracts/support-network.md).
        'DELETE /api/admin/patients/:id/emergency-contact → patient_family:update',
        'DELETE /api/admin/patients/:id/photo → patient_identity:update',
        'DELETE /api/admin/patients/:patientId/addresses/:addressId → patient_address:delete',
        'GET /api/admin/chat-groups → messaging:read',
        'GET /api/admin/patient-chat-roles → patient:read',
        'GET /api/admin/patients → patient:read',
        'GET /api/admin/patients/:id → patient:read',
        'GET /api/admin/patients/:id/chat-candidates → messaging:read',
        // Foto do paciente (spec 018, PR-4; `adminPatientPhotoRoutes.ts`;
        // `contracts/patient-header-and-photo.md`). Documento (prova) e consentimento de imagem
        // foram REMOVIDOS por completo (fix/018-remover-documentos-consentimento).
        'GET /api/admin/patients/:id/photo → patient_identity:read',
        'GET /api/admin/patients/:id/vacancies → vacancy:read',
        'GET /api/admin/patients/:patientId/addresses → patient_address:read',
        'GET /api/admin/patients/:patientId/daily-reports → daily_report:read', // spec 092 — informes da guarda; o texto sai só com daily_report_narrative:read (decidida no use case, fora de rota)
        'GET /api/admin/patients/chat-map → patient:read',
        'GET /api/admin/patients/funnel → patient:read',
        'GET /api/admin/patients/stats → patient:read',
        'PATCH /api/admin/patient-chat-roles/:code → patient:update',
        // D286: o PATCH dinâmico por seção virou rotas explícitas, uma por container.
        // `support-network` SAIU (spec 018, PR-1, SUP-37) — a rota é 410, isenta em
        // EXEMPT_ROUTES (não aparece aqui, que é só o que tem `status: 'declared'`).
        'PATCH /api/admin/patients/:id/clinical → patient_clinical:update',
        'PATCH /api/admin/patients/:id/coverage → patient_coverage:update',
        // Escrita por linha (spec 018, PR-1, ADR-1; contracts/support-network.md).
        'PATCH /api/admin/patients/:id/coverage-emergency-contacts/:cid → patient_coverage:update',
        // Contatos externos sem vínculo familiar (spec 018, PR-2, `lex` #4).
        'PATCH /api/admin/patients/:id/external-contacts/:xid → patient_family:update',
        'PATCH /api/admin/patients/:id/general → patient_identity:update',
        // Escrita por linha (spec 018, PR-5, US-11) — célula NOVA `patient_care_team:write`.
        'PATCH /api/admin/patients/:id/professionals/:pid → patient_care_team:update',
        'PATCH /api/admin/patients/:id/responsibles/:rid → patient_family:update',
        'PATCH /api/admin/patients/:id/service → patient_services:update',
        'PATCH /api/admin/patients/:id/test-flag → patient:update',
        'POST /api/admin/patient-chat-roles → patient:create',
        'POST /api/admin/patients → patient:create',
        // POST /:id/activate SAIU (spec 018, PR-6, ADR-5) — a rota é 410, isenta em EXEMPT_ROUTES
        // (mesmo molde do support-network acima).
        // DUAS células (guards encadeados, patient_services → vacancy;
        // SUP-19: a vaga nasce daqui). Era só `patient_services:update` até o
        // achado pós-#391 — `vacancy:write` ficava invisível a este teste.
        'POST /api/admin/patients/:id/contracted-services/:sid/activate-recruitment → patient_services:update+vacancy:update',
        // Spec 079: vincular vaga existente — mesma cadeia do foguete (ordem SUP-19).
        'POST /api/admin/patients/:id/contracted-services/:sid/link-existing-vacancy → patient_services:update+vacancy:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/link-existing-vacancy/preview → patient_services:update+vacancy:update',
        'POST /api/admin/patients/:id/coverage-emergency-contacts → patient_coverage:create',
        'POST /api/admin/patients/:id/coverage-emergency-contacts/:cid/deactivate → patient_coverage:update',
        'POST /api/admin/patients/:id/external-contacts → patient_family:create',
        'POST /api/admin/patients/:id/external-contacts/:xid/deactivate → patient_family:update',
        // Foto do paciente (spec 018, PR-4; `adminPatientPhotoRoutes.ts`;
        // `contracts/patient-header-and-photo.md`).
        'POST /api/admin/patients/:id/photo → patient_identity:create',
        'POST /api/admin/patients/:id/professionals → patient_care_team:create',
        'POST /api/admin/patients/:id/professionals/:pid/deactivate → patient_care_team:update',
        'POST /api/admin/patients/:id/responsibles → patient_family:create',
        'POST /api/admin/patients/:id/responsibles/:rid/deactivate → patient_family:update',
        'POST /api/admin/patients/:patientId/addresses → patient_address:create',
        'PUT /api/admin/patients/:id/chat-ids → patient_chat:update',
        'PUT /api/admin/patients/:id/emergency-contact → patient_family:update',
        'PUT /api/admin/patients/:id/status → patient:update',
        'POST /api/admin/patients/:id/status-actions → patient:update',
        // ── admin.workers (30) — a 3ª, espalhada em 4 arquivos
        // Spec 024 (D1/D401, 21/09): as 4 rotas de catálogo (`/worker-tags`) migram para `tag:*` —
        // dado diferente do perfil do prestador. `:tags/:tagId` (atribuir/remover DE UM prestador)
        // continua em `worker:update`.
        'DELETE /api/admin/worker-tags/:id → tag:delete',
        'DELETE /api/admin/workers/:id/additional-documents/:docId → worker_document:delete',
        'DELETE /api/admin/workers/:id/documents/:type → worker_document:delete',
        'DELETE /api/admin/workers/:id/documents/:type/validate → worker_document:validate',
        'DELETE /api/admin/workers/:id/tags/:tagId → worker:update',
        'GET /api/admin/worker-tags → tag:read',
        'GET /api/admin/workers → worker:read',
        'GET /api/admin/workers/:id → worker:read',
        'GET /api/admin/workers/:id/additional-documents → worker_document:read',
        'GET /api/admin/workers/:id/available-vacancies → vacancy:read',
        'GET /api/admin/workers/:id/current-interview → interview:read',
        'GET /api/admin/workers/:id/timeline → worker:read',
        'GET /api/admin/workers/by-phone → worker_pii:read',
        'GET /api/admin/workers/case-options → worker:read',
        'GET /api/admin/workers/export → worker:export',
        'GET /api/admin/workers/filter-options → worker:read',
        'GET /api/admin/workers/stats → worker:read',
        'PATCH /api/admin/worker-tags/:id → tag:update',
        'PATCH /api/admin/workers/:id/profile → worker:update',
        'PATCH /api/admin/workers/:id/test-flag → worker:update',
        'POST /api/admin/worker-tags → tag:create',
        'POST /api/admin/workers/:id/additional-documents → worker_document:create',
        'POST /api/admin/workers/:id/additional-documents/upload-url → worker_document:create',
        'POST /api/admin/workers/:id/documents/:type/validate → worker_document:validate',
        'POST /api/admin/workers/:id/documents/ingest-from-url → worker_document:create',
        'POST /api/admin/workers/:id/documents/save → worker_document:create',
        'POST /api/admin/workers/:id/documents/upload-url → worker_document:create',
        'POST /api/admin/workers/:id/documents/view-url → worker_document:read',
        'POST /api/admin/workers/:id/tags/:tagId → worker:update',
        'PUT /api/admin/workers/:id/service-area → worker:update',
        // ── admin.vacancies (41) — a 4ª e maior, um arquivo só
        'DELETE /api/admin/interview-slots/:slotId → interview:delete',
        'DELETE /api/admin/vacancies/:id → vacancy:delete',
        'DELETE /api/admin/vacancies/:vacancyId/workers/:workerId/contact-notes/:noteId → funnel:update',
        'GET /api/admin/dashboard/alerts → dashboard:read',
        'GET /api/admin/dashboard/conversion-by-channel → dashboard:read',
        'GET /api/admin/dashboard/coordinator-capacity → dashboard:read',
        'GET /api/admin/vacancies → vacancy:read',
        'GET /api/admin/vacancies/:id → vacancy:read',
        'GET /api/admin/vacancies/:id/funnel → funnel:read',
        'GET /api/admin/vacancies/:id/funnel-table → funnel:read',
        'GET /api/admin/vacancies/:id/interview-slots → interview:read',
        'GET /api/admin/vacancies/:id/match-results → match:read',
        'GET /api/admin/vacancies/:id/notes → vacancy:read',
        'GET /api/admin/vacancies/:id/prescreening-config → prescreening:read',
        'GET /api/admin/vacancies/:id/social-links-stats → vacancy:read',
        'GET /api/admin/vacancies/:vacancyId/workers/:workerId/contact-notes → funnel:read',
        'GET /api/admin/vacancies/:vacancyId/workers/:workerId/delivery-status → messaging:read',
        // spec 116 T307: notas por pergunta do pré-screening — a MESMA célula da lista do Kanban.
        'GET /api/admin/vacancies/:vacancyId/workers/:workerId/prescreening-answers → prescreening_answers:read',
        'GET /api/admin/vacancies/by-address → vacancy:read',
        'GET /api/admin/vacancies/cases-for-select → vacancy:read',
        'GET /api/admin/vacancies/filter-options → vacancy:read',
        'GET /api/admin/vacancies/in-progress → vacancy:read',
        'GET /api/admin/vacancies/next-vacancy-number → vacancy:read',
        'GET /api/admin/vacancies/pending-address-review → vacancy:read',
        'GET /api/admin/vacancies/stats → vacancy:read',
        'POST /api/admin/interview-slots/:slotId/book → interview:update',
        'POST /api/admin/vacancies → vacancy:create',
        'POST /api/admin/vacancies/:id/generate-ai-content → vacancy:update',
        'POST /api/admin/vacancies/:id/generate-talentum-description → talentum:update',
        'POST /api/admin/vacancies/:id/interview-slots → interview:create',
        'POST /api/admin/vacancies/:id/match → match:execute',
        'POST /api/admin/vacancies/:id/notes → vacancy:update',
        'POST /api/admin/vacancies/:id/prescreening-config → prescreening:update',
        'POST /api/admin/vacancies/:id/publish → talentum:update',
        'POST /api/admin/vacancies/:id/regua-signals/:signalId/resolve → funnel:update',
        'POST /api/admin/vacancies/:id/resolve-address-review → vacancy:update',
        'POST /api/admin/vacancies/:id/social-links → vacancy:create',
        // F3 (vaga-le-do-servico): "marcar como atendido" o aviso de vaga publicada — a MESMA célula do PUT da vaga.
        'POST /api/admin/vacancies/:id/source-change-notices/:field/ack → vacancy:update',
        'POST /api/admin/vacancies/:vacancyId/workers/:workerId/contact-notes → funnel:create',
        // Spec 084 F1: dar baixa (uma ou em lote), só vaga SEM serviço — a MESMA célula do PUT da vaga. NÃO existe rota inversa (R17).
        'POST /api/admin/vacancies/baja → vacancy:update',
        // "Promover" (D300, merge main→stage 19/09/2026): entrou junto com
        // reject/restore, mesma célula (escrita no funil).
        'POST /api/admin/vacancies/blocked-applications/:blockedId/promote → funnel:update',
        'POST /api/admin/vacancies/blocked-applications/:blockedId/reject → funnel:update',
        'POST /api/admin/vacancies/blocked-applications/:blockedId/restore → funnel:update',
        'PUT /api/admin/encuadres/:id/move → funnel:update',
        'PUT /api/admin/encuadres/:id/result → funnel:update',
        'PUT /api/admin/vacancies/:id → vacancy:update',
        'PUT /api/admin/vacancies/:id/talentum-description → talentum:update',
        // ── admin.analytics (14) + admin.recruitment (hoje só blocked-attempts; as outras 10 saíram com o dashboard) — a 5ª e a 6ª
        'GET /analytics/dashboard/cases/:caseNumber → dashboard:read',
        'GET /analytics/dashboard/global → dashboard:read',
        'GET /analytics/dashboard/management → dashboard:read',
        'GET /analytics/dashboard/reemplazos → dashboard:read',
        'GET /analytics/dashboard/zone-analytics → dashboard_zones:read',
        'GET /analytics/dashboard/zones → dashboard:read',
        'GET /analytics/dedup/candidates → dedup:read',
        'GET /analytics/vacancies → analytics:read',
        'GET /analytics/vacancies/:id → analytics:read',
        'GET /analytics/vacancies/:id/incomplete-registrations → analytics:read',
        'GET /analytics/vacancies/case/:caseNumber → analytics:read',
        'GET /analytics/workers → analytics:read',
        'GET /analytics/workers/:workerId/vacancies → analytics:read',
        'GET /analytics/workers/missing-documents → analytics:read',
        // Spec 024 (D2/D401, 21/09): LOG administrativo, dado diferente do funil — célula própria.
        'GET /api/admin/recruitment/blocked-attempts → recruitment_blocked:read',
        // Spec 081 (T064b, D602a): atividade por recrutadora e semana — célula só do Acesso Master.
        'GET /api/admin/recruitment/activity-per-person → recruitment_activity_per_person:read',
        // ── A4: admin.messaging (7) + admin.integrations (1) + admin.test_fixtures (1)
        'POST /api/admin/messaging/whatsapp/vacancy-match → messaging:send',
        'POST /api/admin/messaging/whatsapp/direct → messaging:send',
        'GET /api/admin/messaging/templates → messaging:read',
        'POST /api/admin/messaging/templates → messaging:create',
        'PUT /api/admin/messaging/templates/:slug → messaging:update',
        'DELETE /api/admin/messaging/templates/:slug → messaging:update',
        'POST /api/admin/messaging/bulk-dispatch-incomplete → messaging:send',
        'POST /api/admin/integrations/anacare/backfill → integration:execute',
        // integracao-axonico (F4) — lançamento de prestação; DNI do paciente Ana Care (patient-document).
        'POST /api/admin/integrations/anacare/patient-document → patient_identity:create',
        'POST /api/admin/integrations/axonico/comprobante → integration:execute',
        'POST /api/admin/integrations/axonico/comprobante/lote → integration:execute',
        'POST /api/admin/test-fixtures/cleanup → test_fixtures:execute',
        // ── A5: admin.dedup (9) — a última de propósito
        'GET /api/admin/dedup/groups → dedup:read',
        'GET /api/admin/dedup/groups/:phoneNormalized → dedup:read',
        'POST /api/admin/dedup/merge → dedup:execute',
        'POST /api/admin/dedup/dismiss → dedup:execute',
        'POST /api/admin/dedup/merges/:auditId/undo → dedup:execute',
        'GET /api/admin/dedup/history → dedup:read',
        'GET /api/admin/dedup/imported-groups → dedup:read',
        'GET /api/admin/dedup/candidates → dedup:read',
        'POST /api/admin/dedup/manual-group → dedup:execute',
        // ── A6: admin.encuadre (10) — as que o perímetro não alcançava; ZERAM a dívida
        'GET /api/workers/status-dashboard → worker:read',
        'GET /api/workers/by-status/:status → worker:read',
        'PUT /api/workers/:id/status → worker:update',
        'PUT /api/workers/:id/occupation → worker:update',
        'GET /api/workers/docs-expiring → worker_document:read',
        'PUT /api/workers/:id/doc-expiry → worker_document:update',
        'GET /api/workers/:id/encuadres → match:read',
        'GET /api/workers/:id/cases → match:read',
        'GET /api/cases/:caseNumber/encuadres → match:read',
        'GET /api/cases/:caseNumber/workers → match:read',
        // ── sync main→stage (06/09/2026): as 31 rotas que o main trouxe (specs 011-016, mensageria, mapa),
        //    sob a célula GROSSA; o fatiamento por container é a D286.
        'DELETE /api/admin/template-drafts/:id → messaging:update',
        'GET /api/admin/catalogs/insurance-providers → patient_coverage:read',
        'GET /api/admin/funnel-stage-messages → messaging:read',
        'GET /api/admin/patients/:id/contracted-services → patient_services:read',
        'GET /api/admin/patients/:id/diagnoses → patient_clinical:read',
        'GET /api/admin/patients/:id/status-history → patient:read',
        // F3 (estado-automatico-do-paciente): as ações dos estados humanos — a MESMA célula do PUT /status.
        'GET /api/admin/patients/:id/status-actions → patient:update',
        'GET /api/admin/presentation-invite/last → messaging:read',
        'GET /api/admin/presentation-invite/settings → messaging:read',
        'GET /api/admin/presentation-invite/stats → messaging:read',
        'GET /api/admin/template-catalog → messaging:read',
        'GET /api/admin/template-drafts → messaging:read',
        'GET /api/admin/terminology/search → patient_clinical:read',
        'PATCH /api/admin/patients/:id/contracted-services/:sid → patient_services:update',
        'GET /api/admin/patients/:id/contracted-services/:sid/authorizations → patient_services:read', // spec 056 — horas autorizadas com vigência
        'POST /api/admin/patients/:id/contracted-services/:sid/authorizations → patient_services:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/authorizations/:aid/supersede → patient_services:update',
        'PATCH /api/admin/patients/:id/diagnoses/:did → patient_clinical:update',
        'PATCH /api/admin/patients/:patientId/addresses/:addressId → patient_address:update',
        'POST /api/admin/catalogs/insurance-providers → catalog_insurance_providers:create',
        'POST /api/admin/map/corridor → patient_address:read',
        'POST /api/admin/patients/:id/contracted-services → patient_services:create',
        'POST /api/admin/patients/:id/diagnoses → patient_clinical:create',
        'POST /api/admin/patients/map → patient_address:read',
        'POST /api/admin/template-drafts → messaging:create',
        'POST /api/admin/template-drafts/:id/duplicate → messaging:create',
        'POST /api/admin/template-drafts/:id/submit → messaging:update',
        'POST /api/admin/template-drafts/validar → messaging:create+messaging:update',
        'POST /api/admin/workers/:workerId/presentation-invite → messaging:send',
        'POST /api/admin/workers/map → worker_address:read',
        'PUT /api/admin/funnel-stage-messages/:stage → messaging:update',
        'PUT /api/admin/presentation-invite/settings → messaging:update',
        'PUT /api/admin/template-drafts/:id → messaging:update',
        // ── spec 017 (08/09/2026): projeto terapêutico versionado + 2 catálogos, família admin.patients (D299.3; tipo de patologia deriva do CID-11)
        'GET /api/admin/patients/:id/therapeutic-projects → patient_therapeutic_project:read',
        'GET /api/admin/patients/:id/therapeutic-projects/:vid → patient_therapeutic_project:read',
        'POST /api/admin/patients/:id/therapeutic-projects → patient_therapeutic_project:create',
        'POST /api/admin/patients/:id/therapeutic-projects/:vid/annul → patient_therapeutic_project:update',
        'GET /api/admin/therapeutic-catalogs/specific-objectives → catalog_therapeutic_objectives:read',
        'POST /api/admin/therapeutic-catalogs/specific-objectives → catalog_therapeutic_objectives:create',
        'PATCH /api/admin/therapeutic-catalogs/specific-objectives/:itemId → catalog_therapeutic_objectives:update',
        'GET /api/admin/therapeutic-catalogs/activities → catalog_therapeutic_activities:read',
        'POST /api/admin/therapeutic-catalogs/activities → catalog_therapeutic_activities:create',
        'PATCH /api/admin/therapeutic-catalogs/activities/:itemId → catalog_therapeutic_activities:update',
        // spec 091 (T209): cascata por CID-11 (DUAS células encadeadas), busca de categoria e vínculos item↔categoria; `/segments` não existe mais.
        'POST /api/admin/therapeutic-catalogs/cascade → catalog_therapeutic_objectives:read+catalog_therapeutic_activities:read',
        'GET /api/admin/therapeutic-catalogs/icd-categories → catalog_therapeutic_objectives:read',
        'GET /api/admin/therapeutic-catalogs/specific-objectives/:itemId/categories → catalog_therapeutic_objectives:read',
        'POST /api/admin/therapeutic-catalogs/specific-objectives/:itemId/categories → catalog_therapeutic_objectives:update',
        'DELETE /api/admin/therapeutic-catalogs/specific-objectives/:itemId/categories/:code → catalog_therapeutic_objectives:update',
        'GET /api/admin/therapeutic-catalogs/activities/:itemId/categories → catalog_therapeutic_activities:read',
        'POST /api/admin/therapeutic-catalogs/activities/:itemId/categories → catalog_therapeutic_activities:update',
        'DELETE /api/admin/therapeutic-catalogs/activities/:itemId/categories/:code → catalog_therapeutic_activities:update',
        // Motivos de saída (migration 492) — kind fora do laço terapêutico, célula literal própria.
        'GET /api/admin/therapeutic-catalogs/service-exit-reasons → catalog_service_exit_reasons:read',
        'POST /api/admin/therapeutic-catalogs/service-exit-reasons → catalog_service_exit_reasons:create',
        'PATCH /api/admin/therapeutic-catalogs/service-exit-reasons/:itemId → catalog_service_exit_reasons:update',
        'GET /api/admin/therapeutic-catalogs/service-exit-reasons/options → patient_services:read',
        // Guardias predefinidas (migration 550, spec 074) — mesmo molde dos motivos de saída.
        'GET /api/admin/therapeutic-catalogs/service-shift-templates → catalog_service_shift_templates:read',
        'POST /api/admin/therapeutic-catalogs/service-shift-templates → catalog_service_shift_templates:create',
        'PATCH /api/admin/therapeutic-catalogs/service-shift-templates/:itemId → catalog_service_shift_templates:update',
        'GET /api/admin/therapeutic-catalogs/service-shift-templates/options → patient_services:read',
        // anacare-conferencia-de-horas, fase 1 (migration 437) — `anacare_hours:read` para ver
        // turno/horas/origem/status, `:validate` para validar (em lote), validar 1 turno e contestar.
        'GET /api/admin/anacare-hours/months/:month → anacare_hours:read',
        'GET /api/admin/anacare-hours/months/:month/patients/:patientId → anacare_hours:read',
        // spec 032 (exportação do financeiro): leitura + export, chamadas literais encadeadas.
        'GET /api/admin/anacare-hours/patients/:patientId/export → anacare_hours:read+anacare_hours:export',
        'POST /api/admin/anacare-hours/shifts/validate-batch → anacare_hours:validate',
        'POST /api/admin/anacare-hours/shifts/:shiftId/validate → anacare_hours:validate',
        'POST /api/admin/anacare-hours/shifts/:shiftId/contest → anacare_hours:validate',
        'POST /api/admin/anacare-hours/sync → anacare_hours:validate',
        'GET /api/admin/patients/:id/itinerary → patient_services:read', // cadeia Fase 7 — leitura do itinerário (D433/D434)
        'GET /api/admin/patients/:id/itinerary/events → patient_services:read', // D445.3 — "Próximos eventos/Substituição", leitura calculada
        'GET /api/admin/patients/:id/contracted-services/:sid/itinerary/changes → patient_services:read', // itinerario-trocas Fase 2 (C9) — registro de trocas, leitura
        'GET /api/admin/patients/kanban/services → patient_services:read', // cadeia Fase 8 — agregado do subcard (Plano B)
        'GET /api/admin/patients/:id/contracted-services/:sid/team → patient_services:read', // cadeia Fase 10 — quadro C (calculado)
        'POST /api/admin/patients/:id/contracted-services/:sid/team/reject → patient_service_team:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/team/revert → patient_service_team:update',
        'GET /api/admin/patients/:id/contracted-services/:sid/team/:workerId/contact → patient_services:read', // painel do prestador (D447) — contact log, leitura
        'POST /api/admin/patients/:id/contracted-services/:sid/team/:workerId/contact → patient_service_team:update', // painel do prestador (D447) — registra contato
        'GET /api/admin/patients/:id/contracted-services/:sid/allocation-options → patient_services:read', // cadeia Fase 11 — escritores do itinerário
        'POST /api/admin/patients/:id/contracted-services/:sid/itinerary/slots → patient_itinerary:update',
        'PATCH /api/admin/patients/:id/contracted-services/:sid/itinerary/slots/:slotId → patient_itinerary:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/itinerary/slots/:slotId/end → patient_itinerary:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/itinerary/slots/:slotId/allocations → patient_itinerary:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/itinerary/allocations/:allocationId/end → patient_itinerary:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/itinerary/allocations/:allocationId/replace → patient_itinerary:update', // D445.5 — reemplazo permanente
        'POST /api/admin/patients/:id/itinerary/assemble → patient_itinerary:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/itinerary/allocations/:allocationId/absences → patient_itinerary:update', // cadeia Fase 13 — substituição pontual
        'PATCH /api/admin/patients/:id/contracted-services/:sid/itinerary/absences/:absenceId/substitute → patient_itinerary:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/itinerary/absences/:absenceId/cancel → patient_itinerary:update',
        // spec 069 — pedido de substituição (parte dias): leituras em patient_services:read, pré-visão e criação em patient_itinerary:update.
        'GET /api/admin/patients/:id/contracted-services/:sid/substitution-requests → patient_services:read',
        'GET /api/admin/patients/:id/contracted-services/:sid/substitution-requests/outgoing-options → patient_services:read',
        'POST /api/admin/patients/:id/contracted-services/:sid/substitution-requests/preview → patient_itinerary:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/substitution-requests → patient_itinerary:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/substitution-requests/:rid/undo → patient_itinerary:update',
        'POST /api/admin/patients/:id/contracted-services/:sid/substitution-requests/:rid/cover → patient_itinerary:update',
        // spec 133 B2 — pedidos de turno da cuidadora: a leitura também é :update (a fila só serve a quem responde).
        'GET /api/admin/shift-change-requests → patient_itinerary:update',
        'POST /api/admin/shift-change-requests/:requestId/decline → patient_itinerary:update',
        'POST /api/admin/shift-change-requests/:requestId/release → patient_itinerary:update',
        // spec 134 — case number of each chat conversation; a read sent by POST.
        'POST /api/admin/chat/case-labels → patient_chat:join',
        'POST /api/admin/chat/participants → patient_chat:join',
        // spec 029 (prompts de IA editáveis) — as 6 rotas de `ai-prompts`.
        'GET /api/admin/ai-prompts → ai_prompt:read',
        'GET /api/admin/ai-prompts/:slug → ai_prompt:read',
        'POST /api/admin/ai-prompts/:slug/preview → ai_prompt:update',
        'POST /api/admin/ai-prompts/:slug/undo → ai_prompt:update',
        'POST /api/admin/ai-prompts/simulate-vacancy → ai_prompt:update', // T071
        'PUT /api/admin/ai-prompts/:slug → ai_prompt:update',
        // spec 078 (M3b-1) — a página de pedidos do Sol: ver (read) × aceitar/negar/descrever (decidir).
        'GET /api/admin/pedidos-ia → pedidos_ia:read',
        'GET /api/admin/pedidos-ia/contadores → pedidos_ia:read', // T094 (081)
        'GET /api/admin/pedidos-ia/:id → pedidos_ia:read',
        'POST /api/admin/pedidos-ia/:id/aceitar → pedidos_ia:decidir',
        'POST /api/admin/pedidos-ia/:id/descrever → pedidos_ia:decidir',
        'POST /api/admin/pedidos-ia/:id/negar → pedidos_ia:decidir',
        // ── spec 022 (chat interno por paciente + anexos + sino de notificações) ──
        // Conversa (Bloco 1/3, `adminConversationRoutes.ts`) — família `admin.patients`,
        // célula NOVA `patient_conversation:*` (D-07, migration 463).
        'DELETE /api/admin/patients/:id/conversation/messages/:mid → patient_conversation:delete',
        'GET /api/admin/patients/:id/conversation → patient_conversation:read',
        'GET /api/admin/patients/:id/conversation/files/:fileId/url → patient_conversation:read',
        'GET /api/admin/patients/:id/conversation/messages/:mid/replies → patient_conversation:read',
        'PATCH /api/admin/patients/:id/conversation/messages/:mid → patient_conversation:update',
        'POST /api/admin/patients/:id/conversation/files → patient_conversation:create',
        'POST /api/admin/patients/:id/conversation/messages → patient_conversation:create',
        'PUT /api/admin/patients/:id/conversation/read-mark → patient_conversation:read',
        // Aba "Documentos" do paciente (spec 031, `patientDocumentsRoutes.ts`) — família `admin.patients`,
        // células NOVAS `patient_document:*` (migration 497).
        'DELETE /api/admin/patients/:id/documents/:docId → patient_document:delete',
        'GET /api/admin/patients/:id/documents → patient_document:read',
        'GET /api/admin/patients/:id/documents/:docId/url → patient_document:read',
        'PATCH /api/admin/patients/:id/documents/:docId → patient_document:update',
        'POST /api/admin/patients/:id/documents → patient_document:create',
        // Diretório de staff (T127/T128, `adminStaffDirectoryRoutes.ts`) — família `admin.users`,
        // célula NOVA `staff_directory:read` (D-07, migration 463).
        'GET /api/admin/staff-directory → staff_directory:read',
        // Sino de notificações (Bloco 4/T405, `adminNotificationRoutes.ts`) — família
        // `admin.users`, célula NOVA `own_notifications:*`.
        'GET /api/admin/notifications → own_notifications:read',
        'GET /api/admin/notifications/unread-count → own_notifications:read',
        'POST /api/admin/notifications/:id/read → own_notifications:update',
        'POST /api/admin/notifications/read-all → own_notifications:update',
        // Presença/heartbeat (Rodada 2/R2-B, `adminPresenceRoutes.ts`, src/index.ts:451) —
        // família `admin.users`, célula NOVA `own_presence:update` (nasce concedida a todo
        // staff, mesma regra de `own_notifications`, D-07; migration 466).
        'POST /api/admin/me/presence → own_presence:update',
        // spec 049 F3 (aba Admissão): família admin.patients, 4 células literais nas 5 rotas (+1 da 050 F3 abaixo) (PR-8b: create/update, sem write).
        'GET /api/admin/patients/:id/admission-appointments → patient_admission:read',
        'GET /api/admin/admission/hosts → patient_admission:create',
        'POST /api/admin/patients/:id/admission-appointments → patient_admission:create',
        'POST /api/admin/patients/:id/admission-appointments/:apptId/cancel → patient_admission:update',
        'POST /api/admin/patients/:id/admission-appointments/:apptId/messages/:kind/resend → patient_admission:resend_message',
        // spec 050 F3 (ensaio pago, R-19): célula própria, só do Acesso Master.
        'POST /api/admin/patients/:id/admission-appointments/:apptId/paid-rehearsal → patient_admission:release_paid_rehearsal',
        // spec 050 F11 (reprocesso do resumo, R-38): célula própria, Master + Admisión y Supervisión.
        'POST /api/admin/patients/:id/admission-appointments/:apptId/summary-retry → patient_admission:retry_summary',
        // spec 049 F4 (vínculo do Tactiq): família admin.users, células own_* (o operador vê/vincula a PRÓPRIA conta).
        'GET /api/admin/me/tactiq-link → own_tactiq_link:read',
        'POST /api/admin/me/tactiq-link → own_tactiq_link:create',
        // spec 076: lista GLOBAL de enquadres (cross-vacante) — duas células encadeadas, `+` no inventário.
        'GET /api/admin/enquadre-events → enquadre_event:read+vacancy:read',
        // spec 052 (eventos de enquadre, `adminEnquadreEventRoutes.ts`): família admin.vacancies, células enquadre_event/enquadre_summary/enquadre_result.
        'GET /api/admin/vacancies/:vacancyId/enquadre-events → enquadre_event:read',
        'GET /api/admin/vacancies/:vacancyId/enquadre-events/:eventId → enquadre_event:read',
        'GET /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/summary/url → enquadre_summary:read',
        'GET /api/admin/vacancies/:vacancyId/enquadre-events/available-workers → enquadre_event:create',
        'GET /api/admin/vacancies/:vacancyId/enquadre-events/hosts → enquadre_event:create',
        'GET /api/admin/vacancies/:vacancyId/enquadre-events/hosts/:hostId/free-slots → enquadre_event:create',
        'POST /api/admin/vacancies/:vacancyId/enquadre-events → enquadre_event:create',
        'POST /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/cancel → enquadre_event:update',
        'POST /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/close → enquadre_result:update',
        'POST /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/participants → enquadre_event:update',
        'POST /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/participants/:participantId/remove → enquadre_event:update',
        'PUT /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/participants/:participantId/move → enquadre_result:update',
        // spec 055 (tela Entrevistadores, `adminInterviewHostRoutes.ts`): família admin.users, células interview_host:read|update (só Acesso Master).
        'GET /api/admin/interview-hosts → interview_host:read',
        'GET /api/admin/interview-hosts/candidates → interview_host:update',
        'POST /api/admin/interview-hosts → interview_host:update',
        'PATCH /api/admin/interview-hosts/:id → interview_host:update',
        // tactiq-vinculo-resiliente F5 (D16): "Licencia asignada", mesma célula de escrita (nenhuma célula nova).
        'POST /api/admin/interview-hosts/:id/tactiq-seat → interview_host:update',
        // acesso-do-cliente F1 (T111, `adminAreaMembershipRoutes.ts`): família admin.users, células area_membership:read|write.
        'GET /api/admin/area-memberships → area_membership:read',
        'GET /api/admin/area-memberships/people → area_membership:read',
        'GET /api/admin/area-memberships/people/by-email → area_membership:read',
        'POST /api/admin/area-memberships → area_membership:write',
        'POST /api/admin/area-memberships/:id/revoke → area_membership:write',
        // spec 077 (D795, `workerDeviceRoutes.ts`): família admin.workers, célula worker_device:revoke (nenhum grupo a recebe por migration).
        'GET /api/admin/workers/:workerId/device/status → worker_device:revoke',
        'POST /api/admin/workers/:workerId/device/revoke → worker_device:revoke',
        // spec 080 (scoreboard and escalations of the assistants, `adminAssistantsRoutes.ts`): families assistant_scoreboard/assistant_escalation, contract rotas-plataforma-novas.md.
        'GET /api/admin/assistants/scoreboard → assistant_scoreboard:read',
        // spec 085 (cardápio de campos da Maria, `adminAssistantsRoutes.ts`): contagens reusam as células de patient/vacancy/worker.
        'GET /api/admin/assistants/count/patients → patient:read',
        'GET /api/admin/assistants/count/vacancies → vacancy:read',
        'GET /api/admin/assistants/count/workers → worker:read',
        'POST /api/admin/assistants/escalations → assistant_escalation:register',
        // spec 086 (Luz prueba, `adminLuzPruebaRoutes.ts`): família admin.integrations, célula luz_prueba:chat (só Acesso Master).
        'POST /api/admin/luz-prueba/turn → luz_prueba:chat',
        // emenda 077 §6 (fila de revisão de presença, `adminPresenceReviewRoutes.ts`): família admin.patients, célula presence_exception:review (Master recebe pelo sync D338).
        'GET /api/admin/presence/review-queue → presence_exception:review',
        'POST /api/admin/presence/exceptions/:eventId/decision → presence_exception:review',
        // spec 126 F5 (ajuste de hora da coordenação, `adminPresenceTimeRoutes.ts`): família admin.patients, células presence_time:request (lança) e presence_time:decide (lê pendentes e decide).
        'GET /api/admin/presence-time/pending → presence_time:decide',
        'POST /api/admin/presence-time/adjustments → presence_time:request',
        'POST /api/admin/presence-time/adjustments/:id/decision → presence_time:decide',
        'GET /api/admin/presence-time/mirror/:occurrence → presence_time:decide',
        // spec 126 F10: turnos do prestador no dia (monta o ajuste "sin fila" sem digitar uuid) — mesma célula de quem lança.
        'GET /api/admin/presence-time/shifts → presence_time:request',
        // spec 126 F8 (fechar e reabrir o período da folha, `adminPayrollPeriodRoutes.ts`): família admin.patients, payroll_period:close fecha; payroll_period:reopen pede e aprova a reabertura.
        'POST /api/admin/presence-time/period/close → payroll_period:close',
        'POST /api/admin/presence-time/period/reopen/request → payroll_period:reopen',
        'POST /api/admin/presence-time/period/reopen/approve → payroll_period:reopen',
        // spec 126 F10: estado do período (proxy do attendance) — lê quem fecha; não há célula de leitura de período.
        'GET /api/admin/presence-time/period/state → payroll_period:close',
        // spec 082 (painel de custos, `adminCostsRoutes.ts`): família admin.integrations, célula platform_costs:read (só Acesso Master).
        'GET /api/admin/costs/overview → platform_costs:read',
      ].sort(),
    );
  });

  it('as isentas são as ONZE decididas, e nenhuma a mais', () => {
    // Eram três (D116). `GET /v1/me/authz` entrou na F3: ela é `self` como as
    // outras, mas mora em `/v1/`, fora dos `GOVERNED_PREFIXES` — nascia
    // `not_governed`, isto é, isenta SEM linha, invisível a este teste. Foi o
    // BLOCKER-1 do gate `revisao-pr`: a isenção tem de ser revisável, e é esta
    // linha que a torna. Desde 28/08 ela entra aqui pela MARCA da montagem
    // (`exemptHandler` em `meAuthzRoute.ts`), não por lista: tirar a marca faz
    // a rota sumir deste inventário e este caso acusa.
    // `PATCH /patients/:id/support-network` entrou no PR-1 (spec 018, ADR-1,
    // SUP-37): a rota da lista inteira virou 410 e não decide mais nada sobre
    // o dado — não há célula que faça sentido pedir para uma rota que só recusa.
    // `POST /patients/:id/activate` entrou no PR-6 (spec 018, ADR-5): mesmo
    // molde do support-network — a rota virou 410 puro (ACTIVATION_SPLIT),
    // substituída por `POST .../contracted-services/:sid/activate-recruitment`
    // (declarada com `patient_services:write`, não isenta).
    // As TRÊS `/v1/me/simulation*` entraram na spec 026 (D407, F2): mesma marca
    // (`exemptHandler` em `meSimulationRoute.ts`), mesmo motivo do `/v1/me/authz`
    // — self, versionado, fora dos `GOVERNED_PREFIXES`. O gate real de "só o
    // Acesso Master simula" mora no banco (`iam.start_group_simulation`, mig 458),
    // não numa célula desta lista.
    // `GET /api/admin/me/tactiq-link/callback` entrou na spec 049 (F4): o Tactiq redireciona o NAVEGADOR para o callback,
    // que não carrega Bearer. A isenção é a MARCA da montagem (`exemptHandler` em `tactiqLinkRoutes.ts`); a prova de
    // identidade é o `state` single-use criado pelo POST autenticado (`own_tactiq_link:create`), 10 min, ligado ao uid.
    // `GET /api/admin/assistants/reach` entered with spec 080 (contract rotas-plataforma-novas.md §1): a "self" route: it describes the actor itself to the
    // assistants service and resolves the cells in the handler (`req.permissionCells` only exists inside `perm.require`); the exemption is the mount MARK (`exemptHandler`).
    const isentas = inventario.governedRoutes.filter((r) => r.status === 'exempt');
    expect(isentas.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
      'DELETE /v1/me/simulation',
      'GET /api/admin/assistants/reach',
      'GET /api/admin/auth/profile',
      'GET /api/admin/me/tactiq-link/callback',
      'GET /v1/me/authz',
      'GET /v1/me/simulation/groups',
      'PATCH /api/admin/patients/:id/support-network',
      'POST /api/admin/auth/telemetry',
      'POST /api/admin/patients/:id/activate',
      'POST /api/admin/setup',
      'POST /v1/me/simulation',
    ]);
  });

  it('a lista de PENDENTES não tem entrada morta — rota que sumiu tem que sair da lista', async () => {
    const { PENDING_DECLARATIONS } = await import('@modules/identity');
    const vivasPendentes = new Set(
      inventario.governedRoutes.filter((r) => r.status === 'pending').map((r) => `${r.method} ${r.path}`),
    );
    const mortas = [...PENDING_DECLARATIONS].filter((chave) => !vivasPendentes.has(chave));
    expect(mortas).toEqual([]);
  });

  it('🎉 a dívida de rollout ZEROU — a task 3.5 terminou', () => {
    const pendentes = inventario.governedRoutes.filter((r) => r.status === 'pending');
    // Teto: 141 depois de `admin.users`, 120 depois de `admin.patients`, 89
    // depois de `admin.workers`. Cada família nova baixa este número no MESMO
    // PR em que declara.
    //
    // ⚠️ ÚNICA VEZ em que este teto SUBIU: 89 → 99 (19/08). Não foi dívida
    // acrescentada — foi a MEDIÇÃO que ficou mais larga. As 10 rotas de staff do
    // `workerEncuadreRoutes` sempre estiveram sem declaração; elas viviam fora
    // de `GOVERNED_PREFIXES` e por isso não apareciam aqui. Ao entrarem no
    // perímetro por nome (`GOVERNED_ROUTES`), passaram a ser contadas. Número
    // maior e verdadeiro vale mais que número menor e cego. Depois de
    // `admin.vacancies` (45): 54. Depois de `analytics`+`recruitment` (26): 28. Depois do A4 (9): 19. Depois do A5 (9): 10. Depois do A6 (10): **ZERO**.
    // Daqui em diante o teste é de INVARIANTE, não de teto: rota administrativa
    // nova nasce `undeclared` e o e2e acima já a pega. Só com esta lista vazia é
    // que o A7 pode ligar `PERMISSION_CATALOG_SYNC_ENABLED`.
    expect(pendentes).toEqual([]);
  });

  it('as 10 rotas de encuadre fora do prefixo estão DENTRO do perímetro (não `not_governed`)', () => {
    // O que este caso protege: elas entraram por NOME. Se alguém remover uma
    // linha de `GOVERNED_ROUTES`, a rota volta a sumir do inventário em
    // silêncio — e sumir é exatamente o modo de falha que criou o achado.
    const encuadre = [
      'GET /api/workers/status-dashboard',
      'GET /api/workers/by-status/:status',
      'PUT /api/workers/:id/status',
      'PUT /api/workers/:id/occupation',
      'GET /api/workers/docs-expiring',
      'PUT /api/workers/:id/doc-expiry',
      'GET /api/workers/:id/encuadres',
      'GET /api/workers/:id/cases',
      'GET /api/cases/:caseNumber/encuadres',
      'GET /api/cases/:caseNumber/workers',
    ];
    const vistas = new Map(
      inventario.governedRoutes.map((r) => [`${r.method} ${r.path}`, r.status]),
    );
    // Desde o A6 elas são `declared` (antes eram `pending`). O que este caso
    // protege segue igual: se alguém remover uma linha de `GOVERNED_ROUTES`, a
    // rota some do inventário em silêncio — e sumir é o modo de falha original.
    expect(encuadre.map((chave) => `${chave} → ${vistas.get(chave) ?? 'FORA DO INVENTÁRIO'}`)).toEqual(
      encuadre.map((chave) => `${chave} → declared`),
    );
  });

  /**
   * As CINCO células do seed da 206 que nenhuma rota declara — e que por isso o
   * sync do catálogo (A7) vai descontinuar. O catálogo é DERIVADO do código
   * (D115): célula que nenhuma rota exige é promessa que o sistema não cumpre.
   *
   * ⚠️ Elas NÃO são equivalentes entre si, e a diferença é o que este caso
   * registra:
   *   · `upload:read`, `upload:write` — a D116 já as declarou deprecated;
   *   · `analytics:export`, `worker:delete` — órfãs de verdade, descontinuar de
   *     propósito (decisão do Gabriel, 20/08); ninguém as usa, nem o frontend;
   *   · `permission_management:read` — **NÃO é órfã.** `iam.query_audit`
   *     (mig 280:143) levanta `42501` sem ela, e o painel do grupo 4 (tasks 4.1,
   *     4.8, 4.10) é quem vai declará-la. É por causa dela que o A7 espera a
   *     Fase B: descontinuá-la antes do painel mataria a leitura da trilha de
   *     auditoria para todo mundo, inclusive o Acesso Master.
   *
   * Este caso existe para que a decisão seja REVERSÍVEL COM AVISO: declarar uma
   * rota com qualquer uma delas deixa isto vermelho, e a pessoa descobre que
   * precisa contar com o `'revived'` do sync (o upsert limpa `deprecated_at`).
   *
   * ⚠️ ORÁCULO: a fonte aqui é `declaredCells(scanExpressRouter(app))` — a
   * varredura INTEIRA —, e **não** `inventario.governedRoutes`. O sync consome a
   * varredura inteira, então uma célula declarada em rota FORA do perímetro
   * (`/api/workers/me/*`, `/mcp/v1/*`, webhook) seria revivida no catálogo dos
   * ambientes implantados sem este caso notar. Usar `governedRoutes` aqui
   * derrotaria o próprio propósito do teste.
   */
  it('as 4 células do seed que NENHUMA rota declara — as que o A7 descontinua', () => {
    // `declaredCells` (não `governedRoutes`) é a varredura INTEIRA — a MESMA
    // fonte que o sync consome. Ver o comentário no endpoint.
    // `permission_management:read` SAIU desta lista em 28/08: a F3 (família
    // `admin.permissions`, 6 rotas) passou a declará-la — é o `'revived'` do
    // sync acontecendo, exatamente como o comentário acima previa. Este caso
    // ficou vermelho na base por isso (achado #1 da task 004).
    const declaradas = new Set(inventario.declaredCells);

    expect(
      ['upload:read', 'upload:write', 'analytics:export', 'worker:delete'].filter((celula) => declaradas.has(celula)),
    ).toEqual([]);
  });

  it('as rotas do PRESTADOR seguem FORA do perímetro — o que a lista nomeada preserva', () => {
    // A alternativa descartada (ampliar `GOVERNED_PREFIXES` para `/api/workers/`)
    // teria trazido estas para dentro, cada uma precisando de EXEMPT. Uma
    // esquecida = app do candidato em 403 no dia da virada.
    const doPrestador = inventario.governedRoutes.filter((r) => r.path.startsWith('/api/workers/me'));
    expect(doPrestador).toEqual([]);
  });
});
