/**
 * worker-notices-http.e2e.test.ts @integration (spec 133, B3, W2)
 *
 * The caregiver's three routes of notices over HTTP: real app, real database, no mocked repository. Notices are born from real changes of
 * the itinerary (the triggers of migration 629) and from the real answer of coordination. Synthetic data only; no channel is touched.
 */
import axios, { type AxiosResponse } from 'axios';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { tokenMock } from './helpers/permissionFamilyHarness';
import { limparGuarda } from './helpers/seedDailyReport092';
import { novoSelecionado, somaDias } from './helpers/seedItinerarioB2';
import { absorbIntoNewAccount, openAbsence, shiftScene, storeRequest, type ShiftScene } from './helpers/shiftChange133';
import { setWorkerStatusForTest } from './helpers/setWorkerStatusForTest';
import { staffAuth } from './helpers/staffAuth';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `wnh${Date.now()}`;
const ROUTE = '/api/workers/me/notices';
const NAME = 'Itinerario'; // first name of the seeded patient

interface Item {
  id: string; kind: string; occurred_at: string; read: boolean;
  shift?: { patient_first_name: string; weekday: number | null; on_date: string | null; times: unknown[] };
  document?: unknown; shift_request?: unknown;
}

const http = axios.create({ baseURL: API_URL, validateStatus: () => true });
const as = (uid: string) => ({ headers: { Authorization: tokenMock(uid, 'worker', 'AR') } });
const list = (uid: string, params?: Record<string, string>): Promise<AxiosResponse> => http.get(ROUTE, { ...as(uid), params });
const markOne = (uid: string, id: string, body: unknown): Promise<AxiosResponse> => http.put(`${ROUTE}/${id}/read`, body, as(uid));
const markAll = (uid: string, items: unknown): Promise<AxiosResponse> => http.put(`${ROUTE}/read`, { items }, as(uid));
const pairs = (items: Item[]) => items.map(({ id, occurred_at }) => ({ id, occurred_at }));
async function mine(uid: string): Promise<Item[]> {
  const r = await list(uid);
  expect(r.status).toBe(200);
  return r.data.items;
}

let pool: Pool;
let coord: { headers: { Authorization: string } };
let seq = 0;
const tag = () => `${TAG}-${(seq += 1)}x`;
const scene = (kind: ShiftScene['as'] = 'titular') => shiftScene(pool, tag(), kind);
const clear = (id: string) => pool.query(`DELETE FROM worker_notices WHERE worker_id = $1`, [id]);
const end = (s: ShiftScene) => pool.query(`UPDATE patient_itinerary_assignment SET status = 'ENDED', valid_to = $2 WHERE id = $1`, [s.assignmentId, s.hoje]);
async function newSubstitute(s: ShiftScene): Promise<{ id: string; uid: string }> {
  const uid = tag();
  return { uid, id: await novoSelecionado(pool, s, uid) };
}
const setSubstitute = (absenceId: string, workerId: string | null) => pool.query(
  `UPDATE patient_itinerary_absence SET updated_by = 'e2e', substitute_worker_id = $2,
     substitute_application_id = (SELECT id FROM worker_job_applications WHERE worker_id = $2) WHERE id = $1`, [absenceId, workerId]);

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool; // the merge runs in this process
  coord = await staffAuth(`${TAG}-coord`, 'admin');
});
afterAll(async () => {
  await limparGuarda(pool, TAG).catch(() => undefined); // the suite setup truncates the rest
  await pool.end();
});

