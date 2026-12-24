/**
 * worker-notices-isolation.e2e.test.ts @integration (spec 133, B3, W1)
 *
 * The notices of a caregiver (migration 629) against the full schema, in a database whose owner is a plain login, as in production:
 * who sees what with a forgotten filter, what creates a notice, and what is discarded. Synthetic data only.
 */
import type { Pool, PoolClient } from 'pg';
import { createPlainOwnerDb, type PlainOwnerDb } from './helpers/plainOwnerDb';
import { novoSelecionado, somaDias } from './helpers/seedItinerarioB2';
import { seedRequestForAssignment } from './helpers/seedSubstitutionRequest';
import { openAbsence, shiftScene, storeRequest, type ShiftScene } from './helpers/shiftChange133';

jest.setTimeout(300_000);
const TAG = `wni${Date.now()}`;
let db: PlainOwnerDb;
let seq = 0;
const tag = () => `${TAG}-${(seq += 1)}x`;

interface Notice { kind: string; weekday: number | null; on_date: string | null; shift_request_id: string | null; read: boolean }
/** What the database holds for her, whatever the policies say. */
async function noticesOf(workerId: string): Promise<Notice[]> {
  return (await db.admin.query<Notice>(
    `SELECT kind, weekday, to_char(on_date, 'YYYY-MM-DD') AS on_date, shift_request_id, read_at IS NOT NULL AS read
       FROM worker_notices WHERE worker_id = $1 ORDER BY created_at, id`, [workerId])).rows;
}
const clear = (...ids: string[]) => db.admin.query(`DELETE FROM worker_notices WHERE worker_id = ANY($1)`, [ids]);
const readAll = (id: string) => db.admin.query(`UPDATE worker_notices SET read_at = now() WHERE worker_id = $1`, [id]);

/** A shift whose own creation notice is already out of the way. */
async function scene(as: ShiftScene['as'] = 'titular'): Promise<ShiftScene> {
  const s = await shiftScene(db.admin, tag(), as);
  await clear(s.herId, s.workerId);
  return s;
}
const cover = (s: ShiftScene) => novoSelecionado(db.admin, s, tag());

async function tx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>, end: 'COMMIT' | 'ROLLBACK' = 'COMMIT'): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query(end);
    return out;
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}
const asHer = <T>(pool: Pool, id: string, fn: (c: PoolClient) => Promise<T>, end?: 'COMMIT' | 'ROLLBACK') =>
  tx(pool, async (c) => {
    await c.query(`SELECT set_config('app.notice_worker_id', $1, true)`, [id]);
    return fn(c);
  }, end);
const code = (p: Promise<unknown>) => p.then(() => 'NO ERROR', (e: { code?: string }) => e.code);

const SUBSTITUTE = `UPDATE patient_itinerary_absence SET updated_by = 'e2e', substitute_worker_id = $2,
  substitute_application_id = (SELECT id FROM worker_job_applications WHERE worker_id = $2) WHERE id = $1`;
const CANCEL = `UPDATE patient_itinerary_absence SET cancelled_at = now(), cancelled_by = 'e2e', updated_by = 'e2e' WHERE id = $1`;
const ANSWER = `UPDATE patient_itinerary_worker_request SET decision = $2, decided_at = now(), decided_by = 'e2e', absence_id = $3 WHERE id = $1`;

