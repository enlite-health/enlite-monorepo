import { reportError } from '@shared/logging';
import type {
  CanonicalWorkerResolver,
  PrescreeningAnswersGateway,
  PrescreeningAnswersResult,
  PrescreeningReceiptReader,
  TalentumAnswersReader,
} from '../ports/PrescreeningAnswersPorts';

/**
 * Perguntas, respostas e conclusões do card ("Ver respuestas"). Só leitura; nada é gravado.
 * Sem sessão nossa, vale o histórico da Talentum; com as duas, a nossa (é a mais nova).
 * Recibo da vaga → worker canônico → respostas do serviço. Recibo existe e o serviço falha (inclusive 404) = UNAVAILABLE,
 * nunca NONE. Falha de banco propaga (a borda responde 500). Log: só ids, nunca o texto.
 */
export class GetPrescreeningAnswersForApplicationUseCase {
  constructor(
    private readonly receipts: PrescreeningReceiptReader,
    private readonly gateway: PrescreeningAnswersGateway,
    private readonly resolveCanonicalWorker: CanonicalWorkerResolver,
    private readonly talentum: TalentumAnswersReader,
  ) {}

  async execute(jobPostingId: string, workerId: string): Promise<PrescreeningAnswersResult> {
    const sessionId = await this.latestOf(
      workerId,
      (ids) => this.receipts.latestSession(jobPostingId, ids),
      () => this.receipts.receiptWorkerIds(jobPostingId),
    );
    if (!sessionId) {
      const answers = await this.latestOf(
        workerId,
        (ids) => this.talentum.latestAnswers(jobPostingId, ids),
        () => this.talentum.workerIds(jobPostingId),
      );
      return answers ? { source: 'TALENTUM', answers } : { source: 'NONE' };
    }
    try {
      return { source: 'SERVICE', answers: await this.gateway.answersOf(sessionId) };
    } catch (err) {
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'GetPrescreeningAnswersForApplicationUseCase:answersOf', jobPostingId, workerId, sessionId });
      return { source: 'UNAVAILABLE' };
    }
  }

  /** O mais recente do worker; se não houver, o dos cadastros fundidos nele. */
  private async latestOf<T>(
    workerId: string,
    latest: (workerIds: string[]) => Promise<T | null>,
    candidates: () => Promise<string[]>,
  ): Promise<T | null> {
    // 1) acerto direto pelo worker da candidatura: zero chamadas ao decisor de merge.
    const direct = await latest([workerId]);
    if (direct) return direct;
    // 2) só se não houver: resolve os workers distintos da vaga (D-23, um decisor só).
    const mine: string[] = [];
    for (const candidate of await candidates()) {
      if (await this.resolveCanonicalWorker(candidate) === workerId) mine.push(candidate);
    }
    return mine.length === 0 ? null : latest(mine);
  }
}
