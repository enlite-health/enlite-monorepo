/**
 * prescreening-eligibility.e2e.test.ts (114, T024) — GET /api/worker-applications/prescreening-eligibility.
 * Consulta só de leitura: cadastro da prestadora + "vaga aceita". Dados inventados. Roda no CI.
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import { createApiClient, createPatientFixture, getMockToken, waitForBackend } from './helpers';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';
import { gravarReciboDeCarga } from './helpers/reciboDeCarga';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const PATH = '/api/worker-applications/prescreening-eligibility';

describe('GET /api/worker-applications/prescreening-eligibility', () => {
  const api = createApiClient();
  let pool: Pool;
  let patientId: string;
  let vacancyId: string;
  let bajaVacancyId: string;
  const W: Record<string, { id: string; uid: string; email: string }> = {};

  async function makeWorker(status: 'REGISTERED' | 'INCOMPLETE_REGISTER' | 'DISABLED', tag: string) {
    const uid = `uid-pe-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const email = `pe-${tag}-${Date.now()}@e2e.test`;
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, status, country, timezone)
       VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires') RETURNING id`,
      [uid, email, status],
    );
    return { id: rows[0].id, uid, email };
  }
  const get = async (w: { uid: string; email: string }, jobPostingId: string) => {
    const token = await getMockToken(api, { uid: w.uid, email: w.email, role: 'worker' });
    return api.get(PATH, { params: { jobPostingId }, headers: { Authorization: `Bearer ${token}` } });
  };

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    patientId = await createPatientFixture(pool, 'prescreening-elig');
    const mk = async (status: string, caseNumber: number) =>
      (await pool.query<{ id: string }>(
        `INSERT INTO job_postings (title, country, status, patient_id, case_number, is_draft)
         VALUES ('Caso E2E prescreening elig', 'AR', $1, $2, $3, false) RETURNING id`,
        [status, patientId, caseNumber],
      )).rows[0].id;
    vacancyId = await mk('SEARCHING', 99981);
    bajaVacancyId = await mk('DE_BAJA', 99982);
    await gravarReciboDeCarga(pool, vacancyId); // spec 120: APPLICABLE exige o recibo da carga do questionário
    W.REG = await makeWorker('REGISTERED', 'reg');
    await completeWorkerProfile(pool, W.REG.id, 'validated');
    W.INC = await makeWorker('INCOMPLETE_REGISTER', 'inc');
    W.DIS = await makeWorker('DISABLED', 'dis');
  });

  afterAll(async () => {
    if (!pool) return;
    const wids = Object.values(W).map((w) => w.id);
    await pool.query(`DELETE FROM worker_blocked_applications WHERE worker_id = ANY($1::uuid[])`, [wids]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [wids]);
    await cleanWorkerProfile(pool, wids);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [wids]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [[vacancyId, bajaVacancyId]]);
    await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    await pool.end();
  });

  it('sem Authorization → 401', async () => {
    const res = await api.get(PATH, { params: { jobPostingId: vacancyId } });
    expect(res.status).toBe(401);
  });

  it('REGISTERED e vaga SEARCHING com paciente → 200 { worker: { id, canApply: true, missingFields: [] }, vacancy: { accepts: true, reason: APPLICABLE } }', async () => {
    const res = await get(W.REG, vacancyId);
    expect(res.status).toBe(200);
    expect(res.data).toEqual({
      worker: { id: W.REG.id, canApply: true, missingFields: [] },
      vacancy: { accepts: true, reason: 'APPLICABLE' },
    });
  });

  it('INCOMPLETE_REGISTER → canApply false e missingFields array não vazio', async () => {
    const res = await get(W.INC, vacancyId);
    expect(res.status).toBe(200);
    expect(res.data.worker.canApply).toBe(false);
    expect(Array.isArray(res.data.worker.missingFields)).toBe(true);
    expect(res.data.worker.missingFields.length).toBeGreaterThan(0);
  });

  it('DISABLED → canApply false e missingFields []', async () => {
    const res = await get(W.DIS, vacancyId);
    expect(res.status).toBe(200);
    expect(res.data.worker).toEqual({ canApply: false, missingFields: [] });
  });

  it('vaga DE_BAJA → accepts false, reason DE_BAJA', async () => {
    const res = await get(W.REG, bajaVacancyId);
    expect(res.status).toBe(200);
    expect(res.data.vacancy).toEqual({ accepts: false, reason: 'DE_BAJA' });
  });

  it('vaga inexistente (uuid sorteado) → accepts false, reason NOT_PUBLISHABLE', async () => {
    const res = await get(W.REG, randomUUID());
    expect(res.status).toBe(200);
    expect(res.data.vacancy).toEqual({ accepts: false, reason: 'NOT_PUBLISHABLE' });
  });

  it('a consulta não grava: count em worker_blocked_applications e em worker_job_applications da prestadora INCOMPLETE antes e depois é igual', async () => {
    const count = async () => {
      const q = (t: string) => pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${t} WHERE worker_id = $1`, [W.INC.id]);
      return [(await q('worker_blocked_applications')).rows[0].n, (await q('worker_job_applications')).rows[0].n];
    };
    const before = await count();
    await get(W.INC, vacancyId);
    expect(await count()).toEqual(before);
  });
});
