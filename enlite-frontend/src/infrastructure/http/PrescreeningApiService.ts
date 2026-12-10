/**
 * PrescreeningApiService — client of the prescreening-service `/v1` (spec 114, T028).
 * Called straight from the browser; the base is `VITE_PRESCREENING_SERVICE_URL` (empty = no fetch, fail-closed).
 * Success body has NO envelope; error body is `{ code, message, ...extras }`.
 * The answer text only travels in the POST body: never in a URL, an error message or a log (RF-28).
 */
import { FirebaseAuthService } from '@infrastructure/services/FirebaseAuthService';
import {
  PrescreeningError,
  type PrescreeningErrorCode,
  type PrescreeningSessionView,
} from '@domain/entities/PrescreeningSession';

const CODES: readonly PrescreeningErrorCode[] = [
  'TOKEN_MISSING', 'TOKEN_INVALID', 'TOKEN_EXPIRED', 'REVOKED', 'ACCOUNT_INACTIVE', 'WORKER_NOT_ELIGIBLE',
  'SESSION_NOT_FOUND', 'VACANCY_CLOSED', 'SESSION_IN_PROGRESS', 'UPSTREAM_UNAVAILABLE', 'INVALID_ENVELOPE', 'INTERNAL',
];

const CODE_BY_STATUS: Record<number, PrescreeningErrorCode> = {
  400: 'INVALID_ENVELOPE',
  401: 'TOKEN_INVALID',
  404: 'SESSION_NOT_FOUND',
  500: 'INTERNAL',
  503: 'UPSTREAM_UNAVAILABLE',
};

/** Pure on purpose: vitest 1.4 does not let a test change the module's `import.meta.env`. */
export function resolvePrescreeningBaseUrl(env: Record<string, string | undefined> | undefined): string {
  return env?.VITE_PRESCREENING_SERVICE_URL?.trim() || '';
}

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

  /** `baseUrl` is injectable for tests; by default it is the build's `VITE_PRESCREENING_SERVICE_URL`. */
  constructor(private readonly baseUrl?: string) {}

  private baseURL(): string {
    return (
      this.baseUrl ??
      resolvePrescreeningBaseUrl((import.meta as unknown as { env: Record<string, string> }).env)
    );
  }

  private async send(method: string, path: string, body?: unknown) {
    const base = this.baseURL();
    if (!base) throw new PrescreeningError('PRESCREENING_UNAVAILABLE', 0);
    const token = await this.authService.getIdToken();
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { response, json };
  }

  private async request(method: string, path: string, body?: unknown): Promise<PrescreeningSessionView> {
    let { response, json } = await this.send(method, path, body);
    if (response.status === 401 && json.code === 'TOKEN_EXPIRED') {
      // the only retry: a fresh token, once
      ({ response, json } = await this.send(method, path, body));
    }
    if (!response.ok) throw toError(response.status, json);
    return json as unknown as PrescreeningSessionView;
  }

  startSession(jobPostingId: string, withdrawSessionId?: string) {
    return this.request('POST', '/v1/sessions', { jobPostingId, ...(withdrawSessionId ? { withdrawSessionId } : {}) });
  }

  getSession(sessionId: string) {
    return this.request('GET', `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  submitAnswer(sessionId: string, questionId: string, text: string) {
    return this.request('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/answers`, { questionId, text, inputMode: 'text' });
  }
}

export const PrescreeningApiService = new PrescreeningApiServiceClass();
