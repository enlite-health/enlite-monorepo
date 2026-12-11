import { GetPrescreeningGradesForApplicationUseCase } from '../GetPrescreeningGradesForApplicationUseCase';
import { PrescreeningServiceUnavailableError } from '../../ports/PrescreeningQuestionnairePort';
import type { SessionGrades } from '../../ports/PrescreeningGradesPorts';

const JOB = '11111111-1111-4111-8111-111111111101';
const ME = '22222222-2222-4222-8222-222222222201';
const OLD = '22222222-2222-4222-8222-222222222202';
const OTHER = '22222222-2222-4222-8222-222222222203';
const SESSION = '33333333-3333-4333-8333-333333333301';

const grades = (): SessionGrades => ({ sessionId: SESSION, verdict: null, questions: [] });

function setup(over: { sessionsByWorker?: Record<string, string>; receiptWorkers?: string[]; canonical?: Record<string, string | null>; gradesOf?: jest.Mock } = {}) {
  const sessionsByWorker = over.sessionsByWorker ?? {};
  const receipts = {
    latestEngineSession: jest.fn(async (_job: string, ids: string[]) => ids.map((i) => sessionsByWorker[i]).find(Boolean) ?? null),
    engineReceiptWorkerIds: jest.fn().mockResolvedValue(over.receiptWorkers ?? []),
  };
  const gateway = { gradesOf: over.gradesOf ?? jest.fn().mockResolvedValue(grades()) };
  const resolve = jest.fn(async (id: string) => (over.canonical ?? {})[id] ?? id);
  return { receipts, gateway, resolve, useCase: new GetPrescreeningGradesForApplicationUseCase(receipts, gateway, resolve) };
}

describe('GetPrescreeningGradesForApplicationUseCase (spec 116, T307, D-23)', () => {
  it('acerto direto pelo worker da candidatura: SERVICE, zero chamadas ao resolvedor de merge', async () => {
    const t = setup({ sessionsByWorker: { [ME]: SESSION } });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'SERVICE', grades: grades() });
    expect(t.gateway.gradesOf).toHaveBeenCalledWith(SESSION);
    expect(t.resolve).not.toHaveBeenCalled();
    expect(t.receipts.engineReceiptWorkerIds).not.toHaveBeenCalled();
  });

  it('worker fundido: recibo no worker antigo resolve para o canônico e vira SERVICE (só os meus entram na busca)', async () => {
    const t = setup({ sessionsByWorker: { [OLD]: SESSION, [OTHER]: 'outra-sessao' }, receiptWorkers: [OLD, OTHER], canonical: { [OLD]: ME, [OTHER]: OTHER } });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'SERVICE', grades: grades() });
    expect(t.receipts.latestEngineSession).toHaveBeenLastCalledWith(JOB, [OLD]);
    expect(t.gateway.gradesOf).toHaveBeenCalledWith(SESSION);
  });

  it('sem recibo (nem direto, nem fundido) → NONE e 0 chamada ao serviço', async () => {
    const t = setup({ receiptWorkers: [OTHER], canonical: { [OTHER]: OTHER } });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'NONE' });
    expect(t.gateway.gradesOf).not.toHaveBeenCalled();
  });

  it('recibo existe e o serviço lança indisponível → UNAVAILABLE (nunca NONE)', async () => {
    const t = setup({ sessionsByWorker: { [ME]: SESSION }, gradesOf: jest.fn().mockRejectedValue(new PrescreeningServiceUnavailableError('rede')) });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'UNAVAILABLE' });
  });

  it('serviço responde 404 (adaptador o traduz em indisponível) → UNAVAILABLE', async () => {
    const t = setup({ sessionsByWorker: { [ME]: SESSION }, gradesOf: jest.fn().mockRejectedValue(new PrescreeningServiceUnavailableError('http_404')) });
    expect(await t.useCase.execute(JOB, ME)).toEqual({ source: 'UNAVAILABLE' });
  });

  it('falha de banco não é mascarada: propaga para a borda responder 500', async () => {
    const t = setup();
    t.receipts.latestEngineSession.mockRejectedValueOnce(new Error('db fora'));
    await expect(t.useCase.execute(JOB, ME)).rejects.toThrow('db fora');
  });
});
