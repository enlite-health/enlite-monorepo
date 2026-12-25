/**
 * regua-inbound-reply.e2e.test.ts @integration — resposta à régua que chega pela Luz (banco REAL + API REAL, stack `regua123`).
 *
 * Em produção o número da régua entrega o inbound ao Chatwoot, e o Chatwoot à Luz (triage-service): o webhook da Twilio
 * não recebe nada. A Luz pergunta antes `POST /api/internal/regua/inbound-reply` ("isto é resposta à régua?"). O Chatwoot
 * só entrega o TEXTO: botão chega como o título dele, sem payload. Cobre: dígito "2" no S2 (reserva o horário 2 e agenda o
 * S3), título do botão do C0 ("Quiero postularme" / "Declinar"), texto livre, "baja", telefone desconhecido, sem
 * credencial, e falha interna (fail open: 200 com consumed=false, a Luz responde).
 *
 * Side-effects: Twilio do outbox aponta para 127.0.0.1 (nada sai), SendGrid sem chave (sink), Calendar/Meet = dublê,
 * Cloud Tasks/Pub/Sub = log. Sabotagem: o código da API vai DENTRO da imagem; desfazer o mapeamento título → payload só
 * vale depois de `up -d --build api`. Massa SINTÉTICA (e-mails @example.test, sobrenome " QA"), sem PII real.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, getMockToken, waitForBackend } from './helpers';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { insertInterviewHost, deleteInterviewHosts } from './helpers/interviewHostFixture';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';
import type { StepCode } from '../../src/modules/regua/domain/types';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
// A chave da Luz, a MESMA de `ENLITE_API_KEYS` em docker-compose.regua123-ports.yml: a rota só aceita a chave de serviço.
const LUZ_API_KEY = process.env.E2E_LUZ_API_KEY || 'e2e-luz-key-only';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const RUN = Date.now().toString(36);
const HOST_EMAIL = `recrutadora.inbound.${RUN}@example.test`;
const BA = 'America/Argentina/Buenos_Aires';
const SLUG = `regua_c0_qa_${RUN}`; // template do C0 com os botões no formato de produção (message_templates.buttons)
const SLUG_BROKEN = `regua_c0_qa_broken_${RUN}`; // buttons que não é array: o banco erra ao expandir (falha interna real)
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

/** DF-10: a janela 8–21 h é do fuso da VAGA; escolhe um fuso em que agora cai no meio dela, qualquer que seja a hora da máquina. */
function zoneInsideWindow(): string {
  const zones = [BA, 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date()));
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

