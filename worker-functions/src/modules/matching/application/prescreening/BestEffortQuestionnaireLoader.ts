import { logger } from '@shared/logging';
import type { QuestionnaireLoadPort } from '@modules/integration/ports/VacancyPublishedPort';
import type { LoadJobPostingQuestionnaireUseCase } from './LoadJobPostingQuestionnaireUseCase';

/**
 * Spec 118 (DF-8): chama o `LoadJobPostingQuestionnaireUseCase` existente quando a vaga está publicada; nunca rejeita.
 * O log leva só `jobPostingId` e o NOME do erro — nunca texto de pergunta nem `error.message`.
 */
export class BestEffortQuestionnaireLoader implements QuestionnaireLoadPort {
  constructor(
    private readonly load: Pick<LoadJobPostingQuestionnaireUseCase, 'execute'>,
    private readonly isPublished: (jobPostingId: string) => Promise<boolean>,
  ) {}

  async loadIfPublished(jobPostingId: string): Promise<void> {
    try {
      if (!(await this.isPublished(jobPostingId))) return;
      await this.load.execute(jobPostingId);
    } catch (err) {
      logger.error({
        msg: 'prescreening questionnaire load failed',
        jobPostingId,
        errorName: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
}
