/**
 * shift-change-requests-api.e2e.test.ts @integration (spec 133, phase 7, W4)
 *
 * The caregiver's two routes over HTTP: real app, real database, no mocked repository. Synthetic data only.
 * The shift is every Monday 08:00-12:00 (Buenos Aires): `next` has not started, `last` already ended.
 */
import axios, { type AxiosResponse } from 'axios';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { occurrenceIdOf } from '../../src/modules/case/infrastructure/WorkerItineraryReader';
import { PgShiftChangeRequestRepository, QUEUE_PAGE_SIZE } from '../../src/modules/case/infrastructure/PgShiftChangeRequestRepository';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { limparGuarda, semearGuarda, type Guarda } from './helpers/seedDailyReport092';
import { proximoDia } from './helpers/seedItinerarioB2';
import { seedRequestForAssignment } from './helpers/seedSubstitutionRequest';
import { absorbIntoNewAccount, shiftScene } from './helpers/shiftChange133';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `scra${Date.now()}`;
const TABLE = 'patient_itinerary_worker_request';
const ROUTE = '/api/workers/me/shift-change-requests';
const MARK = 'FREE-TEXT-MARK-133';

const bearer = (uid: string) =>
  `Bearer mock_${Buffer.from(JSON.stringify({ uid, email: `${uid}@e2e.local`, role: 'worker', country: 'AR' })).toString('base64')}`;
const http = axios.create({ baseURL: API_URL, validateStatus: () => true });
const as = (uid: string) => ({ headers: { Authorization: bearer(uid) } });

let pool: Pool;
let seq = 0;

interface Scene extends Guarda { next: string; occurrenceId: string }
/** A caregiver with her own patient, so no case sees the rows of another. */
async function scene(): Promise<Scene> {
  const g = await semearGuarda(pool, `${TAG}-${(seq += 1)}x`);
  const next = await proximoDia(pool, g.hoje, 1);
  return { ...g, next, occurrenceId: occurrenceIdOf(g.slotSegId, next, g.workerId) };
}
const body = (occurrenceId: string, over: Record<string, unknown> = {}) => ({
  occurrenceId, kind: 'CANCEL', deviceSubmittedAt: new Date().toISOString(), appVersion: '1.2.3', ...over,
});
const put = (uid: string, id: string, data: unknown): Promise<AxiosResponse> => http.put(`${ROUTE}/${id}`, data, as(uid));
const answered = (r: AxiosResponse) => [r.status, r.data.code];

async function mine(uid: string): Promise<Array<Record<string, unknown>>> {
  const r = await http.get(ROUTE, as(uid));
  expect(r.status).toBe(200);
  return r.data.items;
}
const statusById = async (uid: string) =>
  Object.fromEntries((await mine(uid)).map((i) => [i.id, i.lapsedCause ? `${i.status}/${i.lapsedCause}` : i.status]));
const rowsOf = async (g: Guarda): Promise<number> =>
  (await pool.query(`SELECT count(*)::int AS n FROM ${TABLE} WHERE slot_id = $1`, [g.slotSegId])).rows[0].n;

async function openAbsence(g: Scene): Promise<string> {
  const requestId = await seedRequestForAssignment(pool, g.segAllocations[0]);
  return (await pool.query<{ id: string }>(
    `INSERT INTO patient_itinerary_absence (assignment_id, on_date, created_by, updated_by, request_id) VALUES ($1, $2, 'e2e', 'e2e', $3) RETURNING id`,
    [g.segAllocations[0], g.next, requestId])).rows[0].id;
}
const cancelAbsence = (id: string) =>
  pool.query(`UPDATE patient_itinerary_absence SET cancelled_at = now(), cancelled_by = 'e2e', updated_by = 'e2e' WHERE id = $1`, [id]);

