/**
 * worker-merge-immutable-rows.e2e.test.ts
 *
 * Real Postgres and the real WorkerPhoneMergeService: the refusals come from triggers and foreign keys, a mock never sees them.
 *
 * Defect: the merge moves every foreign key to `workers` with an UPDATE. Rows guarded by an immutability trigger (daily report,
 * substitution request) refused it with 55000 and the whole merge was rolled back. The itinerary rows of the same caregiver refused
 * it too (application moved after the assignment, cancelled absence, composite key of the change log).
 *
 * Synthetic data only. Requires the e2e Postgres with all migrations applied.
 */

import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { WorkerPhoneMergeService } from '../../src/infrastructure/services/WorkerPhoneMergeService';
import { discoverWorkerFkTables } from '../../src/infrastructure/services/WorkerPhoneMergeFkDiscovery';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { limparGuarda, segundaAnterior, semearGuarda, type Guarda } from './helpers/seedDailyReport092';
import { novoSelecionado, seedB2 } from './helpers/seedItinerarioB2';
import { seedRequestForAssignment, seedSubstitutionRequest } from './helpers/seedSubstitutionRequest';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5433/enlite_e2e';
const TAG = `mir${Date.now()}`;

let pool: Pool;
let service: WorkerPhoneMergeService;
let seq = 0;

const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> => (await pool.query(sql, params)).rows[0] as T;

async function plainWorker(): Promise<string> {
  const uid = `${TAG}-w${(seq += 1)}`;
  return (await one<{ id: string }>(
    `INSERT INTO workers (auth_uid, email, country, status) VALUES ($1, $2, 'AR', 'INCOMPLETE_REGISTER') RETURNING id`, [uid, `${uid}@e2e.local`],
  )).id;
}

const guardShift = (): Promise<Guarda> => semearGuarda(pool, `${TAG}-g${(seq += 1)}`);

