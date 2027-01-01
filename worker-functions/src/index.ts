// ── Global error handlers (must be registered before any other code) ──────────
// Prevents unhandled promise rejections (e.g. google-auth-library background
// retries in environments without ADC) from crashing the process.
// In production these are logged; orchestrators (Cloud Run) handle restarts.
import { reportError } from './shared/logging/ErrorReporter';

process.on('unhandledRejection', (reason: unknown, promise: Promise<unknown>) => {
  reportError(
    reason instanceof Error ? reason : new Error(String(reason)),
    { source: 'unhandledRejection', promise: String(promise) },
  );
});

process.on('uncaughtException', (err: Error) => {
  reportError(err, { source: 'uncaughtException' });
  process.exit(1);
});

import express, { Request, Response, RequestHandler } from 'express';
import { AnaCareHoursController, createAnaCareHoursRoutes, AnaCareHoursSyncController, createAnaCareHoursSyncAdminRoutes, createAnaCareHoursSyncInternalRoutes } from '@modules/anacare-hours';
import { corsMiddleware } from '@shared/http/corsConfig';
import { routeOwnership, loadRouteOwnership, upstreamUrlFromEnv } from '@shared/http/routeOwnership';
import rateLimit from 'express-rate-limit';
import { WorkerControllerV2, JobsController, WorkerDocumentsMeController, AdminWorkerDocumentsController, WorkerAdditionalDocsMeController, WorkerProfilePhotoMeController, AdminAdditionalDocsController, createAdminWorkerDocumentsRoutes, createWorkerDocumentsRoutes } from '@modules/worker';
import { JobScraperService } from '@modules/worker/infrastructure/scraper/JobScraperService';
import { appChannel } from '@modules/worker/interfaces/middleware/appChannel';
import {
  AdminPatientsController,
  AdminPatientChatIdsController,
  AdminPatientChatRolesController,
  AdminPatientsMapController,
  AdminPatientAddressesController,
  AdminInsuranceProvidersController,
  AdminPatientContractedServicesController,
  buildAdminTherapeuticProjectsController,
  createAdminTherapeuticProjectsRoutes,
  createAdminDailyReportRoutes,
  buildAdminDailyReportController,
  AdminServiceTeamController,
  createAdminServiceTeamRoutes,
  AdminServiceTeamContactController,
  createAdminServiceTeamContactRoutes,
  AdminItineraryWriteController,
  createAdminItineraryWriteRoutes,
  AdminItineraryChangesController,
  createAdminItineraryChangesRoutes,
  AdminSubstitutionRequestController,
  createAdminSubstitutionRequestRoutes,
  TherapeuticContactRemindersInternalController,
  createTherapeuticContactRemindersInternalRoutes,
  ItineraryDailyInternalController,
  createItineraryDailyInternalRoutes,
  PresenceAlertsInternalController,
  DailyReportPendingAlertsInternalController,
  mountDailyReportPendingAlertsInternal,
  PresenceReviewController,
  createAdminPresenceReviewRoutes,
  PresenceTimeController,
  createAdminPresenceTimeRoutes,
  PayrollPeriodController,
  createAdminPayrollPeriodRoutes,
  createPresenceAlertsInternalRoutes,
  createAdminPatientsRoutes,
  createAdminInsuranceRoutes,
  AdminInsuranceProviderContactsController,
  AdminInsuranceContractsController,
  AdminContractedServiceContractLinkController,
  PublicLeadsController,
  createAdminPatientPhotoRoutes,
} from '@modules/case';
import { WorkerItineraryMeController } from '@modules/case/interfaces/controllers/WorkerItineraryMeController';
import { buildWorkerDailyReportController } from '@modules/case/interfaces/controllers/buildWorkerDailyReportController';
import { buildWorkerShiftChangeRequestController } from '@modules/case/interfaces/controllers/buildWorkerShiftChangeRequestController';
import { buildDailyWorkerNotices, buildWorkerNoticesMeController } from '@modules/worker/interfaces/controllers/buildWorkerNotices';
import { ShiftChangeReviewController } from '@modules/case/interfaces/controllers/ShiftChangeReviewController';
import { createAdminShiftChangeRequestRoutes } from '@modules/case/interfaces/routes/adminShiftChangeRequestRoutes';
import { ChatCaseLabelsController } from '@modules/chat-group/interfaces/ChatCaseLabelsController';
import { createAdminChatRoutes } from '@modules/chat-group/interfaces/adminChatRoutes';
import { WorkerJobsByRadiusController } from '@modules/matching/interfaces/controllers/WorkerJobsByRadiusController';
import { createAdminConversationRoutes } from '@modules/conversation/interfaces/routes/adminConversationRoutes';
import { createPatientDocumentsRoutes } from '@modules/patient-documents/interfaces/routes/patientDocumentsRoutes';
import { createAdminNotificationRoutes } from '@modules/inapp-notification/interfaces/routes/adminNotificationRoutes';
import { AdminPatientDiagnosesController } from '@modules/diagnosis/interfaces/controllers/AdminPatientDiagnosesController';
import { AdminTerminologySearchController } from '@modules/terminology/interfaces/controllers/AdminTerminologySearchController';
import { UserController, resolveCountryScope, sealUnclassifiedRoutes, createAdminRecordCountryScopeRoutes } from '@modules/identity';
import { AdminController, GoogleIdentityService, createAuthTelemetryRoutes, createAdminUsersRoutes, createAdminStaffDirectoryRoutes, createAdminAreaMembershipRoutes, AreaMembershipController, createAdminWorkerDeviceRoutes, createWorkerDeviceServiceRoutes, WorkerDeviceController, FcmPushSender, FcmReminderPushSender, KmsTokenCipher, requireWorkerDeviceService, createChatPushRoutes, requireChatPushService, ChatPushController, createPermissionPanelRoutes, createPermissionPanelWriteRoutes, principalUid } from '@modules/identity';
import { createAdminPresenceRoutes } from '@modules/presence';
import { routeClass, markRouteClass, createMeAuthzRouter, createMeSimulationRouter, ENLITE_TENANT_ID } from '@modules/identity/permissions';
import {
  AuthMiddleware,
  MultiAuthService,
  SimplifiedAuthorizationEngine,
  CerbosAuthorizationAdapter,
  GroupPermissionEngine,
  mockAuthMiddleware,
  createMockAuthEndpoints,
} from '@modules/identity';
import { createClientPolicyEngine } from '@modules/identity/clientAuthorization/createClientPolicyEngine';
import { StaffOrClientEngine, staffGroupGoverns } from '@modules/identity/clientAuthorization/StaffOrClientEngine';
import { EncuadreController, VacanciesController, VacancyTalentumController, VacancyMatchController, WJAFunnelController, WJAFunnelTableController, EncuadreDashboardController, AnalyticsController, VacancyCrudController, PublicVacancyController, WorkerApplicationsController, MyEnquadresController, MyOpenPrescreeningController, VacancyAddressReviewController, PublicJobsController, AdmissionSchedulingController } from '@modules/matching';
import { AdminWorkersController, AdminWorkerTestFlagController, AdminWorkerProfileController, AdminWorkerServiceAreaController, createAdminWorkerRoutes } from '@modules/worker';
import { AdminWorkersAuxController } from './modules/worker/interfaces/controllers/AdminWorkersAuxController';
import { AdminWorkersMapController } from './modules/worker/interfaces/controllers/AdminWorkersMapController';
import { AdminTagCatalogController } from './modules/worker/interfaces/controllers/AdminTagCatalogController';
import { WorkerTimelineController } from './modules/worker/interfaces/controllers/WorkerTimelineController';
import { MessageTemplateRepository } from '@modules/notification/infrastructure/MessageTemplateRepository';
import { buildChatwootClient } from './bootstrap/buildChatwootClient';
import { buildMessagingService } from './bootstrap/buildMessagingService';
import { OutboxProcessor } from '@modules/notification/infrastructure/OutboxProcessor';
import { BulkDispatchScheduler } from '@modules/notification/infrastructure/BulkDispatchScheduler';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { txBoundPool } from '@shared/database/txBoundPool';
import { createMeAreasRouter } from '@modules/identity/interfaces/meAreasRoute';
import { createPersonTreeRouter } from '@modules/identity/interfaces/personTreeRoute';
import { requirePersonTreeService } from '@modules/identity/interfaces/middleware/requirePersonTreeService';
import { createMessagingRoutes } from '@modules/notification/interfaces/routes/messagingRoutes';
import { correlationMiddleware } from './shared/logging/correlationMiddleware';
import { dbSessionMiddleware } from './shared/database/dbSessionMiddleware';
import { publicContextMiddleware, systemContextMiddleware } from './shared/database/systemContextMiddleware';
import { PgReguaRepository } from '@modules/regua/infrastructure/PgReguaRepository';
import { PgReguaLinkActions } from '@modules/regua/infrastructure/PgReguaLinkActions';
import { HmacActionTokens } from '@modules/regua/infrastructure/HmacActionTokens';
import { createReguaActionHandlers } from '@modules/regua/interfaces/reguaActionRoutes';
import { createReguaInternalRoutes } from '@modules/regua/interfaces/reguaInternalRoutes';
import { createReguaInboundReplyHandler } from '@modules/regua/interfaces/reguaInboundReplyRoute';
import { requireBearerApiKey } from '@modules/identity/interfaces/middleware/requireBearerApiKey';
import { FireStepUseCase } from '@modules/regua/application/FireStepUseCase';
import { CloudTasksReguaScheduler } from '@modules/regua/infrastructure/CloudTasksReguaScheduler';
import { PgReguaFactsReader } from '@modules/regua/infrastructure/PgReguaFactsReader';
import { PgReguaMessageComposer } from '@modules/regua/infrastructure/PgReguaMessageComposer';
import { PgReguaOutbox } from '@modules/regua/infrastructure/PgReguaOutbox';
import { buildReguaEmailSender } from '@modules/regua/infrastructure/ReguaEmailSender';
import { OpenReguaUseCase } from '@modules/regua/application/OpenReguaUseCase';
import { OpenNextPrescreeningUseCase } from '@modules/regua/application/OpenNextPrescreeningUseCase';
import { OpenManualContactUseCase } from '@modules/regua/application/OpenManualContactUseCase';
import { HandleReguaEventUseCase } from '@modules/regua/application/HandleReguaEventUseCase';
import { ResolveReguaSignalUseCase } from '@modules/regua/application/ResolveReguaSignalUseCase';
import { PgReguaSignalStore } from '@modules/regua/infrastructure/PgReguaSignalStore';
import { HandleReguaReplyUseCase } from '@modules/regua/application/HandleReguaReplyUseCase';
import { ChooseEncuadreSlotUseCase } from '@modules/regua/application/ChooseEncuadreSlotUseCase';
import { createReguaSlotsProvider } from './shared/events/handlers/ReguaSlotsProvider';
import { PgReguaReplyLocator } from '@modules/regua/infrastructure/PgReguaReplyLocator';
import { PgInviteDecliner } from '@modules/regua/infrastructure/PgInviteDecliner';
import { createReguaApplicationBlockedHandler, createReguaApplicationHandler, createReguaApplicationRejectedHandler } from '@shared/events/handlers/ReguaApplicationHandler';
import { createReguaRegistrationCompletedHandler } from '@shared/events/handlers/ReguaRegistrationCompletedHandler';
import { createReguaVacancyClosedHandler } from '@shared/events/handlers/ReguaVacancyClosedHandler';
import { createReguaPrescreeningHandler } from '@shared/events/handlers/ReguaPrescreeningHandler';
import { createReguaPresenceHandler } from '@shared/events/handlers/ReguaPresenceHandler';
import { readWorkerMissingFields } from '@modules/worker/infrastructure/WorkerCompletenessRepository';
import { staffAccessLogMiddleware } from './shared/logging/staffAccessLog';
import { noStoreMiddleware } from './shared/http/noStoreMiddleware';
import { startServer } from './bootstrap/startServer';
import {
  createPermissionsBoundary,
  runPermissionsBootTasks,
  wirePermissionsModule,
} from './bootstrap/wirePermissionsModule';
import { createAnalyticsRoutes, createRecruitmentRoutes, createWorkerApplicationsRoutes, createAdminVacanciesRoutes, createWorkerEncuadreRoutes, InterviewSlotsController, VacancySocialLinksController } from '@modules/matching';
import { WorkerContextController } from '@modules/matching/interfaces/controllers/WorkerContextController';
import { createWorkerContextRoutes } from '@modules/matching/interfaces/routes/workerContextRoutes';
import { createTransitCorridorRoutes } from '@modules/matching/interfaces/routes/transitCorridorRoutes';
import { GetTransitCorridorUseCase } from '@modules/matching/application/GetTransitCorridorUseCase';
import { GoogleTransitDirections } from '@modules/matching/infrastructure/GoogleTransitDirections';
import { DomainEventProcessor } from '@shared/events/DomainEventProcessor';
import { buildChatGroupSync } from '@modules/chat-group/infrastructure/buildChatGroupSync';
import { buildChatAccessRevocation } from '@modules/identity/infrastructure/buildChatAccessRevocation';
import { DomainEventBacklogService } from '@shared/events/DomainEventBacklogService';
import { AnaCareMirrorHealthService } from '@shared/events/AnaCareMirrorHealthService';
import { TherapeuticContactReminderHealthService } from '@shared/events/TherapeuticContactReminderHealthService';
import { ItineraryDailyRunHealthService } from '@shared/events/ItineraryDailyRunHealthService';
import { TalentumWebhookHealthService } from '@shared/events/TalentumWebhookHealthService';
import { TalentumWebhookAlarmNotifier } from '@modules/matching/application/TalentumWebhookAlarmNotifier';
import { CloudTasksClient } from '@shared/events/CloudTasksClient';
import { PubSubClient } from '@shared/events/PubSubClient';
import { createVacancyAutoInviteHandler } from '@shared/events/handlers/VacancyAutoInviteHandler';
import { createAnaCareMirrorHandler } from '@modules/integration/application/AnaCareMirrorEventHandler';
import { createPromoteBlockedApplicationsHandler } from '@modules/matching';
import { TokenService } from '@modules/notification/infrastructure/TokenService';
import { GeocodingService } from './infrastructure/services/GeocodingService';
import { createPresentationInviteRoutes } from '@modules/notification/interfaces/routes/presentationInviteRoutes';
import { PresentationInviteController } from '@modules/notification/interfaces/controllers/PresentationInviteController';
import { InvitePresentationMeetingUseCase } from '@modules/notification/application/InvitePresentationMeetingUseCase';
import { InternalController } from '@modules/notification/interfaces/controllers/InternalController';
import { MessagingRetentionService } from '@modules/notification/infrastructure/MessagingRetentionService';
import { createInternalRoutes } from '@modules/notification/interfaces/routes/internalRoutes';
import { pingVertex } from '@modules/integration/infrastructure/vertex-health';
import { internalAuthMiddleware, SendPrescreeningReminderUseCase } from '@modules/notification';
import { AdmissionSchedulingService } from '@modules/matching/application/AdmissionSchedulingService';
import { AdmissionReminderService } from '@modules/matching/application/AdmissionReminderService';
import { AdmissionReminderController } from '@modules/matching/interfaces/controllers/AdmissionReminderController';
import { RealAdmissionNotifier } from '@modules/matching/infrastructure/RealAdmissionNotifier';
import { AdmissionMessagingService } from '@modules/matching/application/AdmissionMessagingService';
import { AdmissionMessageContent } from '@modules/matching/infrastructure/AdmissionMessageContent';
import { AdmissionPanelService } from '@modules/matching/application/AdmissionPanelService';
import { AdmissionPanelController } from '@modules/matching/interfaces/controllers/AdmissionPanelController';
import { createAdminAdmissionRoutes } from '@modules/matching/interfaces/routes/adminAdmissionRoutes';
import { EnquadreEventService } from '@modules/matching/application/EnquadreEventService';
import { EnquadreEventMutations } from '@modules/matching/application/EnquadreEventMutations';
import { EnquadreSummaryDownload } from '@modules/matching/application/EnquadreSummaryDownload';
import { EnquadreEventController } from '@modules/matching/interfaces/controllers/EnquadreEventController';
import { createAdminEnquadreEventRoutes } from '@modules/matching/interfaces/routes/adminEnquadreEventRoutes';
import { createAdminEnquadreEventListRoutes } from '@modules/matching/interfaces/routes/adminEnquadreEventListRoutes';
import { EnquadreEventListController } from '@modules/matching/interfaces/controllers/EnquadreEventListController';
import { EnquadreEventGlobalList } from '@modules/matching/application/EnquadreEventGlobalList';
import { createAdminInterviewHostRoutes } from '@modules/matching/interfaces/routes/adminInterviewHostRoutes';
import { InterviewHostController } from '@modules/matching/interfaces/controllers/InterviewHostController';
import { InterviewHostService } from '@modules/matching/application/InterviewHostService';
import { KMSEncryptionService } from '@shared/security/KMSEncryptionService';
import { TactiqLinkService } from '@modules/matching/application/TactiqLinkService';
import { TactiqLinkRepository } from '@modules/matching/infrastructure/TactiqLinkRepository';
import { TactiqLinkController } from '@modules/matching/interfaces/controllers/TactiqLinkController';
import { TactiqCheckInternalController } from '@modules/matching/interfaces/controllers/TactiqCheckInternalController';
import { createTactiqLinkRoutes, createTactiqLinkCallbackRoute, createTactiqCheckInternalRoutes } from '@modules/matching/interfaces/routes/tactiqLinkRoutes';
import { AdmissionImportService } from '@modules/matching/application/AdmissionImportService';
import { AdmissionSummaryRetryService } from '@modules/matching/application/AdmissionSummaryRetryService';
import { AdmissionImportRepository } from '@modules/matching/infrastructure/AdmissionImportRepository';
import { logger, toSafeError } from '@shared/logging';
import { withActorContext } from '@shared/database/actorContext';
import { GoogleCalendarWebhookController } from '@modules/matching/interfaces/controllers/GoogleCalendarWebhookController';
import { RenewCalendarWatchChannels } from '@modules/matching/application/RenewCalendarWatchChannels';
import { ImportCalendarRsvps } from '@modules/matching/application/ImportCalendarRsvps';
import { ReconcileEnquadreGuests } from '@modules/matching/application/ReconcileEnquadreGuests';
import { GoogleCalendarWatchGateway } from '@modules/matching/infrastructure/GoogleCalendarWatchGateway';
import { CalendarWatchChannelRepository } from '@modules/matching/infrastructure/CalendarWatchChannelRepository';
import { enquadreCalendarIdEnvName } from '@modules/matching/domain/enquadreCalendarConfig';
import { ImportNoticeRepository } from '@modules/matching/infrastructure/ImportNoticeRepository';
import { ImportBlockNotifier } from '@modules/matching/application/ImportBlockNotifier';
import type { AdmissionLogger } from '@modules/matching/application/AdmissionMessagingService';
import { SystemNotificationPublisher } from '@modules/inapp-notification/application/SystemNotificationPublisher';
import { AdmissionImportInternalController } from '@modules/matching/interfaces/controllers/AdmissionImportInternalController';
import { createAdmissionImportInternalRoutes } from '@modules/matching/interfaces/routes/admissionImportRoutes';
import { interviewHostRepository } from '@modules/matching/infrastructure/InterviewHostRepository';
import { AdmissionMessageRepository } from '@modules/matching/infrastructure/AdmissionMessageRepository';
import { AdmissionEventRepository } from '@modules/matching/infrastructure/AdmissionEventRepository';
import { createAdmissionExternals } from '@modules/matching/infrastructure/admissionExternals';
import { createSwaggerRouter, shouldGateDocs } from '@shared/openapi/swaggerRouter';
import { createClaimController } from './bootstrap/createClaimController';
import { createPhoneVerificationController } from './bootstrap/createPhoneVerificationController';
import { createClaimRoutes, createWorkerInitOtpRateLimit } from '@modules/auth/interfaces/routes/claimRoutes';
import { createPhoneVerificationRoutes } from '@modules/auth/interfaces/routes/phoneVerificationRoutes';
import { AccountLinkController } from '@modules/account-link/AccountLinkController';
import { createAccountLinkRoutes } from '@modules/account-link/accountLinkRoutes';
import { registerAdminMaintenanceRoutes } from './bootstrap/registerAdminMaintenanceRoutes';
import { registerAdmissionInternalJobRoutes } from './bootstrap/registerAdmissionInternalJobRoutes';
import { registerEnquadreInternalJobRoutes } from './bootstrap/registerEnquadreInternalJobRoutes';
import { createAdminIntegrationsRoutes, createAdminAiPromptRoutes, AiPromptController, PreviewAiPromptUseCase, createFastVertexAiServices, createTalentumInboxInternalRoutes, TalentumInboxInternalController, ProcessTalentumInboxUseCase, TalentumInboxRepository, CreateJobPostingFromTalentumUseCase } from '@modules/integration';
import type { CreateJobPostingFromTalentumPrefetch } from './modules/integration/application/CreateJobPostingFromTalentumUseCase';
import { ProcessTalentumPrescreening, TalentumPrescreeningRepository, JobPostingLookup, ProcessPrescreeningServiceEvent, createPrescreeningEventsInternalRoutes, buildLoadJobPostingQuestionnaireUseCase, buildQuestionnaireLoader, createPrescreeningQuestionnaireInternalRoutes, createPrescreeningEligibilityInternalRoutes, createPrescreeningReminderInternalRoutes } from '@modules/matching';
import { WorkerRepository, CheckRelinkStillBlockedUseCase, PgRelinkBlockReader, mountRelinkCheckInternal } from '@modules/worker';
import { createAdminPedidosIaRoutes, createPedidoIaController, createAssistantsPlatformController, createAdminAssistantsRoutes, createAssistantCountService, createAdminLuzPruebaRoutes, createLuzPruebaController } from '@modules/agentes';
import { createAdminCostsRoutes, createGetCostOverviewUseCase } from '@modules/custos';
import { registerFunnelStageHandlers } from './shared/events/registerFunnelStageHandlers';
import { FunnelStageMessagesController } from './modules/matching/interfaces/controllers/FunnelStageMessagesController';
import { createFunnelStageMessagesRoutes } from './modules/matching/interfaces/routes/funnelStageMessagesRoutes';
import { createTemplateCatalogRoutes } from './modules/matching/interfaces/routes/templateCatalogRoutes';
import { TemplateCatalogController } from './modules/matching/interfaces/controllers/TemplateCatalogController';
import { createTemplateDraftsRoutes } from './modules/matching/interfaces/routes/templateDraftsRoutes';
import { TemplateDraftsController } from './modules/matching/interfaces/controllers/TemplateDraftsController';
import { TwilioContentWriter } from './modules/notification/infrastructure/TwilioContentWriter';

