/**
 * PrescreeningApiService — client of the prescreening-service /v1 through the backoffice-bff (spec 114, T028).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PrescreeningApiServiceClass } from '../PrescreeningApiService';
import { endBackofficeBffSession } from '../backofficeBffSession';
import { PrescreeningError } from '@domain/entities/PrescreeningSession';
import postSample from '../../../test/fixtures/prescreening/session-view.post-answers.sample.json';
import getSample from '../../../test/fixtures/prescreening/session-view.get-session.sample.json';
import crisisSample from '../../../test/fixtures/prescreening/session-view.crisis.sample.json';

const getIdToken = vi.hoisted(() => vi.fn());

vi.mock('@infrastructure/services/FirebaseAuthService', () => ({
  FirebaseAuthService: vi.fn().mockImplementation(() => ({ getIdToken })),
}));

const BASE = 'http://localhost:8099';
const svc = new PrescreeningApiServiceClass(BASE);
const SENTINEL = 'SENTINELA-RESPOSTA-7Q';
// JWT-shaped and invented: the session module reads only `sub` to tell users apart
const ID_TOKEN = `h.${btoa(JSON.stringify({ sub: 'uid-inventado' }))}.s`;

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

const SESSION_OK: Reply = { status: 204 };
const BFF_401: Reply = { status: 401, payload: { error: 'unauthenticated' } };
/** The first call of a fresh service opens the BFF session; the replies after it are the /v1 ones. */
const afterSession = (...replies: Reply[]) => mockFetch(SESSION_OK, ...replies);

const VIEW = {
  sessionId: 's1', jobPostingId: 'j1', state: 'IN_PROGRESS', cancelReason: null,
  expiresAt: '2026-12-31T00:00:00Z', answered: 0, total: 2,
  nextQuestion: { id: 'q1', position: 1, text: 'Pergunta inventada' },
};

async function errorOf(p: Promise<unknown>): Promise<PrescreeningError> {
  try { await p; } catch (e) { return e as PrescreeningError; }
  throw new Error('did not throw');
}

const urls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map(([u, init]) => `${init.method} ${u}`);

