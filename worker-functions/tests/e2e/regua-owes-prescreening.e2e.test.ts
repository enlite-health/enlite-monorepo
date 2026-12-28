/**
 * The questionnaire reminders (R03) go only to who still owes the questionnaire. Real Postgres, the real fire route and the events sweep.
 * Side effects: none. Twilio points to 127.0.0.1, the e-mail goes to the sink and Cloud Tasks only logs. Synthetic data.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { OpenReguaUseCase } from '../../src/modules/regua/application/OpenReguaUseCase';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const TAG = 'regua-owes-prescreening-qa';

type Pair = { workerId: string; jobPostingId: string };

describe('R03 only for who still owes the questionnaire', () => {
  const api = createApiClient();
  let pool: Pool;
  let repo: PgReguaRepository;
  let facts: PgReguaFactsReader;
  const workerIds: string[] = [];
  const postingIds: string[] = [];
  let seq = 0;

  async function newWorker(mergedInto: string | null = null): Promise<string> {
    const n = `${TAG}-${Date.now()}-${++seq}`;
    const { rows: [w] } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, country, status, occupation, lgpd_consent_at, merged_into_id)
       VALUES ($1, $2, 'AR', 'REGISTERED', 'AT', now(), $3) RETURNING id`, [`uid-${n}`, `${n}@regua-owes.e2e`, mergedInto]);
    workerIds.push(w.id);
    return w.id;
  }
  async function pair(stage = 'INVITED', status = 'SEARCHING'): Promise<Pair> {
    const workerId = await newWorker();
    const { rows: [v] } = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, country, status, case_number) VALUES ($1, 'AR', $2, 99137) RETURNING id`, [`${TAG}-vacancy`, status]);
    postingIds.push(v.id);
    await pool.query(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, $3, 'manual')`, [workerId, v.id, stage]);
    return { workerId, jobPostingId: v.id };
  }
  const receipt = (p: Pair, type: string, minutesAgo: number, workerId = p.workerId) => pool.query(
    `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, card_outcome)
     VALUES ($1, $2, $3, $4, $5, 'engine', now() - $6::int * interval '1 minute', 'CARD_SAME_STAGE')`,
    [randomUUID(), randomUUID(), workerId, p.jobPostingId, type, minutesAgo]);
  const owes = (p: Pair) => facts.owesPrescreening(p.workerId, p.jobPostingId);

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
    facts = new PgReguaFactsReader(pool);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE job_posting_id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [[...workerIds].reverse()]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.end();
  });

  it.each([['INVITED', true], ['PRE_SCREENING', true], ['IN_PROGRESS', true], ['QUALIFIED', false], ['SELECTED', false], ['REJECTED', false]])(
    'application at %s: owes = %s', async (stage, expected) => { expect(await owes(await pair(stage))).toBe(expected); });

  it.each([['SEARCHING', true], ['ON_HOLD', true], ['CLOSED', false], ['DE_BAJA', false]])(
    'vacancy %s: owes = %s', async (status, expected) => { expect(await owes(await pair('INVITED', status))).toBe(expected); });

  it('deleted vacancy: does not owe', async () => {
    const p = await pair();
    await pool.query(`UPDATE job_postings SET deleted_at = now() WHERE id = $1`, [p.jobPostingId]);
    expect(await owes(p)).toBe(false);
  });

  it('started: owes; completed: does not, even with a later event', async () => {
    const p = await pair();
    await receipt(p, 'INITIATED', 30);
    expect(await owes(p)).toBe(true);
    await receipt(p, 'COMPLETED', 20);
    await receipt(p, 'ANALYZED', 10);
    expect(await owes(p)).toBe(false);
  });

  it('withdrew: does not owe; started again: owes', async () => {
    const p = await pair();
    await receipt(p, 'WITHDRAWN', 20);
    expect(await owes(p)).toBe(false);
    await receipt(p, 'INITIATED', 10);
    expect(await owes(p)).toBe(true);
  });

  /** The same stamp as production: `app.move_reason` is local to the transaction and the trail trigger reads it. */
  async function reject(p: Pair, reason: string): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.move_reason', $1, true)`, [reason]);
      await client.query(`UPDATE worker_job_applications SET application_funnel_stage = 'REJECTED' WHERE worker_id = $1 AND job_posting_id = $2`, [p.workerId, p.jobPostingId]);
      await client.query('COMMIT');
    } finally { client.release(); }
  }

  it('expired (the system moves the card to REJECTED): owes, also after starting again', async () => {
    const p = await pair();
    await receipt(p, 'EXPIRED', 20);
    await reject(p, 'TALENTUM_EXPIRED');
    expect(await owes(p)).toBe(true);
    await receipt(p, 'INITIATED', 10);
    expect(await owes(p)).toBe(true);
  });

  it('withdrew with the card in REJECTED: owes only after starting again', async () => {
    const p = await pair();
    await receipt(p, 'WITHDRAWN', 20);
    await reject(p, 'WORKER_WITHDREW');
    expect(await owes(p)).toBe(false);
    await receipt(p, 'IN_PROGRESS', 10);
    expect(await owes(p)).toBe(true);
  });

  it('rejected by the team after the session had expired: does not owe', async () => {
    const p = await pair();
    await receipt(p, 'EXPIRED', 20);
    await reject(p, 'DISTANCE');
    expect(await owes(p)).toBe(false);
  });

  it('completed with an account later merged into this one: does not owe', async () => {
    const p = await pair();
    await receipt(p, 'COMPLETED', 20, await newWorker(p.workerId));
    expect(await owes(p)).toBe(false);
  });

  it('somebody else completing the same vacancy changes nothing', async () => {
    const p = await pair();
    await receipt(p, 'COMPLETED', 20, await newWorker());
    expect(await owes(p)).toBe(true);
  });

  it('completed BEFORE the sequence opens (the events sweep is late): the R03 does not open', async () => {
    const [done, pending] = [await pair(), await pair()];
    await receipt(done, 'COMPLETED', 5);
    const open = new OpenReguaUseCase({ repo, facts, clock: { now: () => new Date() }, scheduler: { schedule: async () => undefined, cancel: async () => undefined } });
    expect((await open.execute({ regua: 'R03_PRESCREENING', ...done })).opened).toBe(false);
    expect((await open.execute({ regua: 'R03_PRESCREENING', ...pending })).opened).toBe(true);
  });

  it('POST /steps/:id/fire after completion: nothing in the outbox, the other steps are cancelled and the sequence ends', async () => {
    const p = await pair();
    const instance = (await repo.openInstance({ regua: 'R03_PRESCREENING', ...p, startedAt: new Date(Date.now() - 60_000) }))!;
    const [step] = await repo.scheduleSteps(instance.id, [
      { stepCode: 'P_L1', medium: 'WHATSAPP', variant: 'NONE', dueAt: new Date(Date.now() - 1000) },
      { stepCode: 'P_E', medium: 'EMAIL', variant: 'NONE', dueAt: new Date(Date.now() + 86_400_000) },
    ]);
    await receipt(p, 'COMPLETED', 5);
    expect((await api.post(`/api/internal/regua/steps/${step.id}/fire`, {}, SECRET)).status).toBe(204);
    const { rows } = await pool.query(
      `SELECT array_agg(DISTINCT s.status) AS statuses, i.end_reason, (SELECT count(*)::int FROM messaging_outbox WHERE worker_id = $2) AS outbox
         FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id WHERE i.id = $1 GROUP BY i.end_reason`, [instance.id, p.workerId]);
    expect(rows).toEqual([{ statuses: ['CANCELLED'], end_reason: 'STOPPED_BY_EVENT', outbox: 0 }]);
  });
});