const app = express();

// CORS — origens default + CORS_ALLOWED_ORIGINS (CSV). Ver shared/http/corsConfig.
app.use(corsMiddleware());

// Cache-Control: no-store por default (rotas cacheáveis sobrescrevem). Ver shared/http/noStoreMiddleware.
app.use(noStoreMiddleware);

// DEC PR-2C (DF-4/DF-5): façade do strangler. ANTES do express.json (repassa o corpo cru). Com todas as rotas no monolito
// (hoje: todas) é um `next()` — nunca bloqueia rota. Fonte: architecture/ownership.json.
app.use(routeOwnership({ routes: loadRouteOwnership(), upstreamUrl: upstreamUrlFromEnv() }));

app.use(express.json({
  limit: '60mb',
  verify: (req, _res, buf) => {
    // Rotas com validação HMAC do raw body (re-serializar o JSON não é confiável)
    if (
      req.url?.startsWith('/api/webhooks/clickup') ||
      req.url?.startsWith('/api/webhooks/periskope') ||
      req.url?.startsWith('/api/webhooks-test/periskope')
    ) {
      (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
    }
  },
}));
app.use(express.urlencoded({ limit: '60mb', extended: true }));

// Correlation ID: extracts X-Cloud-Trace-Context or generates UUID.
// Must run before any auth/business middleware.
app.use(correlationMiddleware);

// Sessão de banco da request (contexto de país da RLS + devolução do client).
// Depois do correlation (que cria o store do ALS) e antes de qualquer rota.
app.use(dbSessionMiddleware);

// Medição de acesso de COLABORADOR (staff) — default OFF, ligada só por
// STAFF_ACCESS_LOG_ENABLED. Depende do store do ALS acima; o ator é preenchido
// depois, pelo AuthMiddleware, e lido no `finish`. Condições jurídicas no
// cabeçalho de staffAccessLog.ts (lex 0.2 / D125) — não trocar pelo `logger`
// comum: a linha não pode carregar traceId.
app.use(staffAccessLogMiddleware);

app.use(mockAuthMiddleware);

// ── Auth services ─────────────────────────────────────────────────────────────
const authService = new MultiAuthService({
  enableApiKeys: true,
  enableJwt: false,
  enableGoogleIdToken: true,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  internalTokenSecret: process.env.INTERNAL_TOKEN_SECRET,
}, DatabaseConnection.getInstance().getPool());

// ── Permissões (painel de grupos, grupo 3) ────────────────────────────────────
// ANTES das rotas de propósito: o `PermissionMiddleware` é o que cada rota usa
// para declarar e decidir a célula, e o guard de rota-sem-declaração precisa
// estar montado antes delas para rodar. Neutro enquanto
// PERMISSION_ENGINE_ENABLED estiver off. Ver bootstrap/wirePermissionsModule.
const permissionsBoundary = createPermissionsBoundary({
  app,
  pool: DatabaseConnection.getInstance().getPool(),
  systemPool: DatabaseConnection.getInstance().getSystemPool(),
});
const permissionMiddleware = permissionsBoundary.middleware;
// Selo F3: rota sem classe, célula ou isenção → 403 (lê o índice que o boot publica).
app.use(sealUnclassifiedRoutes(permissionsBoundary.registry));

const useCerbos = process.env.USE_CERBOS === 'true';
// Motor LEGADO — só de STAFF (rotas/células que o painel de grupos não governa). Não-staff NUNCA cai aqui.
const staffLegacyEngine = useCerbos && process.env.CERBOS_ENDPOINT
  ? new CerbosAuthorizationAdapter({
      cerbosEndpoint: process.env.CERBOS_ENDPOINT,
      playgroundEnabled: process.env.NODE_ENV === 'development',
    })
  : new SimplifiedAuthorizationEngine();

// Plano do cliente (DF-1): quem NÃO é staff decide pelo Cedar (`createClientPolicyEngine`, com o pool de runtime
// roteado por identidade — o mesmo do AuthMiddleware/controllers — e log de decisão sem PII). Staff nas células que o
// painel não governa segue no motor legado.
const clientPolicyEngine = createClientPolicyEngine(DatabaseConnection.getInstance().getPool());
const nonGovernedEngine = new StaffOrClientEngine(staffLegacyEngine, clientPolicyEngine);

// Com o engine ligado, staff decide por CÉLULA; quem não é staff (app do
// prestador, serviço) decide pelo plano do cliente — o enforcement por célula é
// do painel administrativo (spec permission-enforcement).
// ⚠️ `governsCell` é o que impede a flag global de virar a decisão de rotas que
// NENHUMA família ligou: `requirePermission` legado (`/api/users/:userId` etc.)
// usa células que nem existem no catálogo, e sem este recorte ninguém poderia
// concedê-las. Rota não virada continua se comportando como hoje (design 6).
const authzEngine = process.env.PERMISSION_ENGINE_ENABLED === 'true'
  ? new GroupPermissionEngine(permissionsBoundary.permissions.client, nonGovernedEngine, {
      governsCell: staffGroupGoverns((resource, action) => permissionsBoundary.registry.declaresCell(resource, action)),
    })
  : nonGovernedEngine;

const authMiddleware = new AuthMiddleware(authService, authzEngine, permissionsBoundary.permissions.client);

// Hotfix 18/11/2026: escopo de pais do registro individual (paciente/worker/vaga e filhas sob /api/admin). Tem de ser o
// PRIMEIRO mount de rota do app — antes de qualquer router que sirva /api/admin/..., inclusive os montados em /api
// (ex.: createWorkerDocumentsRoutes, /admin/workers/:id/additional-documents). Depois do dbSessionMiddleware (l.217).
// O teste adminRecordCountryScopeMountOrder.test.ts morre se alguem montar rota antes daqui.
app.use('/api/admin', createAdminRecordCountryScopeRoutes(authMiddleware, () => DatabaseConnection.getInstance().getPool()));

// ── Controller instances ──────────────────────────────────────────────────────
const workerController = new WorkerControllerV2();
const userController = new UserController();
const adminController = new AdminController(new GoogleIdentityService());
const jobsController = new JobsController(new JobScraperService());
const workerDocumentsMeController = new WorkerDocumentsMeController();
const workerItineraryMeController = new WorkerItineraryMeController();
const workerDailyReportMeController = buildWorkerDailyReportController();
const workerShiftChangeRequestMeController = buildWorkerShiftChangeRequestController();
const workerNoticesMeController = buildWorkerNoticesMeController();
const workerJobsByRadiusController = new WorkerJobsByRadiusController();
const adminWorkerDocumentsController = new AdminWorkerDocumentsController();
const workerAdditionalDocsMeController = new WorkerAdditionalDocsMeController();
const workerProfilePhotoMeController = new WorkerProfilePhotoMeController();
const adminAdditionalDocsController = new AdminAdditionalDocsController();
const encuadreController = new EncuadreController();
const analyticsController = new AnalyticsController();
const vacanciesController = new VacanciesController();
const vacancyCrudController = new VacancyCrudController();
const vacancyTalentumController = new VacancyTalentumController(createFastVertexAiServices, buildQuestionnaireLoader(DatabaseConnection.getInstance().getPool()));
const vacancyMatchController = new VacancyMatchController();
const funnelController = new WJAFunnelController();
const funnelTableController = new WJAFunnelTableController();
const dashboardController = new EncuadreDashboardController();
const workerApplicationsController = new WorkerApplicationsController();
const myEnquadresController = new MyEnquadresController();
const myOpenPrescreeningController = new MyOpenPrescreeningController();
const adminWorkersController = new AdminWorkersController();
const adminWorkerTestFlagController = new AdminWorkerTestFlagController();
const adminWorkerProfileController = new AdminWorkerProfileController();
const adminWorkerServiceAreaController = new AdminWorkerServiceAreaController();
const adminWorkersAuxController = new AdminWorkersAuxController();
const adminWorkersMapController = new AdminWorkersMapController();
const adminTagCatalogController = new AdminTagCatalogController();
const workerTimelineController = new WorkerTimelineController(DatabaseConnection.getInstance().getPool());
const adminPatientsController = new AdminPatientsController();
const publicVacancyController = new PublicVacancyController();
const interviewSlotsController = new InterviewSlotsController();
const vacancySocialLinksController = new VacancySocialLinksController();
const vacancyAddressReviewController = new VacancyAddressReviewController(new GeocodingService());
const publicJobsController = new PublicJobsController();
const workerContextController = new WorkerContextController();

const claimController = createClaimController();
const phoneVerificationController = createPhoneVerificationController();

// Messaging: shared instance with OutboxProcessor
const templateRepo = new MessageTemplateRepository();
const chatwootClient = buildChatwootClient();
const { messagingService, twilioMessagingService, periskopeMessagingService } =
  buildMessagingService(templateRepo, chatwootClient);
const outboxProcessor = new OutboxProcessor(messagingService, DatabaseConnection.getInstance().getPool());

// ========== Public Routes ==========
app.get('/health', routeClass('public'), (_req: Request, res: Response) => {
  res.status(200).json({ status: 'healthy', timestamp: new Date().toISOString() });
});

// API docs (Swagger UI + spec). Em prod exige staff; em dev/test público.
app.use(
  '/api/docs',
  createSwaggerRouter({
    guards: shouldGateDocs() ? [authMiddleware.requireStaff()] : [],
  }),
);

createMockAuthEndpoints(app);

// H2 (D650): exige token. Sem `publicContextMiddleware` de propósito: `requireAuth` carimba
// `worker_self` (pool de runtime) — `workers` não tem RLS e `app_runtime` tem CRUD nela
// (migrations 269), então o INSERT do 1º cadastro funciona; `public` seria o pool de sistema.
// DP-20: o init dispara SMS (`claim_pending`); a cota de OTP do claim/start vale aqui também.
app.post('/api/workers/init', routeClass('client-policy'), createWorkerInitOtpRateLimit(), authMiddleware.requireAuth(), appChannel(), (req: Request, res: Response) => {
  workerController.initWorker(req, res);
});

// Contexto público declarado por PREFIXO (não no `use('/api', ...)`, que rodaria
// para toda request /api/* antes de qualquer auth e mascararia caminho não
// classificado). `/api/auth/claim` NÃO é público (H3, D650): `createClaimRoutes` aplica
// `requireAuth`, que carimba `worker_self` (pool de runtime) — como em /api/workers/init.
app.use('/api/account-link/undo', publicContextMiddleware('public:/api/account-link/undo'));
app.use('/api', createClaimRoutes(claimController, authMiddleware));

// Vínculo self-service de contas por colisão de telefone (ACCOUNT_LINK_ENABLED
// gate por request → OFF = 404 em tudo, prod neutro). openspec:
// vinculo-contas-colisao-telefone.
const accountLinkController = new AccountLinkController(DatabaseConnection.getInstance().getPool());
app.use('/api', createAccountLinkRoutes(accountLinkController, authMiddleware));

const workerLookupRateLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests' },
});

