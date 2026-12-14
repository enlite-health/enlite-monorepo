/**
 * prescreening-can-apply-recibo.e2e.test.ts — spec 120 T510 (DF-6/DF-7), banco REAL, Express em processo.
 *
 * Contrato do 4º estado: vaga PUBLICÁVEL sem recibo (`prescreening_questionnaire_load`) é `NO_QUESTIONNAIRE`:
 *  feed e página → `can_apply=false`; apply → 409 `VACANCY_NOT_PUBLISHABLE` (código existente); elegibilidade → `{accepts:true, reason:'COPY_NOT_LOADED'}`.
 * Com recibo → `can_apply=true`, apply 200, `APPLICABLE`. O link da Talentum NÃO entra no critério (a vaga sem recibo tem link e segue false).
 * A Luz (quase-match) está quebrada no banco por defeito anterior (jp.patient_zone, ver vacancyEffectiveFields.singleSource), então a prova dela é o
 * SQL capturado por espião: contém o fragmento único e nenhum `talentum_whatsapp_url`.
 *
 * Outbound: nenhum (rotas só leem; apply grava WJA/encuadre locais). Dados SINTÉTICOS (@example.test / .invalid), sem PII.
 */
import { Pool } from 'pg';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
process.env.DATABASE_URL = DATABASE_URL;

const RUN = Date.now().toString(36);
const ID = {
  patient: 'a1200000-0000-4000-c001-000000000001',
  comRecibo: 'a1200000-0000-4000-c002-000000000001',
  semRecibo: 'a1200000-0000-4000-c002-000000000002',
  worker: 'a1200000-0000-4000-c003-000000000001',
};
const JOBS = [ID.comRecibo, ID.semRecibo];
const LINK = 'http://talentum.invalid/public/pre-screening/x/chat';

let pool: Pool;
let server: Server;
let baseUrl: string;

async function limpar(): Promise<void> {
  await pool.query(`DELETE FROM encuadres WHERE job_posting_id = ANY($1::uuid[])`, [JOBS]);
  await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id = ANY($1::uuid[])`, [JOBS]);
  await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [JOBS]); // recibo cai em CASCADE
  await cleanWorkerProfile(pool, [ID.worker]);
  await pool.query(`DELETE FROM workers WHERE id = $1`, [ID.worker]);
  await pool.query(`DELETE FROM patients WHERE id = $1`, [ID.patient]);
}

async function semearVaga(id: string, caseNumber: number): Promise<void> {
  const { rows } = await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn");
  await pool.query(
    `INSERT INTO job_postings (id, vacancy_number, case_number, patient_id, title, description, country, status, is_draft, is_test,
                               talentum_whatsapp_url, social_short_links)
     VALUES ($1, $2, $3, $4, $5, '', 'AR', 'SEARCHING', false, false, $6, '{"site": "https://enl.example.test/x"}'::jsonb)`,
    [id, parseInt(rows[0].vn, 10), caseNumber, ID.patient, `120-recibo-${RUN}-${caseNumber}`, LINK],
  );
}

async function get(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`);
  return { status: res.status, body: await res.json() };
}

async function track(jobPostingId: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}/__track`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-test-uid': `uid-120-recibo-${RUN}` },
    body: JSON.stringify({ jobPostingId, channel: 'site' }),
  });
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL });
  await limpar();
  await pool.query(`INSERT INTO patients (id, clickup_task_id, country, first_name, last_name) VALUES ($1, 'recibo-120', 'AR', 'Ficticia', 'Teste')`, [ID.patient]);
  await semearVaga(ID.comRecibo, 99120101);
  await semearVaga(ID.semRecibo, 99120102);
  await pool.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)`, [ID.comRecibo]);
  await pool.query(
    `INSERT INTO workers (id, auth_uid, email, status, country, timezone) VALUES ($1, $2, $3, 'REGISTERED', 'AR', 'America/Argentina/Buenos_Aires')`,
    [ID.worker, `uid-120-recibo-${RUN}`, `recibo-120-${RUN}@example.test`],
  );
  await completeWorkerProfile(pool, ID.worker, 'unvalidated');

  const express = (await import('express')).default;
  const { PublicJobsController, PublicVacancyController, WorkerApplicationsController } = await import('@modules/matching');
  const app = express();
  app.use(express.json());
  const jobs = new PublicJobsController();
  const vacancy = new PublicVacancyController();
  const apply = new WorkerApplicationsController();
  app.get('/api/public/v1/jobs', (req, res) => { void jobs.listActiveJobs(req, res); });
  app.get('/api/vacancies/:id', (req, res) => { void vacancy.getById(req, res); });
  app.post('/__track', (req, res) => {
    (req as any).user = { uid: String(req.headers['x-test-uid']) };
    void apply.trackChannel(req, res);
  });
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  // guarda: se o beforeAll falhou antes do listen, `server` é undefined e o TypeError mascararia o erro real
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await limpar();
  await pool.end();
  const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
  await DatabaseConnection.getInstance().getPool().end().catch(() => undefined);
});

