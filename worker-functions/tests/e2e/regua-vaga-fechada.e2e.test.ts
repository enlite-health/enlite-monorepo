/**
 * regua-vaga-fechada.e2e.test.ts — spec 123 T045 (E028, SUP-14, SUP-18), banco REAL + API REAL (stack `regua123`).
 *
 * Os 4 escritores de status que levam a vaga a CLOSED/DE_BAJA emitem `vacancy.closed` (1 caso por escritor):
 *   (1) baixa manual `POST /api/admin/vacancies/baja`            (BajaVacanciesUseCase)
 *   (2) serviço desativado `PATCH .../contracted-services/:id`   (PatientContractedServiceRepository)
 *   (3) apagar a vaga `DELETE /api/admin/vacancies/:id`          (softDeleteVacancyRow)
 *   (4) status do ClickUp, as 2 rotas de gravação                (JobPostingARRepository.upsertByCaseNumber/upsertFromClickUp)
 * O evento é entregue à API em `/api/internal/events/process` (Pub/Sub é log em teste) e o consumidor leva a R01 aberta da
 * vaga ao C-E: C0/C-L1/C-L2 cancelados e C-E reagendado para agora (SUP-29).
 *
 * Outbound: nenhum. Os passos ficam SCHEDULED (Cloud Tasks desligado em NODE_ENV=test; nada dispara). Massa SINTÉTICA, sem PII.
 */
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { staffAuth } from './helpers/staffAuth';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
process.env.DATABASE_URL = DATABASE_URL;
const INTERNAL_SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';
const RUN = Date.now().toString(36);
const TAG = 'regua123-vaga-fechada';
const HORARIO = [{ dayOfWeek: 2, startTime: '09:00', durationMinutes: 240 }];
const WORKER = 'a1230000-0000-4000-c005-000000000001';
const api = createApiClient();
let pool: Pool;
let asAdmin: { headers: { Authorization: string } };
let patientId: string;
let seq = 0;
const vagas: string[] = [];

async function limpar(): Promise<void> {
  await pool.query(`DELETE FROM domain_events WHERE event = 'vacancy.closed' AND payload->>'vacancyId' IN (SELECT id::text FROM job_postings WHERE patient_id IN (SELECT id FROM patients WHERE clickup_task_id = $1))`, [TAG]);
  await pool.query(`DELETE FROM regua_instances WHERE worker_id = $1`, [WORKER]); // passos e sinais caem em CASCADE
  await pool.query(`DELETE FROM job_postings WHERE patient_id IN (SELECT id FROM patients WHERE clickup_task_id = $1)`, [TAG]);
  await pool.query(`DELETE FROM patient_contracted_services WHERE patient_id IN (SELECT id FROM patients WHERE clickup_task_id = $1)`, [TAG]);
  await pool.query(`DELETE FROM workers WHERE id = $1`, [WORKER]);
  await pool.query(`DELETE FROM patients WHERE clickup_task_id = $1`, [TAG]);
}

