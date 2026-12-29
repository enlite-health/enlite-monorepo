/**
 * enquadre-140-guest-reconcile.e2e.test.ts — spec 140 CA-13 / DF-11 against REAL Postgres: the real `ReconcileEnquadreGuests`,
 * `AdmissionCalendarService` and `EnquadreEventMutations`; only Google is fake (`global.fetch`, the DWD token and the listing).
 * Synthetic data (`@example.test`, is_test). Kills: treating a read error or a hidden worker as an empty list, sending only the
 * e-mails (the answers vanish), dropping the re-read under the event lock, and one import transaction for the whole batch.
 */
jest.mock('../../src/modules/matching/infrastructure/GoogleCalendarEventFinder', () => ({ getAccessToken: jest.fn(async () => 'fake-token') }));

import { Pool } from 'pg';
import { AdmissionCalendarService } from '../../src/modules/matching/infrastructure/AdmissionCalendarService';
import { EnquadreEventRepository } from '../../src/modules/matching/infrastructure/EnquadreEventRepository';
import { EnquadreEventMutations } from '../../src/modules/matching/application/EnquadreEventMutations';
import { ReconcileEnquadreGuests } from '../../src/modules/matching/application/ReconcileEnquadreGuests';
import { ImportCalendarRsvps } from '../../src/modules/matching/application/ImportCalendarRsvps';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const HOST = `host.e2e140rec.${RUN}@example.test`;
const CAL = `cal-rec-${RUN}@example.test`;
const ACTOR = { uid: 'uid-e2e-140', cells: null };
const ENV = { ENQUADRE_CALENDAR_ID_AR: CAL, ENQUADRE_GUEST_POLICY: 'allowlist:example.test' };

type Guest = { email: string; responseStatus?: string };
type FakeEvent = { status: string; attendees: Guest[]; attendeesOmitted?: boolean; version: number; broken?: boolean };
type Person = { id: string; email: string };
type Seeded = { eventId: string; vacancyId: string; calId: string };

