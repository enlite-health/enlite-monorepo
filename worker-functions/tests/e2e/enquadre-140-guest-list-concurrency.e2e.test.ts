/**
 * enquadre-140-guest-list-concurrency.e2e.test.ts — spec 140 CA-3 / RF-5 / RF-6 against REAL Postgres: the real
 * `EnquadreEventMutations` and the real `AdmissionCalendarService`; only Google is fake (`global.fetch` and the DWD token).
 * Synthetic data (`@example.test`, is_test). Kills: swallowing the calendar error (the person stays in the database) and
 * removing the event row lock (the second recruiter computes the list without the first one, and one guest is lost).
 */
jest.mock('../../src/modules/matching/infrastructure/GoogleCalendarEventFinder', () => ({ getAccessToken: jest.fn(async () => 'fake-token') }));

import { Pool } from 'pg';
import { AdmissionCalendarService } from '../../src/modules/matching/infrastructure/AdmissionCalendarService';
import { EnquadreEventMutations } from '../../src/modules/matching/application/EnquadreEventMutations';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const HOST = `host.e2e140.${RUN}@example.test`;
const ACTOR = { uid: 'uid-e2e-140', cells: null };

describe('enquadre guest list — two recruiters and a failing calendar (spec 140)', () => {
  const realFetch = global.fetch;
  let pool: Pool;
  let vacancyId: string;
  let patientId: string;
  let eventId: string;
  let mutations: EnquadreEventMutations;
  const workers: Array<{ id: string; email: string }> = [];

  // Fake Google: one event, versioned by etag, refusing a stale If-Match.
  let version = 1;
  let attendees: Array<{ email: string }> = [{ email: HOST }];
  let reads = 0;
  let alwaysConflict = false;
  let firstWrite: (() => Promise<void>) | undefined;
  const respond = (status: number, body: unknown = {}) => ({ ok: status < 300, status, json: async () => body }) as Response;

  async function fakeGoogle(_url: unknown, init: RequestInit = {}): Promise<Response> {
    if (init.method !== 'PATCH') {
      reads += 1;
      return respond(200, { etag: `"v${version}"`, status: 'confirmed', attendees: structuredClone(attendees) });
    }
    const hold = firstWrite;
    firstWrite = undefined;
    await hold?.();
    const ifMatch = (init.headers as Record<string, string>)['If-Match'];
    if (alwaysConflict || (ifMatch && ifMatch !== `"v${version}"`)) return respond(412);
    attendees = (JSON.parse(init.body as string) as { attendees: Array<{ email: string }> }).attendees;
    version += 1;
    return respond(200);
  }

  const activeIds = async (): Promise<string[]> =>
    (await pool.query(`SELECT worker_id FROM enquadre_event_participants WHERE event_id = $1 AND released_at IS NULL`, [eventId]))
      .rows.map((r) => r.worker_id as string).sort();

  /** True once some backend is waiting for the event row lock. */
  async function lockWaiter(): Promise<boolean> {
    const { rows } = await pool.query(
      `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%FROM enquadre_events%FOR UPDATE%'`,
    );
    return rows.length > 0;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
    global.fetch = fakeGoogle as typeof fetch;
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1,'Ficticia','Teste','AR',true) RETURNING id`,
      [`e2e-140-${RUN}`])).rows[0].id;
    vacancyId = (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number)
       VALUES ($1,$2,'SEARCHING',false,'AR',true,$3) RETURNING id`,
      [`QA 140 guests ${RUN}`, patientId, Math.floor(Math.random() * 1e6) + 940000000])).rows[0].id;
    eventId = (await pool.query(
      `INSERT INTO enquadre_events (job_posting_id, country, host_email, host_display_name, starts_at, ends_at, event_code, created_by_uid, calendar_event_id)
       VALUES ($1,'AR',$2,'Entrevistadora Uno', now() + interval '1 day', now() + interval '1 day 1 hour', $3, $4, $5) RETURNING id`,
      [vacancyId, HOST, `ENC-${RUN.slice(-6).toUpperCase()}`, ACTOR.uid, `evt-${RUN}`])).rows[0].id;
    for (let i = 1; i <= 3; i += 1) {
      const email = `worker${i}.e2e140.${RUN}@example.test`;
      const id = (await pool.query(
        `INSERT INTO workers (auth_uid, email, country, timezone, status, first_name_encrypted, last_name_encrypted, is_test)
         VALUES ($1,$2,'AR','America/Argentina/Buenos_Aires','REGISTERED','cipher','cipher',true) RETURNING id`,
        [`e2e140-${RUN}-${i}`, email])).rows[0].id;
      await completeWorkerProfile(pool, id, 'validated');
      await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1,$2,'COMPLETED','talentum')`, [id, vacancyId]);
      workers.push({ id, email });
    }
    mutations = new EnquadreEventMutations({
      db: pool,
      calendar: new AdmissionCalendarService({ NODE_ENV: 'production' }),
      env: { ENQUADRE_CALENDAR_ID_AR: 'cal-e2e140@example.test', ENQUADRE_GUEST_POLICY: 'all' },
      impersonateEmail: 'operacao@example.test',
      readEvent: async () => ({}) as never,
      pubsub: { publish: async () => null },
    });
  }, 60000);

  afterAll(async () => {
    global.fetch = realFetch;
    const ids = workers.map((w) => w.id);
    await pool.query(`DELETE FROM enquadre_event_participants WHERE job_posting_id = $1`, [vacancyId]);
    await pool.query(`DELETE FROM enquadre_events WHERE job_posting_id = $1`, [vacancyId]);
    await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id = $1`, [vacancyId]);
    await cleanWorkerProfile(pool, ids);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [ids]).catch(() => {});
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [vacancyId]).catch(() => {});
    await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]).catch(() => {});
    await pool.end();
  });

  it('the second recruiter waits for the event row lock and both people end up invited', async () => {
    let release!: () => void;
    let entered!: () => void;
    const inWrite = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    firstWrite = () => { entered(); return gate; };

    const first = mutations.addParticipants(vacancyId, eventId, [workers[0].id], ACTOR);
    await inWrite;
    const second = mutations.addParticipants(vacancyId, eventId, [workers[1].id], ACTOR);
    let waited = false;
    for (let i = 0; i < 100 && !waited && reads === 1; i += 1) {
      waited = await lockWaiter();
      if (!waited) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const readsWhileFirstOpen = reads;
    release();
    await Promise.all([first, second]);

    expect(attendees.map((a) => a.email).sort()).toEqual([HOST, workers[0].email, workers[1].email].sort());
    expect(await activeIds()).toEqual([workers[0].id, workers[1].id].sort());
    expect({ waited, readsWhileFirstOpen }).toEqual({ waited: true, readsWhileFirstOpen: 1 });
  });

  it('calendar refusing three times → CALENDAR_UPDATE_FAILED and the person is not in the database', async () => {
    const before = { db: await activeIds(), google: structuredClone(attendees) };
    reads = 0;
    alwaysConflict = true;
    await expect(mutations.addParticipants(vacancyId, eventId, [workers[2].id], ACTOR)).rejects.toMatchObject({ code: 'CALENDAR_UPDATE_FAILED' });
    expect(reads).toBe(3);
    expect(await activeIds()).toEqual(before.db);
    expect(attendees).toEqual(before.google);
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM enquadre_event_participants WHERE worker_id = $1`, [workers[2].id]);
    expect(rows[0].n).toBe(0);
  });
});
