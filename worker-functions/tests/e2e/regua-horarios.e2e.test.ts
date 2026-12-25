/**
 * regua-horarios.e2e.test.ts @integration — spec 123 T057 (E078 E082 E083 E084 E094), banco REAL + API REAL (stack `regua123`).
 *
 * O veredito QUALIFIED chega pela rota de eventos do pré-screening (Pub/Sub) e o S2 oferece os 3 primeiros horários livres do recrutador
 * da vaga (`job_postings.assignee_uid` → entrevistadora do enquadre), de 60 min, nos próximos 3 dias úteis, 9–18 h. A escolha chega
 * pelo webhook REAL da Twilio (dígito e botão) e pelo link do e-mail (POST /regua/acao): o evento nasce no `EnquadreEventService`
 * (Meet pelo dublê `FakeAdmissionCalendar` da API: `ADMISSION_EXTERNALS=fake` no override do stack), e o S3 leva o link. Horário tomado → S2_RE
 * com 3 novos. SUP-20: vaga sem recrutador → S2 SKIPPED/NO_RECRUITER_CALENDAR + sinal VALIDATE_SHIFTS.
 *
 * Side-effects: Twilio do outbox aponta para 127.0.0.1 (nada sai), SendGrid sem chave (sink), Calendar/Meet = dublê, Cloud Tasks/Pub/Sub = log.
 * Sabotagem: o código da API vai DENTRO da imagem (`/app/dist`, sem volume de src). Desfazer a checagem de horário tomado em
 * `ReguaSlotsProvider.book` só vale depois de `docker compose -p regua123 -f docker-compose.yml -f docker-compose.test.yml
 * -f docker-compose.regua123-ports.yml up -d --build api`; sem o rebuild o e2e segue verde porque o webhook roda o código antigo.
 * Massa SINTÉTICA (e-mails @example.test, sobrenome " QA"), sem PII real.
 */
