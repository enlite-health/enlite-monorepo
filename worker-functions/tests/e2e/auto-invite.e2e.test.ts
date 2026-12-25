/**
 * auto-invite.e2e.test.ts
 *
 * Fluxo A de recrutamento automático, depois da spec 123 (T047, DF-6): o convite saiu do handler e passou para a Régua 01.
 *   POST /api/admin/vacancies → domain_event 'vacancy.created' inserido
 *   → VacancyAutoInviteHandler roda o matchmaking e ABRE a R01 (regua_instances + C0 nos 2 meios) para cada AT compatível
 *     que PODE receber e está no raio. NÃO enfileira mais `ar_vacancy_match_*` em messaging_outbox.
 *
 * Setup:
 *   - Cria paciente + endereço com lat/lng para habilitar geo-match
 *   - Cria worker REGISTERED e worker INCOMPLETE_REGISTER na mesma região (AR, telefone +54, com vínculo: podem receber)
 *   - Cria vaga via API (dispara domain_event no setImmediate)
 *
 * Asserts:
 *   - domain_events tem row com event='vacancy.created'
 *   - cada worker tem 1 instância R01 aberta com C0 SCHEDULED (WhatsApp e e-mail); 0 linha `ar_vacancy_match_%` no outbox
 *   - Idempotência: re-processar o evento não duplica instância
 *   - vaga is_test: nada é aberto, e a MESMA consulta acha instâncias para a vaga não-teste
 *
 * Nota: O handler é processado via POST /api/internal/events/process (Pub/Sub push). Cloud Tasks é desligado em NODE_ENV=test.
 */

import { Pool } from 'pg';
import { createApiClient, createPatientFixture, getMockToken, waitForBackend } from './helpers';

const DATABASE_URL =
  process.env.DATABASE_URL ||
  'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

const INTERNAL_SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';

const CASE_NUMBER = 99991; // número reservado para este teste

async function waitForCondition(
  fn: () => Promise<boolean>,
  timeoutMs = 8000,
  intervalMs = 500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, intervalMs));
  }
  throw new Error(`waitForCondition timed out after ${timeoutMs}ms`);
}