describe('GET: each caregiver sees only her own', () => {
  it('A and B each get exactly their notice, with the exact contract and nothing else of the patient', async () => {
    const [a, b] = [await scene(), await scene()];
    const [ofA, ofB] = [await mine(a.herUid), await mine(b.herUid)];
    expect(ofA).toEqual([{
      id: expect.any(String), kind: 'SHIFT_CHANGED', occurred_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), read: false,
      shift: { patient_first_name: NAME, weekday: 1, on_date: null, times: [{ starts_at: '08:00', ends_at: '12:00', valid_from: await somaDias(pool, a.hoje, -120), valid_to: null }] },
    }]);
    expect(ofB).toHaveLength(1);
    expect(ofB[0].id).not.toBe(ofA[0].id);
  });

  it('newest first; a shift taken from her stays in the list with no times', async () => {
    const s = await scene();
    await openAbsence(pool, s);
    const [byDate, byWeekday] = await mine(s.herUid);
    expect([byDate.shift, byWeekday.shift?.weekday]).toEqual([{ patient_first_name: NAME, weekday: null, on_date: s.date, times: [] }, 1]);
    await end(s);
    expect((await mine(s.herUid)).map((n) => n.shift?.times)).toEqual([[], []]);
  });

  it('the substitute sees the shift of that date; swapped or removed, she still sees the notice, with no times', async () => {
    const s = await scene();
    const [s1, s2] = [await newSubstitute(s), await newSubstitute(s)];
    const absenceId = await openAbsence(pool, s, s1.id);
    const timesOf = async (uid: string) => (await mine(uid)).map((n) => n.shift?.times);
    const onThatDay = [{ starts_at: '08:00', ends_at: '12:00', valid_from: s.date, valid_to: s.date }];
    expect(await timesOf(s1.uid)).toEqual([onThatDay]);
    await setSubstitute(absenceId, s2.id);
    expect([await timesOf(s1.uid), await timesOf(s2.uid)]).toEqual([[[]], [onThatDay]]);
    await setSubstitute(absenceId, null);
    expect([await timesOf(s1.uid), await timesOf(s2.uid)]).toEqual([[[]], [[]]]);
  });

  it('the answer of coordination, given in the real route of the panel, is one notice for her and none for the other caregiver', async () => {
    const [declined, released, other] = [await scene(), await scene(), await scene()];
    for (const s of [declined, released, other]) await clear(s.herId);
    const substitute = await newSubstitute(released);
    const answer = async (s: ShiftScene, decision: 'decline' | 'release', body?: unknown) => {
      const r = await http.post(`/api/admin/shift-change-requests/${await storeRequest(pool, s)}/${decision}`, body, coord);
      expect(r.status).toBe(200);
    };
    await answer(declined, 'decline');
    await answer(released, 'release', { reasonCode: 'INDISPONIBILIDADE_DE_HORARIO', substituteWorkerId: substitute.id });
    for (const [s, decision] of [[declined, 'DECLINED'], [released, 'RELEASED']] as const) {
      expect(await mine(s.herUid)).toEqual([{
        id: expect.any(String), kind: 'SHIFT_REQUEST_ANSWERED', occurred_at: expect.any(String), read: false,
        shift_request: { patient_first_name: NAME, on_date: s.date, starts_at: '08:00', ends_at: '12:00', decision },
      }]);
    }
    expect((await mine(substitute.uid)).map((n) => [n.kind, n.shift?.on_date])).toEqual([['SHIFT_CHANGED', released.date]]);
    expect(await mine(other.herUid)).toEqual([]);
  });

  it('a document notice shows the live state and disappears when the document is renewed', async () => {
    const s = await scene();
    await clear(s.herId);
    const [soon, renewed] = [await somaDias(pool, s.hoje, 10), await somaDias(pool, s.hoje, 400)];
    await pool.query(
      `INSERT INTO worker_documents (worker_id, criminal_record_expiry, document_validations) VALUES ($1, $2, '{"criminal_record":{"validatedBy":"e2e","validatedAt":"2026-01-01T00:00:00Z"}}')
       ON CONFLICT (worker_id) DO UPDATE SET criminal_record_expiry = EXCLUDED.criminal_record_expiry, document_validations = EXCLUDED.document_validations`, [s.herId, soon]);
    await pool.query(`SELECT fn_worker_notice_document($1, 'criminal_record', $2)`, [s.herId, soon]);
    expect(await mine(s.herUid)).toEqual([{
      id: expect.any(String), kind: 'DOCUMENT_EXPIRING', occurred_at: expect.any(String), read: false,
      document: { type: 'criminal_record', expires_on: soon, status: 'EXPIRING_SOON' },
    }]);
    await pool.query(`UPDATE worker_documents SET criminal_record_expiry = $2 WHERE worker_id = $1`, [s.herId, renewed]);
    expect(await mine(s.herUid)).toEqual([]);
  });

  it('a failure of the database is a 500, never an empty list, and its text does not come back', async () => {
    const s = await scene();
    await pool.query('ALTER TABLE worker_notices RENAME TO worker_notices_away');
    try {
      const r = await list(s.herUid);
      expect([r.status, r.data]).toEqual([500, { success: false, error: 'Internal server error' }]);
    } finally {
      await pool.query('ALTER TABLE worker_notices_away RENAME TO worker_notices');
    }
    expect(await mine(s.herUid)).toHaveLength(1);
  });
});

