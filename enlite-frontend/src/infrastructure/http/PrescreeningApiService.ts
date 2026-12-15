/**
 * PrescreeningApiService — client of the prescreening-service `/v1` (spec 114, T028), through the backoffice-bff
 * (the service is closed on Cloud Run). The base is `VITE_PRESCREENING_BFF_URL` (empty = no fetch, fail-closed);
 * session cookie, CSRF header and the single 401 retry live in `backofficeBffSession`.
 * Success body has NO envelope; error body is `{ code, message, ...extras }`.
 * The answer text only travels in the POST body: never in a URL, an error message or a log (RF-28).
 */
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import { backofficeBffUrl, bffFetch } from './backofficeBffSession';
import {
  PrescreeningError,
  type PrescreeningErrorCode,
  type PrescreeningLocale,
  type PrescreeningSessionView,
} from '@domain/entities/PrescreeningSession';

const CODES: readonly PrescreeningErrorCode[] = [
  'TOKEN_MISSING', 'TOKEN_INVALID', 'TOKEN_EXPIRED', 'REVOKED', 'ACCOUNT_INACTIVE', 'WORKER_NOT_ELIGIBLE',
  'SESSION_NOT_FOUND', 'VACANCY_CLOSED', 'SESSION_IN_PROGRESS', 'UPSTREAM_UNAVAILABLE', 'INVALID_ENVELOPE', 'INTERNAL',
  'NOTICE_REQUIRED', 'NOTICE_VERSION_STALE',
];

const CODE_BY_STATUS: Record<number, PrescreeningErrorCode> = {
  400: 'INVALID_ENVELOPE',
  401: 'TOKEN_INVALID',
  404: 'SESSION_NOT_FOUND',
  500: 'INTERNAL',
  503: 'UPSTREAM_UNAVAILABLE',
};

function toError(status: number, json: Record<string, unknown>): PrescreeningError {
  if (status === 403 && Array.isArray(json.missingFields)) {
    return new PrescreeningError('WORKER_NOT_ELIGIBLE', status, { missingFields: json.missingFields as string[] });
  }
  if (
    status === 409 && typeof json.sessionId === 'string' &&
    typeof json.answered === 'number' && typeof json.total === 'number'
  ) {
    const { sessionId, jobPostingId, answered, total } = json as Record<string, string | number>;
    return new PrescreeningError('SESSION_IN_PROGRESS', status, {
      openElsewhere: { sessionId: sessionId as string, jobPostingId: String(jobPostingId ?? ''), answered: answered as number, total: total as number },
    });
  }
  const known = CODES.find((c) => c === json.code);
  return new PrescreeningError(known ?? CODE_BY_STATUS[status] ?? 'UNKNOWN', status);
}

export class PrescreeningApiServiceClass {
  private readonly authService = new FirebaseAuthService();

  /** `baseUrl` is injectable for tests; by default it is the build's `VITE_PRESCREENING_BFF_URL`. */
  constructor(private readonly baseUrl?: string) {}

  private async request(method: string, path: string, body?: unknown): Promise<PrescreeningSessionView> {
    const base = this.baseUrl ?? backofficeBffUrl();
    if (!base) throw new PrescreeningError('PRESCREENING_UNAVAILABLE', 0);
    const response = await bffFetch(base, path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }, () => this.authService.getIdToken());
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) throw toError(response.status, json);
    return json as unknown as PrescreeningSessionView;
  }

  startSession(jobPostingId: string, withdrawSessionId?: string) {
    return this.request('POST', '/v1/sessions', { jobPostingId, ...(withdrawSessionId ? { withdrawSessionId } : {}) });
  }

  getSession(sessionId: string) {
    return this.request('GET', `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  /** `locale` = language of the interface: the service writes the deviation speech in it (absent = es). */
  submitAnswer(sessionId: string, questionId: string, text: string, locale: PrescreeningLocale) {
    return this.request('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/answers`, { questionId, text, inputMode: 'text', locale });
  }

  /** The candidate accepted the notice shown for `version` (the one the view sent); the service stamps the time. */
  acceptNotice(sessionId: string, version: string) {
    return this.request('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/notice`, { version });
  }
}

export const PrescreeningApiService = new PrescreeningApiServiceClass();
