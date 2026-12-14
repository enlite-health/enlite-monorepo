import { logger } from '@shared/logging';
import { QuestionnaireLoadFailedError, type QuestionnaireLoadPort } from '@modules/integration/ports/VacancyPublishedPort';
import type { LoadJobPostingQuestionnaireUseCase } from './LoadJobPostingQuestionnaireUseCase';

/**
 * Spec 120 (§9.2): chama o `LoadJobPostingQuestionnaireUseCase` quando a vaga está publicada; falha REJEITA com
 * `QuestionnaireLoadFailedError` (antes era best-effort, spec 118). O log leva só `jobPostingId` e o NOME do erro — nunca texto
 * de pergunta nem `error.message`.
 */
export class PublishedQuestionnaireLoader implements QuestionnaireLoadPort {
  constructor(
    private readonly load: Pick<LoadJobPostingQuestionnaireUseCase, 'execute'>,
    private readonly isPublished: (jobPostingId: string) => Promise<boolean>,
  ) {}

  async loadIfPublished(jobPostingId: string): Promise<void> {
    try {
      if (!(await this.isPublished(jobPostingId))) return;
      await this.load.execute(jobPostingId);
    } catch (err) {
      const causeName = err instanceof Error ? err.name : 'unknown';
      logger.error({ msg: 'prescreening questionnaire load failed', jobPostingId, errorName: causeName });
      throw new QuestionnaireLoadFailedError(jobPostingId, causeName);
    }
  }
}
