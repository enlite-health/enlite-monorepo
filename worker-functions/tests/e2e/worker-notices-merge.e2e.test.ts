/**
 * worker-notices-merge.e2e.test.ts @integration (spec 133, B3, W3)
 *
 * Account merge and undo over `worker_notices` (migration 629), with the real WorkerPhoneMergeService. The merge connects as the plain
 * owner, as production; the undo as a member of `app_runtime` that declares NO country by itself: the identity comes from the request.
 * The superuser of the cluster seeds and reads back. Synthetic data only.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { WorkerPhoneMergeService } from '../../src/infrastructure/services/WorkerPhoneMergeService';
import { discoverWorkerFkTables } from '../../src/infrastructure/services/WorkerPhoneMergeFkDiscovery';
import { withActorContext } from '../../src/shared/database/actorContext';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import type { DbSession } from '../../src/shared/database/requestDbSession';
import { loggingAls, type LogContext } from '../../src/shared/logging';
import { WorkerNoticeRepository } from '../../src/modules/worker/infrastructure/WorkerNoticeRepository';
import { createPlainOwnerDb, type PlainOwnerDb } from './helpers/plainOwnerDb';
import { somaDias } from './helpers/seedItinerarioB2';
import { openAbsence, shiftScene, type ShiftScene } from './helpers/shiftChange133';

jest.setTimeout(300_000);
const TAG = `wnm${Date.now()}`;
let db: PlainOwnerDb;
/** Same login as `db.runtime`, without the country in the connection. */
let runtime: Pool;
const serviceOn = (pool: Pool): WorkerPhoneMergeService => {
  const spy = jest.spyOn(DatabaseConnection.getInstance(), 'getPool').mockReturnValue(pool);
  try { return new WorkerPhoneMergeService(); } finally { spy.mockRestore(); }
};
let seq = 0;
let slots = 0;
const tag = () => `${TAG}-${(seq += 1)}x`;

/** What a request of the back office in Argentina leaves for the database layer. */
const inRequest = <T>(fn: () => Promise<T>): Promise<T> => {
  const dbSession: DbSession = { context: { kind: 'staff', uid: 'e2e-staff', country: 'AR' }, released: false };
  return loggingAls.run({ dbSession } as LogContext, fn);
};
interface Row { id: string; kind: string; service: string | null; request: string | null; read: boolean }
const noticesOf = async (workerId: string): Promise<Row[]> => (await db.admin.query<Row>(
  `SELECT id, kind, contracted_service_id AS service, shift_request_id AS request, read_at IS NOT NULL AS read
     FROM worker_notices WHERE worker_id = $1 ORDER BY created_at, id`, [workerId])).rows;
const states = (rows: Row[]) => Object.fromEntries(rows.map((n) => [n.id, n.read]));
const everything = async () => (await db.admin.query('SELECT * FROM worker_notices ORDER BY id')).rows;
const clear = (id: string) => db.admin.query('DELETE FROM worker_notices WHERE worker_id = $1', [id]);
const read = (id: string) => db.admin.query('UPDATE worker_notices SET read_at = now() WHERE worker_id = $1', [id]);

const newShift = () => shiftScene(db.admin, tag(), 'titular');
interface Shift { assignmentId: string; slotId: string; date: string }
interface Account { id: string; uid: string }
async function newAccount(): Promise<Account> {
  const uid = tag();
  const { rows } = await db.admin.query<{ id: string }>(
    `INSERT INTO workers (auth_uid, email, country, status, occupation) VALUES ($1, $2, 'AR', 'REGISTERED', 'AT') RETURNING id`, [uid, `${uid}@e2e.local`]);
  return { id: rows[0].id, uid };
}
/** An account with one shift of its own, and the notice of it. */
async function caregiver(): Promise<Account & { service: ShiftScene; shift: Shift }> {
  const [service, account] = [await newShift(), await newAccount()];
  return { ...account, service, shift: await allocate(service, account.id, await ago('0 seconds')) };
}
/** As production does, by the plain owner: `app_runtime` may not move the owner of `daily_reports`. */
async function merge(survivorId: string, absorbedId: string): Promise<number> {
  const outcome = await inRequest(async () => serviceOn(db.owner).executeSingleMerge({
    survivorId, absorbedId, phoneNormalized: 'synthetic', category: 'firebase', legalFieldExceptions: [],
    discoveredFks: await discoverWorkerFkTables(db.admin), audit: { source: 'manual' }, flow: 'PHONE_MERGE',
  }));
  return Number((outcome as unknown as { auditId: bigint }).auditId);
}
const undo = (auditId: number, pool = runtime) => inRequest(() => serviceOn(pool).undoMerge(auditId));

