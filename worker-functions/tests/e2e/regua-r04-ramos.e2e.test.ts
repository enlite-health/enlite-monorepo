/**
 * regua-r04-ramos.e2e.test.ts @integration — spec 123 T073 [E074–E097], banco REAL + API REAL (stack `regua123`, SUP-33/SUP-34).
 *
 * UM caso por ramo da Régua 04 (avaliação e encuadre), cada um com a sua candidata e a sua vaga (recrutador com agenda ligada, `ADMISSION_EXTERNALS=fake`).
 * Gatilhos sempre pela borda real: `/api/internal/prescreening/events` (COMPLETED, ANALYZED), `POST /api/admin/vacancies/:id/regua-signals/:id/resolve`
 * (o botão "Aprovar para encuadre"), `/api/webhooks/twilio/inbound` (REGUA_SLOT_n, REGUA_NO_INTEREST) e `/api/internal/regua/steps/:id/fire` (a task do Cloud Tasks).
 *   R04-1  IN_DOUBT → só o sinal S1b; "Aprovar para encuadre" → S2 com 3 horários e o S2 sai nos 2 meios                  [E075, E076, E078]
 *   R04-2  NOT_QUALIFIED → R04 encerra sem S2, sem sinal e sem mensagem                                                  [E077]
 *   R04-3  QUALIFIED → S2; S2r +4 h úteis sai no WhatsApp; sem escolha em 24 h o S2_END encerra a R04                    [E074, E080, E097]
 *          LACUNA medida: o e-mail do S2r nasce SKIPPED/NO_TEMPLATE (o passo S2R não carrega os 3 horários que o texto pede) → it.failing [E081]
 *   R04-4  no-show (Meet sem o AT) → S4b com 3 horários; o AT escolhe o 2 → S3 + S4 de reagendamento, S4B_END cancelado    [E092, E093, E094]
 *   R04-5  S4b sem resposta em 24 h (S4B_END) → R04 encerra                                                              [E095]
 *   R04-6  S4b "Não tenho mais interesse" (REGUA_NO_INTEREST) → R04 encerra, sem nova oferta e sem encuadre              [E096]
 * O TEMPO: o relógio da API é o real e o Cloud Tasks é só log na stack; "o tempo chegou" = puxar o `due_at` GRAVADO para o passado e chamar a rota
 * `fire` (nunca sleep). O fuso é escolhido com hora local entre 10 h e 18 h (DF-10). A presença roda o MESMO `EnquadrePresenceService.runOnce` do job
 * `enquadre-post-call`, em processo, com o dublê do Meet.
 *
 * Side-effects: ZERO mensagem real. WhatsApp = linhas em `messaging_outbox` (a Twilio do stack aponta para 127.0.0.1 e o OutboxProcessor não roda);
 * e-mail = sink (`test-sink-*`); Calendar/Meet = dublês. Massa SINTÉTICA (@example.test, sobrenome " QA"), sem PII real.
 *
 * Stack: ver o cabeçalho de regua-horarios.e2e.test.ts. `API_URL=http://localhost:8089 DATABASE_URL=postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e`
 * (NUNCA 127.0.0.1:5434, que aqui é um proxy do stg). Sabotagem que passa pela API exige `up -d --build api` (a API roda o código da imagem).
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, getMockToken, waitForBackend } from './helpers';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';
import { insertInterviewHost, deleteInterviewHosts } from './helpers/interviewHostFixture';
import { businessDeadline } from '../../src/modules/regua/domain/ReguaClock';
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
/** O `pg` desta árvore devolve host `[::1]` COM colchetes e dá ENOTFOUND; o psql aceita. Passa o host por `?host=`. */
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
const TAG = `regua123-r04-${RUN}`;
const HOST_EMAIL = `recrutadora.r04.${RUN}@example.test`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const enc = (s: string) => Buffer.from(s, 'utf8').toString('base64'); // KMS em passthrough no stack
const near = (actual: Date, expected: Date | number, tolMs = 5000) => expect(Math.abs(+actual - +expected)).toBeLessThanOrEqual(tolMs);