app.get('/api/workers/lookup', routeClass('public'), workerLookupRateLimit, publicContextMiddleware('public:/api/workers/lookup'), (req: Request, res: Response) => {
  workerController.lookupByEmail(req, res);
});

/**
 * A rota pública de detalhe da vaga era a ÚNICA rota pública sem rate limit nenhum, e é
 * enumerável por slug (`caso{N}-{M}`, inteiros sequenciais) — ou seja, varrer o catálogo
 * inteiro custava um `for`. O teto é o mesmo do feed (60/min): não atrapalha um candidato
 * navegando, e torna a varredura cara.
 */
const publicVacancyRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests' },
});

app.get('/api/vacancies/:id', routeClass('public'), publicVacancyRateLimit, publicContextMiddleware('public:/api/vacancies/:id'), (req: Request, res: Response) => {
  publicVacancyController.getById(req, res);
});

// Régua de comunicação (spec 123 DF-21/SUP-17): link assinado do e-mail. Pública, sem authMiddleware; sem
// REGUA_LINK_HMAC_SECRET os handlers respondem 503 (falha fechada). O GET não tem efeito; o POST é idempotente.
const reguaActionRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many requests',
});
const reguaRepo = new PgReguaRepository(DatabaseConnection.getInstance().getPool());
const reguaTokens = process.env.REGUA_LINK_HMAC_SECRET ? new HmacActionTokens(process.env.REGUA_LINK_HMAC_SECRET) : null;
const reguaActionHandlers = createReguaActionHandlers({
  tokens: reguaTokens,
  steps: reguaRepo,
  // `reguaReply` nasce mais abaixo (precisa do Cloud Tasks); a closure só é chamada em request, depois do boot.
  actions: new PgReguaLinkActions(DatabaseConnection.getInstance().getPool(), reguaRepo, {
    declineByStep: (id) => reguaReply.declineByStep(id),
    slotByStep: (id, choice) => reguaReply.slotByStep(id, choice),
  }),
  clock: { now: () => new Date() },
});
app.get('/regua/acao', routeClass('public'), reguaActionRateLimit, publicContextMiddleware('public:/regua/acao'), reguaActionHandlers.show);
app.post('/regua/acao', routeClass('public'), reguaActionRateLimit, publicContextMiddleware('public:/regua/acao'), reguaActionHandlers.execute);
// Resposta à régua que chega pela Luz (Chatwoot → triage-service): a Luz pergunta antes de responder. SÓ a chave de API da Luz
// (Bearer, como ela já chama /api/admin/workers/*), nunca token de staff. ANTES dos `app.use('/api/internal', ...)`: o da régua
// abaixo barra tudo sem X-Internal-Secret.
app.post('/api/internal/regua/inbound-reply', routeClass('service'), requireBearerApiKey(authService), systemContextMiddleware('webhook:regua-inbound-reply'),
  createReguaInboundReplyHandler({ execute: (input) => reguaReply.execute(input) }));