/** The real merge: the caregiver's account of `g` is absorbed by a new one. Returns the uid of the survivor. */
async function mergeIntoNewAccount(g: Scene): Promise<string> {
  const uid = `${TAG}-survivor${(seq += 1)}`;
  await absorbIntoNewAccount(pool, g.workerId, uid);
  return uid;
}

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool; // the merge runs in this process
});
afterAll(async () => {
  await limparGuarda(pool, TAG).catch(() => undefined); // the suite setup truncates the rest
  await pool.end();
});

describe('PUT: store and resend', () => {
  it('201 stores the request; the resend answers 200 and creates no other row', async () => {
    const g = await scene();
    const id = randomUUID();
    const first = await put(g.authUid, id, body(g.occurrenceId));
    expect([first.status, first.data]).toEqual([201, { id }]);
    const again = await put(g.authUid, id, body(g.occurrenceId, { appVersion: '9.9.9' })); // version and clock are not content
    expect([again.status, again.data]).toEqual([200, { id }]);
    const { rows } = await pool.query(`SELECT id, worker_id, to_char(on_date, 'YYYY-MM-DD') AS on_date, kind, app_version FROM ${TABLE} WHERE slot_id = $1`, [g.slotSegId]);
    expect(rows).toEqual([{ id, worker_id: g.workerId, on_date: g.next, kind: 'CANCEL', app_version: '1.2.3' }]);
  });

  it('accepts uuids in upper case, as iOS writes them', async () => {
    const g = await scene();
    const id = randomUUID();
    expect((await put(g.authUid, id.toUpperCase(), body(g.occurrenceId.toUpperCase()))).status).toBe(201);
    expect((await put(g.authUid, id, body(g.occurrenceId))).status).toBe(200);
  });

  it('a resend after coordination answered is still 200', async () => {
    const g = await scene();
    const id = randomUUID();
    await put(g.authUid, id, body(g.occurrenceId));
    await pool.query(`UPDATE ${TABLE} SET decision = 'DECLINED', decided_at = now(), decided_by = 'e2e' WHERE id = $1`, [id]);
    expect((await put(g.authUid, id, body(g.occurrenceId))).status).toBe(200);
    const [item] = await mine(g.authUid);
    expect(item).toEqual({ id, occurrenceId: g.occurrenceId, kind: 'CANCEL', status: 'DECLINED', lapsedCause: null, decidedAt: expect.any(String) });
  });

  it('simultaneous PUTs with the same id: one row, one 201 and the rest 200', async () => {
    const g = await scene();
    const id = randomUUID();
    const all = await Promise.all(Array.from({ length: 4 }, () => put(g.authUid, id, body(g.occurrenceId))));
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 201]);
    expect(await rowsOf(g)).toBe(1);
  });

  it('simultaneous PUTs with different ids for the same shift: both rows stay and only one is open', async () => {
    const g = await scene();
    for (let round = 1; round <= 5; round += 1) {
      const both = await Promise.all([put(g.authUid, randomUUID(), body(g.occurrenceId)), put(g.authUid, randomUUID(), body(g.occurrenceId, { kind: 'TIME' }))]);
      expect(both.map((r) => r.status)).toEqual([201, 201]);
      const statuses = Object.values(await statusById(g.authUid));
      expect(statuses).toHaveLength(round * 2);
      expect(statuses.filter((s) => s === 'OPEN')).toHaveLength(1);
    }
  });

  it('a new request for the same shift replaces the previous one', async () => {
    const g = await scene();
    const [older, newer] = [randomUUID(), randomUUID()];
    await put(g.authUid, older, body(g.occurrenceId));
    expect((await put(g.authUid, newer, body(g.occurrenceId, { kind: 'OTHER' }))).status).toBe(201);
    expect(await statusById(g.authUid)).toEqual({ [older]: 'LAPSED/REPLACED', [newer]: 'OPEN' });
  });
});

