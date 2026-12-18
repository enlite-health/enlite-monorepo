/**
 * Spec 123 T041 — rota POST /api/internal/regua/steps/:id/fire contra o stack real (api + Postgres).
 * Travas do disparo: idempotência, opt-out, is_test, sem e-mail, instância encerrada. Fixture sintética (sobrenome " QA").
 * Side-effects: o e-mail sai pelo sink (NODE_ENV=test); a Twilio do process-paced aponta para 127.0.0.1; Cloud Tasks é log.
 */
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { withNamedVariables } from '../../src/modules/regua/infrastructure/__tests__/namedVariables';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const TAG = 'regua-travas-qa';

/** DF-10: a janela 8-21 h é do fuso da VAGA. O teste escolhe um fuso em que agora cai no meio da janela, qualquer que seja a hora da máquina. */
function zoneInsideWindow(): string {
  const zones = ['America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date()));
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

describe('POST /api/internal/regua/steps/:id/fire — travas (T041)', () => {
  const api = createApiClient();
  let pool: Pool;
  let repo: PgReguaRepository;
  const tz = zoneInsideWindow();
  const workerIds: string[] = [];
  const postingIds: string[] = [];

  const fire = (stepId: string) => api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET);
  const stepRow = async (id: string) =>
    (await pool.query(`SELECT status, skip_reason, outbox_id, email_message_id FROM regua_steps WHERE id = $1`, [id])).rows[0];
  const outboxOf = async (workerId: string) =>
    (await pool.query(`SELECT id, status, template_slug FROM messaging_outbox WHERE worker_id = $1 ORDER BY created_at`, [workerId])).rows;

  /** Worker AR com consentimento e e-mail próprio (`email: null` = sem e-mail); vaga com o fuso do teste; R01 com C_E nos 2 meios. */
  async function cenario(o: { isTest?: boolean; email?: string | null } = {}) {
    const n = `${TAG}-${Date.now()}-${workerIds.length}`;
    const email = o.email === undefined ? `${n}@regua-travas.e2e` : o.email ?? '';
    const w = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at, first_name_encrypted)
       VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'AT', $4, now(), $5) RETURNING id`,
      [`uid-${n}`, email, `+54110${String(Date.now()).slice(-7)}`, o.isTest ?? false, Buffer.from('Ana').toString('base64')], // KMS em passthrough (base64) no stack
    );
    const workerId = w.rows[0].id;
    workerIds.push(workerId);
    const v = await pool.query<{ id: string }>(`INSERT INTO job_postings (title, country, timezone, case_number) VALUES ($1, 'AR', $2, 99041) RETURNING id`, [`${TAG}-vaga`, tz]);
    const jobPostingId = v.rows[0].id;
    postingIds.push(jobPostingId);
    const instance = (await repo.openInstance({ regua: 'R01_INVITE', workerId, jobPostingId, startedAt: new Date(Date.now() - 60_000) }))!;
    const dueAt = new Date(Date.now() - 1000);
    const [wa, em] = await repo.scheduleSteps(instance.id, [
      { stepCode: 'C_E', medium: 'WHATSAPP', variant: 'NONE', dueAt },
      { stepCode: 'C_E', medium: 'EMAIL', variant: 'NONE', dueAt },
    ]);
    return { workerId, instanceId: instance.id, waStep: wa.id, emailStep: em.id };
  }

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
  });
  afterAll(async () => {
    if (workerIds.length) await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    if (postingIds.length) await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.end();
  });

  it('sem o segredo interno -> 403 e nada acontece', async () => {
    const { workerId, waStep } = await cenario();
    const res = await api.post(`/api/internal/regua/steps/${waStep}/fire`, {});
    expect(res.status).toBe(403);
    expect((await stepRow(waStep)).status).toBe('SCHEDULED');
    expect(await outboxOf(workerId)).toHaveLength(0);
  });

  it('fire 2x -> 204 nas duas e 1 só linha em messaging_outbox', async () => {
    const { workerId, waStep } = await cenario();
    expect((await fire(waStep)).status).toBe(204);
    expect((await fire(waStep)).status).toBe(204);
    const step = await stepRow(waStep);
    expect(step).toMatchObject({ status: 'QUEUED', skip_reason: null });
    const rows = await outboxOf(workerId);
    expect(rows).toHaveLength(1);
    expect(rows[0].template_slug).toBe('regua_c_e_es_ar');
    const { variables } = withNamedVariables((await pool.query(`SELECT template_slug, variables FROM messaging_outbox WHERE id = $1`, [rows[0].id])).rows[0]);
    expect(variables.nome).toMatch(/^tk_/); // o nome vai como token, nunca em claro
    expect(variables.codigo_vaga).toMatch(/^99041-\d+$/);
    expect(step.outbox_id).toBe(rows[0].id);
  });

  it('e-mail com endereço próprio -> QUEUED com id do sink (nada sai da máquina)', async () => {
    const { emailStep } = await cenario();
    expect((await fire(emailStep)).status).toBe(204);
    const step = await stepRow(emailStep);
    expect(step.status).toBe('QUEUED');
    expect(step.email_message_id).toMatch(/^test-sink-/);
  });

  it('opt-out -> 204, passo SKIPPED/OPT_OUT nos dois meios e 0 linha no outbox', async () => {
    const { workerId, waStep, emailStep } = await cenario();
    await pool.query(`INSERT INTO messaging_opt_out (worker_id, phone, reason, source) VALUES ($1, '+5411000000', 'user_request', 'regua_travas_e2e')`, [workerId]);
    expect((await fire(waStep)).status).toBe(204);
    expect((await fire(emailStep)).status).toBe(204);
    expect(await stepRow(waStep)).toMatchObject({ status: 'SKIPPED', skip_reason: 'OPT_OUT' });
    expect(await stepRow(emailStep)).toMatchObject({ status: 'SKIPPED', skip_reason: 'OPT_OUT' });
    expect(await outboxOf(workerId)).toHaveLength(0);
  });

  it('worker is_test -> linha do outbox criada e o process-paced a deixa suppressed', async () => {
    const { workerId, waStep } = await cenario({ isTest: true });
    expect((await fire(waStep)).status).toBe(204);
    const [row] = await outboxOf(workerId);
    expect(row).toBeDefined();
    expect(row.status).toBe('pending');
    const paced = await api.post('/api/internal/outbox/process-paced', { outboxId: row.id }, SECRET);
    expect([200, 204]).toContain(paced.status);
    expect((await outboxOf(workerId))[0].status).toBe('suppressed');
  });

  it('sem e-mail utilizável -> e-mail SKIPPED/NO_EMAIL e o WhatsApp sai (só WA)', async () => {
    const { workerId, waStep, emailStep } = await cenario({ email: null });
    expect((await fire(emailStep)).status).toBe(204);
    expect((await fire(waStep)).status).toBe(204);
    expect(await stepRow(emailStep)).toMatchObject({ status: 'SKIPPED', skip_reason: 'NO_EMAIL' });
    expect((await stepRow(waStep)).status).toBe('QUEUED');
    expect(await outboxOf(workerId)).toHaveLength(1);
  });

  it('instância encerrada -> 204, passo CANCELLED e 0 linha no outbox', async () => {
    const { workerId, instanceId, waStep } = await cenario();
    await repo.endInstance(instanceId, 'STOPPED_BY_EVENT', new Date());
    expect((await fire(waStep)).status).toBe(204);
    expect((await stepRow(waStep)).status).toBe('CANCELLED');
    expect(await outboxOf(workerId)).toHaveLength(0);
  });
});
