/**
 * regua-r01-ramos.e2e.test.ts @integration — spec 123 T069 [E016–E034], banco REAL + API REAL (stack `regua123`, SUP-33/SUP-34).
 *
 * UM caso por ramo da Régua 01 (convite), cada um com a sua candidata e a sua vaga; o gatilho é sempre a borda real da API:
 * `vacancy.created` / `vacancy.closed` em `/api/internal/events/process`, "Declinar" em `/api/webhooks/twilio/inbound` (botão
 * REGUA_DECLINE respondendo ao SID do passo já enviado) e a rota `/api/internal/regua/steps/:id/fire` (a task do Cloud Tasks).
 *   1. declinar depois do C0 (antes do C-L1)      → C-L1, C-L2 e C-E cancelados nos 2 meios; a R sai e encerra a R01   [E020, E030, E031, E034]
 *   2. declinar depois do C-L1 (antes do C-L2)    → só C-L2 e C-E cancelados                                           [E024]
 *   3. declinar depois do C-L2 (antes do C-E)     → só o C-E cancelado                                                  [E029]
 *   4. C-E às 4 h ÚTEIS do C0 (janela 8–21 h)     → `due_at` conferido contra um oráculo INDEPENDENTE do ReguaClock;
 *      disparar antes da hora não envia; no prazo sai nos 2 meios e a R01 termina                                    [E026, E027]
 *   5. vaga fechada (`vacancy.closed`)            → C-E antecipado para agora, C-L1/C-L2 cancelados                    [E028]
 *   6. vaga URGENT                                → C0 na versão urgente, fora do A/B                                  [E016-E034: ramo urgente]
 *   7/8. variante B e variante A do par           → C0/C-L1 na variante do hash(worker‖vaga) e o template certo        [E018]
 * O TEMPO: o relógio da API é o real e o Cloud Tasks é só log na stack; "o tempo chegou" = puxar o `due_at` GRAVADO para o
 * passado e chamar a rota `fire` (nunca sleep). O fuso da vaga é escolhido com hora local entre 10 h e 18 h (DF-10).
 *
 * Side-effects: ZERO mensagem real. WhatsApp = linhas em `messaging_outbox` (a Twilio do stack aponta para 127.0.0.1 e o
 * OutboxProcessor não roda); e-mail = sink (`test-sink-*`). Massa SINTÉTICA (@example.test, sobrenome " QA"), sem PII real.
 *
 * Stack: ver o cabeçalho de regua-horarios.e2e.test.ts. `API_URL=http://localhost:8089 DATABASE_URL=postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e`
 * (NUNCA 127.0.0.1:5434, que aqui é um proxy do stg). Sabotagem que passa pela API exige `up -d --build api` (a API roda o código da imagem).
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { abVariant } from '../../src/modules/regua/domain/abVariant';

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
const TAG = `regua123-r01-ramos-${RUN}`;
// Río Gallegos: longe de CABA/Mendoza/Ushuaia, onde outras suítes semeiam ATs que entrariam na contagem do raio (SUP-6) e ganhariam R01 nesta vaga.
const BASE = { lat: -51.623, lng: -69.217 };
const KM_POR_GRAU = 111.195;
const MIN = 60_000;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');
const enc = (s: string) => Buffer.from(s, 'utf8').toString('base64'); // KMS em passthrough no stack

/** DF-10: a janela 8–21 h é do fuso da VAGA. Escolhe um fuso em que agora cai no meio dela, qualquer que seja a hora da máquina. */
const localHour = (tz: string, at = new Date()) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: tz }).format(at)) % 24;
function zoneInsideWindow(): string {
  const zones = ['America/Argentina/Buenos_Aires', 'Asia/Tokyo', 'Europe/London', 'America/Los_Angeles', 'Australia/Sydney', 'Asia/Kolkata'];
  const z = zones.find((tz) => localHour(tz) >= 10 && localHour(tz) <= 18);
  if (!z) throw new Error('nenhum fuso candidato com agora entre 10 h e 18 h');
  return z;
}

/**
 * ORÁCULO do "4 h úteis" (fonte/:13 — 4 h entre 8 e 21 h), escrito SEM o ReguaClock: anda de minuto em minuto a partir do C0,
 * contando só os minutos que começam dentro de 8–21 h do fuso, e devolve o instante em que a 240ª conta fecha.
 */
