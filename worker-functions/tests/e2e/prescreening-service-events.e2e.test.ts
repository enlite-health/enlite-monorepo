/**
 * prescreening-service-events.e2e.test.ts @integration — spec 114 (T021).
 *
 * A rota `POST /api/internal/prescreening/events` pela borda (HTTP real, banco, trilha e gatilhos reais), só com evento
 * sintético (ids e enums). Canal real: nenhum (`PubSubClient` é mock em NODE_ENV=test).
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { PRESCREENING_EVENT_OUTCOMES } from '../../src/modules/matching/domain/prescreeningEventContract';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const EVENTS = '/api/internal/prescreening/events';
const RUN = Date.now().toString(36);
const internalHeaders = () => ({ 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

type Type = 'INITIATED' | 'IN_PROGRESS' | 'COMPLETED' | 'ANALYZED' | 'EXPIRED' | 'WITHDRAWN';

describe('prescreening-service: eventos no monólito (spec 114) @integration', () => {
  const api = createApiClient();
  let pool: Pool;
  const CASES = ['feliz', 'dup', 'ordem', 'expira', 'conc', 'falha', 'desiste'] as const;
  type Case = (typeof CASES)[number];
  const wid = {} as Record<Case, string>;
  const jid = {} as Record<Case, string>;
  const sid = {} as Record<Case, string>;
  let minute = 0;

  const event = (c: Case, type: Type, verdict: string | null = null, score: number | null = null, eventId = randomUUID(), source = 'engine') => ({
    eventId, type, sessionId: sid[c], workerId: wid[c], jobPostingId: jid[c], verdict, score, source,
    occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString(),
  });
  const post = (e: unknown, headers: Record<string, string> = internalHeaders()) =>
    api.post(EVENTS, { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, { headers });
  const wja = async (c: Case) => (await pool.query(`SELECT application_funnel_stage AS stage, match_score FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [wid[c], jid[c]])).rows[0];
  const receipts = async (c: Case) => (await pool.query(`SELECT event_type, card_outcome FROM prescreening_event_receipt WHERE session_id = $1 ORDER BY occurred_at`, [sid[c]])).rows;
  const qualifiedEvents = async (c: Case) => Number((await pool.query(`SELECT count(*) AS n FROM domain_events WHERE event = 'funnel_stage.qualified' AND payload->>'workerId' = $1`, [wid[c]])).rows[0].n);

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    for (const c of CASES) {
      sid[c] = randomUUID();
      wid[c] = (await pool.query(`INSERT INTO workers (auth_uid, email, status) VALUES ($1, $2, 'INCOMPLETE_REGISTER') RETURNING id`, [`presc114_${RUN}_${c}`, `presc114.${RUN}.${c}@e2e.local`])).rows[0].id;
      jid[c] = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO PRESC114 ${RUN} ${c}`])).rows[0].id;
    }
  });

  afterAll(async () => {
    const w = Object.values(wid);
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = ANY($1::uuid[])`, [Object.values(sid)]).catch(() => undefined);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [w]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [Object.values(jid)]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [w]);
    await pool.end();
  });

  it('cadeia feliz INITIATED→IN_PROGRESS→COMPLETED→ANALYZED/QUALIFIED: WJA QUALIFIED, match_score 7.5, 4 recibos, 1 domain_event qualified, enquadre com worker_raw_name NULL', async () => {
    for (const e of [event('feliz', 'INITIATED'), event('feliz', 'IN_PROGRESS'), event('feliz', 'COMPLETED'), event('feliz', 'ANALYZED', 'QUALIFIED', 7.5)]) {
      expect((await post(e)).status).toBe(200);
    }
    const row = await wja('feliz');
    expect(row.stage).toBe('QUALIFIED');
    expect(Number(row.match_score)).toBe(7.5);
    expect(await receipts('feliz')).toHaveLength(4);
    expect(await qualifiedEvents('feliz')).toBe(1);
    const enc = await pool.query(`SELECT worker_raw_name FROM encuadres WHERE worker_id = $1 AND job_posting_id = $2`, [wid.feliz, jid.feliz]);
    expect(enc.rows[0].worker_raw_name).toBeNull();
  });

  it('mesmo eventId 2×: 1 recibo e 1 domain_event', async () => {
    const e = event('dup', 'ANALYZED', 'QUALIFIED', 8);
    expect((await post(e)).status).toBe(200);
    const again = await post(e);
    expect(again.status).toBe(200);
    expect(again.data.outcome).toBe('DUPLICATE_EVENT');
    expect(await receipts('dup')).toHaveLength(1);
    expect(await qualifiedEvents('dup')).toBe(1);
  });

  it('ANALYZED/QUALIFIED antes de COMPLETED: etapa final QUALIFIED', async () => {
    await post(event('ordem', 'ANALYZED', 'QUALIFIED', 9));
    await post(event('ordem', 'COMPLETED'));
    expect((await wja('ordem')).stage).toBe('QUALIFIED');
  });

  it('EXPIRED → REJECTED/TALENTUM_EXPIRED e depois ANALYZED/QUALIFIED reverte', async () => {
    await post(event('expira', 'EXPIRED', 'EXPIRED'));
    expect((await wja('expira')).stage).toBe('REJECTED');
    const enc = await pool.query(`SELECT rejection_reason_category FROM encuadres WHERE worker_id = $1 AND job_posting_id = $2`, [wid.expira, jid.expira]);
    expect(enc.rows[0].rejection_reason_category).toBe('TALENTUM_EXPIRED');
    await post(event('expira', 'ANALYZED', 'QUALIFIED', 9));
    expect((await wja('expira')).stage).toBe('QUALIFIED');
  });

  it('5 POSTs simultâneos do mesmo eventId: 1 recibo', async () => {
    const e = event('conc', 'ANALYZED', 'QUALIFIED', 8);
    const res = await Promise.all(Array.from({ length: 5 }, () => post(e)));
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(await receipts('conc')).toHaveLength(1);
  });

  it('CA-12: com média 7.5; falha do motor (média nula) e desistência ficam NULL, nunca 0', async () => {
    expect((await post(event('feliz', 'ANALYZED', 'QUALIFIED', 7.5))).status).toBe(200);
    expect((await post(event('falha', 'ANALYZED', 'IN_DOUBT', null))).status).toBe(200);
    expect((await post(event('desiste', 'WITHDRAWN', null, null, randomUUID(), 'worker'))).status).toBe(200);
    expect(Number((await wja('feliz')).match_score)).toBe(7.5);
    expect((await wja('falha')).match_score).toBeNull();
    expect((await wja('desiste')).match_score).toBeNull();
  });

  it('sem identidade → 403', async () => {
    expect((await post(event('feliz', 'INITIATED'), {})).status).toBe(403);
  });

  it('corpo inválido → 400', async () => {
    expect((await post({ ...event('feliz', 'INITIATED'), answer: 'x' })).status).toBe(400);
  });

  it('o banco aceita os 13 desfechos', async () => {
    const s = randomUUID();
    for (const outcome of PRESCREENING_EVENT_OUTCOMES) {
      await pool.query(
        `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, card_outcome)
         VALUES ($1, $2, $3, $4, 'INITIATED', 'engine', now(), $5)`,
        [randomUUID(), s, randomUUID(), randomUUID(), outcome],
      );
    }
    const { rows } = await pool.query(`SELECT count(DISTINCT card_outcome) AS n FROM prescreening_event_receipt WHERE session_id = $1`, [s]);
    expect(Number(rows[0].n)).toBe(PRESCREENING_EVENT_OUTCOMES.length);
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = $1`, [s]);
  });

  it('o banco recusa desfecho desconhecido', async () => {
    await expect(pool.query(
      `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, card_outcome)
       VALUES ($1, $2, $3, $4, 'INITIATED', 'engine', now(), 'OUTCOME_INVENTED')`,
      [randomUUID(), randomUUID(), randomUUID(), randomUUID()],
    )).rejects.toThrow();
  });
});
