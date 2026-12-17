/**
 * regua-jornada.e2e.test.ts @integration — spec 123 T067 (CA-3), banco REAL + API REAL (stack `regua123`, SUP-33/SUP-34).
 *
 * UMA candidata percorre as 4 réguas, cada gatilho entregue pela borda real da API:
 *   vaga criada → C0 → APPLY → T1 → cadastro completo → P0 → COMPLETED → OK+S0 → QUALIFIED → S2 → SLOT_2 → S3 → S4 15 min → ATTENDED
 * (14 passos; a lista é afirmada no último `it`). Gatilhos: `/api/internal/events/process` (vacancy.created, application.created),
 * `/api/internal/prescreening/events` (COMPLETED, ANALYZED), `/api/webhooks/twilio/inbound` (REGUA_APPLY, REGUA_SLOT_2) e
 * `/api/internal/regua/steps/:id/fire` (a task do Cloud Tasks). A presença (ATTENDED) roda o MESMO `EnquadrePresenceService.runOnce`
 * do job `enquadre-post-call`, em processo, com o dublê do Meet (a API não alcança o Meet real) — no mesmo banco.
 *
 * O TEMPO: o relógio da API é o real e o Cloud Tasks é só log na stack; então cada passo é conferido pelo `due_at` GRAVADO contra a
 * `ReguaClock`/regras das máquinas (âncora = `started_at` da instância ou janela do disparo) e, para "o tempo chegar", o teste
 * puxa o `due_at` do passo para o passado e dispara a rota `fire` (nada de sleep). O fuso do worker/vaga é escolhido com hora local
 * entre 10 h e 18 h (DF-10: a janela 8–21 h é do fuso da vaga).
 *
 * LACUNA MEDIDA (achado fora do escopo da T067): NINGUÉM consome `worker.registration_completed` na régua (DF-17 diz que fecha a R02 e
 * abre a R03 em cada vaga; só existe a máquina pura e o `PromoteBlockedApplicationsHandler`). O `it.failing` abaixo afirma o
 * comportamento DESEJADO e hoje falha; quando o consumidor existir ele fica vermelho e deve virar `it`. Para a jornada seguir
 * com código REAL, a R03 abre pelo caminho que existe: a reentrega do `application.created` da vaga com o cadastro já completo.
 * Segunda lacuna medida (`it.failing` 5b): o T1 de 1 vaga nunca sai, porque a R02 não tem vaga na instância e o composer lê `{codigo_vaga}` dela.
 *
 * Side-effects: ZERO mensagem real. WhatsApp = linhas em `messaging_outbox` (a Twilio do stack aponta para 127.0.0.1 e o OutboxProcessor
 * não roda: Cloud Tasks é log); e-mail = sink (`test-sink-*`); Calendar/Meet = dublês (`ADMISSION_EXTERNALS=fake`). Massa SINTÉTICA
 * (@example.test, sobrenome " QA"), sem PII real.
 *
 * SABOTAGEM medida (T067) — a causa do "não para no C0" é que o C0 NÃO vem do `application.created`: vem do `vacancy.created`. São dois handlers, dois pontos de parada:
 *  (a) `vacancy.created` desregistrado em `src/index.ts` (o nome do evento trocado, que compila) → a jornada PARA NO C0: o 1-2 (R01 não abre), o 3 (APPLY, sem C0 no outbox),
 *      o 4-5 e a lista dos 14 passos ficam VERMELHOS (4 falham de 13; os `it` 5b-ATTENDED semeiam a própria R02/R03 e seguem verdes).
 *  (b) `application.created` desregistrado → o 1-2 (C0) e o 3 (APPLY) seguem VERDES e o vermelho começa no 4-5 (E035: a postulação não fecha a R01 nem abre a R02) até o
 *      último `it` (4-5, 7, 8-9, 10-11, 12-13, 14, ATTENDED e a lista; 8 falham de 13).
 * CUIDADO: sabotagem que não compila faz o `up -d --build api` sair com rc=1 e o container ANTIGO segue de pé (13 verdes falsos). Confira `rc=0` do build.
 * Stack: ver o cabeçalho de regua-horarios.e2e.test.ts. `API_URL=http://localhost:8089 DATABASE_URL=postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e`
 * (NUNCA 127.0.0.1:5434, que aqui é um proxy do stg). Sabotagem que passa pela API exige `up -d --build api` (a API roda o código da imagem).
 */
