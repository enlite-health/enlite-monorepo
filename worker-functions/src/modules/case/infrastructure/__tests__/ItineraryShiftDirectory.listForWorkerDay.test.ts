/**
 * ItineraryShiftDirectory.listForWorkerDay (spec 126 F10): os turnos do prestador num dia, com o `occurrenceId` derivado SÓ no backend (`occurrenceIdOf`).
 * O literal abaixo é uv5 de "slot|data|worker" no namespace do itinerário, calculado FORA do código: se a derivação mudar (args trocados, outro namespace,
 * devolver o slotId), o ajuste "sin fila" passaria a gravar um id que o attendance não reconhece — este teste morre.
 */
import type { Pool } from 'pg';
import { ItineraryShiftDirectory } from '../ItineraryShiftDirectory';
import { readOccurrenceInputsByPatient } from '../occurrenceInputs';

jest.mock('@shared/database/actorContext', () => ({ withActorContext: (_pool: unknown, fn: (c: unknown) => unknown) => fn(clientDouble) }));
jest.mock('../occurrenceInputs', () => ({ readOccurrenceInputsByPatient: jest.fn() }));

const WORKER = 'a1b2c3d4-0000-4000-8000-000000000002';
const SLOT = 'a1b2c3d4-0000-4000-8000-000000000003';
const PATIENT = 'a1b2c3d4-0000-4000-8000-000000000004';
const DATE = '2026-11-25'; // quarta (weekday 3)
const EXPECTED_OCCURRENCE_ID = '68becf69-f574-5ae6-b385-f86a25ddf725';

const clientDouble = {
  query: jest.fn().mockImplementation(async (sql: string) =>
    sql.includes('FROM workers')
      ? { rows: [{ id: WORKER, is_test: false }] }
      : { rows: [{ id: PATIENT, country: 'AR', is_test: false }] }),
};

const inputs = {
  slots: [{ slotId: SLOT, serviceId: 'svc', weekday: 3, startTime: '08:00', endTime: '16:00', validFrom: '2026-01-01', validTo: null }],
  assignments: [{ assignmentId: 'as1', slotId: SLOT, workerId: WORKER, validFrom: '2026-01-01', validTo: null, status: 'ACTIVE' }],
  absences: [],
};

describe('ItineraryShiftDirectory.listForWorkerDay', () => {
  beforeEach(() => (readOccurrenceInputsByPatient as jest.Mock).mockResolvedValue(new Map([[PATIENT, inputs]])));

  it('devolve o turno do dia com occurrenceId = uuid v5 de slot|data|worker (literal fixo), horário e país', async () => {
    const out = await new ItineraryShiftDirectory({} as Pool).listForWorkerDay(WORKER, DATE);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ occurrenceId: EXPECTED_OCCURRENCE_ID, slotId: SLOT, onDate: DATE, workerId: WORKER, patientId: PATIENT, country: 'AR', startTime: '08:00', endTime: '16:00' });
    expect(out[0].occurrenceId).not.toBe(SLOT);
    expect(readOccurrenceInputsByPatient).toHaveBeenCalledWith(clientDouble, expect.objectContaining({ params: [WORKER, DATE, DATE] }));
  });

  it('dia sem faixa vigente (outro dia da semana) → []', async () => {
    expect(await new ItineraryShiftDirectory({} as Pool).listForWorkerDay(WORKER, '2026-11-26')).toEqual([]);
  });
});

describe('ItineraryShiftDirectory.resolveWith (spec 133 B2)', () => {
  const TITULAR = 'a1b2c3d4-0000-4000-8000-000000000005';
  const callerClient = { query: jest.fn(clientDouble.query.getMockImplementation()) };
  const window = { from: DATE, to: DATE };
  const candidates = [{ occurrenceId: EXPECTED_OCCURRENCE_ID, workerId: WORKER }];
  const resolveWith = () => new ItineraryShiftDirectory({} as Pool).resolveWith(callerClient as never, candidates, window);

  beforeEach(() => {
    jest.clearAllMocks();
    (readOccurrenceInputsByPatient as jest.Mock).mockResolvedValue(new Map([[PATIENT, inputs]]));
  });

  it('titular: reads only on the received client and says which assignment holds the shift', async () => {
    const out = await resolveWith();
    expect([...out.keys()]).toEqual([EXPECTED_OCCURRENCE_ID]);
    expect(out.get(EXPECTED_OCCURRENCE_ID)).toMatchObject({ assignmentId: 'as1', absenceId: null, isSubstitute: false });
    expect(readOccurrenceInputsByPatient).toHaveBeenCalledWith(callerClient, expect.anything());
    expect(callerClient.query).toHaveBeenCalledTimes(2);
    expect(clientDouble.query).not.toHaveBeenCalled();
  });

  it('substitute of the day: same shift, with the open absence she covers', async () => {
    const covered = {
      ...inputs,
      assignments: [{ ...inputs.assignments[0], workerId: TITULAR }],
      absences: [{ absenceId: 'ab1', assignmentId: 'as1', onDate: DATE, substituteWorkerId: WORKER, requestId: null }],
    };
    (readOccurrenceInputsByPatient as jest.Mock).mockResolvedValue(new Map([[PATIENT, covered]]));
    expect((await resolveWith()).get(EXPECTED_OCCURRENCE_ID)).toMatchObject({ assignmentId: 'as1', absenceId: 'ab1', isSubstitute: true });
  });

  it('shift of another worker is not resolved', async () => {
    const other = { ...inputs, assignments: [{ ...inputs.assignments[0], workerId: TITULAR }] };
    (readOccurrenceInputsByPatient as jest.Mock).mockResolvedValue(new Map([[PATIENT, other]]));
    expect((await resolveWith()).size).toBe(0);
  });
});
