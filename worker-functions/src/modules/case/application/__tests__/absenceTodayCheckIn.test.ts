/** Spec 133 C4: ausência para HOJE é recusada quando o attendance já tem a entrada do turno. */
import { ItineraryAbsenceUseCase } from '../ItineraryAbsenceUseCase';
import { CreateSubstitutionRequestUseCase } from '../CreateSubstitutionRequestUseCase';
import { PresenceUnavailableError, type PresenceStatus } from '../ports/PresenceReaderPort';
import { CheckInAlreadyRegisteredError } from '../todayCheckIn';
import { occurrenceIdOf } from '../../infrastructure/WorkerItineraryReader';

const NOW = new Date('2026-10-30T15:00:00Z'); // AR: 2026-10-30, sexta
const TODAY = '2026-10-30';
const FUTURE = '2026-11-06';
const TEAM = { serviceId: 's-1', country: 'AR', liveVacancyId: 'v', candidacies: [], assignments: [], marks: [], substitutions: [] };

/** Conta transações abertas: o attendance só pode ser chamado com zero. */
function world(answer: PresenceStatus | Error) {
  let open = 0;
  const openAtCall: number[] = [];
  const tx = async (fn: (c: never) => Promise<unknown>): Promise<never> => {
    open += 1;
    try {
      return (await fn({} as never)) as never;
    } finally {
      open -= 1;
    }
  };
  const presence = {
    statusOf: jest.fn(async (_id: string) => {
      openAtCall.push(open);
      if (answer instanceof Error) throw answer;
      return answer;
    }),
  };
  const insertAbsence = jest.fn(async (_c: unknown, i: { date: string }) => ({ id: 'ab-1', date: i.date }));
  const requests = { insert: jest.fn(async () => ({ id: 'req-1' })) };
  const reader = { readWith: jest.fn(async () => TEAM) };
  const reasons = { findActiveByCode: jest.fn(async () => ({ code: 'OTHER', label: 'x' })) };
  const log = { insert: jest.fn(async () => ({ id: 'log-1' })) };
  return { tx: tx as never, presence, openAtCall, insertAbsence, requests, reader, reasons, log };
}

const single = (w: ReturnType<typeof world>, date: string) =>
  new ItineraryAbsenceUseCase(
    w.reader,
    { insertAbsence: w.insertAbsence, findAbsence: jest.fn(), updateSubstitute: jest.fn(), cancelAbsence: jest.fn() },
    { findAllocation: jest.fn(async () => ({ id: 'al-1', status: 'ACTIVE' as const, validFrom: '2026-01-01', slotId: 'sex', workerId: 'w-out' })), findApplicationId: jest.fn() },
    w.tx,
    w.reasons,
    w.log,
    w.requests,
    w.presence,
  ).register({ patientId: 'p-1', serviceId: 's-1', allocationId: 'al-1', date, reasonCategory: 'OTHER', actorUid: 'u', now: NOW });

const request = (w: ReturnType<typeof world>, date: string) =>
  new CreateSubstitutionRequestUseCase(
    w.reader,
    { insertAbsence: w.insertAbsence },
    { findApplicationId: jest.fn() },
    w.tx,
    w.reasons,
    w.log,
    w.requests,
    {
      readForService: jest.fn(async () => ({
        slots: [{ slotId: 'sex', serviceId: 's-1', weekday: 5, startTime: '08:00', endTime: '12:00', validFrom: '2026-01-01', validTo: null }],
        assignments: [{ assignmentId: 'al-1', slotId: 'sex', workerId: 'w-out', validFrom: '2026-01-01', validTo: null, status: 'ACTIVE' as const }],
        absences: [],
      })),
    },
    undefined,
    w.presence,
  ).execute({
    patientId: 'p-1', serviceId: 's-1', type: 'ONE_DAY', outgoingWorkerId: 'w-out', from: date, to: date,
    reasonCategory: 'OTHER', shifts: [{ date, slotId: 'sex', substituteWorkerId: null }], actorUid: 'u', now: NOW,
  });

describe.each([
  ['ausência avulsa', single],
  ['pedido de substituição', request],
])('entrada já registrada hoje — %s', (_name, run) => {
  it.each<PresenceStatus>(['OPEN', 'CLOSED', 'CLOSED_DECLARED'])('hoje com presença %s → recusa e não grava nada', async (status) => {
    const w = world(status);
    await expect(run(w, TODAY)).rejects.toThrow(CheckInAlreadyRegisteredError);
    expect(w.presence.statusOf).toHaveBeenCalledWith(occurrenceIdOf('sex', TODAY, 'w-out'));
    expect(w.requests.insert).not.toHaveBeenCalled();
    expect(w.insertAbsence).not.toHaveBeenCalled();
  });

  it('hoje sem entrada → aceita sem aviso, e o attendance é chamado fora da transação', async () => {
    const w = world('NONE');
    expect(await run(w, TODAY)).not.toHaveProperty('presenceUnverified');
    expect(w.insertAbsence).toHaveBeenCalledTimes(1);
    expect(w.openAtCall).toEqual([0]);
  });

  it('data futura → não consulta o attendance', async () => {
    const w = world('OPEN');
    await run(w, FUTURE);
    expect(w.presence.statusOf).not.toHaveBeenCalled();
    expect(w.insertAbsence).toHaveBeenCalledTimes(1);
  });

  it('attendance fora → aceita e avisa na resposta', async () => {
    const w = world(new PresenceUnavailableError('timeout'));
    expect(await run(w, TODAY)).toMatchObject({ presenceUnverified: true });
    expect(w.insertAbsence).toHaveBeenCalledTimes(1);
  });
});
