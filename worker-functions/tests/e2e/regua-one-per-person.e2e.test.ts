/**
 * Spec 137: one questionnaire sequence (R03) per person. Real Postgres and the real routes: domain events, prescreening events and fire.
 * Side effects: the e-mail goes to the sink (NODE_ENV=test), Twilio points to 127.0.0.1 and Cloud Tasks only logs. Synthetic data.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const TAG = 'regua-one-per-person-qa';
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

/** A vacancy timezone in which now is inside the 8-21 h window, whatever the hour of the machine. */
function zoneInsideWindow(): string {
  const zones = ['America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date())) % 24;
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('no candidate timezone between 10 h and 18 h');
  return z;
}

describe('one questionnaire sequence per person (spec 137)', () => {
  const api = createApiClient();
  const tz = zoneInsideWindow();
  let pool: Pool;
  let repo: PgReguaRepository;
  let facts: PgReguaFactsReader;
  const workerIds: string[] = [];
  const postingIds: string[] = [];
  let seq = 0;

  async function newWorker(): Promise<string> {
    const n = `${TAG}-${Date.now()}-${++seq}`;
    const { rows: [w] } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, occupation, lgpd_consent_at, first_name_encrypted)
       VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'AT', now(), $4) RETURNING id`,
      [`uid-${n}`, `${n}@regua-one.e2e`, `+54110${String(Date.now() + seq).slice(-7)}`, Buffer.from('Ana').toString('base64')]);
    workerIds.push(w.id);
    return w.id;
  }

  type Application = { stage?: string; source?: string; hoursAgo?: number };
  async function apply(workerId: string, o: Application = {}): Promise<string> {
    const { rows: [v] } = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, country, timezone, status, vacancy_number, case_number, social_short_links)
       VALUES ($1, 'AR', $2, 'SEARCHING', nextval('job_postings_vacancy_number_seq'), 99137, '{"site": "https://enl.example.test/x"}'::jsonb) RETURNING id`,
      [`${TAG}-vacancy`, tz]);
    postingIds.push(v.id);
    await pool.query(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source, applied_at)
       VALUES ($1, $2, $3, $4, now() - $5::float * interval '1 hour')`, [workerId, v.id, o.stage ?? 'INVITED', o.source ?? 'manual', o.hoursAgo ?? 1]);
    return v.id;
  }
  /** `n` applications, the first one is the oldest. */
  const applyMany = async (workerId: string, n: number): Promise<string[]> => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(await apply(workerId, { hoursAgo: n - i }));
    return out;
  };

  async function domainEvent(event: string, payload: Record<string, unknown>): Promise<void> {
    const { rows: [e] } = await pool.query<{ id: string }>(`INSERT INTO domain_events (event, payload) VALUES ($1, $2::jsonb) RETURNING id`, [event, JSON.stringify(payload)]);
    expect([200, 204]).toContain((await api.post('/api/internal/events/process', { message: { data: b64({ eventId: e.id }) } }, SECRET)).status);
  }
  async function questionnaire(type: 'COMPLETED' | 'WITHDRAWN' | 'INITIATED', workerId: string, jobPostingId: string): Promise<void> {
    const e = { eventId: randomUUID(), type, sessionId: randomUUID(), workerId, jobPostingId, verdict: null, score: null, source: 'engine', occurredAt: new Date().toISOString() };
    expect((await api.post('/api/internal/prescreening/events', { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, SECRET)).status).toBe(200);
  }

  const sequences = async (workerId: string) => (await pool.query<{ id: string; vacancy: string; end: string | null }>(
    `SELECT id, job_posting_id AS vacancy, end_reason AS end FROM regua_instances WHERE worker_id = $1 AND regua = 'R03_PRESCREENING' ORDER BY started_at, id`, [workerId])).rows;
  const openVacancies = async (workerId: string) => (await sequences(workerId)).filter((s) => !s.end).map((s) => s.vacancy);
  /** The time of the step has come for every sequence of the person: pulls due_at to the past and calls the route the Cloud Task calls. */
  async function fireAll(workerId: string, code: string): Promise<void> {
    const { rows } = await pool.query<{ id: string }>(
      `UPDATE regua_steps s SET due_at = LEAST(s.due_at, now() - interval '1 second') FROM regua_instances i
        WHERE i.id = s.instance_id AND i.worker_id = $1 AND i.regua = 'R03_PRESCREENING' AND s.step_code = $2 AND s.status = 'SCHEDULED' RETURNING s.id`, [workerId, code]);
    for (const s of rows) expect((await api.post(`/api/internal/regua/steps/${s.id}/fire`, {}, SECRET)).status).toBe(204);
  }
  const sent = async (workerId: string, code: string) => (await pool.query<{ vacancy: string; medium: string }>(
    `SELECT i.job_posting_id AS vacancy, s.medium FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id
      WHERE i.worker_id = $1 AND i.regua = 'R03_PRESCREENING' AND s.step_code = $2 AND s.status = 'QUEUED' ORDER BY s.medium`, [workerId, code])).rows;
  const both = (vacancy: string) => [{ vacancy, medium: 'EMAIL' }, { vacancy, medium: 'WHATSAPP' }];

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
    facts = new PgReguaFactsReader(pool);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[]) OR payload->>'vacancyId' = ANY($2::text[])`, [workerIds, postingIds]);
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE job_posting_id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM encuadres WHERE job_posting_id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.end();
  });

  it('17 pending and the registration completed: one WhatsApp and one e-mail, about the latest application', async () => {
    const w = await newWorker();
    const vacancies = await applyMany(w, 17);
    await domainEvent('worker.registration_completed', { workerId: w });
    await fireAll(w, 'P0');
    expect(await sent(w, 'P0')).toEqual(both(vacancies[16]));
    expect((await pool.query(`SELECT 1 FROM messaging_outbox WHERE worker_id = $1`, [w])).rowCount).toBe(1);
  });

  describe('grouped text (delivery 2)', () => {
    const SLUG = 'regua_p0_multi_es_ar';
    const outbox = async (workerId: string) => (await pool.query<{ template_slug: string; variables: Record<string, string> }>(
      `SELECT template_slug, variables FROM messaging_outbox WHERE worker_id = $1`, [workerId])).rows;
    const registerGrouped = () => pool.query(
      `INSERT INTO message_templates (slug, name, body, category, content_sid, is_active) VALUES ($1, $1, 'qa', 'UTILITY', 'HXqa137', true)`, [SLUG]);
    afterEach(() => pool.query(`DELETE FROM message_templates WHERE slug = $1 AND content_sid = 'HXqa137'`, [SLUG]));

    it('three pending and the template registered: says 3', async () => {
      await registerGrouped();
      const w = await newWorker();
      await applyMany(w, 3);
      await domainEvent('worker.registration_completed', { workerId: w });
      await fireAll(w, 'P0');
      const [sentRow, ...rest] = await outbox(w);
      expect(rest).toEqual([]);
      expect(sentRow).toMatchObject({ template_slug: SLUG, variables: { 2: '3' } });
    });

    it('three pending and the template not registered: the usual text goes out', async () => {
      const w = await newWorker();
      await applyMany(w, 3);
      await domainEvent('worker.registration_completed', { workerId: w });
      await fireAll(w, 'P0');
      expect((await outbox(w)).map((r) => r.template_slug)).toEqual(['regua_p0_es_ar']);
    });

    it('counts the current one plus the ones still to come: not the ignored to the end, the closed nor the system invite', async () => {
      const w = await newWorker();
      const [ignored, closed, other, current] = await applyMany(w, 4);
      await apply(w, { source: 'system' });
      expect(await facts.pendingPrescreenings(w, current)).toBe(4);
      const s = (await repo.openInstance({ regua: 'R03_PRESCREENING', workerId: w, jobPostingId: ignored, startedAt: new Date(Date.now() - 60_000) }))!;
      await pool.query(`UPDATE regua_instances SET ended_at = now(), end_reason = 'SEQUENCE_FINISHED' WHERE id = $1`, [s.id]);
      expect(await facts.pendingPrescreenings(w, current)).toBe(3);
      await pool.query(`UPDATE job_postings SET status = 'CLOSED' WHERE id = $1`, [closed]);
      expect(await facts.pendingPrescreenings(w, current)).toBe(2);
      await pool.query(`UPDATE job_postings SET status = 'CLOSED' WHERE id = $1`, [other]);
      expect(await facts.pendingPrescreenings(w, current)).toBe(1);
    });
  });

  it('three sequences open before the rule: only the oldest sends, the other two end', async () => {
    const w = await newWorker();
    const vacancies = await applyMany(w, 3);
    for (const [i, jobPostingId] of vacancies.entries()) {
      const s = (await repo.openInstance({ regua: 'R03_PRESCREENING', workerId: w, jobPostingId, startedAt: new Date(Date.now() - (60 - i) * 60_000) }))!;
      await repo.scheduleSteps(s.id, (['WHATSAPP', 'EMAIL'] as const).flatMap((medium) => [
        { stepCode: 'P0' as const, medium, variant: 'NONE' as const, dueAt: new Date() },
        { stepCode: 'P_L1' as const, medium, variant: 'NONE' as const, dueAt: new Date(Date.now() + 1_800_000) },
      ]));
    }
    await fireAll(w, 'P0');
    expect(await sent(w, 'P0')).toEqual(both(vacancies[0]));
    expect((await sequences(w)).map((s) => s.end)).toEqual([null, 'STOPPED_BY_EVENT', 'STOPPED_BY_EVENT']);
  });

  it('applied to a second vacancy with the first pending: no second sequence', async () => {
    const w = await newWorker();
    const [first, second] = await applyMany(w, 2);
    for (const vacancyId of [first, second]) await domainEvent('application.created', { applicationId: randomUUID(), workerId: w, vacancyId, source: 'portal' });
    expect((await sequences(w)).filter((s) => s.vacancy === second)).toEqual([]);
  });

  describe('the turn passes on', () => {
    /** Three pending; the latest application has the turn, the one before it comes next. */
    async function started(): Promise<{ w: string; current: string; following: string }> {
      const w = await newWorker();
      const [, following, current] = await applyMany(w, 3);
      await domainEvent('worker.registration_completed', { workerId: w });
      expect(await openVacancies(w)).toEqual([current]);
      return { w, current, following };
    }

    it('completed: the OK of the first goes out and the second starts', async () => {
      const { w, current, following } = await started();
      await questionnaire('COMPLETED', w, current);
      expect(await openVacancies(w)).toEqual([current, following]);
      await fireAll(w, 'OK');
      await fireAll(w, 'P0');
      expect(await sent(w, 'OK')).toEqual(both(current));
      expect(await sent(w, 'P0')).toEqual(both(following));
      expect(await openVacancies(w)).toEqual([following]);
    });

    it('withdrew: the second starts', async () => {
      const { w, current, following } = await started();
      await questionnaire('INITIATED', w, current);
      await questionnaire('WITHDRAWN', w, current);
      expect(await openVacancies(w)).toEqual([following]);
    });

    it('vacancy closed: the second starts', async () => {
      const { w, current, following } = await started();
      await pool.query(`UPDATE job_postings SET status = 'CLOSED' WHERE id = $1`, [current]);
      await domainEvent('vacancy.closed', { vacancyId: current, status: 'CLOSED', closedAt: new Date().toISOString() });
      expect(await openVacancies(w)).toEqual([following]);
    });

    it('rejected by the team: the second starts', async () => {
      const { w, current, following } = await started();
      await pool.query(`UPDATE worker_job_applications SET application_funnel_stage = 'REJECTED' WHERE worker_id = $1 AND job_posting_id = $2`, [w, current]);
      await domainEvent('application.rejected', { applicationId: randomUUID(), workerId: w, vacancyId: current });
      expect(await openVacancies(w)).toEqual([following]);
    });

    it('ignored until the last step: nothing else opens, not even when the team rejects it later', async () => {
      const { w, current } = await started();
      for (const code of ['P0', 'P_L1', 'P_L2', 'P_L3', 'P_L4', 'P_E']) await fireAll(w, code);
      await pool.query(`UPDATE worker_job_applications SET application_funnel_stage = 'REJECTED' WHERE worker_id = $1 AND job_posting_id = $2`, [w, current]);
      await domainEvent('application.rejected', { applicationId: randomUUID(), workerId: w, vacancyId: current });
      expect((await sequences(w)).map((s) => [s.vacancy, s.end])).toEqual([[current, 'SEQUENCE_FINISHED']]);
    });
  });

  describe('nextPrescreening', () => {
    it('the questionnaire already started comes before a later application', async () => {
      const w = await newWorker();
      const startedOne = await apply(w, { stage: 'IN_PROGRESS', hoursAgo: 50 });
      const latest = await apply(w, { hoursAgo: 1 });
      expect(await facts.nextPrescreening(w, null)).toBe(startedOne);
      expect(await facts.nextPrescreening(w, startedOne)).toBe(latest);
    });

    it.each([
      ['a system invite', { source: 'system' }], ['qualified', { stage: 'QUALIFIED' }], ['rejected', { stage: 'REJECTED' }],
    ] as const)('%s is not a pending questionnaire', async (_n, o) => {
      const w = await newWorker();
      await apply(w, o);
      expect(await facts.nextPrescreening(w, null)).toBeNull();
      const pending = await apply(w, { hoursAgo: 90 });
      expect(await facts.nextPrescreening(w, null)).toBe(pending);
    });

    it.each([['ran to the end without an answer', 'SEQUENCE_FINISHED', false], ['was stopped', 'STOPPED_BY_EVENT', true], ['is still open', null, false]] as const)(
      'a vacancy whose sequence %s (%s): chosen again = %s', async (_n, end, chosen) => {
        const w = await newWorker();
        const other = await apply(w, { hoursAgo: 90 });
        const latest = await apply(w);
        const s = (await repo.openInstance({ regua: 'R03_PRESCREENING', workerId: w, jobPostingId: latest, startedAt: new Date(Date.now() - 60_000) }))!;
        if (end) await repo.endInstance(s.id, end, new Date());
        expect(await facts.nextPrescreening(w, null)).toBe(chosen ? latest : other);
      });

    it('closed vacancy and completed questionnaire are out', async () => {
      const w = await newWorker();
      const [completed, closed] = await applyMany(w, 2);
      await pool.query(`UPDATE job_postings SET status = 'CLOSED' WHERE id = $1`, [closed]);
      expect(await facts.nextPrescreening(w, null)).toBe(completed);
      await pool.query(
        `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, card_outcome)
         VALUES ($1, $2, $3, $4, 'COMPLETED', 'engine', now(), 'CARD_SAME_STAGE')`, [randomUUID(), randomUUID(), w, completed]);
      expect(await facts.nextPrescreening(w, null)).toBeNull();
    });
  });
});
