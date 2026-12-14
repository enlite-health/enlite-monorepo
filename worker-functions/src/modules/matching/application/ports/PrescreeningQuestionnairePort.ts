import type { QuestionnaireCopyQuestion, QuestionnaireCopyStored } from '../../domain/prescreeningQuestionnaireCopy';

export interface PrescreeningQuestionnaireSource {
  jobPostingExists(jobPostingId: string): Promise<boolean>;
  questionsOf(jobPostingId: string): Promise<QuestionnaireCopyQuestion[]>; // ordenadas
}

export interface PrescreeningQuestionnaireGateway {
  putQuestionnaire(jobPostingId: string, questions: QuestionnaireCopyQuestion[]): Promise<QuestionnaireCopyStored>;
}

export class JobPostingNotFoundError extends Error {} // → 404
export class NoQuestionsToLoadError extends Error {} // → 409 NO_QUESTIONS
export class QuestionnaireCopyMismatchError extends Error { // → 502 COPY_MISMATCH
  constructor(readonly fields: string[]) { super(`copy mismatch: ${fields.join(',')}`); }
}
export class PrescreeningServiceUnavailableError extends Error { // → 503
  constructor(readonly reason: string) { super(`prescreening-service unavailable: ${reason}`); }
}
