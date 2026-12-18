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
