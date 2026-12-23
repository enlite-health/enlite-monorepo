/**
 * shift-change-requests-admin.e2e.test.ts @integration (spec 133, phase 7, W5)
 *
 * Coordination's three routes over HTTP: real app, real database, synthetic data. Attendance is the `attendance-stub`
 * (docker-compose.attendance-stub.yml), reached through the app's own HTTP reader. "Attendance down" is in the unit test: the stub is one for the
 * whole suite. The cell is proved on the same routes mounted with the engine on, because the API of the job does not enforce it.
 */
import axios, { type AxiosResponse } from 'axios';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { occurrenceIdOf } from '../../src/modules/case/infrastructure/WorkerItineraryReader';
import { QUEUE_PAGE_SIZE } from '../../src/modules/case/infrastructure/PgShiftChangeRequestRepository';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { ATTENDANCE_STUB_URL } from './helpers/caracterizacaoL1';
import { garantirCelula, grupoComCelulas, limparIamFixtures, montarAppDeFamilia, TENANT_E2E, tokenMock, type AppDeFamilia } from './helpers/permissionFamilyHarness';
import { limparGuarda } from './helpers/seedDailyReport092';
import { novoSelecionado, somaDias } from './helpers/seedItinerarioB2';
import { absorbIntoNewAccount, openAbsence, SHIFT_CHANGE_TABLE, shiftScene, storeRequest, written, type ShiftScene } from './helpers/shiftChange133';
import { staffAuth } from './helpers/staffAuth';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `scrad${Date.now()}`;
const ROUTE = '/api/admin/shift-change-requests';
const MARK = 'FREE-TEXT-MARK-133';
const REASON = 'INDISPONIBILIDADE_DE_HORARIO';
const ROLES = ['titular', 'substitute'] as const;

const http = axios.create({ baseURL: API_URL, validateStatus: () => true });
let pool: Pool;
let coord: { headers: { Authorization: string }; uid: string };
let seq = 0;
const tag = () => `${TAG}-${(seq += 1)}x`;
const scene = (as: ShiftScene['as'], when?: 'future' | 'today') => shiftScene(pool, tag(), as, when);

const release = (id: string, over: Record<string, unknown> = {}) =>
  http.post(`${ROUTE}/${id}/release`, { reasonCode: REASON, substituteWorkerId: null, ...over }, coord);
const decline = (id: string) => http.post(`${ROUTE}/${id}/decline`, undefined, coord);
const queue = async (params: Record<string, string> = {}) => {
  const r = await http.get(ROUTE, { ...coord, params: { country: 'AR', ...params } });
  expect(r.status).toBe(200);
  return r.data.data as { country: string; countries: string[]; items: Array<Record<string, unknown>>; nextCursor: string | null };
};
const answered = (r: AxiosResponse) => [r.status, r.data.code];
const setPresence = (occurrenceId: string, status: string) => axios.put(`${ATTENDANCE_STUB_URL}/_presence/${occurrenceId}`, { status });
const occurrenceOf = (s: ShiftScene, workerId = s.herId) => occurrenceIdOf(s.slotId, s.date, workerId);

const asCaregiver = (uid: string) => ({ headers: { Authorization: tokenMock(uid, 'worker', 'AR') } });
/** Whether her app still shows this (future) shift. */
async function standingShift(s: ShiftScene): Promise<boolean> {
  const r = await http.get('/api/workers/me/itinerary', asCaregiver(s.herUid));
  expect(r.status).toBe(200);
  const items = r.data.items as Array<{ occurrence_id: string }>;
  expect(Array.isArray(items)).toBe(true);
  return items.some((i) => i.occurrence_id === occurrenceOf(s));
}
/** Runs `act`, which must be refused with `expected`, and proves that nothing changed. */
async function refused(s: ShiftScene, act: () => Promise<AxiosResponse>, expected: [number, string]): Promise<void> {
  const before = await written(pool, s);
  expect(answered(await act())).toEqual(expected);
  expect(await written(pool, s)).toEqual(before);
}

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool; // the merge and the mounted routes run in this process
  coord = await staffAuth(`${TAG}-coord`, 'admin');
});
afterAll(async () => {
  await limparGuarda(pool, TAG).catch(() => undefined); // the suite setup truncates the rest
  await pool.end();
});