const ago = async (interval: string) => (await db.admin.query<{ t: string }>('SELECT (now() - $1::interval)::text AS t', [interval])).rows[0].t;
/** Puts `workerId` on a new shift of the service, each at its own day and hour: nobody can be in two places. `createdAt` is when the transaction started. */
async function allocate(s: ShiftScene, workerId: string, createdAt: string): Promise<Shift> {
  const n = (slots += 1);
  const [weekday, hour] = [2 + (n % 5), [0, 14, 20][n % 3]];
  const slot = (await db.admin.query<{ id: string }>(
    `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
     VALUES ($1, $2, make_time($3, 0, 0), 60, '[2026-01-01,)', 'e2e', 'e2e') RETURNING id`, [s.serviceId, weekday, hour])).rows[0].id;
  const assignmentId = (await db.admin.query<{ id: string }>(
    `INSERT INTO patient_itinerary_assignment (slot_id, worker_id, application_id, valid_from, status, created_by, updated_by, created_at)
     VALUES ($1, $2, $3, $4, 'ACTIVE', 'e2e', 'e2e', $5::timestamptz) RETURNING id`, [slot, workerId, await applicationOf(s, workerId), s.hoje, createdAt])).rows[0].id;
  return { assignmentId, slotId: slot, date: await somaDias(db.admin, s.date, weekday - 1) }; // `s.date` is a Monday
}
/** The merged account may be incomplete in these seeds; whether it may apply is not under test. */
async function applicationOf(s: ShiftScene, workerId: string): Promise<string> {
  const c = await db.admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL app.bypass_registered_guard = 'on'`);
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'QUICK_RESPONSE_TEAM', 'manual')
       ON CONFLICT (worker_id, job_posting_id) DO UPDATE SET source = 'manual' RETURNING id`, [workerId, s.vacancyId]);
    await c.query('COMMIT');
    return rows[0].id;
  } finally {
    c.release();
  }
}
/** `account` covers one date of the titular of this service; `drop` takes her out of it. */
async function cover(s: ShiftScene, account: string): Promise<{ drop: () => Promise<unknown> }> {
  const absenceId = await openAbsence(db.admin, await allocate(s, s.workerId, await ago('0 seconds')));
  const substitute = (worker: string | null, application: string | null) => db.admin.query(
    `UPDATE patient_itinerary_absence SET updated_by = 'e2e', substitute_worker_id = $2, substitute_application_id = $3 WHERE id = $1`, [absenceId, worker, application]);
  await substitute(account, await applicationOf(s, account));
  return { drop: () => substitute(null, null) };
}
/** A request older than the merge by far. */
async function ask(a: { id: string; shift: Shift }): Promise<string> {
  const id = randomUUID();
  await db.admin.query(
    `INSERT INTO patient_itinerary_worker_request (id, worker_id, slot_id, on_date, kind, device_submitted_at, received_at, app_version)
     VALUES ($1, $2, $3, $4, 'CANCEL', now() - interval '2 days', now() - interval '2 days', '1.2.3')`, [id, a.id, a.shift.slotId, a.shift.date]);
  return id;
}
const answer = (requestId: string) => db.admin.query(
  `UPDATE patient_itinerary_worker_request SET decision = 'DECLINED', decided_at = now(), decided_by = 'e2e' WHERE id = $1`, [requestId]);

beforeAll(async () => {
  db = await createPlainOwnerDb(`e2e133_merge_${Date.now()}`);
  const { connectionString } = (db.runtime as unknown as { options: { connectionString: string } }).options;
  runtime = new Pool({ connectionString, max: 4 });
});
afterAll(async () => {
  await runtime?.end();
  await db?.drop();
});

