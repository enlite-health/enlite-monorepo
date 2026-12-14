/**
 * prescreening-questionnaire-load.e2e.test.ts @integration — spec 114 (T022).
 *
 * `POST /api/internal/prescreening/job-postings/:id/load` pela borda (HTTP real + banco). Sem caminho feliz: o serviço
 * real ainda não expõe o PUT (o feliz é do unitário). Fixture inventada; canal real: nenhum.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = Date.now().toString(36);
const internalHeaders = () => ({ 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' });
const load = (id: string) => `/api/internal/prescreening/job-postings/${id}/load`;

describe('prescreening-service: carga da vaga no monólito (spec 114, T022) @integration', () => {
  const api = createApiClient();
  let pool: Pool;
  let emptyJob: string;
  let oneJob: string;

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    emptyJob = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO PRESC114 LOAD VAZIA ${RUN}`])).rows[0].id;
    oneJob = (await pool.query(`INSERT INTO job_postings (title, description, status) VALUES ($1, 'test', 'SEARCHING') RETURNING id`, [`CASO PRESC114 LOAD UMA ${RUN}`])).rows[0].id;
    await pool.query(
      `INSERT INTO job_posting_prescreening_questions (job_posting_id, question_order, question, desired_response, weight) VALUES ($1, 1, 'PERGUNTA-SENTINELA-01', 'ESPERADA-SENTINELA-01', 5)`,
      [oneJob],
    );
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [[emptyJob, oneJob]]);
    await pool.end();
  });

  it('sem identidade → 403', async () => {
    const res = await api.post(load(oneJob), {}, { headers: {} });
    expect(res.status).toBe(403);
  });

  it('id que não é uuid → 400', async () => {
    const res = await api.post(load('nao-e-uuid'), {}, { headers: internalHeaders() });
    expect(res.status).toBe(400);
  });

  it('vaga inexistente (uuid sorteado) → 404', async () => {
    const res = await api.post(load(randomUUID()), {}, { headers: internalHeaders() });
    expect(res.status).toBe(404);
  });

  it('vaga sem pergunta → 409 NO_QUESTIONS', async () => {
    const res = await api.post(load(emptyJob), {}, { headers: internalHeaders() });
    expect(res.status).toBe(409);
    expect(res.data.code).toBe('NO_QUESTIONS');
  });

  it('vaga com 1 pergunta e PRESCREENING_SERVICE_URL ausente na stack → 503 e a contagem em job_posting_prescreening_questions segue 1', async () => {
    const res = await api.post(load(oneJob), {}, { headers: internalHeaders() });
    expect(res.status).toBe(503);
    expect(res.data.code).toBe('PRESCREENING_SERVICE_UNAVAILABLE');
    const n = (await pool.query(`SELECT count(*)::int AS n FROM job_posting_prescreening_questions WHERE job_posting_id = $1`, [oneJob])).rows[0].n;
    expect(n).toBe(1);
  });
});