import { randomUUID } from 'crypto';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';
import { insertInterviewHost, deleteInterviewHosts } from './helpers/interviewHostFixture';
import { businessDeadline, nextSendableAt } from '../../src/modules/regua/domain/ReguaClock';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { HandleReguaEventUseCase } from '../../src/modules/regua/application/HandleReguaEventUseCase';
import { createReguaPresenceHandler } from '../../src/shared/events/handlers/ReguaPresenceHandler';
import { EnquadrePresenceService } from '../../src/modules/matching/application/EnquadrePresenceService';
import { FakeMeetConference } from '../../src/modules/matching/infrastructure/doubles/FakeMeetConference';
import { capturingLogger } from '../../src/modules/matching/infrastructure/doubles/admissionTestKit';

// SUP-34: sem default. O default dos outros e2e (localhost:5432) e o 127.0.0.1:5434 desta máquina apontam para bancos que NÃO são o do stack.
const RAW_DATABASE_URL = process.env.DATABASE_URL;
if (!RAW_DATABASE_URL) throw new Error('DATABASE_URL obrigatório: postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e (SUP-34)');
/** O `pg` desta árvore (pg-connection-string 2.12) devolve host `[::1]` COM colchetes e dá ENOTFOUND; o psql aceita. Passa o host por `?host=`. */
function nodePgUrl(raw: string): string {
  const u = new URL(raw);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === u.hostname) return raw;
  return `${u.protocol}//${u.username}:${u.password}@${u.pathname}?host=${encodeURIComponent(host)}&port=${u.port}`;
}
const DATABASE_URL = nodePgUrl(RAW_DATABASE_URL);
process.env.DATABASE_URL = DATABASE_URL; // o DatabaseConnection (postulação em processo) lê o mesmo
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const FORM = { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
const RUN = Date.now().toString(36);
const TAG = `regua123-jornada-${RUN}`;
const HOST_EMAIL = `recrutadora.jornada.${RUN}@example.test`;
const BASE = { lat: -54.8019, lng: -68.303 }; // Ushuaia: longe de CABA/Mendoza, onde outras suítes semeiam ATs que entrariam na contagem do raio (SUP-6)
const KM_POR_GRAU = 111.195;
const MIN = 60_000;
const HOUR = 3_600_000;
const SLACK = 30_000; // relógio do host × relógio do container
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const enc = (s: string) => Buffer.from(s, 'utf8').toString('base64'); // KMS em passthrough no stack

/** DF-10: a janela 8–21 h é do fuso da VAGA. Escolhe um fuso em que agora cai no meio dela, qualquer que seja a hora da máquina. */
function zoneInsideWindow(): string {
  const zones = ['America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date()));
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

type StepRow = { id: string; step_code: string; medium: string; variant: string; due_at: Date; status: string; skip_reason: string | null; outbox_id: string | null; email_message_id: string | null; offered_slots: Date[] | null };

describe('régua · jornada feliz ponta a ponta (spec 123 T067, CA-3) @integration', () => {
  const api = createApiClient();
  const tz = zoneInsideWindow();
  let pool: Pool;
  let server: Server;
  let baseUrl: string;
  let workerId: string;
  let phone: string;
  let jobId: string;
  let patientId: string;
  let hostUid: string;
  let sessionId: string;
  let minute = 0;
  const journey: string[] = []; // os 14 passos, na ordem em que o teste os provou
  const meet = new FakeMeetConference();
  const r02 = { id: '' };
  let r03Id = '';
  let r04Id = '';
  let startsAt: Date;
  let pickBracket: [Date, Date];

  // ---------- consultas ----------
  const instance = async (regua: string) =>
    (await pool.query<{ id: string; started_at: Date; ended_at: Date | null; end_reason: string | null; job_posting_id: string | null }>(
      `SELECT id, started_at, ended_at, end_reason, job_posting_id FROM regua_instances WHERE worker_id = $1 AND regua = $2 ORDER BY started_at DESC`, [workerId, regua],
    )).rows;
  const steps = async (instanceId: string, code?: string): Promise<StepRow[]> =>
    (await pool.query<StepRow>(
      `SELECT id, step_code, medium, variant, due_at, status, skip_reason, outbox_id, email_message_id, offered_slots
         FROM regua_steps WHERE instance_id = $1 AND ($2::text IS NULL OR step_code = $2) ORDER BY step_code, medium`, [instanceId, code ?? null],
    )).rows;
  const step = async (instanceId: string, code: string, medium: string): Promise<StepRow> => {
    const [s] = (await steps(instanceId, code)).filter((x) => x.medium === medium);
    if (!s) throw new Error(`passo ${code}/${medium} não existe na instância`);
    return s;
  };
  const outbox = async (slugRe: RegExp) =>
    (await pool.query<{ id: string; template_slug: string; status: string; variables: Record<string, string>; twilio_sid: string | null }>(
      `SELECT id, template_slug, status, variables, twilio_sid FROM messaging_outbox WHERE worker_id = $1 ORDER BY created_at`, [workerId],
    )).rows.filter((r) => slugRe.test(r.template_slug));

  // ---------- gatilhos pela borda ----------
  const processEvent = async (event: string, payload: Record<string, unknown>) => {
    const { rows } = await pool.query<{ id: string }>(`INSERT INTO domain_events (event, payload) VALUES ($1, $2::jsonb) RETURNING id`, [event, JSON.stringify(payload)]);
    const res = await api.post('/api/internal/events/process', { message: { data: b64({ eventId: rows[0].id }) } }, SECRET);
    expect([200, 204]).toContain(res.status);
  };
  const deliverPrescreening = async (type: 'COMPLETED' | 'ANALYZED', verdict: string | null = null) => {
    const e = {
      eventId: randomUUID(), type, sessionId, workerId, jobPostingId: jobId, verdict, score: type === 'ANALYZED' ? 7.5 : null, source: 'engine',
      occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString(),
    };
    const res = await api.post('/api/internal/prescreening/events', { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, SECRET);
    expect(res.status).toBe(200);
  };
  const inbound = (fields: Record<string, string>) => api.post('/api/webhooks/twilio/inbound', new URLSearchParams(fields).toString(), FORM);
  const rawFire = (stepId: string) => api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET);
  /** "O tempo chegou": puxa o `due_at` GRAVADO para o passado (nunca sleep) e dispara a rota que a Cloud Task chamaria. */
  const advanceAndFire = async (stepId: string) => {
    await pool.query(`UPDATE regua_steps SET due_at = LEAST(due_at, now() - interval '1 second') WHERE id = $1 AND status = 'SCHEDULED'`, [stepId]);
    expect((await rawFire(stepId)).status).toBe(204);
  };
  /** Dispara o passo nos dois meios e prova o efeito: WhatsApp = 1 linha no outbox (pending, nunca enviada); e-mail = id do sink. */
  async function fireBoth(instanceId: string, code: string, slugRe: RegExp, media: Array<'WHATSAPP' | 'EMAIL'> = ['WHATSAPP', 'EMAIL']): Promise<void> {
    for (const medium of media) await advanceAndFire((await step(instanceId, code, medium)).id);
    for (const medium of media) {
      const s = await step(instanceId, code, medium);
      expect({ code, medium, status: s.status, skip: s.skip_reason }).toEqual({ code, medium, status: 'QUEUED', skip: null });
      if (medium === 'EMAIL') expect(s.email_message_id).toMatch(/^test-sink-/);
      else {
        const [row] = (await pool.query<{ template_slug: string; status: string }>(`SELECT template_slug, status FROM messaging_outbox WHERE id = $1`, [s.outbox_id])).rows;
        expect(row.template_slug).toMatch(slugRe);
        expect(row.status).toBe('pending'); // nada saiu: o OutboxProcessor não roda na stack
      }
    }
  }
  const near = (actual: Date, expected: Date, tolMs = 2000) => expect(Math.abs(+actual - +expected)).toBeLessThanOrEqual(tolMs);
  const dueOf = (rows: StepRow[], code: string, medium: string): Date => {
    const r = rows.find((x) => x.step_code === code && x.medium === medium);
    if (!r) throw new Error(`sem ${code}/${medium}`);
    return r.due_at;
  };

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    // SUP-34: este teste faz DELETE por tag; só roda contra o banco da stack.
    const { rows: [db] } = await pool.query<{ d: string }>('SELECT current_database() AS d');
    if (db.d !== 'enlite_e2e') throw new Error(`banco inesperado: ${db.d} (esperado enlite_e2e)`);

    const host = await insertInterviewHost(pool, { email: HOST_EMAIL, displayName: 'Recrutadora QA' });
    hostUid = host.uid as string;
    await pool.query(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ($1, $2, 'linked')`, [HOST_EMAIL, hostUid]);

    const caseNumber = 99123700 + Math.floor(Math.random() * 99);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status, case_number, service_type, service_start_date)
       VALUES ($1, 'Ficticia', 'Sobrenomeunico QA', 'AR', 'ACTIVE', $2, ARRAY['AT'], DATE '2027-02-01') RETURNING id`, [TAG, caseNumber],
    )).rows[0].id;
    const addressId = (await pool.query(
      `INSERT INTO patient_addresses (patient_id, country, city, neighborhood, address_formatted, lat, lng) VALUES ($1, 'AR', 'Ushuaia', 'Zona QA', 'Calle Falsa 123 QA', $2, $3) RETURNING id`,
      [patientId, BASE.lat, BASE.lng],
    )).rows[0].id;
    const { rows: [vn] } = await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn");
    jobId = (await pool.query(
      `INSERT INTO job_postings (vacancy_number, case_number, title, description, status, patient_id, patient_address_id, country, is_draft, is_test, social_short_links, timezone, assignee_uid, schedule)
       VALUES ($1, $2, $3, '', 'SEARCHING', $4, $5, 'AR', false, false, '{"site": "https://enl.example.test/x"}'::jsonb, $6, $7, $8::jsonb) RETURNING id`,
      [parseInt(vn.vn, 10), caseNumber, `${TAG} vaga`, patientId, addressId, tz, hostUid,
        JSON.stringify([{ dayOfWeek: 1, startTime: '08:00', endTime: '14:00' }, { dayOfWeek: 3, startTime: '08:00', endTime: '14:00' }])],
    )).rows[0].id;
    await pool.query(`INSERT INTO prescreening_questionnaire_load (job_posting_id) VALUES ($1)`, [jobId]); // sem recibo a vaga não é postulável

    sessionId = randomUUID();
    phone = `+54911${String(Date.now()).slice(-8)}`;
    workerId = (await pool.query(
      `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at, first_name_encrypted, last_name_encrypted)
       VALUES ($1, $2, $3, 'AR', $4, 'REGISTERED', 'AT', false, now(), $5, $6) RETURNING id`,
      [`uid-${TAG}`, `at.${TAG}@example.test`, phone, tz, enc('Ficticia'), enc('Teste')],
    )).rows[0].id;
    await pool.query(
      `INSERT INTO worker_service_areas (worker_id, latitude, longitude, radius_km, work_zone, address_line) VALUES ($1, $2, $3, 30, 'Zona QA', 'Calle Falsa 123 QA')`,
      [workerId, BASE.lat + 3 / KM_POR_GRAU, BASE.lng],
    );

    // A postulação pelo portal (o código real, em processo; mesma transação da candidatura) — como regua-postulacao.e2e.test.ts.
    const { WorkerApplicationsController } = await import('@modules/matching');
    const app = express();
    app.use(express.json());
    const apply = new WorkerApplicationsController();
    app.post('/__track', (req, res) => {
      (req as unknown as { user: { uid: string } }).user = { uid: `uid-${TAG}` };
      void apply.trackChannel(req, res);
    });
    await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120000);

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (workerId) {
      await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = $1`, [workerId]);
      await pool.query(`DELETE FROM regua_instances WHERE worker_id = $1`, [workerId]); // passos e sinais caem em CASCADE
      await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = $1 OR payload->>'jobPostingId' = $2`, [workerId, jobId]);
      await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = $1`, [sessionId]).catch(() => undefined);
      await pool.query(`DELETE FROM encuadres WHERE worker_id = $1`, [workerId]);
      await pool.query(`DELETE FROM worker_job_application_stage_history WHERE application_id IN (SELECT id FROM worker_job_applications WHERE worker_id = $1)`, [workerId]).catch(() => undefined);
      await pool.query(`DELETE FROM wja_contact_notes WHERE job_posting_id = $1`, [jobId]).catch(() => undefined);
      await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = $1`, [workerId]);
    }
    if (jobId) await pool.query(`DELETE FROM job_postings WHERE id = $1`, [jobId]); // eventos do encuadre e participações caem em CASCADE
    if (workerId) {
      await cleanWorkerProfile(pool, [workerId]);
      await pool.query(`DELETE FROM worker_service_areas WHERE worker_id = $1`, [workerId]);
      await pool.query(`DELETE FROM workers WHERE id = $1`, [workerId]);
    }
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = $1`, [patientId]);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id = $1`, [TAG]);
    await pool.query(`DELETE FROM tactiq_links WHERE lower(host_email) = lower($1)`, [HOST_EMAIL]);
    await deleteInterviewHosts(pool, [HOST_EMAIL]);
    await pool.end();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().getPool().end().catch(() => undefined);
  });

  // ---------- 1-2: vaga criada → C0 ----------
  it('1-2 · vaga criada → R01 abre com C0/C-L1/C-L2/C-E nos 2 meios (due_at = ReguaClock) e o C0 sai (E001)', async () => {
    await processEvent('vacancy.created', { jobPostingId: jobId });
    const [r01] = await instance('R01_INVITE');
    expect(r01).toBeDefined();
    expect(r01.ended_at).toBeNull();
    const rows = await steps(r01.id);
    expect(rows.map((s) => `${s.step_code}/${s.medium}/${s.status}`)).toEqual([
      'C0/EMAIL/SCHEDULED', 'C0/WHATSAPP/SCHEDULED', 'C_E/EMAIL/SCHEDULED', 'C_E/WHATSAPP/SCHEDULED',
      'C_L1/EMAIL/SCHEDULED', 'C_L1/WHATSAPP/SCHEDULED', 'C_L2/EMAIL/SCHEDULED', 'C_L2/WHATSAPP/SCHEDULED',
    ]);
    const c0 = nextSendableAt(r01.started_at, tz);
    for (const m of ['WHATSAPP', 'EMAIL']) {
      near(dueOf(rows, 'C0', m), c0);
      near(dueOf(rows, 'C_L1', m), nextSendableAt(new Date(+c0 + 30 * MIN), tz)); // C-L1 +30 min
      near(dueOf(rows, 'C_L2', m), nextSendableAt(new Date(+c0 + 120 * MIN), tz)); // C-L2 +2 h
      near(dueOf(rows, 'C_E', m), businessDeadline(c0, 240, tz)); // C-E 4 h só dentro da janela
    }
    expect(await outbox(/^ar_vacancy_match_/)).toHaveLength(0); // DF-6: o envio antigo saiu
    await fireBoth(r01.id, 'C0', /^regua_c0(_[ab])?_es_ar$/);
    journey.push('vaga criada', 'C0');
  });

  // ---------- 3: APPLY ----------
  it('3 · botão APPLY do C0 (pelo SID do outbox) → 200 e o link da vaga sai (C_L2_YES); a R01 segue aberta até a postulação (E012)', async () => {
    const [r01] = await instance('R01_INVITE');
    const c0 = await step(r01.id, 'C0', 'WHATSAPP');
    const sid = `SM${TAG}c0`.slice(0, 34);
    await pool.query(`UPDATE messaging_outbox SET twilio_sid = $2 WHERE id = $1`, [c0.outbox_id, sid]); // o ack da Twilio, que a stack não faz
    const res = await inbound({ From: `whatsapp:${phone}`, ButtonPayload: 'REGUA_APPLY', OriginalRepliedMessageSid: sid });
    expect(res.status).toBe(200);
    const yes = await step(r01.id, 'C_L2_YES', 'WHATSAPP');
    expect(yes.status).toBe('SCHEDULED');
    near(yes.due_at, nextSendableAt(new Date(), tz), 30_000);
    await advanceAndFire(yes.id);
    const sent = await outbox(/^regua_c_l2_yes_es_ar$/);
    expect(sent).toHaveLength(1);
    expect(sent[0].variables.link_vaga).toBe(`https://app.enlite.health/vacantes/${jobId}`);
    expect((await instance('R01_INVITE'))[0].ended_at).toBeNull();
    journey.push('APPLY');
  });

  // ---------- 4-5: postulação (cadastro incompleto) → R02 → T1 ----------
  it('4-5 · postulou pelo portal com cadastro incompleto → R01 fecha, R02 abre (T1/T1b/T2 e T3-timer, due_at = máquina) (E035)', async () => {
    const res = await fetch(`${baseUrl}/__track`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobPostingId: jobId, channel: 'site' }) });
    expect(res.status).toBe(200);
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM domain_events WHERE event = 'application.created' AND payload->>'workerId' = $1 AND payload->>'vacancyId' = $2 ORDER BY created_at DESC LIMIT 1`, [workerId, jobId],
    );
    expect(rows).toHaveLength(1);
    const delivered = await api.post('/api/internal/events/process', { message: { data: b64({ eventId: rows[0].id }) } }, SECRET);
    expect([200, 204]).toContain(delivered.status);

    const [r01] = await instance('R01_INVITE');
    expect(r01.end_reason).toBe('STOPPED_BY_EVENT');
    const left = (await steps(r01.id)).filter((s) => ['C_L1', 'C_L2', 'C_E'].includes(s.step_code));
    expect(left.map((s) => s.status)).toEqual(Array(6).fill('CANCELLED')); // nada da R01 sai depois da postulação
    expect(await instance('R03_PRESCREENING')).toHaveLength(0);

    const [r] = await instance('R02_PENDING_PROFILE');
    expect(r).toBeDefined();
    expect(r.job_posting_id).toBeNull(); // uma por AT (SUP: a lista de vagas é derivada)
    r02.id = r.id;
    const s = await steps(r.id);
    const t1 = nextSendableAt(r.started_at, tz);
    for (const m of ['WHATSAPP', 'EMAIL']) {
      near(dueOf(s, 'T1', m), t1);
      near(dueOf(s, 'T1B', m), nextSendableAt(new Date(+t1 + 30 * MIN), tz)); // T1b +30 min
      near(dueOf(s, 'T2', m), nextSendableAt(new Date(+t1 + 4 * HOUR), tz)); // T2 +4 h
    }
    const t3 = s.find((x) => x.step_code === 'T3')!;
    expect(t3.medium).toBe('TIMER'); // SUP-22: T3 não manda mensagem, só abre o sinal "Ligar"
    near(t3.due_at, new Date(+t1 + 24 * HOUR));
    journey.push('T1'); // o T1 nasce agendado no instante certo; o ENVIO dele é a lacuna 5b
  });

  // Comportamento DESEJADO (RF-5: T1 imediato, variante 1 vaga). Hoje FALHA: a R02 é uma instância por AT (`job_posting_id` NULL) e o
  // composer lê `{codigo_vaga}` da vaga da instância → vazio → SKIPPED/NO_TEMPLATE nos 2 meios (medido; ver "Achados" do relatório da T067).
  it.failing('5b · [LACUNA] o T1 (variante de 1 vaga) sai nos 2 meios: WhatsApp no outbox e e-mail no sink', async () => {
    await fireBoth(r02.id, 'T1', /^regua_t1_es_ar$/);
  });

  // ---------- 6: cadastro completo ----------
  it('6 · cadastro completo — a lacuna: worker.registration_completed ainda não leva da R02 para a R03', async () => {
    await completeWorkerProfile(pool, workerId, 'validated'); // o cadastro passa a completo (o dono da completude diz que não falta nada)
    journey.push('cadastro completo');
  });

  // Documenta o comportamento DESEJADO (DF-17 / RF-5 / E049). Hoje FALHA porque nenhum handler da régua consome o evento; ver cabeçalho.
  it.failing('6b · [LACUNA] worker.registration_completed fecha a R02 (STOPPED_BY_EVENT) e abre a R03 da vaga com o P0', async () => {
    await processEvent('worker.registration_completed', { workerId });
    expect((await instance('R02_PENDING_PROFILE'))[0].end_reason).toBe('STOPPED_BY_EVENT');
    expect(await instance('R03_PRESCREENING')).toHaveLength(1);
  });

  // ---------- 7: P0 ----------
  it('7 · R03 abre (novo application.created da mesma candidatura, já com o cadastro completo) com P0/P-L1/P-L2/P-L3/P-L4/P-E e os 2 timers de sinal (due_at = máquina) e o P0 sai (E054)', async () => {
    const { rows: [orig] } = await pool.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM domain_events WHERE event = 'application.created' AND payload->>'workerId' = $1 AND payload->>'vacancyId' = $2 ORDER BY created_at DESC LIMIT 1`, [workerId, jobId],
    );
    await processEvent('application.created', orig.payload); // a MESMA postulação, reenviada: o handler decide pela completude de AGORA

    const [r] = await instance('R03_PRESCREENING');
    expect(r).toBeDefined();
    expect(r.job_posting_id).toBe(jobId);
    r03Id = r.id;
    const s = await steps(r.id);
    const at = (min: number) => nextSendableAt(new Date(+r.started_at + min * MIN), tz);
    for (const m of ['WHATSAPP', 'EMAIL']) {
      near(dueOf(s, 'P0', m), at(0));
      near(dueOf(s, 'P_L1', m), at(30)); // P-L1 +30 min (DF-1)
      near(dueOf(s, 'P_L2', m), at(180)); // P-L2 +3 h
      near(dueOf(s, 'P_L3', m), at(1440)); // P-L3 +24 h
      near(dueOf(s, 'P_L4', m), at(4320)); // P-L4 +72 h
      near(dueOf(s, 'P_E', m), at(5760)); // P-E +4 dias
    }
    expect(s.find((x) => x.step_code === 'P_L3' && x.medium === 'WHATSAPP')!.variant).toBe('A'); // falta só o questionário
    const sig24 = s.find((x) => x.step_code === 'P_SIG_24H')!;
    const sig48 = s.find((x) => x.step_code === 'P_SIG_48H')!;
    expect([sig24.medium, sig48.medium]).toEqual(['TIMER', 'TIMER']);
    near(sig24.due_at, new Date(+r.started_at + 24 * HOUR)); // contato do recrutador +24 h
    near(sig48.due_at, new Date(+r.started_at + 48 * HOUR)); // Bloqueados +48 h
    await fireBoth(r.id, 'P0', /^regua_p0_es_ar$/);
    journey.push('P0');
  });

  // ---------- 8-9: COMPLETED → OK + S0 ----------
  it('8-9 · COMPLETED do pré-screening → R03 vira OK (lembretes e sinais cancelados) e a R04 abre com o S0; OK e S0 saem (E071)', async () => {
    await deliverPrescreening('COMPLETED');
    const s3 = await steps(r03Id);
    const cancelled = s3.filter((x) => x.status === 'CANCELLED').map((x) => x.step_code);
    for (const c of ['P_L1', 'P_L2', 'P_L3', 'P_L4', 'P_E', 'P_SIG_24H', 'P_SIG_48H']) expect(cancelled).toContain(c);
    expect(s3.filter((x) => x.step_code === 'OK').map((x) => x.status)).toEqual(['SCHEDULED', 'SCHEDULED']);

    const [r4] = await instance('R04_ENCUADRE');
    expect(r4).toBeDefined();
    r04Id = r4.id;
    const s0 = await steps(r4.id, 'S0');
    expect(s0).toHaveLength(2);
    for (const m of ['WHATSAPP', 'EMAIL']) near(dueOf(s0, 'S0', m), nextSendableAt(r4.started_at, tz));

    await fireBoth(r03Id, 'OK', /^regua_ok_es_ar$/);
    expect((await instance('R03_PRESCREENING'))[0]).toMatchObject({ end_reason: 'SEQUENCE_FINISHED' });
    await fireBoth(r04Id, 'S0', /^regua_s0_es_ar$/);
    journey.push('COMPLETED', 'OK+S0');
  });

  // ---------- 10-11: QUALIFIED → S2 ----------
  it('10-11 · ANALYZED/QUALIFIED → S2 oferece 3 horários do recrutador (S2R +4 h úteis, S2_END +24 h) e o S2 sai com as 3 opções (E078)', async () => {
    const before = new Date(Date.now() - SLACK);
    await deliverPrescreening('ANALYZED', 'QUALIFIED');
    const after = new Date(Date.now() + SLACK);
    const s2 = await steps(r04Id, 'S2');
    expect(s2.map((x) => x.medium)).toEqual(['EMAIL', 'WHATSAPP']);
    const wa = s2.find((x) => x.medium === 'WHATSAPP')!;
    expect(wa.offered_slots).toHaveLength(3);
    expect(+nextSendableAt(before, tz)).toBeLessThanOrEqual(+wa.due_at);
    expect(+wa.due_at).toBeLessThanOrEqual(+nextSendableAt(after, tz));
    const all = await steps(r04Id);
    for (const m of ['WHATSAPP', 'EMAIL']) near(dueOf(all, 'S2R', m), businessDeadline(dueOf(s2, 'S2', m), 240, tz)); // S2r +4 h úteis (SUP-2)
    near(dueOf(all, 'S2_END', 'TIMER'), new Date(+wa.due_at + 24 * HOUR)); // sem escolha em 24 h → fim
    await fireBoth(r04Id, 'S2', /^regua_s2_es_ar$/);
    const [row] = await outbox(/^regua_s2_es_ar$/);
    expect(Object.keys(row.variables)).toEqual(expect.arrayContaining(['hora_1', 'hora_2', 'hora_3']));
    journey.push('QUALIFIED', 'S2');
  });

  // ---------- 12-13: SLOT_2 → S3 + lembretes S4 ----------
  it('12-13 · botão SLOT_2 do S2 → evento do encuadre no horário 2 com Meet; S2R/S2_END cancelados; S3 sai; S4 15 min agendado EXATO em -15 min (E083)', async () => {
    const s2 = await step(r04Id, 'S2', 'WHATSAPP');
    const sid = `SM${TAG}s2`.slice(0, 34);
    await pool.query(`UPDATE messaging_outbox SET twilio_sid = $2 WHERE id = $1`, [s2.outbox_id, sid]);
    startsAt = (s2.offered_slots as Date[])[1];
    const t0 = new Date(Date.now() - SLACK);
    const res = await inbound({ From: `whatsapp:${phone}`, ButtonPayload: 'REGUA_SLOT_2', OriginalRepliedMessageSid: sid });
    expect(res.status).toBe(200);
    pickBracket = [t0, new Date(Date.now() + SLACK)];

    const ev = (await pool.query<{ id: string; starts_at: Date; ends_at: Date; meet_link: string | null }>(
      `SELECT id, starts_at, ends_at, meet_link FROM enquadre_events WHERE job_posting_id = $1`, [jobId])).rows;
    expect(ev).toHaveLength(1);
    expect(+ev[0].starts_at).toBe(+startsAt);
    expect(+ev[0].ends_at - +ev[0].starts_at).toBe(HOUR);
    expect(ev[0].meet_link).toMatch(/^https:\/\/meet\.google\.com\/fak-e049-/);

    const all = await steps(r04Id);
    expect(all.filter((x) => ['S2R', 'S2_END'].includes(x.step_code)).map((x) => x.status)).toEqual(['CANCELLED', 'CANCELLED', 'CANCELLED']);
    const s3 = all.filter((x) => x.step_code === 'S3');
    expect(s3.map((x) => x.medium)).toEqual(['EMAIL', 'WHATSAPP']);
    expect(+nextSendableAt(pickBracket[0], tz)).toBeLessThanOrEqual(+s3[0].due_at);
    expect(+s3[0].due_at).toBeLessThanOrEqual(+nextSendableAt(pickBracket[1], tz));
    for (const m of ['WHATSAPP', 'EMAIL']) {
      expect(+dueOf(all, 'S4_15M', m)).toBe(+startsAt - 15 * MIN); // S4 15 min: horário do encuadre, sem janela 8–21 h (SUP-30)
      const day = all.find((x) => x.step_code === 'S4_24H' && x.medium === m);
      if (+startsAt - 24 * HOUR > +pickBracket[1]) expect(+day!.due_at).toBe(+startsAt - 24 * HOUR); // 24 h só se marcado com > 24 h
      if (+startsAt - 24 * HOUR <= +pickBracket[0]) expect(day).toBeUndefined();
    }
    await fireBoth(r04Id, 'S3', /^regua_s3_es_ar$/);
    journey.push('SLOT_2', 'S3');
  });

  // ---------- 14: S4 15 min ----------
  it('14 · o S4 15 min chega (due_at puxado para o passado) e sai nos 2 meios (E090)', async () => {
    await fireBoth(r04Id, 'S4_15M', /^regua_s4_15m_es_ar$/);
    journey.push('S4 15 min');
  });

  // ---------- ATTENDED ----------
  it('ATTENDED · o job de presença mede o Meet (present) e a R04 termina com SEQUENCE_FINISHED, sem S4b (E092)', async () => {
    const [ev] = (await pool.query<{ id: string }>(`SELECT id FROM enquadre_events WHERE job_posting_id = $1`, [jobId])).rows;
    // o encuadre aconteceu: horário no passado, a conferência terminou e o espaço do Meet existe (o que o job de fim de call grava)
    await pool.query(
      `UPDATE enquadre_events SET starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours', conference_ended_at = now() - interval '2 hours', meet_space_name = 'spaces/jjj-jjjj-jjj' WHERE id = $1`,
      [ev.id],
    );
    const rec = `conferenceRecords/${TAG}`;
    meet.setRecords('jjj-jjjj-jjj', [{ name: rec, startTime: new Date(Date.now() - 3 * HOUR), endTime: new Date(Date.now() - 2 * HOUR) }]);
    meet.setParticipants(rec, [{ kind: 'signedin', displayName: 'Ficticia Teste', identityKey: `users/${randomUUID()}` }]);
    const reguaRepo = new PgReguaRepository(pool);
    const handle = new HandleReguaEventUseCase({
      repo: reguaRepo, scheduler: { schedule: async () => undefined, cancel: async () => undefined },
      clock: { now: () => new Date() }, facts: new PgReguaFactsReader(pool),
    });
    const summary = await new EnquadrePresenceService({
      db: pool, meet, log: capturingLogger().log, regua: createReguaPresenceHandler({ handle, freeSlots: async () => [] }),
    }).runOnce();
    expect(summary.measured).toBeGreaterThanOrEqual(1);
    const { rows: [p] } = await pool.query<{ attendance: string | null }>(`SELECT attendance FROM enquadre_event_participants WHERE event_id = $1 AND worker_id = $2`, [ev.id, workerId]);
    expect(p.attendance).toBe('present');
    expect((await instance('R04_ENCUADRE'))[0]).toMatchObject({ end_reason: 'SEQUENCE_FINISHED' });
    expect((await steps(r04Id)).map((x) => x.step_code)).not.toContain('S4B');
    journey.push('ATTENDED');
  });

  // ---------- a lista dos 14 passos e o efeito colateral ----------
  it('lista os 14 passos na ordem e prova 0 envio real (nenhuma linha do outbox saiu; nenhum e-mail fora do sink)', async () => {
    expect(journey).toEqual([
      'vaga criada', 'C0', 'APPLY', 'T1', 'cadastro completo', 'P0', 'COMPLETED', 'OK+S0', 'QUALIFIED', 'S2', 'SLOT_2', 'S3', 'S4 15 min', 'ATTENDED',
    ]);
    expect(journey).toHaveLength(14);
    const rows = await outbox(/^regua_/);
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(rows.every((r) => r.status === 'pending')).toBe(true); // 0 `sent`
    const mails = (await pool.query<{ email_message_id: string | null }>(
      `SELECT s.email_message_id FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id WHERE i.worker_id = $1 AND s.medium = 'EMAIL' AND s.status = 'QUEUED'`, [workerId])).rows;
    expect(mails.length).toBeGreaterThanOrEqual(5);
    expect(mails.every((m) => /^test-sink-/.test(m.email_message_id ?? ''))).toBe(true);
  });
});
