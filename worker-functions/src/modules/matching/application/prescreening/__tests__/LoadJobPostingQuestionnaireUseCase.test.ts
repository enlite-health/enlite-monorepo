import { LoadJobPostingQuestionnaireUseCase } from '../LoadJobPostingQuestionnaireUseCase';
import {
  JobPostingNotFoundError,
  NoQuestionsToLoadError,
  PrescreeningServiceUnavailableError,
  QuestionnaireCopyMismatchError,
} from '../../ports/PrescreeningQuestionnairePort';
import type { QuestionnaireCopyQuestion, QuestionnaireCopyStored } from '../../../domain/prescreeningQuestionnaireCopy';
import { logger } from '@shared/logging';

const JOB = '11111111-1111-4111-8111-111111111101';
const qs = (): QuestionnaireCopyQuestion[] => [1, 2].map((n) => ({
  position: n, text: `PERGUNTA-SENTINELA-0${n}`, expectedResponse: `ESPERADA-SENTINELA-0${n}`,
  weight: 3, required: false, analyzed: true, earlyStoppage: false, responseTypes: ['text'] as ('text' | 'audio')[],
}));
const stored = (questions = qs()): QuestionnaireCopyStored => ({ jobPostingId: JOB, version: 4, publishedAt: '2026-12-09T10:00:00Z', questions });

function setup(over: { exists?: boolean; questions?: QuestionnaireCopyQuestion[]; put?: jest.Mock } = {}) {
  const source = {
    jobPostingExists: jest.fn().mockResolvedValue(over.exists ?? true),
    questionsOf: jest.fn().mockResolvedValue(over.questions ?? qs()),
  };
  const gateway = { putQuestionnaire: over.put ?? jest.fn().mockResolvedValue(stored()) };
  const markLoaded = jest.fn().mockResolvedValue(undefined);
  const uow = { run: jest.fn(async (_id: string, work: (tx: any) => Promise<unknown>) => work({ source, markLoaded })) };
  return { source, gateway, markLoaded, uow, useCase: new LoadJobPostingQuestionnaireUseCase(uow as any, gateway) };
}

describe('LoadJobPostingQuestionnaireUseCase', () => {
  afterEach(() => jest.restoreAllMocks());

  it('feliz: lê, faz 1 PUT com as perguntas mapeadas e devolve {jobPostingId, version, questionCount}', async () => {
    const { useCase, gateway } = setup();
    expect(await useCase.execute(JOB)).toEqual({ jobPostingId: JOB, version: 4, questionCount: 2 });
    expect(gateway.putQuestionnaire).toHaveBeenCalledTimes(1);
    expect(gateway.putQuestionnaire).toHaveBeenCalledWith(JOB, qs());
  });

  it('CA-8: cópia devolvida com uma pergunta diferente → QuestionnaireCopyMismatchError e nada devolvido como carregado', async () => {
    const other = qs();
    other[1].weight = 9;
    const { useCase } = setup({ put: jest.fn().mockResolvedValue(stored(other)) });
    const err = await useCase.execute(JOB).catch((e) => e);
    expect(err).toBeInstanceOf(QuestionnaireCopyMismatchError);
    expect(err.fields).toEqual(['2.weight']);
  });

  it('vaga inexistente → JobPostingNotFoundError e 0 PUT', async () => {
    const { useCase, gateway } = setup({ exists: false });
    await expect(useCase.execute(JOB)).rejects.toBeInstanceOf(JobPostingNotFoundError);
    expect(gateway.putQuestionnaire).not.toHaveBeenCalled();
  });

  it('vaga sem pergunta → NoQuestionsToLoadError e 0 PUT', async () => {
    const { useCase, gateway } = setup({ questions: [] });
    await expect(useCase.execute(JOB)).rejects.toBeInstanceOf(NoQuestionsToLoadError);
    expect(gateway.putQuestionnaire).not.toHaveBeenCalled();
  });

  it('serviço indisponível → PrescreeningServiceUnavailableError sobe com o reason', async () => {
    const { useCase } = setup({ put: jest.fn().mockRejectedValue(new PrescreeningServiceUnavailableError('http_503')) });
    const err = await useCase.execute(JOB).catch((e) => e);
    expect(err).toBeInstanceOf(PrescreeningServiceUnavailableError);
    expect(err.reason).toBe('http_503');
  });

  it('recibo: grava 1x só no sucesso, dentro da unidade de trabalho; em qualquer falha, 0', async () => {
    const ok = setup();
    await ok.useCase.execute(JOB);
    expect(ok.uow.run).toHaveBeenCalledWith(JOB, expect.any(Function));
    expect(ok.markLoaded).toHaveBeenCalledTimes(1);
    const bad = setup({ put: jest.fn().mockRejectedValue(new PrescreeningServiceUnavailableError('http_500')) });
    await bad.useCase.execute(JOB).catch(() => undefined);
    expect(bad.markLoaded).not.toHaveBeenCalled();
  });

  it('lê as perguntas 1 vez e chama o PUT 1 vez', async () => {
    const { useCase, source, gateway } = setup();
    await useCase.execute(JOB);
    expect(source.questionsOf).toHaveBeenCalledTimes(1);
    expect(gateway.putQuestionnaire).toHaveBeenCalledTimes(1);
  });

  it('o erro de divergência e o log do sucesso não carregam o texto da pergunta (sentinelas ausentes; espiar logger.info e error.message)', async () => {
    const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined as never);
    await setup().useCase.execute(JOB);
    expect(info).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(info.mock.calls)).not.toContain('SENTINELA');

    const other = qs();
    other[0].text = 'OUTRA';
    const err = await setup({ put: jest.fn().mockResolvedValue(stored(other)) }).useCase.execute(JOB).catch((e) => e);
    expect(err.message).not.toContain('SENTINELA');
    expect(err.message).not.toContain('OUTRA');
  });
});
