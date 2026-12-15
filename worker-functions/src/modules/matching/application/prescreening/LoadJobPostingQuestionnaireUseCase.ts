import { logger } from '@shared/logging';
import { diffQuestionnaireCopy } from '../../domain/prescreeningQuestionnaireCopy';
import {
  JobPostingNotFoundError,
  NoQuestionsToLoadError,
  QuestionnaireCopyMismatchError,
  type PrescreeningQuestionnaireGateway,
} from '../ports/PrescreeningQuestionnairePort';
import type { QuestionnaireLoadUnitOfWork } from '../ports/QuestionnaireLoadUnitOfWork';

/** Carrega a cópia das perguntas de UMA vaga no prescreening-service. O recibo local é só cache (spec 120 §9.2): gravado na mesma transação da trava e do PUT. */
export class LoadJobPostingQuestionnaireUseCase {
  constructor(
    private readonly uow: QuestionnaireLoadUnitOfWork,
    private readonly gateway: PrescreeningQuestionnaireGateway,
  ) {}

  async execute(jobPostingId: string): Promise<{ jobPostingId: string; version: number; questionCount: number }> {
    const out = await this.uow.run(jobPostingId, async ({ source, markLoaded }) => {
      if (!(await source.jobPostingExists(jobPostingId))) throw new JobPostingNotFoundError();
      const sent = await source.questionsOf(jobPostingId);
      if (sent.length === 0) throw new NoQuestionsToLoadError(); // vaga sem pergunta nunca vira "tudo aprovado" (§9.3)
      const stored = await this.gateway.putQuestionnaire(jobPostingId, sent);
      const fields = diffQuestionnaireCopy(sent, stored.questions);
      if (fields.length > 0) throw new QuestionnaireCopyMismatchError(fields); // CA-8
      await markLoaded();
      return { jobPostingId, version: stored.version, questionCount: sent.length };
    });
    logger.info({ msg: 'prescreening questionnaire loaded', ...out });
    return out;
  }
}
