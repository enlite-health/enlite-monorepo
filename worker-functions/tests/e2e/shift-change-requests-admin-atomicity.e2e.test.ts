/**
 * shift-change-requests-admin-atomicity.e2e.test.ts @integration (spec 133, phase 7, W5)
 *
 * The answer and its effect are one transaction. The use case is built here, with the real repositories and the real database, because the
 * change log has to fail on demand, after the absence was written. The control is the same assembly with the real change log.
 */
import { Pool } from 'pg';
import { ItineraryAbsenceUseCase } from '../../src/modules/case/application/ItineraryAbsenceUseCase';
import { inPatientTransaction } from '../../src/modules/case/application/patientTransaction';
import type { PresenceReader } from '../../src/modules/case/application/ports/PresenceReaderPort';
import { ShiftChangeReviewUseCase } from '../../src/modules/case/application/shiftChange/ShiftChangeReviewUseCase';
import { ItineraryChangeLogWriter } from '../../src/modules/case/infrastructure/ItineraryChangeLogWriter';
import { ItineraryShiftDirectory } from '../../src/modules/case/infrastructure/ItineraryShiftDirectory';
import { PgShiftChangeRequestRepository } from '../../src/modules/case/infrastructure/PgShiftChangeRequestRepository';
import { ServiceExitReasonReader } from '../../src/modules/case/infrastructure/ServiceExitReasonReader';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { limparGuarda } from './helpers/seedDailyReport092';
import { shiftScene, storeRequest, written } from './helpers/shiftChange133';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `scrat${Date.now()}`;
const FAILURE = 'change log is down';

let pool: Pool;
let seq = 0;
beforeAll(() => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool;
});
afterAll(async () => {
  await limparGuarda(pool, TAG).catch(() => undefined); // the suite setup truncates the rest
  await pool.end();
});

/** Fails only after the real row was accepted, so the failure is the last thing before the answer. */
class FailingChangeLog extends ItineraryChangeLogWriter {
  async insert(...args: Parameters<ItineraryChangeLogWriter['insert']>): Promise<{ id: string }> {
    await super.insert(...args);
    throw new Error(FAILURE);
  }
}

function build(changeLog: ItineraryChangeLogWriter): ShiftChangeReviewUseCase {
  const repository = new PgShiftChangeRequestRepository();
  const presence: PresenceReader = { statusOf: async () => { throw new Error('a future shift never asks attendance'); } };
  return new ShiftChangeReviewUseCase({
    requests: repository, accounts: repository, shifts: new ItineraryShiftDirectory(pool),
    absences: new ItineraryAbsenceUseCase(undefined, undefined, undefined, undefined, undefined, changeLog),
    reasonCatalog: new ServiceExitReasonReader(), changeLog, presence,
    names: { workerNames: async () => new Map() },
    countriesOf: async () => ['AR'],
    runInTransaction: inPatientTransaction,
  });
}

it.each(['titular', 'substitute'] as const)('%s: when the change log fails nothing stays, and the request can still be answered', async (as) => {
  const s = await shiftScene(pool, `${TAG}-${(seq += 1)}x`, as);
  const id = await storeRequest(pool, s);
  const input = { actorUid: 'e2e-coord', requestId: id, reasonCode: 'OTHER', substituteWorkerId: null };
  const before = await written(pool, s);
  expect(before.absences).toHaveLength(as === 'titular' ? 0 : 1);

  await expect(build(new FailingChangeLog()).release(input)).rejects.toThrow(FAILURE);
  expect(await written(pool, s)).toEqual(before);

  await expect(build(new ItineraryChangeLogWriter()).release(input)).resolves.toEqual({ id, status: 'RELEASED' });
  const after = await written(pool, s);
  expect(after.answers).toEqual([expect.objectContaining({ id, decision: 'RELEASED' })]);
  expect(after.absences).toEqual([expect.objectContaining({ substitute_worker_id: null, cancelled: false })]);
  expect(after.log).toHaveLength(1);
});
