/**
 * Portas do ajuste de hora da coordenação (spec 126 F5). O attendance é o dono do ajuste e da regra (janela, sobreposição, "outro uid decide");
 * o WF só confere a célula (na rota), o país do ator e repassa o uid do TOKEN. `note` é texto curto de quem lança: passa ao attendance e volta só na
 * fila de pendentes (para quem decide) — nunca entra em log.
 */
export const ADJUSTMENT_REASONS = ['FORGOT_CHECK_IN', 'FORGOT_CHECK_OUT', 'DEVICE_FAILURE', 'WRONG_SHIFT', 'OTHER', 'EXTRA_TIME'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export const ADJUSTMENT_DECISIONS = ['APPROVED', 'REFUSED'] as const;
export type AdjustmentDecision = (typeof ADJUSTMENT_DECISIONS)[number];

export interface RequestAdjustmentInput {
  adjustmentId: string;
  occurrenceId: string;
  slotId: string;
  onDate: string;
  workerId: string;
  country: string;
  adjustedFrom: string;
  adjustedTo: string;
  reasonCode: AdjustmentReason;
  note: string | null;
  requestedByUid: string;
}

export interface DecideAdjustmentInput {
  adjustmentId: string;
  state: AdjustmentDecision;
  decidedByUid: string;
  /** Países efetivos do ator: ajuste de outro país = 404 no attendance, nada gravado. */
  countries: string[];
}

export interface AdjustmentReceipt {
  adjustmentId: string;
  state: 'PENDING' | AdjustmentDecision;
}

export interface PendingAdjustment {
  adjustmentId: string;
  occurrenceId: string;
  workerId: string;
  country: string;
  onDate: string;
  adjustedFrom: string;
  adjustedTo: string;
  reasonCode: string;
  note: string | null;
  requestedByUid: string;
  receivedAt: string;
}

/** O pendente como a tela de quem decide o lê (spec 126 F10): + turno, prestador e caso (mesmo enriquecimento da fila) e o nome de quem lançou. */
export interface PendingAdjustmentView extends PendingAdjustment {
  workerName: string | null;
  caseNumber: number | null;
  startTime: string | null;
  endTime: string | null;
  /** `null` = sem nome resolvível; a tela diz "otra persona". */
  requestedByName: string | null;
}

/** Espelho do tempo de uma ocorrência (medido, extensão, ajuste) como o prestador vê. Nunca leva `note`. `counted` = a união (nada soma em dobro). */
export interface TimeMirrorLine {
  type: 'MEASURED' | 'EXTENSION' | 'ADJUSTMENT';
  from: string;
  to: string | null;
  state: 'COUNTED' | 'PENDING' | 'REFUSED' | 'OPEN';
  counts: boolean;
}
export interface TimeMirror {
  occurrenceId: string;
  asOf: string;
  countedSeconds: number;
  incomplete: 'NONE' | 'NO_START' | 'NO_END';
  lines: TimeMirrorLine[];
}

/** Dono: o attendance. Falha de rede/contrato lança `PresenceUnavailableError`; resposta 400/404/409/422 do attendance, `PresenceTimeUpstreamError`. */
export interface PresenceTimeGateway {
  pending(query: { country: string }): Promise<PendingAdjustment[]>;
  request(input: RequestAdjustmentInput): Promise<AdjustmentReceipt>;
  decide(input: DecideAdjustmentInput): Promise<AdjustmentReceipt>;
  mirror(occurrenceId: string): Promise<TimeMirror>;
}

/** 4xx do attendance repassado. `code` é de conjunto fechado (`UPSTREAM_TIME_CODES`), nunca corpo cru. */
export class PresenceTimeUpstreamError extends Error {
  constructor(readonly status: 400 | 404 | 409 | 422, readonly code: string) {
    super(`presence_time_upstream:${status}:${code}`);
    this.name = 'PresenceTimeUpstreamError';
  }
}

/** O ator não tem país concedido, ou pediu um país fora do escopo dele. */
export class PresenceTimeScopeError extends Error {
  constructor() {
    super('presence_time_scope');
    this.name = 'PresenceTimeScopeError';
  }
}

/**
 * Fechamento do período da folha (spec 126 F8/T805). O attendance é o dono do período e da regra (pendência, duas pessoas); o WF confere a célula
 * (`payroll_period:close` / `payroll_period:reopen`, na rota), o país do ator e repassa o uid do TOKEN. Nada de `countries` no corpo ao attendance.
 */
export const PAYROLL_PENDING_KINDS = ['PLACE_PENDING', 'ADJUSTMENT_UNDECIDED', 'OCCURRENCE_OPEN', 'OCCURRENCE_OPEN_WITHOUT_CHECK_IN'] as const;
export type PayrollPendingKind = (typeof PAYROLL_PENDING_KINDS)[number];

export interface PeriodCommand {
  country: string;
  /** Sempre o dia 1 (`YYYY-MM-01`). */
  period: string;
  actorUid: string;
}

export interface PeriodReceipt {
  country: string;
  period: string;
  state: 'CLOSED' | 'REOPENING' | 'OPEN';
  /** Só no fechar: quantas linhas a foto congelou. */
  lines?: number;
}

/** Estado do período como o attendance o lê (spec 126 F10). Attendance antigo manda só `state`: os outros chegam `null`. */
export interface PeriodState {
  country: string;
  period: string;
  state: PeriodReceipt['state'];
  closedAt: string | null;
  lineCount: number | null;
  reopenRequestedByUid: string | null;
  reopenRequestedAt: string | null;
}

/** O que sai para a tela: o uid de quem pediu a reabertura NÃO sai; sai o nome (se houver) e se o ator é quem pediu. */
export interface PeriodStateView extends Omit<PeriodState, 'reopenRequestedByUid'> {
  reopenRequestedByName: string | null;
  isRequester: boolean;
}

/** Dono: o attendance. Mesmo contrato de erro do `PresenceTimeGateway`. */
export interface PayrollPeriodGateway {
  periodState(query: { country: string; period: string }): Promise<PeriodState>;
  closePeriod(cmd: PeriodCommand): Promise<PeriodReceipt>;
  requestReopen(cmd: PeriodCommand): Promise<PeriodReceipt>;
  approveReopen(cmd: PeriodCommand): Promise<PeriodReceipt>;
}

/** 409 `PERIOD_HAS_PENDING`: SÓ contagens e ids por espécie (nunca texto, uid ou nome). */
export class PayrollPendingError extends PresenceTimeUpstreamError {
  constructor(readonly counts: Partial<Record<PayrollPendingKind, number>>, readonly ids: Partial<Record<PayrollPendingKind, string[]>>) {
    super(409, 'PERIOD_HAS_PENDING');
  }
}

/** Turno de um prestador num dia, para o ajuste "sin fila" (spec 126 F10): o painel escolhe o turno em vez de digitar ids. `caseNumber` é o pseudônimo do caso, nunca nome. */
export interface WorkerShiftOption {
  occurrenceId: string;
  slotId: string;
  start: string;
  end: string;
  caseNumber: number | null;
}

/** Dono: o itinerário (WF). Os turnos do prestador no dia, com o `occurrenceId` já derivado (`occurrenceIdOf`, só no backend). */
export interface WorkerDayShiftLister {
  listForWorkerDay(workerId: string, date: string): Promise<ReadonlyArray<{ occurrenceId: string; slotId: string; patientId: string; country: string; startTime: string; endTime: string }>>;
}

/** `patients.case_number` por id do paciente (pseudônimo). */
export interface CaseNumberDirectory {
  caseNumbers(patientIds: string[]): Promise<Map<string, number>>;
}
