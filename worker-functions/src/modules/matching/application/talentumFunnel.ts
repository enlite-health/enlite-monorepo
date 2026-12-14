/**
 * Adaptador fino: as regras do funil moraram aqui até a extração (spec 114, T020) e agora vivem no módulo neutro
 * `./prescreening/prescreeningFunnel`. Os nomes antigos seguem exportados para nenhum chamador mudar.
 */
export {
  deriveFunnelStage, mirrorStatusFor, funnelStageFromStoredStatus, toPersistedFunnelStage,
  applyNotQualifiedTransition, applyExpiredTransition, isAutomaticActor, isOurHumanActor,
  detectManualChange, lastTrailActor, evaluateFunnelGuard, revertAutoRejectionOnPositiveVerdict,
  PRESCREENING_EXPIRED_REASON as TALENTUM_EXPIRED_REASON,
  PRESCREENING_MANUAL_ACTOR_ID as TALENTUM_MANUAL_ACTOR_ID,
  insertPrescreeningWorker as insertTalentumWorker,
} from './prescreening/prescreeningFunnel';
export type {
  FunnelGuard,
  InsertPrescreeningWorkerResult as InsertTalentumWorkerResult,
} from './prescreening/prescreeningFunnel';
