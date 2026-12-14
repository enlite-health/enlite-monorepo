import { z } from 'zod';
import { googleIdTokenHeaders, type IdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import type { QuestionnaireCopyQuestion, QuestionnaireCopyStored } from '../domain/prescreeningQuestionnaireCopy';
import { PrescreeningServiceUnavailableError, type PrescreeningQuestionnaireGateway } from '../application/ports/PrescreeningQuestionnairePort';

const DEFAULT_TIMEOUT_MS = 5_000; // é escrita

const storedSchema = z.object({
  jobPostingId: z.string(),
  version: z.number().int().min(1),
  publishedAt: z.string().datetime(),
  questions: z.array(z.object({
    position: z.number().int(),
    text: z.string(),
    expectedResponse: z.string(),
    weight: z.number(),
    required: z.boolean(),
    analyzed: z.boolean(),
    earlyStoppage: z.boolean(),
    responseTypes: z.array(z.enum(['text', 'audio'])),
  }).strict()),
}).strict();

export interface HttpPrescreeningQuestionnaireClientOpts {
  /** `PRESCREENING_SERVICE_URL` (base E audience do token). Ausente = fail-closed (503), nunca "carregado". */
  baseUrl?: string;
  timeoutMs?: number;
  /** `PRESCREENING_AUTH=none` só vale fora de produção. */
  authNone?: boolean;
  idToken?: IdTokenHeaders;
  fetchImpl?: typeof fetch;
}

export function prescreeningServiceOptsFromEnv(env: NodeJS.ProcessEnv = process.env): HttpPrescreeningQuestionnaireClientOpts {
  const t = Number(env.PRESCREENING_SERVICE_TIMEOUT_MS);
  return {
    baseUrl: env.PRESCREENING_SERVICE_URL,
    authNone: env.PRESCREENING_AUTH === 'none' && env.NODE_ENV !== 'production',
    ...(Number.isFinite(t) && t > 0 ? { timeoutMs: t } : {}),
  };
}

/** `PUT ${PRESCREENING_SERVICE_URL}/internal/v1/job-postings/<id>/questionnaire` `{ questions }` com ID token OIDC. */
export class HttpPrescreeningQuestionnaireClient implements PrescreeningQuestionnaireGateway {
  private readonly idToken: IdTokenHeaders;

  constructor(private readonly opts: HttpPrescreeningQuestionnaireClientOpts = prescreeningServiceOptsFromEnv()) {
    this.idToken = opts.idToken ?? googleIdTokenHeaders();
  }

  async putQuestionnaire(jobPostingId: string, questions: QuestionnaireCopyQuestion[]): Promise<QuestionnaireCopyStored> {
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
      const res = await (this.opts.fetchImpl ?? fetch)(`${base}/internal/v1/job-postings/${encodeURIComponent(jobPostingId)}/questionnaire`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', ...auth },
        body: JSON.stringify({ questions }),
        signal: ctl.signal,
      });
      if (!res.ok) throw new PrescreeningServiceUnavailableError(`http_${res.status}`);
      const parsed = storedSchema.safeParse(await res.json());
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
