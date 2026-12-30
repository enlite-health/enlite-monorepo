import type { ReguaInstanceRow } from '@modules/regua/application/ports';
import { createReguaVacancyClosedHandler } from '../ReguaVacancyClosedHandler';

const META = { eventId: 'evt-1' };
const payload = (over: Record<string, unknown> = {}) => ({ vacancyId: 'v-1', status: 'CLOSED', closedAt: '2026-12-17T10:00:00.000Z', ...over });
type Regua = ReguaInstanceRow['regua'];
const inst = (id: string, workerId: string, regua: Regua = 'R01_INVITE'): ReguaInstanceRow => ({ id, regua, workerId, jobPostingId: 'v-1', startedAt: new Date(), endedAt: null, endReason: null });

/** `open` = as R01 abertas; `others` = R03/R04 abertas da mesma vaga. */
function build(open = [inst('i-1', 'w-1'), inst('i-2', 'w-2')], others: ReguaInstanceRow[] = []) {
  const all = [...open, ...others];
  const repo = { findOpenInstancesByVacancy: jest.fn(async (regua: Regua) => all.filter((i) => i.regua === regua)) };
  const handle = { execute: jest.fn(async () => ({ applied: true })) };
  const next = { execute: jest.fn(async () => undefined) };
  return { repo, handle, next, handler: createReguaVacancyClosedHandler({ repo, handle, next }) };
}

describe('ReguaVacancyClosedHandler (vacancy.closed → C-E nas R01, STOPPED nas R03/R04 abertas da vaga)', () => {
  it('busca as R01 abertas da vaga e entrega VACANCY_CLOSED a cada uma', async () => {
    const t = build();
    await t.handler(payload(), META);
    expect(t.repo.findOpenInstancesByVacancy).toHaveBeenCalledWith('R01_INVITE', 'v-1');
    expect(t.handle.execute).toHaveBeenCalledTimes(2);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R01_INVITE', event: { type: 'VACANCY_CLOSED' }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R01_INVITE', event: { type: 'VACANCY_CLOSED' }, workerId: 'w-2', jobPostingId: 'v-1' });
  });

  it('a vaga fechou: as R03 (questionário) e R04 (encuadre) abertas dela recebem STOPPED; a R01 continua com VACANCY_CLOSED', async () => {
    const t = build([inst('i-1', 'w-1')], [inst('i-3', 'w-3', 'R03_PRESCREENING'), inst('i-4', 'w-4', 'R04_ENCUADRE')]);
    await t.handler(payload({ status: 'DE_BAJA' }), META);
    expect(t.repo.findOpenInstancesByVacancy).toHaveBeenCalledWith('R03_PRESCREENING', 'v-1');
    expect(t.repo.findOpenInstancesByVacancy).toHaveBeenCalledWith('R04_ENCUADRE', 'v-1');
    expect(t.handle.execute).toHaveBeenCalledTimes(3);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R01_INVITE', event: { type: 'VACANCY_CLOSED' }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R03_PRESCREENING', event: { type: 'STOPPED' }, workerId: 'w-3', jobPostingId: 'v-1' });
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R04_ENCUADRE', event: { type: 'STOPPED' }, workerId: 'w-4', jobPostingId: 'v-1' });
    expect(t.next.execute.mock.calls).toEqual([['w-3', 'v-1']]); // spec 137: só quem perdeu a R03 passa para o próximo questionário
  });

  it('a R02 (cadastro) não é da vaga: o fechamento não a procura', async () => {
    const t = build();
    await t.handler(payload(), META);
    expect(t.repo.findOpenInstancesByVacancy).not.toHaveBeenCalledWith('R02_PENDING_PROFILE', expect.anything());
  });

  it('vaga sem régua aberta: termina sem erro e sem chamar a régua', async () => {
    const t = build([]);
    await expect(t.handler(payload(), META)).resolves.toBeUndefined();
    expect(t.handle.execute).not.toHaveBeenCalled();
  });

  it('uma falha não deixa as outras réguas sem o aviso/parada: tenta todas e propaga o erro (evento retentado)', async () => {
    const t = build(undefined, [inst('i-3', 'w-3', 'R03_PRESCREENING')]);
    t.handle.execute.mockRejectedValueOnce(new Error('falha transitória'));
    await expect(t.handler(payload(), META)).rejects.toThrow('falha transitória');
    expect(t.handle.execute).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['sem vacancyId', { vacancyId: '' }],
    ['vacancyId não-string', { vacancyId: 7 }],
    ['status fora de CLOSED/DE_BAJA', { status: 'SEARCHING' }],
  ])('payload inválido (%s) lança e não toca a régua', async (_n, over) => {
    const t = build();
    await expect(t.handler(payload(over), META)).rejects.toThrow('vacancy.closed');
    expect(t.repo.findOpenInstancesByVacancy).not.toHaveBeenCalled();
    expect(t.handle.execute).not.toHaveBeenCalled();
  });
});
