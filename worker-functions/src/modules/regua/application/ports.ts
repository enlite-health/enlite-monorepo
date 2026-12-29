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
  /** Todas as instâncias abertas da régua para a vaga, de qualquer worker (vaga fechou: avisa cada um). */
  findOpenInstancesByVacancy(regua: ReguaKind, jobPostingId: string): Promise<ReguaInstanceRow[]>;
  getInstance(instanceId: string): Promise<ReguaInstanceRow | null>;
  endInstance(instanceId: string, reason: EndReason, endedAt: Date): Promise<void>;
  /**
   * Upsert por (instanceId, stepCode, medium). Passo ainda SCHEDULED só tem o due_at atualizado (SUP-25);
   * QUEUED/SKIPPED/CANCELLED/FIRED nunca voltam. Devolve a linha de cada passo pedido, como está no banco.
   */
  scheduleSteps(instanceId: string, steps: StepSpec[]): Promise<ReguaStepRow[]>;
  cancelSteps(instanceId: string, codes: StepCode[]): Promise<void>;
  getStep(stepId: string): Promise<ReguaStepRow | null>;
  /** Todos os passos da instância, em qualquer status: dela se derivam as fases das máquinas (R04) e o "último meio a sair". */
  listSteps(instanceId: string): Promise<ReguaStepRow[]>;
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
  /** Tipos de sinal já abertos na instância (abertos ou resolvidos): a R04 distingue S0 de "em dúvida" por VALIDATE_SHIFTS. */
  signalKinds(instanceId: string): Promise<RecruiterSignalKind[]>;
}

export interface ReguaScheduler {
  /** Task nomeada `regua-<stepId>-<due_at em s>` (SUP-29); corpo leva só o stepId (DF-24). */
  schedule(stepId: string, dueAt: Date): Promise<void>;
  cancel(stepId: string, dueAt: Date): Promise<void>;
}

export interface EmailSender {
  /** Devolve o id da mensagem aceita pelo provedor (x-message-id). */
  send(input: { to: string; subject: string; html: string }): Promise<{ messageId: string }>;
}

/** Quem recebe: fatos do worker lidos pelo adaptador. `email` é null se não há e-mail ou se é de base importada (DF-13). */
export type ReguaRecipient = {
  country: string | null;
  hasLink: boolean;
  optedOut: boolean;
  isTest: boolean;
  email: string | null;
};

/** Fatos da vaga/worker que as máquinas pedem no contexto: fuso (DF-10), prioridade (DF-16), agenda (SUP-20), pendência (R03). */
export type ReguaContextFacts = { tz: string; priority: string | null; hasRecruiterCalendar: boolean; pendingItem: boolean };

/** Last 24 h of the person, over every vacancy: marketing notices that reached them, and whether Meta refused one for excess (63049). */
export type MarketingUsage = { last24h: number; metaLimited: boolean };

export interface PendingPrescreeningsReader {
  /** R03: how many questionnaires the worker is told are pending: the one of the current vacancy plus the ones still to have their turn. */
  pendingPrescreenings(workerId: string, currentJobPostingId: string | null): Promise<number>;
}

export interface ReguaFactsReader {
  /** null se o worker não existe. */
  recipient(workerId: string): Promise<ReguaRecipient | null>;
  contextFacts(workerId: string, jobPostingId: string | null): Promise<ReguaContextFacts>;
  /** R03: the questionnaire is still pending. False if completed, withdrawn, the application is already decided or the vacancy closed; an expired session still owes it. */
  owesPrescreening(workerId: string, jobPostingId: string): Promise<boolean>;
  /** R03: vacancy whose reminders come next, among the ones the worker applied to and still owes: the questionnaire already started, else the latest application. Never one whose sequence is open or was ignored to the end. */
  nextPrescreening(workerId: string, exceptJobPostingId: string | null): Promise<string | null>;
  /** Category Meta gave the template; null = unknown. */
  templateCategory(templateSlug: string): Promise<string | null>;
  marketingUsage(workerId: string, now: Date): Promise<MarketingUsage>;
}

/** Mensagem pronta do catálogo. WhatsApp: slug + variáveis (nome sai como token, nunca em claro). E-mail: assunto + HTML com links assinados. */
export type ReguaMessage =
  | { medium: 'WHATSAPP'; templateSlug: string; variables: Record<string, string> }
  | { medium: 'EMAIL'; subject: string; html: string };

export interface ReguaMessageComposer {
  /** null = o catálogo não tem texto para o passo. `linkToken` só vem preenchido no e-mail (DF-21). */
  compose(input: { step: ReguaStepRow; instance: ReguaInstanceRow; country: string | null; linkToken: string | null }): Promise<ReguaMessage | null>;
}

export interface ReguaLinkSigner {
  /** Token HMAC do link do e-mail (DF-21); null se `REGUA_LINK_HMAC_SECRET` não está configurado (SUP-17: falha fechada). */
  sign(stepId: string): string | null;
}

export interface ReguaOutbox {
  /** Linha em `messaging_outbox` que sai SEMPRE pela Twilio (SUP-15); opt-out e `is_test` são do OutboxProcessor. */
  enqueue(input: { workerId: string; jobPostingId: string | null; templateSlug: string; variables: Record<string, string> }): Promise<{ outboxId: string }>;
}

/** `reportError` de `@shared/logging`, injetado: o caso de uso só passa `code`/`name`, nunca texto de erro do provedor (DF-22). */
export type ReportError = (err: Error, context: Record<string, string>) => void;
