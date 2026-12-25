import { PresenceUnavailableError } from '../application/ports/PresenceReaderPort';
import {
  PAYROLL_PENDING_KINDS,
  PayrollPendingError,
  PresenceTimeUpstreamError,
  type AdjustmentReceipt,
  type DecideAdjustmentInput,
  type PayrollPendingKind,
  type PayrollPeriodGateway,
  type PendingAdjustment,
  type PeriodCommand,
  type PeriodReceipt,
  type PeriodState,
  type PresenceTimeGateway,
  type RequestAdjustmentInput,
  type TimeMirror,
  type TimeMirrorLine,
} from '../application/ports/PresenceTimePorts';
import { callAttendance, isUuid, type UpstreamPolicy } from './AttendanceHttp';
import { googleIdTokenHeaders, presenceOptsFromEnv, type HttpPresenceReaderOpts, type IdTokenHeaders } from './HttpPresenceReader';

const isStr = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isInstant = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));

/** Códigos do attendance que passam à tela (contrato `internal-v1`); qualquer outro vira o genérico do status. A mensagem do attendance nunca sai. */
const UPSTREAM_TIME_CODES: ReadonlySet<string> = new Set([
  'ADJUSTMENT_INVERTED', 'ADJUSTMENT_TOO_LONG', 'ADJUSTMENT_IN_FUTURE', 'NOTE_REQUIRED', 'NOTE_TOO_LONG', 'ADJUSTMENT_OUT_OF_RANGE', 'ADJUSTMENT_TOO_OLD',
  'ADJUSTMENT_OVERLAP', 'OCCURRENCE_NOT_OWNED', 'UNKNOWN_OCCURRENCE', 'ADJUSTMENT_ID_CONFLICT', 'ADJUSTMENT_NOT_FOUND', 'ADJUSTMENT_ALREADY_DECIDED',
  'ADJUSTMENT_SAME_ACTOR', 'PERIOD_CLOSED', 'PRAZO_AJUSTE', 'OCCURRENCE_NOT_FOUND',
  'PERIOD_NOT_OPEN', 'PERIOD_NOT_CLOSED', 'REOPEN_SAME_ACTOR', 'REOPEN_NOT_REQUESTED',
]);
const FALLBACK = { 400: 'BAD_REQUEST', 404: 'ADJUSTMENT_NOT_FOUND', 409: 'ADJUSTMENT_ID_CONFLICT', 422: 'ADJUSTMENT_REFUSED' } as const;

/**
 * Cliente do attendance para o ajuste de hora (spec 126 F4/F5): `GET /internal/v1/presence/time/pending`, `POST .../time/adjustments` e
 * `POST .../time/adjustments/{id}/decision` e `GET .../time/mirror/{occurrence}`. MESMA auth e mesma base dos outros leitores do attendance. Falha de rede/contrato →
 * `PresenceUnavailableError` (código curto); 400/404/409/422 → `PresenceTimeUpstreamError`. Nunca loga corpo, `note` nem token.
 */
export class HttpAttendancePresenceTimeGateway implements PresenceTimeGateway, PayrollPeriodGateway {
  private readonly idToken: IdTokenHeaders;

  constructor(private readonly opts: HttpPresenceReaderOpts = presenceOptsFromEnv()) {
    this.idToken = opts.idToken ?? googleIdTokenHeaders();
  }

  async pending(query: { country: string }): Promise<PendingAdjustment[]> {
    const body = await this.call('GET', `/internal/v1/presence/time/pending?${new URLSearchParams({ country: query.country }).toString()}`);
    if (!Array.isArray(body)) throw new PresenceUnavailableError('resposta_invalida');
    return body.map(toPending);
  }

  async request(input: RequestAdjustmentInput): Promise<AdjustmentReceipt> {
    return toReceipt(await this.call('POST', '/internal/v1/presence/time/adjustments', {
      adjustment_id: input.adjustmentId,
      occurrence_id: input.occurrenceId,
      slot_id: input.slotId,
      on_date: input.onDate,
      worker_id: input.workerId,
      country: input.country,
      adjusted_from: input.adjustedFrom,
      adjusted_to: input.adjustedTo,
      reason_code: input.reasonCode,
      note: input.note,
      requested_by_uid: input.requestedByUid,
    }));
  }

