import type { Pool } from 'pg';
import { loadLocalPrescreeningQuestions } from '@modules/integration/application/prescreeningQuestionRows';
import { toQuestionnaireCopyQuestions, type QuestionnaireCopyQuestion } from '../domain/prescreeningQuestionnaireCopy';
import type { PrescreeningQuestionnaireSource } from '../application/ports/PrescreeningQuestionnairePort';
import { vacancyStatusOf } from '../interfaces/controllers/vacancyDeBajaGuard';

/** Só leitura. `job_postings` e `job_posting_prescreening_questions` não têm RLS por país (mig 271), então `pool.query` basta. */
export class PgPrescreeningQuestionnaireSource implements PrescreeningQuestionnaireSource {
  constructor(private readonly db: Pick<Pool, 'query'>) {}

  async jobPostingExists(jobPostingId: string): Promise<boolean> {
    return (await vacancyStatusOf(this.db, jobPostingId)) !== null;
  }

  async questionsOf(jobPostingId: string): Promise<QuestionnaireCopyQuestion[]> {
    return toQuestionnaireCopyQuestions(await loadLocalPrescreeningQuestions(this.db, jobPostingId));
  }
}
