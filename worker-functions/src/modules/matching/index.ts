// ── Domain ───────────────────────────────────────────────────────
export * from './domain/Encuadre';
export * from './domain/TalentumPrescreening';
export * from './domain/WorkerJobApplication';
export * from './domain/WorkerOccupation';
export * from './domain/WorkerLocation';
export * from './domain/FunnelTableRow';

// ── Infrastructure ───────────────────────────────────────────────
export { FunnelTableRepository } from './infrastructure/FunnelTableRepository';
export { EncuadreRepository } from './infrastructure/EncuadreRepository';
export { EncuadreQueryRepository } from './infrastructure/EncuadreQueryRepository';
export * from './infrastructure/EncuadreMappers';
export { TalentumPrescreeningRepository } from './infrastructure/TalentumPrescreeningRepository';
export { WorkerApplicationRepository } from './infrastructure/WorkerApplicationRepository';
export { JobPostingARRepository } from './infrastructure/JobPostingARRepository';
export { JobPostingLookup } from './infrastructure/JobPostingLookup';
export { MatchmakingService } from './infrastructure/MatchmakingService';
export { GoogleCalendarService, googleCalendarService } from './infrastructure/GoogleCalendarService';
export { BlockedApplicationRepository } from './infrastructure/BlockedApplicationRepository';
export { BlockedApplicationQueryRepository } from './infrastructure/BlockedApplicationQueryRepository';
export type { BlockedAttemptDto, BlockedAggregates } from './infrastructure/BlockedApplicationQueryRepository';

// ── Application ──────────────────────────────────────────────────
export { GetFunnelTableUseCase } from './application/GetFunnelTableUseCase';
export { UpdateEncuadreResultUseCase } from './application/UpdateEncuadreResultUseCase';
export { ScheduleInterviewsUseCase } from './application/ScheduleInterviewsUseCase';
export { ProcessTalentumPrescreening } from './application/ProcessTalentumPrescreening';
export type { IJobPostingLookup } from './application/ProcessTalentumPrescreening';
export { ProcessPrescreeningServiceEvent } from './application/prescreening/ProcessPrescreeningServiceEvent';
export { createPrescreeningEventsInternalRoutes } from './interfaces/routes/prescreeningEventsInternalRoutes';
export { LoadJobPostingQuestionnaireUseCase } from './application/prescreening/LoadJobPostingQuestionnaireUseCase';
export { PgPrescreeningQuestionnaireSource } from './infrastructure/PgPrescreeningQuestionnaireSource';
export { HttpPrescreeningQuestionnaireClient, prescreeningServiceOptsFromEnv } from './infrastructure/HttpPrescreeningQuestionnaireClient';
export { buildLoadJobPostingQuestionnaireUseCase, buildQuestionnaireLoader } from './infrastructure/prescreeningQuestionnaireLoading';
export { createPrescreeningQuestionnaireInternalRoutes } from './interfaces/routes/prescreeningQuestionnaireInternalRoutes';
export { createPrescreeningEligibilityInternalRoutes } from './interfaces/routes/prescreeningEligibilityInternalRoutes';
export { createPrescreeningReminderInternalRoutes } from './interfaces/routes/prescreeningReminderInternalRoutes';
export { RecordBlockedAttemptUseCase } from './application/RecordBlockedAttemptUseCase';
export type { RecordBlockedAttemptParams } from './application/RecordBlockedAttemptUseCase';
export { CreateManualWjaWithEncuadreUseCase } from './application/CreateManualWjaWithEncuadreUseCase';
export type {
  CreateManualWjaWithEncuadreParams,
  CreateManualWjaWithEncuadreResult,
} from './application/CreateManualWjaWithEncuadreUseCase';
export { PromoteBlockedApplicationsUseCase } from './application/PromoteBlockedApplicationsUseCase';
export type { PromoteBlockedApplicationsResult } from './application/PromoteBlockedApplicationsUseCase';
export { createPromoteBlockedApplicationsHandler } from './application/PromoteBlockedApplicationsEventHandler';

