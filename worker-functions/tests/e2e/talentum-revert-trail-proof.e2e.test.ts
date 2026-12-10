/**
 * talentum-revert-trail-proof.e2e.test.ts — Postgres REAL, processador in-process (sem API, sem HTTP).
 *
 * Spec 111, decisão 8: a reversão de rejeição automática aceita, além do evento `auto_not_qualified`/`auto_expired`,
 * a última linha da trilha com old_value='NOT_QUALIFIED', new_value='REJECTED' e autor automático (o lote da migration 191,
 * 25/05, tem 35 linhas assim e 0 evento). "Sem autor" sozinho NÃO prova nada (QUALIFIED → REJECTED sem autor existe e não é veredito).
 *
 *  1. NOT_QUALIFIED→REJECTED sem autor + QUALIFIED novo: card QUALIFIED, card_outcome CARD_MOVED
 *  2. QUALIFIED→REJECTED sem autor + QUALIFIED novo: card continua REJECTED
 *  3. NOT_QUALIFIED→REJECTED com uid humano por último: card continua REJECTED
 */
import { Pool } from 'pg';
import { PrescreeningCardSync } from '../../src/modules/matching/application/prescreening/PrescreeningCardSync';
import { TalentumPrescreeningRepository } from '../../src/modules/matching/infrastructure/TalentumPrescreeningRepository';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `revtrail${Date.now()}`;

type Processor = {
  upsertApplicationAndEmitEvent(workerId: string, jobPostingId: string, stage: string, score: number, prescreeningId?: string): Promise<string>;
};

describe('reversão de rejeição automática: prova alternativa pela trilha (decisão 8)', () => {
  let pool: Pool;
  let processor: Processor;
  const workerIds: string[] = [];
  const jobIds: string[] = [];

  /** Card REJECTED cuja ÚLTIMA linha da trilha é exatamente (oldValue → REJECTED, changedBy); sem evento auto_*. */
  async function seedRejected(key: string, oldValue: string, changedBy: string | null) {
    const w = (await pool.query(
      `INSERT INTO workers (auth_uid, email, status) VALUES ($1, $2, 'INCOMPLETE_REGISTER') RETURNING id`,
      [`${TAG}-${key}`, `${TAG}.${key}@test.local`],
    )).rows[0].id as string;
    const j = (await pool.query(
      `INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO ${TAG} ${key}`],
    )).rows[0].id as string;
    workerIds.push(w); jobIds.push(j);
    const app = (await pool.query(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source)
       VALUES ($1, $2, 'REJECTED', 'talentum') RETURNING id`, [w, j],
    )).rows[0].id as string;
    // O gatilho já gravou a linha do INSERT; a trilha do cenário é só a que o teste escreve.
    await pool.query(`DELETE FROM worker_job_application_stage_history WHERE application_id = $1`, [app]);
    await pool.query(
      `INSERT INTO worker_job_application_stage_history (application_id, field_name, old_value, new_value, changed_by)
       VALUES ($1, 'application_funnel_stage', $2, 'REJECTED', $3)`, [app, oldValue, changedBy],
    );
    return { w, j };
  }

  const stageOf = async (w: string, j: string) => (await pool.query(
    `SELECT application_funnel_stage AS s FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [w, j],
  )).rows[0].s as string;

  beforeAll(() => {
    pool = new Pool({ connectionString: DATABASE_URL });
    // O upsert do card mora em `PrescreeningCardSync` (spec 114); o teste o exercita direto, como antes fazia pelo processador.
    processor = new PrescreeningCardSync(
      new TalentumPrescreeningRepository(pool), pool,
      { publish: jest.fn().mockResolvedValue(undefined) } as never, { notify: async () => undefined },
    ) as unknown as Processor;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [workerIds]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [jobIds]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    await pool.end();
  });

  it('1. NOT_QUALIFIED→REJECTED sem autor + QUALIFIED novo: card QUALIFIED e CARD_MOVED', async () => {
    const { w, j } = await seedRejected('c1', 'NOT_QUALIFIED', null);
    expect(await processor.upsertApplicationAndEmitEvent(w, j, 'QUALIFIED', 80)).toBe('CARD_MOVED');
    expect(await stageOf(w, j)).toBe('QUALIFIED');
  });

  it('2. QUALIFIED→REJECTED sem autor + QUALIFIED novo: card continua REJECTED', async () => {
    const { w, j } = await seedRejected('c2', 'QUALIFIED', null);
    expect(await processor.upsertApplicationAndEmitEvent(w, j, 'QUALIFIED', 80)).toBe('CARD_KEPT_HIGHER_STAGE');
    expect(await stageOf(w, j)).toBe('REJECTED');
  });

  it('3. NOT_QUALIFIED→REJECTED com uid humano por último: card continua REJECTED', async () => {
    const { w, j } = await seedRejected('c3', 'NOT_QUALIFIED', 'uid-humano-revtrail');
    expect(await processor.upsertApplicationAndEmitEvent(w, j, 'QUALIFIED', 80)).toBe('CARD_KEPT_HIGHER_STAGE');
    expect(await stageOf(w, j)).toBe('REJECTED');
  });
});
