// Portas da régua (spec 123 §9.1). Só tipos do domínio: nenhum import de infraestrutura.
import type { DeclineReason } from '../domain/regua01Invite';
import type {
  EndReason, Medium, ReguaKind, RecruiterSignalKind, StepCode, StepSpec, StepStatus, Variant,
} from '../domain/types';

export interface Clock {
  now(): Date;
}

export type ReguaInstanceRow = {
  id: string;
  regua: ReguaKind;
  workerId: string;
  jobPostingId: string | null;
  startedAt: Date;
  endedAt: Date | null;
  endReason: EndReason | null;
};

export type ReguaStepRow = {
  id: string;
  instanceId: string;
  stepCode: StepCode;
  medium: Medium;
  variant: Variant;
  dueAt: Date;
  status: StepStatus;
  skipReason: string | null;
  /** S2/S2_RE/S4B: os 3 horários oferecidos (SUP-24). null nos demais passos. */
  offeredSlots: Date[] | null;
};

export type WorkerVacancyRow = { jobPostingId: string; title: string };

export interface ReguaRepository {
  /** Abre a instância; devolve null se já há uma aberta para a mesma chave (EXCLUDE do banco). */
  openInstance(input: { regua: ReguaKind; workerId: string; jobPostingId: string | null; startedAt: Date }): Promise<ReguaInstanceRow | null>;
  findOpenInstances(filter: { workerId: string; regua?: ReguaKind; jobPostingId?: string | null }): Promise<ReguaInstanceRow[]>;
  endInstance(instanceId: string, reason: EndReason, endedAt: Date): Promise<void>;
  /**
   * Upsert por (instanceId, stepCode, medium). Passo ainda SCHEDULED só tem o due_at atualizado (SUP-25);
   * QUEUED/SKIPPED/CANCELLED/FIRED nunca voltam. Devolve a linha de cada passo pedido, como está no banco.
   */
  scheduleSteps(instanceId: string, steps: StepSpec[]): Promise<ReguaStepRow[]>;
  cancelSteps(instanceId: string, codes: StepCode[]): Promise<void>;
  getStep(stepId: string): Promise<ReguaStepRow | null>;
  markQueued(stepId: string, ref: { outboxId?: string; emailMessageId?: string }): Promise<void>;
  markSkipped(stepId: string, skipReason: string): Promise<void>;
  /** Só TIMER termina em FIRED (SUP-22); só sai de SCHEDULED. */
  markFired(stepId: string): Promise<void>;
  /** Passo atual (derivado): o SCHEDULED de menor due_at. */
  currentStep(instanceId: string): Promise<ReguaStepRow | null>;
  /** Lista de vagas da R02 (derivada): as postulações do worker. */
  listWorkerVacancies(workerId: string): Promise<WorkerVacancyRow[]>;
  /** Último declínio (WORKER_DECLINED) do worker dentro da janela de 30 d até `now`; null se não houve (SUP-4). */
  lastDeclinedAt(workerId: string, now: Date): Promise<Date | null>;
  /** Grava o motivo no declínio mais recente do par worker×vaga; false se não há declínio ou o motivo já existe. */
  recordDeclineReason(workerId: string, jobPostingId: string, reason: DeclineReason): Promise<boolean>;
  openSignal(instanceId: string, kind: RecruiterSignalKind, openedAt: Date): Promise<void>;
}

export interface ReguaScheduler {
  /** Task nomeada `regua-<stepId>` (dedupe nativo); corpo leva só o stepId (DF-24). */
  schedule(stepId: string, dueAt: Date): Promise<void>;
  cancel(stepId: string): Promise<void>;
}

export interface EmailSender {
  /** Devolve o id da mensagem aceita pelo provedor (x-message-id). */
  send(input: { to: string; subject: string; html: string }): Promise<{ messageId: string }>;
}