describe('PUT: final refusals', () => {
  it('409 with another content, or with the id of someone else; nothing changes', async () => {
    const [g, other] = [await scene(), await scene()];
    const id = randomUUID();
    await put(g.authUid, id, body(g.occurrenceId));
    expect(answered(await put(g.authUid, id, body(g.occurrenceId, { kind: 'TIME' })))).toEqual([409, 'shift_change_request_conflict']);
    expect(answered(await put(other.authUid, id, body(other.occurrenceId)))).toEqual([409, 'shift_change_request_conflict']);
    expect([await rowsOf(g), await rowsOf(other)]).toEqual([1, 0]);
  });

  it('409 with the id of someone else leaves her own open request for the shift as it was', async () => {
    const [g, other] = [await scene(), await scene()];
    const [theirs, hers] = [randomUUID(), randomUUID()];
    await put(g.authUid, theirs, body(g.occurrenceId));
    await put(other.authUid, hers, body(other.occurrenceId));
    expect(answered(await put(other.authUid, theirs, body(other.occurrenceId)))).toEqual([409, 'shift_change_request_conflict']);
    expect(await statusById(other.authUid)).toEqual({ [hers]: 'OPEN' });
  });

  it('422 occurrence_unknown: the shift of someone else answers exactly as one that does not exist', async () => {
    const [g, other] = [await scene(), await scene()];
    const foreign = await put(g.authUid, randomUUID(), body(other.occurrenceId));
    const missing = await put(g.authUid, randomUUID(), body(randomUUID()));
    expect(answered(foreign)).toEqual([422, 'occurrence_unknown']);
    expect([foreign.status, foreign.data]).toEqual([missing.status, missing.data]);
    expect([await rowsOf(g), await rowsOf(other)]).toEqual([0, 0]);
  });

  it('422 occurrence_unknown for a shift already cancelled, but the resend of a stored request is still 200', async () => {
    const g = await scene();
    const id = randomUUID();
    await put(g.authUid, id, body(g.occurrenceId));
    await openAbsence(g);
    expect(answered(await put(g.authUid, randomUUID(), body(g.occurrenceId)))).toEqual([422, 'occurrence_unknown']);
    expect((await put(g.authUid, id, body(g.occurrenceId))).status).toBe(200);
    expect(await rowsOf(g)).toBe(1);
  });

  it('cancelled before any request: 422 and no row', async () => {
    const g = await scene();
    await openAbsence(g);
    expect(answered(await put(g.authUid, randomUUID(), body(g.occurrenceId)))).toEqual([422, 'occurrence_unknown']);
    expect(await rowsOf(g)).toBe(0);
  });

  it('asked after the start: 422; asked before and delivered after: 201 and LAPSED', async () => {
    const g = await scene();
    const last = occurrenceIdOf(g.slotSegId, g.onDate, g.workerId);
    const at = (time: string) => ({ deviceSubmittedAt: `${g.onDate}T${time}-03:00` });
    expect(answered(await put(g.authUid, randomUUID(), body(last, at('08:00:00'))))).toEqual([422, 'shift_change_window_closed']);
    expect(await rowsOf(g)).toBe(0);
    const id = randomUUID();
    expect((await put(g.authUid, id, body(last, at('07:59:59')))).status).toBe(201);
    expect(await statusById(g.authUid)).toEqual({ [id]: 'LAPSED/SHIFT_STARTED' });
  });
});

describe('PUT: the substitute of the day', () => {
  const substitute = async () => {
    const s = await shiftScene(pool, `${TAG}-${(seq += 1)}x`, 'substitute');
    return { ...s, ask: () => put(s.herUid, randomUUID(), body(occurrenceIdOf(s.slotId, s.date, s.herId))) };
  };

  it('asks to change the shift she covers: 201', async () => {
    const s = await substitute();
    expect((await s.ask()).status).toBe(201);
    expect(await rowsOf(s)).toBe(1);
  });

  it('already taken off the absence: 422 and no row', async () => {
    const s = await substitute();
    await pool.query(`UPDATE patient_itinerary_absence SET substitute_worker_id = NULL, substitute_application_id = NULL, updated_by = 'e2e' WHERE id = $1`, [s.absenceId]);
    expect(answered(await s.ask())).toEqual([422, 'occurrence_unknown']);
    expect(await rowsOf(s)).toBe(0);
  });
});