app.get('/api/jobs', routeClass('public'), publicContextMiddleware('public:/api/jobs'), (req: Request, res: Response) => {
  jobsController.getJobs(req, res);
});

const publicJobsRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests' },
});

app.get('/api/public/v1/jobs', routeClass('public'), publicJobsRateLimit, publicContextMiddleware('public:/api/public/v1/jobs'), (req: Request, res: Response) => {
  publicJobsController.listActiveJobs(req, res);
});

// Public B2C patient intake (Task 1) — no staff auth, rate-limited like public jobs.
// CORS is handled by the global corsMiddleware (our own /admision page origin is allowed).
const publicLeadsController = new PublicLeadsController();
const publicLeadsRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 10, // write endpoint — tighter than the read-only jobs list
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests' },
});

app.post('/api/public/v1/leads', routeClass('public'), publicLeadsRateLimit, publicContextMiddleware('public:/api/public/v1/leads'), (req: Request, res: Response) => {
  publicLeadsController.createLead(req, res);
});

// Public B2C admission scheduling (multi-country AR + BR) — no staff auth, rate-limited.
// Real notifier: immediate WhatsApp confirmation to the patient (direct Content
// API, no outbox — the patient is not a worker) + a 30-min-before reminder via
// Cloud Task. Injected in place of the default LoggingAdmissionNotifier.
// Spec 049 (F2): envio só por quem ganha o CLAIM em `admission_messages`; task do lembrete NOMEADA; trilha append-only.
// As fronteiras (Twilio, Cloud Tasks) vêm da fábrica: em NODE_ENV=test ou ADMISSION_EXTERNALS=fake são dublês.
const admissionDb = DatabaseConnection.getInstance().getPool();
const admissionExternals = createAdmissionExternals(process.env, { realWhatsApp: () => twilioMessagingService });
const admissionMessageContent = new AdmissionMessageContent(admissionDb);
const admissionEvents = new AdmissionEventRepository(admissionDb);
const admissionMessaging = new AdmissionMessagingService(
  new AdmissionMessageRepository(admissionDb),
  admissionEvents,
  admissionExternals.whatsapp,
  admissionMessageContent,
);
const admissionNotifier = new RealAdmissionNotifier(
  admissionMessaging,
  admissionMessageContent,
  admissionExternals.reminderTasks,
  admissionEvents,
  admissionDb,
);
// Spec 049 F4: vínculo do responsável com o Tactiq (OAuth PKCE público, token cifrado KMS, teste diário, sino por transição).
const tactiqLinkService = new TactiqLinkService({
  repo: new TactiqLinkRepository(admissionDb),
  oauth: admissionExternals.tactiq.oauth,
  mcp: admissionExternals.tactiq.mcp,
  db: admissionDb,
  clientId: () => process.env.TACTIQ_OAUTH_CLIENT_ID ?? null,
});
const tactiqLinkController = new TactiqLinkController(tactiqLinkService);
// UM serviço de agendamento (e UM núcleo de reserva) para o site e para o painel (spec 049 F3); o painel exige o vínculo (F4).
const admissionSchedulingService049 = new AdmissionSchedulingService(
  admissionExternals.calendar, admissionNotifier, undefined, undefined, undefined, tactiqLinkService,
);
const admissionSchedulingController = new AdmissionSchedulingController(admissionSchedulingService049);
const admissionSlotsRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 30, // read endpoint
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests' },
});
const admissionBookRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 10, // write endpoint — tighter
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests' },
});

app.get('/api/public/v1/admission/slots', routeClass('public'), admissionSlotsRateLimit, publicContextMiddleware('public:/api/public/v1/admission/slots'), (req: Request, res: Response) => {
  admissionSchedulingController.getSlots(req, res);
});
app.post('/api/public/v1/admission/book', routeClass('public'), admissionBookRateLimit, publicContextMiddleware('public:/api/public/v1/admission/book'), (req: Request, res: Response) => {
  admissionSchedulingController.book(req, res);
});

// ========== Protected Worker Routes ==========
app.put('/api/workers/step', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), (req: Request, res: Response) => {
  workerController.saveStep(req, res);
});
app.get('/api/workers/me', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  workerController.getProgress(req, res);
});
// Celular verificado (emenda 077 §2.4): start/confirm com limite de OTP por IP e por conta (plano B do canal não limita no banco).
app.use('/api', createPhoneVerificationRoutes(phoneVerificationController, authMiddleware));
app.get('/api/workers/me/jobs', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  workerJobsByRadiusController.listMine(req, res);
});
app.get('/api/workers/me/itinerary', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  workerItineraryMeController.getMine(req, res);
});
// spec 092: informe da guarda do prestador (escalas, molde por guarda, envio idempotente). Identidade só pelo token.
// O param NÃO pode se chamar `:id`: o `requirePermission` o lê como o id do recurso `worker` (posse) — o id do informe não é de worker.
app.get('/api/workers/me/daily-report-scales', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  workerDailyReportMeController.getScales(req, res);
});
app.get('/api/workers/me/daily-report-templates', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  workerDailyReportMeController.getTemplates(req, res);
});
app.put('/api/workers/me/daily-reports/:reportId', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), (req: Request, res: Response) => {
  workerDailyReportMeController.put(req, res);
});
// spec 133: the caregiver asks to change or cancel a shift. Identity only from the token; `:requestId` and never `:id`, for the reason above.
app.get('/api/workers/me/shift-change-requests', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  workerShiftChangeRequestMeController.list(req, res);
});
app.put('/api/workers/me/shift-change-requests/:requestId', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), (req: Request, res: Response) => {
  workerShiftChangeRequestMeController.put(req, res);
});
// spec 133: the caregiver's notices. Identity only from the token; `:noticeId` and never `:id`, for the reason above.
app.get('/api/workers/me/notices', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  workerNoticesMeController.list(req, res);
});
app.put('/api/workers/me/notices/read', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), (req: Request, res: Response) => {
  workerNoticesMeController.readMany(req, res);
});
app.put('/api/workers/me/notices/:noticeId/read', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), (req: Request, res: Response) => {
  workerNoticesMeController.readOne(req, res);
});
app.put('/api/workers/me/general-info', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), appChannel(), (req: Request, res: Response) => {
  workerController.saveGeneralInfo(req, res);
});
// D815: a prestadora apaga a PRÓPRIA foto (o PUT general-info nunca apaga: COALESCE). Identidade só pelo token.
app.delete('/api/workers/me/photo', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), (req: Request, res: Response) => {
  workerProfilePhotoMeController.remove(req, res);
});
app.put('/api/workers/me/service-area', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), appChannel(), (req: Request, res: Response) => {
  workerController.saveServiceArea(req, res);
});
app.get('/api/workers/me/availability', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  workerController.getAvailability(req, res);
});
app.put('/api/workers/me/availability', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), appChannel(), (req: Request, res: Response) => {
  workerController.saveAvailability(req, res);
});
// Spec 119: convocatórias de encuadre do PRÓPRIO prestador (identidade só pelo token; molde da availability).
app.get('/api/workers/me/enquadres', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  myEnquadresController.listMine(req, res);
});
app.put('/api/workers/me/enquadres/:eventId/response', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'update'), appChannel(), (req: Request, res: Response) => {
  myEnquadresController.respond(req, res);
});
// Spec 120: o questionário de pré-seleção que a PRÓPRIA prestadora deixou aberto (a raiz do app a leva até ele; identidade só pelo token).
app.get('/api/workers/me/prescreening/open', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('worker', 'read'), (req: Request, res: Response) => {
  myOpenPrescreeningController.getMine(req, res);
});

// ========== User Routes ==========
app.delete('/api/users/me', routeClass('client-policy'), authMiddleware.requireAuth(), authMiddleware.requirePermission('user', 'delete'), (req: Request, res: Response) => {
  userController.deleteUser(req, res);
});
app.delete('/api/users/:userId', authMiddleware.requireStaff(), authMiddleware.requirePermission('user', 'admin_delete'), (req: Request, res: Response) => {
  userController.deleteUserById(req, res);
});