  async decide(input: DecideAdjustmentInput): Promise<AdjustmentReceipt> {
    return toReceipt(await this.call('POST', `/internal/v1/presence/time/adjustments/${encodeURIComponent(input.adjustmentId)}/decision`, {
      state: input.state,
      decided_by_uid: input.decidedByUid,
      countries: input.countries,
    }));
  }

  async mirror(occurrenceId: string): Promise<TimeMirror> {
    return toMirror(await this.call('GET', `/internal/v1/presence/time/mirror/${encodeURIComponent(occurrenceId)}`));
  }

  /** `GET /internal/v1/payroll/state?country=&period=` (spec 126 F10). */
  async periodState(query: { country: string; period: string }): Promise<PeriodState> {
    return toPeriodState(await this.call('GET', `/internal/v1/payroll/state?${new URLSearchParams({ country: query.country, period: query.period }).toString()}`));
  }

  /** Fechamento do período (spec 126 F8/T805): `POST /internal/v1/payroll/{close,reopen/request,reopen/approve}` com `{country, period, actor_uid}` — sem `countries`. */
  closePeriod(cmd: PeriodCommand): Promise<PeriodReceipt> {
    return this.period('/internal/v1/payroll/close', cmd);
  }

  requestReopen(cmd: PeriodCommand): Promise<PeriodReceipt> {
    return this.period('/internal/v1/payroll/reopen/request', cmd);
  }

  approveReopen(cmd: PeriodCommand): Promise<PeriodReceipt> {
    return this.period('/internal/v1/payroll/reopen/approve', cmd);
  }

  private async period(path: string, cmd: PeriodCommand): Promise<PeriodReceipt> {
    return toPeriodReceipt(await this.call('POST', path, { country: cmd.country, period: cmd.period, actor_uid: cmd.actorUid }));
  }

  private call(method: 'GET' | 'POST', pathAndQuery: string, json?: Record<string, unknown>): Promise<unknown> {
    return callAttendance(this.opts, this.idToken, POLICY, method, pathAndQuery, json);
  }
}

async function upstreamError(res: Response): Promise<PresenceTimeUpstreamError> {
  const status = res.status as 400 | 404 | 409 | 422;
  try {
    const body = (await res.json()) as { code?: unknown; counts?: unknown; ids?: unknown } | null;
    const code = body?.code;
    if (status === 409 && code === 'PERIOD_HAS_PENDING') return toPendingError(body?.counts, body?.ids);
    return new PresenceTimeUpstreamError(status, typeof code === 'string' && UPSTREAM_TIME_CODES.has(code) ? code : FALLBACK[status]);
  } catch {
    return new PresenceTimeUpstreamError(status, FALLBACK[status]);
  }
}

function toReceipt(raw: unknown): AdjustmentReceipt {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (!isUuid(r.adjustment_id) || (r.state !== 'PENDING' && r.state !== 'APPROVED' && r.state !== 'REFUSED')) throw new PresenceUnavailableError('resposta_invalida');
  return { adjustmentId: r.adjustment_id, state: r.state };
}

function toPending(raw: unknown): PendingAdjustment {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (
    !isUuid(r.adjustment_id) || !isUuid(r.occurrence_id) || !isUuid(r.worker_id) || !isStr(r.country) || !isStr(r.on_date) || !isInstant(r.adjusted_from) ||
    !isInstant(r.adjusted_to) || !isStr(r.reason_code) || (r.note !== null && typeof r.note !== 'string') || !isStr(r.requested_by_uid) || !isInstant(r.received_at)
  ) {
    throw new PresenceUnavailableError('resposta_invalida');
  }
  return {
    adjustmentId: r.adjustment_id, occurrenceId: r.occurrence_id, workerId: r.worker_id, country: r.country, onDate: r.on_date, adjustedFrom: r.adjusted_from,
    adjustedTo: r.adjusted_to, reasonCode: r.reason_code, note: r.note as string | null, requestedByUid: r.requested_by_uid, receivedAt: r.received_at,
  };
}

