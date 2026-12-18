/**
 * Spec 123 T041b (SUP-32) — o composer lê as variáveis do banco REAL (paciente, endereço, horário efetivo da vaga).
 * `fire` de C0 (R01, variante A) → 1 linha em messaging_outbox com tipo de serviço, turnos e início preenchidos;
 * vaga sem horário → SKIPPED/NO_TEMPLATE e 0 linha (nunca sai com buraco). Fixture sintética (sobrenome " QA").
 * Side-effects: Cloud Tasks é log em NODE_ENV=test; a Twilio do process-paced aponta para 127.0.0.1 (este teste nem chama o paced).
 */
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { withNamedVariables } from '../../src/modules/regua/infrastructure/__tests__/namedVariables';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const TAG = 'regua-composer-qa';

/** DF-10: a janela 8-21 h é do fuso da VAGA; escolhe um fuso em que agora cai no meio da janela. */
function zoneInsideWindow(): string {
  const zones = ['America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date()));
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

describe('POST /api/internal/regua/steps/:id/fire — variáveis do catálogo (T041b)', () => {
  const api = createApiClient();
  let pool: Pool;
  let repo: PgReguaRepository;
  const tz = zoneInsideWindow();
  const workerIds: string[] = [];
  const postingIds: string[] = [];
  const patientIds: string[] = [];

  const fire = (stepId: string) => api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET);

  /** C0/A para um worker AR com vínculo; a vaga nasce de um paciente com serviço AT, início previsto e (opcional) horário. */
  async function cenario(schedule: unknown) {
    const n = `${TAG}-${Date.now()}-${workerIds.length}`;
    const w = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at, first_name_encrypted)
       VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'AT', false, now(), $4) RETURNING id`,
      [`uid-${n}`, `${n}@regua-composer.e2e`, `+54110${String(Date.now()).slice(-7)}`, Buffer.from('Ana').toString('base64')],
    );
    const workerId = w.rows[0].id;
    workerIds.push(workerId);
    const p = await pool.query<{ id: string }>(`INSERT INTO patients (service_type, service_start_date) VALUES (ARRAY['AT'], DATE '2027-02-01') RETURNING id`);
    patientIds.push(p.rows[0].id);
    const a = await pool.query<{ id: string }>(
      `INSERT INTO patient_addresses (patient_id, country, neighborhood, city) VALUES ($1, 'AR', 'Palermo QA', 'CABA') RETURNING id`, [p.rows[0].id]);
    const v = await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, country, timezone, case_number, vacancy_number, patient_id, patient_address_id, schedule)
       VALUES ($1, 'AR', $2, 99042, $6, $3, $4, $5::jsonb) RETURNING id`,
      [`${TAG}-vaga`, tz, p.rows[0].id, a.rows[0].id, schedule === null ? null : JSON.stringify(schedule), Date.now() % 1_000_000_000],
    );
    postingIds.push(v.rows[0].id);
    const instance = (await repo.openInstance({ regua: 'R01_INVITE', workerId, jobPostingId: v.rows[0].id, startedAt: new Date(Date.now() - 60_000) }))!;
    const [c0] = await repo.scheduleSteps(instance.id, [{ stepCode: 'C0', medium: 'WHATSAPP', variant: 'A', dueAt: new Date(Date.now() - 1000) }]);
    return { workerId, stepId: c0.id };
  }
  const outboxOf = async (workerId: string) =>
    (await pool.query(`SELECT template_slug, variables FROM messaging_outbox WHERE worker_id = $1`, [workerId])).rows.map(withNamedVariables);
  const stepRow = async (id: string) => (await pool.query(`SELECT status, skip_reason FROM regua_steps WHERE id = $1`, [id])).rows[0];

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
  });
  afterAll(async () => {
    if (workerIds.length) await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    if (postingIds.length) await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    if (patientIds.length) {
      await pool.query(`DELETE FROM patient_addresses WHERE patient_id = ANY($1::uuid[])`, [patientIds]);
      await pool.query(`DELETE FROM patients WHERE id = ANY($1::uuid[])`, [patientIds]);
    }
    await pool.end();
  });

  it('fire de C0 -> 1 linha no outbox com serviço, turnos e início vindos do banco', async () => {
    const { workerId, stepId } = await cenario([
      { dayOfWeek: 1, startTime: '08:00', endTime: '14:00' }, { dayOfWeek: 3, startTime: '08:00', endTime: '14:00' },
    ]);
    expect((await fire(stepId)).status).toBe(204);
    expect(await stepRow(stepId)).toMatchObject({ status: 'QUEUED', skip_reason: null });
    const rows = await outboxOf(workerId);
    expect(rows).toHaveLength(1);
    expect(rows[0].template_slug).toBe('regua_c0_a_es_ar');
    expect(rows[0].variables).toMatchObject({
      tipo_servico: 'Acompañante Terapéutico', turnos: 'Lun, Mié 08:00-14:00', data_inicio: '01/02/2027', localidade: 'Palermo QA',
    });
    expect(rows[0].variables.nome).toMatch(/^tk_/);
  });

  it('vaga sem horário -> SKIPPED/NO_TEMPLATE e 0 linha no outbox', async () => {
    const { workerId, stepId } = await cenario(null);
    expect((await fire(stepId)).status).toBe(204);
    expect(await stepRow(stepId)).toMatchObject({ status: 'SKIPPED', skip_reason: 'NO_TEMPLATE' });
    expect(await outboxOf(workerId)).toHaveLength(0);
  });
});
