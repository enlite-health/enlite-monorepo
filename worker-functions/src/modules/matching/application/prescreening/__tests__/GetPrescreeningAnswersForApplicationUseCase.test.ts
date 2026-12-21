import { GetPrescreeningAnswersForApplicationUseCase } from '../GetPrescreeningAnswersForApplicationUseCase';
import { PrescreeningServiceUnavailableError } from '../../ports/PrescreeningQuestionnairePort';
import type { SessionAnswers, TalentumAnswers } from '../../ports/PrescreeningAnswersPorts';

const JOB = '11111111-1111-4111-8111-111111111101';
const ME = '22222222-2222-4222-8222-222222222201';
const OLD = '22222222-2222-4222-8222-222222222202';
const OTHER = '22222222-2222-4222-8222-222222222203';
const SESSION = '33333333-3333-4333-8333-333333333301';

const answers = (): SessionAnswers => ({ sessionId: SESSION, verdict: null, questions: [] });

function setup(over: { sessionsByWorker?: Record<string, string>; receiptWorkers?: string[]; canonical?: Record<string, string | null>; answersOf?: jest.Mock; talentumByWorker?: Record<string, TalentumAnswers> } = {}) {
  const sessionsByWorker = over.sessionsByWorker ?? {};
  const receipts = {
    latestSession: jest.fn(async (_job: string, ids: string[]) => ids.map((i) => sessionsByWorker[i]).find(Boolean) ?? null),
    receiptWorkerIds: jest.fn().mockResolvedValue(over.receiptWorkers ?? []),
  };
  const gateway = { answersOf: over.answersOf ?? jest.fn().mockResolvedValue(answers()) };
  const resolve = jest.fn(async (id: string) => (over.canonical ?? {})[id] ?? id);
  const old = over.talentumByWorker ?? {};
  const talentum = {
    latestAnswers: jest.fn(async (_job: string, ids: string[]) => ids.map((i) => old[i]).find(Boolean) ?? null),
    workerIds: jest.fn(async () => Object.keys(old)),
  };
  return { receipts, gateway, resolve, talentum, useCase: new GetPrescreeningAnswersForApplicationUseCase(receipts, gateway, resolve, talentum) };
}

describe('GetPrescreeningAnswersForApplicationUseCase (spec 116, T307, D-23)', () => {
  it('acerto direto pelo worker da candidatura: SERVICE, zero chamadas ao resolvedor de merge', async () => {
    const t = setup({ sessionsByWorker: { [ME]: SESSION } });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'SERVICE', answers: answers() });
    expect(t.gateway.answersOf).toHaveBeenCalledWith(SESSION);
    expect(t.resolve).not.toHaveBeenCalled();
    expect(t.receipts.receiptWorkerIds).not.toHaveBeenCalled();
  });

  it('worker fundido: recibo no worker antigo resolve para o canônico e vira SERVICE (só os meus entram na busca)', async () => {
    const t = setup({ sessionsByWorker: { [OLD]: SESSION, [OTHER]: 'outra-sessao' }, receiptWorkers: [OLD, OTHER], canonical: { [OLD]: ME, [OTHER]: OTHER } });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'SERVICE', answers: answers() });
    expect(t.receipts.latestSession).toHaveBeenLastCalledWith(JOB, [OLD]);
    expect(t.gateway.answersOf).toHaveBeenCalledWith(SESSION);
  });

  it('sem recibo (nem direto, nem fundido) → NONE e 0 chamada ao serviço', async () => {
    const t = setup({ receiptWorkers: [OTHER], canonical: { [OTHER]: OTHER } });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'NONE' });
    expect(t.gateway.answersOf).not.toHaveBeenCalled();
  });

  it('recibo existe e o serviço lança indisponível → UNAVAILABLE (nunca NONE)', async () => {
    const t = setup({ sessionsByWorker: { [ME]: SESSION }, answersOf: jest.fn().mockRejectedValue(new PrescreeningServiceUnavailableError('rede')) });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'UNAVAILABLE' });
  });

  it('serviço responde 404 (adaptador o traduz em indisponível) → UNAVAILABLE', async () => {
    const t = setup({ sessionsByWorker: { [ME]: SESSION }, answersOf: jest.fn().mockRejectedValue(new PrescreeningServiceUnavailableError('http_404')) });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'UNAVAILABLE' });
  });

  it('falha de banco não é mascarada: propaga para a borda responder 500', async () => {
    const t = setup();
    t.receipts.latestSession.mockRejectedValueOnce(new Error('db fora'));
    await expect(t.useCase.execute(JOB, ME)).rejects.toThrow('db fora');
  });

  describe('histórico da Talentum', () => {
    const antiga: TalentumAnswers = { verdict: 'NOT_QUALIFIED', questions: [{ questionId: 'q', position: 1, text: 'P', answer: 'R' }] };

    it('sem sessão nossa → TALENTUM, sem chamar o serviço; vale também para cadastro fundido', async () => {
      const direto = setup({ talentumByWorker: { [ME]: antiga } });
      expect(await direto.useCase.execute(JOB, ME)).toEqual({ source: 'TALENTUM', answers: antiga });
      expect(direto.gateway.answersOf).not.toHaveBeenCalled();
      const fundido = setup({ talentumByWorker: { [OLD]: antiga }, canonical: { [OLD]: ME } });
      expect(await fundido.useCase.execute(JOB, ME)).toEqual({ source: 'TALENTUM', answers: antiga });
    });

    it('com as duas, vale a nossa', async () => {
      const t = setup({ sessionsByWorker: { [ME]: SESSION }, talentumByWorker: { [ME]: antiga } });
      expect((await t.useCase.execute(JOB, ME)).source).toBe('SERVICE');
      expect(t.talentum.latestAnswers).not.toHaveBeenCalled();
    });

    it('histórico de OUTRA prestadora na mesma vaga nunca aparece', async () => {
      const t = setup({ talentumByWorker: { [OTHER]: antiga }, canonical: { [OTHER]: OTHER } });
      expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'NONE' });
    });
  });
});
