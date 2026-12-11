/** Portas da rota de notas do card (spec 116, T307, D-23). Só tipos puros: nada de zod, pg ou express. */

/** Contrato §9.2 do serviço (GET /internal/v1/sessions/:id/grades). Nenhum campo de texto da resposta. */
export interface SessionGrades {
  sessionId: string;
  verdict: {
    label: 'QUALIFIED' | 'NOT_QUALIFIED' | 'IN_DOUBT';
    ruleFired: 'REQUIRED_NO' | 'REQUIRED_UNSURE' | 'BELOW_CUTOFF' | 'ABOVE_CUTOFF' | 'EARLY_STOP' | 'ENGINE_FAILURE' | 'NO_ANALYZED_QUESTION' | 'NEAR_CUTOFF';
    score: number | null;
    cutoff: number;
    engineVersionId: string;
    decidedAt: string;
  } | null;
  questions: Array<{
    questionId: string;
    position: number;
    text: string;
    weight: number;
    required: boolean;
    status: 'GRADED' | 'NOT_ANALYZED' | 'NOT_REACHED' | 'ENGINE_FAILURE';
    grade: { cumple: 'si' | 'no' | 'no_se'; nota: number; motivo: 'cumple' | 'parcial' | 'contradice' | 'no_responde' | 'fuera_de_tema' | 'ambigua'; samples: number } | null;
  }>;
}

export interface PrescreeningGradesGateway {
  /** Qualquer falha (sem URL, token, rede, timeout, 404, 5xx, corpo fora do contrato) vira `PrescreeningServiceUnavailableError`. */
  gradesOf(sessionId: string): Promise<SessionGrades>;
}

/** Leitura dos recibos ANALYZED do motor (só ids e sessão; nenhum texto clínico). */
export interface PrescreeningReceiptReader {
  /** Sessão do recibo do motor mais recente da vaga entre os workers dados; null se não houver. */
  latestEngineSession(jobPostingId: string, workerIds: string[]): Promise<string | null>;
  /** Workers distintos dos recibos do motor da vaga. */
  engineReceiptWorkerIds(jobPostingId: string): Promise<string[]>;
}

/** Worker vivo da corrente de merge; null se o id não existe ou a corrente não resolve. */
export type CanonicalWorkerResolver = (workerId: string) => Promise<string | null>;

export type PrescreeningGradesResult =
  | { source: 'SERVICE'; grades: SessionGrades }
  | { source: 'NONE' }
  | { source: 'UNAVAILABLE' };