describe('can_apply segue o recibo de carga, não o link (spec 120 DF-6)', () => {
  it('controle: as duas vagas têm link; só uma tem recibo', async () => {
    const link = await pool.query(`SELECT count(*)::int AS n FROM job_postings WHERE id = ANY($1::uuid[]) AND talentum_whatsapp_url = $2`, [JOBS, LINK]);
    const rec = await pool.query(`SELECT job_posting_id FROM prescreening_questionnaire_load WHERE job_posting_id = ANY($1::uuid[])`, [JOBS]);
    expect(link.rows[0].n).toBe(2);
    expect(rec.rows.map((r) => r.job_posting_id)).toEqual([ID.comRecibo]);
  });

  it('feed: publicável sem recibo → can_apply=false; com recibo → true', async () => {
    const r = await get('/api/public/v1/jobs?country=AR');
    expect(r.status).toBe(200);
    const byId = new Map<string, any>((r.body.data as any[]).map((j) => [j.id, j]));
    expect(byId.has(ID.comRecibo) && byId.has(ID.semRecibo)).toBe(true); // as duas estão no feed
    expect(byId.get(ID.comRecibo).can_apply).toBe(true);
    expect(byId.get(ID.semRecibo).can_apply).toBe(false);
  });

  it('página: mesma regra do feed', async () => {
    expect((await get(`/api/vacancies/${ID.comRecibo}`)).body.data.can_apply).toBe(true);
    expect((await get(`/api/vacancies/${ID.semRecibo}`)).body.data.can_apply).toBe(false);
  });

  it('apply: sem recibo → 409 VACANCY_NOT_PUBLISHABLE; com recibo → 200', async () => {
    const sem = await track(ID.semRecibo);
    expect(sem.status).toBe(409);
    expect(sem.body).toMatchObject({ success: false, code: 'VACANCY_NOT_PUBLISHABLE' });
    expect((await track(ID.comRecibo)).status).toBe(200);
  });

  it('elegibilidade ao serviço: sem recibo → {accepts:true, reason:COPY_NOT_LOADED}; com recibo → APPLICABLE', async () => {
    const { ReadPrescreeningEligibilityUseCase } = await import('../../src/modules/matching/application/ReadPrescreeningEligibilityUseCase');
    const uc = new ReadPrescreeningEligibilityUseCase();
    expect((await uc.execute(pool, { workerId: ID.worker, jobPostingId: ID.semRecibo })).vacancy).toEqual({ accepts: true, reason: 'COPY_NOT_LOADED' });
    expect((await uc.execute(pool, { workerId: ID.worker, jobPostingId: ID.comRecibo })).vacancy).toEqual({ accepts: true, reason: 'APPLICABLE' });
  });

  it('Luz: o SQL usa o fragmento único e não o link', async () => {
    const { vacancyApplicableSql } = await import('../../src/modules/matching/infrastructure/vacancyApplicabilityReader');
    const { FindNearbyVacanciesForWorkerUseCase } = await import('../../src/modules/matching/application/FindNearbyVacanciesForWorkerUseCase');
    const capturado: string[] = [];
    const espiao = { query: async (sql: string) => { capturado.push(sql); return { rows: [] }; } } as unknown as Pool;
    await new FindNearbyVacanciesForWorkerUseCase(espiao).execute(ID.worker, 1, 30, 5);
    expect(capturado[0]).toContain(vacancyApplicableSql('jp', 'p', {}));
    expect(capturado[0]).not.toContain('talentum_whatsapp_url');
  });
});