describe('Fluxo A — convite automático pós-criação de vaga (templates Twilio aprovados)', () => {
  const api = createApiClient();
  let adminToken: string;
  let pool: Pool;
  let patientId: string;
  let patientAddressId: string;
  let workerRegisteredId: string;
  let workerIncompleteId: string;
  let vacancyId: string;

  beforeAll(async () => {
    await waitForBackend(api);
    adminToken = await getMockToken(api, {
      uid: 'auto-invite-admin',
      email: 'auto-invite-admin@e2e.local',
      role: 'admin',
    });
    pool = new Pool({ connectionString: DATABASE_URL });

    // Limpar dados de testes anteriores (idempotente)
    await pool.query(`DELETE FROM regua_instances WHERE worker_id IN (SELECT id FROM workers WHERE email LIKE '%@autoinvite.e2e')`);
    await pool.query(
      `DELETE FROM messaging_outbox
       WHERE template_slug IN ('ar_vacancy_match_complete', 'ar_vacancy_match_incomplete', 'vacancy_invited_auto')
         AND worker_id IN (SELECT id FROM workers WHERE email LIKE '%@autoinvite.e2e')`,
    );
    await pool.query(
      `DELETE FROM domain_events WHERE event = 'vacancy.created'
       AND payload->>'jobPostingId' IN (
         SELECT id::text FROM job_postings WHERE case_number = $1
       )`,
      [CASE_NUMBER],
    );
    await pool.query(
      `DELETE FROM worker_job_applications WHERE job_posting_id IN (
         SELECT id FROM job_postings WHERE case_number = $1
       )`,
      [CASE_NUMBER],
    );
    await pool.query(`DELETE FROM job_postings WHERE case_number = $1`, [CASE_NUMBER]);
    await pool.query(
      `DELETE FROM worker_service_areas WHERE worker_id IN (
         SELECT id FROM workers WHERE email LIKE '%@autoinvite.e2e'
       )`,
    );
    await pool.query(`DELETE FROM workers WHERE email LIKE '%@autoinvite.e2e'`);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id LIKE 'e2e-autoinvite-%'`);

    // 1. Criar paciente com zone_neighborhood (usado como patient_zone no template)
    patientId = await createPatientFixture(pool, 'autoinvite');
    await pool.query(
      `UPDATE patients SET zone_neighborhood = 'Palermo' WHERE id = $1`,
      [patientId],
    );

    // 2. Criar endereço do paciente com lat/lng (CABA, Buenos Aires)
    const addrRes = await pool.query<{ id: string }>(
      `INSERT INTO patient_addresses
         (patient_id, city, neighborhood, address_formatted, lat, lng)
       VALUES ($1, 'CABA', 'Palermo', 'Av Santa Fe 1234, CABA', -34.5874, -58.4079)
       RETURNING id`,
      [patientId],
    );
    patientAddressId = addrRes.rows[0].id;

    // 3. Worker REGISTERED com service area próxima (~3km de Palermo)
    const workerRegRes = await pool.query<{ id: string }>(
      `INSERT INTO workers
         (auth_uid, email, country, timezone, status, occupation, phone, lgpd_consent_at)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'AT', '+5491100000001', now())
       RETURNING id`,
      [`uid-autoinvite-reg-${Date.now()}`, `worker-reg-${Date.now()}@autoinvite.e2e`],
    );
    workerRegisteredId = workerRegRes.rows[0].id;

    await pool.query(
      `INSERT INTO worker_service_areas
         (worker_id, latitude, longitude, radius_km, work_zone, address_line, deleted_at)
       VALUES ($1, -34.5700, -58.4200, 30, 'Palermo', 'Av Córdoba 2000, CABA', NULL)`,
      [workerRegisteredId],
    );

    // 4. Worker INCOMPLETE_REGISTER com service area próxima
    const workerIncRes = await pool.query<{ id: string }>(
      `INSERT INTO workers
         (auth_uid, email, country, timezone, status, occupation, phone, lgpd_consent_at)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', 'INCOMPLETE_REGISTER', 'AT', '+5491100000002', now())
       RETURNING id`,
      [`uid-autoinvite-inc-${Date.now()}`, `worker-inc-${Date.now()}@autoinvite.e2e`],
    );
    workerIncompleteId = workerIncRes.rows[0].id;

    await pool.query(
      `INSERT INTO worker_service_areas
         (worker_id, latitude, longitude, radius_km, work_zone, address_line, deleted_at)
       VALUES ($1, -34.5750, -58.4150, 30, 'Villa Crespo', 'Av Corrientes 3500, CABA', NULL)`,
      [workerIncompleteId],
    );
  });

  afterAll(async () => {
    if (pool) {
      if (vacancyId) {
        await pool.query(`DELETE FROM regua_instances WHERE job_posting_id = $1`, [vacancyId]);
        await pool.query(`DELETE FROM messaging_outbox WHERE job_posting_id = $1`, [vacancyId]);
        await pool.query(`DELETE FROM domain_events WHERE payload->>'jobPostingId' = $1`, [vacancyId]);
        await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id = $1`, [vacancyId]);
        await pool.query(`DELETE FROM job_postings WHERE id = $1`, [vacancyId]);
      }
      await pool.query(`DELETE FROM worker_service_areas WHERE worker_id IN ($1, $2)`, [workerRegisteredId, workerIncompleteId]);
      await pool.query(`DELETE FROM workers WHERE id IN ($1, $2)`, [workerRegisteredId, workerIncompleteId]);
      await pool.query(`DELETE FROM patient_addresses WHERE id = $1`, [patientAddressId]);
      await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
      await pool.end();
    }
  });

  it('domain_events recebe vacancy.created após POST /api/admin/vacancies', async () => {
    const res = await api.post(
      '/api/admin/vacancies',
      {
        case_number: CASE_NUMBER,
        patient_id: patientId,
        patient_address_id: patientAddressId,
      },
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );

    expect(res.status).toBe(201);
    expect(res.data.success).toBe(true);
    vacancyId = res.data.data.id as string;

    await waitForCondition(async () => {
      const { rows } = await pool.query(
        `SELECT id FROM domain_events WHERE event = 'vacancy.created' AND payload->>'jobPostingId' = $1`,
        [vacancyId],
      );
      return rows.length > 0;
    }, 5000);

    const { rows } = await pool.query(
      `SELECT event, payload FROM domain_events WHERE payload->>'jobPostingId' = $1`,
      [vacancyId],
    );
    expect(rows[0].event).toBe('vacancy.created');
    expect(rows[0].payload.jobPostingId).toBe(vacancyId);
  });

  const instanciasR01 = async (vagaId: string, workerId: string) =>
    (await pool.query<{ ended_at: Date | null; steps: string[] }>(
      `SELECT i.ended_at, COALESCE((SELECT array_agg(s.step_code || '/' || s.medium || '/' || s.status ORDER BY s.step_code, s.medium)
                                     FROM regua_steps s WHERE s.instance_id = i.id), '{}') AS steps
         FROM regua_instances i WHERE i.regua = 'R01_INVITE' AND i.job_posting_id = $1 AND i.worker_id = $2`,
      [vagaId, workerId],
    )).rows;

  it('processa domain_event e abre a R01 (C0 nos 2 meios) para o worker REGISTERED; 0 outbox antigo', async () => {
    const evtRes = await pool.query<{ id: string }>(
      `SELECT id FROM domain_events WHERE event = 'vacancy.created' AND payload->>'jobPostingId' = $1 LIMIT 1`,
      [vacancyId],
    );
    expect(evtRes.rows.length).toBeGreaterThan(0);
    const eventId = evtRes.rows[0].id;

    const pubsubPayload = Buffer.from(JSON.stringify({ eventId })).toString('base64');
    const processRes = await api.post(
      '/api/internal/events/process',
      { message: { data: pubsubPayload } },
      { headers: { 'X-Internal-Secret': INTERNAL_SECRET } },
    );
    expect([200, 204]).toContain(processRes.status);

    await waitForCondition(async () => (await instanciasR01(vacancyId, workerRegisteredId)).length > 0, 8000);

    const rows = await instanciasR01(vacancyId, workerRegisteredId);
    expect(rows).toHaveLength(1);
    expect(rows[0].ended_at).toBeNull();
    expect(rows[0].steps).toEqual(expect.arrayContaining(['C0/EMAIL/SCHEDULED', 'C0/WHATSAPP/SCHEDULED']));

    const { rows: antigo } = await pool.query(
      `SELECT id FROM messaging_outbox WHERE job_posting_id = $1 AND template_slug LIKE 'ar_vacancy_match_%'`,
      [vacancyId],
    );
    expect(antigo).toHaveLength(0);
  });

  it('worker INCOMPLETE_REGISTER também abre a R01 (a R02 cuida do cadastro depois)', async () => {
    const rows = await instanciasR01(vacancyId, workerIncompleteId);
    expect(rows).toHaveLength(1);
    expect(rows[0].ended_at).toBeNull();
    expect(rows[0].steps).toEqual(expect.arrayContaining(['C0/EMAIL/SCHEDULED', 'C0/WHATSAPP/SCHEDULED']));
  });

  it('domain_event fica com status processed após o sweep', async () => {
    const { rows } = await pool.query(
      `SELECT status FROM domain_events WHERE event = 'vacancy.created' AND payload->>'jobPostingId' = $1`,
      [vacancyId],
    );
    expect(rows[0]?.status).toBe('processed');
  });

  it('re-processar o mesmo domain_event não duplica a instância da R01 (idempotência)', async () => {
    const evtRes = await pool.query<{ id: string }>(
      `SELECT id FROM domain_events WHERE event = 'vacancy.created' AND payload->>'jobPostingId' = $1 LIMIT 1`,
      [vacancyId],
    );
    const eventId = evtRes.rows[0]?.id;

    if (eventId) {
      const pubsubPayload = Buffer.from(JSON.stringify({ eventId })).toString('base64');
      await api.post(
        '/api/internal/events/process',
        { message: { data: pubsubPayload } },
        { headers: { 'X-Internal-Secret': INTERNAL_SECRET } },
      );
    }
    await new Promise(r => setTimeout(r, 1500));

    // Para cada worker, exatamente 1 instância R01 da vaga (e nenhuma linha do template antigo)
    for (const wid of [workerRegisteredId, workerIncompleteId]) {
      expect(await instanciasR01(vacancyId, wid)).toHaveLength(1);
    }
    const { rows } = await pool.query(
      `SELECT id FROM messaging_outbox WHERE job_posting_id = $1 AND template_slug LIKE 'ar_vacancy_match_%'`,
      [vacancyId],
    );
    expect(rows).toHaveLength(0);
  });

  it('T044 (spec 027, Fase 4) — is_test=true NÃO abre a R01; a MESMA consulta acha >0 linha pra is_test=false (contagem zero não é "não olhei")', async () => {
    // Mesmo patient/address/workers do describe — só muda is_test. Guarda em
    // VacancyAutoInviteHandler.ts (guarda `is_test`): `is_test === true` retorna
    // ANTES de matchWorkersForJob, então nem chega a rodar matchmaking.
    const isTestRes = await api.post(
      '/api/admin/vacancies',
      {
        case_number: CASE_NUMBER,
        patient_id: patientId,
        patient_address_id: patientAddressId,
        is_test: true,
      },
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    expect(isTestRes.status).toBe(201);
    const isTestVacancyId = isTestRes.data.data.id as string;

    try {
      await waitForCondition(async () => {
        const { rows } = await pool.query(
          `SELECT id FROM domain_events WHERE event = 'vacancy.created' AND payload->>'jobPostingId' = $1`,
          [isTestVacancyId],
        );
        return rows.length > 0;
      }, 5000);

      const evtRes = await pool.query<{ id: string }>(
        `SELECT id FROM domain_events WHERE event = 'vacancy.created' AND payload->>'jobPostingId' = $1 LIMIT 1`,
        [isTestVacancyId],
      );
      const eventId = evtRes.rows[0].id;

      const pubsubPayload = Buffer.from(JSON.stringify({ eventId })).toString('base64');
      const processRes = await api.post(
        '/api/internal/events/process',
        { message: { data: pubsubPayload } },
        { headers: { 'X-Internal-Secret': INTERNAL_SECRET } },
      );
      expect([200, 204]).toContain(processRes.status);

      // Dá tempo do handler terminar (early-return é rápido, mas ainda
      // assíncrono atrás do 200/204 do endpoint de process) antes de contar.
      await new Promise(r => setTimeout(r, 1500));

      const { rows: zeroRows } = await pool.query(
        `SELECT id FROM regua_instances WHERE job_posting_id = $1`,
        [isTestVacancyId],
      );
      expect(zeroRows.length).toBe(0);

      // Contagem zero é falha até prova em contrário (regra dura do projeto):
      // a MESMA consulta, pra vaga is_test=false criada no topo deste describe
      // (já processada pelos testes acima), TEM que achar linha — senão o
      // zero acima não provaria guarda nenhuma, só query quebrada/tabela vazia.
      const { rows: nonZeroRows } = await pool.query(
        `SELECT id FROM regua_instances WHERE job_posting_id = $1`,
        [vacancyId],
      );
      expect(nonZeroRows.length).toBeGreaterThan(0);
    } finally {
      await pool.query(`DELETE FROM regua_instances WHERE job_posting_id = $1`, [isTestVacancyId]);
      await pool.query(`DELETE FROM messaging_outbox WHERE job_posting_id = $1`, [isTestVacancyId]);
      await pool.query(`DELETE FROM worker_job_applications WHERE job_posting_id = $1`, [isTestVacancyId]);
      await pool.query(`DELETE FROM domain_events WHERE payload->>'jobPostingId' = $1`, [isTestVacancyId]);
      await pool.query(`DELETE FROM job_postings WHERE id = $1`, [isTestVacancyId]);
    }
  });
});