describe('release', () => {
  it('titular: one absence, the change log, the answer, and the shift leaves her app', async () => {
    const s = await scene('titular');
    const id = await storeRequest(pool, s);
    expect(await standingShift(s)).toBe(true);
    const r = await release(id);
    expect([r.status, r.data]).toEqual([200, { success: true, data: { id, status: 'RELEASED' } }]);
    const { absences, log, answers } = await written(pool, s);
    const absenceId = (absences as Array<{ id: string }>)[0].id;
    expect(absences).toEqual([{ id: absenceId, substitute_worker_id: null, cancelled: false, reason_code: REASON }]);
    expect(log).toEqual([{ kind: 'ABSENCE', outgoing_worker_id: s.herId, incoming_worker_id: null, absence_id: absenceId, effective_date: s.date, reason_code: REASON, created_by: coord.uid }]);
    expect(answers).toEqual([{ id, decision: 'RELEASED', decided_by: coord.uid, absence_id: absenceId }]);
    expect(await standingShift(s)).toBe(false);
  });

  it('titular with somebody covering: the substitute enters in the same answer', async () => {
    const s = await scene('titular');
    const cover = await novoSelecionado(pool, s, tag());
    expect((await release(await storeRequest(pool, s), { substituteWorkerId: cover })).status).toBe(200);
    expect((await written(pool, s)).absences).toEqual([expect.objectContaining({ substitute_worker_id: cover })]);
  });

  it('substitute: she leaves, her reason goes to the change log, and the reason of the absence stays the titular\'s', async () => {
    const s = await scene('substitute');
    const id = await storeRequest(pool, s);
    expect(await standingShift(s)).toBe(true);
    expect((await release(id)).status).toBe(200);
    const { absences, log, answers } = await written(pool, s);
    expect(absences).toEqual([{ id: s.absenceId, substitute_worker_id: null, cancelled: false, reason_code: 'OTHER' }]);
    expect(log).toEqual([{ kind: 'SUBSTITUTE_CANCELLED', outgoing_worker_id: s.herId, incoming_worker_id: null, absence_id: s.absenceId, effective_date: s.date, reason_code: REASON, created_by: coord.uid }]);
    expect(answers).toEqual([{ id, decision: 'RELEASED', decided_by: coord.uid, absence_id: s.absenceId }]);
    expect(await standingShift(s)).toBe(false);
  });

  it.each(ROLES)('%s: no reason, or one outside the catalog, is 422 and nothing is written', async (as) => {
    const s = await scene(as);
    const id = await storeRequest(pool, s);
    await refused(s, () => release(id, { reasonCode: undefined }), [422, 'REASON_REQUIRED']);
    await refused(s, () => release(id, { reasonCode: 'NOT_IN_THE_CATALOG' }), [422, 'REASON_INVALID']);
  });

  it.each(ROLES)('%s: the author of the request as the substitute is 422 and nothing is written', async (as) => {
    const s = await scene(as);
    const id = await storeRequest(pool, s);
    await refused(s, () => release(id, { substituteWorkerId: s.herId }), [422, 'substitute_is_requester']);
  });

  it('400 for a key outside the contract or without substituteWorkerId, and what was sent does not come back', async () => {
    const s = await scene('titular');
    const id = await storeRequest(pool, s);
    for (const over of [{ comment: MARK }, { [MARK]: 1 }, { substituteWorkerId: undefined }]) await refused(s, () => release(id, over), [400, 'INVALID_BODY']);
    const r = await http.post(`${ROUTE}/${id}/decline`, { comment: MARK }, coord);
    expect([r.status, r.data]).toEqual([400, { success: false, code: 'INVALID_BODY' }]);
    expect((await written(pool, s)).answers).toEqual([expect.objectContaining({ decision: null })]);
  });
});