// ========== Service-to-Service Routes ==========
app.post('/api/internal/workers/webhook', routeClass('service'), authMiddleware.requireApiKey(), systemContextMiddleware('job:workers-webhook'), (req: Request, res: Response) => {
  res.status(200).json({ success: true, message: 'Webhook received' });
});

// ========== Worker Applications ==========
app.use('/api', createWorkerApplicationsRoutes(workerApplicationsController, authMiddleware));

// ========== Worker Documents (fixed + additional) ==========
app.use('/api', createWorkerDocumentsRoutes(
  workerDocumentsMeController, workerAdditionalDocsMeController,
  adminAdditionalDocsController, authMiddleware, permissionMiddleware,
));

// ========== Jobs refresh ==========
app.post('/api/jobs/refresh', authMiddleware.requireStaff(), (req: Request, res: Response) => {
  jobsController.refreshJobs(req, res);
});


// ========== Admin Module ==========
// Bootstrap sem auth por definição (cria o 1º admin). Além do guard interno
// (countAdmins() > 0 → 403), exige opt-in por env: o guard de count lê o banco,
// e uma role de runtime sob RLS que enxergasse 0 admins re-armaria a rota.
// Bootstrap sem auth: precisa CONTAR admins para se recusar (task 1.6). Sob RLS,
// sem contexto a contagem viria 0 e o bootstrap se RE-ARMARIA — por isso vai
// como sistema declarado, além do gate ADMIN_SETUP_ENABLED.
// Bootstrap sem auth (não pode exigir staff: o 1º admin ainda não existe); classe declarada para inventário e selo.
app.post('/api/admin/setup', systemContextMiddleware('bootstrap:admin-setup'), markRouteClass(((req: Request, res: Response) => {
  if (process.env.ADMIN_SETUP_ENABLED !== 'true') {
    res.status(403).json({ success: false, error: 'Setup disabled' });
    return;
  }
  adminController.setup(req, res);
}) as RequestHandler, 'staff'));
// Família `admin.users` — extraída para router próprio na task 3.5 (primeira a
// declarar célula). Ver modules/identity/interfaces/routes/adminUsersRoutes.ts.
app.use('/api/admin', createAdminUsersRoutes(adminController, authMiddleware, permissionMiddleware));
// `GET /api/admin/staff-directory` (spec 022, T128) — mesma família `admin.users`, célula nova
// `staff_directory:read`. Alimenta o autocomplete de menção do chat interno de paciente.
app.use('/api/admin', createAdminStaffDirectoryRoutes(authMiddleware, permissionMiddleware));
// `/api/admin/area-memberships` (acesso-do-cliente, F1/T111) — registro de vínculos de área; células `area_membership:read|write`
// (nenhum grupo as recebe por migration: conceder é ato da operação).
app.use(
  '/api/admin',
  createAdminAreaMembershipRoutes(
    authMiddleware,
    permissionMiddleware,
    AreaMembershipController.fromPool(DatabaseConnection.getInstance().getPool()),
  ),
);
// `POST /api/admin/workers/:workerId/device/revoke` (spec 077, D795) — "Celular perdido"; família `admin.workers`, célula NOVA
// `worker_device:revoke` (nenhum grupo a recebe por migration; `untilEnforced: 'admin'` até a família virar). O router de serviço
// (`/v1/workers/:workerId/device*`, guard OIDC + allowlist `WORKER_DEVICE_ALLOWED_SAS`, fail-closed) é montado junto da árvore de pessoas.
const workerDeviceController = WorkerDeviceController.fromPool(DatabaseConnection.getInstance().getPool(), new FcmPushSender());
app.use('/api/admin', createAdminWorkerDeviceRoutes(authMiddleware, permissionMiddleware, workerDeviceController));
// `POST /api/admin/me/presence` (change 022-ux-mencao-e-notificacao, Rodada 2/R2-B) — heartbeat
// de presença do painel admin aberto. Mesma família `admin.users`, célula `own_presence:update`
// (nasce concedida a todo staff, mesma regra de `own_notifications`, D-07).
app.use('/api/admin', createAdminPresenceRoutes(authMiddleware, permissionMiddleware));
// Família `admin.permissions` — a leitura do painel de acessos (F3). É a rota
// que DECLARA `permission_management:read`; sem ela o sync do catálogo
// descontinua a célula e `iam.query_audit` responde 42501 para todo mundo.
app.use('/api/admin', createPermissionPanelRoutes({
  catalog: permissionsBoundary.permissions.catalog.list,
  groups: permissionsBoundary.permissions.repositories.groups,
  features: permissionsBoundary.permissions.repositories.features,
  audit: permissionsBoundary.permissions.audit,
  history: permissionsBoundary.permissions.history,
  auth: authMiddleware,
  permissions: permissionMiddleware,
}));
// F4 — a ESCRITA do painel. Mesma família, célula `permission_management:write`.
// ⚠️ O portão real NÃO é o `perm.require` daqui: cada escrita desce para uma
// função SECURITY DEFINER da mig 279, onde `iam._require_manager()` exige a
// célula vigente do ator no GUC. Com o engine off, esta é a ÚNICA defesa viva —
// e ela vive no banco, não no Express.
app.use('/api/admin', createPermissionPanelWriteRoutes({
  writer: permissionsBoundary.permissions,
  auth: authMiddleware,
  permissions: permissionMiddleware,
}));
// `GET /v1/me/authz` — contrato agregado do painel (design 11). Fora de
// `/api/admin/` de propósito: é rota de contrato versionado, não de decisão de
// staff, e descreve o próprio ator para ele mesmo (por isso não pede célula).
app.use('/v1', createMeAuthzRouter({
  getMyAuthz: permissionsBoundary.permissions.authz,
  staffGuard: authMiddleware.requireStaff(),
  uidOf: principalUid,
}));
// `/v1/me/simulation*` — spec 026 (D407): o Acesso Master simula outro grupo
// por um período. Mesma família de `/v1/me/authz` (self, versionado, sem
// célula) — o portão real de "só Master simula" mora no banco (mig 458).
app.use('/v1', createMeSimulationRouter({
  listGroups: permissionsBoundary.permissions.simulation.list,
  startSimulation: permissionsBoundary.permissions.simulation.start,
  endSimulation: permissionsBoundary.permissions.simulation.end,
  client: permissionsBoundary.permissions.client,
  staffGuard: authMiddleware.requireStaff(),
  uidOf: principalUid,
}));
// `GET /v1/me/areas` — descoberta única de áreas + bootstrap da pessoa (acesso-do-cliente F1, T109).
app.use('/v1', createMeAreasRouter(authMiddleware.requireAuth(), DatabaseConnection.getInstance().getPool()));
// `GET /v1/persons/:pid/tree` — árvore do `iam` para serviços (learn-service/spec B), guard OIDC + allowlist de SA fail-closed (T138).
app.use('/v1', createPersonTreeRouter(requirePersonTreeService, DatabaseConnection.getInstance().getPool()));
// Aparelho da cuidadora (spec 077, D795): BFF registra/lê/confirma apagamento. Fail-closed sem `WORKER_DEVICE_ALLOWED_SAS`.
app.use('/v1', createWorkerDeviceServiceRoutes(requireWorkerDeviceService, workerDeviceController));
// Spec 134: chat-service asks for the fixed "new message" push (OIDC + its own SA allowlist).
const chatPushPool = DatabaseConnection.getInstance().getPool();
const chatPushSender = new FcmReminderPushSender(chatPushPool, new KmsTokenCipher(), undefined, 'chat-push');
app.use('/v1', createChatPushRoutes(requireChatPushService, ChatPushController.fromPool(chatPushPool, chatPushSender)));
// NOTE: requireAuth (not requireAdmin) — auto-provisioning on first Google login.
app.get('/api/admin/auth/profile', routeClass('client-policy'), authMiddleware.requireAuth(), (req: Request, res: Response) => {
  adminController.getProfile(req, res);
});
// Telemetria do login admin (frontend → servidor); rota modularizada.
app.use('/api', createAuthTelemetryRoutes(authMiddleware));

// ========== Worker Status & Encuadres ==========
app.use('/api', createWorkerEncuadreRoutes(encuadreController, authMiddleware, permissionMiddleware));

// ========== Admin Workers & Worker Tags ==========
const staffOnly = authMiddleware.requireStaff();
app.use('/api/admin', createAdminWorkerRoutes({
  workers: adminWorkersController,
  aux: adminWorkersAuxController,
  testFlag: adminWorkerTestFlagController,
  profile: adminWorkerProfileController,
  serviceArea: adminWorkerServiceAreaController,
  tags: adminTagCatalogController,
  timeline: workerTimelineController,
  map: adminWorkersMapController,
}, authMiddleware, permissionMiddleware));

app.use('/api/admin', createAdminWorkerDocumentsRoutes(adminWorkerDocumentsController, authMiddleware, permissionMiddleware));

// ========== Admin Patients ==========
app.use(
  '/api/admin',
  createAdminPatientsRoutes(
    adminPatientsController,
    authMiddleware,
    permissionMiddleware,
    new AdminPatientChatIdsController(),
    new AdminPatientChatRolesController(),
    new AdminPatientsMapController(),
    new AdminPatientAddressesController(),
    new AdminInsuranceProvidersController(),
    new AdminPatientContractedServicesController(),
    new AdminPatientDiagnosesController(),
    new AdminTerminologySearchController(),
  ),
);

// ========== Admin Obras Sociais, contratos e vínculo do serviço (spec 058, Parte A) ==========
app.use(
  '/api/admin',
  createAdminInsuranceRoutes(
    authMiddleware,
    permissionMiddleware,
    new AdminInsuranceProvidersController(),
    new AdminInsuranceProviderContactsController(),
    new AdminInsuranceContractsController(),
    new AdminContractedServiceContractLinkController(),
  ),
);

// ========== Admin Patient Photo/Documents/Image Consent (spec 018, PR-4) ==========
app.use('/api/admin', createAdminPatientPhotoRoutes(authMiddleware, permissionMiddleware));

// ========== Admin Patient Conversation (spec 022, Bloco 1) ==========
app.use('/api/admin', createAdminConversationRoutes(authMiddleware, permissionMiddleware));

// ========== Admin Patient Documents — aba "Documentos" (spec 031) ==========
app.use('/api/admin', createPatientDocumentsRoutes(authMiddleware, permissionMiddleware));

// Spec 049 F6: a importação do Tactiq. Criada aqui porque o botão "Reintentar resumen" (spec 050 F11) também a chama; o job de 15 min a monta abaixo.
const admissionImportRepository = new AdmissionImportRepository(admissionDb);
// Spec 083: aviso no sino da importação bloqueada (host: bloqueou/lembrete/expirou; gestão: will_be_lost), um notificador por fonte.
const importNoticeRecipients = new ImportNoticeRepository(admissionDb);
const admissionImportNotices = new ImportBlockNotifier({ kind: 'admission', prefix: 'admission', publisher: new SystemNotificationPublisher(), recipients: importNoticeRecipients, log: logger as unknown as AdmissionLogger });
const enquadreImportNotices = new ImportBlockNotifier({ kind: 'enquadre', prefix: 'enquadre', publisher: new SystemNotificationPublisher(), recipients: importNoticeRecipients, log: logger as unknown as AdmissionLogger });
const admissionImportService = new AdmissionImportService({
  repo: admissionImportRepository,
  notices: admissionImportNotices,
  events: admissionEvents,
  tokens: tactiqLinkService,
  mcp: admissionExternals.tactiq.mcp,
  vault: admissionExternals.vault,
  rehearsalVault: admissionExternals.rehearsalVault,
  summary: admissionExternals.summary,
  db: admissionDb,
});

