/** Notas por pergunta do pre-screening (spec 116, D-17). Sem texto de resposta: so nota, cumple e motivo. */
export interface PrescreeningGradeQuestion {
  questionId: string;
  position: number;
  text: string;
  weight: number;
  required: boolean;
  status: 'GRADED' | 'NOT_ANALYZED' | 'NOT_REACHED' | 'ENGINE_FAILURE';
  grade: { cumple: 'si' | 'no' | 'no_se'; nota: number; motivo: string; samples: number } | null;
}

export interface PrescreeningGradesVerdict {
  label: 'QUALIFIED' | 'NOT_QUALIFIED' | 'IN_DOUBT';
  ruleFired: string;
  score: number | null;
  cutoff: number;
  decidedAt: string;
}

/** SERVICE = notas; NONE = sem recibo do motor; UNAVAILABLE = servico fora (nunca vira NONE). */
export type PrescreeningGradesResult =
  | { source: 'SERVICE'; verdict: PrescreeningGradesVerdict | null; questions: PrescreeningGradeQuestion[] }
  | { source: 'NONE' }
  | { source: 'UNAVAILABLE' };
