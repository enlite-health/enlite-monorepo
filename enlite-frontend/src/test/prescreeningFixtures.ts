import type { PrescreeningSessionView } from '@domain/entities/PrescreeningSession';

/** Vista com os 6 campos do chat neutros (sem turno): activeQuestion segue nextQuestion. */
export const neutralView = (over: Partial<PrescreeningSessionView> = {}): PrescreeningSessionView => {
  const nextQuestion = over.nextQuestion ?? null;
  return {
    sessionId: 's1', jobPostingId: 'j1', state: 'IN_PROGRESS', cancelReason: null,
    expiresAt: '2026-12-31T00:00:00Z', answered: 0, total: 3,
    nextQuestion, intent: null, turnSeq: null, activeQuestion: nextQuestion,
    deviationCount: 0, limitReached: false, history: [],
    ...over,
  };
};
