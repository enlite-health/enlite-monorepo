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
  type PresenceTimeGateway,
  type RequestAdjustmentInput,
  type TimeMirror,
  type TimeMirrorLine,
} from '../application/ports/PresenceTimePorts';
import { attendanceAuth, googleIdTokenHeaders, presenceOptsFromEnv, type HttpPresenceReaderOpts, type IdTokenHeaders } from './HttpPresenceReader';

const DEFAULT_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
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

  private async call(method: 'GET' | 'POST', pathAndQuery: string, json?: Record<string, unknown>): Promise<unknown> {
    const base = this.opts.baseUrl?.replace(/\/+$/, '');
    if (!base) throw new PresenceUnavailableError('sem_url');
    const auth = await attendanceAuth(this.opts, this.idToken, base);

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const res = await (this.opts.fetchImpl ?? fetch)(`${base}${pathAndQuery}`, {
        method,
        headers: { ...(json ? { 'content-type': 'application/json' } : {}), ...auth },
        ...(json ? { body: JSON.stringify(json) } : {}),
        signal: ctl.signal,
      });
      if (res.status === 400 || res.status === 404 || res.status === 409 || res.status === 422) throw await upstreamError(res);
      if (!res.ok) throw new PresenceUnavailableError(`http_${res.status}`);
      return await res.json();
    } catch (err) {
      if (err instanceof PresenceUnavailableError || err instanceof PresenceTimeUpstreamError) throw err;
      throw new PresenceUnavailableError(ctl.signal.aborted ? 'timeout' : 'rede');
    } finally {
      clearTimeout(timer);
    }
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