async function insertAbsence(c: PoolClient, assignmentId: string, date: string, substituteId: string | null = null): Promise<string> {
  const requestId = await seedRequestForAssignment(c, assignmentId);
  return (await c.query<{ id: string }>(
    `INSERT INTO patient_itinerary_absence (assignment_id, on_date, created_by, updated_by, request_id, substitute_worker_id, substitute_application_id)
     VALUES ($1, $2, 'e2e', 'e2e', $3, $4, (SELECT id FROM worker_job_applications WHERE worker_id = $4)) RETURNING id`,
    [assignmentId, date, requestId, substituteId])).rows[0].id;
}
/** Another shift of the same caregiver, same service and same weekday. */
async function secondShift(s: ShiftScene): Promise<string> {
  const slotId = (await db.admin.query<{ id: string }>(
    `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
     VALUES ($1, 1, '16:00', 120, '[2026-01-01,)', 'e2e', 'e2e') RETURNING id`, [s.serviceId])).rows[0].id;
  const id = (await db.admin.query<{ id: string }>(
    `INSERT INTO patient_itinerary_assignment (slot_id, worker_id, application_id, valid_from, status, created_by, updated_by)
     SELECT $1, worker_id, application_id, valid_from, status, created_by, updated_by FROM patient_itinerary_assignment WHERE id = $2 RETURNING id`,
    [slotId, s.assignmentId])).rows[0].id;
  await clear(s.herId);
  return id;
}

beforeAll(async () => { db = await createPlainOwnerDb(`e2e133_isolation_${Date.now()}`); });
afterAll(async () => { await db?.drop(); });

