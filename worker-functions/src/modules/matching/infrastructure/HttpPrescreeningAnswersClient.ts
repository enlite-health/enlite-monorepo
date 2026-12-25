import { z } from 'zod';
import { googleIdTokenHeaders, type IdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import { PrescreeningServiceUnavailableError } from '../application/ports/PrescreeningQuestionnairePort';
import type { PrescreeningAnswersGateway, SessionAnswers } from '../application/ports/PrescreeningAnswersPorts';
import { prescreeningServiceOptsFromEnv, type HttpPrescreeningQuestionnaireClientOpts } from './HttpPrescreeningQuestionnaireClient';

const DEFAULT_TIMEOUT_MS = 5_000;

// Contrato do serviço (GET /internal/v1/sessions/:id/answers). `answer` é dado pessoal: erro de contrato nunca ecoa o corpo.
const answersSchema: z.ZodType<SessionAnswers> = z.object({
  sessionId: z.string().uuid(),
  verdict: z.enum(['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT']).nullable(),
  questions: z.array(z.object({
    questionId: z.string(),
    position: z.number().int(),
    text: z.string(),
    answer: z.string().nullable(),
    status: z.enum(['GRADED', 'NOT_ANALYZED', 'NOT_REACHED', 'ENGINE_FAILURE']),
    grade: z.object({
      cumple: z.enum(['si', 'no', 'no_se']),
      motivo: z.enum(['cumple', 'parcial', 'contradice', 'no_responde', 'fuera_de_tema', 'ambigua']),
    }).strict().nullable(),
  }).strict()),
}).strict();

/** `GET ${PRESCREENING_SERVICE_URL}/internal/v1/sessions/<id>/answers` com ID token OIDC. Só leitura. */
export class HttpPrescreeningAnswersClient implements PrescreeningAnswersGateway {
  private readonly idToken: IdTokenHeaders;

  constructor(private readonly opts: HttpPrescreeningQuestionnaireClientOpts = prescreeningServiceOptsFromEnv()) {
    this.idToken = opts.idToken ?? googleIdTokenHeaders();
  }

  async answersOf(sessionId: string): Promise<SessionAnswers> {
    const base = this.opts.baseUrl?.replace(/\/+$/, '');
    if (!base) throw new PrescreeningServiceUnavailableError('sem_url');

    let auth: Record<string, string> = {};
    if (!this.opts.authNone) {
      try {
        auth = await this.idToken(base);
      } catch {
        throw new PrescreeningServiceUnavailableError('sem_id_token');
      }
    }

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const res = await (this.opts.fetchImpl ?? fetch)(`${base}/internal/v1/sessions/${encodeURIComponent(sessionId)}/answers`, {
        method: 'GET',
        headers: { ...auth },
        signal: ctl.signal,
      });
      if (!res.ok) throw new PrescreeningServiceUnavailableError(`http_${res.status}`);
      const parsed = answersSchema.safeParse(await res.json());
      if (!parsed.success) throw new PrescreeningServiceUnavailableError('resposta_invalida');
      return parsed.data;
    } catch (err) {
      if (err instanceof PrescreeningServiceUnavailableError) throw err;
      throw new PrescreeningServiceUnavailableError(ctl.signal.aborted ? 'timeout' : 'rede');
    } finally {
      clearTimeout(timer);
    }
  }
}