describe('PUT: marking as read', () => {
  it('one: 204, again 204, and the list shows it read', async () => {
    const s = await scene();
    const [n] = await mine(s.herUid);
    for (let i = 0; i < 2; i += 1) expect((await markOne(s.herUid, n.id, { occurred_at: n.occurred_at })).status).toBe(204);
    expect(await mine(s.herUid)).toEqual([{ ...n, read: true }]);
  });

  it('the notice of someone else is the very same 404 as an unknown id, and stays unread', async () => {
    const [a, b] = [await scene(), await scene()];
    const [ofB] = await mine(b.herUid);
    const [foreign, unknown] = [await markOne(a.herUid, ofB.id, { occurred_at: ofB.occurred_at }), await markOne(a.herUid, randomUUID(), { occurred_at: ofB.occurred_at })];
    expect([foreign.status, foreign.data]).toEqual([404, { code: 'NOTICE_NOT_FOUND' }]);
    expect([unknown.status, unknown.data]).toEqual([foreign.status, foreign.data]);
    expect((await markAll(a.herUid, pairs([ofB]))).status).toBe(204);
    expect(await mine(b.herUid)).toEqual([ofB]);
  });

  it('all: the pairs exactly as listed mark every one', async () => {
    const s = await scene();
    await openAbsence(pool, s);
    const before = await mine(s.herUid);
    expect(before).toHaveLength(2);
    expect((await markAll(s.herUid, pairs(before))).status).toBe(204);
    expect((await mine(s.herUid)).map((n) => n.read)).toEqual([true, true]);
  });

  it('what changed, or was born, after the screen was drawn stays unread, in both routes', async () => {
    const s = await scene();
    const onScreen = await mine(s.herUid);
    await openAbsence(pool, s); // a new notice
    await end(s); // the notice she had on screen moves
    expect((await markAll(s.herUid, pairs(onScreen))).status).toBe(204);
    expect((await markOne(s.herUid, onScreen[0].id, { occurred_at: onScreen[0].occurred_at })).status).toBe(204);
    const after = await mine(s.herUid);
    expect(after).toHaveLength(2);
    expect(after.every((n) => !n.read)).toBe(true);
    expect(after.find((n) => n.id === onScreen[0].id)?.occurred_at).not.toBe(onScreen[0].occurred_at);
  });

  it('the same person with two tokens: read in one, read in the other', async () => {
    const s = await scene();
    const other = tag();
    await absorbIntoNewAccount(pool, s.herId, other);
    const seen = await mine(s.herUid);
    expect(seen).toHaveLength(1);
    expect((await markAll(s.herUid, pairs(seen))).status).toBe(204);
    expect(await mine(other)).toEqual([{ ...seen[0], read: true }]);
  });
});

describe('refusals', () => {
  it('400 for anything outside the contract: an id of a caregiver, no item, 201 items, a broken id or time', async () => {
    const s = await scene();
    const [n] = await mine(s.herUid);
    const ok = { occurred_at: n.occurred_at };
    const refused = [
      await list(s.herUid, { worker_id: s.herId }),
      await markOne(s.herUid, n.id, { ...ok, worker_id: s.herId }),
      await markOne(s.herUid, n.id, {}),
      await markOne(s.herUid, n.id, { occurred_at: 'yesterday' }),
      await markOne(s.herUid, 'not-a-uuid', ok),
      await http.put(`${ROUTE}/${n.id}/read`, ok, { ...as(s.herUid), params: { worker_id: s.herId } }),
      await markAll(s.herUid, []),
      await markAll(s.herUid, Array.from({ length: 201 }, () => ({ id: randomUUID(), ...ok }))),
      await markAll(s.herUid, [{ id: n.id, ...ok, worker_id: s.herId }]),
      await http.put(`${ROUTE}/read`, { items: pairs([n]), worker_id: s.herId }, as(s.herUid)),
    ];
    expect(refused.map((r) => [r.status, r.data.code])).toEqual(refused.map(() => [400, 'INVALID_REQUEST']));
    expect((await mine(s.herUid))[0].read).toBe(false);
  });

  it('401 with no token and 403 for a disabled account (ACCOUNT_INACTIVE) and for an unknown one (refused by the policy), in the three routes', async () => {
    const s = await scene();
    const [n] = await mine(s.herUid);
    await setWorkerStatusForTest(pool, s.herId, 'DISABLED');
    const one = { occurred_at: n.occurred_at };
    const three = (config: object) => Promise.all([http.get(ROUTE, config), http.put(`${ROUTE}/${n.id}/read`, one, config), http.put(`${ROUTE}/read`, { items: pairs([n]) }, config)]);
    expect((await three({})).map((r) => r.status)).toEqual([401, 401, 401]);
    const answers = async (uid: string) => (await three(as(uid))).map((r) => [r.status, r.data]);
    expect(await answers(s.herUid)).toEqual([1, 2, 3].map(() => [403, { code: 'ACCOUNT_INACTIVE' }]));
    expect(await answers(tag())).toEqual([1, 2, 3].map(() => [403, { success: false, error: 'Access denied', reason: 'Negado (sem recurso)' }]));
  });
});
