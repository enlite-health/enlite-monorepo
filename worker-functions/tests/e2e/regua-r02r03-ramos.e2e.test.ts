/**
 * regua-r02r03-ramos.e2e.test.ts @integration — spec 123 T071 [E047–E052 E059–E068], banco REAL + API REAL (stack `regua123`, SUP-33/SUP-34).
 *
 * UM caso por ramo das Réguas 02 (cadastro pendente) e 03 (pré-screening), cada um com o seu AT e a sua vaga. Gatilhos sempre pela borda real:
 * `application.created` em `/api/internal/events/process`, o botão "Ligação feita" em `POST /api/admin/vacancies/:id/regua-signals/:id/resolve`
 * e a rota `/api/internal/regua/steps/:id/fire` (a task do Cloud Tasks).
 *   R02-1  T3 +24 h → sinal "Ligar"; sem ligação o F fica no teto T3 + 48 h e não sai antes da hora      [E047, E052, E050, E051]
 *   R02-2  "Ligação feita" → F adiantado para +24 h da ligação; F sai nos 2 meios e a R02 encerra          [E048, E050, E051]
 *   R02-3  cadastro completo fecha a R02 e abre a R03 — LACUNA (nenhum consumidor de worker.registration_completed) → it.failing [E049]
 *   R03-1  P-L3 +24 h variante A (só falta o questionário): WhatsApp e e-mail                               [E059, E062]
 *   R03-2  P-L3 variante B (falta documento) com a R02 FECHADA sai no WhatsApp                              [E060]
 *   R03-3  P-L3 variante B com a R02 ABERTA NÃO sai (o e-mail e o resto da R03 saem)                         [E061]
 *   R03-4  P-L4 +72 h nos 2 meios · R03-5 P-E +4 dias nos 2 meios e a R03 encerra                           [E063–E066]
 *   R03-6  +24 h → sinal "Contato do recrutador" · R03-7 +48 h → sinal "Bloqueados"                         [E067, E068]
 * O TEMPO: o relógio da API é o real e o Cloud Tasks é só log na stack; "o tempo chegou" = puxar o `due_at` GRAVADO para o passado e chamar a
 * rota `fire` (nunca sleep). O fuso é escolhido com hora local entre 10 h e 18 h (DF-10). Os `due_at` são conferidos contra aritmética simples
 * a partir de `started_at` (nada do ReguaClock).
 *
 * Side-effects: ZERO mensagem real. WhatsApp = linhas em `messaging_outbox` (a Twilio do stack aponta para 127.0.0.1 e o OutboxProcessor não
 * roda); e-mail = sink (`test-sink-*`). Massa SINTÉTICA (@example.test, sobrenome " QA"), sem PII real.
 *
 * Stack: ver o cabeçalho de regua-horarios.e2e.test.ts. `API_URL=http://localhost:8089 DATABASE_URL=postgresql://enlite_admin:enlite_password@[::1]:5434/enlite_e2e`
 * (NUNCA 127.0.0.1:5434, que aqui é um proxy do stg). Sabotagem que passa pela API exige `up -d --build api` (a API roda o código da imagem).
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, getMockToken, waitForBackend } from './helpers';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';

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
const RUN = Date.now().toString(36);
const TAG = `regua123-r02r03-${RUN}`;
const HOUR = 3_600_000;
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

type StepRow = { id: string; step_code: string; medium: string; variant: string; due_at: Date; status: string; skip_reason: string | null; outbox_id: string | null; email_message_id: string | null };
type Inst = { id: string; started_at: Date; ended_at: Date | null; end_reason: string | null; job_posting_id: string | null };
type Kind = 'incomplete' | 'complete' | 'completeWithEmptyUrl';
type Case = { workerId: string; jobId: string };

describe('régua 02 + 03 · ramos do cadastro pendente e do pré-screening (spec 123 T071) @integration', () => {
  const api = createApiClient();
  const tz = zoneInsideWindow();
  let pool: Pool;
  let patientId: string;
  let addressId: string;
  let auth: { headers: { Authorization: string } };
  let seq = 0;
  let grants: typeof import('./helpers/countryGrant');
  const cases: Case[] = [];

  // ---------- consultas ----------
  const instances = async (c: Case, regua: string): Promise<Inst[]> =>
    (await pool.query<Inst>(`SELECT id, started_at, ended_at, end_reason, job_posting_id FROM regua_instances WHERE worker_id = $1 AND regua = $2 ORDER BY started_at`, [c.workerId, regua])).rows;
  const only = async (c: Case, regua: string): Promise<Inst> => {
    const rows = await instances(c, regua);
    if (rows.length !== 1) throw new Error(`esperava 1 instância ${regua}, achei ${rows.length}`);
    return rows[0];
  };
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
  const media = async (instanceId: string, code: string) => (await stepRows(instanceId, code)).map((s) => s.medium);
  const signals = async (instanceId: string) =>
    (await pool.query<{ id: string; kind: string; resolution: string | null; resolved_at: Date | null }>(
      `SELECT id, kind, resolution, resolved_at FROM regua_recruiter_signals WHERE instance_id = $1 ORDER BY opened_at, id`, [instanceId],
    )).rows;
  const outboxOf = async (c: Case) =>
    (await pool.query<{ id: string; template_slug: string; status: string }>(`SELECT id, template_slug, status FROM messaging_outbox WHERE worker_id = $1 ORDER BY created_at`, [c.workerId])).rows;

  // ---------- gatilhos pela borda ----------
  const processEvent = async (event: string, payload: Record<string, unknown>) => {
    const { rows } = await pool.query<{ id: string }>(`INSERT INTO domain_events (event, payload) VALUES ($1, $2::jsonb) RETURNING id`, [event, JSON.stringify(payload)]);
    const res = await api.post('/api/internal/events/process', { message: { data: b64({ eventId: rows[0].id }) } }, SECRET);
    expect([200, 204]).toContain(res.status);
  };
  /** A postulação (a MESMA, reentregável): o handler decide R02 × R03 pela completude de AGORA (DF-17). */
  const applicationCreated = async (c: Case) => {
    const { rows: [a] } = await pool.query<{ id: string }>(`SELECT id FROM worker_job_applications WHERE worker_id = $1 AND job_posting_id = $2`, [c.workerId, c.jobId]);
    await processEvent('application.created', { applicationId: a.id, workerId: c.workerId, vacancyId: c.jobId, source: 'portal' });
  };
  const rawFire = (stepId: string) => api.post(`/api/internal/regua/steps/${stepId}/fire`, {}, SECRET);
  /** "O tempo chegou": puxa o `due_at` GRAVADO para o passado (nunca sleep) e dispara a rota que a Cloud Task chamaria. */
  const advanceAndFire = async (stepId: string) => {
    await pool.query(`UPDATE regua_steps SET due_at = LEAST(due_at, now() - interval '1 second') WHERE id = $1 AND status = 'SCHEDULED'`, [stepId]);
    expect((await rawFire(stepId)).status).toBe(204);
  };
  /** Dispara o passo nos meios pedidos e prova o efeito: WhatsApp = 1 linha no outbox (pending, nunca enviada); e-mail = id do sink. */
  async function fire(instanceId: string, code: string, slugRe: RegExp | null, mediums: Array<'WHATSAPP' | 'EMAIL'> = ['WHATSAPP', 'EMAIL']): Promise<void> {
    for (const medium of mediums) await advanceAndFire((await step(instanceId, code, medium)).id);
    for (const medium of mediums) {
      const s = await step(instanceId, code, medium);
      expect({ code, medium, status: s.status, skip: s.skip_reason }).toEqual({ code, medium, status: 'QUEUED', skip: null });
      if (medium === 'EMAIL') expect(s.email_message_id).toMatch(/^test-sink-/);
      else {
        const [row] = (await pool.query<{ template_slug: string; status: string }>(`SELECT template_slug, status FROM messaging_outbox WHERE id = $1`, [s.outbox_id])).rows;
        expect(row.template_slug).toMatch(slugRe as RegExp);
        expect(row.status).toBe('pending'); // nada saiu: o OutboxProcessor não roda na stack
      }
    }
  }

  /** AT + vaga viva + candidatura. `incomplete` = sem documento (o dono da completude diz que falta); `complete` = tudo; `completeWithEmptyUrl` = o dono
   * da completude testa só `IS NOT NULL` e a régua testa "preenchido": URL '' do antecedente deixa o cadastro completo E o item pendente (R03 variante B). */
  async function newCase(kind: Kind): Promise<Case> {
    seq += 1;
    const workerId = randomUUID();
    const jobId = randomUUID();
    const { rows: [vn] } = await pool.query<{ vn: string }>("SELECT nextval('job_postings_vacancy_number_seq') AS vn");
    await pool.query(
      `INSERT INTO job_postings (id, vacancy_number, case_number, title, description, status, patient_id, patient_address_id, country, is_draft, is_test, social_short_links, timezone, schedule)
       VALUES ($1, $2, $3, $4, '', 'SEARCHING', $5, $6, 'AR', false, false, '{"site": "https://enl.example.test/x"}'::jsonb, $7, $8::jsonb)`,
      [jobId, parseInt(vn.vn, 10), 99123900 + seq, `${TAG} vaga ${seq}`, patientId, addressId, tz,
        JSON.stringify([{ dayOfWeek: 1, startTime: '08:00', endTime: '14:00' }, { dayOfWeek: 3, startTime: '08:00', endTime: '14:00' }])],
    );
    await pool.query(
      `INSERT INTO workers (id, auth_uid, email, phone, country, timezone, status, occupation, is_test, lgpd_consent_at, first_name_encrypted, last_name_encrypted)
       VALUES ($1, $2, $3, $4, 'AR', $5, 'REGISTERED', 'AT', false, now(), $6, $7)`,
      [workerId, `uid-${TAG}-${seq}`, `at.${TAG}.${seq}@example.test`, `+54911${String(Date.now()).slice(-7)}${seq}`, tz, enc('Ficticia'), enc('Teste')],
    );
    await pool.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'portal')`, [workerId, jobId]);
    const c: Case = { workerId, jobId };
    cases.push(c);
    if (kind !== 'incomplete') await completeProfile(c, kind);
    return c;
  }
  async function completeProfile(c: Case, kind: 'complete' | 'completeWithEmptyUrl'): Promise<void> {
    await completeWorkerProfile(pool, c.workerId, 'validated');
    if (kind === 'completeWithEmptyUrl') await pool.query(`UPDATE worker_documents SET criminal_record_url = '' WHERE worker_id = $1`, [c.workerId]);
    const { rows: [m] } = await pool.query<{ missing: string[] }>(`SELECT fn_worker_missing_fields($1) AS missing`, [c.workerId]);
    expect(m.missing).toEqual([]); // o dono da completude diz "completo" — senão a postulação iria para a R02, não para a R03
  }
  /** Abre a R03 pela postulação de um AT completo; devolve a instância. */
  const openR03 = async (kind: 'complete' | 'completeWithEmptyUrl'): Promise<{ c: Case; r03: Inst }> => {
    const c = await newCase(kind);
    await applicationCreated(c);
    return { c, r03: await only(c, 'R03_PRESCREENING') };
  };
  /** Abre a R02 pela postulação de um AT incompleto; devolve a instância e a hora do T1 (== started_at: dentro da janela). */
  const openR02 = async (): Promise<{ c: Case; r02: Inst }> => {
    const c = await newCase('incomplete');
    await applicationCreated(c);
    const r02 = await only(c, 'R02_PENDING_PROFILE');
    expect(r02.job_posting_id).toBeNull(); // uma por AT
    expect(await instances(c, 'R03_PRESCREENING')).toHaveLength(0);
    return { c, r02 };
  };
  /** O T3 vence (a Cloud Task chama `fire`): puxa o `due_at` do T3 para 1 h atrás — a âncora do teto de 48 h — e devolve o sinal "Ligar" aberto. */
  async function t3Fires(r02: Inst): Promise<{ t3DueAt: Date; signalId: string }> {
    const t3 = await step(r02.id, 'T3', 'TIMER');
    near(t3.due_at, +r02.started_at + 24 * HOUR); // E047: T3 = T1 + 24 h
    await pool.query(`UPDATE regua_steps SET due_at = now() - interval '1 hour' WHERE id = $1`, [t3.id]);
    expect((await rawFire(t3.id)).status).toBe(204);
    const after = await step(r02.id, 'T3', 'TIMER');
    expect(after.status).toBe('FIRED');
    const open = (await signals(r02.id)).filter((s) => !s.resolved_at);
    expect(open.map((s) => s.kind)).toEqual(['CALL_PROFILE']); // o card ganha o "Ligar"; o AT não recebe mensagem do T3
    return { t3DueAt: after.due_at, signalId: open[0].id };
  }

  async function wipe(c: Case): Promise<void> {
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = $1`, [c.workerId]);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = $1`, [c.workerId]); // passos e sinais caem em CASCADE
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = $1`, [c.workerId]);
    await pool.query(`DELETE FROM worker_job_application_stage_history WHERE application_id IN (SELECT id FROM worker_job_applications WHERE worker_id = $1)`, [c.workerId]).catch(() => undefined);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = $1`, [c.workerId]);
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [c.jobId]);
    await cleanWorkerProfile(pool, [c.workerId]);
    await pool.query(`DELETE FROM workers WHERE id = $1`, [c.workerId]);
  }

  beforeAll(async () => {
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    // SUP-34: este teste faz DELETE por id; só roda contra o banco da stack.
    const { rows: [db] } = await pool.query<{ d: string }>('SELECT current_database() AS d');
    if (db.d !== 'enlite_e2e') throw new Error(`banco inesperado: ${db.d} (esperado enlite_e2e)`);
    // O grant de países do helper lê DATABASE_URL no import (setup.ts, antes do `?host=` desta suíte; o `pg` não resolve `[::1]`): usa uma cópia nova do módulo.
    jest.isolateModules(() => { grants = require('./helpers/countryGrant'); });
    const adminUid = `regua123-r02r03-admin-${RUN}`;
    await grants.grantDefaultCountries(adminUid, { force: true });
    auth = { headers: { Authorization: `Bearer ${await getMockToken(api, { uid: adminUid, email: `regua123-r02r03-${RUN}@e2e.local`, role: 'admin', countryGrant: false })}` } };
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status, case_number, service_type, service_start_date)
       VALUES ($1, 'Ficticia', 'Sobrenomeunico QA', 'AR', 'ACTIVE', $2, ARRAY['AT'], DATE '2027-02-01') RETURNING id`, [TAG, 99123890 + Math.floor(Math.random() * 9)],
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
    await pool.end();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().getPool().end().catch(() => undefined);
  });

  // ---------- Régua 02 ----------
  it('E047 E052 E050 E051 sem "Ligação feita": T3 (+24 h) abre o sinal "Ligar"; o F fica no teto T3 + 48 h, não sai antes e, na hora, sai nos 2 meios e a R02 encerra', async () => {
    const { c, r02 } = await openR02();
    const { t3DueAt } = await t3Fires(r02);
    const f = await stepRows(r02.id, 'F');
    expect(f.map((s) => `${s.medium}:${s.status}`)).toEqual(['EMAIL:SCHEDULED', 'WHATSAPP:SCHEDULED']);
    for (const s of f) near(s.due_at, +t3DueAt + 48 * HOUR); // SUP-3: 24 h para ligar + 24 h sem retorno

    for (const s of f) expect((await rawFire(s.id)).status).toBe(204); // a task chega ANTES da hora: não envia nada
    expect((await stepRows(r02.id, 'F')).map((s) => s.status)).toEqual(['SCHEDULED', 'SCHEDULED']);
    expect((await outboxOf(c)).filter((o) => /^regua_f_/.test(o.template_slug))).toEqual([]);
    expect((await instances(c, 'R02_PENDING_PROFILE'))[0].ended_at).toBeNull();

    await fire(r02.id, 'F', /^regua_f_es_ar$/); // E050 WhatsApp + E051 e-mail
    const end = await only(c, 'R02_PENDING_PROFILE');
    expect(end.end_reason).toBe('SEQUENCE_FINISHED');
  });

  it('E048 E050 E051 com "Ligação feita": o botão (rota admin) adianta o F para +24 h da ligação, antes do teto de 48 h; o F sai nos 2 meios e a R02 encerra', async () => {
    const { c, r02 } = await openR02();
    const { t3DueAt, signalId } = await t3Fires(r02);
    const ceiling = +t3DueAt + 48 * HOUR;
    for (const s of await stepRows(r02.id, 'F')) near(s.due_at, ceiling);

    const before = Date.now();
    const res = await api.post(`/api/admin/vacancies/${c.jobId}/regua-signals/${signalId}/resolve`, { resolution: 'CALL_DONE' }, auth);
    expect(res.status).toBe(200);
    const [sig] = await signals(r02.id);
    expect({ resolution: sig.resolution, resolved: sig.resolved_at !== null }).toEqual({ resolution: 'CALL_DONE', resolved: true });

    const f = await stepRows(r02.id, 'F');
    expect(f.map((s) => `${s.medium}:${s.status}`)).toEqual(['EMAIL:SCHEDULED', 'WHATSAPP:SCHEDULED']);
    for (const s of f) {
      near(s.due_at, before + 24 * HOUR, 15_000); // 24 h depois da ligação
      expect(+s.due_at).toBeLessThan(ceiling - 20 * HOUR); // e muito antes do teto
    }
    await fire(r02.id, 'F', /^regua_f_es_ar$/);
    expect((await only(c, 'R02_PENDING_PROFILE')).end_reason).toBe('SEQUENCE_FINISHED');
  });

  // LACUNA MEDIDA na T067 (6b): NINGUÉM consome `worker.registration_completed` na régua (DF-17 / E049: fecha a R02 e abre a R03 em todas as vagas).
  // O `it.failing` afirma o comportamento DESEJADO e hoje falha; quando o consumidor existir ele fica vermelho e deve virar `it`.
  it.failing('E049 [LACUNA] cadastro completo (worker.registration_completed) encerra a R02 por STOPPED_BY_EVENT e abre a R03 da vaga', async () => {
    const { c, r02 } = await openR02();
    await completeProfile(c, 'complete');
    await processEvent('worker.registration_completed', { workerId: c.workerId });
    expect((await only(c, 'R02_PENDING_PROFILE')).end_reason).toBe('STOPPED_BY_EVENT');
    expect((await stepRows(r02.id)).filter((s) => s.status === 'SCHEDULED')).toEqual([]);
    expect(await instances(c, 'R03_PRESCREENING')).toHaveLength(1);
  });

  // ---------- Régua 03 ----------
  it('E059 E062 P-L3 +24 h variante A (falta só o questionário): WhatsApp e e-mail', async () => {
    const { r03 } = await openR03('complete');
    const wa = await step(r03.id, 'P_L3', 'WHATSAPP');
    expect(wa.variant).toBe('A');
    near(wa.due_at, +r03.started_at + 24 * HOUR);
    near((await step(r03.id, 'P_L3', 'EMAIL')).due_at, +r03.started_at + 24 * HOUR);
    await fire(r03.id, 'P_L3', /^regua_p_l3_a_es_ar$/);
  });

  it('E060 P-L3 variante B (falta documento) com a Régua 02 FECHADA: sai no WhatsApp com o item pendente', async () => {
    const c = await newCase('incomplete');
    await applicationCreated(c);
    const r02 = await only(c, 'R02_PENDING_PROFILE');
    await pool.query(`UPDATE regua_instances SET ended_at = now(), end_reason = 'SEQUENCE_FINISHED' WHERE id = $1`, [r02.id]); // a R02 já fechou (F enviado)
    await completeProfile(c, 'completeWithEmptyUrl');
    await applicationCreated(c); // a MESMA postulação reentregue: agora completa → R03

    const r03 = await only(c, 'R03_PRESCREENING');
    const wa = await step(r03.id, 'P_L3', 'WHATSAPP');
    expect(wa.variant).toBe('B');
    near(wa.due_at, +r03.started_at + 24 * HOUR);
    await fire(r03.id, 'P_L3', /^regua_p_l3_b_es_ar$/, ['WHATSAPP']);
    const out = (await outboxOf(c)).filter((o) => /^regua_p_l3_/.test(o.template_slug));
    expect(out.map((o) => o.template_slug)).toEqual(['regua_p_l3_b_es_ar']);
  });

  it('E061 P-L3 variante B NÃO sai com a Régua 02 ABERTA: nenhum P-L3 de WhatsApp na R03; e-mail, P0, P-L4 e P-E seguem', async () => {
    const c = await newCase('incomplete');
    await applicationCreated(c);
    await completeProfile(c, 'completeWithEmptyUrl'); // completa, mas o evento de cadastro completo não chegou (E049): a R02 segue aberta
    await applicationCreated(c);

    expect((await only(c, 'R02_PENDING_PROFILE')).ended_at).toBeNull();
    const r03 = await only(c, 'R03_PRESCREENING');
    expect(await media(r03.id, 'P_L3')).toEqual(['EMAIL']); // nada de WhatsApp (nem A, nem B)
    for (const code of ['P0', 'P_L1', 'P_L2', 'P_L4', 'P_E']) expect(await media(r03.id, code)).toEqual(['EMAIL', 'WHATSAPP']);
    await fire(r03.id, 'P_L3', null, ['EMAIL']);
    expect((await outboxOf(c)).filter((o) => /^regua_p_l3_/.test(o.template_slug))).toEqual([]);
  });

  it('E063 E064 P-L4 +72 h: WhatsApp e e-mail', async () => {
    const { r03 } = await openR03('complete');
    for (const m of ['WHATSAPP', 'EMAIL']) near((await step(r03.id, 'P_L4', m)).due_at, +r03.started_at + 72 * HOUR);
    await fire(r03.id, 'P_L4', /^regua_p_l4_es_ar$/);
  });

  it('E065 E066 P-E +4 dias: WhatsApp e e-mail; ao sair, a R03 encerra', async () => {
    const { c, r03 } = await openR03('complete');
    for (const m of ['WHATSAPP', 'EMAIL']) near((await step(r03.id, 'P_E', m)).due_at, +r03.started_at + 96 * HOUR);
    await fire(r03.id, 'P_E', /^regua_p_e_es_ar$/);
    expect((await only(c, 'R03_PRESCREENING')).end_reason).toBe('SEQUENCE_FINISHED');
  });

  it('E067 +24 h sem concluir → o timer vence e abre o sinal "Contato do recrutador" (CALL_PRESCREENING), sem mensagem ao AT', async () => {
    const { c, r03 } = await openR03('complete');
    const t = await step(r03.id, 'P_SIG_24H', 'TIMER');
    near(t.due_at, +r03.started_at + 24 * HOUR);
    const before = (await outboxOf(c)).length;
    await advanceAndFire(t.id);
    expect((await step(r03.id, 'P_SIG_24H', 'TIMER')).status).toBe('FIRED');
    expect((await signals(r03.id)).filter((s) => !s.resolved_at).map((s) => s.kind)).toEqual(['CALL_PRESCREENING']);
    expect((await outboxOf(c)).length).toBe(before);
  });

  it('E068 +48 h sem concluir → o timer vence e abre o sinal "Bloqueados" (BLOCKED_PRESCREENING), sem mensagem ao AT', async () => {
    const { c, r03 } = await openR03('complete');
    const t = await step(r03.id, 'P_SIG_48H', 'TIMER');
    near(t.due_at, +r03.started_at + 48 * HOUR);
    const before = (await outboxOf(c)).length;
    await advanceAndFire(t.id);
    expect((await step(r03.id, 'P_SIG_48H', 'TIMER')).status).toBe('FIRED');
    expect((await signals(r03.id)).filter((s) => !s.resolved_at).map((s) => s.kind)).toEqual(['BLOCKED_PRESCREENING']);
    expect((await outboxOf(c)).length).toBe(before);
  });
});