it('control: the service connects without superpowers and needs the identity of the request to read an assignment', async () => {
  const who = await runtime.query(`SELECT rolsuper OR rolbypassrls AS strong FROM pg_roles WHERE rolname = current_user`);
  expect(who.rows).toEqual([{ strong: false }]);
  await newShift();
  await expect(runtime.query('SELECT 1 FROM patient_itinerary_assignment')).rejects.toThrow(/rls_session_without_identity/);
  const seen = await inRequest(() => withActorContext(runtime, async (c) => (await c.query('SELECT 1 FROM patient_itinerary_assignment')).rowCount));
  expect(seen).toBeGreaterThan(0);
});

it.each(['runtime', 'owner'] as const)('undo as %s: the merge takes every notice with its read state, both tokens open the same list, and the undo returns what was read meanwhile', async (login) => {
  const [absorbed, survivor] = [await caregiver(), await caregiver()];
  await allocate(absorbed.service, absorbed.id, await ago('0 seconds'));
  const [a, b] = await noticesOf(absorbed.id);
  const [mine] = await noticesOf(survivor.id);
  await db.admin.query('UPDATE worker_notices SET read_at = now() WHERE id = $1', [a.id]);

  const auditId = await merge(survivor.id, absorbed.id);
  expect(await noticesOf(absorbed.id)).toEqual([]);
  expect(states(await noticesOf(survivor.id))).toEqual({ [a.id]: true, [b.id]: false, [mine.id]: false });
  const notices = new WorkerNoticeRepository();
  const listed = (uid: string) => inRequest(() => withActorContext(runtime, async (c) => {
    const account = await notices.accountOf(c, uid);
    return (await notices.list(c, account!.id)).map((n) => n.id).sort();
  }));
  expect(await listed(absorbed.uid)).toEqual([a.id, b.id, mine.id].sort());
  expect(await listed(survivor.uid)).toEqual(await listed(absorbed.uid));

  await db.admin.query('UPDATE worker_notices SET read_at = now() WHERE id = $1', [b.id]);
  await undo(auditId, login === 'owner' ? db.owner : runtime);
  expect(states(await noticesOf(absorbed.id))).toEqual({ [a.id]: true, [b.id]: true });
  expect(states(await noticesOf(survivor.id))).toEqual({ [mine.id]: false });
});

it('after the undo she keeps only what her own past proves: of X, Y, Z, W and Q only Y stays (Q is the declared limit)', async () => {
  const [absorbed, survivor] = [await caregiver(), await newAccount()];
  const x = absorbed.service;
  const [y, z, w, q] = [await newShift(), await newShift(), await newShift(), await newShift()];
  // Y and Q: she was the substitute before the merge. The notice of Y was read; the one of Q is already gone.
  const [coverY, coverQ] = [await cover(y, survivor.id), await cover(q, survivor.id)];
  await db.admin.query('DELETE FROM worker_notices WHERE worker_id = $1 AND contracted_service_id = $2', [survivor.id, q.serviceId]);
  await read(survivor.id);

  const auditId = await merge(survivor.id, absorbed.id);
  await openAbsence(db.admin, absorbed.shift); // X: the service of the other account, in the snapshot
  await coverY.drop();
  await allocate(z, survivor.id, await ago('0 seconds')); // linked only during the merge
  await allocate(w, survivor.id, await ago('10 minutes')); // the transaction started before the merge and wrote after it
  await coverQ.drop();
  const letter = new Map([[x.serviceId, 'X'], [y.serviceId, 'Y'], [z.serviceId, 'Z'], [w.serviceId, 'W'], [q.serviceId, 'Q']]);
  const services = async (id: string) => (await noticesOf(id)).map((n) => letter.get(n.service!)).sort();
  expect(await services(survivor.id)).toEqual(['Q', 'W', 'X', 'X', 'Y', 'Y', 'Z']);

  await undo(auditId);
  expect(await services(survivor.id)).toEqual(['Y', 'Y']);
  expect(await services(absorbed.id)).toEqual(['X']);
});

