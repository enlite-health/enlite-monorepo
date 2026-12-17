// Portas da régua (spec 123 §9.1). Só tipos do domínio: nenhum import de infraestrutura.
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
};

export interface ReguaRepository {
  /** Abre a instância; devolve null se já há uma aberta para a mesma chave (EXCLUDE do banco). */
  openInstance(input: { regua: ReguaKind; workerId: string; jobPostingId: string | null; startedAt: Date }): Promise<ReguaInstanceRow | null>;
  findOpenInstances(filter: { workerId: string; regua?: ReguaKind; jobPostingId?: string | null }): Promise<ReguaInstanceRow[]>;
  endInstance(instanceId: string, reason: EndReason, endedAt: Date): Promise<void>;
  /** Idempotente por (instanceId, stepCode, medium). */
  scheduleSteps(instanceId: string, steps: StepSpec[]): Promise<ReguaStepRow[]>;
  cancelSteps(instanceId: string, codes: StepCode[]): Promise<void>;
  getStep(stepId: string): Promise<ReguaStepRow | null>;
  markQueued(stepId: string, ref: { outboxId?: string; emailMessageId?: string }): Promise<void>;
  markSkipped(stepId: string, skipReason: string): Promise<void>;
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