describe('decline', () => {
  it('writes only the answer: the shift stays', async () => {
    const s = await scene('titular');
    const id = await storeRequest(pool, s);
    const r = await decline(id);
    expect([r.status, r.data]).toEqual([200, { success: true, data: { id, status: 'DECLINED' } }]);
    expect(await written(pool, s)).toEqual({ absences: [], log: [], answers: [{ id, decision: 'DECLINED', decided_by: coord.uid, absence_id: null }] });
    expect(await standingShift(s)).toBe(true);
  });

  it('two simultaneous answers: one success and one 409, and one absence at most', async () => {
    for (const second of [release, decline]) {
      const s = await scene('titular');
      const id = await storeRequest(pool, s);
      const both = await Promise.all([release(id), second(id)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(both.find((r) => r.status === 409)?.data.code).toBe('shift_change_already_decided');
      const { absences, answers } = await written(pool, s);
      expect(absences).toHaveLength((answers as Array<{ decision: string }>)[0].decision === 'RELEASED' ? 1 : 0);
    }
  });
});

describe('a request that is no longer open', () => {
  const lapsed: [number, string] = [409, 'shift_change_request_lapsed'];
  const both = async (s: ShiftScene, id: string, expected = lapsed) => {
    await refused(s, () => decline(id), expected);
    await refused(s, () => release(id), expected);
  };

  it('after the start', async () => {
    const s = await scene('titular');
    await both(s, await storeRequest(pool, { ...s, date: s.onDate }));
  });

  it('after the shift was cancelled; when it comes back, the request can be answered again', async () => {
    const s = await scene('titular');
    const id = await storeRequest(pool, s);
    const absenceId = await openAbsence(pool, s);
    await both(s, id);
    await pool.query(`UPDATE patient_itinerary_absence SET cancelled_at = now(), cancelled_by = 'e2e', updated_by = 'e2e' WHERE id = $1`, [absenceId]);
    expect((await decline(id)).status).toBe(200);
  });

  it('after a newer request replaced it', async () => {
    const s = await scene('titular');
    const id = await storeRequest(pool, s);
    await pool.query(`UPDATE ${SHIFT_CHANGE_TABLE} SET replaced_at = now() WHERE id = $1`, [id]);
    await both(s, id);
  });

  it('already answered, and unknown', async () => {
    const s = await scene('titular');
    const id = await storeRequest(pool, s);
    await decline(id);
    await both(s, id, [409, 'shift_change_already_decided']);
    await both(s, randomUUID(), [404, 'NOT_FOUND']);
  });
});

describe('check-in of the shift', () => {
  const asked = async (): Promise<string[]> =>
    (await axios.get<Array<{ occurrence_ids?: string[] }>>(`${ATTENDANCE_STUB_URL}/_requests`)).data.flatMap((r) => r.occurrence_ids ?? []);

  it.each(ROLES)('%s, today, with a check-in: 409 and nothing is written', async (as) => {
    const s = await scene(as, 'today');
    const id = await storeRequest(pool, s);
    await setPresence(occurrenceOf(s), 'OPEN');
    await refused(s, () => release(id), [409, 'CHECK_IN_ALREADY_REGISTERED']);
  });

  it.each(ROLES)('%s, today, without a check-in: releases, with no warning', async (as) => {
    const s = await scene(as, 'today');
    const id = await storeRequest(pool, s);
    await setPresence(occurrenceOf(s), 'NONE');
    const r = await release(id);
    expect([r.status, r.data.data]).toEqual([200, { id, status: 'RELEASED' }]);
    expect(await asked()).toContain(occurrenceOf(s)); // control: the stub does record what it is asked
  });

  it('today, with the check-in under the account she had before a merge: 409', async () => {
    const s = await scene('titular', 'today');
    const id = await storeRequest(pool, s);
    const survivorId = await absorbIntoNewAccount(pool, s.herId, `${tag()}-survivor`);
    await setPresence(occurrenceOf(s, survivorId), 'NONE');
    await setPresence(occurrenceOf(s), 'CLOSED');
    await refused(s, () => release(id), [409, 'CHECK_IN_ALREADY_REGISTERED']);
    await setPresence(occurrenceOf(s), 'NONE'); // control: only the check-in was in the way
    expect((await release(id)).status).toBe(200);
  });

  it('a future shift releases without asking attendance', async () => {
    const s = await scene('titular');
    await setPresence(occurrenceOf(s), 'OPEN');
    expect((await release(await storeRequest(pool, s))).status).toBe(200);
    expect(await asked()).not.toContain(occurrenceOf(s));
  });
});

describe('queue', () => {
  it('has exactly the fields of the contract, and each request is in its filter only', async () => {
    await pool.query(`DELETE FROM ${SHIFT_CHANGE_TABLE}`); // the queue is per country: start from a known set
    const s = await scene('titular');
    const base64 = (text: string) => Buffer.from(text).toString('base64'); // the cipher of the test mode
    await pool.query(`UPDATE workers SET first_name_encrypted = $2, last_name_encrypted = $3 WHERE id = $1`, [s.herId, base64('Fulana'), base64('Sintética')]);
    const replaced = await storeRequest(pool, s);
    await pool.query(`UPDATE ${SHIFT_CHANGE_TABLE} SET replaced_at = now() WHERE id = $1`, [replaced]);
    const open = await storeRequest(pool, s);
    const started = await storeRequest(pool, { ...s, date: s.onDate });
    const other = await scene('titular');
    const declined = await storeRequest(pool, other);
    await decline(declined);

    const page = await queue();
    expect(page).toEqual({
      country: 'AR', countries: ['AR', 'BR'], nextCursor: null,
      items: [{
        id: open, workerId: s.herId, workerName: 'Fulana Sintética', caseNumber: null, patientId: s.patientId, serviceId: s.serviceId, onDate: s.date, startTime: '08:00',
        endTime: '12:00', kind: 'CANCEL', receivedAt: expect.any(String), status: 'OPEN', lapsedCause: null, decidedAt: null,
      }],
    });
    const lapsed = (await queue({ filter: 'lapsed' })).items;
    expect(lapsed.map((i) => [i.id, i.status, i.lapsedCause])).toEqual([[started, 'LAPSED', 'SHIFT_STARTED']]);
    const decided = (await queue({ filter: 'decided' })).items;
    expect(decided.map((i) => [i.id, i.status, i.decidedAt])).toEqual([[declined, 'DECLINED', expect.any(String)]]);
    expect((await queue({ country: 'BR' })).items).toEqual([]);
  });

  it('a page with nothing of the filter still has a cursor, and following it reaches the item', async () => {
    await pool.query(`DELETE FROM ${SHIFT_CHANGE_TABLE}`);
    const s = await scene('titular');
    // A full page of nearer shifts that are not hers: read as unanswered, derived as lapsed.
    await pool.query(
      `INSERT INTO ${SHIFT_CHANGE_TABLE} (id, worker_id, slot_id, on_date, kind, device_submitted_at, app_version)
       SELECT gen_random_uuid(), $1, $2, $3::date + 7 * i, 'CANCEL', now(), '1.2.3' FROM generate_series(0, $4::int - 1) i`,
      [await novoSelecionado(pool, s, tag()), s.slotId, s.date, QUEUE_PAGE_SIZE]);
    const id = await storeRequest(pool, { ...s, date: await somaDias(pool, s.date, 7 * QUEUE_PAGE_SIZE) });
    const first = await queue();
    expect([first.items, typeof first.nextCursor]).toEqual([[], 'string']);
    const second = await queue({ cursor: first.nextCursor as string });
    expect([second.items.map((i) => i.id), second.nextCursor]).toEqual([[id], null]);
    expect((await queue({ filter: 'lapsed' })).items.every((i) => i.lapsedCause === 'SHIFT_NO_LONGER_HERS')).toBe(true);
  });

  it.each([['filter', 'all'], ['cursor', '2027-02-30_x'], ['cursor', `2027-02-30_${randomUUID()}`], ['other', '1']])('400 for %s=%s', async (key, value) => {
    expect(answered(await http.get(ROUTE, { ...coord, params: { [key]: value } }))).toEqual([400, 'INVALID_QUERY']);
  });
});

describe('who may answer', () => {
  const actors = {
    without: { uid: `${TAG}-without`, cells: [['patient_services', 'read']], countries: ['AR'] },
    with: { uid: `${TAG}-with`, cells: [['patient_itinerary', 'update']], countries: ['AR'] },
    abroad: { uid: `${TAG}-abroad`, cells: [['patient_itinerary', 'update']], countries: ['BR'] },
    nowhere: { uid: `${TAG}-nowhere`, cells: [['patient_itinerary', 'update']], countries: [] },
  } as const;
  const all = Object.values(actors);
  const fixtures = { uids: all.map((a) => a.uid), grupos: all.map((a) => a.uid) };
  const previousEnv = { ...process.env };
  let app: AppDeFamilia;
  const createdCells: Array<readonly [string, string]> = [];

  const three = async (actor: keyof typeof actors, declineId: string, releaseId: string): Promise<AxiosResponse[]> => {
    const config = { headers: { Authorization: tokenMock(actors[actor].uid) }, validateStatus: () => true };
    return [
      await axios.get(`${app.url}${ROUTE}`, config),
      await axios.post(`${app.url}${ROUTE}/${declineId}/decline`, undefined, config),
      await axios.post(`${app.url}${ROUTE}/${releaseId}/release`, { reasonCode: REASON, substituteWorkerId: null }, config),
    ];
  };

  beforeAll(async () => {
    Object.assign(process.env, { USE_MOCK_AUTH: 'true', PERMISSION_ENGINE_ENABLED: 'true', PERMISSION_ENFORCED_ROUTES: 'admin.patients', PERMISSION_CACHE_TTL_MS: '0', DATABASE_URL });
    // The job does not sync the catalog: what this file creates, it also removes.
    for (const [resource, action] of [...actors.without.cells, ...actors.with.cells]) {
      if ((await garantirCelula(pool, { resource, action, category: 'Pacientes' })).criada) createdCells.push([resource, action]);
    }
    for (const a of all) {
      await pool.query(
        `INSERT INTO users (firebase_uid, email, display_name, role, status, is_active, tenant_id) VALUES ($1, $2, 'QA', 'admin', 'ACTIVE', true, $3)`,
        [a.uid, `${a.uid}@e2e.local`, TENANT_E2E]);
      await grupoComCelulas(pool, { nome: a.uid, uid: a.uid, celulas: a.cells.map(([r, x]) => [r, x]), paises: [...a.countries] });
    }
    const { createAdminShiftChangeRequestRoutes } = await import('../../src/modules/case/interfaces/routes/adminShiftChangeRequestRoutes');
    const { ShiftChangeReviewController } = await import('../../src/modules/case/interfaces/controllers/ShiftChangeReviewController');
    app = await montarAppDeFamilia({
      enforcedRoutes: 'admin.patients',
      montarRotas: ({ app: express, auth, permissions }) => express.use('/api/admin', createAdminShiftChangeRequestRoutes(new ShiftChangeReviewController(), auth, permissions)),
    });
  });
  afterAll(async () => {
    await app?.fechar();
    await limparIamFixtures(pool, fixtures);
    for (const cell of createdCells) await pool.query(`DELETE FROM iam.permissions WHERE resource = $1 AND action = $2`, [...cell]);
    process.env = previousEnv;
  });

  it('without the cell the three routes are 403; another country is 404 or an empty queue; with the cell and the country the three pass', async () => {
    const [a, b] = [await scene('titular'), await scene('titular')];
    const ids = [await storeRequest(pool, a), await storeRequest(pool, b)] as const;
    const before = [await written(pool, a), await written(pool, b)];
    expect((await three('without', ...ids)).map((r) => r.status)).toEqual([403, 403, 403]);
    const nowhere = await three('nowhere', ...ids);
    expect(nowhere.map(answered)).toEqual(Array(3).fill([403, 'COUNTRY_SCOPE_REQUIRED']));
    const abroad = await three('abroad', ...ids);
    expect([abroad[0].data.data.countries, abroad[0].data.data.items]).toEqual([['BR'], []]);
    expect(abroad.slice(1).map(answered)).toEqual(Array(2).fill([404, 'NOT_FOUND']));
    expect([await written(pool, a), await written(pool, b)]).toEqual(before);
    expect((await three('with', ...ids)).map((r) => r.status)).toEqual([200, 200, 200]);
  });

  it('401 without a token', async () => {
    expect((await http.get(ROUTE)).status).toBe(401);
    expect((await http.post(`${ROUTE}/${randomUUID()}/decline`)).status).toBe(401);
  });
});