async function report(workerId: string, slotId: string, onDate: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO daily_reports (id, worker_id, slot_id, on_date, narrative_encrypted, narrative_source, device_submitted_at, app_version)
     VALUES ($1, $2, $3, $4, 'SYNTHETIC-CIPHER', 'TYPED', now(), '1')`, [id, workerId, slotId, onDate],
  );
  await pool.query(
    `INSERT INTO daily_report_answers (report_id, objective_id, scale_code, option_code)
     SELECT $1, id, 'SN', 'si' FROM therapeutic_specific_objectives WHERE daily_scale_code = 'SN' ORDER BY id LIMIT 1`, [id],
  );
  return id;
}

/** Request + absence + change log, the three rows the substitution flow writes together. */
async function fullRequest(g: Guarda): Promise<{ requestId: string; absenceId: string; logId: string }> {
  const requestId = await seedRequestForAssignment(pool, g.segAllocations[0]);
  const absence = await one<{ id: string }>(
    `INSERT INTO patient_itinerary_absence (assignment_id, on_date, created_by, updated_by, request_id) VALUES ($1, $2, 'e2e', 'e2e', $3) RETURNING id`,
    [g.segAllocations[0], g.onDate, requestId],
  );
  const logRow = await one<{ id: string }>(
    `INSERT INTO patient_itinerary_change_log
       (contracted_service_id, kind, outgoing_worker_id, assignment_id, absence_id, effective_date, reason_code, created_by, request_id)
     VALUES ($1, 'ABSENCE', $2, $3, $4, $5, 'OTHER', 'e2e', $6) RETURNING id`,
    [g.serviceId, g.workerId, g.segAllocations[0], absence.id, g.onDate, requestId],
  );
  return { requestId, absenceId: absence.id, logId: logRow.id };
}

async function merge(survivorId: string, absorbedId: string): Promise<number> {
  const outcome = await service.executeSingleMerge({
    survivorId, absorbedId, phoneNormalized: 'synthetic', category: 'firebase', legalFieldExceptions: [],
    discoveredFks: await discoverWorkerFkTables(pool), audit: { source: 'manual' }, flow: 'PHONE_MERGE',
  });
  return Number((outcome as unknown as { auditId: bigint }).auditId);
}

/** Whole row as text, without the owner column: proves the content did not change, to the microsecond. */
const content = async (table: string, ownerCol: string, id: string): Promise<string> =>
  (await one<{ c: string }>(`SELECT (to_jsonb(t) - $2::text)::text AS c FROM ${table} t WHERE id = $1`, [id, ownerCol])).c;
const owner = async (table: string, ownerCol: string, id: string): Promise<string> =>
  (await one<{ w: string }>(`SELECT ${ownerCol} AS w FROM ${table} WHERE id = $1`, [id])).w;
const mergedInto = async (id: string) => (await one<{ m: string | null }>(`SELECT merged_into_id AS m FROM workers WHERE id = $1`, [id])).m;
const REQUEST = ['patient_itinerary_substitution_request', 'outgoing_worker_id'] as const;
const REPORT = ['daily_reports', 'worker_id'] as const;
const refused = (sql: string, params: unknown[]) => expect(pool.query(sql, params)).rejects.toMatchObject({ code: '55000' });

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool;
  service = new WorkerPhoneMergeService();
});

afterAll(async () => {
  await pool.query(`DELETE FROM worker_merge_snapshots s USING workers w WHERE w.id = s.absorbed_worker_id AND w.auth_uid LIKE $1`, [`${TAG}%`]).catch(() => undefined);
  await limparGuarda(pool, TAG).catch(() => undefined); // the suite setup truncates the rest
  await pool.end();
});

describe('merge of an account that owns immutable rows', () => {
  it('daily report only: the merge finishes and only the owner changes', async () => {
    const [g, absorbed, survivor] = [await guardShift(), await plainWorker(), await plainWorker()];
    const id = await report(absorbed, g.slotSegId, g.onDate);
    const before = await content(...REPORT, id);
    await merge(survivor, absorbed);
    expect(await owner(...REPORT, id)).toBe(survivor);
    expect(await content(...REPORT, id)).toBe(before);
    expect((await one<{ n: number }>(`SELECT count(*)::int AS n FROM daily_report_answers WHERE report_id = $1`, [id])).n).toBe(1);
  });

  it('substitution request only: the merge finishes and only the owner changes', async () => {
    const [g, absorbed, survivor] = [await guardShift(), await plainWorker(), await plainWorker()];
    const id = await seedSubstitutionRequest(pool, { serviceId: g.serviceId, outgoingWorkerId: absorbed });
    const before = await content(...REQUEST, id);
    await merge(survivor, absorbed);
    expect(await owner(...REQUEST, id)).toBe(survivor);
    expect(await content(...REQUEST, id)).toBe(before);
  });

  it('caregiver in service, with report, request, absence and change log: merge, then undo, content identical', async () => {
    const [g, survivor] = [await guardShift(), await plainWorker()];
    const reportId = await report(g.workerId, g.slotSegId, await segundaAnterior(pool, g.hoje, 1));
    const { requestId, absenceId, logId } = await fullRequest(g);
    const rows: Array<[string, string, string]> = [
      [...REPORT, reportId], [...REQUEST, requestId],
      ['patient_itinerary_change_log', 'outgoing_worker_id', logId],
      ['patient_itinerary_assignment', 'worker_id', g.segAllocations[0]],
    ];
    const before = await Promise.all(rows.map(([t, col, id]) => content(t, col, id)));
    const absenceBefore = await content('patient_itinerary_absence', 'none', absenceId);

    const auditId = await merge(survivor, g.workerId);
    for (const [table, col, id] of rows) expect([table, await owner(table, col, id)]).toEqual([table, survivor]);

    const undo = await service.undoMerge(auditId);
    expect(undo.alreadyUndone).toBe(false);
    for (const [table, col, id] of rows) expect([table, await owner(table, col, id)]).toEqual([table, g.workerId]);
    // updated_at of the assignment is the only content a trigger may touch
    const strip = (s: string) => s.replace(/"updated_at": "[^"]+"/, '');
    expect((await Promise.all(rows.map(([t, col, id]) => content(t, col, id)))).map(strip)).toEqual(before.map(strip));
    expect(await content('patient_itinerary_absence', 'none', absenceId)).toBe(absenceBefore);
    expect(await mergedInto(g.workerId)).toBeNull();
    expect((await service.undoMerge(auditId)).alreadyUndone).toBe(true);
  });

  it('absorbed account is the substitute of a cancelled absence and of one whose assignment ended: merge and undo', async () => {
    const s = await seedB2(pool, `${TAG}-g${(seq += 1)}`, { schedule: 'ONE', providersNeeded: 1, titularesSeg: 1, selecionados: 1, desdeDias: -120 });
    const survivor = await plainWorker();
    const sub = s.selecionados[0];
    const wja = (await one<{ id: string }>(`SELECT id FROM worker_job_applications WHERE worker_id = $1`, [sub])).id;
    const ids: string[] = [];
    for (const weeksAgo of [0, 1]) {
      const requestId = await seedRequestForAssignment(pool, s.segAllocations[0]);
      ids.push((await one<{ id: string }>(
        `INSERT INTO patient_itinerary_absence (assignment_id, on_date, substitute_worker_id, substitute_application_id, created_by, updated_by, request_id)
         VALUES ($1, $2, $3, $4, 'e2e', 'e2e', $5) RETURNING id`,
        [s.segAllocations[0], await segundaAnterior(pool, s.hoje, weeksAgo), sub, wja, requestId],
      )).id);
    }
    await pool.query(`UPDATE patient_itinerary_absence SET cancelled_at = now(), cancelled_by = 'e2e' WHERE id = $1`, [ids[1]]);
    await pool.query(`UPDATE patient_itinerary_assignment SET valid_to = $2::date - 30 WHERE id = $1`, [s.segAllocations[0], s.hoje]);

    const auditId = await merge(survivor, sub);
    for (const id of ids) expect(await owner('patient_itinerary_absence', 'substitute_worker_id', id)).toBe(survivor);
    await service.undoMerge(auditId);
    for (const id of ids) expect(await owner('patient_itinerary_absence', 'substitute_worker_id', id)).toBe(sub);
    await expect(pool.query(`UPDATE patient_itinerary_absence SET substitute_worker_id = $2 WHERE id = $1`, [ids[1], survivor]))
      .rejects.toMatchObject({ code: '23514', message: 'piab_cancelada' });
  });
});

describe('the door stays shut outside the merge', () => {
  it('hand-made UPDATE of owner or content is refused before the merge, after it is committed and after the undo', async () => {
    const [g, absorbed, survivor] = [await guardShift(), await plainWorker(), await plainWorker()];
    const reportId = await report(absorbed, g.slotSegId, g.onDate);
    const requestId = await seedSubstitutionRequest(pool, { serviceId: g.serviceId, outgoingWorkerId: absorbed });
    const shut = async (from: string, to: string) => {
      expect(await owner(...REPORT, reportId)).toBe(from);
      await refused(`UPDATE daily_reports SET worker_id = $2 WHERE id = $1`, [reportId, to]);
      await refused(`UPDATE daily_reports SET app_version = '2' WHERE id = $1`, [reportId]);
      await refused(`DELETE FROM daily_reports WHERE id = $1`, [reportId]);
      await refused(`UPDATE patient_itinerary_substitution_request SET outgoing_worker_id = $2 WHERE id = $1`, [requestId, to]);
      await refused(`UPDATE patient_itinerary_substitution_request SET created_by = 'x' WHERE id = $1`, [requestId]);
    };
    await shut(absorbed, survivor);
    const auditId = await merge(survivor, absorbed);
    await shut(survivor, absorbed);
    await service.undoMerge(auditId);
    await shut(absorbed, survivor);
    // The undo moves survivor -> absorbed: once committed, that direction is shut too, for rows the survivor owns.
    const own = await report(survivor, g.slotSegId, g.onDate);
    const ownRequest = await seedSubstitutionRequest(pool, { serviceId: g.serviceId, outgoingWorkerId: survivor });
    await refused(`UPDATE daily_reports SET worker_id = $2 WHERE id = $1`, [own, absorbed]);
    await refused(`UPDATE patient_itinerary_substitution_request SET outgoing_worker_id = $2 WHERE id = $1`, [ownRequest, absorbed]);
  });

  it('temporary tables named after the merge tables do not open the door', async () => {
    const [g, absorbed, survivor] = [await guardShift(), await plainWorker(), await plainWorker()];
    const requestId = await seedSubstitutionRequest(pool, { serviceId: g.serviceId, outgoingWorkerId: absorbed });
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`CREATE TEMP TABLE worker_merge_audit ON COMMIT DROP AS SELECT 1::bigint AS id, $1::uuid AS survivor_id, $2::uuid AS absorbed_id, now() AS created_at`, [survivor, absorbed]);
      expect((await c.query(`SELECT count(*)::int AS n FROM worker_merge_audit`)).rows[0].n).toBe(1); // the fake one is what this session sees
      await expect(c.query(`UPDATE patient_itinerary_substitution_request SET outgoing_worker_id = $2 WHERE id = $1`, [requestId, survivor]))
        .rejects.toMatchObject({ code: '55000' });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('inside the transaction of a merge: content, reverse direction and a third account are refused', async () => {
    const [g, absorbed, survivor, third] = [await guardShift(), await plainWorker(), await plainWorker(), await plainWorker()];
    const reportId = await report(absorbed, g.slotSegId, g.onDate);
    const requestId = await seedSubstitutionRequest(pool, { serviceId: g.serviceId, outgoingWorkerId: absorbed });
    const attempt = async (sql: string, params: unknown[], from = absorbed, to = survivor): Promise<string> => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`INSERT INTO worker_merge_audit (survivor_id, absorbed_id, phone_normalized, category) VALUES ($1, $2, 'synthetic', 'firebase')`, [to, from]);
        await c.query(sql, params);
        return 'accepted';
      } catch (e) {
        return (e as { code: string }).code;
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    };
    const move = `UPDATE daily_reports SET worker_id = $2 WHERE id = $1`;
    const moveReq = `UPDATE patient_itinerary_substitution_request SET outgoing_worker_id = $2 WHERE id = $1`;
    expect(await attempt(move, [reportId, survivor])).toBe('accepted'); // positive control
    expect(await attempt(moveReq, [requestId, survivor])).toBe('accepted');
    expect(await attempt(`UPDATE daily_reports SET worker_id = $2, app_version = '2' WHERE id = $1`, [reportId, survivor])).toBe('55000');
    expect(await attempt(`UPDATE patient_itinerary_substitution_request SET outgoing_worker_id = $2, created_by = 'x' WHERE id = $1`, [requestId, survivor])).toBe('55000');
    expect(await attempt(move, [reportId, third])).toBe('55000');
    expect(await attempt(moveReq, [requestId, third])).toBe('55000');
    expect(await attempt(move, [reportId, survivor], survivor, absorbed)).toBe('55000');
  });

  it('both accounts reported the same shift: a report is never deleted, the merge is refused and nothing moves', async () => {
    const [g, absorbed, survivor] = [await guardShift(), await plainWorker(), await plainWorker()];
    const ids = [await report(absorbed, g.slotSegId, g.onDate), await report(survivor, g.slotSegId, g.onDate)];
    await expect(merge(survivor, absorbed)).rejects.toMatchObject({ code: '55000' });
    expect([await owner(...REPORT, ids[0]), await owner(...REPORT, ids[1])]).toEqual([absorbed, survivor]);
    expect(await mergedInto(absorbed)).toBeNull();
  });
});

it('class inventory: every trigger that can refuse the UPDATE of the merge is known (a new one needs a merge test)', async () => {
  const res = await pool.query<{ t: string }>(
    `SELECT DISTINCT t.tgrelid::regclass::text || '.' || t.tgname AS t
       FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
       JOIN pg_constraint c ON c.contype = 'f' AND c.confrelid = 'workers'::regclass AND c.conrelid = t.tgrelid
      WHERE NOT t.tgisinternal AND t.tgtype & 2 = 2 AND t.tgtype & 16 = 16 AND p.prosrc ~* 'raise\\s+exception' AND t.tgrelid <> 'workers'::regclass
      ORDER BY 1`,
  );
  expect(res.rows.map((r) => r.t)).toEqual([
    'daily_reports.trg_092_daily_report_imutavel',
    'patient_itinerary_absence.trg_patient_itinerary_absence_1_validate',
    'patient_itinerary_absence.trg_patient_itinerary_absence_3_no_overlap',
    'patient_itinerary_absence.trg_patient_itinerary_absence_4_request',
    'patient_itinerary_assignment.trg_058_b_assignment_capacity',
    'patient_itinerary_assignment.trg_patient_itinerary_assignment_candidacy',
    'patient_itinerary_assignment.trg_patient_itinerary_assignment_no_overlap',
    'patient_itinerary_substitution_request.trg_pisr_1_imutavel',
    'patient_itinerary_substitution_request.trg_pisr_2_desfazer',
    'patient_itinerary_worker_request.trg_piwr_guard_update',
    'worker_job_applications.trg_enforce_worker_registered',
  ]);
});
