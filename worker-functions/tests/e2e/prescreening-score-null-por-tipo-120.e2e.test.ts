/**
 * Spec 120 T707b (escala-nota.md §6 item 7) — o `null` do evento de pré-screening por TIPO, no banco real.
 * Só o ANALYZED fala da nota: sem média (falha do motor) APAGA; INITIATED/IN_PROGRESS/COMPLETED/EXPIRED/WITHDRAWN
 * PRESERVAM a nota que já estava na linha (a do matchmaking ou do webhook legado). O webhook legado grava sempre.
 * Dados sintéticos (ids e enums). Canal real: nenhum (Pub/Sub e notificador são duplos).
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { TalentumPrescreeningRepository } from '../../src/modules/matching/infrastructure/TalentumPrescreeningRepository';
import { ProcessPrescreeningServiceEvent } from '../../src/modules/matching/application/prescreening/ProcessPrescreeningServiceEvent';
import { PrescreeningCardSync } from '../../src/modules/matching/application/prescreening/PrescreeningCardSync';
import type { PrescreeningServiceEvent } from '../../src/modules/matching/domain/prescreeningEventContract';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = Date.now().toString(36);
const CASES = ['seq', 'expira', 'desiste', 'nova', 'legado'] as const;
type Case = (typeof CASES)[number];

describe('nota do pré-screening × tipo de evento (banco real, T707b)', () => {
  let pool: Pool;
  let uc: ProcessPrescreeningServiceEvent;
  const wid = {} as Record<Case, string>;
  const jid = {} as Record<Case, string>;
  const sid = {} as Record<Case, string>;
  let minute = 0;

  const event = (c: Case, type: PrescreeningServiceEvent['type'], verdict: PrescreeningServiceEvent['verdict'] = null, score: number | null = null): PrescreeningServiceEvent => ({
    eventId: randomUUID(), type, sessionId: sid[c], workerId: wid[c], jobPostingId: jid[c], verdict, score,
    source: type === 'WITHDRAWN' ? 'worker' : 'engine', occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString(),
  });
  const row = async (c: Case) => (await pool.query(
    `SELECT application_funnel_stage AS stage, match_score FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [wid[c], jid[c]],
  )).rows[0];
  const seed = (c: Case) => pool.query(
    `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, match_score, source) VALUES ($1, $2, 'PRE_SCREENING', 5.5, 'system')`,
    [wid[c], jid[c]],
  );

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
    uc = new ProcessPrescreeningServiceEvent(pool, new TalentumPrescreeningRepository(pool), { publish: jest.fn(async () => undefined) } as any, { notify: jest.fn(async () => undefined) } as any);
    for (const c of CASES) {
      sid[c] = randomUUID();
      wid[c] = (await pool.query(`INSERT INTO workers (auth_uid, email, status) VALUES ($1, $2, 'INCOMPLETE_REGISTER') RETURNING id`, [`presc120n_${RUN}_${c}`, `presc120n.${RUN}.${c}@e2e.local`])).rows[0].id;
      jid[c] = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO PRESC120N ${RUN} ${c}`])).rows[0].id;
    }
  });

  afterAll(async () => {
    const w = Object.values(wid);
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = ANY($1::uuid[])`, [Object.values(sid)]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [w]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [Object.values(jid)]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [w]);
    await pool.end();
  });

  it('INITIATED, IN_PROGRESS e COMPLETED preservam 5.50; ANALYZED sem média apaga; ANALYZED com 7,5 grava 7.5', async () => {
    await seed('seq');
    for (const t of ['INITIATED', 'IN_PROGRESS', 'COMPLETED'] as const) {
      await uc.execute(event('seq', t));
      expect(Number((await row('seq')).match_score)).toBe(5.5);
    }
    await uc.execute(event('seq', 'ANALYZED', 'IN_DOUBT', null));
    expect((await row('seq')).match_score).toBeNull();
    await uc.execute(event('seq', 'ANALYZED', 'QUALIFIED', 7.5));
    expect(Number((await row('seq')).match_score)).toBe(7.5);
  });

  it('EXPIRED preserva 5.50 (e a etapa vira REJECTED)', async () => {
    await seed('expira');
    await uc.execute(event('expira', 'EXPIRED', 'EXPIRED'));
    const r = await row('expira');
    expect(r.stage).toBe('REJECTED');
    expect(Number(r.match_score)).toBe(5.5);
  });

  it('WITHDRAWN preserva 5.50 (e a etapa vira REJECTED)', async () => {
    await seed('desiste');
    await uc.execute(event('desiste', 'WITHDRAWN'));
    const r = await row('desiste');
    expect(r.stage).toBe('REJECTED');
    expect(Number(r.match_score)).toBe(5.5);
  });

  it('linha nova (sem semente) com INITIATED nasce NULL, nunca 0 (D-21)', async () => {
    await uc.execute(event('nova', 'INITIATED'));
    expect((await row('nova')).match_score).toBeNull();
  });

  it('webhook legado (overwrite default) com score 0 continua gravando 0 por cima de 5.50', async () => {
    await seed('legado');
    const sync = new PrescreeningCardSync(new TalentumPrescreeningRepository(pool), pool, { publish: jest.fn(async () => undefined) } as any, { notify: jest.fn(async () => undefined) } as any);
    await sync.syncCard(
      { id: 'legado', workerId: wid.legado, jobPostingId: jid.legado, externalRef: 'legado', status: 'IN_DOUBT' },
      { subtype: 'ANALYZED', statusLabel: 'IN_DOUBT', score: 0 },
      false,
      async () => undefined,
    );
    expect(Number((await row('legado')).match_score)).toBe(0);
  });
});