/** Vaga viva por SQL (o dono bypassa RLS) + a R01 aberta do worker nela, com os passos que a R01 real deixa agendados. */
async function semearVagaComR01(opts: { caseNumber: number; serviceId?: string; status?: string }): Promise<{ vagaId: string; instanceId: string }> {
  const n = Math.floor(Math.random() * 900000) + 100000 + ++seq;
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO job_postings (case_number, vacancy_number, title, status, patient_id, contracted_service_id, country, is_draft, is_test, social_short_links)
     VALUES ($1, $2, $3, $4, $5, $6, 'AR', false, false, '{}'::jsonb) RETURNING id`,
    [opts.caseNumber, n, `123-fechada-${RUN}-${n}`, opts.status ?? 'SEARCHING', patientId, opts.serviceId ?? null],
  );
  const vagaId = rows[0].id;
  vagas.push(vagaId);
  const inst = await pool.query<{ id: string }>(
    `INSERT INTO regua_instances (regua, worker_id, job_posting_id) VALUES ('R01_INVITE', $1, $2) RETURNING id`, [WORKER, vagaId],
  );
  const instanceId = inst.rows[0].id;
  for (const [code, interval] of [['C_L1', '1 day'], ['C_L2', '2 days'], ['C_E', '3 days']]) {
    for (const medium of ['WHATSAPP', 'EMAIL']) {
      await pool.query(
        `INSERT INTO regua_steps (instance_id, step_code, medium, variant, due_at, status) VALUES ($1, $2, $3, 'NONE', now() + $4::interval, 'SCHEDULED')`,
        [instanceId, code, medium, interval],
      );
    }
  }
  return { vagaId, instanceId };
}

const eventos = async (vagaId: string) =>
  (await pool.query<{ id: string; payload: { vacancyId: string; status: string } }>(
    `SELECT id, payload FROM domain_events WHERE event = 'vacancy.closed' AND payload->>'vacancyId' = $1 ORDER BY created_at`, [vagaId],
  )).rows;

/** Entrega à API o `vacancy.closed` da vaga — o que o Pub/Sub push faria. */
async function entregar(vagaId: string): Promise<void> {
  const [evento] = await eventos(vagaId);
  expect(evento).toBeDefined();
  const data = Buffer.from(JSON.stringify({ eventId: evento.id })).toString('base64');
  const res = await api.post('/api/internal/events/process', { message: { data } }, { headers: { 'X-Internal-Secret': INTERNAL_SECRET } });
  expect([200, 204]).toContain(res.status);
}

const passos = async (instanceId: string) =>
  (await pool.query<{ step_code: string; medium: string; status: string; due_at: Date }>(
    `SELECT step_code, medium, status, due_at FROM regua_steps WHERE instance_id = $1 ORDER BY step_code, medium`, [instanceId],
  )).rows;
const instancia = async (instanceId: string) =>
  (await pool.query<{ ended_at: Date | null }>(`SELECT ended_at FROM regua_instances WHERE id = $1`, [instanceId])).rows[0];

/** A R01 da vaga foi levada ao C-E: C-L1/C-L2 cancelados, C-E antecipado (era daqui a 3 dias) e a instância segue aberta até o C-E sair. */
async function esperarCE(instanceId: string): Promise<void> {
  const linhas = await passos(instanceId);
  expect(linhas.filter((s) => s.step_code === 'C_L1' || s.step_code === 'C_L2').map((s) => s.status)).toEqual(['CANCELLED', 'CANCELLED', 'CANCELLED', 'CANCELLED']);
  const ce = linhas.filter((s) => s.step_code === 'C_E');
  expect(ce.map((s) => s.medium)).toEqual(['EMAIL', 'WHATSAPP']);
  expect(ce.every((s) => s.status === 'SCHEDULED')).toBe(true);
  expect(ce.every((s) => s.due_at.getTime() < Date.now() + 2 * 24 * 3600 * 1000)).toBe(true);
  expect((await instancia(instanceId)).ended_at).toBeNull();
}

beforeAll(async () => {
  await waitForBackend(api);
  asAdmin = await staffAuth('regua123-vaga-fechada-admin', 'admin');
  pool = new Pool({ connectionString: DATABASE_URL });
  // A FK de `job_posting_audit_log.actor_user_id` aceita só uid que existe em `users`; sem a linha a auditoria é engolida em silêncio.
  await pool.query(
    `INSERT INTO users (firebase_uid, email, display_name, role) VALUES ($1, $2, '123 Vaga Fechada E2E', 'admin') ON CONFLICT (firebase_uid) DO NOTHING`,
    [(asAdmin as { uid?: string }).uid ?? 'regua123-vaga-fechada-admin', 'regua123-vaga-fechada-admin@e2e.local'],
  );
  await limpar();
  patientId = (await pool.query<{ id: string }>(
    `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status, case_number) VALUES ($1, 'Ficticia', 'QA', 'AR', 'ACTIVE', 99123300) RETURNING id`, [TAG],
  )).rows[0].id;
  await pool.query(
    `INSERT INTO workers (id, auth_uid, email, status, country, timezone) VALUES ($1, $2, $3, 'REGISTERED', 'AR', 'America/Argentina/Buenos_Aires')`,
    [WORKER, `uid-123-fechada-${RUN}`, `p123-fechada-${RUN}@example.test`],
  );
});

afterAll(async () => {
  await limpar();
  await pool.end();
  const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
  await DatabaseConnection.getInstance().getPool().end().catch(() => undefined);
});

describe('vacancy.closed leva a R01 aberta ao C-E, por cada escritor de status (E028)', () => {
  it('(1) baixa manual: POST /vacancies/baja emite vacancy.closed(DE_BAJA) e a R01 vai ao C-E', async () => {
    const { vagaId, instanceId } = await semearVagaComR01({ caseNumber: 99123301 });
    expect(await eventos(vagaId)).toHaveLength(0);
    const baja = await api.post('/api/admin/vacancies/baja', { vacancyIds: [vagaId] }, asAdmin);
    expect(baja.status).toBe(200);
    const emitidos = await eventos(vagaId);
    expect(emitidos).toHaveLength(1);
    expect(emitidos[0].payload).toMatchObject({ vacancyId: vagaId, status: 'DE_BAJA' });
    await entregar(vagaId);
    await esperarCE(instanceId);
  });

  it('(2) serviço desativado: PATCH {active:false} emite vacancy.closed(DE_BAJA) para a vaga ligada e a R01 vai ao C-E', async () => {
    const svc = await api.post(`/api/admin/patients/${patientId}/contracted-services`, { serviceCode: 'AT', schedule: HORARIO }, asAdmin);
    expect(svc.status).toBe(201);
    const serviceId = svc.data.data.id as string;
    const { vagaId, instanceId } = await semearVagaComR01({ caseNumber: 99123302, serviceId });
    expect(await eventos(vagaId)).toHaveLength(0);
    const patch = await api.patch(`/api/admin/patients/${patientId}/contracted-services/${serviceId}`, { active: false }, asAdmin);
    expect(patch.status).toBe(200);
    const emitidos = await eventos(vagaId);
    expect(emitidos).toHaveLength(1);
    expect(emitidos[0].payload).toMatchObject({ vacancyId: vagaId, status: 'DE_BAJA' });
    await entregar(vagaId);
    await esperarCE(instanceId);
  });

  it('(3) apagar a vaga: DELETE /vacancies/:id emite vacancy.closed(CLOSED) e a R01 vai ao C-E', async () => {
    const { vagaId, instanceId } = await semearVagaComR01({ caseNumber: 99123303 });
    expect(await eventos(vagaId)).toHaveLength(0);
    const del = await api.delete(`/api/admin/vacancies/${vagaId}`, asAdmin);
    expect(del.status).toBe(200);
    const emitidos = await eventos(vagaId);
    expect(emitidos).toHaveLength(1);
    expect(emitidos[0].payload).toMatchObject({ vacancyId: vagaId, status: 'CLOSED' });
    await entregar(vagaId);
    await esperarCE(instanceId);
  });

  it('(4) ClickUp: as duas gravações de status emitem só quando MUDA para CLOSED (status igual e reentrega não repetem)', async () => {
    const { JobPostingARRepository } = await import('@modules/matching/infrastructure/JobPostingARRepository');
    const repo = new JobPostingARRepository();
    const a = await semearVagaComR01({ caseNumber: 99123304 });
    const b = await semearVagaComR01({ caseNumber: 99123305 });
    // Controle: o mesmo status (SEARCHING → SEARCHING) não é fechamento.
    await repo.upsertByCaseNumber({ caseNumber: 99123304, status: 'SEARCHING' });
    await repo.upsertFromClickUp({ caseNumber: 99123305, status: 'SEARCHING' });
    expect(await eventos(a.vagaId)).toHaveLength(0);
    expect(await eventos(b.vagaId)).toHaveLength(0);
    // Mudou para CLOSED pelas duas rotas.
    await repo.upsertByCaseNumber({ caseNumber: 99123304, status: 'CLOSED' });
    await repo.upsertFromClickUp({ caseNumber: 99123305, status: 'CLOSED' });
    for (const v of [a, b]) {
      const emitidos = await eventos(v.vagaId);
      expect(emitidos).toHaveLength(1);
      expect(emitidos[0].payload).toMatchObject({ vacancyId: v.vagaId, status: 'CLOSED' });
    }
    // O mesmo CLOSED de novo (ClickUp reenvia o card): não é mudança, nada novo.
    await repo.upsertByCaseNumber({ caseNumber: 99123304, status: 'CLOSED' });
    await repo.upsertFromClickUp({ caseNumber: 99123305, status: 'CLOSED' });
    expect(await eventos(a.vagaId)).toHaveLength(1);
    expect(await eventos(b.vagaId)).toHaveLength(1);
    await entregar(a.vagaId);
    await entregar(b.vagaId);
    await esperarCE(a.instanceId);
    await esperarCE(b.instanceId);
  });
});
