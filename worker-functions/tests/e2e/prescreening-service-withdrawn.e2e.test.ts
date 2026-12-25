/**
 * prescreening-service-withdrawn.e2e.test.ts @integration — spec 114 (T046, DF-21, CA-20).
 *
 * `WITHDRAWN` pela borda (HTTP real, banco, trilha e gatilhos reais), só com evento sintético (ids e enums). Canal real:
 * nenhum (`PubSubClient` é mock em NODE_ENV=test).
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const EVENTS = '/api/internal/prescreening/events';
const RUN = Date.now().toString(36);
const internalHeaders = () => ({ 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

type Type = 'INITIATED' | 'ANALYZED' | 'WITHDRAWN';

describe('prescreening-service: desistência WITHDRAWN (spec 114) @integration', () => {
  const api = createApiClient();
  let pool: Pool;
  const CASES = ['ca20', 'outro', 'sel'] as const;
  type Case = (typeof CASES)[number];
  const wid = {} as Record<Case, string>;
  const jid = {} as Record<Case, string>;
  const sid = {} as Record<Case, string>;
  let minute = 0;

  const event = (c: Case, type: Type, verdict: string | null = null, score: number | null = null, eventId = randomUUID()) => ({
    eventId, type, sessionId: sid[c], workerId: wid[c], jobPostingId: jid[c], verdict, score,
    source: type === 'WITHDRAWN' ? 'worker' : 'engine',
    occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString(),
  });
  const post = (e: unknown) =>
    api.post(EVENTS, { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, { headers: internalHeaders() });
  const wja = async (c: Case) => (await pool.query(`SELECT id, application_funnel_stage AS stage FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [wid[c], jid[c]])).rows[0];
  const encuadres = async (c: Case) => (await pool.query(`SELECT resultado, rejection_reason_category AS reason FROM encuadres WHERE worker_id = $1 AND job_posting_id = $2`, [wid[c], jid[c]])).rows;
  const receipts = async (c: Case) => (await pool.query(`SELECT event_type, card_outcome FROM prescreening_event_receipt WHERE session_id = $1 ORDER BY occurred_at`, [sid[c]])).rows;
  const trail = async (c: Case) => (await pool.query(
    `SELECT h.new_value, h.changed_by, h.reason_category FROM worker_job_application_stage_history h
       JOIN worker_job_applications a ON a.id = h.application_id
      WHERE a.worker_id = $1 AND a.job_posting_id = $2 AND h.field_name = 'application_funnel_stage' ORDER BY h.created_at, h.id`,
    [wid[c], jid[c]])).rows;
  const auditEvents = async (c: Case) => (await pool.query(
    `SELECT status, payload->>'source' AS source FROM domain_events WHERE event = 'funnel_stage.rejected' AND payload->>'workerId' = $1`, [wid[c]])).rows;
  /** Roda o SQL numa transação que sempre desfaz: devolve o código de erro do pg, ou null se o banco aceitou. */
  const pgErrorOf = async (sql: string, params: unknown[]): Promise<string | null> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql, params);
      return null;
    } catch (err) {
      return (err as { code?: string }).code ?? 'sem-codigo';
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  };

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    for (const c of CASES) {
      sid[c] = randomUUID();
      wid[c] = (await pool.query(`INSERT INTO workers (auth_uid, email, status) VALUES ($1, $2, 'INCOMPLETE_REGISTER') RETURNING id`, [`presc114w_${RUN}_${c}`, `presc114w.${RUN}.${c}@e2e.local`])).rows[0].id;
      jid[c] = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO PRESC114W ${RUN} ${c}`])).rows[0].id;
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

  it('CA-20 completo: WITHDRAWN → 1 encuadre RECHAZADO/WORKER_WITHDREW, WJA REJECTED, trilha com changed_by = worker_self:<id> e reason_category WORKER_WITHDREW; o mesmo evento de novo não muda nada; ANALYZED/QUALIFIED atrasado deixa o card REJECTED e grava SKIPPED_WITHDRAWN', async () => {
    expect((await post(event('ca20', 'INITIATED'))).status).toBe(200);
    const withdrawn = event('ca20', 'WITHDRAWN');
    expect((await post(withdrawn)).data.outcome).toBe('CARD_MOVED');

    expect((await wja('ca20')).stage).toBe('REJECTED');
    expect(await encuadres('ca20')).toEqual([{ resultado: 'RECHAZADO', reason: 'WORKER_WITHDREW' }]);
    const last = (await trail('ca20')).pop()!;
    expect(last).toEqual({ new_value: 'REJECTED', changed_by: `worker_self:${wid.ca20}`, reason_category: 'WORKER_WITHDREW' });

    const again = await post(withdrawn);
    expect(again.data.outcome).toBe('DUPLICATE_EVENT');
    expect(await receipts('ca20')).toHaveLength(2);

    const late = await post(event('ca20', 'ANALYZED', 'QUALIFIED', 9));
    expect(late.data.outcome).toBe('SKIPPED_WITHDRAWN');
    expect((await wja('ca20')).stage).toBe('REJECTED');
    expect(await encuadres('ca20')).toEqual([{ resultado: 'RECHAZADO', reason: 'WORKER_WITHDREW' }]);
    expect((await receipts('ca20')).map((r) => r.card_outcome)).toEqual(['CARD_MOVED', 'CARD_MOVED', 'SKIPPED_WITHDRAWN']);
    expect((await auditEvents('ca20'))).toHaveLength(1);
  });

  it('outro eventId WITHDRAWN da sessão: SKIPPED_WITHDRAWN e 1 enquadre', async () => {
    expect((await post(event('outro', 'WITHDRAWN'))).data.outcome).toBe('CARD_MOVED');
    expect((await post(event('outro', 'WITHDRAWN'))).data.outcome).toBe('SKIPPED_WITHDRAWN');
    expect(await encuadres('outro')).toHaveLength(1);
    expect((await auditEvents('outro'))).toHaveLength(1);
  });

  it('o banco aceita WORKER_WITHDREW nas duas CHECKs e recusa valor desconhecido nas duas', async () => {
    const encSql = `UPDATE encuadres SET rejection_reason_category = $3 WHERE worker_id = $1 AND job_posting_id = $2`;
    expect(await pgErrorOf(encSql, [wid.ca20, jid.ca20, 'WORKER_WITHDREW'])).toBeNull();
    expect(await pgErrorOf(encSql, [wid.ca20, jid.ca20, 'VALOR_DESCONHECIDO'])).toBe('23514');
    const app = (await wja('ca20')).id;
    const histSql = `INSERT INTO worker_job_application_stage_history (application_id, field_name, old_value, new_value, reason_category)
                     VALUES ($1, 'application_funnel_stage', 'REJECTED', 'REJECTED', $2)`;
    expect(await pgErrorOf(histSql, [app, 'WORKER_WITHDREW'])).toBeNull();
    expect(await pgErrorOf(histSql, [app, 'VALOR_DESCONHECIDO'])).toBe('23514');
  });

  it('evento funnel_stage.rejected com source worker_withdrew nasce processed e nenhum domain_event de mensagem', async () => {
    expect(await auditEvents('ca20')).toEqual([{ status: 'processed', source: 'worker_withdrew' }]);
    // `application.created` (spec 123 DF-17) NÃO é mensagem: é o sinal que fecha a R01 da vaga quando o card nasce (a desistência cria a linha).
    const pending = await pool.query(`SELECT count(*) AS n FROM domain_events WHERE payload->>'workerId' = $1 AND status <> 'processed' AND event <> 'application.created'`, [wid.ca20]);
    expect(Number(pending.rows[0].n)).toBe(0);
  });

  it('card em SELECTED: intacto', async () => {
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'SELECTED', 'talentum')`, [wid.sel, jid.sel]);
    expect((await post(event('sel', 'WITHDRAWN'))).data.outcome).toBe('CARD_KEPT_HIGHER_STAGE');
    expect((await wja('sel')).stage).toBe('SELECTED');
    expect((await encuadres('sel')).every((e) => e.resultado === null && e.reason === null)).toBe(true);
    expect(await auditEvents('sel')).toHaveLength(0);
  });
});
