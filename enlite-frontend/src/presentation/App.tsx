import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom';
import { ProtectedRoute } from './components/features/auth/ProtectedRoute';
import { RootEntryGuard } from './components/features/auth/RootEntryGuard';
import { LoginPage } from './pages/LoginPage';
import { RoleBasedHome } from './pages/home/RoleBasedHome';
import { RegisterPage } from './pages/RegisterPage';
import { CompleteWhatsappPage } from './pages/CompleteWhatsappPage';
import { WorkerProfilePage } from './pages/WorkerProfilePage';
import { AdminErrorBoundary } from './components/features/admin/AdminErrorBoundary';
import { FeatureRouteGate } from './components/features/access';
import { RouteErrorBoundary } from './components/RouteErrorBoundary';
import { CrashNow } from './components/RouteErrorBoundary/__CrashNow';
import { lazyWithRetry } from './utils/lazyWithRetry';
import { ChatDocumentBoundary } from './components/features/chat/ChatDocumentBoundary';

// Import direto — páginas e layout carregam junto com o bundle admin
import { AdminLayout } from './components/templates/AdminLayout/AdminLayout';
import { AdminLoginRedirect } from './components/features/admin/AdminLoginRedirect';
import { AuthActionPage } from './pages/auth/AuthActionPage';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { NoAccessPage } from './pages/NoAccessPage';
import { WorkerAccountCheckPage } from './pages/WorkerAccountCheckPage';
import { WORKER_ACCOUNT_CHECK_ROUTE } from './utils/workerInitOutcome';
import { AdminUsersPage } from './pages/admin/AdminUsersPage';
import { AdminHomeRedirect } from './components/features/admin/AdminHomeRedirect';
import { AccessPage, AreaMembershipsPage, GroupDetailPage, CountryFeaturesPage, PermissionHistoryPage } from './pages/admin/access';
import { PedidosIaPage } from './pages/admin/pedidos-ia';
import { PresenceReviewPage } from './pages/admin/presence-review';
import { ShiftChangeRequestsPage } from './pages/admin/shift-change-requests/ShiftChangeRequestsPage';
import { CustosPage } from './pages/admin/custos';
import { AdminVacanciesPage } from './pages/admin/AdminVacanciesPage';
import { ManagementDashboardPage } from './pages/admin/ManagementDashboardPage';
import { AdminWorkersPage } from './pages/admin/AdminWorkersPage';
import { AdminPatientsPage } from './pages/admin/AdminPatientsPage';
import AnaCareHoursPage from './pages/admin/AnaCareHoursPage';
import AnaCareHoursPatientPage from './pages/admin/AnaCareHoursPatientPage';
import VacancyDetailPage from './pages/admin/VacancyDetailPage';
import VacancyInvitePage from './pages/admin/VacancyInvite/VacancyInvitePage';
import DraftVacancyPage from './pages/admin/DraftVacancyPage';
import CreateVacancyPage from './pages/admin/CreateVacancyPage';
import TalentumConfigPage from './pages/admin/TalentumConfigPage';
import WorkerDetailPage from './pages/admin/WorkerDetailPage';
import PatientDetailPage from './pages/admin/PatientDetailPage';
import { PatientKanbanPage } from './pages/admin/PatientKanbanPage';
import { AdminMapPage } from './pages/admin/AdminMapPage/AdminMapPage';
import { PendingAddressReviewPage } from './pages/admin/PendingAddressReviewPage';
import { BlockedAttemptsPage } from './pages/admin/BlockedAttemptsPage';
import TagCatalogPage from './pages/admin/TagCatalogPage';
import InterviewHostsPage from './pages/admin/InterviewHostsPage';
import AdminEnquadresPage from './pages/admin/AdminEnquadresPage';
import { FunnelStageMessagesPage } from './pages/admin/FunnelStageMessagesPage';
import { AiPromptsPage } from './pages/admin/AiPromptsPage/AiPromptsPage';
import { TemplateCatalogPage } from './pages/admin/TemplateCatalogPage';
import { TemplateCatalogDetailPage } from './pages/admin/TemplateCatalogDetailPage';
import { TemplateDraftsPage } from './pages/admin/TemplateDraftsPage';
import PatientChatRolesPage from './pages/admin/PatientChatRolesPage';
import InsuranceProvidersPage from './pages/admin/InsuranceProvidersPage';
import InsuranceProviderDetailPage from './pages/admin/InsuranceProviderDetailPage/InsuranceProviderDetailPage';
import TherapeuticCatalogPage from './pages/admin/TherapeuticCatalogPage/TherapeuticCatalogPage';
import PresentationInvitePage from './pages/admin/PresentationInvitePage';
import { RedirectKeepingSearch } from './components/shared/RedirectKeepingSearch';
import MyProfilePage from './pages/admin/MyProfilePage/MyProfilePage';
import { DedupCenterPage } from './pages/admin/DedupCenterPage/DedupCenterPage';
import { NewVersionBanner } from './components/molecules/NewVersionBanner/NewVersionBanner';
import { Toaster } from './components/molecules/Toaster';
import { InviteProgressPanel } from './components/features/admin/VacancyMatch/InviteProgressPanel';
import { GroupSimulationBanner } from './components/features/access/GroupSimulationBanner';
import { GroupSimulationSelect } from './components/features/access/GroupSimulationSelect';
import { GroupSwitchOverlay } from './components/features/access/GroupSwitchOverlay';
import { useAdminAuthStore } from './stores/adminAuthStore';
import { shouldShowWelcomeNoGroup } from '@domain/entities/Authz';

