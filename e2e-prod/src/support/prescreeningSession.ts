/**
 * prescreeningSession.ts — a PRESTADORA conversando com o prescreening-service, sem tela.
 *
 * O caminho é o do site/app da prestadora: BFF do painel (`POST /session` troca o idToken Firebase pelo cookie
 * HttpOnly `__Host-enlite_session`; depois `/v1/sessions...` com o cookie e o header CSRF `x-enlite-bff: 1`).
 * Espelha `PrescreeningApiService` + `backofficeBffSession` do enlite-frontend. O app Android usa o mobile-bff
 * (`/v1/prescreening/sessions`), que exige App Check — token que o monitor não tem; o serviço de trás é o MESMO.
 *
 * Só o que sai do serviço e entra aqui: status, estado, contagens e ids. O texto da resposta só viaja no corpo do POST
 * (frases sintéticas fixas do teste); nunca vai a log, mensagem de erro ou anotação.
 */
import { expect, request, type APIRequestContext } from '@playwright/test';

const BFF_URL = (process.env.PRESCREENING_BFF_URL ?? 'https://bff.enlite.health').replace(/\/+$/, '');

export interface ViewQuestion { id: string; position?: number }
export interface SessionView {
  sessionId: string;
  jobPostingId: string;
  state: 'INITIATED' | 'IN_PROGRESS' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';
  answered: number;
  total: number;
  nextQuestion: ViewQuestion | null;
  activeQuestion: ViewQuestion | null;
  noticeRequired: boolean;
  noticeVersion: string | null;
}

export interface PrescreeningClient {
  /** `POST /v1/sessions` — abre (ou retoma) a sessão da vaga; com `withdrawSessionId`, desiste da outra e abre esta. */
  start(jobPostingId: string, withdrawSessionId?: string): Promise<{ status: number; view: SessionView; code?: string }>;
  /** `POST /v1/sessions/:id/notice` — o aceite do aviso de avaliação automática (sem ele não há pergunta). */
  acceptNotice(sessionId: string, version: string): Promise<SessionView>;
  /** `POST /v1/sessions/:id/answers` — uma resposta à pergunta ativa. */
  answer(sessionId: string, questionId: string, text: string): Promise<SessionView>;
  dispose(): Promise<void>;
}

/** Abre a sessão do BFF com o idToken da prestadora (assere 2xx) e devolve o cliente do serviço. */
export async function openPrescreeningClient(idToken: string): Promise<PrescreeningClient> {
  const ctx: APIRequestContext = await request.newContext({
    baseURL: BFF_URL,
    extraHTTPHeaders: { 'x-enlite-bff': '1', 'Content-Type': 'application/json' },
  });
  const session = await ctx.post('/session', { data: { idToken } });
  expect(session.status(), `BFF POST /session troca o idToken pelo cookie (HTTP ${session.status()})`).toBeLessThan(300);

  const call = async (path: string, data: unknown) => {
    const res = await ctx.post(path, { data });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status(), body };
  };
  const ok = (r: { status: number; body: Record<string, unknown> }, what: string): SessionView => {
    // só status e `code` (whitelist do BFF) na mensagem; nunca o corpo inteiro
    expect(r.status, `${what} responde 2xx (HTTP ${r.status}, code=${String(r.body.code)})`).toBeLessThan(300);
    return r.body as unknown as SessionView;
  };

  return {
    async start(jobPostingId, withdrawSessionId) {
      const r = await call('/v1/sessions', { jobPostingId, ...(withdrawSessionId ? { withdrawSessionId } : {}) });
      return { status: r.status, view: r.body as unknown as SessionView, code: r.body.code as string | undefined };
    },
    async acceptNotice(sessionId, version) {
      return ok(await call(`/v1/sessions/${sessionId}/notice`, { version }), 'POST notice');
    },
    async answer(sessionId, questionId, text) {
      return ok(await call(`/v1/sessions/${sessionId}/answers`, { questionId, text, inputMode: 'text', locale: 'es' }), 'POST answers');
    },
    dispose: () => ctx.dispose(),
  };
}