// Spec 049 F3: aba "Admissão" do paciente (agendar pelo painel, listar, cancelar, reenviar). Família admin.patients.
const admissionPanelController = new AdmissionPanelController(
  admissionSchedulingService049,
  new AdmissionPanelService({
    db: admissionDb,
    calendar: admissionExternals.calendar,
    reminderTasks: admissionExternals.reminderTasks,
    events: admissionEvents,
    messaging: admissionMessaging,
    hosts: interviewHostRepository,
    tactiq: tactiqLinkService,
    impersonateEmail: process.env.ADMISSION_IMPERSONATE_EMAIL || 'enlite@enlite.health',
  }),
  new AdmissionSummaryRetryService({ db: admissionDb, repo: admissionImportRepository, events: admissionEvents, importer: admissionImportService }),
);
app.use('/api/admin', createAdminAdmissionRoutes(authMiddleware, permissionMiddleware, admissionPanelController));

// Spec 052 F2: evento de enquadre na vaga (leitura, criação e mutações). Família admin.vacancies. O Calendar e o Tactiq vêm da MESMA fábrica de
// externos da admissão (dublê no stack de teste); nada de mensageria da admissão entra aqui.
const enquadreImpersonateEmail = process.env.ADMISSION_IMPERSONATE_EMAIL || 'enlite@enlite.health';
const enquadreEventService = new EnquadreEventService({
  db: admissionDb,
  calendar: admissionExternals.calendar,
  hosts: interviewHostRepository,
  tactiq: tactiqLinkService,
  decryptor: new KMSEncryptionService(),
  env: process.env,
  impersonateEmail: enquadreImpersonateEmail,
});
const enquadreEventController = new EnquadreEventController(
  enquadreEventService,
  new EnquadreEventMutations({
    db: admissionDb,
    calendar: admissionExternals.calendar,
    env: process.env,
    impersonateEmail: enquadreImpersonateEmail,
    readEvent: (vacancyId, eventId, viewer) => enquadreEventService.getEvent(vacancyId, eventId, viewer),
    pubsub: new PubSubClient(),
  }),
  new EnquadreSummaryDownload({ db: admissionDb }),
);
app.use('/api/admin', createAdminEnquadreEventRoutes(authMiddleware, permissionMiddleware, enquadreEventController));
// Spec 076: lista GLOBAL de enquadres (cross-vacante). Duas células: enquadre_event:read + vacancy:read.
app.use('/api/admin', createAdminEnquadreEventListRoutes(
  authMiddleware,
  permissionMiddleware,
  new EnquadreEventListController(admissionDb, new EnquadreEventGlobalList({ db: admissionDb })),
));

// Spec 055: tela Entrevistadores (quem atende enquadre e admissão, amarrado a usuário staff ativo). Células interview_host:read|update.
app.use('/api/admin', createAdminInterviewHostRoutes(
  authMiddleware,
  permissionMiddleware,
  new InterviewHostController(new InterviewHostService({ db: admissionDb, repo: interviewHostRepository, tactiq: tactiqLinkService })),
));

// Spec 049 F4: o operador vincula a PRÓPRIA conta do Tactiq (own_tactiq_link:read|write). O callback do OAuth é navegação
// do browser (sem Bearer): isento na montagem, em contexto público, e a prova de identidade é o `state` single-use.
app.use('/api/admin', createTactiqLinkRoutes(authMiddleware, permissionMiddleware, tactiqLinkController));
app.use('/api/admin', createTactiqLinkCallbackRoute(tactiqLinkController, rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests' },
})));

// ========== Admin Notifications / sino (spec 022, Bloco 4) ==========
// `permissionsBoundary.permissions.client` — leitura CRUA do ABAC (D-13, revisado no fecho B5:
// resolve `patientDisplayName` sob a célula do DESTINATÁRIO da requisição, independente do gate
// de rota).
app.use(
  '/api/admin',
  createAdminNotificationRoutes(authMiddleware, permissionMiddleware, permissionsBoundary.permissions.client),
);

// ========== Admin Therapeutic Projects (spec 017) ==========
app.use(
  '/api/admin',
  createAdminTherapeuticProjectsRoutes(buildAdminTherapeuticProjectsController(), authMiddleware, permissionMiddleware),
);

// ========== Admin informes da guarda (spec 092) — leitura, com redação do texto por célula ==========
app.use('/api/admin', createAdminDailyReportRoutes(buildAdminDailyReportController(), authMiddleware, permissionMiddleware));

// ========== Fila de revisão de presença da coordenação (emenda 077 §6) — célula presence_exception:review ==========
app.use('/api/admin', createAdminPresenceReviewRoutes(new PresenceReviewController(), authMiddleware, permissionMiddleware));

// ========== Shift change requests of the caregivers (spec 133 B2) — cell patient_itinerary:update ==========
app.use('/api/admin', createAdminShiftChangeRequestRoutes(new ShiftChangeReviewController(), authMiddleware, permissionMiddleware));

// ========== Panel chat: case number of each conversation (spec 134) — cell patient_chat:join ==========
app.use('/api/admin', createAdminChatRoutes(new ChatCaseLabelsController(), authMiddleware, permissionMiddleware));

// ========== Ajuste de hora da coordenação (spec 126 F5) — células presence_time:request e presence_time:decide ==========
app.use('/api/admin', createAdminPresenceTimeRoutes(new PresenceTimeController(), authMiddleware, permissionMiddleware));
// Fechar e reabrir o período da folha (spec 126 F8/T805) — células payroll_period:close e payroll_period:reopen
app.use('/api/admin', createAdminPayrollPeriodRoutes(new PayrollPeriodController(), authMiddleware, permissionMiddleware));

// ========== Quadro C — time do serviço contratado (cadeia Fase 10) ==========
app.use('/api/admin', createAdminServiceTeamRoutes(new AdminServiceTeamController(), authMiddleware, permissionMiddleware));
app.use('/api/admin', createAdminServiceTeamContactRoutes(new AdminServiceTeamContactController(), authMiddleware, permissionMiddleware));

// ========== Itinerário — escritores (cadeia Fase 11) ==========
app.use('/api/admin', createAdminItineraryWriteRoutes(new AdminItineraryWriteController(), authMiddleware, permissionMiddleware));
app.use('/api/admin', createAdminItineraryChangesRoutes(new AdminItineraryChangesController(), authMiddleware, permissionMiddleware));
// Spec 069 — pedido de substituição (lista, pré-visão, criação)
app.use('/api/admin', createAdminSubstitutionRequestRoutes(new AdminSubstitutionRequestController(), authMiddleware, permissionMiddleware));

// ========== Conferência de horas do Ana Care (spec anacare-conferencia-de-horas, fase 1) ==========
app.use(
  '/api/admin',
  createAnaCareHoursRoutes(new AnaCareHoursController(), authMiddleware, permissionMiddleware),
);

// ========== Sincronizar agora — F4, DESENHO (tasks 4.8/4.9; 4.1-4.7 bloqueadas por F2/F3) ==========
// Instância ÚNICA do controller: o guard de dedup do AnaCareHoursSyncRunner só funciona
// compartilhado entre a chamada do botão (aqui) e a do Cloud Scheduler (`/api/internal`, abaixo).
const anaCareHoursSyncController = new AnaCareHoursSyncController();
app.use(
  '/api/admin',
  createAnaCareHoursSyncAdminRoutes(anaCareHoursSyncController, authMiddleware, permissionMiddleware),
);

// ========== Admin Dedup + Test Fixtures (extraído p/ bootstrap/) ==========
registerAdminMaintenanceRoutes(app, authMiddleware, permissionMiddleware);

// ========== Admin Integrations (AnaCare mirror etc.) ==========
app.use('/api/admin', createAdminIntegrationsRoutes(authMiddleware, permissionMiddleware));

// ========== Admin AI Prompts (spec 029, T013 — list/get/update; undo/restore/preview são de fases posteriores) ==========
app.use('/api/admin', createAdminAiPromptRoutes(new AiPromptController(undefined, undefined, undefined, new PreviewAiPromptUseCase(createFastVertexAiServices())), authMiddleware, permissionMiddleware));

// ========== Admin Pedidos IA (spec 078, M3b-1 — página de pedidos do Sol; células pedidos_ia:read/decidir) ==========
app.use('/api/admin', createAdminPedidosIaRoutes(createPedidoIaController(), authMiddleware, permissionMiddleware));

// ========== Admin Assistants (spec 080 — platform for the assistants service; cells assistant_*, knowledge_*) ==========
app.use('/api/admin', createAdminAssistantsRoutes(createAssistantsPlatformController(async (uid) => (await permissionsBoundary.permissions.authz.execute({ uid, tenantId: ENLITE_TENANT_ID })).permissions), authMiddleware, permissionMiddleware, {
  service: createAssistantCountService(),
  resolveCountries: async (uid, requested) => (await resolveCountryScope(DatabaseConnection.getInstance().getPool(), uid, requested)).countries,
}));

// ========== Admin Luz (prueba) (spec 086 — a Luz real no papel da prestadora sintética; célula luz_prueba:chat, Acesso Master only) ==========
app.use('/api/admin', createAdminLuzPruebaRoutes(createLuzPruebaController(), authMiddleware, permissionMiddleware));

// ========== Admin Costs (spec 082 — painel de custos; célula platform_costs:read, Acesso Master only) ==========
app.use('/api/admin', createAdminCostsRoutes(createGetCostOverviewUseCase(), authMiddleware, permissionMiddleware));

// ========== Worker Context (triage-service / MCP internal) ==========
app.use('/api/admin', createWorkerContextRoutes(workerContextController, authMiddleware, permissionMiddleware));

// ========== Admin Vacancies (extracted router) ==========
// spec 123 T061: botão do sinal da régua no card. `reguaEvents`/`reguaSlots` nascem mais abaixo (precisam do Cloud Tasks e da agenda);
// os closures só rodam em request, depois do boot.
const reguaSignalResolver = new ResolveReguaSignalUseCase({
  signals: new PgReguaSignalStore(DatabaseConnection.getInstance().getPool()),
  events: { execute: (input) => reguaEvents.execute(input) },
  freeSlots: (jobPostingId) => reguaSlots.freeSlots(jobPostingId),
});
app.use('/api/admin', createAdminVacanciesRoutes(
  vacanciesController,
  vacancyCrudController,
  vacancyTalentumController,
  vacancyMatchController,
  vacancySocialLinksController,
  funnelController,
  dashboardController,
  interviewSlotsController,
  authMiddleware,
  permissionMiddleware,
  vacancyAddressReviewController,
  funnelTableController,
  reguaSignalResolver,
));

