/**
 * regua-postulacao.e2e.test.ts — spec 123 T043 (DF-17, SUP-18), banco REAL + API REAL (stack `regua123`).
 *
 * A postulação pelo portal (rota `trackChannel`, em processo, mesma transação da candidatura) emite `application.created`;
 * o evento é entregue à API em `/api/internal/events/process` (Pub/Sub é log em teste) e o consumidor fecha a R01 e abre:
 *   cadastro incompleto → R02 do worker (+ T1); completo → R03 da vaga (+ P0); 2ª vaga com R02 aberta → mesma instância, sem passo novo.
 * Card movido no Kanban sem candidatura prévia (rota real `PUT /encuadres/:id/move`): fecha a R01 da vaga e não abre R02 nem R03.
 *
 * Outbound: nenhum. Os passos ficam SCHEDULED (Cloud Tasks desligado em NODE_ENV=test; nada dispara). Massa SINTÉTICA, sem PII.
 */
import { Pool } from 'pg';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { createApiClient, getMockToken, waitForBackend } from './helpers';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
process.env.DATABASE_URL = DATABASE_URL;
const INTERNAL_SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';

const RUN = Date.now().toString(36);
const ID = {
  patient: 'a1230000-0000-4000-c001-000000000001',
  vagaA: 'a1230000-0000-4000-c002-000000000001',
  vagaB: 'a1230000-0000-4000-c002-000000000002',
  incompleto: 'a1230000-0000-4000-c003-000000000001',
  completo: 'a1230000-0000-4000-c003-000000000002',
};
const VAGAS = [ID.vagaA, ID.vagaB];
const WORKERS = [ID.incompleto, ID.completo];

const api = createApiClient();
let pool: Pool;
let server: Server;
let baseUrl: string;

async function limpar(): Promise<void> {
  await pool.query(`DELETE FROM domain_events WHERE event = 'application.created' AND payload->>'workerId' = ANY($1::text[])`, [WORKERS]);
  await pool.query(`DELETE FROM regua_instances WHERE worker_id = ANY($1::uuid[])`, [WORKERS]); // passos e sinais caem em CASCADE
  await pool.query(`DELETE FROM encuadres WHERE job_posting_id = ANY($1::uuid[])`, [VAGAS]);
  await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id = ANY($1::uuid[])`, [VAGAS]);
  await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [VAGAS]);
  await cleanWorkerProfile(pool, WORKERS);
  await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [WORKERS]);
  await pool.query(`DELETE FROM patients WHERE id = $1`, [ID.patient]);
}

async function semearVaga(id: string, caseNumber: number): Promise<void> {
  const { rows } = await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn");
  await pool.query(
    `INSERT INTO job_postings (id, vacancy_number, case_number, patient_id, title, description, country, status, is_draft, is_test,
                               social_short_links)
     VALUES ($1, $2, $3, $4, $5, '', 'AR', 'SEARCHING', false, false, '{"site": "https://enl.example.test/x"}'::jsonb)`,
    [id, parseInt(rows[0].vn, 10), caseNumber, ID.patient, `123-postulacao-${RUN}-${caseNumber}`],
  );
  await pool.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)`, [id]); // sem recibo a vaga não é postulável
}

async function semearWorker(id: string, tag: string): Promise<void> {
  await pool.query(
    `INSERT INTO workers (id, auth_uid, email, status, country, timezone) VALUES ($1, $2, $3, 'REGISTERED', 'AR', 'America/Argentina/Buenos_Aires')`,
    [id, `uid-123-${tag}-${RUN}`, `p123-${tag}-${RUN}@example.test`],
  );
}

async function postular(tag: 'incompleto' | 'completo', jobPostingId: string): Promise<void> {
  const res = await fetch(`${baseUrl}/__track`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-uid': `uid-123-${tag}-${RUN}` },
    body: JSON.stringify({ jobPostingId, channel: 'site' }),
  });
  expect(res.status).toBe(200);
}