// ── Interface — Controllers ──────────────────────────────────────
export { EncuadreController } from './interfaces/controllers/EncuadreController';
export * from './interfaces/controllers/EncuadreControllerHelpers';
export { WJAFunnelController } from './interfaces/controllers/WJAFunnelController';
export { WJAFunnelTableController } from './interfaces/controllers/WJAFunnelTableController';
export { EncuadreDashboardController } from './interfaces/controllers/EncuadreDashboardController';
export { VacanciesController } from './interfaces/controllers/VacanciesController';
export { VacancyMatchController } from './interfaces/controllers/VacancyMatchController';
export { VacancyTalentumController } from './interfaces/controllers/VacancyTalentumController';
export { TalentumWebhookController } from './interfaces/controllers/TalentumWebhookController';
export { AnalyticsController } from './interfaces/controllers/AnalyticsController';
export { AnalyticsDashboardController } from './interfaces/controllers/AnalyticsDashboardController';
export { InterviewSlotsController } from './interfaces/controllers/InterviewSlotsController';
export { PublicVacancyController } from './interfaces/controllers/PublicVacancyController';
export { VacancyCrudController } from './interfaces/controllers/VacancyCrudController';
// Vacancy INSERT building blocks — reused by ActivatePatientUseCase (case module)
// so the draft-vacancy creation on patient activation goes through the SAME SQL
// as POST /api/admin/vacancies (no duplicated INSERT).
export {
  buildInsertQuery,
  buildInsertParams,
  clientStatusRefusal,
  SOURCE_LOCKED_FIELDS,
  pickSourceLockedFields,
} from './interfaces/controllers/vacancyCrudHelpers';
export {
  VACANCY_STATUS_VALUES, CICLOS_DE_VIDA, CICLO_POR_STATUS, STATUS_GRAVAVEIS,
  cicloDeVidaDaVaga, cicloDeVidaSql, isCicloDeVida,
} from './domain/vacancyLifecycle';
export type { VacancyStatusValue, CicloDeVida } from './domain/vacancyLifecycle';
export {
  PACIENTE_QUE_PAUSA_A_VAGA, STATUS_QUE_TIRAM_DO_FEED, vagaPublicavel, vagaPublicavelSql,
} from './domain/vacancyPublication';
export type { VagaPublicacaoFatos } from './domain/vacancyPublication';
export { CORES, FAIXAS_DO_SEMAFORO, GRAVIDADE_DA_COR, corDoSemaforo, corDoSemaforoSql, piorCor } from './domain/vacancySemaphore';
export type { CorDoSemaforo, FaixaDoSemaforo } from './domain/vacancySemaphore';
export { semaforoContagemSql } from './infrastructure/vacancySemaphoreSql';
export { VacancySemaphoreReader } from './infrastructure/VacancySemaphoreReader';
export type { VacancyInsertParams, SourceLockedField } from './interfaces/controllers/vacancyCrudHelpers';
export { VacancyAddressReviewController } from './interfaces/controllers/VacancyAddressReviewController';
export { VacancySocialLinksController } from './interfaces/controllers/VacancySocialLinksController';
export { WorkerApplicationsController } from './interfaces/controllers/WorkerApplicationsController';
export { MyEnquadresController } from './interfaces/controllers/MyEnquadresController';
export { MyOpenPrescreeningController } from './interfaces/controllers/MyOpenPrescreeningController';
export { RecruitmentBlockedController } from './interfaces/controllers/RecruitmentBlockedController';

export { PublicJobsController } from './interfaces/controllers/PublicJobsController';
export { AdmissionSchedulingController } from './interfaces/controllers/AdmissionSchedulingController';
export { AdmissionSchedulingService, admissionSchedulingService } from './application/AdmissionSchedulingService';
export { ListActivePublicJobsUseCase } from './application/ListActivePublicJobsUseCase';
export { EnsureVacancyShortLinkUseCase } from './application/EnsureVacancyShortLinkUseCase';
export { PurgeVacancyShortLinksUseCase } from './application/PurgeVacancyShortLinksUseCase';
export { ShortIoClient } from './infrastructure/shortlinks/ShortIoClient';
export { ShortLinkService } from './infrastructure/shortlinks/ShortLinkService';
export { mapPublicJobRow } from './infrastructure/PublicJobMapper';
export type { PublicJobDto, PublicJobRow } from './domain/PublicJobDto';

// ── Interface — Routes ───────────────────────────────────────────
export { createAdminVacanciesRoutes } from './interfaces/routes/adminVacanciesRoutes';
export { createWorkerEncuadreRoutes } from './interfaces/routes/workerEncuadreRoutes';
export { default as talentumRoutes } from './interfaces/routes/talentumRoutes';
export { createAnalyticsRoutes, ADMIN_ANALYTICS_FAMILY } from './interfaces/routes/analyticsRoutes';
export { createRecruitmentRoutes, ADMIN_RECRUITMENT_FAMILY } from './interfaces/routes/recruitmentRoutes';
export { createWorkerApplicationsRoutes } from './interfaces/routes/workerApplicationsRoutes';