/** DF-10: a janela 8–21 h é do fuso. Escolhe um fuso em que agora cai no meio dela (10–18 h), qualquer que seja a hora da máquina. */
function zoneInsideWindow(): string {
  const zones = ['America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const hour = (tz: string) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(new Date())) % 24;
  const z = zones.find((tz) => hour(tz) >= 10 && hour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

type StepRow = { id: string; step_code: string; medium: string; due_at: Date; status: string; skip_reason: string | null; outbox_id: string | null; email_message_id: string | null; offered_slots: Date[] | null };
type Inst = { id: string; ended_at: Date | null; end_reason: string | null };
type Case = { workerId: string; jobId: string; sessionId: string; phone: string; seq: number };
type Medium = 'WHATSAPP' | 'EMAIL';

describe('régua 04 · ramos da avaliação e do encuadre (spec 123 T073) @integration', () => {
  const api = createApiClient();
  const tz = zoneInsideWindow();
  const meet = new FakeMeetConference();
  let pool: Pool;
  let patientId: string;
  let addressId: string;
  let hostUid: string;
  let auth: { headers: { Authorization: string } };
  let seq = 0;
  let minute = 0;
  let grants: typeof import('./helpers/countryGrant');
  const cases: Case[] = [];

  // ---------- consultas ----------
  const r04 = async (c: Case): Promise<Inst> => {
    const rows = (await pool.query<Inst>(`SELECT id, ended_at, end_reason FROM regua_instances WHERE worker_id = $1 AND regua = 'R04_ENCUADRE'`, [c.workerId])).rows;
    if (rows.length !== 1) throw new Error(`esperava 1 R04, achei ${rows.length}`);
    return rows[0];
  };
  const stepRows = async (c: Case, code?: string): Promise<StepRow[]> =>
    (await pool.query<StepRow>(
      `SELECT s.id, s.step_code, s.medium, s.due_at, s.status, s.skip_reason, s.outbox_id, s.email_message_id, s.offered_slots
         FROM regua_steps s WHERE s.instance_id = $1 AND ($2::text IS NULL OR s.step_code = $2) ORDER BY s.step_code, s.medium`, [(await r04(c)).id, code ?? null],
    )).rows;
  const step = async (c: Case, code: string, medium: string): Promise<StepRow> => {
    const s = (await stepRows(c, code)).find((x) => x.medium === medium);
    if (!s) throw new Error(`passo ${code}/${medium} não existe na R04`);
    return s;
  };
  const codes = async (c: Case) => [...new Set((await stepRows(c)).map((s) => s.step_code))];
  const statusOf = async (c: Case, code: string) => (await stepRows(c, code)).map((s) => `${s.medium}:${s.status}`);
  const signals = async (c: Case) =>
    (await pool.query<{ id: string; kind: string; resolution: string | null; resolved_at: Date | null }>(
      `SELECT id, kind, resolution, resolved_at FROM regua_recruiter_signals WHERE instance_id = $1 ORDER BY opened_at, id`, [(await r04(c)).id],
    )).rows;
  const events = async (c: Case) =>
    (await pool.query<{ id: string; starts_at: Date; meet_link: string | null }>(`SELECT id, starts_at, meet_link FROM enquadre_events WHERE job_posting_id = $1 ORDER BY starts_at`, [c.jobId])).rows;

  // ---------- gatilhos pela borda ----------
  const deliverPrescreening = async (c: Case, type: 'COMPLETED' | 'ANALYZED', verdict: string | null = null) => {
    const e = {
      eventId: randomUUID(), type, sessionId: c.sessionId, workerId: c.workerId, jobPostingId: c.jobId, verdict, score: type === 'ANALYZED' ? 7.5 : null, source: 'engine',
      occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString(),
    };
    expect((await api.post('/api/internal/prescreening/events', { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, SECRET)).status).toBe(200);
  };
  const inbound = (c: Case, fields: Record<string, string>) => api.post('/api/webhooks/twilio/inbound', new URLSearchParams({ From: `whatsapp:${c.phone}`, ...fields }).toString(), FORM);
  const rawFire = (stepId: string) => api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET);
  /** "O tempo chegou": puxa o `due_at` GRAVADO para o passado (nunca sleep) e dispara a rota que a Cloud Task chamaria. */
  const advanceAndFire = async (stepId: string) => {
    await pool.query(`UPDATE regua_steps SET due_at = LEAST(due_at, now() - interval '1 second') WHERE id = $1 AND status = 'SCHEDULED'`, [stepId]);
    expect((await rawFire(stepId)).status).toBe(204);
  };
  /** Dispara o passo nos meios pedidos e prova o efeito: WhatsApp = 1 linha no outbox (pending, nunca enviada); e-mail = id do sink. */
  async function fire(c: Case, code: string, slugRe: RegExp, mediums: Medium[] = ['WHATSAPP', 'EMAIL']): Promise<void> {
    for (const medium of mediums) await advanceAndFire((await step(c, code, medium)).id);
    for (const medium of mediums) {
      const s = await step(c, code, medium);
      expect({ code, medium, status: s.status, skip: s.skip_reason }).toEqual({ code, medium, status: 'QUEUED', skip: null });
      if (medium === 'EMAIL') expect(s.email_message_id).toMatch(/^test-sink-/);
      else {
        const [row] = (await pool.query<{ template_slug: string; status: string }>(`SELECT template_slug, status FROM messaging_outbox WHERE id = $1`, [s.outbox_id])).rows;
        expect(row.template_slug).toMatch(slugRe);
        expect(row.status).toBe('pending'); // nada saiu: o OutboxProcessor não roda na stack
      }
    }
  }
  /** O prestador "responde" a mensagem do passo: grava o SID falso no outbox (a Twilio real não roda) e entrega o payload pelo webhook. */
  async function reply(c: Case, code: string, fields: Record<string, string>): Promise<number> {
    const s = await step(c, code, 'WHATSAPP');
    const sid = `SM${TAG}${code}${c.seq}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 34);
    await pool.query(`UPDATE messaging_outbox SET twilio_sid = $2 WHERE id = $1`, [s.outbox_id, sid]);
    const res = await inbound(c, { ...fields, OriginalRepliedMessageSid: sid });
    return res.status;
  }

  // ---------- massa ----------
  /** AT + vaga viva com recrutador de agenda ligada; com a candidatura já concluída no pré-screening (a R04 abre pelo COMPLETED). */
  async function newCase(): Promise<Case> {
    seq += 1;
    const workerId = randomUUID();
    const jobId = randomUUID();
    const { rows: [vn] } = await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn");
    await pool.query(
      `INSERT INTO job_postings (id, vacancy_number, case_number, title, description, status, patient_id, patient_address_id, country, is_draft, is_test, social_short_links, timezone, assignee_uid, schedule)
       VALUES ($1, $2, $3, $4, '', 'SEARCHING', $5, $6, 'AR', false, false, '{"site": "https://enl.example.test/x"}'::jsonb, $7, $8, $9::jsonb)`,
      [jobId, parseInt(vn.vn, 10), 99124000 + seq, `${TAG} vaga ${seq}`, patientId, addressId, tz, hostUid,
        JSON.stringify([{ dayOfWeek: 1, startTime: '08:00', endTime: '14:00' }, { dayOfWeek: 3, startTime: '08:00', endTime: '14:00' }])],
    );
    const phone = `+54911${String(Date.now()).slice(-7)}${seq}`;
    await pool.query(
      `INSERT INTO workers (id, auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at, first_name_encrypted, last_name_encrypted)
       VALUES ($1, $2, $3, $4, 'AR', $5, 'REGISTERED', 'AT', false, now(), $6, $7)`,
      [workerId, `uid-${TAG}-${seq}`, `at.${TAG}.${seq}@example.test`, phone, tz, enc('Ficticia'), enc('Teste')],
    );
    // cadastro completo + a candidatura que o pré-screening concluiu: sem os dois o AT não está "disponível" para o evento do encuadre (EnquadreWorkerNotAvailableError)
    await completeWorkerProfile(pool, workerId, 'validated');
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'COMPLETED', 'talentum')`, [workerId, jobId]);
    const c: Case = { workerId, jobId, sessionId: randomUUID(), phone, seq };
    cases.push(c);
    return c;
  }
  /** COMPLETED + veredito: a R04 abre com o S0 e o veredito decide (QUALIFIED → S2, IN_DOUBT → sinal S1b, NOT_QUALIFIED → fim). */
  async function evaluated(verdict: 'QUALIFIED' | 'IN_DOUBT' | 'NOT_QUALIFIED'): Promise<Case> {
    const c = await newCase();
    await deliverPrescreening(c, 'COMPLETED');
    await deliverPrescreening(c, 'ANALYZED', verdict);
    return c;
  }
  /** O AT escolhe o horário 1 do S2 (botão pelo webhook), o encuadre acontece e o Meet não vê o AT: o job de presença abre o S4b com 3 horários novos. */
  async function noShow(c: Case): Promise<Date[]> {
    await fire(c, 'S2', /^regua_s2_es_ar$/);
    expect(await reply(c, 'S2', { ButtonPayload: 'REGUA_SLOT_1' })).toBe(200);
    const [ev] = await events(c);
    expect(ev).toBeDefined();
    const space = `r04-${RUN}-${c.seq}`;
    await pool.query(
      `UPDATE enquadre_events SET starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours', conference_ended_at = now() - interval '2 hours', meet_space_name = $2 WHERE id = $1`,
      [ev.id, `spaces/${space}`],
    );
    const rec = `conferenceRecords/${TAG}-${c.seq}`;
    meet.setRecords(space, [{ name: rec, startTime: new Date(Date.now() - 3 * HOUR), endTime: new Date(Date.now() - 2 * HOUR) }]);
    meet.setParticipants(rec, []); // ninguém entrou
    // 3 horários livres NOVOS (DF-15). O `book` só aceita horário que ainda está na agenda do recrutador (próximos 3 dias úteis): usa os outros 2 da oferta do S2 (o 1º está tomado pelo encuadre faltado).
    const offered = (await step(c, 'S2', 'WHATSAPP')).offered_slots as Date[];
    const fresh = [offered[1], offered[2], offered[0]];
    const handle = new HandleReguaEventUseCase({
      repo: new PgReguaRepository(pool), scheduler: { schedule: async () => undefined, cancel: async () => undefined },
      clock: { now: () => new Date() }, facts: new PgReguaFactsReader(pool),
    });
    const summary = await new EnquadrePresenceService({
      db: pool, meet, log: capturingLogger().log, regua: createReguaPresenceHandler({ handle, freeSlots: async () => fresh }),
    }).runOnce();
    expect(summary.measured).toBeGreaterThanOrEqual(1);
    const { rows: [p] } = await pool.query<{ attendance: string | null }>(`SELECT attendance FROM enquadre_event_participants WHERE event_id = $1 AND worker_id = $2`, [ev.id, c.workerId]);
    expect(p.attendance).toBe('absent');
    // O recrutador encerra o encuadre faltado (a participação deixa de estar ativa). Sem isso o índice `uq_enquadre_participant_um_aberto` recusa a 2ª reserva do mesmo AT na vaga:
    // medido na T073 — a escolha do S4b dá EnquadreWorkerNotAvailableError e nada é reservado (achado fora do escopo, ver o relatório).
    await pool.query(`UPDATE enquadre_event_participants SET released_at = now(), release_kind = 'closed', outcome = 'returned' WHERE event_id = $1 AND worker_id = $2`, [ev.id, c.workerId]);
    await pool.query(`UPDATE enquadre_events SET status = 'closed', closed_at = now(), closed_by_uid = $2 WHERE id = $1`, [ev.id, hostUid]);
    return fresh;
  }

  async function wipe(c: Case): Promise<void> {
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = $1`, [c.workerId]);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = $1`, [c.workerId]); // passos e sinais caem em CASCADE
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = $1`, [c.workerId]);
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = $1`, [c.sessionId]).catch(() => undefined);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = $1`, [c.workerId]);
    await pool.query(`DELETE FROM worker_job_application_stage_history WHERE application_id IN (SELECT id FROM worker_job_applications WHERE worker_id = $1)`, [c.workerId]).catch(() => undefined);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = $1`, [c.workerId]);
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [c.jobId]); // eventos do encuadre e participações caem em CASCADE
    await cleanWorkerProfile(pool, [c.workerId]);
    await pool.query(`DELETE FROM workers WHERE id = $1`, [c.workerId]);
  }

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    // SUP-34: este teste faz DELETE por id; só roda contra o banco da stack.
    const { rows: [db] } = await pool.query<{ d: string }>('SELECT current_database() AS d');
    if (db.d !== 'enlite_e2e') throw new Error(`banco inesperado: ${db.d} (esperado enlite_e2e)`);
    // O grant de países do helper lê DATABASE_URL no import (antes do `?host=` desta suíte; o `pg` não resolve `[::1]`): usa uma cópia nova do módulo.
    jest.isolateModules(() => { grants = require('./helpers/countryGrant'); });
    const adminUid = `regua123-r04-admin-${RUN}`;
    await grants.grantDefaultCountries(adminUid, { force: true });
    auth = { headers: { Authorization: `Bearer ${await getMockToken(api, { uid: adminUid, email: `regua123-r04-${RUN}@e2e.local`, role: 'admin', countryGrant: false })}` } };
    const host = await insertInterviewHost(pool, { email: HOST_EMAIL, displayName: 'Recrutadora QA' });
    hostUid = host.uid as string;
    await pool.query(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ($1, $2, 'linked')`, [HOST_EMAIL, hostUid]);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status, case_number, service_type, service_start_date)
       VALUES ($1, 'Ficticia', 'Sobrenomeunico QA', 'AR', 'ACTIVE', $2, ARRAY['AT'], DATE '2027-02-01') RETURNING id`, [TAG, 99123880 + Math.floor(Math.random() * 9)],
    )).rows[0].id;
    addressId = (await pool.query(
      `INSERT INTO patient_addresses (patient_id, country, city, neighborhood, address_formatted, lat, lng) VALUES ($1, 'AR', 'Rio Gallegos', 'Zona QA', 'Calle Falsa 123 QA', -51.623, -69.217) RETURNING id`,
      [patientId],
    )).rows[0].id;
  }, 120000);

  afterEach(async () => {
    for (const c of cases.splice(0)) await wipe(c);
  });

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

  it('E075 E076 E078 IN_DOUBT deixa só o sinal S1b (sem S2); "Aprovar para encuadre" fecha o sinal, o S2 nasce com 3 horários e sai nos 2 meios', async () => {
    const c = await evaluated('IN_DOUBT');
    expect(await codes(c)).toEqual(['S0']); // nenhum passo novo
    const open = (await signals(c)).filter((s) => !s.resolved_at);
    expect(open.map((s) => s.kind)).toEqual(['VALIDATE_SHIFTS']);

    const res = await api.post(`/api/admin/vacancies/${c.jobId}/regua-signals/${open[0].id}/resolve`, { resolution: 'APPROVED' }, auth);
    expect(res.status).toBe(200);
    const [sig] = await signals(c);
    expect({ resolution: sig.resolution, resolved: sig.resolved_at !== null }).toEqual({ resolution: 'APPROVED', resolved: true });
    const s2 = await stepRows(c, 'S2');
    expect(s2.map((s) => `${s.medium}:${s.status}`)).toEqual(['EMAIL:SCHEDULED', 'WHATSAPP:SCHEDULED']);
    expect(s2.find((s) => s.medium === 'WHATSAPP')!.offered_slots).toHaveLength(3);
    await fire(c, 'S2', /^regua_s2_es_ar$/);
    expect((await r04(c)).ended_at).toBeNull();
  });

  it('E077 NOT_QUALIFIED encerra a R04 (STOPPED_BY_EVENT) sem S2, sem sinal e sem nenhuma mensagem do S2', async () => {
    const c = await evaluated('NOT_QUALIFIED');
    expect(await r04(c)).toMatchObject({ end_reason: 'STOPPED_BY_EVENT' });
    expect((await r04(c)).ended_at).not.toBeNull();
    expect(await codes(c)).toEqual(['S0']);
    expect(await signals(c)).toEqual([]);
    const { rows } = await pool.query(`SELECT 1 FROM messaging_outbox WHERE worker_id = $1`, [c.workerId]);
    expect(rows).toEqual([]);
  });

  it('E074 E080 E097 QUALIFIED agenda o S2; o S2r sai +4 h úteis depois no WhatsApp; sem escolha em 24 h o S2_END encerra a R04', async () => {
    const c = await evaluated('QUALIFIED');
    const s2Due = (await step(c, 'S2', 'WHATSAPP')).due_at;
    for (const m of ['WHATSAPP', 'EMAIL']) near((await step(c, 'S2R', m)).due_at, businessDeadline(s2Due, 240, tz)); // SUP-2: +4 h úteis
    near((await step(c, 'S2_END', 'TIMER')).due_at, +s2Due + DAY); // sem escolha em 24 h → fim
    await fire(c, 'S2', /^regua_s2_es_ar$/);
    await fire(c, 'S2R', /^regua_s2r_es_ar$/, ['WHATSAPP']); // o e-mail do S2r: ver a LACUNA abaixo
    expect((await r04(c)).ended_at).toBeNull(); // o lembrete não encerra
    await advanceAndFire((await step(c, 'S2_END', 'TIMER')).id);
    expect(await r04(c)).toMatchObject({ end_reason: 'SEQUENCE_FINISHED' });
    expect((await r04(c)).ended_at).not.toBeNull();
  });

  // LACUNA MEDIDA na T073 (achado fora do escopo): o texto do e-mail do S2r pede {data_n}/{hora_n}, mas o composer lê `offered_slots` do PRÓPRIO passo e só o S2/S2_RE/S4B
  // os gravam — o S2R nasce sem eles e o e-mail vira SKIPPED/NO_TEMPLATE. O `it.failing` afirma o comportamento DESEJADO (SUP-2, fonte S2r e-mail) e hoje falha;
  // quando o S2R carregar os horários ele fica vermelho e deve virar `it`.
  it.failing('E081 [LACUNA] o e-mail do S2r sai (QUEUED, id do sink) +4 h úteis depois do S2', async () => {
    const c = await evaluated('QUALIFIED');
    await fire(c, 'S2', /^regua_s2_es_ar$/);
    await fire(c, 'S2R', /^regua_s2r_es_ar$/, ['EMAIL']);
  });

  it('E092 E093 E094 no-show abre o S4b com 3 horários nos 2 meios (S4_24H/S4_15M cancelados); o AT escolhe o 2 → S3 + S4 de reagendamento e o S4B_END é cancelado', async () => {
    const c = await evaluated('QUALIFIED');
    const fresh = await noShow(c);
    expect(await statusOf(c, 'S4B')).toEqual(['EMAIL:SCHEDULED', 'WHATSAPP:SCHEDULED']);
    expect((await step(c, 'S4B', 'WHATSAPP')).offered_slots!.map((d) => +d)).toEqual(fresh.map((d) => +d));
    const s4bDue = (await step(c, 'S4B', 'WHATSAPP')).due_at;
    near((await step(c, 'S4B_END', 'TIMER')).due_at, +s4bDue + DAY);
    expect((await stepRows(c)).filter((s) => ['S4_24H', 'S4_15M'].includes(s.step_code)).every((s) => s.status === 'CANCELLED')).toBe(true);
    await fire(c, 'S4B', /^regua_s4b_es_ar$/);

    expect(await reply(c, 'S4B', { Body: '2' })).toBe(200); // o dígito 2 do S4b
    const evs = await events(c);
    expect(evs).toHaveLength(2); // o do no-show + o NOVO, no horário 2 da oferta do S4b
    expect(+evs[1].starts_at).toBe(+fresh[1]);
    expect(evs[1].meet_link).toMatch(/^https:\/\/meet\.google\.com\//);
    expect((await stepRows(c, 'S3_RE')).map((s) => s.medium)).toEqual(['EMAIL', 'WHATSAPP']);
    expect(await statusOf(c, 'S4B_END')).toEqual(['TIMER:CANCELLED']);
    expect((await stepRows(c, 'S4_15M_RE')).map((s) => s.medium)).toEqual(['EMAIL', 'WHATSAPP']);
    await fire(c, 'S3_RE', /^regua_s3_es_ar$/);
    expect((await r04(c)).ended_at).toBeNull();
  });

  it('E095 S4b sem resposta em 24 h: o S4B_END vence e a R04 encerra (SEQUENCE_FINISHED), sem escolha', async () => {
    const c = await evaluated('QUALIFIED');
    await noShow(c);
    await fire(c, 'S4B', /^regua_s4b_es_ar$/);
    expect((await r04(c)).ended_at).toBeNull();
    await advanceAndFire((await step(c, 'S4B_END', 'TIMER')).id);
    expect(await r04(c)).toMatchObject({ end_reason: 'SEQUENCE_FINISHED' });
    expect((await r04(c)).ended_at).not.toBeNull();
    expect(await events(c)).toHaveLength(1); // só o do no-show: nada foi reagendado
  });

  it('E096 S4b "Não tenho mais interesse" (REGUA_NO_INTEREST) encerra a R04 (STOPPED_BY_EVENT), cancela o S4B_END e não oferece nem reserva nada', async () => {
    const c = await evaluated('QUALIFIED');
    await noShow(c);
    await fire(c, 'S4B', /^regua_s4b_es_ar$/);
    expect(await reply(c, 'S4B', { ButtonPayload: 'REGUA_NO_INTEREST' })).toBe(200);
    expect(await r04(c)).toMatchObject({ end_reason: 'STOPPED_BY_EVENT' });
    expect((await r04(c)).ended_at).not.toBeNull();
    expect(await statusOf(c, 'S4B_END')).toEqual(['TIMER:CANCELLED']);
    expect((await stepRows(c)).filter((s) => ['S2_RE', 'S3_RE'].includes(s.step_code))).toEqual([]);
    expect(await events(c)).toHaveLength(1);
  });
});
