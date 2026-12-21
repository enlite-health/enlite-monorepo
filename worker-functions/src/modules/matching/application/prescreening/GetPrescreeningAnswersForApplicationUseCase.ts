import { reportError } from '@shared/logging';
import type {
  CanonicalWorkerResolver,
  PrescreeningAnswersGateway,
  PrescreeningAnswersResult,
  PrescreeningReceiptReader,
} from '../ports/PrescreeningAnswersPorts';

/**
 * Perguntas, respostas e conclusões do card ("Ver respuestas"). Só leitura; nada é gravado.
 * Recibo da vaga → worker canônico → respostas do serviço. Recibo existe e o serviço falha (inclusive 404) = UNAVAILABLE,
 * nunca NONE. Falha de banco propaga (a borda responde 500). Log: só ids, nunca o texto.
 */
export class GetPrescreeningAnswersForApplicationUseCase {
  constructor(
    private readonly receipts: PrescreeningReceiptReader,
    private readonly gateway: PrescreeningAnswersGateway,
    private readonly resolveCanonicalWorker: CanonicalWorkerResolver,
  ) {}

  async execute(jobPostingId: string, workerId: string): Promise<PrescreeningAnswersResult> {
    const sessionId = await this.sessionOf(jobPostingId, workerId);
    if (!sessionId) return { source: 'NONE' };
    try {
      return { source: 'SERVICE', answers: await this.gateway.answersOf(sessionId) };
    } catch (err) {
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'GetPrescreeningAnswersForApplicationUseCase:answersOf', jobPostingId, workerId, sessionId });
      return { source: 'UNAVAILABLE' };
    }
  }

  private async sessionOf(jobPostingId: string, workerId: string): Promise<string | null> {
    // 1) acerto direto pelo worker da candidatura: zero chamadas ao decisor de merge.
    const direct = await this.receipts.latestSession(jobPostingId, [workerId]);
    if (direct) return direct;
    // 2) só se não houver: resolve os workers distintos dos recibos da vaga (D-23, um decisor só).
    const mine: string[] = [];
    for (const candidate of await this.receipts.receiptWorkerIds(jobPostingId)) {
      if (await this.resolveCanonicalWorker(candidate) === workerId) mine.push(candidate);
    }
    return mine.length === 0 ? null : this.receipts.latestSession(jobPostingId, mine);
  }
}
