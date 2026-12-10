import { logger } from '@shared/logging';
import { diffQuestionnaireCopy } from '../../domain/prescreeningQuestionnaireCopy';
import {
  JobPostingNotFoundError,
  NoQuestionsToLoadError,
  QuestionnaireCopyMismatchError,
  type PrescreeningQuestionnaireGateway,
  type PrescreeningQuestionnaireSource,
} from '../ports/PrescreeningQuestionnairePort';

/** Carrega a cópia das perguntas de UMA vaga no prescreening-service. Sem estado local (DF-19): o serviço sabe se está carregada. */
export class LoadJobPostingQuestionnaireUseCase {
  constructor(
    private readonly source: PrescreeningQuestionnaireSource,
    private readonly gateway: PrescreeningQuestionnaireGateway,
  ) {}

  async execute(jobPostingId: string): Promise<{ jobPostingId: string; version: number; questionCount: number }> {
    if (!(await this.source.jobPostingExists(jobPostingId))) throw new JobPostingNotFoundError();
    const sent = await this.source.questionsOf(jobPostingId);
    if (sent.length === 0) throw new NoQuestionsToLoadError(); // vaga sem pergunta nunca vira "tudo aprovado" (§9.3)
    const stored = await this.gateway.putQuestionnaire(jobPostingId, sent);
    const fields = diffQuestionnaireCopy(sent, stored.questions);
    if (fields.length > 0) throw new QuestionnaireCopyMismatchError(fields); // CA-8
    logger.info({ msg: 'prescreening questionnaire loaded', jobPostingId, version: stored.version, questionCount: sent.length });
    return { jobPostingId, version: stored.version, questionCount: sent.length };
  }
}
