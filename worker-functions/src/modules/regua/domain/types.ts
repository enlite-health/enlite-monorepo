// Domínio puro da régua de comunicação (spec 123 §9.1/§9.2): sem I/O, sem pg/axios/express/@nestjs.

// Nomes dos eventos novos (outbox domain_events). Padrão: WorkerStatusTransitions.ts:26.
export const APPLICATION_CREATED_EVENT = 'application.created';
export const VACANCY_CLOSED_EVENT = 'vacancy.closed';
// Tentativa de postulação barrada por cadastro incompleto: não há candidatura (nada de `application.created`), mas é o
// único gatilho que o prestador da R02 pode produzir.
export const APPLICATION_BLOCKED_EVENT = 'application.blocked';
// A candidatura foi levada a REJECTED à mão (Kanban ou quadro do encuadre): a régua do questionário (R03) da vaga para.
export const APPLICATION_REJECTED_EVENT = 'application.rejected';

export type ApplicationCreatedPayload = {
  applicationId: string;
  workerId: string;
  vacancyId: string;
  source: 'invite' | 'portal' | 'kanban';
};

export type ApplicationBlockedPayload = Omit<ApplicationCreatedPayload, 'applicationId'>;

export type ApplicationRejectedPayload = Omit<ApplicationCreatedPayload, 'source'>;

export type VacancyClosedPayload = {
  vacancyId: string;
  status: 'CLOSED' | 'DE_BAJA';
  closedAt: string; // ISO-8601
};

// Espelham os CHECKs de regua_instances / regua_steps / regua_recruiter_signals (migration 621).
export const REGUA_KINDS = ['R01_INVITE', 'R02_PENDING_PROFILE', 'R03_PRESCREENING', 'R04_ENCUADRE'] as const;
export type ReguaKind = (typeof REGUA_KINDS)[number];

// TIMER (SUP-22): passo que não envia mensagem (T3, P_SIG_*, S2_END, S4B_END); termina em FIRED, nunca QUEUED/SKIPPED.
export const MEDIUMS = ['WHATSAPP', 'EMAIL', 'TIMER'] as const;
export type Medium = (typeof MEDIUMS)[number];

export const VARIANTS = ['NONE', 'A', 'B', 'URGENT', 'MULTI'] as const;
export type Variant = (typeof VARIANTS)[number];

export const RECRUITER_SIGNAL_KINDS = [
  'CALL_PROFILE',
  'CALL_PRESCREENING',
  'BLOCKED_PRESCREENING',
  'VALIDATE_SHIFTS',
  'MANUAL_OUT_OF_RADIUS',
] as const;
export type RecruiterSignalKind = (typeof RECRUITER_SIGNAL_KINDS)[number];

export const STEP_STATUSES = ['SCHEDULED', 'QUEUED', 'SKIPPED', 'CANCELLED', 'FIRED'] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

export type EndReason = 'SEQUENCE_FINISHED' | 'STOPPED_BY_EVENT';

// Passos das 4 réguas (fonte/regua-de-comunicacao.md). step_code é text no banco (sem CHECK).
export const STEP_CODES = [
  // R01
  'C0', 'C_L1', 'C_L2', 'C_E',
  'C_L2_YES', // link da vaga em resposta ao botão "Sim, quero a vaga" do C-L2
  'R', // resposta ao "Declinar" (pede o motivo)
  // R02
  'T1', 'T1B', 'T2', 'T3', 'F',
  // R03
  'P0', 'P_L1', 'P_L2', 'P_L3', 'P_L4', 'P_E', 'OK',
  // R03: timers de borda do diagrama F4 (+24 h / +48 h). Não enviam mensagem: ao vencer, viram sinal do recrutador.
  'P_SIG_24H', 'P_SIG_48H',
  // R04
  'S0', 'S1B', 'S2', 'S2R', 'S3', 'S4_24H', 'S4_15M', 'S4B',
  // R04: timers de fim (+24 h sem escolha, SUP-2). Não enviam mensagem: ao vencer, encerram a instância.
  'S2_END', 'S4B_END',
  // R04: reoferta/reagendamento. (instance_id, step_code, medium) é UNIQUE: repetir S2/S3/S4 com o mesmo código
  // seria descartado em silêncio. Mesmo texto do passo de origem (SLOT_TAKEN, DF-15; S4b escolhido, fonte nota final).
  'S2_RE', 'S3_RE', 'S4_24H_RE', 'S4_15M_RE',
] as const;
export type StepCode = (typeof STEP_CODES)[number];

export type StepSpec = {
  stepCode: StepCode;
  medium: Medium;
  variant: Variant;
  dueAt: Date;
  /** Passo que nasce já pulado (SUP-20: sem agenda do recrutador, sem 3 horários). O adaptador grava SKIPPED + skip_reason. */
  skipReason?: string;
  /** Os 3 horários oferecidos por S2/S2_RE/S4B (SUP-24): fato gravado no passo, a escolha 1/2/3 lê dali. */
  offeredSlots?: Date[];
};

export type RecruiterSignal = { kind: RecruiterSignalKind };

/** Saída de start()/on() de cada máquina: o que agendar, o que cancelar, se encerra, sinal ao recrutador. */
export type Plan = {
  schedule: StepSpec[];
  cancel: StepCode[];
  end?: EndReason;
  signal?: RecruiterSignal;
};
