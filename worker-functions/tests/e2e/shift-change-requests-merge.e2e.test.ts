/**
 * shift-change-requests-merge.e2e.test.ts @integration (spec 133, phase 7, W1)
 *
 * Account merge and undo over `patient_itinerary_worker_request` (migration 628), with the real WorkerPhoneMergeService. The service
 * connects as a member of `app_runtime` with a country identity: RLS applies and DELETE is denied, as in production.
 * The owner of the database seeds, reads back and lists the foreign keys: information_schema shows constraint_column_usage only to the
 * owner of the referenced table, so the discovery returns nothing to app_runtime. Synthetic data only.
 */
import { randomUUID } from 'crypto';
import { Pool, PoolClient } from 'pg';
import { WorkerPhoneMergeService } from '../../src/infrastructure/services/WorkerPhoneMergeService';
import { discoverWorkerFkTables } from '../../src/infrastructure/services/WorkerPhoneMergeFkDiscovery';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { dropLoginRoles, ensureLoginRole, urlFor } from './helpers/loginRoles';
import { limparGuarda, semearGuarda, somaDias, type Guarda } from './helpers/seedDailyReport092';
import { seedRequestForAssignment } from './helpers/seedSubstitutionRequest';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5433/enlite_e2e';
const TAG = `scrm${Date.now()}`;
const TABLE = 'patient_itinerary_worker_request';
const LOGIN = 'e2e_scr_merge_runtime';
const PASSWORD = 'e2e-synthetic';
const OLDER = '2027-01-01T10:00:00.123456Z';
const NEWER = '2027-01-02T10:00:00.654321Z';

let admin: Pool;
let runtime: Pool;
let service: WorkerPhoneMergeService;
let seq = 0;

async function newWorker(): Promise<string> {
  const uid = `${TAG}-w${(seq += 1)}`;
  return (await admin.query<{ id: string }>(
    `INSERT INTO workers (auth_uid, email, country, status) VALUES ($1, $2, 'AR', 'INCOMPLETE_REGISTER') RETURNING id`, [uid, `${uid}@e2e.local`],
  )).rows[0].id;
}
/** One shift and the two accounts of the same synthetic caregiver. */
async function scene(): Promise<{ g: Guarda; absorbed: string; survivor: string }> {
  return { g: await semearGuarda(admin, `${TAG}-g${(seq += 1)}`), absorbed: await newWorker(), survivor: await newWorker() };
}
async function ask(workerId: string, g: Guarda, receivedAt = OLDER, id: string = randomUUID()): Promise<string> {
  await admin.query(
    `INSERT INTO ${TABLE} (id, worker_id, slot_id, on_date, kind, device_submitted_at, received_at, app_version)
     VALUES ($1, $2, $3, $4, 'CANCEL', $5, $5, '1.2.3')`, [id, workerId, g.slotSegId, g.onDate, receivedAt]);
  return id;
}
async function answer(id: string, decision: 'RELEASED' | 'DECLINED', g: Guarda): Promise<void> {
  let absenceId: string | null = null;
  if (decision === 'RELEASED') {
    const requestId = await seedRequestForAssignment(admin, g.segAllocations[0]);
    absenceId = (await admin.query<{ id: string }>(
      `INSERT INTO patient_itinerary_absence (assignment_id, on_date, created_by, updated_by, request_id) VALUES ($1, $2, 'e2e', 'e2e', $3) RETURNING id`,
      [g.segAllocations[0], g.onDate, requestId])).rows[0].id;
  }
  const r = await admin.query(`UPDATE ${TABLE} SET decision = $2, decided_at = now(), decided_by = 'e2e', absence_id = $3 WHERE id = $1`, [id, decision, absenceId]);
  expect(r.rowCount).toBe(1);
}
async function merge(survivorId: string, absorbedId: string): Promise<number> {
  const outcome = await service.executeSingleMerge({
    survivorId, absorbedId, phoneNormalized: 'synthetic', category: 'firebase', legalFieldExceptions: [],
    discoveredFks: await discoverWorkerFkTables(admin), audit: { source: 'manual' }, flow: 'PHONE_MERGE',
  });
  return Number((outcome as unknown as { auditId: bigint }).auditId);
}
/** Owner, whether it is replaced, and the rest of the row as text (to the microsecond). */
async function row(id: string): Promise<{ owner: string; replaced: boolean; rest: string }> {
  const r = await admin.query(
    `SELECT worker_id AS owner, replaced_at IS NOT NULL AS replaced, (to_jsonb(t) - 'worker_id')::text AS rest FROM ${TABLE} t WHERE id = $1`, [id]);
  expect(r.rowCount).toBe(1);
  return r.rows[0];
}
/** A second shift of the same service, on the same weekday. */
async function otherSlot(g: Guarda): Promise<string> {
  return (await admin.query<{ id: string }>(
    `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
     VALUES ($1, extract(dow FROM $2::date)::int, '23:59', 60, '[2026-01-01,)', 'e2e', 'e2e') RETURNING id`, [g.serviceId, g.onDate])).rows[0].id;
}
const replaceByHand = (id: string) => admin.query(`UPDATE ${TABLE} SET replaced_at = '2027-01-03T10:00:00Z' WHERE id = $1`, [id]);
const MOVE = `UPDATE ${TABLE} SET worker_id = $2 WHERE id = $1`;
const refused = (sql: string, params: unknown[]) =>
  expect(runtime.query(sql, params)).rejects.toMatchObject({ code: '55000', message: 'piwr_worker_change_outside_merge' });