import { randomUUID } from 'crypto';
import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { withNamedVariables } from '../../src/modules/regua/infrastructure/__tests__/namedVariables';
import { HmacActionTokens } from '../../src/modules/regua/infrastructure/HmacActionTokens';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { PgReguaLinkActions } from '../../src/modules/regua/infrastructure/PgReguaLinkActions';
import { PgReguaReplyLocator } from '../../src/modules/regua/infrastructure/PgReguaReplyLocator';
import { HandleReguaEventUseCase } from '../../src/modules/regua/application/HandleReguaEventUseCase';
import { HandleReguaReplyUseCase } from '../../src/modules/regua/application/HandleReguaReplyUseCase';
import { ChooseEncuadreSlotUseCase } from '../../src/modules/regua/application/ChooseEncuadreSlotUseCase';
import { createReguaActionHandlers } from '../../src/modules/regua/interfaces/reguaActionRoutes';
import { createReguaSlotsProvider } from '../../src/shared/events/handlers/ReguaSlotsProvider';
import { EnquadreEventService } from '../../src/modules/matching/application/EnquadreEventService';
import { TactiqLinkService } from '../../src/modules/matching/application/TactiqLinkService';
import { TactiqLinkRepository } from '../../src/modules/matching/infrastructure/TactiqLinkRepository';
import { interviewHostRepository } from '../../src/modules/matching/infrastructure/InterviewHostRepository';
import { FakeAdmissionCalendar } from '../../src/modules/matching/infrastructure/doubles/FakeAdmissionCalendar';
import { FakeTactiqMcp, FakeTactiqOAuth } from '../../src/modules/matching/infrastructure/doubles/FakeTactiq';
import { insertInterviewHost, deleteInterviewHosts } from './helpers/interviewHostFixture';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const FORM = { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
const HMAC_SECRET = process.env.REGUA_LINK_HMAC_SECRET || 'test-only-regua-e2e'; // o mesmo do stack (docker-compose.test.yml)
const RUN = Date.now().toString(36);
const HOST_EMAIL = `recrutadora.regua123.${RUN}@example.test`;
const BA = 'America/Argentina/Buenos_Aires';
const MEET_LINK = /^https:\/\/meet\.google\.com\/fak-e049-/;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

/** DF-10: a janela 8–21 h é do fuso da VAGA; escolhe um fuso em que agora cai no meio dela, qualquer que seja a hora da máquina. */
function zoneInsideWindow(): string {
  const zones = [BA, 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date()));
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

type At = 'digito' | 'botao' | 'link' | 'semRecrutador';
const ATS: At[] = ['digito', 'botao', 'link', 'semRecrutador'];

describe('régua · escolha de horário do encuadre (spec 123 T057) @integration', () => {
  const api = createApiClient();
  let pool: Pool;
  const tz = zoneInsideWindow();
  const wid = {} as Record<At, string>;
  const phone = {} as Record<At, string>;
  const sid = {} as Record<At, string>;
  let jobId: string;
  let jobSemRecrutadorId: string;
  let hostUid: string;
  let patientId: string;
  let minute = 0;

  const eventOf = (at: At, type: 'COMPLETED' | 'ANALYZED', verdict: string | null = null) => ({
    eventId: randomUUID(), type, sessionId: sid[at], workerId: wid[at], jobPostingId: at === 'semRecrutador' ? jobSemRecrutadorId : jobId,
    verdict, score: type === 'ANALYZED' ? 7.5 : null, source: 'engine', occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString(),
  });
  const deliver = async (e: unknown) => {
    const res = await api.post('/api/internal/prescreening/events', { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, SECRET);
    expect(res.status).toBe(200);
  };
  const jobOf = (at: At) => (at === 'semRecrutador' ? jobSemRecrutadorId : jobId);
  const inbound = (fields: Record<string, string>) => api.post('/api/webhooks/twilio/inbound', new URLSearchParams(fields).toString(), FORM);
  const fire = (stepId: string) => api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET);

  const instanceId = async (at: At): Promise<string> =>
    (await pool.query(`SELECT id FROM regua_instances WHERE worker_id = $1 AND job_posting_id = $2 AND regua = 'R04_ENCUADRE'`, [wid[at], jobOf(at)])).rows[0].id;
  const steps = async (at: At, code: string, medium?: string) =>
    (await pool.query<{ id: string; medium: string; status: string; skip_reason: string | null; offered_slots: Date[] | null; outbox_id: string | null }>(
      `SELECT id, medium, status, skip_reason, offered_slots, outbox_id FROM regua_steps WHERE instance_id = $1 AND step_code = $2 AND ($3::text IS NULL OR medium = $3) ORDER BY medium`,
      [await instanceId(at), code, medium ?? null],
    )).rows;
  const eventRows = async () =>
    (await pool.query<{ id: string; starts_at: Date; ends_at: Date; meet_link: string | null }>(
      `SELECT id, starts_at, ends_at, meet_link FROM enquadre_events WHERE job_posting_id = $1 ORDER BY starts_at`, [jobId])).rows;
  const participantsOf = async (eventId: string) =>
    (await pool.query<{ worker_id: string }>(`SELECT worker_id FROM enquadre_event_participants WHERE event_id = $1 AND released_at IS NULL`, [eventId])).rows.map((r) => r.worker_id);
  const outboxOf = async (at: At, slugLike: string) =>
    (await pool.query<{ id: string; template_slug: string; variables: Record<string, string> }>(
      `SELECT id, template_slug, variables FROM messaging_outbox WHERE worker_id = $1 AND template_slug LIKE $2 ORDER BY created_at`, [wid[at], slugLike])).rows.map(withNamedVariables);
  const openSignals = async (at: At) =>
    (await pool.query<{ kind: string }>(`SELECT kind FROM regua_recruiter_signals WHERE instance_id = $1 AND resolved_at IS NULL`, [await instanceId(at)])).rows.map((r) => r.kind);
  const hhmm = (d: Date, zone = BA) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);

  /** QUALIFIED pela rota real: o S2 nasce com os horários do recrutador e sai (fire) — fica QUEUED, esperando a resposta. */
  async function offerAndSend(at: At): Promise<void> {
    await deliver(eventOf(at, 'COMPLETED'));
    await deliver(eventOf(at, 'ANALYZED', 'QUALIFIED'));
    if (at === 'semRecrutador') return;
    const [s2] = await steps(at, 'S2', 'WHATSAPP');
    expect((await fire(s2.id)).status).toBe(204);
    expect((await steps(at, 'S2', 'WHATSAPP'))[0].status).toBe('QUEUED');
  }

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    const host = await insertInterviewHost(pool, { email: HOST_EMAIL, displayName: 'Recrutadora QA' });
    hostUid = host.uid as string;
    await pool.query(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ($1, $2, 'linked')`, [HOST_EMAIL, hostUid]);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'Ficticia', 'Sobrenomeunico QA', 'AR', false) RETURNING id`, [`regua123-t057-${RUN}`],
    )).rows[0].id;
    const vaga = async (assignee: string | null, n: number) => (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number, timezone, assignee_uid)
       VALUES ($1, $2, 'SEARCHING', false, 'AR', false, $3, $4, $5) RETURNING id`,
      [`REGUA123 T057 ${RUN} ${n}`, patientId, 910000 + Math.floor(Math.random() * 80000) + n, tz, assignee],
    )).rows[0].id;
    jobId = await vaga(hostUid, 1);
    jobSemRecrutadorId = await vaga(null, 2);
    let n = 0;
    for (const at of ATS) {
      n += 1;
      sid[at] = randomUUID();
      phone[at] = `+54110${String(Date.now()).slice(-6)}${n}`;
      wid[at] = (await pool.query(
        `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, is_test, lgpd_consent_at)
         VALUES ($1, $2, $3, 'AR', $4, 'REGISTERED', false, now()) RETURNING id`,
        [`regua123t057_${RUN}_${at}`, `at.${at}.${RUN}@example.test`, phone[at], BA],
      )).rows[0].id;
      await completeWorkerProfile(pool, wid[at], 'validated');
      await pool.query(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'COMPLETED', 'talentum')`,
        [wid[at], at === 'semRecrutador' ? jobSemRecrutadorId : jobId],
      );
    }
    // os 3 ATs da vaga com recrutador recebem a oferta ANTES de qualquer escolha: ofertas iguais, a disputa pelo mesmo horário é real
    for (const at of ['digito', 'botao', 'link'] as const) await offerAndSend(at);
    await deliver(eventOf('semRecrutador', 'COMPLETED'));
    await deliver(eventOf('semRecrutador', 'ANALYZED', 'QUALIFIED'));
  }, 120000);

  afterAll(async () => {
    const w = Object.values(wid);
    const jobs = [jobId, jobSemRecrutadorId].filter(Boolean);
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = ANY($1::uuid[])`, [w]); // passos e sinais caem em CASCADE
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = ANY($1::uuid[])`, [Object.values(sid)]).catch(() => undefined);
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [w]);
    await pool.query(`DELETE FROM wja_contact_notes WHERE job_posting_id = ANY($1::uuid[])`, [jobs]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM job_postings WHERE id = ANY($1::uuid[])`, [jobs]); // eventos e participações caem em CASCADE
    await cleanWorkerProfile(pool, w);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [w]);
    if (patientId) await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    await pool.query(`DELETE FROM tactiq_links WHERE lower(host_email) = lower($1)`, [HOST_EMAIL]);
    await deleteInterviewHosts(pool, [HOST_EMAIL]);
    await pool.end();
  });

  it('controle: o S2 oferece 3 horários de 60 min, 9–18 h, em até 3 dias úteis a partir de amanhã, sem sobreposição (E078)', async () => {
    const [s2] = await steps('digito', 'S2', 'WHATSAPP');
    const slots = s2.offered_slots as Date[];
    expect(slots).toHaveLength(3);
    const days = new Set(slots.map((d) => new Intl.DateTimeFormat('en-CA', { timeZone: BA }).format(d)));
    expect(days.size).toBeLessThanOrEqual(3);
    const todayBa = new Intl.DateTimeFormat('en-CA', { timeZone: BA }).format(new Date());
    for (const [i, d] of slots.entries()) {
      const [h] = hhmm(d).split(':').map(Number);
      expect(h).toBeGreaterThanOrEqual(9);
      expect(h).toBeLessThan(17); // 60 min dentro de 9–18 h
      expect(new Intl.DateTimeFormat('en-CA', { timeZone: BA }).format(d) > todayBa).toBe(true);
      const dow = new Date(d.getTime() - 3 * 3600_000).getUTCDay();
      expect([0, 6]).not.toContain(dow);
      if (i > 0) expect(+d - +slots[i - 1]).toBeGreaterThanOrEqual(3600_000);
    }
    // a mensagem que saiu leva os 3 horários nas variáveis do template
    const [row] = await outboxOf('digito', 'regua_s2%');
    expect(Object.keys(row.variables)).toEqual(expect.arrayContaining(['hora_1', 'hora_2', 'hora_3', 'data_1', 'dia_3']));
  });

  it('dígito "2" no WhatsApp: cria o evento no horário 2 com o link do Meet, cancela S2R/S2_END e o S3 sai com o link (E082 E083)', async () => {
    const [s2] = await steps('digito', 'S2', 'WHATSAPP');
    const slot2 = (s2.offered_slots as Date[])[1];
    const res = await inbound({ From: `whatsapp:${phone.digito}`, Body: '2' });
    expect(res.status).toBe(200);

    const evs = await eventRows();
    expect(evs).toHaveLength(1);
    expect(+evs[0].starts_at).toBe(+slot2);
    expect(+evs[0].ends_at - +evs[0].starts_at).toBe(3600_000);
    expect(evs[0].meet_link).toMatch(MEET_LINK);
    expect(await participantsOf(evs[0].id)).toEqual([wid.digito]);

    expect((await steps('digito', 'S3')).map((s) => [s.medium, s.status])).toEqual([['EMAIL', 'SCHEDULED'], ['WHATSAPP', 'SCHEDULED']]);
    expect((await steps('digito', 'S2R')).map((s) => s.status)).toEqual(['CANCELLED', 'CANCELLED']);
    expect((await steps('digito', 'S2_END')).map((s) => s.status)).toEqual(['CANCELLED']);

    const [s3] = await steps('digito', 'S3', 'WHATSAPP');
    expect((await fire(s3.id)).status).toBe(204);
    const [msg] = await outboxOf('digito', 'regua_s3%');
    expect(msg.variables.link_meet).toBe(evs[0].meet_link);
  });

  it('reentrega do mesmo "2" (Twilio reenvia): não cria um 2º evento nem duplica o S3 (E084)', async () => {
    const res = await inbound({ From: `whatsapp:${phone.digito}`, Body: '2' });
    expect(res.status).toBe(200);
    expect(await eventRows()).toHaveLength(1);
    expect(await steps('digito', 'S3')).toHaveLength(2);
  });

  it('2º AT escolhe o MESMO horário (botão REGUA_SLOT_2 pelo SID): horário tomado → nenhum evento novo, S2_RE com 3 novos que não encostam no tomado (E094)', async () => {
    const [taken] = await eventRows();
    const [s2] = await steps('botao', 'S2', 'WHATSAPP');
    expect(+(s2.offered_slots as Date[])[1]).toBe(+taken.starts_at); // a disputa é real: mesmo horário oferecido aos dois
    const twilioSid = `SMregua123t057${RUN}`;
    await pool.query(`UPDATE messaging_outbox SET twilio_sid = $1, status = 'sent' WHERE id = $2`, [twilioSid, s2.outbox_id]);

    const res = await inbound({ From: `whatsapp:${phone.botao}`, ButtonPayload: 'REGUA_SLOT_2', OriginalRepliedMessageSid: twilioSid });
    expect(res.status).toBe(200);

    expect(await eventRows()).toHaveLength(1);
    expect(await participantsOf(taken.id)).toEqual([wid.digito]);
    expect(await steps('botao', 'S3')).toHaveLength(0);

    const re = await steps('botao', 'S2_RE');
    expect(re.map((s) => [s.medium, s.status])).toEqual([['EMAIL', 'SCHEDULED'], ['WHATSAPP', 'SCHEDULED']]);
    const fresh = re[0].offered_slots as Date[];
    expect(fresh).toHaveLength(3);
    for (const d of fresh) expect(+d + 3600_000 <= +taken.starts_at || +d >= +taken.ends_at).toBe(true);

    const [reWa] = await steps('botao', 'S2_RE', 'WHATSAPP');
    expect((await fire(reWa.id)).status).toBe(204);
    const sent = await outboxOf('botao', 'regua_s2%');
    expect(sent).toHaveLength(2); // o S2 original + a reoferta (mesmo texto, SUP-23)
    expect(sent[1].variables.hora_1).toBe(hhmm(fresh[0], tz)); // a mensagem fala no fuso da VAGA (DF-10)
  });

  it('link do e-mail (POST /regua/acao, ação agendar): escolhe o horário 1, cria o evento e o 2º POST é idempotente (E083)', async () => {
    // O mock de auth do stack (USE_MOCK_AUTH) não libera `/regua/acao` (achado na LISTA): a rota roda aqui, com os MESMOS casos de uso, o MESMO banco
    // e o serviço de eventos montado à mão com o dublê do Calendar (como enquadre-052-eventos.e2e.test.ts).
    const repo = new PgReguaRepository(pool);
    const clock = { now: () => new Date() };
    const service = new EnquadreEventService({
      db: pool, calendar: new FakeAdmissionCalendar(), hosts: interviewHostRepository,
      tactiq: new TactiqLinkService({ repo: new TactiqLinkRepository(pool), oauth: new FakeTactiqOAuth(), mcp: new FakeTactiqMcp(), db: pool }),
      decryptor: { decrypt: async () => 'Ficticio NN' }, impersonateEmail: 'enlite@enlite.health', calendarRetryDelaysMs: [],
      env: { ENQUADRE_CALENDAR_ID_AR: 'cal-enq-ar-regua123@example.test', ENQUADRE_GUEST_POLICY: 'allowlist:example.test' },
    });
    const reguaEvents = new HandleReguaEventUseCase({ repo, scheduler: { schedule: async () => undefined, cancel: async () => undefined }, clock, facts: new PgReguaFactsReader(pool) });
    const reply = new HandleReguaReplyUseCase({
      repo, locator: new PgReguaReplyLocator(pool), events: reguaEvents, decliner: { decline: async () => 'NOT_INVITED' },
      slots: new ChooseEncuadreSlotUseCase({ repo, slots: createReguaSlotsProvider({ db: pool, enquadre: service, clock }), events: reguaEvents }),
    });
    const handlers = createReguaActionHandlers({
      tokens: new HmacActionTokens(HMAC_SECRET), steps: repo, clock,
      actions: new PgReguaLinkActions(pool, repo, { declineByStep: (id) => reply.declineByStep(id), slotByStep: (id, n) => reply.slotByStep(id, n) }),
    });
    const app = express();
    app.use(express.urlencoded({ extended: false }));
    app.post('/regua/acao', handlers.execute);

    const [s2] = await steps('link', 'S2', 'EMAIL');
    const slot1 = (s2.offered_slots as Date[])[0];
    const token = new HmacActionTokens(HMAC_SECRET).issue(s2.id, 'agendar', new Date());
    const post = () => request(app).post('/regua/acao').type('form').send({ t: token, slot: '1' });

    expect((await post()).status).toBe(200);
    const evs = await eventRows();
    expect(evs).toHaveLength(2);
    const mine = evs.find((e) => +e.starts_at === +slot1);
    expect(mine?.meet_link).toMatch(MEET_LINK);
    expect(await participantsOf(mine!.id)).toEqual([wid.link]);
    expect(await steps('link', 'S3', 'WHATSAPP')).toHaveLength(1);

    expect((await post()).status).toBe(200); // "já estava registrado"
    expect(await eventRows()).toHaveLength(2);
    expect(await steps('link', 'S3')).toHaveLength(2);
  });

  it('SUP-20: vaga sem recrutador → S2 SKIPPED/NO_RECRUITER_CALENDAR nos 2 meios, sinal VALIDATE_SHIFTS e nenhum horário gravado (E078)', async () => {
    expect((await steps('semRecrutador', 'S2')).map((s) => [s.medium, s.status, s.skip_reason, s.offered_slots])).toEqual([
      ['EMAIL', 'SKIPPED', 'NO_RECRUITER_CALENDAR', null], ['WHATSAPP', 'SKIPPED', 'NO_RECRUITER_CALENDAR', null],
    ]);
    expect(await openSignals('semRecrutador')).toEqual(['VALIDATE_SHIFTS']);
  });
});