/** Entrega à API o `application.created` do par — o que o Pub/Sub push faria. */
async function entregar(workerId: string, vacancyId: string): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM domain_events WHERE event = 'application.created' AND payload->>'workerId' = $1 AND payload->>'vacancyId' = $2
      ORDER BY created_at DESC LIMIT 1`,
    [workerId, vacancyId],
  );
  expect(rows).toHaveLength(1);
  const data = Buffer.from(JSON.stringify({ eventId: rows[0].id })).toString('base64');
  const res = await api.post('/api/internal/events/process', { message: { data } }, { headers: { 'X-Internal-Secret': INTERNAL_SECRET } });
  expect([200, 204]).toContain(res.status);
}

const instancias = async (workerId: string, regua: string) =>
  (await pool.query<{ id: string; job_posting_id: string | null; ended_at: Date | null; end_reason: string | null }>(
    `SELECT id, job_posting_id, ended_at, end_reason FROM regua_instances WHERE worker_id = $1 AND regua = $2 ORDER BY started_at`, [workerId, regua],
  )).rows;
const passos = async (instanceId: string) =>
  (await pool.query<{ id: string; step_code: string; medium: string; status: string }>(
    `SELECT id, step_code, medium, status FROM regua_steps WHERE instance_id = $1 ORDER BY step_code, medium`, [instanceId],
  )).rows;

beforeAll(async () => {
  await waitForBackend(api);
  pool = new Pool({ connectionString: DATABASE_URL });
  await limpar();
  await pool.query(`INSERT INTO patients (id, clickup_task_id, country, first_name, last_name) VALUES ($1, 'postulacao-123', 'AR', 'Ficticia', 'QA')`, [ID.patient]);
  await semearVaga(ID.vagaA, 99123101);
  await semearVaga(ID.vagaB, 99123102);
  await semearWorker(ID.incompleto, 'incompleto');
  await semearWorker(ID.completo, 'completo');
  await completeWorkerProfile(pool, ID.completo, 'validated');

  const express = (await import('express')).default;
  const { WorkerApplicationsController } = await import('@modules/matching');
  const app = express();
  app.use(express.json());
  const apply = new WorkerApplicationsController();
  app.post('/__track', (req, res) => {
    (req as any).user = { uid: String(req.headers['x-test-uid']) };
    void apply.trackChannel(req, res);
  });
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await limpar();
  await pool.end();
  const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
  await DatabaseConnection.getInstance().getPool().end().catch(() => undefined);
});

describe('application.created abre a régua certa (DF-17)', () => {
  it('controle: o par começa sem instância e sem evento', async () => {
    expect(await instancias(ID.incompleto, 'R02_PENDING_PROFILE')).toHaveLength(0);
    expect(await instancias(ID.completo, 'R03_PRESCREENING')).toHaveLength(0);
  });

  it('cadastro incompleto: postular pelo portal abre a R02 do worker com o T1 agendado', async () => {
    await postular('incompleto', ID.vagaA);
    await entregar(ID.incompleto, ID.vagaA);

    const r02 = await instancias(ID.incompleto, 'R02_PENDING_PROFILE');
    expect(r02).toHaveLength(1);
    expect(r02[0].job_posting_id).toBeNull();
    expect(r02[0].ended_at).toBeNull();
    const steps = await passos(r02[0].id);
    expect(steps.filter((s) => s.step_code === 'T1').map((s) => [s.medium, s.status])).toEqual([['EMAIL', 'SCHEDULED'], ['WHATSAPP', 'SCHEDULED']]);
    expect(await instancias(ID.incompleto, 'R03_PRESCREENING')).toHaveLength(0);
  });

  it('2ª vaga com a R02 aberta: mesma instância, nenhum passo novo (nem id novo)', async () => {
    const [antes] = await instancias(ID.incompleto, 'R02_PENDING_PROFILE');
    const passosAntes = await passos(antes.id);

    await postular('incompleto', ID.vagaB);
    await entregar(ID.incompleto, ID.vagaB);

    const depois = await instancias(ID.incompleto, 'R02_PENDING_PROFILE');
    expect(depois.map((i) => i.id)).toEqual([antes.id]);
    expect(await passos(antes.id)).toEqual(passosAntes);
  });

  it('cadastro completo: fecha a R01 da vaga e abre a R03 daquela vaga com o P0 agendado', async () => {
    const r01 = await pool.query<{ id: string }>(
      `INSERT INTO regua_instances (regua, worker_id, job_posting_id) VALUES ('R01_INVITE', $1, $2) RETURNING id`, [ID.completo, ID.vagaA],
    );
    await pool.query(
      `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status) VALUES ($1, 'C_L1', 'WHATSAPP', 'NONE', now() + interval '1 day', 'SCHEDULED')`,
      [r01.rows[0].id],
    );

    await postular('completo', ID.vagaA);
    await entregar(ID.completo, ID.vagaA);

    const [fechada] = await instancias(ID.completo, 'R01_INVITE');
    expect(fechada.ended_at).not.toBeNull();
    expect(fechada.end_reason).toBe('STOPPED_BY_EVENT');
    expect((await passos(r01.rows[0].id)).map((s) => s.status)).toEqual(['CANCELLED']);

    const r03 = await instancias(ID.completo, 'R03_PRESCREENING');
    expect(r03).toHaveLength(1);
    expect(r03[0].job_posting_id).toBe(ID.vagaA);
    expect((await passos(r03[0].id)).filter((s) => s.step_code === 'P0').map((s) => s.status)).toEqual(['SCHEDULED', 'SCHEDULED']);
    expect(await instancias(ID.completo, 'R02_PENDING_PROFILE')).toHaveLength(0);
  });

  it('reentrega do mesmo evento (retry do Pub/Sub ou sweep) não duplica instância nem passo', async () => {
    const [r03] = await instancias(ID.completo, 'R03_PRESCREENING');
    const antes = await passos(r03.id);
    await entregar(ID.completo, ID.vagaA);
    expect(await instancias(ID.completo, 'R03_PRESCREENING')).toHaveLength(1);
    expect(await passos(r03.id)).toEqual(antes);
  });

  it('operação move no Kanban quem não tinha candidatura: fecha a R01 da vaga e não abre R02 nem R03', async () => {
    await pool.query(`INSERT INTO regua_instances (regua, worker_id, job_posting_id) VALUES ('R01_INVITE', $1, $2)`, [ID.completo, ID.vagaB]);
    const enc = await pool.query<{ id: string }>(
      `INSERT INTO encuadres (worker_id, job_posting_id, resultado, dedup_hash) VALUES ($1, $2, 'PENDIENTE', $3) RETURNING id`,
      [ID.completo, ID.vagaB, `dedup-123-${RUN}`],
    );
    const token = await getMockToken(api, { uid: `adm-123-${RUN}`, email: `adm-123-${RUN}@example.test`, role: 'admin' });
    const res = await api.put(
      `/api/admin/encuadres/${enc.rows[0].id}/move`,
      { targetStage: 'SELECTED', role: 'TITULAR', reasonCategory: 'ENCUADRE_ANTECIPADO' },
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(res.status).toBe(200);
    await entregar(ID.completo, ID.vagaB);

    const r01 = (await instancias(ID.completo, 'R01_INVITE')).find((i) => i.job_posting_id === ID.vagaB);
    expect(r01?.end_reason).toBe('STOPPED_BY_EVENT');
    expect((await instancias(ID.completo, 'R03_PRESCREENING')).filter((i) => i.job_posting_id === ID.vagaB)).toEqual([]);
    expect(await instancias(ID.completo, 'R02_PENDING_PROFILE')).toEqual([]);
  });
});