const LINE_TYPES: ReadonlySet<unknown> = new Set(['MEASURED', 'EXTENSION', 'ADJUSTMENT']);
const LINE_STATES: ReadonlySet<unknown> = new Set(['COUNTED', 'PENDING', 'REFUSED', 'OPEN']);
const INCOMPLETE: ReadonlySet<unknown> = new Set(['NONE', 'NO_START', 'NO_END']);

/** Copia campo a campo (nunca repassa o corpo cru): qualquer `note` que o attendance mandasse por engano não sai daqui. */
function toMirror(raw: unknown): TimeMirror {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (!isUuid(r.occurrence_id) || !isInstant(r.as_of) || !Number.isInteger(r.counted_seconds) || (r.counted_seconds as number) < 0 || !INCOMPLETE.has(r.incomplete) || !Array.isArray(r.lines)) {
    throw new PresenceUnavailableError('resposta_invalida');
  }
  return {
    occurrenceId: r.occurrence_id, asOf: r.as_of, countedSeconds: r.counted_seconds as number, incomplete: r.incomplete as TimeMirror['incomplete'],
    lines: r.lines.map(toMirrorLine),
  };
}

function toMirrorLine(raw: unknown): TimeMirrorLine {
  const l = (raw ?? {}) as Record<string, unknown>;
  if (!LINE_TYPES.has(l.type) || !isInstant(l.from) || (l.to !== null && !isInstant(l.to)) || !LINE_STATES.has(l.state) || typeof l.counts !== 'boolean') {
    throw new PresenceUnavailableError('resposta_invalida');
  }
  return { type: l.type as TimeMirrorLine['type'], from: l.from, to: l.to as string | null, state: l.state as TimeMirrorLine['state'], counts: l.counts };
}

const RECEIPT_STATES: ReadonlySet<unknown> = new Set(['CLOSED', 'REOPENING', 'OPEN']);

function toPeriodReceipt(raw: unknown): PeriodReceipt {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (!isStr(r.country) || !isStr(r.period) || !RECEIPT_STATES.has(r.state)) throw new PresenceUnavailableError('resposta_invalida');
  return { country: r.country, period: r.period, state: r.state as PeriodReceipt['state'], ...(Number.isInteger(r.lines) ? { lines: r.lines as number } : {}) };
}

const strOrNull = (v: unknown): string | null => (isStr(v) ? v : null);

/** Campo a campo; campo novo ausente (attendance antigo) ou fora da forma = `null`. */
function toPeriodState(raw: unknown): PeriodState {
  const { country, period, state } = toPeriodReceipt(raw);
  const r = raw as Record<string, unknown>;
  return {
    country, period, state,
    closedAt: isInstant(r.closedAt) ? r.closedAt : null,
    lineCount: Number.isInteger(r.lineCount) ? (r.lineCount as number) : null,
    reopenRequestedByUid: strOrNull(r.reopenRequestedByUid),
    reopenRequestedAt: isInstant(r.reopenRequestedAt) ? r.reopenRequestedAt : null,
  };
}

/** Só as 4 espécies conhecidas, contagem inteira e uuids: texto livre, nome e qualquer outro campo do corpo do attendance não passam. */
function toPendingError(rawCounts: unknown, rawIds: unknown): PayrollPendingError {
  const counts: Partial<Record<PayrollPendingKind, number>> = {};
  const ids: Partial<Record<PayrollPendingKind, string[]>> = {};
  for (const kind of PAYROLL_PENDING_KINDS) {
    const n = (rawCounts as Record<string, unknown> | null)?.[kind];
    if (Number.isInteger(n) && (n as number) > 0) counts[kind] = n as number;
    const list = (rawIds as Record<string, unknown> | null)?.[kind];
    if (Array.isArray(list)) ids[kind] = list.filter(isUuid);
  }
  return new PayrollPendingError(counts, ids);
}

const POLICY: UpstreamPolicy = { statuses: [400, 404, 409, 422], errorClass: PresenceTimeUpstreamError, build: upstreamError };