function fourBusinessHoursAfter(c0: Date, tz: string): Date {
  let t = +c0;
  for (let counted = 0; counted < 240; t += MIN) {
    const h = localHour(tz, new Date(t));
    if (h >= 8 && h < 21) counted++;
  }
  return new Date(t);
}

type StepRow = { id: string; step_code: string; medium: string; variant: string; due_at: Date; status: string; skip_reason: string | null; outbox_id: string | null; email_message_id: string | null };
type Case = { workerId: string; jobId: string; phone: string };

describe('régua 01 · ramos do convite (spec 123 T069) @integration', () => {
  const api = createApiClient();
  const tz = zoneInsideWindow();
  let pool: Pool;
  let patientId: string;
  let addressId: string;
  let seq = 0;
  const cases: Case[] = [];

  // ---------- consultas ----------
  const r01 = async (c: Case) =>
    (await pool.query<{ id: string; ended_at: Date | null; end_reason: string | null }>(
      `SELECT id, ended_at, end_reason FROM regua_instances WHERE worker_id = $1 AND job_posting_id = $2 AND regua = 'R01_INVITE'`, [c.workerId, c.jobId],
    )).rows;
  const stepRows = async (instanceId: string, code?: string): Promise<StepRow[]> =>
    (await pool.query<StepRow>(
      `SELECT id, step_code, medium, variant, due_at, status, skip_reason, outbox_id, email_message_id
         FROM regua_steps WHERE instance_id = $1 AND ($2::text IS NULL OR step_code = $2) ORDER BY step_code, medium`, [instanceId, code ?? null],
    )).rows;
  const step = async (instanceId: string, code: string, medium: string): Promise<StepRow> => {
    const s = (await stepRows(instanceId, code)).find((x) => x.medium === medium);
    if (!s) throw new Error(`passo ${code}/${medium} não existe na instância`);
    return s;
  };
  const statusOf = async (instanceId: string, code: string) => (await stepRows(instanceId, code)).map((s) => `${s.medium}:${s.status}`);
  const outbox = async (c: Case) =>
    (await pool.query<{ id: string; template_slug: string; status: string; twilio_sid: string | null }>(
      `SELECT id, template_slug, status, twilio_sid FROM messaging_outbox WHERE worker_id = $1 ORDER BY created_at`, [c.workerId],
    )).rows;
  const wjaStage = async (c: Case) =>
    (await pool.query<{ stage: string }>(`SELECT application_funnel_stage AS stage FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [c.workerId, c.jobId])).rows[0]?.stage;

  // ---------- gatilhos pela borda ----------
  const processEvent = async (event: string, payload: Record<string, unknown>) => {
    const { rows } = await pool.query<{ id: string }>(`INSERT INTO domain_events (event, payload) VALUES ($1, $2::jsonb) RETURNING id`, [event, JSON.stringify(payload)]);
    const res = await api.post('/api/internal/events/process', { message: { data: b64({ eventId: rows[0].id }) } }, SECRET);
    expect([200, 204]).toContain(res.status);
  };
  const inbound = (fields: Record<string, string>) => api.post('/api/webhooks/twilio/inbound', new URLSearchParams(fields).toString(), FORM);
  const rawFire = (stepId: string) => api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET);
  /** "O tempo chegou": puxa o `due_at` GRAVADO para o passado (nunca sleep) e dispara a rota que a Cloud Task chamaria. */
  const advanceAndFire = async (stepId: string) => {
    await pool.query(`UPDATE regua_steps SET due_at = LEAST(due_at, now() - interval '1 second') WHERE id = $1 AND status = 'SCHEDULED'`, [stepId]);
    expect((await rawFire(stepId)).status).toBe(204);
  };
  /** Dispara o passo nos dois meios e prova o efeito: WhatsApp = 1 linha no outbox (pending, nunca enviada); e-mail = id do sink. Devolve o outbox do WhatsApp. */
  async function fireBoth(instanceId: string, code: string, slugRe: RegExp): Promise<string> {
    for (const medium of ['WHATSAPP', 'EMAIL']) await advanceAndFire((await step(instanceId, code, medium)).id);
    const wa = await step(instanceId, code, 'WHATSAPP');
    const em = await step(instanceId, code, 'EMAIL');
    expect({ code, wa: wa.status, waSkip: wa.skip_reason, em: em.status, emSkip: em.skip_reason }).toEqual({ code, wa: 'QUEUED', waSkip: null, em: 'QUEUED', emSkip: null });
    expect(em.email_message_id).toMatch(/^test-sink-/);
    const [row] = (await pool.query<{ template_slug: string; status: string }>(`SELECT template_slug, status FROM messaging_outbox WHERE id = $1`, [wa.outbox_id])).rows;
    expect(row.template_slug).toMatch(slugRe);
    expect(row.status).toBe('pending'); // nada saiu: o OutboxProcessor não roda na stack
    return wa.outbox_id as string;
  }
  /** O ack da Twilio, que a stack não faz: dá ao outbox do passo o SID a que o botão "Declinar" responde (DF-11). */
  const ackSid = async (outboxId: string, tag: string): Promise<string> => {
    const sid = `SM${TAG}${tag}`.slice(0, 34);
    await pool.query(`UPDATE messaging_outbox SET twilio_sid = $2 WHERE id = $1`, [outboxId, sid]);
    return sid;
  };
  const decline = async (c: Case, sid: string) => {
    const res = await inbound({ From: `whatsapp:${c.phone}`, ButtonPayload: 'REGUA_DECLINE', OriginalRepliedMessageSid: sid });
    expect(res.status).toBe(200);
  };

  /** AT AR a 3 km da vaga (que PODE receber) + a vaga viva em `SEARCHING` + o `vacancy.created` entregue → a API abre a R01 de verdade. */
  async function openCase(opts: { priority?: string; ids?: { workerId: string; jobId: string } } = {}): Promise<Case & { instanceId: string }> {
    seq += 1;
    const workerId = opts.ids?.workerId ?? randomUUID();
    const jobId = opts.ids?.jobId ?? randomUUID();
    const phone = `+54911${String(Date.now()).slice(-7)}${seq}`;
    const { rows: [vn] } = await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn");
    await pool.query(
      `INSERT INTO job_postings (id, vacancy_number, case_number, title, description, status, patient_id, patient_address_id, country, is_draft, is_test, social_short_links, timezone, schedule, priority)
       VALUES ($1, $2, $3, $4, '', 'SEARCHING', $5, $6, 'AR', false, false, '{"site": "https://enl.example.test/x"}'::jsonb, $7, $8::jsonb, $9)`,
      [jobId, parseInt(vn.vn, 10), 99123800 + seq, `${TAG} vaga ${seq}`, patientId, addressId, tz,
        JSON.stringify([{ dayOfWeek: 1, startTime: '08:00', endTime: '14:00' }, { dayOfWeek: 3, startTime: '08:00', endTime: '14:00' }]), opts.priority ?? null],
    );
    await pool.query(
      `INSERT INTO workers (id, auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at, first_name_encrypted, last_name_encrypted)
       VALUES ($1, $2, $3, $4, 'AR', $5, 'REGISTERED', 'AT', false, now(), $6, $7)`,
      [workerId, `uid-${TAG}-${seq}`, `at.${TAG}.${seq}@example.test`, phone, tz, enc('Ficticia'), enc('Teste')],
    );
    await pool.query(
      `INSERT INTO worker_service_areas (worker_id, latitude, longitude, radius_km, work_zone, address_line) VALUES ($1, $2, $3, 30, 'Zona QA', 'Calle Falsa 123 QA')`,
      [workerId, BASE.lat + 3 / KM_POR_GRAU, BASE.lng],
    );
    const c: Case = { workerId, jobId, phone };
    cases.push(c);
    await processEvent('vacancy.created', { jobPostingId: jobId });
    const [inst] = await r01(c);
    expect(inst).toBeDefined(); // sem R01 o caso inteiro é vazio: falha aqui, com a causa, e não 30 linhas adiante
    expect(inst.ended_at).toBeNull();
    return { ...c, instanceId: inst.id };
  }

  async function wipe(c: Case): Promise<void> {
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = $1`, [c.workerId]);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = $1`, [c.workerId]); // passos e sinais caem em CASCADE
    await pool.query(`DELETE FROM domain_events WHERE payload->>'jobPostingId' = $1 OR payload->>'vacancyId' = $1`, [c.jobId]);
    await pool.query(`DELETE FROM invite_decline_reasons WHERE stage_history_id IN (SELECT h.id FROM worker_job_application_stage_history h JOIN worker_job_applications a ON a.id = h.application_id WHERE a.worker_id = $1)`, [c.workerId]).catch(() => undefined);
    await pool.query(`DELETE FROM worker_job_application_stage_history WHERE application_id IN (SELECT id FROM worker_job_applications WHERE worker_id = $1)`, [c.workerId]).catch(() => undefined);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = $1`, [c.workerId]);
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [c.jobId]);
    await pool.query(`DELETE FROM worker_service_areas WHERE worker_id = $1`, [c.workerId]);
    await pool.query(`DELETE FROM workers WHERE id = $1`, [c.workerId]);
  }

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    // SUP-34: este teste faz DELETE por id; só roda contra o banco da stack.
    const { rows: [db] } = await pool.query<{ d: string }>('SELECT current_database() AS d');
    if (db.d !== 'enlite_e2e') throw new Error(`banco inesperado: ${db.d} (esperado enlite_e2e)`);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status, case_number, service_type, service_start_date)
       VALUES ($1, 'Ficticia', 'Sobrenomeunico QA', 'AR', 'ACTIVE', $2, ARRAY['AT'], DATE '2027-02-01') RETURNING id`, [TAG, 99123790 + Math.floor(Math.random() * 9)],
    )).rows[0].id;
    addressId = (await pool.query(
      `INSERT INTO patient_addresses (patient_id, country, city, neighborhood, address_formatted, lat, lng) VALUES ($1, 'AR', 'Rio Gallegos', 'Zona QA', 'Calle Falsa 123 QA', $2, $3) RETURNING id`,
      [patientId, BASE.lat, BASE.lng],
    )).rows[0].id;
  }, 120000);

  afterEach(async () => {
    for (const c of cases.splice(0)) await wipe(c); // cada ramo começa sem as candidatas/vagas do anterior (senão ganham R01 na vaga seguinte)
  });

  afterAll(async () => {
    await pool.query(`DELETE FROM patient_addresses WHERE patient_id = $1`, [patientId]);
    await pool.query(`DELETE FROM patients WHERE clickup_task_id = $1`, [TAG]);
    await pool.end();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().getPool().end().catch(() => undefined);
  });

  // ---------- declinar nos 3 momentos ----------
  it('E020 declinar DEPOIS DO C0 (antes do C-L1): C-L1, C-L2 e C-E cancelados nos 2 meios, WJA REJECTED, a R sai e a R01 encerra (E030/E031/E034)', async () => {
    const c = await openCase();
    const c0 = await fireBoth(c.instanceId, 'C0', /^regua_c0_(a|b)_es_ar$/);
    const before = (await outbox(c)).length;
    await decline(c, await ackSid(c0, 'dec1'));

    expect(await wjaStage(c)).toBe('REJECTED');
    expect(await statusOf(c.instanceId, 'C0')).toEqual(['EMAIL:QUEUED', 'WHATSAPP:QUEUED']); // o que já saiu fica como saiu
    for (const code of ['C_L1', 'C_L2', 'C_E']) expect(await statusOf(c.instanceId, code)).toEqual(['EMAIL:CANCELLED', 'WHATSAPP:CANCELLED']);
    expect(await statusOf(c.instanceId, 'R')).toEqual(['EMAIL:SCHEDULED', 'WHATSAPP:SCHEDULED']);

    // um passo cancelado que a Cloud Task entregue mesmo assim não envia nada (nenhum passo da R01 sai depois do "Declinar")
    for (const code of ['C_L1', 'C_L2', 'C_E']) for (const s of await stepRows(c.instanceId, code)) expect((await rawFire(s.id)).status).toBe(204);
    expect((await outbox(c)).length).toBe(before);

    // R: WhatsApp agora, e-mail no sink; ao sair, a R01 termina
    const r = await fireBoth(c.instanceId, 'R', /^regua_r_es_ar$/);
    expect(r).toBeTruthy();
    const [end] = await r01(c);
    expect(end.ended_at).not.toBeNull();
    expect(end.end_reason).toBe('STOPPED_BY_EVENT');
    expect((await outbox(c)).map((o) => o.template_slug).filter((s) => /^regua_c_l[12]|^regua_c_e/.test(s))).toEqual([]);
  });

  it('E024 declinar DEPOIS DO C-L1 (antes do C-L2): só C-L2 e C-E cancelados; C0 e C-L1 ficam como saíram', async () => {
    const c = await openCase();
    await fireBoth(c.instanceId, 'C0', /^regua_c0_(a|b)_es_ar$/);
    const l1 = await fireBoth(c.instanceId, 'C_L1', /^regua_c_l1_(a|b)_es_ar$/);
    await decline(c, await ackSid(l1, 'dec2'));

    expect(await wjaStage(c)).toBe('REJECTED');
    expect(await statusOf(c.instanceId, 'C0')).toEqual(['EMAIL:QUEUED', 'WHATSAPP:QUEUED']);
    expect(await statusOf(c.instanceId, 'C_L1')).toEqual(['EMAIL:QUEUED', 'WHATSAPP:QUEUED']);
    for (const code of ['C_L2', 'C_E']) expect(await statusOf(c.instanceId, code)).toEqual(['EMAIL:CANCELLED', 'WHATSAPP:CANCELLED']);
    expect(await statusOf(c.instanceId, 'R')).toEqual(['EMAIL:SCHEDULED', 'WHATSAPP:SCHEDULED']);
  });

  it('E029 declinar DEPOIS DO C-L2 (antes do C-E): só o C-E é cancelado; C0, C-L1 e C-L2 ficam como saíram', async () => {
    const c = await openCase();
    await fireBoth(c.instanceId, 'C0', /^regua_c0_(a|b)_es_ar$/);
    await fireBoth(c.instanceId, 'C_L1', /^regua_c_l1_(a|b)_es_ar$/);
    const l2 = await fireBoth(c.instanceId, 'C_L2', /^regua_c_l2_es_ar$/);
    await decline(c, await ackSid(l2, 'dec3'));

    expect(await wjaStage(c)).toBe('REJECTED');
    for (const code of ['C0', 'C_L1', 'C_L2']) expect(await statusOf(c.instanceId, code)).toEqual(['EMAIL:QUEUED', 'WHATSAPP:QUEUED']);
    expect(await statusOf(c.instanceId, 'C_E')).toEqual(['EMAIL:CANCELLED', 'WHATSAPP:CANCELLED']);
    expect(await statusOf(c.instanceId, 'R')).toEqual(['EMAIL:SCHEDULED', 'WHATSAPP:SCHEDULED']);
  });

  // ---------- 4 h úteis → C-E ----------
  it('E026 C-E às 4 h ÚTEIS do C0: due_at = 4 h dentro da janela 8–21 h (oráculo independente); antes da hora a rota fire não envia; no prazo sai nos 2 meios e a R01 termina (E027)', async () => {
    const c = await openCase();
    const c0 = (await step(c.instanceId, 'C0', 'WHATSAPP')).due_at;
    const expected = fourBusinessHoursAfter(c0, tz);
    for (const medium of ['WHATSAPP', 'EMAIL']) {
      const ce = await step(c.instanceId, 'C_E', medium);
      expect(Math.abs(+ce.due_at - +expected)).toBeLessThanOrEqual(90_000);
      expect(+ce.due_at).toBeGreaterThanOrEqual(+c0 + 240 * MIN - 90_000); // nunca antes de 4 h corridas
    }
    // a Cloud Task chega CEDO (SUP-29): a rota não envia e o passo segue agendado
    const wa = await step(c.instanceId, 'C_E', 'WHATSAPP');
    expect((await rawFire(wa.id)).status).toBe(204);
    expect(await statusOf(c.instanceId, 'C_E')).toEqual(['EMAIL:SCHEDULED', 'WHATSAPP:SCHEDULED']);
    expect((await outbox(c)).filter((o) => /^regua_c_e/.test(o.template_slug))).toHaveLength(0);

    await fireBoth(c.instanceId, 'C0', /^regua_c0_(a|b)_es_ar$/);
    await fireBoth(c.instanceId, 'C_E', /^regua_c_e_es_ar$/);
    const [end] = await r01(c);
    expect(end.ended_at).not.toBeNull();
    expect(end.end_reason).toBe('SEQUENCE_FINISHED');
  });

  // ---------- vaga fechada → C-E ----------
  it('E028 vaga fechada (vacancy.closed) antes das 4 h: C-L1/C-L2 cancelados, C-E antecipado para agora e sai nos 2 meios', async () => {
    const c = await openCase();
    await fireBoth(c.instanceId, 'C0', /^regua_c0_(a|b)_es_ar$/);
    const planned = (await step(c.instanceId, 'C_E', 'WHATSAPP')).due_at;
    expect(+planned).toBeGreaterThan(Date.now() + 3 * 60 * MIN); // sanidade: sem o evento o C-E só sairia horas depois

    await processEvent('vacancy.closed', { vacancyId: c.jobId, status: 'CLOSED' });

    for (const code of ['C_L1', 'C_L2']) expect(await statusOf(c.instanceId, code)).toEqual(['EMAIL:CANCELLED', 'WHATSAPP:CANCELLED']);
    for (const medium of ['WHATSAPP', 'EMAIL']) {
      const ce = await step(c.instanceId, 'C_E', medium);
      expect(ce.status).toBe('SCHEDULED');
      expect(+ce.due_at).toBeLessThanOrEqual(Date.now() + 2 * MIN); // agora (a hora local está na janela)
    }
    expect((await r01(c))[0].ended_at).toBeNull(); // segue aberta até o C-E sair
    await fireBoth(c.instanceId, 'C_E', /^regua_c_e_es_ar$/);
    expect((await r01(c))[0].end_reason).toBe('SEQUENCE_FINISHED');
  });

  // ---------- urgente e A/B ----------
  it('urgente: vaga priority=URGENT → C0 na versão urgente nos 2 meios (fora do A/B); o C-L1 segue o A/B do par', async () => {
    const c = await openCase({ priority: 'URGENT' });
    const rows = await stepRows(c.instanceId, 'C0');
    expect(rows.map((s) => `${s.medium}:${s.variant}`)).toEqual(['EMAIL:URGENT', 'WHATSAPP:URGENT']);
    expect((await stepRows(c.instanceId, 'C_L1')).map((s) => s.variant)).toEqual([abVariant(c.workerId, c.jobId, null), abVariant(c.workerId, c.jobId, null)]);
    await fireBoth(c.instanceId, 'C0', /^regua_c0_urgent_es_ar$/);
  });

  /** Sorteia o par (worker, vaga) até o hash dar a variante pedida — o A/B é determinístico (DF-16). */
  const pairWith = (want: 'A' | 'B') => {
    for (let i = 0; i < 200; i++) {
      const ids = { workerId: randomUUID(), jobId: randomUUID() };
      if (abVariant(ids.workerId, ids.jobId, null) === want) return ids;
    }
    throw new Error(`nenhum par com variante ${want} em 200 sorteios`);
  };

  it('E018 variante B: par cujo hash dá B → C0 e C-L1 gravados como B nos 2 meios e o template B é o que entra no outbox', async () => {
    const c = await openCase({ ids: pairWith('B') });
    for (const code of ['C0', 'C_L1']) expect((await stepRows(c.instanceId, code)).map((s) => `${s.medium}:${s.variant}`)).toEqual(['EMAIL:B', 'WHATSAPP:B']);
    await fireBoth(c.instanceId, 'C0', /^regua_c0_b_es_ar$/);
    const l1 = await fireBoth(c.instanceId, 'C_L1', /^regua_c_l1_b_es_ar$/);
    expect(l1).toBeTruthy();
  });

  it('variante A: par cujo hash dá A → C0 e C-L1 gravados como A e o template A é o que entra no outbox (a B acima não é a única)', async () => {
    const c = await openCase({ ids: pairWith('A') });
    for (const code of ['C0', 'C_L1']) expect((await stepRows(c.instanceId, code)).map((s) => `${s.medium}:${s.variant}`)).toEqual(['EMAIL:A', 'WHATSAPP:A']);
    await fireBoth(c.instanceId, 'C0', /^regua_c0_a_es_ar$/);
  });
});
