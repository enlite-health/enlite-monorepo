import { reportError } from '@shared/logging';
import type {
  CanonicalWorkerResolver,
  PrescreeningGradesGateway,
  PrescreeningGradesResult,
  PrescreeningReceiptReader,
} from '../ports/PrescreeningGradesPorts';

/**
 * Notas por pergunta do card (spec 116, T307, D-23). Só leitura; nada é gravado.
 * Recibo do motor da vaga → worker canônico → notas do serviço. Recibo existe e o serviço falha (inclusive 404) = UNAVAILABLE,
 * nunca NONE. Falha de banco propaga (a borda responde 500). Log: só ids.
 */
export class GetPrescreeningGradesForApplicationUseCase {
  constructor(
    private readonly receipts: PrescreeningReceiptReader,
    private readonly gateway: PrescreeningGradesGateway,
    private readonly resolveCanonicalWorker: CanonicalWorkerResolver,
  ) {}

  async execute(jobPostingId: string, workerId: string): Promise<PrescreeningGradesResult> {
    const sessionId = await this.sessionOf(jobPostingId, workerId);
    if (!sessionId) return { source: 'NONE' };
    try {
      return { source: 'SERVICE', grades: await this.gateway.gradesOf(sessionId) };
    } catch (err) {
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'GetPrescreeningGradesForApplicationUseCase:gradesOf', jobPostingId, workerId, sessionId });
      return { source: 'UNAVAILABLE' };
    }
  }

  private async sessionOf(jobPostingId: string, workerId: string): Promise<string | null> {
    // 1) acerto direto pelo worker da candidatura: zero chamadas ao decisor de merge.
    const direct = await this.receipts.latestEngineSession(jobPostingId, [workerId]);
    if (direct) return direct;
    // 2) só se não houver: resolve os workers distintos dos recibos da vaga (D-23, um decisor só).
    const mine: string[] = [];
    for (const candidate of await this.receipts.engineReceiptWorkerIds(jobPostingId)) {
      if (await this.resolveCanonicalWorker(candidate) === workerId) mine.push(candidate);
    }
    return mine.length === 0 ? null : this.receipts.latestEngineSession(jobPostingId, mine);
  }
}
