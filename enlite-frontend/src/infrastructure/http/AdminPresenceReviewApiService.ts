/**
 * A API da fila de revisão de presença da coordenação (emenda 077 §6) — `/api/admin/presence/*`.
 *
 * As rotas da fila exigem a célula `presence_exception:review`; as do ajuste de hora (`/api/admin/presence-time/*`, spec 126) exigem `presence_time:request`
 * (lançar) ou `presence_time:decide` (pendentes, decidir, espelho). Mostrar a tela ou não é da página, nunca daqui. O WF resolve nome do prestador e nº do caso
 * SÓ na leitura; o ESTADO (pendente/decidido) é do attendance — a tela não o recalcula, relê. Envelope `{success:true,data}` ou `{success:false,code}`.
 */
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import { ApiError } from './ApiError';

export const REVIEW_KINDS = ['EXCEPTION_PENDING', 'CLOCK_UNVERIFIED', 'ENTRY_REFUSED_NO_ENTRY'] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];

/** Lista fechada de 5 (§3.5): o painel mostra o texto, o attendance grava o código. */
export const RESOLUTION_CODES = ['INDOOR_CONFIRMED', 'ADDRESS_TO_FIX', 'PATIENT_ELSEWHERE_CONFIRMED', 'NOT_AT_PATIENT', 'NO_EVIDENCE'] as const;
export type ResolutionCode = (typeof RESOLUTION_CODES)[number];
export type PresenceDecision = 'APPROVED' | 'REFUSED';

export interface PresenceReviewItem {
  kind: ReviewKind;
  /** `event_id` (EXCEPTION_PENDING, CLOCK_UNVERIFIED) ou `occurrence_id` (ENTRY_REFUSED_NO_ENTRY). */
  id: string;
  /** Ids do próprio item (spec 126 F10): o ajuste nasce da linha com eles, nunca de outra busca. `slotId` null = sem turno, não admite ajuste. */
  occurrenceId: string;
  workerId: string;
  slotId: string | null;
  occurredAt: string;
  onDate: string | null;
  startTime: string | null;
  endTime: string | null;
  workerName: string | null;
  caseNumber: number | null;
  /** Motivo escolhido pela cuidadora (exceção de lugar) ou da 1ª recusa (entrada rechazada); `null` = o servidor detectou / não se aplica. */
  reason: string | null;
  exceptionKind: 'GEO_DECLARED' | 'GEO_SERVER_DISAGREES' | 'PLACE_UNPROVEN' | null;
  /** Metros inteiros, já arredondados pelo attendance. */
  distanceM: number | null;
  accuracyM: number | null;
}

export interface PresenceReviewPage {
  country: string;
  countries: string[];
  items: PresenceReviewItem[];
  nextCursor: string | null;
}

/** Lista fechada do motivo do ajuste (spec 126); `OTHER` exige texto curto. O servidor valida de novo. */
export const ADJUSTMENT_REASONS = ['FORGOT_CHECK_IN', 'FORGOT_CHECK_OUT', 'DEVICE_FAILURE', 'WRONG_SHIFT', 'OTHER', 'EXTRA_TIME'] as const;
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];
export type AdjustmentDecision = 'APPROVED' | 'REFUSED';

/** Um turno do prestador num dia: o `occurrenceId` é derivado SÓ no servidor; `caseNumber` é o pseudônimo do caso. */
export interface WorkerShiftOption {
  occurrenceId: string;
  slotId: string;
  /** `HH:MM` locais do país. */
  start: string;
  end: string;
  caseNumber: number | null;
}
export interface AdjustmentRequest {
  /** Chave de idempotência gerada na tela (uuid): repetir o mesmo envio não duplica. */
  adjustmentId: string;
  occurrenceId: string;
  slotId: string;
  /** `YYYY-MM-DD` do turno. */
  onDate: string;
  workerId: string;
  country: string;
  /** Instantes ISO-8601 COM fuso. */
  adjustedFrom: string;
  adjustedTo: string;
  reason: AdjustmentReason;
  /** Só com `OTHER` (até 280 caracteres); texto de saúde é proibido, o aviso é da tela. */
  note: string | null;
}

export interface AdjustmentReceipt {
  adjustmentId: string;
  state: 'PENDING' | AdjustmentDecision;
}

