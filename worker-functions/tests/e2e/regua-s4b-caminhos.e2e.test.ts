/**
 * regua-s4b-caminhos.e2e.test.ts @integration — spec 123 R04 (S4b), PR #1083: TODOS os caminhos que tocam a participação no encuadre
 * quando o job de presença grava `attendance='absent'` e a régua reage. Banco REAL + API REAL (stack `regua123`, SUP-33/SUP-34).
 *
 * O que o fix promete: o job de presença NÃO mexe na participação (absent fica gravado e a participação segue aberta, com o recrutador).
 * Só quando o AT ESCOLHE um novo horário no S4b (resposta 1/2/3 no WhatsApp ou link `agendar` do e-mail, o mesmo `pick()`) a participação
 * faltada (`attendance='absent'`, mesmo AT, mesma vaga) é liberada — `closed` + `returned` — na MESMA transação da nova reserva. A reserva
 * falhou → a liberação volta junto (nada pela metade). Participação aberta que não é `absent` nunca é liberada. O AT nunca escolheu → nada
 * muda: o recrutador encerra o evento como hoje, com a anotação automática (regra das atas).
 * Cenários (id da matriz do relatório): a1/a2/a3 · a-email · a-email-erro · n · c · d · e · f · g · h · i · j-tomado · j-passado · k+o · l · m · m2 · p · q.
 * Onde o código diverge da regra, o teste DOCUMENTA o comportamento atual (comentário "ACHADO") — não conserta produto.
 *
 * Gatilhos pela borda: webhook Twilio (`/api/webhooks/twilio/inbound`), link do e-mail (`/regua/acao`), pré-screening (`/api/internal/prescreening/events`), rota `fire`
 * (Cloud Task), e as rotas do recrutador (`/api/admin/vacancies/:id/enquadre-events/...`: criar, convocar, mover, encerrar, disponíveis).
 * A presença roda o MESMO `EnquadrePresenceService.runOnce` do job, EM PROCESSO, com o dublê do Meet (a API da stack não tem Meet real).
 *
 * Side-effects: ZERO mensagem real. WhatsApp = linha em `messaging_outbox` (OutboxProcessor não roda; a stack não tem credencial Twilio);
 * e-mail = sink (NODE_ENV=test); Calendar/Meet = dublês (`ADMISSION_EXTERNALS=fake`). Massa sintética (@example.test, " QA").
 * Rodar: API_URL=http://localhost:8089 DATABASE_URL='postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e'
 *        npx jest --config jest.config.e2e.js tests/e2e/regua-s4b-caminhos.e2e.test.ts --runInBand
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { DateTime } from 'luxon';
import { createApiClient, getMockToken, waitForBackend } from './helpers';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';
import { insertInterviewHost, deleteInterviewHosts } from './helpers/interviewHostFixture';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { HandleReguaEventUseCase } from '../../src/modules/regua/application/HandleReguaEventUseCase';
import { createReguaPresenceHandler } from '../../src/shared/events/handlers/ReguaPresenceHandler';
import { HmacActionTokens } from '../../src/modules/regua/infrastructure/HmacActionTokens';
import { EnquadrePresenceService } from '../../src/modules/matching/application/EnquadrePresenceService';
import { FakeMeetConference } from '../../src/modules/matching/infrastructure/doubles/FakeMeetConference';
import { capturingLogger } from '../../src/modules/matching/infrastructure/doubles/admissionTestKit';

const RAW_DATABASE_URL = process.env.DATABASE_URL;
if (!RAW_DATABASE_URL) throw new Error('DATABASE_URL obrigatório: postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e (SUP-34)');
function nodePgUrl(raw: string): string {
  const u = new URL(raw);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === u.hostname) return raw;
  return `${u.protocol}//${u.username}:${u.password}@${u.pathname}?host=${encodeURIComponent(host)}&port=${u.port}`;
}
const DATABASE_URL = nodePgUrl(RAW_DATABASE_URL);
process.env.DATABASE_URL = DATABASE_URL;
const SECRET = { headers: { 'X-Internal-Secret': process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only' } };
const FORM = { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
const RUN = Date.now().toString(36);
const TAG = `regua123-s4b-${RUN}`;
const HOST_EMAIL = `recrutadora.s4b.${RUN}@example.test`;
const HOUR = 3_600_000;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const enc = (s: string) => Buffer.from(s, 'utf8').toString('base64'); // KMS em passthrough no stack

function zoneInsideWindow(): string {
  const zones = ['America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date())) % 24;
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

type StepRow = { id: string; step_code: string; medium: string; due_at: Date; status: string; outbox_id: string | null; offered_slots: Date[] | null };
type Part = { id: string; event_id: string; attendance: string | null; release_kind: string | null; outcome: string | null; released_at: Date | null };
type W = { workerId: string; phone: string; seq: number };
type Case = W & { jobId: string; sessionId: string };
const HMAC_SECRET = process.env.REGUA_LINK_HMAC_SECRET || 'test-only-regua-e2e'; // o mesmo do stack (docker-compose.test.yml)

describe('régua 04 · S4b: todos os caminhos da participação faltada (PR #1083) @integration', () => {
  const api = createApiClient();
  const tz = zoneInsideWindow();
  const meet = new FakeMeetConference();
  let pool: Pool;
  let patientId: string;
  let addressId: string;
  let hostUid: string;
  let hostId: string;
  let auth: { headers: { Authorization: string } };
  let grants: typeof import('./helpers/countryGrant');
  let seq = 0;
  let minute = 0;
  const workers: string[] = [];
  const jobs: string[] = [];

  // ---------- consultas ----------
  const r04 = async (c: W) => (await pool.query<{ id: string; ended_at: Date | null; end_reason: string | null }>(
    `SELECT id, ended_at, end_reason FROM regua_instances WHERE worker_id = $1 AND regua = 'R04_ENCUADRE'`, [c.workerId])).rows[0];
  const stepRows = async (c: W, code?: string): Promise<StepRow[]> => (await pool.query<StepRow>(
    `SELECT id, step_code, medium, due_at, status, outbox_id, offered_slots FROM regua_steps WHERE instance_id = $1 AND ($2::text IS NULL OR step_code = $2)
      ORDER BY step_code, medium`, [(await r04(c)).id, code ?? null])).rows;
  const step = async (c: W, code: string, medium: string) => {
    const s = (await stepRows(c, code)).find((x) => x.medium === medium);
    if (!s) throw new Error(`passo ${code}/${medium} não existe`);
    return s;
  };
  const codes = async (c: W) => [...new Set((await stepRows(c)).map((s) => s.step_code))].sort();
  const events = async (jobId: string) => (await pool.query<{ id: string; starts_at: Date; status: string }>(
    `SELECT id, starts_at, status FROM enquadre_events WHERE job_posting_id = $1 ORDER BY created_at`, [jobId])).rows;
  const parts = async (workerId: string, jobId: string): Promise<Part[]> => (await pool.query<Part>(
    `SELECT id, event_id, attendance, release_kind, outcome, released_at FROM enquadre_event_participants WHERE worker_id = $1 AND job_posting_id = $2 ORDER BY created_at`,
    [workerId, jobId])).rows;
  const notes = async (workerId: string, jobId: string) => (await pool.query<{ note_text: string }>(
    `SELECT note_text FROM wja_contact_notes WHERE worker_id = $1 AND job_posting_id = $2 ORDER BY created_at`, [workerId, jobId])).rows.map((r) => r.note_text);
  const stage = async (workerId: string, jobId: string) => (await pool.query<{ s: string }>(
    `SELECT application_funnel_stage AS s FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [workerId, jobId])).rows[0]?.s;

  // ---------- borda ----------
  const base = (jobId: string) => `/api/admin/vacancies/${jobId}/enquadre-events`;
  const deliverPrescreening = async (c: Case, type: 'COMPLETED' | 'ANALYZED', verdict: string | null = null) => {
    const e = { eventId: randomUUID(), type, sessionId: c.sessionId, workerId: c.workerId, jobPostingId: c.jobId, verdict, score: type === 'ANALYZED' ? 7.5 : null,
      source: 'engine', occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString() };
    expect((await api.post('/api/internal/prescreening/events', { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, SECRET)).status).toBe(200);
  };
  const advanceAndFire = async (stepId: string) => {
    await pool.query(`UPDATE regua_steps SET due_at = LEAST(due_at, now() - interval '1 second') WHERE id = $1 AND status = 'SCHEDULED'`, [stepId]);
    expect((await api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET)).status).toBe(204);
  };
  const fire = async (c: W, code: string) => { for (const m of ['WHATSAPP', 'EMAIL']) await advanceAndFire((await step(c, code, m)).id); };
  /** O prestador responde a mensagem do passo (SID falso no outbox, payload pelo webhook). */
  async function reply(c: W, code: string, fields: Record<string, string>): Promise<number> {
    const s = await step(c, code, 'WHATSAPP');
    const sid = `SM${TAG}${code}${c.seq}${minute++}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 34);
    await pool.query(`UPDATE messaging_outbox SET twilio_sid = $2 WHERE id = $1`, [s.outbox_id, sid]);
    return (await api.post('/api/webhooks/twilio/inbound', new URLSearchParams({ From: `whatsapp:${c.phone}`, ...fields, OriginalRepliedMessageSid: sid }).toString(), FORM)).status;
  }
  /** O prestador clica o horário no e-mail do passo (link assinado `agendar`, a mesma rota pública do e-mail real). */
  async function clickEmail(c: W, code: string, slot: 1 | 2 | 3): Promise<number> {
    const t = new HmacActionTokens(HMAC_SECRET).issue((await step(c, code, 'EMAIL')).id, 'agendar', new Date());
    return (await api.post('/regua/acao', new URLSearchParams({ t, slot: String(slot) }).toString(), FORM)).status;
  }

  // ---------- massa ----------
  async function newJob(): Promise<string> {
    const jobId = randomUUID();
    const { rows: [vn] } = await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn");
    await pool.query(
      `INSERT INTO job_postings (id, vacancy_number, case_number, title, description, status, patient_id, patient_address_id, country, is_draft, is_test, social_short_links, timezone, assignee_uid, schedule)
       VALUES ($1, $2, $3, $4, '', 'SEARCHING', $5, $6, 'AR', false, false, '{"site": "https://enl.example.test/x"}'::jsonb, $7, $8, $9::jsonb)`,
      [jobId, parseInt(vn.vn, 10), 99125000 + jobs.length, `${TAG} vaga ${jobs.length}`, patientId, addressId, tz, hostUid,
        JSON.stringify([{ dayOfWeek: 1, startTime: '08:00', endTime: '14:00' }, { dayOfWeek: 3, startTime: '08:00', endTime: '14:00' }])],
    );
    jobs.push(jobId);
    return jobId;
  }
  /** AT apto, com candidatura COMPLETED em cada vaga dada (sem R04: ninguém entregou o pré-screening). Nome ÚNICO por AT. */
  async function newWorker(jobIds: string[]): Promise<W> {
    seq += 1;
    const workerId = randomUUID();
    const phone = `+54911${String(Date.now()).slice(-6)}${String(seq).padStart(2, '0')}`;
    await pool.query(
      `INSERT INTO workers (id, auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at, first_name_encrypted, last_name_encrypted)
       VALUES ($1, $2, $3, $4, 'AR', $5, 'REGISTERED', 'AT', false, now(), $6, $7)`,
      [workerId, `uid-${TAG}-${seq}`, `at.${TAG}.${seq}@example.test`, phone, tz, enc(`Ficticia${seq}`), enc('Teste QA')],
    );
    workers.push(workerId);
    await completeWorkerProfile(pool, workerId, 'validated');
    for (const j of jobIds) await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'COMPLETED', 'talentum')`, [workerId, j]);
    return { workerId, phone, seq };
  }
  /** QUALIFIED: a R04 abre e o S2 nasce com 3 horários do recrutador. */
  async function qualified(jobId?: string): Promise<Case> {
    const j = jobId ?? (await newJob());
    const c: Case = { ...(await newWorker([j])), jobId: j, sessionId: randomUUID() };
    await deliverPrescreening(c, 'COMPLETED');
    await deliverPrescreening(c, 'ANALYZED', 'QUALIFIED');
    return c;
  }
  /** "A call acabou e o Meet não viu ninguém": evento no passado, com espaço e uma conferência sem participantes. */
  async function endedWithoutAnyone(eventId: string): Promise<void> {
    const space = `s4b-${RUN}-${eventId.slice(0, 8)}`;
    await pool.query(
      `UPDATE enquadre_events SET starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours', conference_ended_at = now() - interval '2 hours', meet_space_name = $2 WHERE id = $1`,
      [eventId, `spaces/${space}`],
    );
    const rec = `conferenceRecords/${TAG}-${eventId.slice(0, 8)}`;
    meet.setRecords(space, [{ name: rec, startTime: new Date(Date.now() - 3 * HOUR), endTime: new Date(Date.now() - 2 * HOUR) }]);
    meet.setParticipants(rec, []);
  }
  /** Uma rodada do job de presença com o fio de produção (index.ts). */
  async function presence(fresh: Date[]) {
    const handle = new HandleReguaEventUseCase({
      repo: new PgReguaRepository(pool), scheduler: { schedule: async () => undefined, cancel: async () => undefined },
      clock: { now: () => new Date() }, facts: new PgReguaFactsReader(pool),
    });
    const logs = capturingLogger();
    const regua = createReguaPresenceHandler({ handle, freeSlots: async () => fresh });
    const summary = await new EnquadrePresenceService({ db: pool, meet, log: logs.log, regua }).runOnce();
    return { summary, logs, regua };
  }
  /** a: o AT escolhe o 1 do S2, falta; o job abre o S4b com `fresh` (os outros 2 do S2 + o 1º, que o evento faltado liberou ao ir para o passado). */
  async function noShow(c: Case) {
    await fire(c, 'S2');
    expect(await reply(c, 'S2', { ButtonPayload: 'REGUA_SLOT_1' })).toBe(200);
    const [ev] = await events(c.jobId);
    await endedWithoutAnyone(ev.id);
    const offered = (await step(c, 'S2', 'WHATSAPP')).offered_slots as Date[];
    const fresh = [offered[1], offered[2], offered[0]];
    const run = await presence(fresh);
    return { ev, fresh, ...run };
  }
  const createEvent = async (jobId: string, workerIds: string[], dayOffset: number) => {
    const startsAt = DateTime.now().setZone('America/Argentina/Buenos_Aires').plus({ days: dayOffset }).set({ hour: 11, minute: 0 }).toFormat("yyyy-LL-dd'T'HH:mm");
    const res = await api.post(base(jobId), { hostId, startsAt, durationMinutes: 60, workerIds }, auth);
    if (res.status !== 200 && res.status !== 201) throw new Error(`criar evento: HTTP ${res.status} ${JSON.stringify(res.data)}`);
    return (res.data as { data: { id: string } }).data.id;
  };

  async function wipe(): Promise<void> {
    for (const w of workers.splice(0)) {
      await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = $1`, [w]);
      await pool.query(`DELETE FROM messaging_opt_out WHERE worker_id = $1`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM regua_instances WHERE worker_id = $1`, [w]);
      await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = $1`, [w]);
      await pool.query(`DELETE FROM wja_contact_notes WHERE worker_id = $1`, [w]);
      await pool.query(`DELETE FROM encuadres WHERE worker_id = $1`, [w]);
      await pool.query(`DELETE FROM worker_job_application_stage_history WHERE application_id IN (SELECT id FROM worker_job_applications WHERE worker_id = $1)`, [w]).catch(() => undefined);
      await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = $1`, [w]);
    }
    for (const j of jobs.splice(0)) await pool.query(`DELETE FROM job_postings WHERE id = $1`, [j]); // eventos e participações em CASCADE
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE worker_id IN (SELECT id FROM workers WHERE auth_uid LIKE $1)`, [`uid-${TAG}-%`]).catch(() => undefined);
    const { rows } = await pool.query<{ id: string }>(`SELECT id FROM workers WHERE auth_uid LIKE $1`, [`uid-${TAG}-%`]);
    await cleanWorkerProfile(pool, rows.map((r) => r.id));
    await pool.query(`DELETE FROM workers WHERE auth_uid LIKE $1`, [`uid-${TAG}-%`]);
  }

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    const { rows: [db] } = await pool.query<{ d: string }>('SELECT current_database() AS d');
    if (db.d !== 'enlite_e2e') throw new Error(`banco inesperado: ${db.d} (esperado enlite_e2e)`);
    jest.isolateModules(() => { grants = require('./helpers/countryGrant'); });
    const adminUid = `regua123-s4b-admin-${RUN}`;
    await grants.grantDefaultCountries(adminUid, { force: true });
    auth = { headers: { Authorization: `Bearer ${await getMockToken(api, { uid: adminUid, email: `regua123-s4b-${RUN}@e2e.local`, role: 'admin', countryGrant: false })}` } };
    const host = await insertInterviewHost(pool, { email: HOST_EMAIL, displayName: 'Recrutadora QA' });
    hostUid = host.uid as string;
    hostId = host.id;
    await pool.query(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ($1, $2, 'linked')`, [HOST_EMAIL, hostUid]);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status, case_number, service_type, service_start_date)
       VALUES ($1, 'Ficticia', 'Sobrenomeunico QA', 'AR', 'ACTIVE', $2, ARRAY['AT'], DATE '2027-02-01') RETURNING id`, [TAG, 99125880 + Math.floor(Math.random() * 9)],
    )).rows[0].id;
    addressId = (await pool.query(
      `INSERT INTO patient_addresses (patient_id, country, city, neighborhood, address_formatted, lat, lng) VALUES ($1, 'AR', 'Rio Gallegos', 'Zona QA', 'Calle Falsa 123 QA', -51.623, -69.217) RETURNING id`,
      [patientId],
    )).rows[0].id;
  }, 120000);

  afterEach(wipe);

  afterAll(async () => {
    await grants?.cleanupDefaultCountryGrant();
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = $1`, [patientId]);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id = $1`, [TAG]);
    await pool.query(`DELETE FROM tactiq_links WHERE lower(host_email) = lower($1)`, [HOST_EMAIL]);
    await deleteInterviewHosts(pool, [HOST_EMAIL]);
    await pool.end();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().getPool().end().catch(() => undefined);
  });

  /** A participação faltada como o job a deixa: ausência gravada, ainda ABERTA (com o recrutador). */
  const OPEN_ABSENT = { attendance: 'absent', release_kind: null, outcome: null, released_at: null };
  /** A participação faltada liberada pela escolha do S4b: ausência mantida, `closed` + `returned` (volta a Convocados). */
  const RELEASED_ABSENT = { attendance: 'absent', release_kind: 'closed', outcome: 'returned' };

  // ─── a: o job não fecha nada; a escolha 1/2/3 do S4b libera a faltada e reserva o horário certo, na mesma transação ───
  it.each([1, 2, 3] as const)('a%s absent + S4b: participação aberta até a escolha; "%s" libera a faltada e reserva o horário %s (S3_RE/S4_RE)', async (n) => {
    const c = await qualified();
    const { ev, fresh } = await noShow(c);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining({ event_id: ev.id, ...OPEN_ABSENT })]); // antes da escolha: nada muda
    await fire(c, 'S4B');
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining({ event_id: ev.id, ...OPEN_ABSENT })]);
    expect(await reply(c, 'S4B', { Body: String(n) })).toBe(200);
    const evs = await events(c.jobId);
    expect(evs).toHaveLength(2);
    expect(+evs[1].starts_at).toBe(+fresh[n - 1]);
    const p = await parts(c.workerId, c.jobId);
    expect(p.map((x) => [x.event_id, x.attendance, x.release_kind, x.outcome])).toEqual([[ev.id, 'absent', 'closed', 'returned'], [evs[1].id, null, null, null]]);
    expect((await codes(c)).filter((x) => x.endsWith('_RE'))).toEqual(expect.arrayContaining(['S3_RE', 'S4_15M_RE']));
    expect((await stepRows(c, 'S4B_END')).map((s) => s.status)).toEqual(['CANCELLED']);
    expect((await r04(c)).ended_at).toBeNull();
    expect(await notes(c.workerId, c.jobId)).toEqual([]); // ninguém encerrou o evento: sem anotação
  });

  it('a-email link "agendar" do e-mail do S4b (horário 2): o mesmo pick() libera a faltada e reserva', async () => {
    const c = await qualified();
    const { ev, fresh } = await noShow(c);
    await fire(c, 'S4B');
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining({ event_id: ev.id, ...OPEN_ABSENT })]);
    expect(await clickEmail(c, 'S4B', 2)).toBe(200);
    const evs = await events(c.jobId);
    expect(evs).toHaveLength(2);
    expect(+evs[1].starts_at).toBe(+fresh[1]);
    expect((await parts(c.workerId, c.jobId)).map((x) => [x.event_id, x.attendance, x.release_kind, x.outcome]))
      .toEqual([[ev.id, 'absent', 'closed', 'returned'], [evs[1].id, null, null, null]]);
    expect(await codes(c)).toContain('S3_RE');
  });

  it('a-email-erro link "agendar" com a reserva QUEBRANDO (e-mail do AT inválido): nunca 500; página neutra, nada reservado, a faltada segue aberta e cai no S2_RE (mesma saída do horário tomado)', async () => {
    const c = await qualified();
    await noShow(c);
    await fire(c, 'S4B');
    await pool.query(`UPDATE workers SET email = 'sem-arroba' WHERE id = $1`, [c.workerId]);
    const t = new HmacActionTokens(HMAC_SECRET).issue((await step(c, 'S4B', 'EMAIL')).id, 'agendar', new Date());
    const res = await api.post('/regua/acao', new URLSearchParams({ t, slot: '2' }).toString(), { ...FORM, headers: { ...FORM.headers, 'Accept-Language': 'es-AR' } });
    expect(res.status).toBe(200);
    expect(String(res.data)).toContain('No pudimos completar tu pedido en este momento.');
    expect(String(res.data)).not.toContain('sem-arroba');
    expect(await events(c.jobId)).toHaveLength(1);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    expect(await codes(c)).toContain('S2_RE');
    expect(await codes(c)).not.toContain('S3_RE');
    expect((await r04(c)).ended_at).toBeNull();
  });

  // ─── n: o AT não escolheu; o recrutador encerra o evento como hoje — com a anotação automática ───
  it('n sem escolha no S4b: o recrutador encerra o evento faltado → 200, participação fecha com returned e a anotação automática', async () => {
    const c = await qualified();
    const { ev } = await noShow(c);
    await fire(c, 'S4B');
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    expect((await api.post(`${base(c.jobId)}/${ev.id}/close`, {}, auth)).status).toBe(200);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(RELEASED_ABSENT)]);
    expect(await notes(c.workerId, c.jobId)).toEqual([expect.stringMatching(/^No fue marcado en el encuadre del /)]);
    expect(await stage(c.workerId, c.jobId)).toBe('QUALIFIED');
  });

  // ─── c: o AT reagendou; depois o recrutador encerra o evento faltado (com outro convocado B, sem R04) ───
  it('c recrutador encerra o evento faltado DEPOIS do reagendamento de A: 200; A não é reprocessado nem anotado; B fecha com a anotação', async () => {
    const a = await qualified();
    const b = await newWorker([a.jobId]);
    await fire(a, 'S2');
    expect(await reply(a, 'S2', { ButtonPayload: 'REGUA_SLOT_1' })).toBe(200);
    const [ev] = await events(a.jobId);
    expect((await api.post(`${base(a.jobId)}/${ev.id}/participants`, { workerIds: [b.workerId] }, auth)).status).toBe(200);
    await endedWithoutAnyone(ev.id);
    const offered = (await step(a, 'S2', 'WHATSAPP')).offered_slots as Date[];
    await presence([offered[1], offered[2], offered[0]]);
    expect(await parts(a.workerId, a.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]); // A: o job não fecha
    expect(await parts(b.workerId, a.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]); // B: sem R04, como antes
    await fire(a, 'S4B');
    expect(await reply(a, 'S4B', { Body: '2' })).toBe(200);
    const [pa] = await parts(a.workerId, a.jobId);
    expect(pa).toMatchObject(RELEASED_ABSENT);

    const res = await api.post(`${base(a.jobId)}/${ev.id}/close`, {}, auth);
    expect(res.status).toBe(200);
    const [pa2, paNew] = await parts(a.workerId, a.jobId);
    expect(pa2).toMatchObject(RELEASED_ABSENT);
    expect(+pa2.released_at!).toBe(+pa.released_at!); // A não foi fechado de novo
    expect(paNew).toMatchObject({ attendance: null, release_kind: null }); // a reserva nova de A segue de pé
    expect(await notes(a.workerId, a.jobId)).toEqual([]); // A reagendou: sem anotação
    expect(await parts(b.workerId, a.jobId)).toEqual([expect.objectContaining(RELEASED_ABSENT)]);
    expect(await notes(b.workerId, a.jobId)).toEqual([expect.stringMatching(/^No fue marcado en el encuadre del /)]);
    const detail = (await api.get(`${base(a.jobId)}/${ev.id}`, auth)).data.data;
    expect(detail.participants.map((p: { workerId: string; column: string; outcome: string }) => [p.workerId === a.workerId ? 'A' : 'B', p.column, p.outcome]).sort())
      .toEqual([['A', 'CONVOKED', 'returned'], ['B', 'CONVOKED', 'returned']]); // o histórico do evento faltado ainda lista A (carimbo closed)
  });

  // ─── d: card do faltado no evento ainda aberto ───
  it('d antes da escolha o recrutador move o faltado normalmente (200); depois da escolha o AT está no evento NOVO e a antiga não aceita mover (404)', async () => {
    const c = await qualified();
    const { ev } = await noShow(c);
    const [p] = await parts(c.workerId, c.jobId);
    const mv = await api.put(`${base(c.jobId)}/${ev.id}/participants/${p.id}/move`, { column: 'SELECTED' }, auth);
    expect(mv.status).toBe(200); // antes da escolha: como hoje
    expect(await stage(c.workerId, c.jobId)).toBe('SELECTED');

    const c2 = await qualified();
    const { ev: ev2 } = await noShow(c2);
    await fire(c2, 'S4B');
    expect(await reply(c2, 'S4B', { Body: '1' })).toBe(200);
    const [old, fresh] = await parts(c2.workerId, c2.jobId);
    expect(old).toMatchObject(RELEASED_ABSENT);
    const evs = await events(c2.jobId);
    const detailNew = (await api.get(`${base(c2.jobId)}/${evs[1].id}`, auth)).data.data;
    expect(detailNew.participants).toEqual([expect.objectContaining({ id: fresh.id, column: 'CONVOKED' })]);
    const mvOld = await api.put(`${base(c2.jobId)}/${ev2.id}/participants/${old.id}/move`, { column: 'SELECTED' }, auth);
    expect({ status: mvOld.status, code: mvOld.data?.code }).toEqual({ status: 404, code: 'ENQUADRE_PARTICIPANT_NOT_FOUND' });
  });

  // ─── e: o recrutador decide ANTES do job (move para SELECTED) ───
  it.each(['SELECTED', 'REJECTED'] as const)('e recrutador marcou %s antes do job: absent gravado, SEM S4b e a participação fica com o recrutador', async (column) => {
    const c = await qualified();
    await fire(c, 'S2');
    expect(await reply(c, 'S2', { ButtonPayload: 'REGUA_SLOT_1' })).toBe(200);
    const [ev] = await events(c.jobId);
    const [p] = await parts(c.workerId, c.jobId);
    const mv = await api.put(`${base(c.jobId)}/${ev.id}/participants/${p.id}/move`, { column, ...(column === 'REJECTED' ? { reason: 'DISTANCE' } : {}) }, auth);
    expect(mv.status).toBe(200);
    await endedWithoutAnyone(ev.id);
    await presence([new Date(Date.now() + 30 * HOUR), new Date(Date.now() + 31 * HOUR), new Date(Date.now() + 32 * HOUR)]);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]); // a medida é fato: grava
    expect(await stage(c.workerId, c.jobId)).toBe(column);
    expect(await stepRows(c, 'S4B')).toEqual([]); // regra: o recrutador já decidiu, não é no-show da régua
    expect((await r04(c)).end_reason).toBeNull();
  });

  // ─── f: presença corrigida de absent → present ───
  it('f não há caminho de produto que corrija a presença; corrigida no banco, nada reage (participação aberta, S4b de pé)', async () => {
    const c = await qualified();
    const { ev, fresh } = await noShow(c);
    await pool.query(`UPDATE enquadre_event_participants SET attendance = 'present' WHERE event_id = $1 AND worker_id = $2`, [ev.id, c.workerId]);
    const again = await presence(fresh);
    expect(again.summary.candidates).toBe(0);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining({ attendance: 'present', release_kind: null })]);
    expect((await stepRows(c, 'S4B')).map((s) => s.status)).toEqual(['SCHEDULED', 'SCHEDULED']);
    expect((await r04(c)).ended_at).toBeNull();
  });

  // ─── g: 2º no-show no encuadre reagendado ───
  it('g 2º no-show: R04 encerra (SEQUENCE_FINISHED), a 2ª participação fica aberta com absent (com o recrutador), sem 3º S4b', async () => {
    const c = await qualified();
    const { fresh } = await noShow(c);
    await fire(c, 'S4B');
    expect(await reply(c, 'S4B', { Body: '2' })).toBe(200);
    const evs = await events(c.jobId);
    expect(evs).toHaveLength(2);
    await endedWithoutAnyone(evs[1].id);
    await presence(fresh);
    expect(await r04(c)).toMatchObject({ end_reason: 'SEQUENCE_FINISHED' });
    expect((await parts(c.workerId, c.jobId)).map((p) => [p.attendance, p.release_kind, p.outcome])).toEqual([['absent', 'closed', 'returned'], ['absent', null, null]]);
    expect((await stepRows(c, 'S4B')).length).toBe(2);
    expect(await events(c.jobId)).toHaveLength(2);
  });

  // ─── h: S4b sem resposta → S4B_END ───
  it('h sem resposta ao S4b: S4B_END encerra a R04; a participação segue aberta (com o recrutador), o AT não aparece em "disponíveis"', async () => {
    const c = await qualified();
    await noShow(c);
    await fire(c, 'S4B');
    await advanceAndFire((await step(c, 'S4B_END', 'TIMER')).id);
    expect(await r04(c)).toMatchObject({ end_reason: 'SEQUENCE_FINISHED' });
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    expect(await stage(c.workerId, c.jobId)).toBe('QUALIFIED');
    const avail = await api.get(`${base(c.jobId)}/available-workers`, auth);
    expect(avail.status).toBe(200);
    expect(JSON.stringify(avail.data.data)).not.toContain(c.workerId);
  });

  // ─── i: resposta inválida / opt-out ───
  it('i "5", "4", texto livre ao S4b: nada muda; "baja" grava a baixa e encerra NA HORA todas as réguas abertas do AT, com os passos pendentes cancelados', async () => {
    const c = await qualified();
    await noShow(c);
    await fire(c, 'S4B');
    for (const Body of ['5', '4', 'el martes puedo']) expect(await reply(c, 'S4B', { Body })).toBe(200);
    expect(await events(c.jobId)).toHaveLength(1);
    expect(await codes(c)).not.toContain('S3_RE');
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    expect((await r04(c)).ended_at).toBeNull();
    // outra régua aberta do mesmo AT (R01 de outra vaga, com passo agendado): a baixa vale para todas
    const repo = new PgReguaRepository(pool);
    const r01 = await repo.openInstance({ regua: 'R01_INVITE', workerId: c.workerId, jobPostingId: await newJob(), startedAt: new Date(Date.now() - HOUR) });
    await repo.scheduleSteps(r01!.id, [{ stepCode: 'C_L1', medium: 'WHATSAPP', variant: 'NONE', dueAt: new Date(Date.now() + HOUR) }]);
    expect(await reply(c, 'S4B', { Body: 'baja' })).toBe(200);
    const { rows } = await pool.query(`SELECT 1 FROM messaging_opt_out WHERE worker_id = $1`, [c.workerId]);
    expect(rows).toHaveLength(1);
    expect(await events(c.jobId)).toHaveLength(1);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]); // a participação segue com o recrutador
    const open = await pool.query(`SELECT regua, end_reason FROM regua_instances WHERE worker_id = $1 ORDER BY regua`, [c.workerId]);
    expect(open.rows).toEqual(expect.arrayContaining([{ regua: 'R01_INVITE', end_reason: 'STOPPED_BY_EVENT' }, { regua: 'R04_ENCUADRE', end_reason: 'STOPPED_BY_EVENT' }]));
    expect(open.rows.filter((r) => r.end_reason === null)).toEqual([]);
    const pending = await pool.query(
      `SELECT s.step_code FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id WHERE i.worker_id = $1 AND s.status = 'SCHEDULED'`, [c.workerId]);
    expect(pending.rows).toEqual([]);
    expect((await stepRows(c, 'S4B_END')).map((x) => x.status)).toEqual(['CANCELLED']);
  });

  // ─── j: horário escolhido já tomado / no passado ───
  it('j-tomado horário 2 ocupado por outro evento da recrutadora: nada reservado, nada liberado, S2_RE com 3 novos (DF-15)', async () => {
    const c = await qualified();
    const { fresh } = await noShow(c);
    await fire(c, 'S4B');
    const other = await newJob();
    const wall = DateTime.fromJSDate(fresh[1]).setZone('America/Argentina/Buenos_Aires').toFormat("yyyy-LL-dd'T'HH:mm");
    const taken = await api.post(base(other), { hostId, startsAt: wall, durationMinutes: 60, workerIds: [] }, auth);
    expect(taken.status).toBe(201);
    expect(await reply(c, 'S4B', { Body: '2' })).toBe(200);
    expect(await events(c.jobId)).toHaveLength(1);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    expect(await codes(c)).toContain('S2_RE');
    expect(await codes(c)).not.toContain('S3_RE');
  });

  it('j-passado horário escolhido já no passado: nada reservado, nada liberado, S2_RE com 3 novos', async () => {
    const c = await qualified();
    await fire(c, 'S2');
    expect(await reply(c, 'S2', { ButtonPayload: 'REGUA_SLOT_1' })).toBe(200);
    const [ev] = await events(c.jobId);
    await endedWithoutAnyone(ev.id);
    const past = [new Date(Date.now() - 26 * HOUR), new Date(Date.now() - 25 * HOUR), new Date(Date.now() - 24 * HOUR)];
    await presence(past);
    await fire(c, 'S4B');
    expect(await reply(c, 'S4B', { Body: '1' })).toBe(200);
    expect(await events(c.jobId)).toHaveLength(1);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    expect(await codes(c)).toContain('S2_RE');
  });

  // ─── k + o: a reserva falha DEPOIS da liberação, dentro da transação → tudo volta ───
  it('k o reserva falha no meio da transação (e-mail do AT inválido): 200, nada reservado, a faltada segue ABERTA e cai no S2_RE (o mesmo do link do e-mail); corrigido, a escolha reserva', async () => {
    const c = await qualified();
    await noShow(c);
    await fire(c, 'S4B');
    const { rows: [w] } = await pool.query<{ email: string }>(`SELECT email FROM workers WHERE id = $1`, [c.workerId]);
    await pool.query(`UPDATE workers SET email = 'sem-arroba' WHERE id = $1`, [c.workerId]);
    expect(await reply(c, 'S4B', { Body: '2' })).toBe(200);
    expect(await events(c.jobId)).toHaveLength(1);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]); // a liberação voltou junto
    expect(await codes(c)).toContain('S2_RE'); // a reserva que quebra segue a saída do horário tomado, como no link do e-mail
    expect(await codes(c)).not.toContain('S3_RE');
    expect((await r04(c)).ended_at).toBeNull();

    await pool.query(`UPDATE workers SET email = $2 WHERE id = $1`, [c.workerId, w.email]);
    expect(await reply(c, 'S4B', { Body: '2' })).toBe(200);
    expect(await events(c.jobId)).toHaveLength(2);
    expect((await parts(c.workerId, c.jobId)).map((p) => [p.attendance, p.release_kind, p.outcome])).toEqual([['absent', 'closed', 'returned'], [null, null, null]]);
  });

  // ─── l: AT em dois enquadres de vagas diferentes ───
  it('l AT faltou em 2 vagas: o job não fecha nenhuma; a escolha do S4b libera só a da vaga da R04', async () => {
    const c = await qualified();
    const job2 = await newJob();
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'COMPLETED', 'talentum')`, [c.workerId, job2]);
    const ev2 = await createEvent(job2, [c.workerId], 1);
    await endedWithoutAnyone(ev2);
    await noShow(c);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    expect(await parts(c.workerId, job2)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    await fire(c, 'S4B');
    expect(await reply(c, 'S4B', { Body: '1' })).toBe(200);
    expect((await parts(c.workerId, c.jobId))[0]).toMatchObject(RELEASED_ABSENT);
    expect(await parts(c.workerId, job2)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
  });

  // ─── m: idempotência ───
  it('m job 2× e reentrega direta ao handler: participação intocada, 1 S4b; 2ª escolha não reserva de novo', async () => {
    const c = await qualified();
    const { fresh, regua } = await noShow(c);
    expect((await presence(fresh)).summary.candidates).toBe(0);
    await regua({ attendance: 'absent', workerId: c.workerId, jobPostingId: c.jobId });
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    expect((await stepRows(c, 'S4B')).length).toBe(2);
    await fire(c, 'S4B');
    expect(await reply(c, 'S4B', { Body: '1' })).toBe(200);
    expect(await clickEmail(c, 'S4B', 1)).toBe(200);
    expect(await events(c.jobId)).toHaveLength(2);
    expect(await parts(c.workerId, c.jobId)).toHaveLength(2);
  });

  // ─── m2: o evento faltado (ainda ABERTO) volta à fila depois do reagendamento ───
  it('m2 recrutador convoca outro AT no evento faltado (ainda aberto) depois do reagendamento: a rodada nova não reentrega a ausência antiga; a R04 segue esperando o encuadre novo', async () => {
    const c = await qualified();
    const { ev, fresh } = await noShow(c);
    await fire(c, 'S4B');
    expect(await reply(c, 'S4B', { Body: '2' })).toBe(200);
    expect(await codes(c)).toContain('S3_RE');
    const other = await newWorker([c.jobId]);
    const add = await api.post(`${base(c.jobId)}/${ev.id}/participants`, { workerIds: [other.workerId] }, auth);
    expect(add.status).toBe(200); // evento faltado segue 'open'
    const stepsBefore = (await stepRows(c)).map((s) => [s.step_code, s.medium, s.status]);
    await presence(fresh);
    expect(await parts(other.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]); // o convocado novo foi medido
    expect(await r04(c)).toMatchObject({ ended_at: null, end_reason: null }); // regra: medida velha do evento anterior não avança a R04
    expect((await stepRows(c)).map((s) => [s.step_code, s.medium, s.status])).toEqual(stepsBefore);
    expect((await parts(c.workerId, c.jobId))[1]).toMatchObject({ attendance: null, release_kind: null }); // nova participação intacta
  });

  // ─── p: R04 aberta mas FORA da fase de confirmação ───
  it('p AT com S2 em aberto convocado à mão, faltou: sem S4b e a participação fica INTOCADA (aberta, sem anotação)', async () => {
    const c = await qualified();
    expect(await codes(c)).toContain('S2');
    const evId = await createEvent(c.jobId, [c.workerId], 1);
    await endedWithoutAnyone(evId);
    await presence([new Date(Date.now() + 30 * HOUR), new Date(Date.now() + 31 * HOUR), new Date(Date.now() + 32 * HOUR)]);
    expect(await codes(c)).not.toContain('S4B');
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining(OPEN_ABSENT)]);
    expect(await notes(c.workerId, c.jobId)).toEqual([]);
  });

  // ─── q: participação aberta que NÃO é absent nunca é liberada ───
  it('q AT convocado à mão num evento futuro (attendance NULL) escolhe no S2: nada reservado e a participação aberta fica intocada', async () => {
    const c = await qualified();
    await fire(c, 'S2');
    const evId = await createEvent(c.jobId, [c.workerId], 10); // fora da janela dos 3 dias úteis do S2: não colide com o horário escolhido
    expect(await reply(c, 'S2', { ButtonPayload: 'REGUA_SLOT_1' })).toBe(200);
    expect((await events(c.jobId)).map((e) => e.id)).toEqual([evId]);
    expect(await parts(c.workerId, c.jobId)).toEqual([expect.objectContaining({ event_id: evId, attendance: null, release_kind: null })]);
    expect(await codes(c)).not.toContain('S3');
  });
});
