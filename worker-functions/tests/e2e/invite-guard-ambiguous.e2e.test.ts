/**
 * invite-guard-ambiguous.e2e.test.ts — spec 103, CA-12 (DF-8)
 *
 * Uma linha da outbox que falhou de forma AMBÍGUA (`failed`, `error` começando em "unknown outcome:")
 * continua barrando o convite da MESMA vaga por 7 dias, como a `pending` barrava antes da spec.
 *
 * API real (mock auth) + Postgres real. Envios reais = 0: o caso que passa do guard chega a um Twilio
 * NÃO configurado nesta stack e responde 502 sem chamar provedor nenhum.
 */
import axios, { AxiosInstance } from 'axios';
import { Pool } from 'pg';
import { grantDefaultCountries } from './helpers/countryGrant';

// Os casos CONTROLE esperam 502 por Twilio NÃO configurado. O docker-compose.dev.yml repassa
// TWILIO_ACCOUNT_SID do host: com credencial real, esses casos chamariam o Twilio de verdade.
if (process.env.TWILIO_ACCOUNT_SID) {
  throw new Error('e2e não pode rodar com credencial Twilio real');
}

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SLUG = 'ar_vacancy_match_complete';
const CASE_NUMBER = 88103;
const UID = 'ts-ig103-worker-uid';

describe('CA-12 — falha ambígua na mesma vaga continua barrando (guard de convite)', () => {
  let api: AxiosInstance;
  let pool: Pool;
  let token = '';
  let workerId = '';
  let vacancyId = '';

  const invite = () =>
    api.post('/api/admin/messaging/whatsapp/vacancy-match', { workerId, jobPostingId: vacancyId }, { headers: { Authorization: `Bearer ${token}` } });

  const seedOutbox = async (status: string, error: string | null, ageDays: number) => {
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = $1`, [workerId]);
    await pool.query(
      `INSERT INTO messaging_outbox (worker_id, job_posting_id, template_slug, variables, status, error, created_at)
       VALUES ($1, $2, $3, '{}'::jsonb, $4, $5, NOW() - ($6 * INTERVAL '1 day'))`,
      [workerId, vacancyId, SLUG, status, error, ageDays],
    );
  };

  beforeAll(async () => {
    api = axios.create({ baseURL: API_URL, headers: { 'Content-Type': 'application/json' }, validateStatus: () => true });
    pool = new Pool({ connectionString: DATABASE_URL });
    await grantDefaultCountries('admin-ig103-uid', { force: true });
    const t = await api.post('/api/test/auth/token', { uid: 'admin-ig103-uid', email: 'admin-ig103@e2e.test', role: 'admin' });
    token = t.data.data.token;
    const w = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, status, country, timezone)
       VALUES ($1, 'ig103@e2e.test', '+5491177703103', 'REGISTERED', 'AR', 'America/Argentina/Buenos_Aires') RETURNING id`,
      [UID],
    );
    workerId = w.rows[0].id;
    const jp = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (case_number, title, status, description) VALUES ($1, 'Vaga IG103', 'SEARCHING', NULL) RETURNING id`,
      [CASE_NUMBER],
    );
    vacancyId = jp.rows[0].id;
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = $1`, [workerId]).catch(() => {});
    await pool.query(`DELETE FROM workers WHERE auth_uid = $1`, [UID]).catch(() => {});
    await pool.query(`DELETE FROM job_postings WHERE case_number = $1`, [CASE_NUMBER]).catch(() => {});
    await pool.end();
  });

  it('failed "unknown outcome: provider no response" de 1 dia → 422 ALREADY_INVITED', async () => {
    await seedOutbox('failed', 'unknown outcome: provider no response', 1);
    const res = await invite();
    expect(res.status).toBe(422);
    expect(res.data.error).toBe('ALREADY_INVITED');
  });

  it('sending de 1 dia (pode ter saído) → 422 ALREADY_INVITED', async () => {
    await seedOutbox('sending', null, 1);
    const res = await invite();
    expect(res.status).toBe(422);
    expect(res.data.error).toBe('ALREADY_INVITED');
  });

  it('CONTROLE: a mesma linha com 8 dias não barra (o guard passa; Twilio ausente → 502, sem envio)', async () => {
    await seedOutbox('failed', 'unknown outcome: provider no response', 8);
    const res = await invite();
    expect(res.status).toBe(502);
  });

  it('CONTROLE: failed comum (recusa, sem "unknown outcome") de 1 dia não barra', async () => {
    await seedOutbox('failed', 'Twilio error: x', 1);
    const res = await invite();
    expect(res.status).toBe(502);
  });
});