/** Ajuste pendente, como o WF devolve (camelCase). `note` só aqui, para quem decide; `requestedByUid` deixa a tela travar o aprovar do próprio solicitante. */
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
  /** Resolvidos pelo WF só na leitura (spec 126 F10); qualquer um pode faltar. `requestedByName` null = a tela diz "otra persona". */
  workerName: string | null;
  caseNumber: number | null;
  startTime: string | null;
  endTime: string | null;
  requestedByName: string | null;
}

export interface PendingAdjustmentsPage {
  country: string;
  countries: string[];
  items: PendingAdjustment[];
}

export interface TimeMirrorLine {
  type: 'MEASURED' | 'EXTENSION' | 'ADJUSTMENT';
  from: string;
  /** `null` = trecho ainda aberto. */
  to: string | null;
  state: 'COUNTED' | 'PENDING' | 'REFUSED' | 'OPEN';
  counts: boolean;
}

/** Espelho do tempo da ocorrência como a prestadora o vê; nunca leva `note`. `lines: []` = determinado, nada conta. */
export interface TimeMirror {
  occurrenceId: string;
  asOf: string;
  countedSeconds: number;
  incomplete: 'NONE' | 'NO_START' | 'NO_END';
  lines: TimeMirrorLine[];
}

/** Espécies de pendência que impedem o fechar (contrato do WF/attendance, spec 126 F8). */
export const PERIOD_PENDING_KINDS = ['PLACE_PENDING', 'ADJUSTMENT_UNDECIDED', 'OCCURRENCE_OPEN', 'OCCURRENCE_OPEN_WITHOUT_CHECK_IN'] as const;
export type PeriodPendingKind = (typeof PERIOD_PENDING_KINDS)[number];

export interface PeriodReceipt {
  country: string;
  period: string;
  state: 'CLOSED' | 'REOPENING' | 'OPEN';
  /** Só no fechar: quantas linhas a foto congelou. */
  lines?: number;
}

/** Estado do período, do SERVIDOR (spec 126 F10). O uid de quem pediu a reabertura não vem: vem o nome (se houver) e se o ator é quem pediu. */
export interface PeriodStateView {
  country: string;
  period: string;
  state: PeriodReceipt['state'];
  closedAt: string | null;
  lineCount: number | null;
  reopenRequestedAt: string | null;
  reopenRequestedByName: string | null;
  isRequester: boolean;
}

/** 409 `PERIOD_HAS_PENDING`: SÓ contagens e ids por espécie (o servidor nunca manda texto, uid ou nome). */
export class PeriodPendingError extends ApiError {
  constructor(readonly counts: Partial<Record<PeriodPendingKind, number>>, readonly ids: Partial<Record<PeriodPendingKind, string[]>>) {
    super({ success: false, error: 'PERIOD_HAS_PENDING', code: 'PERIOD_HAS_PENDING' }, 409);
  }
}

export class AdminPresenceReviewApiService {
  private static readonly authService = new FirebaseAuthService();

  private static baseURL(): string {
    return (import.meta as unknown as { env: Record<string, string> }).env?.VITE_API_WORKER_FUNCTIONS_URL ?? 'http://localhost:8080';
  }