describe('POST /api/internal/regua/inbound-reply — resposta à régua pela Luz @integration', () => {
  const api = createApiClient();
  let pool: Pool;
  let repo: PgReguaRepository;
  let auth: { headers: Record<string, string> };
  const tz = zoneInsideWindow();
  const workerIds: string[] = [];
  const postingIds: string[] = [];
  let patientId: string;
  let seq = 0;

  const reply = (body: unknown, headers = auth.headers) => api.post('/api/internal/regua/inbound-reply', body, { headers });
  const fire = (stepId: string) => api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET);
  const stepRows = async (instanceId: string, code: StepCode, medium?: string) =>
    (await pool.query<{ id: string; medium: string; status: string; offered_slots: Date[] | null }>(
      `SELECT id, medium, status, offered_slots FROM regua_steps WHERE instance_id = $1 AND step_code = $2 AND ($3::text IS NULL OR medium = $3) ORDER BY medium`,
      [instanceId, code, medium ?? null])).rows;
  const wja = async (workerId: string, jobId: string) =>
    (await pool.query(`SELECT application_funnel_stage AS stage FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [workerId, jobId])).rows[0].stage;
  const allSteps = async (instanceId: string) =>
    (await pool.query(`SELECT step_code, medium, status FROM regua_steps WHERE instance_id = $1 ORDER BY step_code, medium`, [instanceId])).rows;

  const newWorker = async (tag: string) => {
    const n = `${RUN}-${tag}-${++seq}`;
    const stored = `54911${String(Date.now()).slice(-7)}${seq % 10}`; // como produção grava (sem '+'); a Luz manda +54…
    const phone = `+${stored}`;
    const id = (await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at)
       VALUES ($1, $2, $3, 'AR', $4, 'REGISTERED', 'AT', false, now()) RETURNING id`,
      [`uid-inb-${n}`, `at.${n}@example.test`, stored, BA])).rows[0].id;
    workerIds.push(id);
    return { id, phone, stored };
  };

  /** R01 aberta com o C0 já saído (QUEUED) pelo template `slug`; C-L1/C-L2/C-E agendados. */
  async function c0Sent(slug = SLUG) {
    const w = await newWorker('c0');
    const jobPostingId = (await pool.query<{ id: string }>(
      `INSERT INTO job_postings (title, country, timezone, case_number) VALUES ($1, 'AR', $2, 99056) RETURNING id`, [`inbound-reply-${RUN}`, tz])).rows[0].id;
    postingIds.push(jobPostingId);
    await pool.query(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source, messaged_at) VALUES ($1, $2, 'INVITED', 'system', now())`,
      [w.id, jobPostingId]);
    const instance = (await repo.openInstance({ regua: 'R01_INVITE', workerId: w.id, jobPostingId, startedAt: new Date(Date.now() - 3_600_000) }))!;
    const future = new Date(Date.now() + 86_400_000);
    const rows = await repo.scheduleSteps(instance.id, [
      { stepCode: 'C0', medium: 'WHATSAPP', variant: 'NONE', dueAt: new Date(Date.now() - 60_000) },
      ...(['C_L1', 'C_L2', 'C_E'] as StepCode[]).map((c) => ({ stepCode: c, medium: 'WHATSAPP' as const, variant: 'NONE' as const, dueAt: future })),
    ]);
    const ob = await pool.query<{ id: string }>(
      `INSERT INTO messaging_outbox (worker_id, job_posting_id, template_slug, variables, status, twilio_sid, attempts)
       VALUES ($1, $2, $3, '{}'::jsonb, 'sent', $4, 1) RETURNING id`, [w.id, jobPostingId, slug, `SMinb${RUN}${seq}`]);
    await repo.markQueued(rows[0].id, { outboxId: ob.rows[0].id });
    return { ...w, jobPostingId, instanceId: instance.id };
  }

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
    auth = { headers: { Authorization: `Bearer ${LUZ_API_KEY}` } };
    await pool.query(
      `INSERT INTO message_templates (slug, name, body, category, is_active, buttons) VALUES
         ($1, $1, 'qa', 'regua', true, '[{"label":"Quiero postularme","payload":"REGUA_APPLY"},{"label":"Declinar","payload":"REGUA_DECLINE"}]'::jsonb),
         ($2, $2, 'qa', 'regua', true, '{"label":"Declinar"}'::jsonb)`,
      [SLUG, SLUG_BROKEN]);
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [workerIds]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await cleanWorkerProfile(pool, workerIds);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    if (patientId) await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    await pool.query(`DELETE FROM message_templates WHERE slug = ANY($1::text[])`, [[SLUG, SLUG_BROKEN]]);
    await pool.query(`DELETE FROM tactiq_links WHERE lower(host_email) = lower($1)`, [HOST_EMAIL]);
    await deleteInterviewHosts(pool, [HOST_EMAIL]);
    await pool.end();
  });

  it('dígito "2" ao S2 aguardando: consumed, o horário 2 é reservado e o S3 é agendado', async () => {
    const host = await insertInterviewHost(pool, { email: HOST_EMAIL, displayName: 'Recrutadora QA' });
    await pool.query(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ($1, $2, 'linked')`, [HOST_EMAIL, host.uid]);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'Ficticia', 'Inbound QA', 'AR', false) RETURNING id`, [`inbound-reply-${RUN}`],
    )).rows[0].id;
    const jobId = (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number, timezone, assignee_uid)
       VALUES ($1, $2, 'SEARCHING', false, 'AR', false, $3, $4, $5) RETURNING id`,
      [`INBOUND REPLY ${RUN}`, patientId, 930000 + Math.floor(Math.random() * 60000), tz, host.uid])).rows[0].id;
    postingIds.push(jobId);
    const w = await newWorker('s2');
    await completeWorkerProfile(pool, w.id, 'validated');
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'COMPLETED', 'talentum')`, [w.id, jobId]);
    const sessionId = randomUUID();
    let minute = 0;
    for (const [type, verdict] of [['COMPLETED', null], ['ANALYZED', 'QUALIFIED']] as const) {
      const e = { eventId: randomUUID(), type, sessionId, workerId: w.id, jobPostingId: jobId, verdict, score: type === 'ANALYZED' ? 7.5 : null,
        source: 'engine', occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString() };
      expect((await api.post('/api/internal/prescreening/events', { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, SECRET)).status).toBe(200);
    }
    const instanceId = (await pool.query(`SELECT id FROM regua_instances WHERE worker_id = $1 AND regua = 'R04_ENCUADRE'`, [w.id])).rows[0].id;
    const [s2] = await stepRows(instanceId, 'S2', 'WHATSAPP');
    expect((await fire(s2.id)).status).toBe(204);
    const slot2 = (s2.offered_slots as Date[])[1];

    const res = await reply({ phone: w.phone, text: '2', messageId: 'cw-1' });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ consumed: true });
    const evs = (await pool.query(
      `SELECT e.starts_at FROM enquadre_events e JOIN enquadre_event_participants p ON p.event_id = e.id WHERE p.worker_id = $1 AND p.released_at IS NULL`, [w.id])).rows;
    expect(evs.map((e) => +e.starts_at)).toEqual([+slot2]);
    expect((await stepRows(instanceId, 'S3')).map((s) => [s.medium, s.status])).toEqual([['EMAIL', 'SCHEDULED'], ['WHATSAPP', 'SCHEDULED']]);
    await pool.query(`DELETE FROM enquadre_events WHERE job_posting_id = $1`, [jobId]);
  }, 120000);

  it('título do botão "Quiero postularme" (sem payload) ao C0: consumed e agenda o passo com o link da vaga', async () => {
    const c = await c0Sent();
    const res = await reply({ phone: c.phone, text: 'Quiero postularme' });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ consumed: true });
    expect((await stepRows(c.instanceId, 'C_L2_YES', 'WHATSAPP')).map((s) => s.status)).toEqual(['SCHEDULED']);
    expect(await wja(c.id, c.jobPostingId)).toBe('INVITED');
    // reentrega da mesma mensagem: a régua já é idempotente (passo único por instância/código/meio), nada duplica
    const before = await allSteps(c.instanceId);
    expect((await reply({ phone: c.phone, text: 'Quiero postularme', messageId: 'cw-dup' })).status).toBe(200);
    expect(await allSteps(c.instanceId)).toEqual(before);
  });

  it('título do botão "Declinar" (sem payload) ao C0: consumed e a candidatura vai a REJECTED', async () => {
    const c = await c0Sent();
    const res = await reply({ phone: c.stored, text: 'declinar ' }); // Chatwoot às vezes sem '+'
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ consumed: true });
    expect(await wja(c.id, c.jobPostingId)).toBe('REJECTED');
  });

  it('texto livre "hola": consumed=false e nada muda', async () => {
    const c = await c0Sent();
    const before = await allSteps(c.instanceId);
    const res = await reply({ phone: c.phone, text: 'hola' });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ consumed: false });
    expect(await allSteps(c.instanceId)).toEqual(before);
    expect(await wja(c.id, c.jobPostingId)).toBe('INVITED');
  });

  it('"baja": consumed=false (a baixa é da Luz, pelo RegisterOptOutUseCase) e nada muda', async () => {
    const c = await c0Sent();
    const before = await allSteps(c.instanceId);
    const res = await reply({ phone: c.phone, text: 'baja' });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ consumed: false });
    expect(await allSteps(c.instanceId)).toEqual(before);
  });

  it('telefone desconhecido: consumed=false', async () => {
    const res = await reply({ phone: '+541100000000999', text: 'Declinar' });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ consumed: false });
  });

  it('sem credencial ou com token de prestador: 401 e nada muda', async () => {
    const c = await c0Sent();
    expect((await reply({ phone: c.phone, text: 'Declinar' }, {})).status).toBe(401);
    const worker = await getMockToken(api, { uid: `inbound-reply-worker-${RUN}`, email: `w.inbound.${RUN}@example.test`, role: 'worker' });
    expect([401, 403]).toContain((await reply({ phone: c.phone, text: 'Declinar' }, { Authorization: `Bearer ${worker}` })).status);
    expect(await wja(c.id, c.jobPostingId)).toBe('INVITED');
  });

  it('token de staff (admin) no lugar da chave da Luz: 401 e nada muda', async () => {
    const c = await c0Sent();
    const admin = await getMockToken(api, { uid: `inbound-reply-admin-${RUN}`, email: `admin.inbound.${RUN}@example.test`, role: 'admin' });
    expect((await reply({ phone: c.phone, text: 'Declinar' }, { Authorization: `Bearer ${admin}` })).status).toBe(401);
    expect(await wja(c.id, c.jobPostingId)).toBe('INVITED');
  });

  it('prestador mesclado (merged_into_id) com o mesmo telefone: não é achado, consumed=false e nada muda', async () => {
    const survivor = await newWorker('survivor');
    const c = await c0Sent();
    await pool.query(`UPDATE workers SET merged_into_id = $1 WHERE id = $2`, [survivor.id, c.id]);
    const res = await reply({ phone: c.phone, text: 'Declinar' });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ consumed: false });
    expect(await wja(c.id, c.jobPostingId)).toBe('INVITED');
  });

  it('prestador apagado (deleted_at) com o mesmo telefone: não é achado, consumed=false', async () => {
    const c = await c0Sent();
    await pool.query(`UPDATE workers SET deleted_at = now() WHERE id = $1`, [c.id]);
    const res = await reply({ phone: c.phone, text: 'Declinar' });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ consumed: false });
    expect(await wja(c.id, c.jobPostingId)).toBe('INVITED');
  });

  it('corpo inválido: 400', async () => {
    expect((await reply({ phone: '', text: 'x' })).status).toBe(400);
  });

  it('falha interna (buttons corrompido no template do passo): 200 com consumed=false, nunca 5xx', async () => {
    const c = await c0Sent(SLUG_BROKEN);
    const res = await reply({ phone: c.phone, text: 'Declinar' });
    expect(res.status).toBe(200);
    expect(res.data).toEqual({ consumed: false });
    expect(await wja(c.id, c.jobPostingId)).toBe('INVITED');
  });
});
