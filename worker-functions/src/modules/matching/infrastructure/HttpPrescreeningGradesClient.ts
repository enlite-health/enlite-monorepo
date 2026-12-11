import { z } from 'zod';
import { googleIdTokenHeaders, type IdTokenHeaders } from '@modules/case/infrastructure/HttpPresenceReader';
import { PrescreeningServiceUnavailableError } from '../application/ports/PrescreeningQuestionnairePort';
import { prescreeningServiceOptsFromEnv, type HttpPrescreeningQuestionnaireClientOpts } from './HttpPrescreeningQuestionnaireClient';

const DEFAULT_TIMEOUT_MS = 5_000;

// Contrato §9.2 do serviço (GET /internal/v1/sessions/:id/grades). Nenhum campo de texto da resposta.
const gradesSchema = z.object({
  sessionId: z.string().uuid(),
  verdict: z.object({
    label: z.enum(['QUALIFIED', 'NOT_QUALIFIED', 'IN_DOUBT']),
    ruleFired: z.enum(['REQUIRED_NO', 'REQUIRED_UNSURE', 'BELOW_CUTOFF', 'ABOVE_CUTOFF', 'EARLY_STOP', 'ENGINE_FAILURE', 'NO_ANALYZED_QUESTION', 'NEAR_CUTOFF']),
    score: z.number().nullable(),
    cutoff: z.number(),
    engineVersionId: z.string(),
    decidedAt: z.string().datetime(),
  }).strict().nullable(),
  questions: z.array(z.object({
    questionId: z.string(),
    position: z.number().int(),
    text: z.string(),
    weight: z.number(),
    required: z.boolean(),
    status: z.enum(['GRADED', 'NOT_ANALYZED', 'NOT_REACHED', 'ENGINE_FAILURE']),
    grade: z.object({
      cumple: z.enum(['si', 'no', 'no_se']),
      nota: z.number(),
      motivo: z.enum(['cumple', 'parcial', 'contradice', 'no_responde', 'fuera_de_tema', 'ambigua']),
      samples: z.number().int(),
    }).strict().nullable(),
  }).strict()),
}).strict();

export type SessionGrades = z.infer<typeof gradesSchema>;

export interface PrescreeningGradesGateway {
  /** Qualquer falha (sem URL, token, rede, timeout, 404, 5xx, corpo fora do contrato) vira `PrescreeningServiceUnavailableError`. */
  gradesOf(sessionId: string): Promise<SessionGrades>;
}

/** `GET ${PRESCREENING_SERVICE_URL}/internal/v1/sessions/<id>/grades` com ID token OIDC. Só leitura. */
export class HttpPrescreeningGradesClient implements PrescreeningGradesGateway {
  private readonly idToken: IdTokenHeaders;

  constructor(private readonly opts: HttpPrescreeningQuestionnaireClientOpts = prescreeningServiceOptsFromEnv()) {
    this.idToken = opts.idToken ?? googleIdTokenHeaders();
  }

  async gradesOf(sessionId: string): Promise<SessionGrades> {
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
      const res = await (this.opts.fetchImpl ?? fetch)(`${base}/internal/v1/sessions/${encodeURIComponent(sessionId)}/grades`, {
        method: 'GET',
        headers: { ...auth },
        signal: ctl.signal,
      });
      if (!res.ok) throw new PrescreeningServiceUnavailableError(`http_${res.status}`);
      const parsed = gradesSchema.safeParse(await res.json());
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