// ========== Mensagem por etapa (DEC-12) ==========
// Corredor logístico do /admin/mapa: que linha de transporte serve o prestador
// E o paciente. Cálculo INTEIRO no nosso perímetro — nenhuma coordenada de
// domicílio sai para terceiro (parecer lex 05/09/2026).
app.use('/api/admin', createTransitCorridorRoutes(
  staffOnly,
  permissionMiddleware,
  // Adapter real do Google Directions nasce AQUI (montagem); o teste troca por stub.
  new GetTransitCorridorUseCase(DatabaseConnection.getInstance().getPool(), new GoogleTransitDirections()),
));
app.use('/api/admin', createFunnelStageMessagesRoutes(new FunnelStageMessagesController(), authMiddleware, permissionMiddleware));
app.use('/api/admin', createTemplateCatalogRoutes(new TemplateCatalogController(), authMiddleware, permissionMiddleware));
app.use('/api/admin', createTemplateDraftsRoutes(new TemplateDraftsController(new TwilioContentWriter()), authMiddleware, permissionMiddleware));

// ========== Analytics & BI (extracted router) ==========
app.use('/analytics', createAnalyticsRoutes(analyticsController, authMiddleware, permissionMiddleware));

// ========== Recruitment (extracted router) ==========
app.use('/api', createRecruitmentRoutes(authMiddleware, permissionMiddleware));

// ========== Messaging Routes ==========
app.use('/api/admin/messaging', authMiddleware.requireStaff(), createMessagingRoutes(messagingService, templateRepo, permissionMiddleware));

// ========== Internal Routes (Pub/Sub, Cloud Tasks, Cloud Scheduler) ==========
const dbPool = DatabaseConnection.getInstance().getPool();
const cloudTasksClient = new CloudTasksClient();
const pubsubClient = new PubSubClient();
const tokenService = new TokenService(dbPool);

// ========== Convite à reunión de presentación (REQ-09, planning 26/08) ==========
app.use('/api/admin', createPresentationInviteRoutes(
  new PresentationInviteController(new InvitePresentationMeetingUseCase(dbPool, tokenService, pubsubClient)),
  authMiddleware,
  permissionMiddleware,
));
const domainEventProcessor = new DomainEventProcessor(dbPool);

// PEND-14/DEC-12: mensagem por etapa — o movimento da tarjeta emite `funnel_stage.<etapa>`.
// Spec 052 (T-40b): QUALIFIED também passa aqui; o convite automático saiu.
registerFunnelStageHandlers(domainEventProcessor, dbPool, pubsubClient, tokenService);

domainEventProcessor.registerHandler(
  'worker.mirror_requested',
  createAnaCareMirrorHandler(),
);
// spec 134: itinerary/status writes leave this event; chat-service being down never touches them.
domainEventProcessor.registerHandler('patient_chat.sync_requested', buildChatGroupSync(dbPool).handler);
const chatAccess = buildChatAccessRevocation(dbPool);
domainEventProcessor.registerHandler('chat_access.revoke_requested', (payload) => chatAccess.handleRequested(payload));


const bulkDispatchScheduler = new BulkDispatchScheduler(dbPool, messagingService);
const domainEventBacklogService = new DomainEventBacklogService(dbPool);
const anaCareMirrorHealthService = new AnaCareMirrorHealthService(dbPool);
const messagingRetentionService = new MessagingRetentionService(dbPool);
const talentumAlarmNotifier = new TalentumWebhookAlarmNotifier({ pool: dbPool });
const internalController = new InternalController(domainEventProcessor, outboxProcessor, bulkDispatchScheduler, domainEventBacklogService, anaCareMirrorHealthService, messagingRetentionService, new TherapeuticContactReminderHealthService(dbPool), new ItineraryDailyRunHealthService(dbPool), new TalentumWebhookHealthService(dbPool), talentumAlarmNotifier);
app.use('/api/internal', systemContextMiddleware('job:internal'), createInternalRoutes(internalController, pingVertex));
// spec 123 T041: alvo da Cloud Task `regua-<stepId>` (fila `regua-steps`). Mesmo guard dos jobs internos (OIDC ou X-Internal-Secret).
const reguaFire = new FireStepUseCase({
  repo: reguaRepo,
  scheduler: new CloudTasksReguaScheduler(cloudTasksClient),
  clock: { now: () => new Date() },
  facts: new PgReguaFactsReader(dbPool),
  composer: new PgReguaMessageComposer(
    dbPool, tokenService, reguaTokens, { now: () => new Date() }, process.env.REGUA_LINK_PUBLIC_BASE_URL ?? 'https://api.enlite.health', reguaRepo,
    new PgReguaFactsReader(dbPool),
  ),
  outbox: new PgReguaOutbox(dbPool, cloudTasksClient, reportError),
  email: buildReguaEmailSender(),
  signer: { sign: (stepId) => (reguaTokens ? reguaTokens.issue(stepId, 'baixa', new Date()) : null) },
  reportError,
  isProduction: process.env.NODE_ENV === 'production',
});
app.use('/api/internal', systemContextMiddleware('job:regua'), internalAuthMiddleware, createReguaInternalRoutes(reguaFire));
// spec 123 T043: a postulação (portal, botão, kanban) fecha a R01 e abre a R02 (cadastro incompleto) ou a R03.
const reguaEventDeps = {
  repo: reguaRepo,
  scheduler: new CloudTasksReguaScheduler(cloudTasksClient),
  clock: { now: () => new Date() },
  facts: new PgReguaFactsReader(dbPool),
};
// spec 123 T057: horários do encuadre = agenda do recrutador da vaga (assignee_uid) pelo EnquadreEventService; o Calendar/Meet é o do stack (dublê em teste).
const reguaSlots = createReguaSlotsProvider({ db: dbPool, enquadre: enquadreEventService, clock: reguaEventDeps.clock });
// spec 123 T055/T057: resposta do prestador (botão, dígito ou link "declinar"/"agendar") entra na mesma máquina da régua.
const reguaEvents = new HandleReguaEventUseCase(reguaEventDeps);
const reguaReply = new HandleReguaReplyUseCase({
  repo: reguaRepo,
  locator: new PgReguaReplyLocator(dbPool),
  events: reguaEvents,
  decliner: new PgInviteDecliner(dbPool, pubsubClient),
  slots: new ChooseEncuadreSlotUseCase({ repo: reguaRepo, slots: reguaSlots, events: reguaEvents, reportError }),
});
const reguaNextPrescreening = new OpenNextPrescreeningUseCase(reguaEventDeps); // spec 137: um questionário por vez
const reguaApplicationDeps = {
  open: new OpenReguaUseCase(reguaEventDeps),
  handle: new HandleReguaEventUseCase(reguaEventDeps),
  registrationComplete: async (workerId: string) => {
    const missing = await readWorkerMissingFields(dbPool, workerId);
    if (missing === null) throw new Error('worker completeness unavailable'); // não é "incompleto": o evento é retentado
    return missing.length === 0;
  },
};
domainEventProcessor.registerHandler('application.created', createReguaApplicationHandler(reguaApplicationDeps));
// Tentativa barrada por cadastro incompleto (403, sem candidatura): é o que abre a R02 para quem nunca chega ao application.created.
domainEventProcessor.registerHandler('application.blocked', createReguaApplicationBlockedHandler(reguaApplicationDeps));
// Rejeitada à mão (Kanban ou quadro do encuadre): para os lembretes do questionário (R03) daquela vaga.
domainEventProcessor.registerHandler('application.rejected', createReguaApplicationRejectedHandler({ ...reguaApplicationDeps, next: reguaNextPrescreening, repo: reguaRepo }));
// spec 123 SUP-37: cadastro completo fecha a R02 e abre a próxima R03. O processador guarda UM handler por evento, então o
// `PromoteBlockedApplications` (existente, intocado) e a régua rodam em fila; um falho não impede o outro e o erro volta para o retry.
const promoteBlockedOnRegistration = createPromoteBlockedApplicationsHandler(dbPool);
const reguaOnRegistration = createReguaRegistrationCompletedHandler({
  handle: new HandleReguaEventUseCase(reguaEventDeps),
  next: reguaNextPrescreening,
});
domainEventProcessor.registerHandler('worker.registration_completed', async (payload, meta) => {
  const failures: unknown[] = [];
  for (const run of [promoteBlockedOnRegistration, reguaOnRegistration]) {
    try { await run(payload, meta); } catch (err) { failures.push(err); }
  }
  if (failures.length > 0) throw failures[0];
});
// spec 123 T047: vaga criada → R01 para os ATs no raio (5 km; 10 km se < 50) e sinal manual para o resto; não envia o template antigo.
domainEventProcessor.registerHandler('vacancy.created', createVacancyAutoInviteHandler(dbPool, {
  open: new OpenReguaUseCase(reguaEventDeps),
  openManual: new OpenManualContactUseCase({ repo: reguaRepo, clock: reguaEventDeps.clock }),
  facts: reguaEventDeps.facts,
  repo: reguaRepo,
  clock: reguaEventDeps.clock,
  isProduction: process.env.NODE_ENV === 'production',
}));
// spec 123 T045: vaga fechada/baixada (4 escritores de status) → C-E em toda R01 aberta dela.
domainEventProcessor.registerHandler('vacancy.closed', createReguaVacancyClosedHandler({
  repo: reguaRepo,
  handle: new HandleReguaEventUseCase(reguaEventDeps),
  next: reguaNextPrescreening,
}));
app.use(
  '/api/internal',
  systemContextMiddleware('job:internal'),
  internalAuthMiddleware,
  createAnaCareHoursSyncInternalRoutes(anaCareHoursSyncController),
);
// spec 048: varredura diária dos lembretes de contato pendente do PT (Cloud Scheduler, 09:00 AR) — outbox, sem Cloud Tasks.
app.use(
  '/api/internal',
  systemContextMiddleware('job:pt-contact-reminders'),
  internalAuthMiddleware,
  createTherapeuticContactRemindersInternalRoutes(new TherapeuticContactRemindersInternalController()),
);

// spec 069 F4: rotina diária do itinerário (derivação do estado → alerta "Sin cubrir"; Cloud Scheduler, 06:00 America/Argentina/Buenos_Aires).
app.use(
  '/api/internal',
  systemContextMiddleware('job:itinerary-daily'),
  internalAuthMiddleware,
  createItineraryDailyInternalRoutes(new ItineraryDailyInternalController(buildDailyWorkerNotices())),
);

// emenda 077 §5 (F6): alerta de presença à coordenação (turno sem saída 4 h depois do fim; entrada recusada sem entrada aceita). Cloud Scheduler a cada 15 min.
app.use(
  '/api/internal',
  systemContextMiddleware('job:presence-alerts'),
  internalAuthMiddleware,
  createPresenceAlertsInternalRoutes(new PresenceAlertsInternalController()),
);

// change reporte-diario-pendente-om-cifra (D840/DC-5): alerta do informe pendente à coordenação. Agendador PRÓPRIO (o `presence-alerts` NÃO liga junto); o job nasce pausado no terraform.
mountDailyReportPendingAlertsInternal(app, new DailyReportPendingAlertsInternalController()); // `/api/internal/daily-report/pending-alerts`, com `systemContextMiddleware` e `internalAuthMiddleware`
mountRelinkCheckInternal(app, new CheckRelinkStillBlockedUseCase(new PgRelinkBlockReader())); // `/api/internal/workers/relink-check` (Cloud Tasks)

