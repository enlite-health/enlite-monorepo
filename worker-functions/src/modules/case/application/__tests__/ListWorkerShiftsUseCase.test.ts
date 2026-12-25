/**
 * ListWorkerShiftsUseCase (spec 126 F10): os turnos do prestador no dia, para o ajuste "sin fila" escolher em vez de digitar uuid.
 * País fora do escopo do ator = 403 (PresenceTimeScopeError) e o itinerário nem é lido; só turnos do país pedido; ordenados por início; caso = pseudônimo.
 */
import { ListWorkerShiftsUseCase } from '../ListWorkerShiftsUseCase';
import { PresenceTimeScopeError } from '../ports/PresenceTimePorts';

const WORKER = 'a1b2c3d4-0000-4000-8000-000000000002';
const shift = (over: Partial<{ occurrenceId: string; slotId: string; patientId: string; country: string; startTime: string; endTime: string }> = {}) => ({
  occurrenceId: 'o1', slotId: 's1', patientId: 'p1', country: 'AR', startTime: '08:00', endTime: '16:00', ...over,
});

function build(shifts: ReturnType<typeof shift>[], countries = ['AR'], cases = new Map([['p1', 1234], ['p2', 77]])) {
  const lister = { listForWorkerDay: jest.fn().mockResolvedValue(shifts) };
  const caseNumbers = jest.fn().mockResolvedValue(cases);
  const useCase = new ListWorkerShiftsUseCase(lister, { caseNumbers }, async () => countries);
  return { useCase, lister, caseNumbers };
}

describe('ListWorkerShiftsUseCase', () => {
  it('devolve ids, início/fim e nº do caso, ordenados por início; nada além disso', async () => {
    const { useCase, lister } = build([shift({ occurrenceId: 'o2', slotId: 's2', patientId: 'p2', startTime: '18:00', endTime: '22:00' }), shift()]);
    const out = await useCase.execute({ actorUid: 'u1', workerId: WORKER, date: '2026-11-25', country: 'AR' });
    expect(lister.listForWorkerDay).toHaveBeenCalledWith(WORKER, '2026-11-25');
    expect(out).toEqual([
      { occurrenceId: 'o1', slotId: 's1', start: '08:00', end: '16:00', caseNumber: 1234 },
      { occurrenceId: 'o2', slotId: 's2', start: '18:00', end: '22:00', caseNumber: 77 },
    ]);
  });

  it('país fora do escopo do ator → PresenceTimeScopeError e o itinerário não é lido', async () => {
    const { useCase, lister } = build([shift()], ['BR']);
    await expect(useCase.execute({ actorUid: 'u1', workerId: WORKER, date: '2026-11-25', country: 'AR' })).rejects.toBeInstanceOf(PresenceTimeScopeError);
    expect(lister.listForWorkerDay).not.toHaveBeenCalled();
  });

  it('só turnos de pacientes do país pedido; sem turno → [] sem consultar casos', async () => {
    const { useCase, caseNumbers } = build([shift({ country: 'BR' })], ['AR', 'BR']);
    expect(await useCase.execute({ actorUid: 'u1', workerId: WORKER, date: '2026-11-25', country: 'AR' })).toEqual([]);
    expect(caseNumbers).not.toHaveBeenCalled();
  });

  it('caso sem número → caseNumber null (o turno continua escolhível)', async () => {
    const { useCase } = build([shift({ patientId: 'p9' })]);
    const out = await useCase.execute({ actorUid: 'u1', workerId: WORKER, date: '2026-11-25', country: 'AR' });
    expect(out[0].caseNumber).toBeNull();
  });
});
