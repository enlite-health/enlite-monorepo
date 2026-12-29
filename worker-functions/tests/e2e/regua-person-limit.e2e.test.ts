/**
 * Spec 136 §6: at most 3 marketing notices per person in 24 h, over every vacancy. Real Postgres and the real fire route.
 * Side effects: the e-mail goes to the sink (NODE_ENV=test), Twilio points to 127.0.0.1 and Cloud Tasks only logs. Synthetic data.
 */
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import type { Medium, ReguaKind, StepCode } from '../../src/modules/regua/domain/types';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const TAG = 'regua-person-limit-qa';
const MARKETING = `${TAG}-marketing`;
const UTILITY = `${TAG}-utility`;
const C_E = 'regua_c_e_es_ar'; // the step under test: it needs no vacancy data beyond the case number

/** A vacancy timezone in which now is inside the 8-21 h window, whatever the hour of the machine. */
function zoneInsideWindow(): string {
  const zones = ['America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date()));
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('no candidate timezone between 10 h and 18 h');
  return z;
}

describe('marketing limit per person (spec 136)', () => {
  const api = createApiClient();
  let pool: Pool;
  let repo: PgReguaRepository;
  let facts: PgReguaFactsReader;
  const tz = zoneInsideWindow();
  const workerIds: string[] = [];
  const postingIds: string[] = [];
  let previous: { category: string | null } | undefined;
  let seq = 0;

  async function newWorker(): Promise<string> {
    const n = `${TAG}-${Date.now()}-${++seq}`;
    const { rows: [w] } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, occupation, lgpd_consent_at, first_name_encrypted)
       VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'AT', now(), $4) RETURNING id`,
      [`uid-${n}`, `${n}@regua-limit.e2e`, `+54110${String(Date.now() + seq).slice(-7)}`, Buffer.from('Ana').toString('base64')],
    );
    workerIds.push(w.id);
    return w.id;
  }

  async function newInstance(workerId: string, regua: ReguaKind): Promise<string> {
    const { rows: [v] } = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, country, timezone, case_number) VALUES ($1, 'AR', $2, 99136) RETURNING id`, [`${TAG}-vacancy`, tz]);
    postingIds.push(v.id);
    return (await repo.openInstance({ regua, workerId, jobPostingId: v.id, startedAt: new Date(Date.now() - 60_000) }))!.id;
  }

  type Notice = { slug?: string; status?: string; delivery?: string | null; error?: string; hoursAgo?: number };
  async function notice(workerId: string, o: Notice = {}): Promise<string> {
    const sid = `SM-${TAG}-${Date.now()}-${++seq}`;
    const { rows: [mo] } = await pool.query<{ id: string }>(
      `INSERT INTO messaging_outbox (worker_id, template_slug, variables, status, attempts, twilio_sid, delivery_status, created_at)
       VALUES ($1, $2, '{}'::jsonb, $3, 1, $4, $5, now() - $6::float * interval '1 hour') RETURNING id`,
      [workerId, o.slug ?? MARKETING, o.status ?? 'sent', sid, o.delivery === undefined ? 'delivered' : o.delivery, o.hoursAgo ?? 1],
    );
    await pool.query(
      `INSERT INTO whatsapp_bulk_dispatch_logs (worker_id, triggered_by, template_slug, status, twilio_sid, error_message)
       VALUES ($1, $2, $3, 'sent', $4, $5)`, [workerId, TAG, o.slug ?? MARKETING, sid, o.error ?? null]);
    return mo.id;
  }

  async function step(instanceId: string, stepCode: StepCode, medium: Medium): Promise<string> {
    const [s] = await repo.scheduleSteps(instanceId, [{ stepCode, medium, variant: 'NONE', dueAt: new Date(Date.now() - 1000) }]);
    return s.id;
  }
  const fire = async (stepId: string) => {
    expect((await api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET)).status).toBe(204);
    return (await pool.query(`SELECT status, skip_reason FROM regua_steps WHERE id = $1`, [stepId])).rows[0];
  };
  const usage = (workerId: string) => facts.marketingUsage(workerId, new Date());

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
    facts = new PgReguaFactsReader(pool);
    // Meta decides the category, so the test sets it. The test database has no row for the régua templates.
    previous = (await pool.query(`SELECT category FROM message_templates WHERE slug = $1`, [C_E])).rows[0];
    await pool.query(
      `INSERT INTO message_templates (slug, name, body, category)
       VALUES ($1, 'qa', 'qa', 'MARKETING'), ($2, 'qa', 'qa', 'UTILITY'), ($3, 'qa', 'qa', 'MARKETING')
       ON CONFLICT (slug) DO UPDATE SET category = EXCLUDED.category`, [MARKETING, UTILITY, C_E]);
  });

  afterAll(async () => {
    if (previous) await pool.query(`UPDATE message_templates SET category = $2 WHERE slug = $1`, [C_E, previous.category]);
    await pool.query(`DELETE FROM whatsapp_bulk_dispatch_logs WHERE triggered_by = $1`, [TAG]);
    if (workerIds.length) await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    if (postingIds.length) await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.query(`DELETE FROM message_templates WHERE slug = ANY($1::text[])`, [previous ? [MARKETING, UTILITY] : [MARKETING, UTILITY, C_E]]);
    await pool.end();
  });

  describe('what counts', () => {
    it.each<[string, Notice, number]>([
      ['delivered', {}, 1],
      ['no delivery status yet', { delivery: null }, 1],
      ['still pending', { status: 'pending', delivery: null }, 1],
      ['23 h ago', { hoursAgo: 23 }, 1],
      ['25 h ago', { hoursAgo: 25 }, 0],
      ['utility', { slug: UTILITY }, 0],
      ['failed', { status: 'failed', delivery: null }, 0],
      ['suppressed', { status: 'suppressed', delivery: null }, 0],
      ['undelivered', { delivery: 'undelivered', error: '63024' }, 0],
      ["refused, but a late callback left 'sent'", { delivery: 'sent', error: '63049' }, 0],
    ])('%s', async (_name, o, expected) => {
      const w = await newWorker();
      await notice(w, o);
      expect((await usage(w)).last24h).toBe(expected);
    });

    it('sums every vacancy of the person and nobody else', async () => {
      const [w, other] = [await newWorker(), await newWorker()];
      await notice(w); await notice(w); await notice(other);
      expect((await usage(w)).last24h).toBe(2);
    });

    it.each<[ReguaKind, StepCode]>([['R04_ENCUADRE', 'S4B'], ['R01_INVITE', 'C_L2_YES'], ['R01_INVITE', 'R']])(
      'the exempt step %s %s does not count', async (regua, code) => {
        const w = await newWorker();
        const id = await step(await newInstance(w, regua), code, 'WHATSAPP');
        await repo.markQueued(id, { outboxId: await notice(w) });
        expect((await usage(w)).last24h).toBe(0);
      });

    it('metaLimited: 63049 in the last 24 h only', async () => {
      const [recent, old, otherCode, clean] = [await newWorker(), await newWorker(), await newWorker(), await newWorker()];
      await notice(recent, { delivery: 'sent', error: '63049' });
      await notice(old, { delivery: 'undelivered', error: '63049', hoursAgo: 25 });
      await notice(otherCode, { delivery: 'undelivered', error: '63024' });
      expect((await usage(recent)).metaLimited).toBe(true);
      expect((await usage(old)).metaLimited).toBe(false);
      expect((await usage(otherCode)).metaLimited).toBe(false);
      expect(await usage(clean)).toEqual({ last24h: 0, metaLimited: false });
    });
  });

  describe('POST /api/internal/regua/steps/:id/fire', () => {
    it('4 marketing notices of 4 vacancies: 3 go to the outbox, the 4th is PERSON_LIMIT and its e-mail goes out', async () => {
      const w = await newWorker();
      const steps: { whatsapp: string; email: string }[] = [];
      for (let i = 0; i < 4; i++) {
        const instance = await newInstance(w, 'R01_INVITE');
        steps.push({ whatsapp: await step(instance, 'C_E', 'WHATSAPP'), email: await step(instance, 'C_E', 'EMAIL') });
      }
      const results = [];
      for (const s of steps) results.push(await fire(s.whatsapp));
      expect(results.map((r) => r.skip_reason ?? r.status)).toEqual(['QUEUED', 'QUEUED', 'QUEUED', 'PERSON_LIMIT']);
      const { rows: [{ n }] } = await pool.query(`SELECT count(*)::int AS n FROM messaging_outbox WHERE worker_id = $1`, [w]);
      expect(n).toBe(3);
      expect((await fire(steps[3].email)).status).toBe('QUEUED');
    });

    it('a 63049 in the last 24 h: META_LIMIT', async () => {
      const w = await newWorker();
      await notice(w, { delivery: 'sent', error: '63049' });
      expect(await fire(await step(await newInstance(w, 'R01_INVITE'), 'C_E', 'WHATSAPP'))).toEqual({ status: 'SKIPPED', skip_reason: 'META_LIMIT' });
    });

    it('utility goes out with the person at the limit', async () => {
      const w = await newWorker();
      await pool.query(`UPDATE message_templates SET category = 'UTILITY' WHERE slug = $1`, [C_E]);
      for (let i = 0; i < 3; i++) await notice(w);
      expect((await fire(await step(await newInstance(w, 'R01_INVITE'), 'C_E', 'WHATSAPP'))).status).toBe('QUEUED');
    });
  });
});