// spec 095 T-095-31: processador da inbox do Talentum (push do Pub/Sub, só com o inboxId) + redrive manual. Mesmo guard dos jobs internos.
const talentumInboxProcessor = new ProcessTalentumInboxUseCase(
  dbPool,
  new TalentumInboxRepository(),
  new ProcessTalentumPrescreening(new TalentumPrescreeningRepository(), new WorkerRepository(), new JobPostingLookup(dbPool), dbPool, pubsubClient, talentumAlarmNotifier),
  {
    // A busca no Talentum (prefetch) roda FORA da transação do processador; `execute` só grava no client dela (T-095-30).
    prefetch: (data) => new CreateJobPostingFromTalentumUseCase(dbPool).prefetch(data),
    execute: (data, environment, client, prefetched) =>
      new CreateJobPostingFromTalentumUseCase(client ? txBoundPool(client) : dbPool)
        .execute(data, environment, prefetched as CreateJobPostingFromTalentumPrefetch | undefined),
  },
);
app.use(
  '/api/internal',
  systemContextMiddleware('job:talentum-inbox'),
  internalAuthMiddleware,
  createTalentumInboxInternalRoutes(new TalentumInboxInternalController(talentumInboxProcessor, dbPool)),
);
// spec 114: eventos do prescreening-service (push do Pub/Sub); idempotente por eventId, uma transação por evento.
// spec 123 T049: COMPLETED/ANALYZED também seguem para a régua (R03 → OK; R04 abre com S0; veredito → S2/S1b/fim).
// freeSlots (T057): 3 horários livres do recrutador da vaga; sem agenda (assignee_uid vazio/sem Google) o S2 pula e deixa o sinal VALIDATE_SHIFTS (SUP-20).
app.use(
  '/api/internal',
  systemContextMiddleware('job:prescreening-events'),
  internalAuthMiddleware,
  createPrescreeningEventsInternalRoutes(new ProcessPrescreeningServiceEvent(
    dbPool, new TalentumPrescreeningRepository(), pubsubClient, talentumAlarmNotifier,
    createReguaPrescreeningHandler({
      open: new OpenReguaUseCase(reguaEventDeps),
      handle: new HandleReguaEventUseCase(reguaEventDeps),
      next: reguaNextPrescreening,
      freeSlots: (jobPostingId) => reguaSlots.freeSlots(jobPostingId),
    }),
  )),
);
// spec 114 (T022): carga da cópia das perguntas de UMA vaga no prescreening-service (rota interna; ninguém a chama sozinho).
app.use(
  '/api/internal',
  systemContextMiddleware('job:prescreening-questionnaire-load'),
  internalAuthMiddleware,
  createPrescreeningQuestionnaireInternalRoutes(buildLoadJobPostingQuestionnaireUseCase(dbPool)),
);
// spec 114: elegibilidade da prestadora (uid no corpo) para o prescreening-service, com OIDC da SA na allowlist
// PRESCREENING_ALLOWED_SAS (guarda na própria rota); mesma função do controller da rota pública /api/worker-applications/prescreening-eligibility.
app.use('/api/internal', systemContextMiddleware('job:prescreening-eligibility'), createPrescreeningEligibilityInternalRoutes(workerApplicationsController));
// spec 120 T608: lembrete do pré-screening do chat novo (mesma guarda PRESCREENING_ALLOWED_SAS); envio só Twilio/template oficial.
app.use(
  '/api/internal',
  systemContextMiddleware('job:prescreening-reminder'),
  createPrescreeningReminderInternalRoutes(
    new SendPrescreeningReminderUseCase(dbPool, messagingService, async (workerId) => {
      const resolved = await tokenService.resolveVariables({ worker_name: await tokenService.generate(workerId, 'worker_name') });
      return { worker_name: resolved.worker_name };
    }, new FcmReminderPushSender(dbPool, new KmsTokenCipher())),
  ),
);

// spec 049 F4: teste diário do vínculo do Tactiq + aviso no sino por transição + alarme 48 h (Cloud Scheduler, 1×/dia).
app.use(
  '/api/internal',
  systemContextMiddleware('job:admission-tactiq-check'),
  internalAuthMiddleware,
  createTactiqCheckInternalRoutes(new TactiqCheckInternalController(tactiqLinkService)),
);

// spec 050 F15 + spec 049 F5: relatório diário do Chrome e job de 15 min do fim da call (ordem preservada).
registerAdmissionInternalJobRoutes(app, { db: admissionDb, externals: admissionExternals, events: admissionEvents, importer: admissionImportService });
// spec 052 F3: fim de call do enquadre (jobs separados dos da admissão, D506); mesma Meet API, fonte/destino próprios.
registerEnquadreInternalJobRoutes(app, {
  db: admissionDb,
  meet: admissionExternals.meet,
  // spec 123 T051/T057: presença medida → R04 (present encerra; absent abre o S4b com os horários livres do recrutador; sem agenda, pula e deixa o sinal).
  regua: createReguaPresenceHandler({ handle: new HandleReguaEventUseCase(reguaEventDeps), freeSlots: (jobPostingId) => reguaSlots.freeSlots(jobPostingId) }),
  import: { tokens: tactiqLinkService, mcp: admissionExternals.tactiq.mcp, vault: admissionExternals.enquadreVault, summary: admissionExternals.enquadreSummary, notices: enquadreImportNotices },
});

// spec 049 F6: importação do Tactiq (MCP -> provas -> cofre -> Vertex -> PDF -> documento). Roda depois do job de 15 min (a F5 grava
// `conference_ended_at` e `import_status='pending'`). Cloud Scheduler, a cada 15 min.
app.use(
  '/api/internal',
  systemContextMiddleware('job:admission-import'),
  internalAuthMiddleware,
  createAdmissionImportInternalRoutes(
    new AdmissionImportInternalController(
      admissionImportService,
    ),
  ),
);

// Cloud Tasks: 30-min-before admission reminder (queue: admission-reminders).
// Kept on the app (not the notification router) to avoid a notification→matching
// import; guarded by the same internalAuthMiddleware (X-Internal-Secret).
const admissionReminderController = new AdmissionReminderController(
  new AdmissionReminderService(admissionMessaging, admissionMessageContent, dbPool),
);
app.post('/api/internal/reminders/admission-30min', routeClass('service'), internalAuthMiddleware, systemContextMiddleware('job:admission-reminder'), (req: Request, res: Response) =>
  admissionReminderController.handle(req, res),
);

// spec 119 §9.6: Google Calendar -> nós (RSVP pelo Gmail). Webhook público (o token do canal é a prova de origem) e job
// de hora em hora do Scheduler (X-Internal-Secret). Sem ENQUADRE_CALENDAR_WEBHOOK_URL o job lê as respostas, não cria canal
// e devolve 500 (spec 140 DF-7).
const enquadreWatchGateway = new GoogleCalendarWatchGateway();
const enquadreWatchChannels = new CalendarWatchChannelRepository();
const enquadreRsvpImporter = new ImportCalendarRsvps(dbPool, enquadreWatchGateway);
// spec 140 DF-11: correção de hora em hora dos convidados (só o job; o webhook nunca a chama).
const enquadreGuestReconciler = new ReconcileEnquadreGuests({
  db: dbPool,
  gateway: enquadreWatchGateway,
  calendar: admissionExternals.calendar,
  env: process.env,
  impersonateEmail: enquadreImpersonateEmail,
});
const googleCalendarWebhookRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests' },
});
const googleCalendarWebhookController = new GoogleCalendarWebhookController(
  (channelId) => withActorContext(dbPool, (c) => enquadreWatchChannels.findLiveByChannelId(c, channelId)),
  enquadreRsvpImporter,
);
app.post('/api/webhooks/google-calendar', systemContextMiddleware('webhook:google-calendar'), routeClass('service'), googleCalendarWebhookRateLimit, (req: Request, res: Response) =>
  googleCalendarWebhookController.handle(req, res),
);
app.post('/api/internal/enquadre/calendar-watch/renew', routeClass('service'), internalAuthMiddleware, systemContextMiddleware('job:enquadre-calendar-watch'), async (_req: Request, res: Response) => {
  const webhookUrl = process.env.ENQUADRE_CALENDAR_WEBHOOK_URL?.trim() || undefined;
  const calendarIdByCountry: Record<string, string> = {};
  for (const country of ['AR', 'BR'] as const) {
    const id = process.env[enquadreCalendarIdEnvName(country)]?.trim();
    if (id) calendarIdByCountry[country] = id;
  }
  try {
    const out = await new RenewCalendarWatchChannels(dbPool, enquadreWatchGateway, enquadreRsvpImporter, {
      calendarIdByCountry,
      webhookUrl,
      reconciler: enquadreGuestReconciler,
    }).execute();
    res.status(out.errors > 0 ? 500 : 200).json({ success: out.errors === 0, ...out });
  } catch (error) {
    reportError(toSafeError(error), { source: 'EnquadreCalendarWatchRenew' });
    res.status(500).json({ success: false, error: 'Internal error' });
  }
});

// ========== Permissões (painel de grupos, grupo 2) ==========
// Neutro por padrão: registra os handlers de invalidação de cache, publica o
// catálogo em /.well-known (guard interno) e mede staff sem grupo. Os syncs que
// ESCREVEM no banco são gated (ver wirePermissionsModule).
wirePermissionsModule({
  app,
  boundary: permissionsBoundary,
  events: domainEventProcessor,
  internalGuard: internalAuthMiddleware,
});

// ========== MCP Server (feature-gated via MCP_ENABLED=true) ==========
if (process.env.MCP_ENABLED === 'true') {
  const { mountMcpRoutes } = require('@modules/mcp/bootstrap/mountMcpRoutes') as typeof import('@modules/mcp/bootstrap/mountMcpRoutes');
  mountMcpRoutes(app, dbPool, { twilio: twilioMessagingService });
}

// ========== Webhooks + Server start (async: ClickUp controller init) ==========
// Logic extracted to src/bootstrap/startServer.ts (line-limit compliance).
// `.catch` explícito: o boot valida a membership de app_runtime/app_system
// quando COUNTRY_RLS_ENABLED=true (ver assertDbRoleMembership). Falhou, o
// processo MORRE — servir com RLS sem grant é servir tela vazia calada, e a
// revisão anterior do Cloud Run continua atendendo enquanto esta não sobe.
startServer(app, useCerbos, { twilioMessagingService, periskopeMessagingService }, {
  // ANTES do listen e com TODAS as rotas montadas: varre o router, publica o
  // índice do guard e sincroniza o catálogo. Lança em UM caso só — engine
  // ligado com a migração de dados não marcada em `iam.rollout_state` —, e aí o
  // processo MORRE de propósito e a revisão anterior do Cloud Run segue
  // servindo. Qualquer outra falha aqui é logada e o boot segue: derrubar
  // worker-functions por causa do painel tiraria do ar app do prestador, leads
  // e webhooks (lex C2).
  beforeListen: () => runPermissionsBootTasks(app, permissionsBoundary),
  reguaReply,
})
  .catch((err) => {
    console.error('[startup] falha fatal ao subir o servidor:', err);
    process.exit(1);
  });

export { app };
