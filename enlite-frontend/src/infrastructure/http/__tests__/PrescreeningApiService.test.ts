/**
 * PrescreeningApiService — client of the prescreening-service /v1 (spec 114, T028).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PrescreeningApiServiceClass, resolvePrescreeningBaseUrl } from '../PrescreeningApiService';
import { PrescreeningError } from '@domain/entities/PrescreeningSession';

const getIdToken = vi.hoisted(() => vi.fn());

vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: vi.fn().mockImplementation(() => ({ getIdToken })),
}));

const BASE = 'http://localhost:8099';
const svc = new PrescreeningApiServiceClass(BASE);
const SENTINEL = 'SENTINELA-RESPOSTA-7Q';

type Reply = { status?: number; payload?: unknown };

function mockFetch(...replies: Reply[]) {
  const fn = vi.fn();
  replies.forEach(({ status = 200, payload = {} }, i) => {
    const res = { ok: status < 400, status, json: () => Promise.resolve(payload) };
    if (i === replies.length - 1) fn.mockResolvedValue(res);
    else fn.mockResolvedValueOnce(res);
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

const VIEW = {
  sessionId: 's1', jobPostingId: 'j1', state: 'IN_PROGRESS', cancelReason: null,
  expiresAt: '2026-12-31T00:00:00Z', answered: 0, total: 2,
  nextQuestion: { id: 'q1', position: 1, text: 'Pergunta inventada' },
};
const EXPIRED = { status: 401, payload: { code: 'TOKEN_EXPIRED', message: 'x' } };

async function errorOf(p: Promise<unknown>): Promise<PrescreeningError> {
  try { await p; } catch (e) { return e as PrescreeningError; }
  throw new Error('did not throw');
}

describe('PrescreeningApiService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getIdToken.mockReset();
    getIdToken.mockResolvedValue('mock-token');
  });

  it("resolvePrescreeningBaseUrl apara a base e devolve '' quando ausente", () => {
    expect(resolvePrescreeningBaseUrl({ VITE_PRESCREENING_SERVICE_URL: ' http://x ' })).toBe('http://x');
    expect(resolvePrescreeningBaseUrl({})).toBe('');
    expect(resolvePrescreeningBaseUrl(undefined)).toBe('');
  });

  it('sem base configurada: startSession não faz fetch e lança PRESCREENING_UNAVAILABLE', async () => {
    const f = mockFetch({ payload: VIEW });
    const e = await errorOf(new PrescreeningApiServiceClass('').startSession('j1'));
    expect(e.code).toBe('PRESCREENING_UNAVAILABLE');
    expect(f).not.toHaveBeenCalled();
  });

  it('startSession: POST /v1/sessions com Bearer e corpo { jobPostingId }', async () => {
    const f = mockFetch({ payload: VIEW });
    expect(await svc.startSession('j1')).toEqual(VIEW);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(`${BASE}/v1/sessions`);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer mock-token');
    expect(JSON.parse(init.body)).toEqual({ jobPostingId: 'j1' });
  });

  it('startSession com withdrawSessionId: o corpo leva os dois ids', async () => {
    const f = mockFetch({ payload: VIEW });
    await svc.startSession('j1', 'sA');
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({ jobPostingId: 'j1', withdrawSessionId: 'sA' });
  });

  it('getSession: GET /v1/sessions/:id, sem corpo e com o id codificado', async () => {
    const f = mockFetch({ payload: VIEW });
    await svc.getSession('a/b c');
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(`${BASE}/v1/sessions/a%2Fb%20c`);
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  });

  it("submitAnswer: POST .../answers com { questionId, text, inputMode: 'text' }", async () => {
    const f = mockFetch({ payload: VIEW });
    await svc.submitAnswer('s1', 'q1', 'resposta inventada');
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(`${BASE}/v1/sessions/s1/answers`);
    expect(JSON.parse(init.body)).toEqual({ questionId: 'q1', text: 'resposta inventada', inputMode: 'text' });
  });

  it('403 com missingFields vira WORKER_NOT_ELIGIBLE com a lista', async () => {
    mockFetch({ status: 403, payload: { code: 'X', message: 'm', missingFields: ['a', 'b'] } });
    const e = await errorOf(svc.startSession('j1'));
    expect(e.code).toBe('WORKER_NOT_ELIGIBLE');
    expect(e.missingFields).toEqual(['a', 'b']);
  });

  it('409 SESSION_IN_PROGRESS carrega sessionId, jobPostingId, answered e total', async () => {
    mockFetch({ status: 409, payload: { code: 'SESSION_IN_PROGRESS', sessionId: 's9', jobPostingId: 'j9', answered: 2, total: 5 } });
    const e = await errorOf(svc.startSession('j1'));
    expect(e.code).toBe('SESSION_IN_PROGRESS');
    expect(e.openElsewhere).toEqual({ sessionId: 's9', jobPostingId: 'j9', answered: 2, total: 5 });
  });

  it('409 VACANCY_CLOSED vira VACANCY_CLOSED', async () => {
    mockFetch({ status: 409, payload: { code: 'VACANCY_CLOSED', message: 'm' } });
    expect((await errorOf(svc.startSession('j1'))).code).toBe('VACANCY_CLOSED');
  });

  it('503 sem code no corpo vira UPSTREAM_UNAVAILABLE', async () => {
    mockFetch({ status: 503, payload: {} });
    expect((await errorOf(svc.startSession('j1'))).code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('404 vira SESSION_NOT_FOUND', async () => {
    mockFetch({ status: 404, payload: {} });
    expect((await errorOf(svc.getSession('s1'))).code).toBe('SESSION_NOT_FOUND');
  });

  it('401 TOKEN_EXPIRED: uma repetição com token novo e só uma', async () => {
    getIdToken.mockResolvedValueOnce('t1').mockResolvedValueOnce('t2');
    const f = mockFetch(EXPIRED, { payload: VIEW });
    expect(await svc.getSession('s1')).toEqual(VIEW);
    expect(f).toHaveBeenCalledTimes(2);
    expect(getIdToken).toHaveBeenCalledTimes(2);
    expect(f.mock.calls[1][1].headers.Authorization).toBe('Bearer t2');
  });

  it('401 TOKEN_EXPIRED nas duas: lança sem terceira chamada', async () => {
    const f = mockFetch(EXPIRED);
    const e = await errorOf(svc.getSession('s1'));
    expect(e.code).toBe('TOKEN_EXPIRED');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('RF-28: com resposta 500, a message do erro e todo console.* nunca contêm SENTINELA-RESPOSTA-7Q', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    // controle positivo: o espião acha o sentinela quando escrito de propósito
    console.error(SENTINEL);
    expect(spies.some((s) => JSON.stringify(s.mock.calls).includes(SENTINEL))).toBe(true);
    spies.forEach((s) => s.mockClear());

    mockFetch({ status: 500, payload: { code: 'INTERNAL', message: `eco ${SENTINEL}` } });
    const e = await errorOf(svc.submitAnswer('s1', 'q1', SENTINEL));
    expect(e.message).not.toContain(SENTINEL);
    expect(spies.some((s) => JSON.stringify(s.mock.calls).includes(SENTINEL))).toBe(false);
    spies.forEach((s) => s.mockRestore());
  });
});
