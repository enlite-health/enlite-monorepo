/**
 * feed-prescreening-completed.integration.test.ts @integration — `prescreening_completed` do feed do prestador
 * (GET /api/workers/me/jobs): a sessão MAIS RECENTE do par (prestador, vaga) tem recibo COMPLETED?
 * Mesma derivação do selo do Kanban (svs do WJAFunnelController): por SESSÃO, não pelo tipo do último recibo.
 * Banco real; o recibo não tem FK (608), então o par é só um par de uuids inventados. Só ids e enums; canal real: nenhum.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { latestPrescreeningSessionCompletedSql } from '../../src/modules/matching/infrastructure/prescreeningSessionSql';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const COMPLETED_SQL = `SELECT ${latestPrescreeningSessionCompletedSql('$1::uuid', '$2::uuid')} AS completed`;

describe('prescreening_completed do feed (sessão mais recente do par) @integration', () => {
  let pool: Pool;
  const jobs: string[] = [];

  const mkJob = () => { const id = randomUUID(); jobs.push(id); return id; };
  const receipt = (o: { session: string; worker: string; job: string; type: string; at: string; receivedAt?: string }) =>
    pool.query(
      `INSERT INTO prescreening_event_receipt (event_id, session_id, worker_id, job_posting_id, event_type, source, occurred_at, received_at, card_outcome)
       VALUES ($1, $2, $3, $4, $5, 'engine', $6, $7, 'CARD_SAME_STAGE')`,
      [randomUUID(), o.session, o.worker, o.job, o.type, o.at, o.receivedAt ?? o.at],
    );
  const completed = async (worker: string, job: string) => (await pool.query(COMPLETED_SQL, [worker, job])).rows[0].completed;

  beforeAll(() => { pool = new Pool({ connectionString: DATABASE_URL }); });
  afterAll(async () => {
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE job_posting_id = ANY($1::uuid[])`, [jobs]);
    await pool.end();
  });

  it('sessão mais recente com COMPLETED → true', async () => {
    const [w, j, s] = [randomUUID(), mkJob(), randomUUID()];
    await receipt({ session: s, worker: w, job: j, type: 'INITIATED', at: '2026-12-01T10:00:00Z' });
    await receipt({ session: s, worker: w, job: j, type: 'COMPLETED', at: '2026-12-01T10:20:00Z' });
    expect(await completed(w, j)).toBe(true);
  });

  it('só INITIATED / IN_PROGRESS → false', async () => {
    const [w, j, s] = [randomUUID(), mkJob(), randomUUID()];
    await receipt({ session: s, worker: w, job: j, type: 'INITIATED', at: '2026-12-01T10:00:00Z' });
    await receipt({ session: s, worker: w, job: j, type: 'IN_PROGRESS', at: '2026-12-01T10:05:00Z' });
    expect(await completed(w, j)).toBe(false);
  });

  it('sessão antiga COMPLETED e sessão MAIS NOVA ainda aberta → false (vale a mais recente, como o selo do Kanban)', async () => {
    const [w, j] = [randomUUID(), mkJob()];
    const [velha, nova] = [randomUUID(), randomUUID()];
    await receipt({ session: velha, worker: w, job: j, type: 'COMPLETED', at: '2026-12-01T10:00:00Z' });
    await receipt({ session: nova, worker: w, job: j, type: 'INITIATED', at: '2026-12-02T09:00:00Z' });
    expect(await completed(w, j)).toBe(false);
  });

  it('COMPLETED e ANALYZED com o mesmo occurred_at, em qualquer ordem de chegada → true (por sessão, não pelo último recibo)', async () => {
    const [w, j, s] = [randomUUID(), mkJob(), randomUUID()];
    await receipt({ session: s, worker: w, job: j, type: 'COMPLETED', at: '2026-12-01T10:20:00Z', receivedAt: '2026-12-01T10:20:01Z' });
    await receipt({ session: s, worker: w, job: j, type: 'ANALYZED', at: '2026-12-01T10:20:00Z', receivedAt: '2026-12-01T10:20:05Z' });
    expect(await completed(w, j)).toBe(true);
  });

  it('sem recibo → false (nunca null); recibo de OUTRO prestador na mesma vaga e do MESMO prestador em outra vaga não contam', async () => {
    const [w, outro, j, outraVaga] = [randomUUID(), randomUUID(), mkJob(), mkJob()];
    expect(await completed(w, j)).toBe(false);
    await receipt({ session: randomUUID(), worker: outro, job: j, type: 'COMPLETED', at: '2026-12-01T10:20:00Z' });
    await receipt({ session: randomUUID(), worker: w, job: outraVaga, type: 'COMPLETED', at: '2026-12-01T10:20:00Z' });
    expect(await completed(w, j)).toBe(false);
  });
});