  private static async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await AdminPresenceReviewApiService.authService.getIdToken();
    const response = await fetch(`${AdminPresenceReviewApiService.baseURL()}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await response.json().catch(() => ({}))) as { success?: boolean; data?: T; code?: string; error?: string; counts?: PeriodPendingError['counts']; ids?: PeriodPendingError['ids'] };
    if (response.status === 409 && json.code === 'PERIOD_HAS_PENDING') throw new PeriodPendingError(json.counts ?? {}, json.ids ?? {});
    if (!response.ok || json.success === false) {
      throw new ApiError({ success: false, error: json.error ?? json.code ?? `HTTP ${response.status}`, code: json.code }, response.status);
    }
    return json.data as T;
  }

  static getQueue(filter: { country?: string; kind?: ReviewKind; cursor?: string } = {}): Promise<PresenceReviewPage> {
    const params = new URLSearchParams();
    if (filter.country) params.set('country', filter.country);
    if (filter.kind) params.set('kind', filter.kind);
    if (filter.cursor) params.set('cursor', filter.cursor);
    const q = params.toString() ? `?${params}` : '';
    return AdminPresenceReviewApiService.request<PresenceReviewPage>('GET', `/api/admin/presence/review-queue${q}`);
  }

  static decide(eventId: string, decision: PresenceDecision, resolutionCode: ResolutionCode): Promise<{ eventId: string; decision: PresenceDecision; resolutionCode: string }> {
    return AdminPresenceReviewApiService.request('POST', `/api/admin/presence/exceptions/${encodeURIComponent(eventId)}/decision`, { decision, resolution_code: resolutionCode });
  }

  /** Ajustes pendentes do país (sem `country`, o 1º do escopo do ator). Célula `presence_time:decide`. */
  static getPendingAdjustments(country?: string): Promise<PendingAdjustmentsPage> {
    const q = country ? `?${new URLSearchParams({ country })}` : '';
    return AdminPresenceReviewApiService.request<PendingAdjustmentsPage>('GET', `/api/admin/presence-time/pending${q}`);
  }

  /** Lança o ajuste (nasce PENDING). Célula `presence_time:request`. O uid do solicitante é o do token — nunca vai no corpo. */
  static requestAdjustment(input: AdjustmentRequest): Promise<AdjustmentReceipt> {
    return AdminPresenceReviewApiService.request<AdjustmentReceipt>('POST', '/api/admin/presence-time/adjustments', {
      adjustment_id: input.adjustmentId,
      occurrence_id: input.occurrenceId,
      slot_id: input.slotId,
      on_date: input.onDate,
      worker_id: input.workerId,
      country: input.country,
      adjusted_from: input.adjustedFrom,
      adjusted_to: input.adjustedTo,
      reason_code: input.reason,
      note: input.note,
    });
  }

  /** Turnos do prestador no dia (monta o ajuste "sin fila" sem digitar id). Célula `presence_time:request`; só ids, horário e nº do caso. */
  static getWorkerShifts(input: { workerId: string; date: string; country: string }): Promise<WorkerShiftOption[]> {
    return AdminPresenceReviewApiService.request<WorkerShiftOption[]>('GET', `/api/admin/presence-time/shifts?${new URLSearchParams({ workerId: input.workerId, date: input.date, country: input.country })}`);
  }
  /** Aprova ou recusa. Célula `presence_time:decide`; o servidor recusa (409) quem decide o próprio ajuste. */
  static decideAdjustment(adjustmentId: string, state: AdjustmentDecision): Promise<AdjustmentReceipt> {
    return AdminPresenceReviewApiService.request<AdjustmentReceipt>('POST', `/api/admin/presence-time/adjustments/${encodeURIComponent(adjustmentId)}/decision`, { state });
  }

  /** Espelho da ocorrência (medido, extensão, ajuste). Célula `presence_time:decide`; ocorrência sem marcação nem ajuste = 404 `OCCURRENCE_NOT_FOUND`. */
  static getTimeMirror(occurrenceId: string): Promise<TimeMirror> {
    return AdminPresenceReviewApiService.request<TimeMirror>('GET', `/api/admin/presence-time/mirror/${encodeURIComponent(occurrenceId)}`);
  }

  /** Estado do período (`YYYY-MM-01`). Célula `payroll_period:close`. */
  static getPeriodState(country: string, period: string): Promise<PeriodStateView> {
    return AdminPresenceReviewApiService.request<PeriodStateView>('GET', `/api/admin/presence-time/period/state?${new URLSearchParams({ country, period })}`);
  }

  /** Fecha o período (`YYYY-MM-01`). Célula `payroll_period:close`; com pendência, 409 `PeriodPendingError`. O uid é o do token — nunca vai no corpo. */
  static closePeriod(country: string, period: string): Promise<PeriodReceipt> {
    return AdminPresenceReviewApiService.request<PeriodReceipt>('POST', '/api/admin/presence-time/period/close', { country, period });
  }

  /** 1ª etapa da reabertura. Célula `payroll_period:reopen`. */
  static requestPeriodReopen(country: string, period: string): Promise<PeriodReceipt> {
    return AdminPresenceReviewApiService.request<PeriodReceipt>('POST', '/api/admin/presence-time/period/reopen/request', { country, period });
  }

  /** 2ª etapa: o servidor recusa (409 `REOPEN_SAME_ACTOR`) quem pediu. Célula `payroll_period:reopen`. */
  static approvePeriodReopen(country: string, period: string): Promise<PeriodReceipt> {
    return AdminPresenceReviewApiService.request<PeriodReceipt>('POST', '/api/admin/presence-time/period/reopen/approve', { country, period });
  }
}
