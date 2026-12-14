import { logger } from '@shared/logging';
import { QuestionnaireLoadFailedError } from '@modules/integration/ports/VacancyPublishedPort';
import { PublishedQuestionnaireLoader } from '../PublishedQuestionnaireLoader';

const SENTINELA = 'TEXTO-DE-PERGUNTA-SENTINELA';

describe('PublishedQuestionnaireLoader (spec 120 §9.2)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('vaga publicada → execute 1× com o jobPostingId', async () => {
    const execute = jest.fn().mockResolvedValue({});
    await new PublishedQuestionnaireLoader({ execute }, async () => true).loadIfPublished('jp-1');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith('jp-1');
  });

  it('vaga não publicada → 0 execute', async () => {
    const execute = jest.fn();
    await new PublishedQuestionnaireLoader({ execute }, async () => false).loadIfPublished('jp-1');
    expect(execute).not.toHaveBeenCalled();
  });

  it('falha da carga → logger.error com jobPostingId, sem texto, e REJEITA com QuestionnaireLoadFailedError', async () => {
    const error = jest.spyOn(logger, 'error').mockImplementation();
    const execute = jest.fn().mockRejectedValue(new Error(SENTINELA));
    await expect(new PublishedQuestionnaireLoader({ execute }, async () => true).loadIfPublished('jp-9')).rejects.toBeInstanceOf(QuestionnaireLoadFailedError);
    expect(error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(error.mock.calls[0]);
    expect(logged).toContain('jp-9');
    expect(logged).not.toContain(SENTINELA);
  });

  it('falha ao consultar se está publicada → também logada e rejeita', async () => {
    const error = jest.spyOn(logger, 'error').mockImplementation();
    const execute = jest.fn();
    await expect(new PublishedQuestionnaireLoader({ execute }, async () => { throw new Error('db'); }).loadIfPublished('jp-2')).rejects.toBeInstanceOf(QuestionnaireLoadFailedError);
    expect(execute).not.toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls[0])).toContain('jp-2');
  });
});
