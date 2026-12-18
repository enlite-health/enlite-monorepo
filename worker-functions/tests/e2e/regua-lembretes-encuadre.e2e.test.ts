/**
 * regua-lembretes-encuadre.e2e.test.ts @integration — spec 123 T059 (E087 E088 E089 E090 E091), banco REAL + API REAL (stack `regua123`).
 *
 * O S2 nasce pela rota real de eventos do pré-screening (veredito QUALIFIED). A escolha do horário roda pelos MESMOS casos de uso da API
 * (`ChooseEncuadreSlotUseCase` + `EnquadreEventService` com o dublê do Calendar), mas com o RELÓGIO da régua fixado a 48 h / 10 h do
 * encuadre: a "distância até o encuadre" é o que decide os lembretes, e o relógio da API não é controlável de fora.
 * Lembretes: S4 −24 h só se o encuadre foi marcado com MAIS de 24 h; S4 −15 min sempre; os dois no horário do encuadre, sem janela 8–21 h (SUP-30).
 *
 * Onde mora a regra "> 24 h": `src/modules/regua/domain/regua04Encuadre.ts` (`chosen`, `dayBefore > ctx.now`), NÃO no `HandleReguaEventUseCase.ts`
 * (que só repassa o SLOT_CHOSEN à máquina em `reguaMachines.ts`). A sabotagem da T059 se faz nessa linha do domínio: o caso 10 h fica VERMELHO.
 *
 * Stack: `docker compose -p regua123 -f docker-compose.yml -f docker-compose.test.yml -f docker-compose.regua123-ports.yml up -d postgres api` (SEM o override a API usa o Calendar que falha e a rota devolve 500);
 * `API_URL=http://localhost:8089 DATABASE_URL=postgresql://enlite_admin:enlite_password@localhost:5434/enlite_e2e`.
 *
 * Side-effects: nada sai (scheduler = dublê em memória; Twilio do outbox = 127.0.0.1; SendGrid = sink; Calendar/Meet = dublê).
 * Massa SINTÉTICA (e-mails @example.test, sobrenome " QA"), sem PII real.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createApiClient, waitForBackend } from './helpers';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { HandleReguaEventUseCase } from '../../src/modules/regua/application/HandleReguaEventUseCase';
import { ChooseEncuadreSlotUseCase } from '../../src/modules/regua/application/ChooseEncuadreSlotUseCase';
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
const RUN = Date.now().toString(36);
const HOST_EMAIL = `recrutadora.regua123l.${RUN}@example.test`;
const BA = 'America/Argentina/Buenos_Aires';
const HOUR = 3600_000;
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

type At = 'h48' | 'h10' | 'presente';
const ATS: At[] = ['h48', 'h10', 'presente'];
const CHOICE: Record<At, 1 | 2 | 3> = { h48: 1, h10: 2, presente: 3 }; // horários distintos: um AT não toma o horário do outro

describe('régua · lembretes do encuadre a partir do evento criado (spec 123 T059) @integration', () => {
  const api = createApiClient();
  let pool: Pool;
  let repo: PgReguaRepository;
  let events: HandleReguaEventUseCase;
  let choose: ChooseEncuadreSlotUseCase;
  let nowMs = Date.now();
  const wid = {} as Record<At, string>;
  const sid = {} as Record<At, string>;
  const startsAt = {} as Record<At, Date>;
  let jobId: string;
  let hostUid: string;
  let patientId: string;
  let minute = 0;

  const deliver = async (at: At, type: 'COMPLETED' | 'ANALYZED') => {
    const e = {
      eventId: randomUUID(), type, sessionId: sid[at], workerId: wid[at], jobPostingId: jobId,
      verdict: type === 'ANALYZED' ? 'QUALIFIED' : null, score: type === 'ANALYZED' ? 7.5 : null, source: 'engine',
      occurredAt: new Date(Date.UTC(2026, 0, 1, 10, (minute += 1))).toISOString(),
    };
    const res = await api.post('/api/internal/prescreening/events', { message: { data: b64(e), messageId: '1' }, subscription: 'sub' }, SECRET);
    if (res.status !== 200) {
      // 500 aqui = API sem o Calendar/Meet dublê (stack subido sem docker-compose.regua123-ports.yml: ADMISSION_CALENDAR_DOUBLE=unavailable do test.yml)
      throw new Error(`rota de eventos do pré-screening devolveu ${res.status} (esperado 200); suba a API com -f docker-compose.regua123-ports.yml (ADMISSION_EXTERNALS=fake)`);
    }
  };
  const instanceOf = async (at: At) => {
    const [i] = await repo.findOpenInstances({ workerId: wid[at], regua: 'R04_ENCUADRE', jobPostingId: jobId });
    return i;
  };
  const instanceId = async (at: At): Promise<string> =>
    (await pool.query(`SELECT id FROM regua_instances WHERE worker_id = $1 AND job_posting_id = $2 AND regua = 'R04_ENCUADRE'`, [wid[at], jobId])).rows[0].id;
  const stepsOf = async (at: At, like: string) =>
    (await pool.query<{ step_code: string; medium: string; status: string; due_at: Date }>(
      `SELECT step_code, medium, status, due_at FROM regua_steps WHERE instance_id = $1 AND step_code LIKE $2 ORDER BY step_code, medium`, [await instanceId(at), like])).rows;
  /** O AT escolhe o horário com o relógio da régua `hoursBefore` antes do encuadre que a própria escolha cria. */
  async function pickWith(at: At, hoursBefore: number): Promise<void> {
    const [s2] = (await pool.query<{ offered_slots: Date[] }>(
      `SELECT offered_slots FROM regua_steps WHERE instance_id = $1 AND step_code = 'S2' AND medium = 'WHATSAPP'`, [await instanceId(at)])).rows;
    startsAt[at] = s2.offered_slots[CHOICE[at] - 1];
    nowMs = +startsAt[at] - hoursBefore * HOUR;
    expect(await choose.pick(await instanceOf(at), CHOICE[at])).toBe(true);
  }

  beforeAll(async () => {
    process.env.DATABASE_URL ??= DATABASE_URL; // o interviewHostRepository usa o singleton do banco, que só lê o ambiente
    await waitForBackend(api);
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PgReguaRepository(pool);
    const clock = { now: () => new Date(nowMs) };
    const service = new EnquadreEventService({
      db: pool, calendar: new FakeAdmissionCalendar(), hosts: interviewHostRepository,
      tactiq: new TactiqLinkService({ repo: new TactiqLinkRepository(pool), oauth: new FakeTactiqOAuth(), mcp: new FakeTactiqMcp(), db: pool }),
      decryptor: { decrypt: async () => 'Ficticio NN' }, impersonateEmail: 'enlite@enlite.health', calendarRetryDelaysMs: [],
      env: { ENQUADRE_CALENDAR_ID_AR: 'cal-enq-ar-regua123@example.test', ENQUADRE_GUEST_POLICY: 'allowlist:example.test' },
    });
    events = new HandleReguaEventUseCase({ repo, scheduler: { schedule: async () => undefined, cancel: async () => undefined }, clock, facts: new PgReguaFactsReader(pool) });
    // o horário livre/tomado é visto no tempo REAL (a agenda é do mundo); só a régua mede "quanto falta" pelo relógio fixado
    choose = new ChooseEncuadreSlotUseCase({ repo, slots: createReguaSlotsProvider({ db: pool, enquadre: service, clock: { now: () => new Date() } }), events });

    const host = await insertInterviewHost(pool, { email: HOST_EMAIL, displayName: 'Recrutadora QA' });
    hostUid = host.uid as string;
    await pool.query(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ($1, $2, 'linked')`, [HOST_EMAIL, hostUid]);
    patientId = (await pool.query(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'Ficticia', 'Sobrenomeunico QA', 'AR', false) RETURNING id`, [`regua123-t059-${RUN}`],
    )).rows[0].id;
    jobId = (await pool.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number, timezone, assignee_uid)
       VALUES ($1, $2, 'SEARCHING', false, 'AR', false, $3, $4, $5) RETURNING id`,
      [`REGUA123 T059 ${RUN}`, patientId, 920000 + Math.floor(Math.random() * 70000), BA, hostUid],
    )).rows[0].id;
    let n = 0;
    for (const at of ATS) {
      n += 1;
      sid[at] = randomUUID();
      wid[at] = (await pool.query(
        `INSERT INTO workers (auth_uid, email, phone, country, timezone, status, is_test, lgpd_consent_at)
         VALUES ($1, $2, $3, 'AR', $4, 'REGISTERED', false, now()) RETURNING id`,
        [`regua123t059_${RUN}_${at}`, `at.${at}.${RUN}@example.test`, `+54111${String(Date.now()).slice(-6)}${n}`, BA],
      )).rows[0].id;
      await completeWorkerProfile(pool, wid[at], 'validated');
      await pool.query(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'COMPLETED', 'talentum')`, [wid[at], jobId],
      );
      await deliver(at, 'COMPLETED');
      await deliver(at, 'ANALYZED'); // QUALIFIED → o S2 nasce com os 3 horários do recrutador
    }
  }, 120000);

  afterAll(async () => {
    const w = Object.values(wid);
    await pool.query(`DELETE FROM messaging_outbox WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM regua_instances WHERE worker_id = ANY($1::uuid[])`, [w]); // passos e sinais caem em CASCADE
    await pool.query(`DELETE FROM prescreening_event_receipt WHERE session_id = ANY($1::uuid[])`, [Object.values(sid)]).catch(() => undefined);
    await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1::text[])`, [w]);
    await pool.query(`DELETE FROM wja_contact_notes WHERE job_posting_id = $1`, [jobId]);
    await pool.query(`DELETE FROM encuadres WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM worker_job_applications WHERE worker_id = ANY($1::uuid[])`, [w]);
    await pool.query(`DELETE FROM job_postings WHERE id = $1`, [jobId]); // eventos e participações caem em CASCADE
    await cleanWorkerProfile(pool, w);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [w]);
    if (patientId) await pool.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    await pool.query(`DELETE FROM tactiq_links WHERE lower(host_email) = lower($1)`, [HOST_EMAIL]);
    await deleteInterviewHosts(pool, [HOST_EMAIL]);
    await pool.end();
  });

  it('encuadre a 48 h: S4 −24 h e −15 min nos 2 meios, due_at exato no horário do evento criado (E087 E088 E090 E091)', async () => {
    await pickWith('h48', 48);
    const [ev] = (await pool.query<{ starts_at: Date }>(`SELECT starts_at FROM enquadre_events WHERE id IN (SELECT event_id FROM enquadre_event_participants WHERE worker_id = $1)`, [wid.h48])).rows;
    expect(+ev.starts_at).toBe(+startsAt.h48); // o lembrete segue o evento que foi de fato criado
    const rows = (await stepsOf('h48', 'S4\\_%')).map((s) => [s.step_code, s.medium, s.status, +s.due_at]);
    expect(rows).toEqual([
      ['S4_15M', 'EMAIL', 'SCHEDULED', +startsAt.h48 - 15 * 60_000], ['S4_15M', 'WHATSAPP', 'SCHEDULED', +startsAt.h48 - 15 * 60_000],
      ['S4_24H', 'EMAIL', 'SCHEDULED', +startsAt.h48 - 24 * HOUR], ['S4_24H', 'WHATSAPP', 'SCHEDULED', +startsAt.h48 - 24 * HOUR],
    ]);
  });

  it('encuadre a 10 h: só o S4 −15 min sai; o −24 h não nasce (E089)', async () => {
    await pickWith('h10', 10);
    const rows = (await stepsOf('h10', 'S4\\_%')).map((s) => [s.step_code, s.medium, +s.due_at]);
    expect(rows).toEqual([['S4_15M', 'EMAIL', +startsAt.h10 - 15 * 60_000], ['S4_15M', 'WHATSAPP', +startsAt.h10 - 15 * 60_000]]);
  });

  it('presença medida "present" depois do lembrete agendado: a R04 termina e não abre S4B (E089)', async () => {
    await pickWith('presente', 48);
    const instance = await instanceOf('presente');
    nowMs = +startsAt.presente + HOUR; // a presença é medida DEPOIS do encuadre (e depois do started_at da instância)
    await events.execute({ regua: 'R04_ENCUADRE', workerId: wid.presente, jobPostingId: jobId, event: { type: 'ATTENDANCE', attendance: 'present', slots: [] } });
    const { rows: [end] } = await pool.query<{ end_reason: string | null }>(`SELECT end_reason FROM regua_instances WHERE id = $1`, [instance.id]);
    expect(end.end_reason).toBe('SEQUENCE_FINISHED');
    expect(await stepsOf('presente', 'S4B%')).toEqual([]);
  });
});