describe('PUT: closed body', () => {
  it.each([
    ['comment with text', { comment: MARK }, ['(body)']],
    ['comment null', { comment: null }, ['(body)']],
    ['any other key', { [MARK]: 1 }, ['(body)']],
    ['text in appVersion', { appVersion: MARK }, ['appVersion']],
    ['text in kind', { kind: MARK }, ['kind']],
    ['clock without a time zone', { deviceSubmittedAt: '2027-01-04T08:00:00' }, ['deviceSubmittedAt']],
  ])('%s: 400 invalid_body, no row, and what was sent does not come back', async (_name, over, details) => {
    const g = await scene();
    const r = await put(g.authUid, randomUUID(), body(g.occurrenceId, over));
    expect([r.status, r.data.code, r.data.details]).toEqual([400, 'invalid_body', details]);
    expect(JSON.stringify(r.data)).not.toMatch(new RegExp(`${MARK}|comment`));
    expect(await rowsOf(g)).toBe(0);
  });

  it('400 for an id that is not a uuid', async () => {
    const g = await scene();
    expect(answered(await put(g.authUid, 'not-a-uuid', body(g.occurrenceId)))).toEqual([400, 'invalid_body']);
  });
});

describe('who asks', () => {
  it('401 without a token and 403 ACCOUNT_INACTIVE for a disabled account, in both routes', async () => {
    const g = await scene();
    expect((await http.put(`${ROUTE}/${randomUUID()}`, body(g.occurrenceId))).status).toBe(401);
    expect((await http.get(ROUTE)).status).toBe(401);
    const uid = `${TAG}-disabled`;
    await pool.query(`INSERT INTO workers (auth_uid, email, country, status, occupation) VALUES ($1, $2, 'AR', 'DISABLED', 'AT')`, [uid, `${uid}@e2e.local`]);
    expect(answered(await put(uid, randomUUID(), body(g.occurrenceId)))).toEqual([403, 'ACCOUNT_INACTIVE']);
    expect(answered(await http.get(ROUTE, as(uid)))).toEqual([403, 'ACCOUNT_INACTIVE']);
  });
});

describe('GET', () => {
  it('returns only her own requests, and an empty list when there is none', async () => {
    const [g, other] = [await scene(), await scene()];
    const id = randomUUID();
    await put(g.authUid, id, body(g.occurrenceId));
    expect(await mine(g.authUid)).toEqual([{ id, occurrenceId: g.occurrenceId, kind: 'CANCEL', status: 'OPEN', lapsedCause: null, decidedAt: null }]);
    expect(await mine(other.authUid)).toEqual([]);
  });

  it('the shift leaves and comes back: SHIFT_NO_LONGER_HERS, then OPEN, then replaced by a new request', async () => {
    const g = await scene();
    const [first, second] = [randomUUID(), randomUUID()];
    await put(g.authUid, first, body(g.occurrenceId));
    const absenceId = await openAbsence(g);
    expect(await statusById(g.authUid)).toEqual({ [first]: 'LAPSED/SHIFT_NO_LONGER_HERS' });
    await cancelAbsence(absenceId);
    expect(await statusById(g.authUid)).toEqual({ [first]: 'OPEN' });
    expect((await put(g.authUid, second, body(g.occurrenceId))).status).toBe(201);
    expect(await statusById(g.authUid)).toEqual({ [first]: 'LAPSED/REPLACED', [second]: 'OPEN' });
  });
});