// Lazy-loaded pages — com retry automático para falhas de chunk após deploy
const PublicVacancyPage = lazyWithRetry(() => import('./pages/public/PublicVacancyPage'));
const PrescreeningPage = lazyWithRetry(() => import('./pages/public/PrescreeningPage'));
// Public B2C patient intake (Task 2) — no auth, outside the admin shell.
// Same page, parametrized by country; wrapped so each lazy module is a
// zero-arg component (the prop is bound here) and keeps chunk-retry.
const ChatPage = lazyWithRetry(() => import('./pages/admin/chat/ChatPage').then(m => ({ default: m.ChatPage })));
const AdmisionArPage = lazyWithRetry(() =>
  import('./pages/public/AdmisionPage').then((m) => ({
    default: () => <m.default country="AR" />,
  })),
);
const AdmisionBrPage = lazyWithRetry(() =>
  import('./pages/public/AdmisionPage').then((m) => ({
    default: () => <m.default country="BR" />,
  })),
);
// Mantém lazy — são a fronteira worker/admin; carregados uma única vez
const AdminProtectedRoute = lazy(() => import('./components/features/admin/AdminProtectedRoute').then(m => ({ default: m.AdminProtectedRoute })));

const AdminFallback = () => (
  <div className="min-h-screen flex items-center justify-center bg-background">
    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
  </div>
);

/**
 * Alias EN → ES para a rota pública de vaga.
 * O link correto é /vacantes/:id (espanhol). Mensagens disparadas antes do fix
 * no backend (VacancyAutoInviteHandler) saíram com /vacancies/:id em inglês e
 * caíam em tela branca. Este redirect resgata esses links já enviados,
 * preservando id e query string.
 */
export function VacancyEnAliasRedirect() {
  const { id } = useParams();
  const { search } = useLocation();
  // Limpa ponto/espaço no fim — links pré-migration 178/210 saíram como
  // /vacancies/<id>. (autolink do WhatsApp colava o ponto na URL).
  const cleanId = (id ?? '').replace(/[.\s]+$/, '');
  return <Navigate to={`/vacantes/${cleanId}${search}`} replace />;
}

/**
 * F3 (spec 026) — acima de `AdminProtectedRoute` de propósito: o banner
 * precisa aparecer POR CIMA de qualquer coisa que a rota decida renderizar
 * embaixo, inclusive a `WelcomeNoGroupPage` (História 2).
 *
 * ACHADO (23/09): `WelcomeNoGroupPage` substitui `children` inteiro em
 * `AdminProtectedRoute` — não é um card dentro do `AdminLayout`, então o
 * `AppSidebar`/rodapé (onde mora o `GroupSimulationSelect`) NUNCA monta
 * nessa tela. Sem isto aqui, quem está simulando um grupo com zero células
 * cairia na tela "sem grupo" sem NENHUM jeito de encerrar a simulação. Por
 * isso este overlay recalcula `shouldShowWelcomeNoGroup` (mesma função pura
 * do gate) e, só nesse caso, monta o `Select`/botão de sair também aqui.
 */