describe('hourly guest correction (spec 140, CA-13) @integration', () => {
  const realFetch = global.fetch;
  let pool: Pool;
  let patientId: string;
  let seq = 0;
  const people: string[] = [];
  const vacancies: string[] = [];

  // Fake Google: the listing and the event GET/PATCH share this store.
  const google = new Map<string, FakeEvent>();
  let writes = 0;
  let listed = 0;
  let afterSnapshot: (() => Promise<unknown>) | undefined;
  const respond = (status: number, body: unknown = {}) => ({ ok: status < 300, status, json: async () => body }) as Response;

  async function fakeFetch(url: unknown, init: RequestInit = {}): Promise<Response> {
    const event = google.get(decodeURIComponent(new URL(String(url)).pathname.split('/').pop() as string));
    if (!event || event.broken) return respond(event ? 500 : 404);
    if (init.method !== 'PATCH') {
      return respond(200, { etag: `"v${event.version}"`, status: event.status, attendees: structuredClone(event.attendees) });
    }
    writes += 1;
    event.attendees = (JSON.parse(init.body as string) as { attendees: Guest[] }).attendees;
    event.version += 1;
    return respond(200);
  }

  const gateway = {
    listEvents: async () => {
      listed += 1;
      const events = [...google].map(([id, e]) => ({ id, status: e.status, attendees: structuredClone(e.attendees), attendeesOmitted: e.attendeesOmitted }));
      const hook = afterSnapshot;
      afterSnapshot = undefined;
      await hook?.();
      return { events };
    },
  };

  const repo = new EnquadreEventRepository();
  const calendar = new AdmissionCalendarService({ NODE_ENV: 'production' });
  const reconciler = (db: Pool = pool, env: Record<string, string> = ENV) =>
    new ReconcileEnquadreGuests({ db, gateway, calendar, env, impersonateEmail: 'operacao@example.test', repo });

  async function person(email?: string): Promise<Person> {
    seq += 1;
    const address = email ?? `w${seq}.e2e140rec.${RUN}@example.test`;
    const id = (await pool.query(
      `INSERT INTO workers (auth_uid, email, country, timezone, status, first_name_encrypted, last_name_encrypted, is_test)
       VALUES ($1,$2,'AR','America/Argentina/Buenos_Aires','REGISTERED','cipher','cipher',true) RETURNING id`,
      [`e2e140rec-${RUN}-${seq}`, address])).rows[0].id;
    people.push(id);
    return { id, email: address };
  }

  /** One vacancy + one future open event with these participants; Google starts with `attendees`. */
  async function seed(participants: Person[], attendees: Guest[] = [{ email: HOST }, ...participants.map((p) => ({ email: p.email }))]): Promise<Seeded> {
    seq += 1;
    const vacancyId = (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number)
       VALUES ($1,$2,'SEARCHING',false,'AR',true,$3) RETURNING id`,
      [`QA 140 reconcile ${RUN} ${seq}`, patientId, Math.floor(Math.random() * 1e6) + 960000000])).rows[0].id;
    vacancies.push(vacancyId);
    const calId = `evt-rec-${RUN}-${seq}`;
    const eventId = (await pool.query(
      `INSERT INTO enquadre_events (job_posting_id, country, host_email, host_display_name, starts_at, ends_at, event_code, created_by_uid, calendar_event_id)
       VALUES ($1,'AR',$2,'Entrevistadora Uno', now() + interval '1 day', now() + interval '1 day 1 hour', $3, $4, $5) RETURNING id`,
      [vacancyId, HOST, `ENC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`, ACTOR.uid, calId])).rows[0].id;
    for (const p of participants) {
      await pool.query(`INSERT INTO enquadre_event_participants (event_id, job_posting_id, worker_id, added_by_uid) VALUES ($1,$2,$3,$4)`,
        [eventId, vacancyId, p.id, ACTOR.uid]);
    }
    google.set(calId, { status: 'confirmed', attendees, version: 1 });
    return { eventId, vacancyId, calId };
  }

  const setEmail = (p: Person, email: string) => pool.query(`UPDATE workers SET email = $2 WHERE id = $1`, [p.id, email]);
  const guests = (s: Seeded) => (google.get(s.calId) as FakeEvent).attendees;
  const addresses = (s: Seeded) => guests(s).map((g) => g.email).sort();
  const row = async (s: Seeded, p: Person) =>
    (await pool.query(`SELECT worker_response, calendar_rsvp_seen FROM enquadre_event_participants WHERE event_id = $1 AND worker_id = $2`, [s.eventId, p.id])).rows[0];
  const nothing = { corrected: 0, skipped: 0, failed: 0 };

  async function wipe(): Promise<void> {
    await pool.query(`DELETE FROM enquadre_event_participants WHERE job_posting_id = ANY($1::uuid[])`, [vacancies]);
    await pool.query(`DELETE FROM enquadre_events WHERE job_posting_id = ANY($1::uuid[])`, [vacancies]);
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 6 });
    global.fetch = fakeFetch as typeof fetch;
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1,'Ficticia','Teste','AR',true) RETURNING id`,
      [`e2e-140rec-${RUN}`])).rows[0].id;
  });

  beforeEach(async () => {
    await wipe();
    google.clear();
    writes = 0;
    listed = 0;
    afterSnapshot = undefined;
  });

  afterEach(() => { jest.restoreAllMocks(); });

  afterAll(async () => {
    global.fetch = realFetch;
    await wipe();
    await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id = ANY($1::uuid[])`, [vacancies]);
    await cleanWorkerProfile(pool, people);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [people]).catch(() => {});
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [vacancies]).catch(() => {});
    await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]).catch(() => {});
    await pool.end();
  });

  it('a changed e-mail enters and the old one leaves; the others keep their answer, and the next import does not erase it', async () => {
    const [a, b] = [await person(), await person()];
    const s = await seed([a, b], [
      { email: HOST, responseStatus: 'accepted' },
      { email: a.email, responseStatus: 'accepted' },
      { email: b.email, responseStatus: 'declined' },
    ]);
    await pool.query(`UPDATE enquadre_event_participants SET worker_response = 'declined', worker_responded_at = now(), calendar_rsvp_seen = 'declined' WHERE event_id = $1 AND worker_id = $2`, [s.eventId, b.id]);
    const renamed = `renamed.${b.email}`;
    await setEmail(b, renamed);

    expect(await reconciler().execute(CAL)).toEqual({ ...nothing, corrected: 1 });

    expect(guests(s)).toEqual([
      { email: HOST, responseStatus: 'accepted' },
      { email: a.email, responseStatus: 'accepted' },
      { email: renamed },
    ]);
    guests(s)[2].responseStatus = 'needsAction';
    await new ImportCalendarRsvps(pool, gateway).execute(CAL);
    expect(await row(s, b)).toEqual({ worker_response: 'declined', calendar_rsvp_seen: 'needsAction' });
  });

  it('missing in Google is invited; released leaves; an event with no participants keeps only the host', async () => {
    const [a, gone, alone] = [await person(), await person(), await person()];
    const s = await seed([a, gone], [{ email: HOST }, { email: gone.email }]);
    await pool.query(`UPDATE enquadre_event_participants SET released_at = now(), release_kind = 'removed' WHERE event_id = $1 AND worker_id = $2`, [s.eventId, gone.id]);
    const empty = await seed([], [{ email: HOST }, { email: alone.email }]);

    expect(await reconciler().execute(CAL)).toEqual({ ...nothing, corrected: 2 });

    expect(addresses(s)).toEqual([HOST, a.email].sort());
    expect(addresses(empty)).toEqual([HOST]);
  });

  it('same list (case and spaces aside): 0 writes and no locking transaction', async () => {
    const a = await person();
    await seed([a], [{ email: ` ${HOST.toUpperCase()} ` }, { email: a.email.toUpperCase() }]);
    const lock = jest.spyOn(repo, 'lockEvent');
    const write = jest.spyOn(calendar, 'setEventAttendees');

    expect(await reconciler().execute(CAL)).toEqual(nothing);

    expect([lock.mock.calls.length, write.mock.calls.length, writes]).toEqual([0, 0, 0]);
  });

  it('absent from the listing, cancelled in Google or attendeesOmitted: skipped, 0 writes', async () => {
    const [absent, cancelled, omitted] = [await seed([await person()], []), await seed([await person()], []), await seed([await person()], [])];
    google.delete(absent.calId);
    (google.get(cancelled.calId) as FakeEvent).status = 'cancelled';
    (google.get(omitted.calId) as FakeEvent).attendeesOmitted = true;
    const lock = jest.spyOn(repo, 'lockEvent');

    expect(await reconciler().execute(CAL)).toEqual({ ...nothing, skipped: 3 });

    expect([lock.mock.calls.length, writes]).toEqual([0, 0]);
  });

  it('database read error: nothing is read from Google and nothing is written', async () => {
    await seed([await person()], [{ email: HOST }]);
    jest.spyOn(repo, 'listUpcomingGuests').mockRejectedValueOnce(new Error('db down'));
    await expect(reconciler().execute(CAL)).rejects.toThrow('db down');
    expect([listed, writes]).toEqual([0, 0]);
  });

  it('database error on the re-read under the lock: 0 writes, the event counts as failed', async () => {
    const [a, b] = [await person(), await person()];
    await seed([a, b], [{ email: HOST }, { email: a.email }]);
    jest.spyOn(repo, 'listActiveGuests').mockRejectedValueOnce(new Error('db down'));
    expect(await reconciler().execute(CAL)).toEqual({ ...nothing, failed: 1 });
    expect(writes).toBe(0);
  });

  it('Google listing error: 0 writes', async () => {
    await seed([await person()], [{ email: HOST }]);
    afterSnapshot = async () => { throw new Error('google down'); };
    await expect(reconciler().execute(CAL)).rejects.toThrow('google down');
    expect(writes).toBe(0);
  });

  it('past, closed and cancelled enquadres are untouched', async () => {
    const [past, closed, cancelled] = [await seed([await person()], []), await seed([await person()], []), await seed([await person()], [])];
    await pool.query(`UPDATE enquadre_events SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour' WHERE id = $1`, [past.eventId]);
    await pool.query(`UPDATE enquadre_events SET status = 'closed', closed_at = now(), closed_by_uid = $2 WHERE id = $1`, [closed.eventId, ACTOR.uid]);
    await pool.query(`UPDATE enquadre_events SET status = 'cancelled', cancelled_at = now(), cancelled_by_uid = $2 WHERE id = $1`, [cancelled.eventId, ACTOR.uid]);

    expect(await reconciler().execute(CAL)).toEqual(nothing);

    expect(writes).toBe(0);
  });

  it('cancelled by a recruiter between the two reads: not written', async () => {
    const s = await seed([await person()], [{ email: HOST }]);
    afterSnapshot = () =>
      pool.query(`UPDATE enquadre_events SET status = 'cancelled', cancelled_at = now(), cancelled_by_uid = $2 WHERE id = $1`, [s.eventId, ACTOR.uid]);
    expect(await reconciler().execute(CAL)).toEqual({ ...nothing, skipped: 1 });
    expect(writes).toBe(0);
  });

  it('started between the two reads: not written', async () => {
    const s = await seed([await person()], [{ email: HOST }]);
    afterSnapshot = () =>
      pool.query(`UPDATE enquadre_events SET starts_at = now() - interval '1 minute' WHERE id = $1`, [s.eventId]);
    expect(await reconciler().execute(CAL)).toEqual({ ...nothing, skipped: 1 });
    expect(writes).toBe(0);
  });

  it.each([
    ['refused by the guest policy', `someone.${RUN}@outside.test`, ENV.ENQUADRE_GUEST_POLICY],
    ['invalid', `not-an-email-${RUN}`, 'all'], // production policy: the format check is the only barrier
  ])('new e-mail %s: the event is not written and the old guest stays', async (_name, bad, policy) => {
    const [a, b] = [await person(), await person()];
    const s = await seed([a, b]);
    const before = structuredClone(guests(s));
    await setEmail(b, `${seq}-${bad}`);

    expect(await reconciler(pool, { ...ENV, ENQUADRE_GUEST_POLICY: policy }).execute(CAL)).toEqual({ ...nothing, skipped: 1 });

    expect([writes, guests(s)]).toEqual([0, before]);
  });

  it('one event failing does not stop the others', async () => {
    const [broken, fine] = [await seed([await person()], [{ email: HOST }]), await seed([await person()], [{ email: HOST }])];
    (google.get(broken.calId) as FakeEvent).broken = true;
    expect(await reconciler().execute(CAL)).toEqual({ ...nothing, corrected: 1, failed: 1 });
    expect(guests(fine)).toHaveLength(2);
  });

  it('a recruiter adds a person between the first read and the write: both changes stay', async () => {
    const [a, added] = [await person(), await person()];
    const s = await seed([a]);
    await completeWorkerProfile(pool, added.id, 'validated');
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1,$2,'COMPLETED','talentum')`, [added.id, s.vacancyId]);
    const renamed = `renamed.${a.email}`;
    await setEmail(a, renamed);
    const mutations = new EnquadreEventMutations({
      db: pool, calendar, env: ENV, impersonateEmail: 'operacao@example.test',
      readEvent: async () => ({}) as never, pubsub: { publish: async () => null },
    });
    afterSnapshot = () => mutations.addParticipants(s.vacancyId, s.eventId, [added.id], ACTOR);

    expect(await reconciler().execute(CAL)).toEqual({ ...nothing, corrected: 1 });

    expect(addresses(s)).toEqual([HOST, renamed, added.email].sort());
  });

  describe('incomplete database read (worker row hidden by row level security)', () => {
    const role = `e2e140_reader_${RUN}`;
    let reader: Pool;
    const hide = (p: Person) =>
      pool.query(`CREATE POLICY e2e140_hide ON workers USING (current_user <> '${role}' OR id <> '${p.id}')`);

    beforeAll(async () => {
      await pool.query(`CREATE ROLE ${role} NOLOGIN`);
      await pool.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
      await pool.query(`GRANT SELECT ON enquadre_events, enquadre_event_participants, enquadre_event_documents, workers TO ${role}`);
      await pool.query(`GRANT UPDATE ON enquadre_events TO ${role}`);
      await pool.query(`ALTER TABLE workers ENABLE ROW LEVEL SECURITY`);
      reader = new Pool({ connectionString: DATABASE_URL, max: 2, options: `-c role=${role}` });
    });
    afterEach(async () => { await pool.query(`DROP POLICY IF EXISTS e2e140_hide ON workers`); });
    afterAll(async () => {
      await reader.end();
      await pool.query(`ALTER TABLE workers DISABLE ROW LEVEL SECURITY`);
      await pool.query(`DROP OWNED BY ${role}`);
      await pool.query(`DROP ROLE ${role}`);
    });

    it('hidden at the first read: aborts, 0 writes', async () => {
      const [a, b] = [await person(), await person()];
      const s = await seed([a, b]);
      await hide(b);
      await expect(reconciler(reader).execute(CAL)).rejects.toMatchObject({ name: 'IncompleteGuestReadError' });
      expect([listed, writes, addresses(s).length]).toEqual([0, 0, 3]);
    });

    it('hidden only at the read under the lock: that event is not written', async () => {
      const [a, b] = [await person(), await person()];
      const s = await seed([a, b], [{ email: HOST }, { email: b.email }]);
      const reread = jest.spyOn(repo, 'listActiveGuests');
      await pool.query(`CREATE POLICY e2e140_hide ON workers USING (true)`);
      afterSnapshot = async () => {
        await pool.query(`DROP POLICY e2e140_hide ON workers`);
        await hide(b);
      };

      expect(await reconciler(reader).execute(CAL)).toEqual({ ...nothing, failed: 1 });

      expect((await reread.mock.results[0].value).map((r: { worker_found: boolean }) => r.worker_found).sort()).toEqual([false, true]);
      expect([writes, addresses(s).length]).toEqual([0, 2]);
    });
  });

  it('the import commits participant by participant: a blocked row does not hold the ones already written', async () => {
    const [a, b] = [await person(), await person()];
    const s = await seed([a, b], [{ email: a.email, responseStatus: 'accepted' }, { email: b.email, responseStatus: 'accepted' }]);
    const [first, last] = (await pool.query(`SELECT id, worker_id FROM enquadre_event_participants WHERE event_id = $1 ORDER BY id`, [s.eventId])).rows;
    const blocker = await pool.connect();
    let running: Promise<unknown> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query(`SELECT 1 FROM enquadre_event_participants WHERE id = $1 FOR UPDATE`, [last.id]);
      running = new ImportCalendarRsvps(pool, gateway).execute(CAL);
      let seen: string | null = null;
      for (let i = 0; i < 60 && !seen; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        seen = (await pool.query(`SELECT calendar_rsvp_seen FROM enquadre_event_participants WHERE id = $1`, [first.id])).rows[0].calendar_rsvp_seen;
      }
      expect(seen).toBe('accepted');
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await running;
    }
  });
});