describe('merged account', () => {
  it('the resend with the occurrenceId from before the merge is 200, from either login, and GET speaks the id of today', async () => {
    const g = await scene();
    const id = randomUUID();
    await put(g.authUid, id, body(g.occurrenceId));
    const survivorUid = await mergeIntoNewAccount(g);
    for (const uid of [survivorUid, g.authUid]) expect((await put(uid, id, body(g.occurrenceId))).status).toBe(200);
    const [item] = await mine(survivorUid);
    expect(item).toMatchObject({ id, status: 'OPEN' });
    expect(item.occurrenceId).not.toBe(g.occurrenceId);
    expect((await put(survivorUid, id, body(item.occurrenceId as string))).status).toBe(200);
    expect(await rowsOf(g)).toBe(1);
  });

  it('a NEW request kept offline and delivered after the merge, with the old occurrenceId, is 201', async () => {
    const g = await scene();
    const survivorUid = await mergeIntoNewAccount(g);
    const id = randomUUID();
    expect((await put(survivorUid, id, body(g.occurrenceId))).status).toBe(201);
    expect(await statusById(survivorUid)).toEqual({ [id]: 'OPEN' });
  });
});

/** Read and written by coordination's routes (W5); the adapter is born whole with its port. */
describe('repository: queue and answer', () => {
  const repository = new PgShiftChangeRequestRepository();
  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

  it('pages by the last row read, in the order of each filter, and an answer is final', async () => {
    const g = await scene();
    await pool.query(`DELETE FROM ${TABLE}`); // the queue is per country: start from a known set
    const seeded = await pool.query<{ id: string; on_date: string }>(
      `INSERT INTO ${TABLE} (id, worker_id, slot_id, on_date, kind, device_submitted_at, app_version)
       SELECT gen_random_uuid(), $1, $2, $3::date + 7 * i, 'CANCEL', now(), '1.2.3' FROM generate_series(-2, $4::int) i WHERE i <> -1
       RETURNING id, to_char(on_date, 'YYYY-MM-DD') AS on_date`, [g.workerId, g.slotSegId, g.next, QUEUE_PAGE_SIZE - 1]);
    const byDate = seeded.rows.sort((a, b) => a.on_date.localeCompare(b.on_date));
    const upcoming = byDate.slice(1);
    expect(upcoming).toHaveLength(QUEUE_PAGE_SIZE);
    const client = await pool.connect();
    try {
      const page = (filter: 'open' | 'lapsed' | 'decided', cursor?: string, country = 'AR') => repository.queue(client, { country, filter, cursor });
      const open = await page('open');
      expect(ids(open.rows)).toEqual(ids(upcoming)); // the one of two weeks ago is cut in SQL
      expect((await page('open', open.nextCursor as string)).rows).toEqual([]);
      expect(open.rows[0]).toMatchObject({ patientId: g.patientId, serviceId: g.serviceId, workerId: g.workerId, startTime: '08:00', endTime: '12:00', caseNumber: null });
      const newest = await page('lapsed');
      expect(ids(newest.rows)).toEqual(ids([...byDate].reverse()).slice(0, QUEUE_PAGE_SIZE));
      const rest = await page('lapsed', newest.nextCursor as string);
      expect([ids(rest.rows), rest.nextCursor]).toEqual([[byDate[0].id], null]);
      expect((await page('open', undefined, 'BR')).rows).toEqual([]);

      await repository.decide(client, byDate[1].id, { decision: 'DECLINED', absenceId: null, decidedBy: 'e2e' });
      expect(ids((await page('decided')).rows)).toEqual([byDate[1].id]);
      expect(await repository.lockById(client, byDate[1].id)).toMatchObject({ decision: 'DECLINED', absenceId: null, startsAt: new Date(`${byDate[1].on_date}T08:00:00-03:00`) });
      await expect(repository.decide(client, byDate[1].id, { decision: 'DECLINED', absenceId: null, decidedBy: 'other' })).rejects.toMatchObject({ name: 'ShiftChangeAlreadyDecidedError' });
    } finally {
      client.release();
    }
  });
});
