/**
 * Spec 123 T055 — resposta do prestador à régua pelo webhook REAL `POST /api/webhooks/twilio/inbound` (api + Postgres do stack
 * `regua123`). O stack não tem TWILIO_INBOUND_WEBHOOK_URL, então a assinatura é pulada (InboundWhatsAppController.validateTwilioSignature),
 * como em inbound-whatsapp.test.ts. Cobre: DECLINE (WJA REJECTED + WORKER_DECLINED + a R sai), motivo por botão e por dígito
 * (invite_decline_reasons), APPLY (mensagem com o link), o link "declinar" do e-mail pelo mesmo caso de uso, e o que NÃO é da régua.
 * Side-effects: Cloud Tasks é log, Pub/Sub é log, a Twilio do outbox aponta para 127.0.0.1, e-mail é sink. Massa SINTÉTICA (sobrenome " QA").
 */
import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { withNamedVariables } from '../../src/modules/regua/infrastructure/__tests__/namedVariables';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { PgReguaLinkActions } from '../../src/modules/regua/infrastructure/PgReguaLinkActions';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { PgReguaReplyLocator } from '../../src/modules/regua/infrastructure/PgReguaReplyLocator';
import { PgInviteDecliner } from '../../src/modules/regua/infrastructure/PgInviteDecliner';
import { HmacActionTokens } from '../../src/modules/regua/infrastructure/HmacActionTokens';
import { HandleReguaEventUseCase } from '../../src/modules/regua/application/HandleReguaEventUseCase';
import { HandleReguaReplyUseCase } from '../../src/modules/regua/application/HandleReguaReplyUseCase';
import { createReguaActionHandlers } from '../../src/modules/regua/interfaces/reguaActionRoutes';
import type { StepCode } from '../../src/modules/regua/domain/types';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const FORM = { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
const TAG = 'regua-respostas-qa';

/** DF-10: a janela 8-21 h é do fuso da VAGA. O teste escolhe um fuso em que agora cai no meio da janela, qualquer que seja a hora da máquina. */
function zoneInsideWindow(): string {
  const zones = ['America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date()));
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

describe('POST /api/webhooks/twilio/inbound — respostas da régua (T055)', () => {
  const api = createApiClient();
  let pool: Pool;
  let repo: PgReguaRepository;
  const tz = zoneInsideWindow();
  const workerIds: string[] = [];
  const postingIds: string[] = [];
  let seq = 0;

  const inbound = (fields: Record<string, string>) => api.post('/api/webhooks/twilio/inbound', new URLSearchParams(fields).toString(), FORM);
  const fire = (stepId: string) => api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET);
  const stepRows = async (instanceId: string, code: StepCode) =>
    (await pool.query(`SELECT id, medium, status, outbox_id FROM regua_steps WHERE instance_id = $1 AND step_code = $2 ORDER BY medium`, [instanceId, code])).rows;
  const wja = async (workerId: string, jobId: string) =>
    (await pool.query(`SELECT application_funnel_stage AS stage FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [workerId, jobId])).rows[0];
  const outboxOf = async (workerId: string, slugLike: string) =>
    (await pool.query(`SELECT id, template_slug, variables FROM messaging_outbox WHERE worker_id = $1 AND template_slug LIKE $2 ORDER BY created_at`, [workerId, slugLike])).rows.map(withNamedVariables);
  const reasons = async (workerId: string, jobId: string) =>
    (await pool.query(
      `SELECT r.reason FROM invite_decline_reasons r JOIN worker_job_application_stage_history h ON h.id = r.stage_history_id
         JOIN worker_job_applications a ON a.id = h.application_id WHERE a.worker_id = $1 AND a.job_posting_id = $2`, [workerId, jobId])).rows.map((r) => r.reason);

  /** AT AR com WJA INVITED, R01 aberta e o passo `sentCode` já saído (QUEUED, com o SID da Twilio); C-L1/C-L2/C-E ainda agendados. */
  async function cenario(sentCode: StepCode = 'C0', status: 'REGISTERED' | 'INCOMPLETE_REGISTER' = 'REGISTERED') {
    const n = `${TAG}-${Date.now()}-${++seq}`;
    const phone = `+54110${String(Date.now()).slice(-6)}${seq}`;
    const w = await pool.query<{ id: string }>(
      `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at, first_name_encrypted)
       VALUES ($1, $2, $3, 'AR', 'America/Argentina/Buenos_Aires', $5, 'AT', false, now(), $4) RETURNING id`,
      [`uid-${n}`, `${n}@regua-respostas.e2e`, phone, Buffer.from('Ana').toString('base64'), status], // KMS em passthrough (base64) no stack
    );
    const workerId = w.rows[0].id;
    workerIds.push(workerId);
    const v = await pool.query<{ id: string }>(`INSERT INTO job_postings (title, country, timezone, case_number) VALUES ($1, 'AR', $2, 99055) RETURNING id`, [`${TAG}-vaga`, tz]);
    const jobPostingId = v.rows[0].id;
    postingIds.push(jobPostingId);
    await pool.query(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source, messaged_at)
       VALUES ($1, $2, 'INVITED', 'system', now())`, [workerId, jobPostingId]);
    const instance = (await repo.openInstance({ regua: 'R01_INVITE', workerId, jobPostingId, startedAt: new Date(Date.now() - 3_600_000) }))!;
    const future = new Date(Date.now() + 86_400_000);
    const rows = await repo.scheduleSteps(instance.id, [
      { stepCode: sentCode, medium: 'WHATSAPP', variant: 'NONE', dueAt: new Date(Date.now() - 60_000) },
      ...(['C_L1', 'C_L2', 'C_E'] as StepCode[]).filter((c) => c !== sentCode).map((c) => ({ stepCode: c, medium: 'WHATSAPP' as const, variant: 'NONE' as const, dueAt: future })),
    ]);
    const sid = `SM${TAG}${Date.now().toString(36)}${seq}`;
    const ob = await pool.query<{ id: string }>(
      `INSERT INTO messaging_outbox (worker_id, job_posting_id, template_slug, variables, status, twilio_sid, attempts)
       VALUES ($1, $2, 'regua_c0_es_ar', '{}'::jsonb, 'sent', $3, 1) RETURNING id`, [workerId, jobPostingId, sid]);
    await repo.markQueued(rows[0].id, { outboxId: ob.rows[0].id });
    return { workerId, jobPostingId, instanceId: instance.id, sid, phone, stepId: rows[0].id, from: `whatsapp:${phone}` };
  }

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
  });
  afterAll(async () => {
    if (workerIds.length) {
      await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = ANY($1::uuid[])`, [workerIds]);
      await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workerIds]);
    }
    if (postingIds.length) await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [postingIds]);
    await pool.end();
  });

  it('DECLINE: candidatura vai a REJECTED com WORKER_DECLINED, a sequência é cancelada e a R sai', async () => {
    const c = await cenario('C0');
    const res = await inbound({ From: c.from, ButtonPayload: 'REGUA_DECLINE', OriginalRepliedMessageSid: c.sid });
    expect(res.status).toBe(200);

    expect((await wja(c.workerId, c.jobPostingId)).stage).toBe('REJECTED');
    const hist = await pool.query(
      `SELECT h.reason_category FROM worker_job_application_stage_history h JOIN worker_job_applications a ON a.id = h.application_id
        WHERE a.worker_id = $1 AND h.new_value = 'REJECTED'`, [c.workerId]);
    expect(hist.rows.map((r) => r.reason_category)).toEqual(['WORKER_DECLINED']);

    for (const code of ['C_L1', 'C_L2', 'C_E'] as StepCode[]) expect((await stepRows(c.instanceId, code)).map((s) => s.status)).toEqual(['CANCELLED']);
    const r = await stepRows(c.instanceId, 'R');
    expect(r.map((s) => `${s.medium}:${s.status}`)).toEqual(['EMAIL:SCHEDULED', 'WHATSAPP:SCHEDULED']);

    const wa = r.find((s) => s.medium === 'WHATSAPP')!;
    expect((await fire(wa.id)).status).toBe(204);
    const sent = await outboxOf(c.workerId, 'regua_r_%');
    expect(sent).toHaveLength(1);
    expect((await stepRows(c.instanceId, 'R')).find((s) => s.medium === 'WHATSAPP')!.status).toBe('QUEUED');
  });

  // O convite automático (source 'system') chega a quem tem o cadastro incompleto; a trava "só REGISTERED se candidata"
  // não pode barrar a RECUSA (visto em prd 19/12: o UPSERT do funil nasce com source 'manual' e o trigger o recusava).
  it('DECLINE com cadastro incompleto: candidatura vai a REJECTED e a sequência é cancelada', async () => {
    const c = await cenario('C0', 'INCOMPLETE_REGISTER');
    expect((await inbound({ From: c.from, ButtonPayload: 'REGUA_DECLINE', OriginalRepliedMessageSid: c.sid })).status).toBe(200);
    expect((await wja(c.workerId, c.jobPostingId)).stage).toBe('REJECTED');
    for (const code of ['C_L1', 'C_L2', 'C_E'] as StepCode[]) expect((await stepRows(c.instanceId, code)).map((s) => s.status)).toEqual(['CANCELLED']);
    expect(await stepRows(c.instanceId, 'R')).toHaveLength(2);
  });

  it('DECLINE 2x (duplo toque): uma só rejeição, uma só R', async () => {
    const c = await cenario('C0');
    const fields = { From: c.from, ButtonPayload: 'REGUA_DECLINE', OriginalRepliedMessageSid: c.sid };
    expect((await inbound(fields)).status).toBe(200);
    expect((await inbound(fields)).status).toBe(200);
    const n = await pool.query(
      `SELECT count(*)::int AS n FROM worker_job_application_stage_history h JOIN worker_job_applications a ON a.id = h.application_id
        WHERE a.worker_id = $1 AND h.new_value = 'REJECTED'`, [c.workerId]);
    expect(n.rows[0].n).toBe(1);
    expect(await stepRows(c.instanceId, 'R')).toHaveLength(2);
  });

  it('REASON_DISTANCIA (botão, depois da R): grava em invite_decline_reasons', async () => {
    const c = await cenario('C0');
    await inbound({ From: c.from, ButtonPayload: 'REGUA_DECLINE', OriginalRepliedMessageSid: c.sid });
    const wa = (await stepRows(c.instanceId, 'R')).find((s) => s.medium === 'WHATSAPP')!;
    await fire(wa.id); // a R sai e encerra a instância (STOPPED_BY_EVENT)
    const rSid = `SMR${Date.now().toString(36)}`;
    await pool.query(`UPDATE messaging_outbox SET twilio_sid = $2 WHERE id = (SELECT outbox_id FROM regua_steps WHERE id = $1)`, [wa.id, rSid]); // o SID que a Twilio devolveria

    expect((await inbound({ From: c.from, ButtonPayload: 'REGUA_REASON_DISTANCIA', OriginalRepliedMessageSid: rSid })).status).toBe(200);
    expect(await reasons(c.workerId, c.jobPostingId)).toEqual(['DISTANCIA']);
  });

  // Visto em prd 19/12: o dígito digitado chega sem OriginalRepliedMessageSid, e a R é de instância já encerrada.
  it('dígito "2" digitado solto (sem SID citado) depois da R grava o motivo, uma vez só', async () => {
    const c = await cenario('C0');
    await inbound({ From: c.from, ButtonPayload: 'REGUA_DECLINE', OriginalRepliedMessageSid: c.sid });
    const wa = (await stepRows(c.instanceId, 'R')).find((s) => s.medium === 'WHATSAPP')!;
    expect((await fire(wa.id)).status).toBe(204);

    expect((await inbound({ From: c.from, Body: '2' })).status).toBe(200);
    expect(await reasons(c.workerId, c.jobPostingId)).toEqual(['DISTANCIA']);
    expect((await inbound({ From: c.from, Body: '3' })).status).toBe(200); // já respondida: não regrava
    expect(await reasons(c.workerId, c.jobPostingId)).toEqual(['DISTANCIA']);
  });

  it('dígito "2" em resposta à R grava o motivo DISTANCIA', async () => {
    const c = await cenario('C0');
    await inbound({ From: c.from, ButtonPayload: 'REGUA_DECLINE', OriginalRepliedMessageSid: c.sid });
    const wa = (await stepRows(c.instanceId, 'R')).find((s) => s.medium === 'WHATSAPP')!;
    await fire(wa.id);
    const rSid = `SMD${Date.now().toString(36)}`;
    await pool.query(`UPDATE messaging_outbox SET twilio_sid = $2 WHERE id = (SELECT outbox_id FROM regua_steps WHERE id = $1)`, [wa.id, rSid]);

    expect((await inbound({ From: c.from, Body: '2', OriginalRepliedMessageSid: rSid })).status).toBe(200);
    expect(await reasons(c.workerId, c.jobPostingId)).toEqual(['DISTANCIA']);
  });

  it('APPLY: agenda o passo com o link da vaga e ele sai com link_vaga', async () => {
    const c = await cenario('C0');
    expect((await inbound({ From: c.from, ButtonPayload: 'REGUA_APPLY', OriginalRepliedMessageSid: c.sid })).status).toBe(200);
    expect((await wja(c.workerId, c.jobPostingId)).stage).toBe('INVITED'); // candidatar-se de verdade é do application.created
    const yes = (await stepRows(c.instanceId, 'C_L2_YES')).find((s) => s.medium === 'WHATSAPP')!;
    expect(yes.status).toBe('SCHEDULED');
    expect((await fire(yes.id)).status).toBe(204);
    const sent = await outboxOf(c.workerId, 'regua_c_l2_yes_%');
    expect(sent).toHaveLength(1);
    expect(sent[0].variables.link_vaga).toContain(c.jobPostingId);
  });

  it('dígito sem instância esperando e texto livre: nada da régua muda (segue como conversa)', async () => {
    const c = await cenario('C0'); // C0 não oferece dígitos
    expect((await inbound({ From: c.from, Body: '2', OriginalRepliedMessageSid: c.sid })).status).toBe(200);
    expect((await inbound({ From: c.from, Body: 'hola, tengo una duda' })).status).toBe(200);
    expect((await wja(c.workerId, c.jobPostingId)).stage).toBe('INVITED');
    expect(await stepRows(c.instanceId, 'R')).toHaveLength(0);
    expect(await reasons(c.workerId, c.jobPostingId)).toEqual([]);
  });

  it('botão antigo (SID de mensagem que não é da régua): ignorado como antes, 200 e nada muda', async () => {
    const c = await cenario('C0');
    const res = await inbound({ From: c.from, ButtonPayload: 'slot_1', OriginalRepliedMessageSid: 'SM_antigo_que_nao_e_da_regua' });
    expect(res.status).toBe(200);
    expect(await stepRows(c.instanceId, 'R')).toHaveLength(0);
  });

  it('link "declinar" do e-mail usa o MESMO caso de uso: REJECTED + R agendada; o 2º POST diz que já estava registrado', async () => {
    const c = await cenario('C0');
    const deps = { repo, scheduler: { schedule: async () => undefined, cancel: async () => undefined }, clock: { now: () => new Date() },
      facts: new PgReguaFactsReader(pool) };
    const reply = new HandleReguaReplyUseCase({
      repo, locator: new PgReguaReplyLocator(pool), events: new HandleReguaEventUseCase(deps), decliner: new PgInviteDecliner(pool, { publish: async () => undefined as never }),
    });
    const tokens = new HmacActionTokens('regua-respostas-e2e-secret');
    const h = createReguaActionHandlers({ tokens, steps: repo, actions: new PgReguaLinkActions(pool, repo, reply), clock: { now: () => new Date() } });
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.post('/regua/acao', h.execute);
    const t = tokens.issue(c.stepId, 'declinar', new Date());

    const first = await request(app).post('/regua/acao').type('form').send({ t });
    expect(first.status).toBe(200);
    expect((await wja(c.workerId, c.jobPostingId)).stage).toBe('REJECTED');
    expect(await stepRows(c.instanceId, 'R')).toHaveLength(2);
    const second = await request(app).post('/regua/acao').type('form').send({ t });
    expect(second.status).toBe(200);
    expect(second.text).toMatch(/Ya estaba registrado/);
    expect(await stepRows(c.instanceId, 'R')).toHaveLength(2);
  });
});
