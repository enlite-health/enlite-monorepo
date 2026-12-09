import {
  ProcessPrescreeningEvent,
  type ProcessPrescreeningEventOptions,
  type ProcessPrescreeningEventResult,
  type IPrescreeningConflictNotifier,
} from './prescreening/ProcessPrescreeningEvent';

/**
 * Adaptador fino do webhook da Talentum (spec 114, T020): o processamento vive em `ProcessPrescreeningEvent`.
 * A entrada do webhook já tem a forma que o consumidor neutro espera, então não há tradução; os nomes antigos
 * seguem exportados para nenhum chamador nem teste mudar.
 */
export type {
  WebhookEnvironment, LookupOpts, IWorkerLookup, IJobPostingLookup,
} from './prescreening/ProcessPrescreeningEvent';
export type ProcessTalentumPrescreeningOptions = ProcessPrescreeningEventOptions;
export type ProcessTalentumPrescreeningResult = ProcessPrescreeningEventResult;
export type ITalentumConflictNotifier = IPrescreeningConflictNotifier;

export class ProcessTalentumPrescreening extends ProcessPrescreeningEvent {}