describe('PrescreeningApiService', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    getIdToken.mockReset();
    getIdToken.mockResolvedValue(ID_TOKEN);
    // each test starts without a BFF session (module state)
    mockFetch({ status: 204 });
    await endBackofficeBffSession(BASE);
  });

  it('sem base configurada: startSession não faz fetch e lança PRESCREENING_UNAVAILABLE', async () => {
    const f = mockFetch({ payload: VIEW });
    const e = await errorOf(new PrescreeningApiServiceClass('').startSession('j1'));
    expect(e.code).toBe('PRESCREENING_UNAVAILABLE');
    expect(f).not.toHaveBeenCalled();
  });

  it('1a chamada: cria a sessão no BFF (POST /session com o ID token, credentials e x-enlite-bff) antes', async () => {
    const f = afterSession({ payload: VIEW });
    expect(await svc.startSession('j1')).toEqual(VIEW);
    expect(urls(f)).toEqual([`POST ${BASE}/session`, `POST ${BASE}/v1/sessions`]);
    const [, init] = f.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ idToken: ID_TOKEN });
    expect(init.credentials).toBe('include');
    expect(init.headers['x-enlite-bff']).toBe('1');
  });

  it('startSession: POST /v1/sessions sem Authorization, com credentials, x-enlite-bff e corpo { jobPostingId }', async () => {
    const f = afterSession({ payload: VIEW });
    await svc.startSession('j1');
    const [, init] = f.mock.calls[1];
    expect(init.credentials).toBe('include');
    expect(init.headers['x-enlite-bff']).toBe('1');
    expect(Object.keys(init.headers).map((h) => h.toLowerCase())).not.toContain('authorization');
    expect(JSON.stringify(init)).not.toContain(ID_TOKEN);
    expect(JSON.parse(init.body)).toEqual({ jobPostingId: 'j1' });
  });

  it('sessão já aberta: a 2a chamada não recria a sessão', async () => {
    const f = afterSession({ payload: VIEW });
    await svc.startSession('j1');
    await svc.getSession('s1');
    expect(urls(f)).toEqual([`POST ${BASE}/session`, `POST ${BASE}/v1/sessions`, `GET ${BASE}/v1/sessions/s1`]);
  });

  it('startSession com withdrawSessionId: o corpo leva os dois ids', async () => {
    const f = afterSession({ payload: VIEW });
    await svc.startSession('j1', 'sA');
    expect(JSON.parse(f.mock.calls[1][1].body)).toEqual({ jobPostingId: 'j1', withdrawSessionId: 'sA' });
  });

  it('getSession: GET /v1/sessions/:id, sem corpo, com credentials e o id codificado', async () => {
    const f = afterSession({ payload: VIEW });
    await svc.getSession('a/b c');
    const [url, init] = f.mock.calls[1];
    expect(url).toBe(`${BASE}/v1/sessions/a%2Fb%20c`);
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('include');
    expect(init.body).toBeUndefined();
  });

  it("submitAnswer: POST .../answers com { questionId, text, inputMode: 'text', locale } (locale = idioma da interface)", async () => {
    const f = afterSession({ payload: VIEW });
    await svc.submitAnswer('s1', 'q1', 'resposta inventada', 'pt-BR');
    const [url, init] = f.mock.calls[1];
    expect(url).toBe(`${BASE}/v1/sessions/s1/answers`);
    expect(init.headers['x-enlite-bff']).toBe('1');
    expect(JSON.parse(init.body)).toEqual({ questionId: 'q1', text: 'resposta inventada', inputMode: 'text', locale: 'pt-BR' });
  });

  it('401 do BFF: recria a sessão UMA vez e repete a chamada', async () => {
    const f = mockFetch(SESSION_OK, BFF_401, SESSION_OK, { payload: VIEW });
    expect(await svc.getSession('s1')).toEqual(VIEW);
    expect(urls(f)).toEqual([
      `POST ${BASE}/session`, `GET ${BASE}/v1/sessions/s1`, `POST ${BASE}/session`, `GET ${BASE}/v1/sessions/s1`,
    ]);
  });

  it('401 de novo depois de recriar: lança TOKEN_INVALID sem terceira chamada', async () => {
    const f = mockFetch(SESSION_OK, BFF_401, SESSION_OK, BFF_401);
    const e = await errorOf(svc.getSession('s1'));
    expect(e.code).toBe('TOKEN_INVALID');
    expect(e.status).toBe(401);
    expect(f).toHaveBeenCalledTimes(4);
  });

  it('BFF recusa abrir a sessão: lança sem chamar /v1', async () => {
    const f = mockFetch(BFF_401);
    const e = await errorOf(svc.startSession('j1'));
    expect(e.code).toBe('TOKEN_INVALID');
    expect(urls(f)).toEqual([`POST ${BASE}/session`]);
  });

  it('403 com missingFields vira WORKER_NOT_ELIGIBLE com a lista', async () => {
    afterSession({ status: 403, payload: { code: 'X', message: 'm', missingFields: ['a', 'b'] } });
    const e = await errorOf(svc.startSession('j1'));
    expect(e.code).toBe('WORKER_NOT_ELIGIBLE');
    expect(e.missingFields).toEqual(['a', 'b']);
  });

  it('409 SESSION_IN_PROGRESS carrega sessionId, jobPostingId, answered e total', async () => {
    afterSession({ status: 409, payload: { code: 'SESSION_IN_PROGRESS', sessionId: 's9', jobPostingId: 'j9', answered: 2, total: 5 } });
    const e = await errorOf(svc.startSession('j1'));
    expect(e.code).toBe('SESSION_IN_PROGRESS');
    expect(e.openElsewhere).toEqual({ sessionId: 's9', jobPostingId: 'j9', answered: 2, total: 5 });
  });

  it('409 VACANCY_CLOSED vira VACANCY_CLOSED', async () => {
    afterSession({ status: 409, payload: { code: 'VACANCY_CLOSED', message: 'm' } });
    expect((await errorOf(svc.startSession('j1'))).code).toBe('VACANCY_CLOSED');
  });

  it('503 sem code no corpo vira UPSTREAM_UNAVAILABLE', async () => {
    afterSession({ status: 503, payload: {} });
    expect((await errorOf(svc.startSession('j1'))).code).toBe('UPSTREAM_UNAVAILABLE');
  });

  it('404 vira SESSION_NOT_FOUND', async () => {
    afterSession({ status: 404, payload: {} });
    expect((await errorOf(svc.getSession('s1'))).code).toBe('SESSION_NOT_FOUND');
  });

  it('RF-28: com resposta 500, a message do erro e todo console.* nunca contêm SENTINELA-RESPOSTA-7Q', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    // controle positivo: o espião acha o sentinela quando escrito de propósito
    console.error(SENTINEL);
    expect(spies.some((s) => JSON.stringify(s.mock.calls).includes(SENTINEL))).toBe(true);
    spies.forEach((s) => s.mockClear());

    afterSession({ status: 500, payload: { code: 'INTERNAL', message: `eco ${SENTINEL}` } });
    const e = await errorOf(svc.submitAnswer('s1', 'q1', SENTINEL, 'es'));
    expect(e.message).not.toContain(SENTINEL);
    expect(spies.some((s) => JSON.stringify(s.mock.calls).includes(SENTINEL))).toBe(false);
    spies.forEach((s) => s.mockRestore());
  });

  it('submitAnswer devolve a vista do sample POST com intent, activeQuestion e history', async () => {
    afterSession({ payload: postSample });
    const v = await svc.submitAnswer('s1', 'q1', 'resposta inventada', 'es');
    expect(v).toEqual(postSample);
    expect([v.intent, v.turnSeq, v.history.length]).toEqual(['OFF_TOPIC', 2, 2]);
    expect(v.speech).toBe(postSample.speech); // a fala do serviço chega inteira, a web não a filtra
    expect(v.activeQuestion?.id).toBe(postSample.nextQuestion.id);
  });

  it('crise: intent CRISIS, turnSeq null, speech null e o history intacto', async () => {
    afterSession({ payload: crisisSample });
    const v = await svc.submitAnswer('s1', 'q1', 'mensagem inventada', 'es');
    expect(v).toEqual(crisisSample);
    expect([v.intent, v.turnSeq, v.speech]).toEqual(['CRISIS', null, null]);
  });

  it('getSession devolve a vista do sample GET com intent null e o mesmo history', async () => {
    afterSession({ payload: getSample });
    const v = await svc.getSession('s1');
    expect(v).toEqual(getSample);
    expect([v.intent, v.turnSeq]).toEqual([null, null]);
    expect(v.history).toEqual(postSample.history);
  });

  it('acceptNotice: POST .../notice com { version } e o id codificado; devolve a vista', async () => {
    const f = afterSession({ payload: VIEW });
    expect(await svc.acceptNotice('a/b', 'aviso-1')).toEqual(VIEW);
    const [url, init] = f.mock.calls[1];
    expect(url).toBe(`${BASE}/v1/sessions/a%2Fb/notice`);
    expect(init.method).toBe('POST');
    expect(init.headers['x-enlite-bff']).toBe('1');
    expect(JSON.parse(init.body)).toEqual({ version: 'aviso-1' });
  });

  it.each(['NOTICE_REQUIRED', 'NOTICE_VERSION_STALE'] as const)('409 %s vira o código próprio, nunca UNKNOWN', async (code) => {
    afterSession({ status: 409, payload: { code, message: 'x' } });
    const e = await errorOf(svc.acceptNotice('s1', 'aviso-1'));
    expect([e.code, e.status]).toEqual([code, 409]);
  });
});
