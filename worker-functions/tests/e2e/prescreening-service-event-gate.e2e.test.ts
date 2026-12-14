/**
 * prescreening-service-event-gate.e2e.test.ts @integration — spec 114 (T049, CA-45).
 *
 * A porta do serviço fecha em 6 tipos e 3 origens: pela rota (400, 0 recibo, card intacto) e pelo banco (CHECKs da 610).
 * Só evento sintético (ids e enums). Canal real: nenhum.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { PRESCREENING_EVENT_TYPES, PRESCREENING_EVENT_SOURCES } from '../../src/modules/matching/domain/prescreeningEventContract';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const EVENTS = '/api/internal/prescreening/events';
const RUN = Date.now().toString(36);
const internalHeaders = () => ({ 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

describe('prescreening-service: porta fechada em 6 tipos e 3 origens (spec 114, T049) @integration', () => {
  const api = createApiClient();
  let pool: Pool;
  const workerIds: string[] = [];
  const jobIds: string[] = [];
  const sessionIds: string[] = [];
  let minute = 0;

  const seed = async (tag: string) => {
    const w = (await pool.query(`INSERT INTO workers (auth_uid, email, status) VALUES ($1, $2, 'INCOMPLETE_REGISTER') RETURNING id`, [`presc114g_${RUN}_${tag}`, `presc114g.${RUN}.${tag}@e2e.local`])).rows[0].id;
    const j = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO PRESC114G ${RUN} ${tag}`])).rows[0].id;
    const s = randomUUID();
    workerIds.push(w); jobIds.push(j); sessionIds.push(s);
    return { w, j, s };
  };
  const event = (c: { w: string; j: string; s: string }, type: string, source: string, verdict: string | null = null, score: number | null = null) => ({
    eventId: randomUUID(), type, sessionId: c.s, workerId: c.w, jobPostingId: c.j, verdict, score, source,
    occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString(),
  });
  const post = (e: unknown) => api.post(EVENTS, { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, { headers: internalHeaders() });
  const receiptCount = async (sessionId: string) => Number((await pool.query(`SELECT count(*) AS n FROM prescreening_event_receipt WHERE session_id = $1`, [sessionId])).rows[0].n);
  const wjaCount = async (c: { w: string; j: string }) => Number((await pool.query(`SELECT count(*) AS n FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [c.w, c.j])).rows[0].n);
  const insertReceipt = (eventType: string, source: string) => pool.query(
    `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, card_outcome)
     VALUES ($1, $2, $3, $4, $5, $6, now(), 'CARD_MOVED')`,
    [randomUUID(), randomUUID(), randomUUID(), randomUUID(), eventType, source],
  );

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = ANY($1::uuid[])`, [sessionIds]).catch(() => undefined);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [workerIds]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [jobIds]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    await pool.end();
  });

  it('(a) STATUS_CHANGED com source engine → 400, 0 recibo para a sessão e o card intacto', async () => {
    const c = await seed('a');
    expect((await post(event(c, 'STATUS_CHANGED', 'engine', 'NOT_QUALIFIED'))).status).toBe(400);
    expect(await receiptCount(c.s)).toBe(0);
    expect(await wjaCount(c)).toBe(0);
  });

  it('(b) source human com type ANALYZED → 400, 0 recibo e card intacto', async () => {
    const c = await seed('b');
    expect((await post(event(c, 'ANALYZED', 'human', 'QUALIFIED', 8))).status).toBe(400);
    expect(await receiptCount(c.s)).toBe(0);
    expect(await wjaCount(c)).toBe(0);
  });

  it('(c) 6 tipos × 3 origens: 18 POSTs, uma sessão por combinação, todos 200 e 18 recibos', async () => {
    const sessions: string[] = [];
    for (const type of PRESCREENING_EVENT_TYPES) {
      for (const source of PRESCREENING_EVENT_SOURCES) {
        const c = await seed(`c_${type}_${source}`);
        sessions.push(c.s);
        const analyzed = type === 'ANALYZED';
        expect((await post(event(c, type, source, analyzed ? 'IN_DOUBT' : null, analyzed ? 5 : null))).status).toBe(200);
      }
    }
    expect(sessions).toHaveLength(18);
    const { rows } = await pool.query(`SELECT count(*) AS n FROM prescreening_event_receipt WHERE session_id = ANY($1::uuid[])`, [sessions]);
    expect(Number(rows[0].n)).toBe(18);
  });

  it("(d1) INSERT direto com source 'human' → violação de prescreening_event_receipt_source_check", async () => {
    await expect(insertReceipt('INITIATED', 'human')).rejects.toThrow(/prescreening_event_receipt_source_check/);
  });

  it("(d2) INSERT direto com event_type 'STATUS_CHANGED' → violação de prescreening_event_receipt_type_check", async () => {
    await expect(insertReceipt('STATUS_CHANGED', 'engine')).rejects.toThrow(/prescreening_event_receipt_type_check/);
  });
});