describe('who sees what', () => {
  it('control: neither login ignores row security, and the owner owns the table', async () => {
    for (const pool of [db.owner, db.runtime]) {
      const { rows } = await pool.query(`SELECT rolsuper OR rolbypassrls AS strong, row_security_active('worker_notices') AS rls FROM pg_roles WHERE rolname = current_user`);
      expect(rows).toEqual([{ strong: false, rls: true }]);
    }
    const { rows } = await db.admin.query(`SELECT pg_get_userbyid(relowner) AS owner, relforcerowsecurity AS force FROM pg_class WHERE oid = 'worker_notices'::regclass`);
    expect(rows).toEqual([{ owner: 'enlite_app', force: true }]);
  });

  it.each(['owner', 'runtime'] as const)('%s: with no WHERE, two caregivers see and touch only their own; with no identity, nothing', async (login) => {
    const [a, b] = [await shiftScene(db.admin, tag(), 'titular'), await shiftScene(db.admin, tag(), 'titular')];
    expect([(await noticesOf(a.herId)).length, (await noticesOf(b.herId)).length]).toEqual([1, 1]);
    const pool = db[login];
    expect((await pool.query('SELECT 1 FROM worker_notices')).rowCount).toBe(0);
    expect((await pool.query('UPDATE worker_notices SET read_at = now()')).rowCount).toBe(0);
    expect((await pool.query('DELETE FROM worker_notices')).rowCount).toBe(0);
    for (const [mine, other] of [[a.herId, b.herId], [b.herId, a.herId]]) {
      const seen = await asHer(pool, mine, async (c) => (await c.query<{ worker_id: string }>('SELECT worker_id FROM worker_notices')).rows);
      expect(seen).toEqual([{ worker_id: mine }]);
      const marked = await asHer(pool, mine, async (c) => (await c.query('UPDATE worker_notices SET read_at = now() WHERE worker_id = $1', [other])).rowCount);
      expect(marked).toBe(0);
      expect(await code(asHer(pool, mine, (c) => c.query('UPDATE worker_notices SET worker_id = $1', [other])))).toBe('42501');
      expect(await asHer(pool, mine, async (c) => (await c.query('DELETE FROM worker_notices')).rowCount)).toBe(0);
    }
    expect([(await noticesOf(a.herId))[0].read, (await noticesOf(b.herId))[0].read]).toEqual([false, false]);
  });

  it('SABOTAGE in a rolled back transaction: without FORCE the owner sees every notice', async () => {
    await shiftScene(db.admin, tag(), 'titular');
    const seen = await tx(db.owner, async (c) => {
      await c.query('ALTER TABLE worker_notices NO FORCE ROW LEVEL SECURITY');
      return (await c.query('SELECT 1 FROM worker_notices')).rowCount;
    }, 'ROLLBACK');
    expect(seen).toBeGreaterThan(0);
  });

  it('app_runtime cannot create a notice nor rewrite its subject', async () => {
    const s = await scene();
    expect(await code(asHer(db.runtime, s.herId, (c) => c.query(
      `INSERT INTO worker_notices (worker_id, addressed_to, kind, contracted_service_id, weekday) VALUES ($1, $1, 'SHIFT_CHANGED', $2, 1)`, [s.herId, s.serviceId])))).toBe('42501');
    expect(await code(asHer(db.runtime, s.herId, (c) => c.query(`UPDATE worker_notices SET addressed_to = $1`, [s.herId])))).toBe('42501');
    expect(await code(db.runtime.query(`SELECT fn_worker_notice_shift($1, $2, 1::smallint, NULL)`, [s.herId, s.serviceId]))).toBe('42501');
  });

  it('the BI role reads nothing of it, not even after its grants are recomputed', async () => {
    await db.admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'enlite_mcp_ro') THEN CREATE ROLE enlite_mcp_ro NOLOGIN; END IF; END $$`);
    await db.admin.query('SELECT iam.mcp_ro_reconcile_grants()');
    const can = async (table: string) => (await db.admin.query(`SELECT has_any_column_privilege('enlite_mcp_ro', $1, 'SELECT') AS can`, [table])).rows[0].can;
    expect([await can('patient_itinerary_worker_request'), await can('worker_notices')]).toEqual([true, false]);
  });

  it('the identity declared by the producer does not outlive it', async () => {
    const s = await scene();
    const left = await tx(db.owner, async (c) => {
      await c.query(`UPDATE patient_itinerary_assignment SET status = 'ENDED', valid_to = $2 WHERE id = $1`, [s.assignmentId, s.hoje]);
      return (await c.query(`SELECT COALESCE(current_setting('app.notice_worker_id', true), '') AS v`)).rows[0].v;
    });
    expect(left).toBe('');
    expect(await noticesOf(s.herId)).toHaveLength(1);
  });

  it('COPY into the table as the owner is refused: the copies of the database must skip it (D1)', async () => {
    expect(await code(db.owner.query('COPY worker_notices FROM STDIN'))).toBe('0A000');
  });
});

describe('shift changes', () => {
  it('allocate, end and allocate again on the same weekday is one notice; after it is read, a change is a new one', async () => {
    const s = await shiftScene(db.admin, tag(), 'titular');
    await db.admin.query(`UPDATE worker_notices SET occurred_at = now() - interval '1 day' WHERE worker_id = $1`, [s.herId]);
    await db.owner.query(`UPDATE patient_itinerary_assignment SET status = 'ENDED', valid_to = $2 WHERE id = $1`, [s.assignmentId, s.hoje]);
    await db.owner.query(
      `INSERT INTO patient_itinerary_assignment (slot_id, worker_id, application_id, valid_from, status, created_by, updated_by)
       SELECT slot_id, worker_id, application_id, $2::date + 1, 'ACTIVE', 'e2e', 'e2e' FROM patient_itinerary_assignment WHERE id = $1`, [s.assignmentId, s.hoje]);
    const one = { kind: 'SHIFT_CHANGED', weekday: 1, on_date: null, shift_request_id: null, read: false };
    expect(await noticesOf(s.herId)).toEqual([one]);
    const moved = await db.admin.query(`SELECT occurred_at > now() - interval '1 minute' AS moved FROM worker_notices WHERE worker_id = $1`, [s.herId]);
    expect(moved.rows).toEqual([{ moved: true }]); // what the app has on screen is no longer the current version
    await readAll(s.herId);
    await db.owner.query(`UPDATE patient_itinerary_assignment SET status = 'CANCELLED' WHERE slot_id = $1 AND status = 'ACTIVE'`, [s.slotId]);
    expect(await noticesOf(s.herId)).toEqual([{ ...one, read: true }, one]);
  });

  it('an absence tells the titular and the substitute; swapping or removing the substitute tells who left, and who left still sees it', async () => {
    const s = await scene();
    const [s1, s2] = [await cover(s), await cover(s)];
    const byDate = { kind: 'SHIFT_CHANGED', weekday: null, on_date: s.date, shift_request_id: null, read: false };
    const absenceId = await openAbsence(db.owner, s, s1);
    expect([await noticesOf(s.herId), await noticesOf(s1), await noticesOf(s2)]).toEqual([[byDate], [byDate], []]);
    await readAll(s1);
    await db.owner.query(SUBSTITUTE, [absenceId, s2]);
    expect(await noticesOf(s1)).toEqual([{ ...byDate, read: true }, byDate]);
    await readAll(s2);
    await db.owner.query(SUBSTITUTE, [absenceId, null]);
    expect(await noticesOf(s2)).toEqual([{ ...byDate, read: true }, byDate]);
    await readAll(s.herId);
    await db.owner.query(CANCEL, [absenceId]);
    expect(await noticesOf(s.herId)).toEqual([{ ...byDate, read: true }, byDate]);
  });

  it('a date that already passed creates no notice, not even when its absence is cancelled (declared limit)', async () => {
    const s = await scene();
    const absenceId = await openAbsence(db.owner, { ...s, date: s.onDate });
    await db.owner.query(CANCEL, [absenceId]);
    expect(await noticesOf(s.herId)).toEqual([]);
  });

  it('created_at is the time of the write, not of the start of the transaction', async () => {
    const s = await scene();
    await tx(db.owner, async (c) => {
      await c.query('SELECT pg_sleep(0.3)');
      await insertAbsence(c, s.assignmentId, s.date);
    });
    const { rows } = await db.admin.query(`SELECT created_at - occurred_at > interval '250 ms' AS later FROM worker_notices WHERE worker_id = $1`, [s.herId]);
    expect(rows).toEqual([{ later: true }]);
  });

  it('an update of the allocation that changes no value gives no notice', async () => {
    const s = await scene();
    const same = await db.owner.query(`UPDATE patient_itinerary_assignment SET status = status, valid_from = valid_from, valid_to = valid_to WHERE id = $1`, [s.assignmentId]);
    expect([same.rowCount, await noticesOf(s.herId)]).toEqual([1, []]);
  });

  it('two transactions at once on the same subject leave one notice, unread for who had only the first on screen', async () => {
    const s = await scene();
    const second = await secondShift(s);
    const [c1, c2] = [await db.owner.connect(), await db.owner.connect()];
    try {
      const end = `UPDATE patient_itinerary_assignment SET status = 'ENDED', valid_to = $2 WHERE id = $1`;
      await c1.query('BEGIN');
      await new Promise((r) => setTimeout(r, 5)); // occurred_at has milliseconds: two BEGINs in the same one would be the same version
      await c2.query('BEGIN');
      await c1.query(end, [s.assignmentId, s.hoje]);
      const waiting = c2.query(end, [second, s.hoje]); // same service, same weekday: waits for the unique index
      await new Promise((r) => setTimeout(r, 300));
      await c1.query('COMMIT');
      await waiting;
      const onScreen = await db.admin.query(`SELECT id, occurred_at FROM worker_notices WHERE worker_id = $1`, [s.herId]);
      expect(onScreen.rows).toHaveLength(1);
      await c2.query('COMMIT');
      const marked = await db.admin.query(`UPDATE worker_notices SET read_at = now() WHERE id = $1 AND occurred_at = $2`, [onScreen.rows[0].id, onScreen.rows[0].occurred_at]);
      expect(marked.rowCount).toBe(0);
    } finally {
      c1.release(); c2.release();
    }
    expect((await noticesOf(s.herId)).map((n) => n.read)).toEqual([false]);
  });

  it('a notice that a merge took to another account neither moves nor blocks a change of the account it was written for', async () => {
    const [s, other] = [await shiftScene(db.admin, tag(), 'titular'), await scene()];
    await db.admin.query(`UPDATE worker_notices SET worker_id = $2, occurred_at = now() - interval '1 day' WHERE worker_id = $1`, [s.herId, other.herId]);
    await db.owner.query(`UPDATE patient_itinerary_assignment SET status = 'ENDED', valid_to = $2 WHERE id = $1`, [s.assignmentId, s.hoje]);
    const { rows } = await db.admin.query(`SELECT occurred_at < now() - interval '1 hour' AS untouched FROM worker_notices WHERE addressed_to = $1`, [s.herId]);
    expect(rows).toEqual([{ untouched: true }]);
  });

  it('deleting the contracted service takes its notices along', async () => {
    const s = await scene();
    await openAbsence(db.owner, s);
    expect(await noticesOf(s.herId)).toHaveLength(1);
    await db.admin.query(`DELETE FROM patient_itinerary_assignment WHERE id = $1`, [s.assignmentId]);
    await db.admin.query(`DELETE FROM job_postings WHERE contracted_service_id = $1`, [s.serviceId]).catch(() => undefined);
    await db.owner.query(`DELETE FROM worker_job_applications WHERE worker_id = $1`, [s.herId]);
    await db.owner.query(`DELETE FROM patients WHERE id = $1`, [s.patientId]);
    expect(await noticesOf(s.herId)).toEqual([]);
  });
});

describe('answer to a shift change request: one notice per fact', () => {
  const answerOf = (id: string) => ({ kind: 'SHIFT_REQUEST_ANSWERED', weekday: null, on_date: null, shift_request_id: id, read: false });
  const changedOn = (date: string) => ({ kind: 'SHIFT_CHANGED', weekday: null, on_date: date, shift_request_id: null, read: false });
  /** What `release` writes, in its order: the absence first, then the answer that points at it. */
  const release = (s: ShiftScene, requestId: string, substituteId: string | null = null) => tx(db.owner, async (c) => {
    const absenceId = await insertAbsence(c, s.assignmentId, s.date, substituteId);
    await c.query(ANSWER, [requestId, 'RELEASED', absenceId]);
    return absenceId;
  });

  it('declined: only the answer', async () => {
    const s = await scene();
    const id = await storeRequest(db.owner, s);
    await db.owner.query(ANSWER, [id, 'DECLINED', null]);
    expect(await noticesOf(s.herId)).toEqual([answerOf(id)]);
  });

  it('released: only the answer for her, and the shift change for who enters', async () => {
    const s = await scene();
    const [id, substitute] = [await storeRequest(db.owner, s), await cover(s)];
    await release(s, id, substitute);
    expect([await noticesOf(s.herId), await noticesOf(substitute)]).toEqual([[answerOf(id)], [changedOn(s.date)]]);
  });

  it('released when the substitute is the one who asked: only the answer for her, nothing for the titular, and the new one is told', async () => {
    const s = await scene('substitute');
    const [id, next] = [await storeRequest(db.owner, s), await cover(s)];
    await tx(db.owner, async (c) => {
      await c.query(SUBSTITUTE, [s.absenceId, next]);
      await c.query(ANSWER, [id, 'RELEASED', s.absenceId]);
    });
    expect([await noticesOf(s.herId), await noticesOf(s.workerId), await noticesOf(next)]).toEqual([[answerOf(id)], [], [changedOn(s.date)]]);
  });

  it.each(['before', 'inside', 'after'] as const)('another absence of hers on the same date, %s the answer, still gives notice', async (when) => {
    const s = await scene();
    const [other, id] = [await secondShift(s), await storeRequest(db.owner, s)];
    if (when === 'before') await openAbsence(db.owner, { assignmentId: other, date: s.date });
    await tx(db.owner, async (c) => {
      const absenceId = await insertAbsence(c, s.assignmentId, s.date);
      if (when === 'inside') await insertAbsence(c, other, s.date);
      await c.query(ANSWER, [id, 'RELEASED', absenceId]);
    });
    if (when === 'after') await openAbsence(db.owner, { assignmentId: other, date: s.date });
    expect(await noticesOf(s.herId)).toHaveLength(2);
    expect(await noticesOf(s.herId)).toEqual(expect.arrayContaining([answerOf(id), changedOn(s.date)]));
  });

  it('cancelling later the absence that released her is another fact: she is back on the shift and is told', async () => {
    const s = await scene();
    const id = await storeRequest(db.owner, s);
    await db.owner.query(CANCEL, [await release(s, id)]);
    expect(await noticesOf(s.herId)).toEqual([answerOf(id), changedOn(s.date)]);
  });

  it('a substitute released by her request, put back and removed again is told of the second removal', async () => {
    const s = await scene('substitute');
    const id = await storeRequest(db.owner, s);
    await tx(db.owner, async (c) => {
      await c.query(SUBSTITUTE, [s.absenceId, null]);
      await c.query(ANSWER, [id, 'RELEASED', s.absenceId]);
    });
    await db.owner.query(SUBSTITUTE, [s.absenceId, s.herId]);
    await readAll(s.herId);
    await db.owner.query(SUBSTITUTE, [s.absenceId, null]);
    expect((await noticesOf(s.herId)).filter((n) => !n.read)).toEqual([changedOn(s.date)]);
  });

  it('if the notice of the absence fails at COMMIT, neither the absence nor the answer stays', async () => {
    const s = await scene();
    const [id, substitute] = [await storeRequest(db.owner, s), await cover(s)];
    await db.admin.query(`ALTER TABLE worker_notices ADD CONSTRAINT e2e_refuse CHECK (worker_id <> '${substitute}')`);
    try {
      expect(await code(release(s, id, substitute))).toBe('23514');
    } finally {
      await db.admin.query('ALTER TABLE worker_notices DROP CONSTRAINT e2e_refuse');
    }
    const { rows } = await db.admin.query(
      `SELECT (SELECT decision FROM patient_itinerary_worker_request WHERE id = $1) AS decision, (SELECT count(*)::int FROM patient_itinerary_absence WHERE assignment_id = $2) AS absences`,
      [id, s.assignmentId]);
    expect(rows).toEqual([{ decision: null, absences: 0 }]);
    expect(await noticesOf(s.herId)).toEqual([]);
  });
});

describe('documents and retention', () => {
  const document = (id: string, date: string) => db.owner.query<{ created: boolean }>(`SELECT fn_worker_notice_document($1, 'criminal_record', $2) AS created`, [id, date]);

  it('one notice per document and expiry date, even after it is read', async () => {
    const s = await scene();
    const [d1, d2] = [await somaDias(db.admin, s.hoje, 10), await somaDias(db.admin, s.hoje, 400)];
    const created = [];
    for (const d of [d1, d1, d2]) {
      created.push((await document(s.herId, d)).rows[0].created);
      await readAll(s.herId);
    }
    expect(created).toEqual([true, false, true]);
  });

  it.each(['owner', 'runtime'] as const)('%s: DELETE with no WHERE and no identity takes only what is older than 90 days', async (login) => {
    const s = await scene();
    await openAbsence(db.owner, s);
    await document(s.herId, s.date);
    const age = (kind: string, days: number) => db.admin.query(`UPDATE worker_notices SET occurred_at = now() - make_interval(days => $3) WHERE worker_id = $1 AND kind = $2`, [s.herId, kind, days]);
    await age('SHIFT_CHANGED', 91);
    await age('DOCUMENT_EXPIRING', 89);
    expect((await db[login].query('DELETE FROM worker_notices')).rowCount).toBe(1);
    expect((await noticesOf(s.herId)).map((n) => n.kind)).toEqual(['DOCUMENT_EXPIRING']);
  });
});
