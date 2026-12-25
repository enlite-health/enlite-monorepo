/** Respuestas de la preselección para revisión humana. `answer` es dato personal de la prestadora: nunca va a log ni a analítica. */
export interface PrescreeningAnswerQuestion {
  questionId: string;
  position: number;
  text: string;
  answer: string | null;
  status: 'GRADED' | 'NOT_ANALYZED' | 'NOT_REACHED' | 'ENGINE_FAILURE';
  grade: {
    cumple: 'si' | 'no' | 'no_se';
    motivo: 'cumple' | 'parcial' | 'contradice' | 'no_responde' | 'fuera_de_tema' | 'ambigua';
  } | null;
}

export type PrescreeningVerdictLabel = 'QUALIFIED' | 'NOT_QUALIFIED' | 'IN_DOUBT';

/** Historico da Talentum: ha resposta e resultado geral, mas nenhuma conclusao por pergunta. */
export interface TalentumAnswerQuestion {
  questionId: string;
  position: number;
  text: string;
  answer: string;
}

/** SERVICE = respostas; TALENTUM = respondeu na plataforma antiga; NONE = nunca comecou; UNAVAILABLE = servico fora (nunca vira NONE). */
export type PrescreeningAnswersResult =
  | { source: 'SERVICE'; verdict: PrescreeningVerdictLabel | null; questions: PrescreeningAnswerQuestion[] }
  | { source: 'TALENTUM'; verdict: PrescreeningVerdictLabel | null; questions: TalentumAnswerQuestion[] }
  | { source: 'NONE' }
  | { source: 'UNAVAILABLE' };

export type AnswerTone = 'ok' | 'bad' | 'doubt' | 'neutral' | 'pending';

const TONE_BY_CUMPLE = { si: 'ok', no: 'bad', no_se: 'doubt' } as const;
const TONE_BY_STATUS = { GRADED: 'doubt', ENGINE_FAILURE: 'doubt', NOT_ANALYZED: 'neutral', NOT_REACHED: 'pending' } as const;

export function toneOf(q: PrescreeningAnswerQuestion): AnswerTone {
  if (q.grade) return TONE_BY_CUMPLE[q.grade.cumple];
  return q.answer === null && q.status === 'NOT_ANALYZED' ? 'pending' : TONE_BY_STATUS[q.status];
}

/** O que a modal lista: tudo que foi respondido e, se a pessoa nao terminou, a pergunta onde parou. */
export function visibleQuestions(r: { verdict: PrescreeningVerdictLabel | null; questions: PrescreeningAnswerQuestion[] }) {
  const answered = r.questions.filter((q) => toneOf(q) !== 'pending');
  const stoppedAt = r.verdict === null ? r.questions.find((q) => toneOf(q) === 'pending') ?? null : null;
  return { answered, stoppedAt, total: r.questions.length };
}
