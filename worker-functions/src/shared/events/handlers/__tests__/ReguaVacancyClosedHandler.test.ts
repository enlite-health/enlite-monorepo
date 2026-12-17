import type { ReguaInstanceRow } from '@modules/regua/application/ports';
import { createReguaVacancyClosedHandler } from '../ReguaVacancyClosedHandler';

const META = { eventId: 'evt-1' };
const payload = (over: Record<string, unknown> = {}) => ({ vacancyId: 'v-1', status: 'CLOSED', closedAt: '2026-12-17T10:00:00.000Z', ...over });
const inst = (id: string, workerId: string): ReguaInstanceRow => ({ id, regua: 'R01_INVITE' as const, workerId, jobPostingId: 'v-1', startedAt: new Date(), endedAt: null, endReason: null });

function build(open = [inst('i-1', 'w-1'), inst('i-2', 'w-2')]) {
  const repo = { findOpenInstancesByVacancy: jest.fn(async () => open) };
  const handle = { execute: jest.fn(async () => ({ applied: true })) };
  return { repo, handle, handler: createReguaVacancyClosedHandler({ repo, handle }) };
}

describe('ReguaVacancyClosedHandler (vacancy.closed → C-E em todas as R01 abertas da vaga)', () => {
  it('busca as R01 abertas da vaga e entrega VACANCY_CLOSED a cada uma', async () => {
    const t = build();
    await t.handler(payload(), META);
    expect(t.repo.findOpenInstancesByVacancy).toHaveBeenCalledWith('R01_INVITE', 'v-1');
    expect(t.handle.execute).toHaveBeenCalledTimes(2);
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R01_INVITE', event: { type: 'VACANCY_CLOSED' }, workerId: 'w-1', jobPostingId: 'v-1' });
    expect(t.handle.execute).toHaveBeenCalledWith({ regua: 'R01_INVITE', event: { type: 'VACANCY_CLOSED' }, workerId: 'w-2', jobPostingId: 'v-1' });
  });

  it('vaga sem R01 aberta: termina sem erro e sem chamar a régua', async () => {
    const t = build([]);
    await expect(t.handler(payload(), META)).resolves.toBeUndefined();
    expect(t.handle.execute).not.toHaveBeenCalled();
  });

  it('uma falha não deixa as outras R01 sem o C-E: tenta todas e propaga o erro (evento retentado)', async () => {
    const t = build();
    t.handle.execute.mockRejectedValueOnce(new Error('falha transitória'));
    await expect(t.handler(payload(), META)).rejects.toThrow('falha transitória');
    expect(t.handle.execute).toHaveBeenCalledTimes(2);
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