it('her own notices from before the merge stay, even of a service she already left', async () => {
  const [other, mine, covered] = [await caregiver(), await caregiver(), await newShift()];
  await (await cover(covered, mine.id)).drop();
  const before = await noticesOf(mine.id);
  expect(before.map((n) => n.service).sort()).toEqual([mine.service.serviceId, covered.serviceId].sort());
  await undo(await merge(mine.id, other.id));
  expect(await noticesOf(mine.id)).toEqual(before);
});

it('a change during the merge in a shift of hers older than the notices table still reaches her after the undo', async () => {
  const [other, mine, service] = [await caregiver(), await newAccount(), await newShift()];
  const shift = await allocate(service, mine.id, await ago('2 days'));
  await clear(mine.id);
  const auditId = await merge(mine.id, other.id);
  await openAbsence(db.admin, shift);
  await undo(auditId);
  expect((await noticesOf(mine.id)).map((n) => n.service)).toEqual([service.serviceId]);
});

it('an answer given during the merge to a request of the other account is not hers after the undo; an answer to her own is', async () => {
  const [theirs, mine] = [await caregiver(), await caregiver()];
  const [theirRequest, myRequest] = [await ask(theirs), await ask(mine)];
  const auditId = await merge(mine.id, theirs.id);
  await answer(theirRequest);
  await answer(myRequest);
  const answered = async (id: string) => (await noticesOf(id)).filter((n) => n.kind === 'SHIFT_REQUEST_ANSWERED').map((n) => n.request).sort();
  expect(await answered(mine.id)).toEqual([theirRequest, myRequest].sort());
  await undo(auditId);
  expect(await answered(mine.id)).toEqual([myRequest]);
});

it('a notice discarded during the merge does not come back', async () => {
  const [other, mine] = [await caregiver(), await caregiver()];
  const [kept] = await noticesOf(mine.id);
  const auditId = await merge(mine.id, other.id);
  await db.admin.query('DELETE FROM worker_notices WHERE worker_id = $1 AND id <> $2', [mine.id, kept.id]);
  await undo(auditId);
  expect(await noticesOf(other.id)).toEqual([]);
  expect((await noticesOf(mine.id)).map((n) => n.id)).toEqual([kept.id]);
});

it('with no identity the undo fails as a whole: the error comes out, nothing is stamped and no notice moves', async () => {
  const [other, mine] = [await caregiver(), await caregiver()];
  const auditId = await merge(mine.id, other.id);
  await openAbsence(db.admin, other.shift);
  const before = await everything();
  await expect(serviceOn(runtime).undoMerge(auditId)).rejects.toThrow(/rls_session_without_identity/);
  const { rows } = await db.admin.query('SELECT undone_at FROM worker_merge_snapshots WHERE merge_audit_id = $1', [auditId]);
  expect(rows).toEqual([{ undone_at: null }]);
  expect(await everything()).toEqual(before);
  await undo(auditId);
  expect(await noticesOf(other.id)).toHaveLength(1);
});

it('if the cleanup itself fails, the undo goes back too, instead of leaving notices about the patient of the other account', async () => {
  const [other, mine] = [await caregiver(), await caregiver()];
  const auditId = await merge(mine.id, other.id);
  await openAbsence(db.admin, other.shift);
  const before = await everything();
  await db.admin.query(`CREATE FUNCTION e2e_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'e2e_refuse'; END $$`);
  await db.admin.query('CREATE TRIGGER e2e_refuse BEFORE DELETE ON worker_notices FOR EACH ROW EXECUTE FUNCTION e2e_refuse()');
  try {
    await expect(undo(auditId)).rejects.toThrow('e2e_refuse');
  } finally {
    await db.admin.query('DROP FUNCTION e2e_refuse() CASCADE');
  }
  expect(await everything()).toEqual(before);
  expect((await db.admin.query('SELECT undone_at FROM worker_merge_snapshots WHERE merge_audit_id = $1', [auditId])).rows).toEqual([{ undone_at: null }]);
});
