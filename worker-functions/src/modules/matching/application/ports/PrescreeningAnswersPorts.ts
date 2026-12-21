/** Portas da rota "Ver respuestas" do card. Só tipos puros: nada de zod, pg ou express. */

/**
 * Contrato do serviço (GET /internal/v1/sessions/:id/answers). `answer` é o TEXTO da prestadora: dado pessoal dela.
 * Nunca vai a log, evento ou mensagem de erro; só sai pela rota com `prescreening_answers:read`.
 */
export interface SessionAnswers {
  sessionId: string;
  verdict: 'QUALIFIED' | 'NOT_QUALIFIED' | 'IN_DOUBT' | null;
  questions: Array<{
    questionId: string;
    position: number;
    text: string;
    answer: string | null;
    status: 'GRADED' | 'NOT_ANALYZED' | 'NOT_REACHED' | 'ENGINE_FAILURE';
    grade: { cumple: 'si' | 'no' | 'no_se'; motivo: 'cumple' | 'parcial' | 'contradice' | 'no_responde' | 'fuera_de_tema' | 'ambigua' } | null;
  }>;
}

export interface PrescreeningAnswersGateway {
  /** Qualquer falha (sem URL, token, rede, timeout, 404, 5xx, corpo fora do contrato) vira `PrescreeningServiceUnavailableError`. */
  answersOf(sessionId: string): Promise<SessionAnswers>;
}

/** Leitura dos recibos do serviço (só ids e sessão). Vale recibo de qualquer tipo: quem não terminou também tem sessão. */
export interface PrescreeningReceiptReader {
  /** Sessão do recibo mais recente da vaga entre os workers dados; null se não houver. */
  latestSession(jobPostingId: string, workerIds: string[]): Promise<string | null>;
  /** Workers distintos dos recibos da vaga. */
  receiptWorkerIds(jobPostingId: string): Promise<string[]>;
}

/** Pré-seleção respondida na Talentum (desligada em 17/12/2026). Não há conclusão da IA por pergunta: só o resultado geral. */
export interface TalentumAnswers {
  verdict: SessionAnswers['verdict'];
  questions: Array<{ questionId: string; position: number; text: string; answer: string }>;
}

/** Leitura do histórico da Talentum no nosso banco. Mesmo dado pessoal, mesma célula. */
export interface TalentumAnswersReader {
  /** Pré-seleção mais recente da vaga entre os workers dados; null se não houver. */
  latestAnswers(jobPostingId: string, workerIds: string[]): Promise<TalentumAnswers | null>;
  /** Workers distintos com pré-seleção da Talentum na vaga. */
  workerIds(jobPostingId: string): Promise<string[]>;
}

/** Worker vivo da corrente de merge; null se o id não existe ou a corrente não resolve. */
export type CanonicalWorkerResolver = (workerId: string) => Promise<string | null>;

export type PrescreeningAnswersResult =
  | { source: 'SERVICE'; answers: SessionAnswers }
  | { source: 'TALENTUM'; answers: TalentumAnswers }
  | { source: 'NONE' }
  | { source: 'UNAVAILABLE' };