export function GroupSimulationOverlay() {
  const authz = useAdminAuthStore((s) => s.authz);
  const authzStatus = useAdminAuthStore((s) => s.authzStatus);
  const semGrupo = shouldShowWelcomeNoGroup(authz, authzStatus);

  return (
    <>
      <GroupSimulationBanner />
      <GroupSwitchOverlay />
      {semGrupo && (
        <div className="fixed top-2 right-2 z-50" data-testid="group-simulation-select-welcome-overlay">
          <GroupSimulationSelect />
        </div>
      )}
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <RootEntryGuard />
      <NewVersionBanner />
      <Toaster />
      <InviteProgressPanel />
      <ChatDocumentBoundary><Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/no-access" element={<NoAccessPage />} />
        <Route path={WORKER_ACCOUNT_CHECK_ROUTE} element={<WorkerAccountCheckPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/complete-whatsapp" element={<CompleteWhatsappPage />} />
        <Route path="/auth/action" element={<AuthActionPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route
          path="/vacantes/:id"
          element={
            <Suspense fallback={<AdminFallback />}>
              <PublicVacancyPage />
            </Suspense>
          }
        />
        <Route
          path="/vacantes/:id/prescreening"
          element={
            <Suspense fallback={<AdminFallback />}>
              <RouteErrorBoundary>
                <PrescreeningPage />
              </RouteErrorBoundary>
            </Suspense>
          }
        />
        {/* Alias EN → ES: resgata links antigos enviados como /vacancies/:id */}
        <Route path="/vacancies/:id" element={<VacancyEnAliasRedirect />} />
        {/* Public patient intake (Task 2) — country-parametrized native scheduler.
            AR → es, BR → pt-BR (page forces its own language). The WP
            /registrar/admisión iframe points at the country-specific route. */}
        <Route
          path="/admission-ar"
          element={
            <Suspense fallback={<AdminFallback />}>
              <RouteErrorBoundary>
                <AdmisionArPage />
              </RouteErrorBoundary>
            </Suspense>
          }
        />
        <Route
          path="/admission-br"
          element={
            <Suspense fallback={<AdminFallback />}>
              <RouteErrorBoundary>
                <AdmisionBrPage />
              </RouteErrorBoundary>
            </Suspense>
          }
        />
        {/* Compat alias: the original /admision now points at AR. */}
        <Route path="/admision" element={<Navigate to="/admission-ar" replace />} />
        <Route
          path="/worker-registration"
          element={<Navigate to="/worker/profile" replace />}
        />
        <Route
          path="/worker/profile"
          element={
            <ProtectedRoute redirectTo="/login?next=/worker/profile">
              <RouteErrorBoundary>
                <WorkerProfilePage />
              </RouteErrorBoundary>
            </ProtectedRoute>
          }
        />
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <RouteErrorBoundary>
                <RoleBasedHome />
              </RouteErrorBoundary>
            </ProtectedRoute>
          }
        />
        {/* Rota de crash — só disponível em DEV para validação visual do ErrorBoundary */}
        {import.meta.env.DEV && (
          <Route
            path="/__error-test"
            element={
              <RouteErrorBoundary>
                <CrashNow />
              </RouteErrorBoundary>
            }
          />
        )}

        {/* Admin module — lazy-loaded, isolated from worker module */}
        {/* Login único: a rota legada só redireciona para /login?next=… */}
        <Route path="/admin/login" element={<AdminLoginRedirect />} />
        {/* Nested routes — AdminLayout is the persistent shell */}
        <Route
          path="/admin"
          element={
            <AdminErrorBoundary>
              <Suspense fallback={<AdminFallback />}>
                <GroupSimulationOverlay />
                <AdminProtectedRoute>
                  <AdminLayout />
                </AdminProtectedRoute>
              </Suspense>
            </AdminErrorBoundary>
          }
        >
          <Route index element={<AdminHomeRedirect />} />
          <Route path="users" element={<AdminUsersPage />} />
          {/* B2 (D268) — cada rota de tela `screen:*` envolvida por `FeatureRouteGate`:
              desligada no país do ator → redireciona a `/admin` (mesma postura que
              `AccessGate` já usa para `hidden`). `tags`/`patient-chat-roles`/`dedup`
              não têm chave `screen:*` no manifest — ficam de fora. */}
          <Route path="vacancies" element={<FeatureRouteGate feature="screen:vacancies"><AdminVacanciesPage /></FeatureRouteGate>} />
          {/* D425 item 4 (Fase 3, 24/09) — "Nueva" sai temporariamente: vacante nasce só do
              serviço contratado. Esconder só o botão deixaria a porta aberta por URL — a
              rota redireciona direto, sem passar pelo wizard em modo criação. Mantém
              `FeatureRouteGate feature="screen:vacancies"` (a mesma chave de antes) por
              paridade com `screenFeatureMap.ts`/`screenFeatureMap.test.ts` (B1/D268) — a
              rota continua listada lá, só o destino mudou. */}
          <Route path="vacancies/new" element={<FeatureRouteGate feature="screen:vacancies"><Navigate to="/admin/vacancies" replace /></FeatureRouteGate>} />
          <Route path="vacancies/pending-address-review" element={<FeatureRouteGate feature="screen:vacancies"><PendingAddressReviewPage /></FeatureRouteGate>} />
          <Route path="vacancies/:id/edit" element={<FeatureRouteGate feature="screen:vacancies"><CreateVacancyPage /></FeatureRouteGate>} />
          <Route path="vacancies/:id/talentum" element={<FeatureRouteGate feature="screen:talentum"><TalentumConfigPage /></FeatureRouteGate>} />
          {/* Fase 2 (`completar-vacante-em-rascunho`): tela própria, somente leitura, para vaga
              em rascunho — o detalhe (`vacancies/:id`) redireciona pra cá quando `is_draft`. */}
          <Route path="vacancies/:id/borrador" element={<FeatureRouteGate feature="screen:vacancies"><DraftVacancyPage /></FeatureRouteGate>} />
          <Route path="vacancies/:id/match" element={<FeatureRouteGate feature="screen:vacancies"><VacancyInvitePage /></FeatureRouteGate>} />
          <Route path="vacancies/:id" element={<FeatureRouteGate feature="screen:vacancies"><VacancyDetailPage /></FeatureRouteGate>} />
          <Route path="dashboard" element={<FeatureRouteGate feature="screen:management-dashboard"><ManagementDashboardPage /></FeatureRouteGate>} />
          <Route path="recruitment/blocked-attempts" element={<FeatureRouteGate feature="screen:funnel"><BlockedAttemptsPage /></FeatureRouteGate>} />
          <Route path="workers" element={<FeatureRouteGate feature="screen:workers"><AdminWorkersPage /></FeatureRouteGate>} />
          <Route path="workers/:id" element={<FeatureRouteGate feature="screen:workers"><WorkerDetailPage /></FeatureRouteGate>} />
          <Route path="patients" element={<FeatureRouteGate feature="screen:patients"><AdminPatientsPage /></FeatureRouteGate>} />
          <Route path="patients/kanban" element={<FeatureRouteGate feature="screen:patients"><PatientKanbanPage /></FeatureRouteGate>} />
          <Route path="patients/:id" element={<FeatureRouteGate feature="screen:patients"><PatientDetailPage /></FeatureRouteGate>} />
          <Route path="anacare/horas" element={<FeatureRouteGate feature="screen:ana-care"><AnaCareHoursPage /></FeatureRouteGate>} />
          <Route path="anacare/horas/:patientId" element={<FeatureRouteGate feature="screen:ana-care"><AnaCareHoursPatientPage /></FeatureRouteGate>} />
          {/* `/admin/mapa` (main, 05/09) não tem chave `screen:*` no manifest — fica sem FeatureRouteGate, como tags/dedup. */}
          <Route path="mapa" element={<AdminMapPage />} />
          <Route path="tags" element={<TagCatalogPage />} />
          <Route path="entrevistadores" element={<InterviewHostsPage />} />
          {/* Spec 076: lista global de enquadres. Sem chave `screen:*` nem FeatureRouteGate (FR-03): a trava é a das duas células, na página. */}
          <Route path="enquadres" element={<AdminEnquadresPage />} />
          <Route path="mensajes-por-etapa" element={<FunnelStageMessagesPage />} />
          <Route path="prompts-ia" element={<AiPromptsPage />} />
          <Route path="plantillas" element={<TemplateCatalogPage />} />
          <Route path="plantillas/registrar" element={<TemplateDraftsPage />} />
          {/* Depois de "registrar", senão o literal seria capturado pelo :slug. */}
          <Route path="plantillas/:slug" element={<TemplateCatalogDetailPage />} />
          <Route path="patient-chat-roles" element={<PatientChatRolesPage />} />
          {/* Spec 058: cadastro da obra social (lista + página de cartões). Sem chave `screen:*`: gateada pelas células próprias
              (`catalog_insurance_providers:*` etc.), não por país (a obra social atende AR e BR). */}
          <Route path="obras-sociales" element={<InsuranceProvidersPage />} />
          <Route path="obras-sociales/:code" element={<InsuranceProviderDetailPage />} />
          {/* Spec 017: uma TELA por catálogo do projeto terapêutico (célula própria cada); sem `screen:*` no manifest, como patient-chat-roles. */}
          <Route path="catalogos/objetivos-especificos" element={<TherapeuticCatalogPage kind="specific-objectives" />} />
          <Route path="catalogos/actividades" element={<TherapeuticCatalogPage kind="activities" />} />
          <Route path="catalogos/motivos-de-salida" element={<TherapeuticCatalogPage kind="service-exit-reasons" />} />
          <Route path="catalogos/guardias" element={<TherapeuticCatalogPage kind="service-shift-templates" />} />
          <Route path="invitacion-presentacion" element={<PresentationInvitePage />} />
          {/* Perfil da conta logada (Identidade · Tactiq · Idioma · Accesos · Sair). Sem chave `screen:*`: é a conta do
              próprio operador, não uma tela por país. A seção Tactiq herda a célula própria `own_tactiq_link` (spec 049, F7). */}
          <Route path="mi-cuenta" element={<MyProfilePage />} />
          {/* A rota antiga vira redirect: o aviso no sino e a volta do OAuth do Tactiq ainda apontam para ela, e a query
              (`?tactiq=linked|error`) tem de sobreviver para o banner do retorno aparecer. */}
          <Route path="mi-cuenta/tactiq" element={<RedirectKeepingSearch to="/admin/mi-cuenta" />} />
          <Route path="dedup" element={<DedupCenterPage />} />
          {/* Spec 078 (M3b-1): pedidos do Sol. Sem chave `screen:*` nem FeatureRouteGate: a trava é a célula `pedidos_ia:read`, na página. */}
          <Route path="pedidos-ia" element={<PedidosIaPage />} />
          {/* Emenda 077 §6: fila de revisão de presença da coordenação. Sem chave `screen:*`: a trava é a célula `presence_exception:review`, na página e na API (sem a célula, "Sin acceso"). */}
          <Route path="presencia/revision" element={<PresenceReviewPage />} />
          {/* Spec 133 (B2): the caregivers' shift change requests. No `screen:*` key: the lock is the cell `patient_itinerary:update`, on the page and on the API. */}
          <Route path="turnos/pedidos" element={<ShiftChangeRequestsPage />} />
          {/* Spec 134: staff chat, locked by the cell `patient_chat:join`. Lazy, so the chat stays out of the main bundle. */}
          <Route path="chat" element={<Suspense fallback={<AdminFallback />}><ChatPage /></Suspense>} />
          {/* Spec 082 (painel de custos): só pela URL, SEM item de menu (DF-2). A trava é a célula `platform_costs:read`, na página e na API. */}
          <Route path="custos" element={<CustosPage />} />
          {/* Painel de acessos — cada página se fecha sozinha em `permission_management:read` (AccessGate). */}
          <Route path="access" element={<FeatureRouteGate feature="screen:access-permissions"><AccessPage /></FeatureRouteGate>} />
          {/* Aba "Vínculos de área": a guarda é `area_membership:read` (AccessGate com tab) — quem só tem ela entra só aqui. */}
          <Route path="access/area-memberships" element={<FeatureRouteGate feature="screen:access-permissions"><AreaMembershipsPage /></FeatureRouteGate>} />
          <Route path="access/groups/:id" element={<FeatureRouteGate feature="screen:access-permissions"><GroupDetailPage /></FeatureRouteGate>} />
          <Route path="access/features" element={<FeatureRouteGate feature="screen:access-permissions"><CountryFeaturesPage /></FeatureRouteGate>} />
          {/* Histórico de mudanças de permissão — substitui a Auditoría ALLOW/DENY (mesma URL, mesma célula). */}
          <Route path="access/audit" element={<FeatureRouteGate feature="screen:access-permissions"><PermissionHistoryPage /></FeatureRouteGate>} />
        </Route>
        {/* Catch-all: rota desconhecida redireciona para home */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes></ChatDocumentBoundary>
    </BrowserRouter>
  );
}