async function inTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await runtime.connect();
  try {
    await c.query('BEGIN');
    return await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

beforeAll(async () => {
  admin = new Pool({ connectionString: DATABASE_URL, max: 2 });
  await ensureLoginRole(admin, LOGIN, PASSWORD, 'app_runtime');
  runtime = new Pool({ connectionString: urlFor(DATABASE_URL, LOGIN, PASSWORD), max: 4, options: '-c app.user_country=AR' });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = runtime;
  service = new WorkerPhoneMergeService();
});

afterAll(async () => {
  await runtime.end();
  await admin.query(`DELETE FROM worker_merge_snapshots s USING workers w WHERE w.id = s.absorbed_worker_id AND w.auth_uid LIKE $1`, [`${TAG}%`]).catch(() => undefined);
  await limparGuarda(admin, TAG).catch(() => undefined); // the suite setup truncates the rest
  await dropLoginRoles(admin, [LOGIN]);
  await admin.end();
});

it('control: the service connects without superpowers, sees the row through RLS and cannot delete it', async () => {
  const { g, absorbed } = await scene();
  const id = await ask(absorbed, g);
  const who = await runtime.query(`SELECT rolsuper OR rolbypassrls AS strong, row_security_active($1) AS rls FROM pg_roles WHERE rolname = current_user`, [TABLE]);
  expect(who.rows).toEqual([{ strong: false, rls: true }]);
  expect((await runtime.query(`SELECT 1 FROM ${TABLE} WHERE id = $1`, [id])).rowCount).toBe(1);
  await expect(runtime.query(`DELETE FROM ${TABLE} WHERE id = $1`, [id])).rejects.toMatchObject({ code: '42501' });
});

describe('merge', () => {
  it('(a) request only in the absorbed account: the merge finishes and the request belongs to the survivor', async () => {
    const { g, absorbed, survivor } = await scene();
    const id = await ask(absorbed, g);
    const before = await row(id);
    await merge(survivor, absorbed);
    expect(await row(id)).toEqual({ ...before, owner: survivor });
  });

  it.each([['absorbed', NEWER, OLDER], ['survivor', OLDER, NEWER]])(
    '(b) open request in both accounts for the same shift, the newer one from the %s: both rows stay, only the newer is open',
    async (newer, absorbedAt, survivorAt) => {
      const { g, absorbed, survivor } = await scene();
      const [fromAbsorbed, fromSurvivor] = [await ask(absorbed, g, absorbedAt), await ask(survivor, g, survivorAt)];
      await merge(survivor, absorbed);
      expect(await row(fromAbsorbed)).toMatchObject({ owner: survivor, replaced: newer !== 'absorbed' });
      expect(await row(fromSurvivor)).toMatchObject({ owner: survivor, replaced: newer !== 'survivor' });
    },
  );

  it.each(['absorbed', 'survivor'])('(b) both asked at the same instant: the greater id, from the %s, stays open', async (winner) => {
    const { g, absorbed, survivor } = await scene();
    const [low, high] = [randomUUID(), randomUUID()].sort();
    const fromAbsorbed = await ask(absorbed, g, OLDER, winner === 'absorbed' ? high : low);
    const fromSurvivor = await ask(survivor, g, OLDER, winner === 'survivor' ? high : low);
    await merge(survivor, absorbed);
    expect(await row(fromAbsorbed)).toMatchObject({ owner: survivor, replaced: winner !== 'absorbed' });
    expect(await row(fromSurvivor)).toMatchObject({ owner: survivor, replaced: winner !== 'survivor' });
  });

  it.each([['absorbed', OLDER, NEWER], ['absorbed', NEWER, OLDER], ['survivor', OLDER, NEWER], ['survivor', NEWER, OLDER]])(
    '(c) same shift, answered in the %s account (absorbed asked %s, survivor %s): the answer stays and the other request stays open',
    async (answeredIn, absorbedAt, survivorAt) => {
      const { g, absorbed, survivor } = await scene();
      const [fromAbsorbed, fromSurvivor] = [await ask(absorbed, g, absorbedAt), await ask(survivor, g, survivorAt)];
      await answer(answeredIn === 'absorbed' ? fromAbsorbed : fromSurvivor, 'DECLINED', g);
      const [a, b] = [await row(fromAbsorbed), await row(fromSurvivor)];
      await merge(survivor, absorbed);
      expect(await row(fromAbsorbed)).toEqual({ ...a, owner: survivor });
      expect(await row(fromSurvivor)).toEqual(b);
    },
  );

  it('(c) answered request of the absorbed account changes owner and keeps the answer', async () => {
    const { g, absorbed, survivor } = await scene();
    const id = await ask(absorbed, g);
    await answer(id, 'DECLINED', g);
    const before = await row(id);
    await merge(survivor, absorbed);
    expect(await row(id)).toEqual({ ...before, owner: survivor });
  });

  it.each(['date', 'slot'] as const)('(j) open requests in both accounts that differ only in the %s: both stay open', async (differ) => {
    const { g, absorbed, survivor } = await scene();
    const elsewhere = differ === 'date' ? { ...g, onDate: await somaDias(admin, g.onDate, -7) } : { ...g, slotSegId: await otherSlot(g) };
    const [fromAbsorbed, fromSurvivor] = [await ask(absorbed, g, OLDER), await ask(survivor, elsewhere, NEWER)];
    await merge(survivor, absorbed);
    expect(await row(fromAbsorbed)).toMatchObject({ owner: survivor, replaced: false });
    expect(await row(fromSurvivor)).toMatchObject({ owner: survivor, replaced: false });
  });

  it('(k) a newer request already replaced in the absorbed account does not replace the open one of the survivor', async () => {
    const { g, absorbed, survivor } = await scene();
    const replaced = await ask(absorbed, g, NEWER);
    await replaceByHand(replaced);
    const open = await ask(survivor, g, OLDER);
    await merge(survivor, absorbed);
    expect(await row(replaced)).toMatchObject({ owner: survivor, replaced: true });
    expect(await row(open)).toMatchObject({ owner: survivor, replaced: false });
  });
});

describe('undo', () => {
  it('(e) the request goes back to the absorbed account', async () => {
    const { g, absorbed, survivor } = await scene();
    const id = await ask(absorbed, g);
    const before = await row(id);
    const auditId = await merge(survivor, absorbed);
    expect((await row(id)).owner).toBe(survivor);
    expect((await service.undoMerge(auditId)).alreadyUndone).toBe(false);
    expect(await row(id)).toEqual(before);
  });

  it.each(['RELEASED', 'DECLINED'] as const)('(f) merge, %s, undo: the owner goes back and the answer stays', async (decision) => {
    const { g, absorbed, survivor } = await scene();
    const id = await ask(absorbed, g);
    const auditId = await merge(survivor, absorbed);
    await answer(id, decision, g);
    const answered = await row(id);
    expect(answered.rest).toContain(`"decision": "${decision}"`);
    await service.undoMerge(auditId);
    expect(await row(id)).toEqual({ ...answered, owner: absorbed });
  });

  it('(l) the undo does not reopen a request that was already replaced before the merge', async () => {
    const { g, absorbed, survivor } = await scene();
    const old = await ask(absorbed, g, OLDER);
    await replaceByHand(old);
    await answer(await ask(absorbed, g, NEWER), 'DECLINED', g);
    const before = await row(old);
    await service.undoMerge(await merge(survivor, absorbed));
    expect(await row(old)).toEqual(before);
  });

  it('(g) both accounts asked, the absorbed one first: after the undo its request is open again', async () => {
    const { g, absorbed, survivor } = await scene();
    const [fromAbsorbed, fromSurvivor] = [await ask(absorbed, g, OLDER), await ask(survivor, g, NEWER)];
    const auditId = await merge(survivor, absorbed);
    expect((await row(fromAbsorbed)).replaced).toBe(true);
    await service.undoMerge(auditId);
    expect(await row(fromAbsorbed)).toMatchObject({ owner: absorbed, replaced: false });
    expect(await row(fromSurvivor)).toMatchObject({ owner: survivor, replaced: false });
  });
});

describe('the owner does not change outside the merge', () => {
  it('(d) hand-made UPDATE is refused with no merge, after it is committed and after the undo', async () => {
    const { g, absorbed, survivor } = await scene();
    const id = await ask(absorbed, g);
    await refused(MOVE, [id, survivor]);
    const auditId = await merge(survivor, absorbed);
    await refused(MOVE, [id, absorbed]);
    // same direction as the committed merge: a request that is born in the absorbed account afterwards
    await refused(MOVE, [await ask(absorbed, g, NEWER), survivor]);
    await service.undoMerge(auditId);
    await refused(MOVE, [id, survivor]);
  });

  it('(h) a temporary table named worker_merge_audit does not open the door', async () => {
    const { g, absorbed, survivor } = await scene();
    const id = await ask(absorbed, g);
    await inTx(async (c) => {
      await c.query(`CREATE TEMP TABLE worker_merge_audit ON COMMIT DROP AS SELECT 1::bigint AS id, $1::uuid AS survivor_id, $2::uuid AS absorbed_id, now() AS created_at`, [survivor, absorbed]);
      expect((await c.query(`SELECT count(*)::int AS n FROM worker_merge_audit`)).rows[0].n).toBe(1); // the fake one is what this session sees
      await expect(c.query(MOVE, [id, survivor])).rejects.toMatchObject({ code: '55000' });
    });
  });

  it.each([
    ['nothing else (control)', '', 'accepted'],
    ['the kind', `, kind = 'TIME'`, '55000'],
    ['the answer', `, decision = 'DECLINED', decided_at = now(), decided_by = 'e2e'`, '55000'],
  ])('(i) inside the merge transaction, owner together with %s', async (_name, extra, expected) => {
    const { g, absorbed, survivor } = await scene();
    const id = await ask(absorbed, g);
    const got = await inTx(async (c) => {
      await c.query(`INSERT INTO worker_merge_audit (survivor_id, absorbed_id, phone_normalized, category) VALUES ($1, $2, 'synthetic', 'firebase')`, [survivor, absorbed]);
      return c.query(`UPDATE ${TABLE} SET worker_id = $2${extra} WHERE id = $1`, [id, survivor]).then(() => 'accepted', (e: { code: string }) => e.code);
    });
    expect(got).toBe(expected);
  });
});
