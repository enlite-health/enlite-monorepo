/**
 * Caracterização L3b (scheduler-service) — grupo AGENDA DO ENQUADRE (2 rotas; T280 nº 338 e 342; card #72, T283).
 *
 *   338 POST /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/participants/:participantId/remove   (tirar um convocado do evento)
 *   342 GET  /api/admin/vacancies/:vacancyId/enquadre-events/hosts/:hostId/free-slots                      (horários livres da entrevistadora)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o scheduler-service passar no mesmo teste: status, forma do corpo, efeito no banco.
 * HTTP real (listener numa porta efêmera, cadeia de verdade do `src/index.ts`: correlação → dbSession → auth mock → AuthMiddleware →
 * PermissionMiddleware com o engine LIGADO → rotas reais → controller real → serviços reais), Postgres real, nenhum mock de dado.
 *
 * Por que em processo e não no contêiner da API: o Google Calendar do contêiner de teste é o dublê `unavailable` (R-17: a agenda NÃO responde),
 * então o ramo de sucesso das duas rotas só existe com o dublê que responde. Mesmo desenho de `enquadre-052-eventos.e2e.test.ts`.
 *
 * Efeito para fora (stub): Google Calendar ([GCAL], classe P) → porta `AdmissionCalendarPort` com `FakeAdmissionCalendar` (o MESMO objeto que o
 * serviço usa, para o teste ler `created[]`, `attendeeUpdates[]` e `deleted[]`). Prova de 0 chamada real: (1) o setup do jest bloqueia terceiro
 * (`scripts/rede-bloqueada-em-teste.cjs`); (2) o último `describe` espia `net.Socket.connect` durante as rotas e exige que NENHUM destino seja
 * fora de loopback; (3) as asserções leem o dublê (`attendeeUpdates`), que só recebe se o código passou pela porta.
 * Massa sintética: e-mails `@example.test`, paciente "Ficticia Sobrenomeunico", prestadores "Ficticio NN"; nenhum texto clínico.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - 338 tirar o convocado devolve 200 com o evento INTEIRO (o mesmo corpo do GET do evento), não um recibo da remoção.
 *   - 338 os dois erros de estado (`PARTICIPANT_ALREADY_MARKED` e `EVENT_NOT_OPEN`) são 409, e o de participante inexistente é 404, todos com `code`
 *         estável; um participante de OUTRO evento da mesma vaga cai no mesmo 404 dos inexistentes.
 *   - 342 agenda ocupada, dia passado e dia sem expediente respondem 200 com lista VAZIA (nunca erro) — "fail-closed" que a tela lê como "sem horário".
 *   - 342 entrevistadora que não está no roster do país da vaga responde 422 `HOST_NOT_IN_ROSTER`, e `date` mal formado 400 `INVALID_PARAMS`.
 */
import net from 'net';
import { Pool } from 'pg';
import { DateTime } from 'luxon';
import { TENANT_E2E, tokenMock, montarAppDeFamilia, limparIamFixtures, grupoComCelulas, type AppDeFamilia } from './helpers/permissionFamilyHarness';
import { FakeAdmissionCalendar } from '../../src/modules/matching/infrastructure/doubles/FakeAdmissionCalendar';
import { FakeTactiqMcp, FakeTactiqOAuth } from '../../src/modules/matching/infrastructure/doubles/FakeTactiq';
import { insertInterviewHost, deleteInterviewHosts } from './helpers/interviewHostFixture';
import { completeWorkerProfile, cleanWorkerProfile } from './helpers/aptoWorkerFixture';

const DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const CAL_AR = 'cal-enquadre-ar-crl3b@example.test';
const HOST_OK = `ana.crl3b.${RUN}@example.test`;
const HOST_OCUPADO = `ocupado.crl3b.${RUN}@example.test`;
const UID = 'crl3b-ea-chefe';
const UID_LEITURA = 'crl3b-ea-leitura';
const GRUPO = `CRL3B EA Chefe ${RUN}`;
const GRUPO_LEITURA = `CRL3B EA Leitura ${RUN}`;
const CASE_NUMBER = 860000 + Math.floor(Math.random() * 9000);
const UUID_INEXISTENTE = '00000000-0000-4000-8000-00000000dead';

describe('L3b · scheduler · agenda do enquadre — 2 rotas (caracterização pela borda, Google Calendar dublê)', () => {
  let admin: Pool;
  let app: AppDeFamilia;
  let calendar: FakeAdmissionCalendar;
  let vacancyId: string;
  let outraVagaId: string;
  let patientId: string;
  let hostOkId: string;
  let hostOcupadoId: string;
  const workers: string[] = [];
  let seq = 0;
  let dayOffset = 20 + Math.floor(Math.random() * 200);
  const envAnterior: Record<string, string | undefined> = {};
  const setEnv = (k: string, v: string): void => {
    if (!(k in envAnterior)) envAnterior[k] = process.env[k];
    process.env[k] = v;
  };
  const tentativasDeRede: string[] = [];
  const connectOriginal = net.Socket.prototype.connect;

  const base = (v = vacancyId) => `/api/admin/vacancies/${v}/enquadre-events`;
  async function http(method: string, path: string, body?: unknown, uid: string | null = UID) {
    const res = await fetch(`${app.url}${path}`, {
      method,
      headers: { ...(uid ? { Authorization: tokenMock(uid, 'admin', 'AR') } : {}), 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
  }
  const nextStart = (): string => {
    dayOffset += 1;
    return DateTime.now().setZone('America/Argentina/Buenos_Aires').plus({ days: dayOffset }).set({ hour: 10, minute: 0, second: 0, millisecond: 0 }).toFormat("yyyy-LL-dd'T'HH:mm");
  };
  async function novoWorker(vaga = vacancyId): Promise<string> {
    seq += 1;
    const { rows } = await admin.query(
      `INSERT INTO workers (auth_uid, email, country, timezone, status, first_name_encrypted, last_name_encrypted, is_test)
       VALUES ($1, $2, 'AR', 'America/Argentina/Buenos_Aires', 'REGISTERED', 'cipher', 'cipher', true) RETURNING id`,
      [`crl3b-ea-${RUN}-${seq}`, `worker${seq}.crl3b.${RUN}@example.test`],
    );
    const id = rows[0].id as string;
    workers.push(id);
    await completeWorkerProfile(admin, id, 'validated');
    await admin.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'COMPLETED', 'talentum')`, [id, vaga]);
    return id;
  }
  const criar = (workerIds: string[], vaga = vacancyId) => http('POST', base(vaga), { hostId: hostOkId, startsAt: nextStart(), durationMinutes: 60, workerIds });
  const participantes = async (eventId: string) =>
    (await admin.query(`SELECT id, worker_id, released_at, release_kind FROM enquadre_event_participants WHERE event_id = $1 ORDER BY created_at`, [eventId])).rows as Array<{
      id: string; worker_id: string; released_at: Date | null; release_kind: string | null;
    }>;
  const emailDe = async (w: string) => (await admin.query(`SELECT email FROM workers WHERE id = $1`, [w])).rows[0].email as string;
  const disponiveis = async (): Promise<string[]> => {
    const res = await http('GET', `${base()}/available-workers`);
    expect(res.status).toBe(200);
    return (res.body.data.workers as Array<{ id: string }>).map((w) => w.id);
  };

  beforeAll(async () => {
    admin = new Pool({ connectionString: DATABASE_URL });
    await limparIamFixtures(admin, { uids: [UID, UID_LEITURA], grupos: [GRUPO, GRUPO_LEITURA] });
    setEnv('USE_MOCK_AUTH', 'true');
    setEnv('PERMISSION_ENGINE_ENABLED', 'true');
    setEnv('PERMISSION_ENFORCED_ROUTES', 'admin.vacancies');
    setEnv('PERMISSION_CACHE_TTL_MS', '0');
    setEnv('DATABASE_URL', DATABASE_URL);
    setEnv('ADMISSION_HOST_ROSTER_ENABLED', 'true');
    setEnv('ENQUADRE_CALENDAR_ID_AR', CAL_AR);
    setEnv('ENQUADRE_GUEST_POLICY', 'allowlist:example.test');

    await admin.query(`INSERT INTO users (firebase_uid, email, role, status, is_active, tenant_id) VALUES ($1,'crl3b-ea-chefe@e2e.local','admin','ACTIVE',true,$2)`, [UID, TENANT_E2E]);
    await admin.query(`INSERT INTO users (firebase_uid, email, role, status, is_active, tenant_id) VALUES ($1,'crl3b-ea-leitura@e2e.local','admin','ACTIVE',true,$2)`, [UID_LEITURA, TENANT_E2E]);
    await grupoComCelulas(admin, { nome: GRUPO_LEITURA, uid: UID_LEITURA, celulas: [['enquadre_event', 'read']] });
    await grupoComCelulas(admin, {
      nome: GRUPO,
      uid: UID,
      celulas: [['enquadre_event', 'read'], ['enquadre_event', 'create'], ['enquadre_event', 'update'], ['enquadre_result', 'update']],
    });

    patientId = (await admin.query(`INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'Ficticia', 'Sobrenomeunico', 'AR', true) RETURNING id`, [`crl3b-ea-${RUN}`])).rows[0].id;
    vacancyId = (await admin.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number) VALUES ($1, $2, 'SEARCHING', false, 'AR', true, $3) RETURNING id`,
      [`CRL3B EA ${RUN}`, patientId, CASE_NUMBER],
    )).rows[0].id;
    outraVagaId = (await admin.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number) VALUES ($1, $2, 'SEARCHING', false, 'AR', true, $3) RETURNING id`,
      [`CRL3B EA outra ${RUN}`, patientId, CASE_NUMBER + 1],
    )).rows[0].id;
    hostOkId = (await insertInterviewHost(admin, { email: HOST_OK, displayName: 'Entrevistadora Uno' })).id;
    hostOcupadoId = (await insertInterviewHost(admin, { email: HOST_OCUPADO, displayName: 'Entrevistadora Ocupada' })).id;
    await admin.query(`INSERT INTO tactiq_links (host_email, firebase_uid, status) VALUES ($1,$3,'linked'), ($2,$4,'linked')`, [HOST_OK, HOST_OCUPADO, `tq-ok-${RUN}`, `tq-oc-${RUN}`]);

    // Espia por CIMA do guard de rede do setup: registra o destino e deixa o guard decidir (ele destrói o socket de terceiro).
    (net.Socket.prototype as any).connect = function espiao(this: net.Socket, ...args: any[]) {
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      tentativasDeRede.push(String(first !== null && typeof first === 'object' ? first.host || 'localhost' : typeof args[1] === 'string' ? args[1] : 'localhost'));
      return (connectOriginal as any).apply(this, args);
    };

    calendar = new FakeAdmissionCalendar();
    app = await montarAppDeFamilia({
      enforcedRoutes: 'admin.vacancies',
      montarRotas: async ({ app: express, auth, permissions }) => {
        const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
        const { EnquadreEventService } = await import('../../src/modules/matching/application/EnquadreEventService');
        const { EnquadreEventMutations } = await import('../../src/modules/matching/application/EnquadreEventMutations');
        const { EnquadreEventController } = await import('../../src/modules/matching/interfaces/controllers/EnquadreEventController');
        const { createAdminEnquadreEventRoutes } = await import('../../src/modules/matching/interfaces/routes/adminEnquadreEventRoutes');
        const { interviewHostRepository } = await import('../../src/modules/matching/infrastructure/InterviewHostRepository');
        const { TactiqLinkService } = await import('../../src/modules/matching/application/TactiqLinkService');
        const { TactiqLinkRepository } = await import('../../src/modules/matching/infrastructure/TactiqLinkRepository');
        const { EnquadreSummaryDownload } = await import('../../src/modules/matching/application/EnquadreSummaryDownload');

        const pool = DatabaseConnection.getInstance().getPool();
        const tactiq = new TactiqLinkService({ repo: new TactiqLinkRepository(pool), oauth: new FakeTactiqOAuth(), mcp: new FakeTactiqMcp(), db: pool });
        const service = new EnquadreEventService({
          db: pool, calendar, hosts: interviewHostRepository, tactiq, decryptor: { decrypt: async () => 'Ficticio NN' },
          env: process.env, impersonateEmail: 'enlite@enlite.health', calendarRetryDelaysMs: [],
        });
        const mutations = new EnquadreEventMutations({
          db: pool, calendar, env: process.env, impersonateEmail: 'enlite@enlite.health',
          readEvent: (v, e, viewer) => service.getEvent(v, e, viewer),
          pubsub: { publish: async () => 'msg' } as never,
        });
        const download = new EnquadreSummaryDownload({
          db: pool,
          enc: { decrypt: async (c) => Buffer.from(c ?? '', 'base64').toString('utf8') },
          storageFactory: () => ({ getReadSignedUrl: async (path: string) => `https://storage.example.test/signed/${path}` }),
        });
        express.use('/api/admin', createAdminEnquadreEventRoutes(auth, permissions, new EnquadreEventController(service, mutations, download)));
      },
    });
  }, 60000);

  afterAll(async () => {
    (net.Socket.prototype as any).connect = connectOriginal;
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    for (const id of [vacancyId, outraVagaId].filter(Boolean)) {
      await admin.query(`DELETE FROM wja_contact_notes WHERE job_posting_id = $1`, [id]);
      await admin.query(`DELETE FROM encuadres WHERE job_posting_id = $1`, [id]);
      await admin.query(`DELETE FROM worker_job_applications WHERE job_posting_id = $1`, [id]);
      await admin.query(`DELETE FROM job_postings WHERE id = $1`, [id]);
    }
    await cleanWorkerProfile(admin, workers);
    if (workers.length) await admin.query(`DELETE FROM workers WHERE id = ANY($1)`, [workers]);
    if (patientId) await admin.query(`DELETE FROM patients WHERE id = $1`, [patientId]);
    await deleteInterviewHosts(admin, [HOST_OK, HOST_OCUPADO]);
    await admin.query(`DELETE FROM tactiq_links WHERE lower(host_email) = ANY($1)`, [[HOST_OK, HOST_OCUPADO]]);
    await limparIamFixtures(admin, { uids: [UID, UID_LEITURA], grupos: [GRUPO, GRUPO_LEITURA] });
    await admin.end();
    for (const [k, v] of Object.entries(envAnterior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('#338 POST …/enquadre-events/:eventId/participants/:participantId/remove', () => {
    it('200 devolve o evento inteiro, libera SÓ o removido (release_kind gravado), volta o prestador a disponível e reenvia a lista de convidados ao Google sem ele', async () => {
      const [a, b] = [await novoWorker(), await novoWorker()];
      const criado = await criar([a, b]);
      expect(criado.status).toBe(201);
      const eventId = criado.body.data.id as string;
      const pa = (criado.body.data.participants as Array<{ id: string; workerId: string }>).find((p) => p.workerId === a)!.id;
      const atualizacoesAntes = calendar.attendeeUpdates.length;

      const res = await http('POST', `${base()}/${eventId}/participants/${pa}/remove`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.id).toBe(eventId);
      expect(Object.keys(res.body.data).sort()).toEqual(Object.keys(criado.body.data).sort()); // LISTA: o mesmo corpo do evento, não um recibo
      expect((res.body.data.participants as Array<{ workerId: string }>).map((p) => p.workerId)).toEqual([b]);

      const linhas = await participantes(eventId);
      const removida = linhas.find((l) => l.worker_id === a)!;
      expect(removida.released_at).not.toBeNull();
      expect(removida.release_kind).toBe('removed');
      expect(linhas.find((l) => l.worker_id === b)!.released_at).toBeNull();
      expect(await disponiveis()).toContain(a);

      // Efeito para fora (no dublê): UMA atualização de convidados, e o e-mail do removido NÃO está nela.
      expect(calendar.attendeeUpdates).toHaveLength(atualizacoesAntes + 1);
      const enviada = calendar.attendeeUpdates[atualizacoesAntes].attendeeEmails;
      expect(enviada).toContain(await emailDe(b));
      expect(enviada).not.toContain(await emailDe(a));
    });

    it('404 ENQUADRE_PARTICIPANT_NOT_FOUND para participante inexistente e para participante de OUTRO evento (LISTA); nada muda', async () => {
      const a = await novoWorker();
      const criado = await criar([a]);
      const eventId = criado.body.data.id as string;
      const pa = criado.body.data.participants[0].id as string;
      const w2 = await novoWorker();
      const outro = await criar([w2]);
      const esperado = { success: false, error: 'Enquadre participant not found', code: 'ENQUADRE_PARTICIPANT_NOT_FOUND' };
      const inexistente = await http('POST', `${base()}/${eventId}/participants/${UUID_INEXISTENTE}/remove`);
      expect([inexistente.status, inexistente.body]).toEqual([404, esperado]);
      const alheio = await http('POST', `${base()}/${eventId}/participants/${outro.body.data.participants[0].id}/remove`);
      expect([alheio.status, alheio.body]).toEqual([404, esperado]);
      expect((await participantes(eventId)).map((p) => [p.id, p.released_at])).toEqual([[pa, null]]);
    });

    it('409 ENQUADRE_PARTICIPANT_ALREADY_MARKED quando o convocado já foi marcado (movido de coluna) — nada liberado', async () => {
      const a = await novoWorker();
      const criado = await criar([a]);
      const eventId = criado.body.data.id as string;
      const pa = criado.body.data.participants[0].id as string;
      expect((await http('PUT', `${base()}/${eventId}/participants/${pa}/move`, { column: 'SELECTED' })).status).toBe(200);
      const res = await http('POST', `${base()}/${eventId}/participants/${pa}/remove`);
      expect([res.status, res.body]).toEqual([409, { success: false, error: 'Participant already marked in this event', code: 'ENQUADRE_PARTICIPANT_ALREADY_MARKED' }]);
      expect((await participantes(eventId))[0].released_at).toBeNull();
    });

    it('409 ENQUADRE_EVENT_NOT_OPEN para evento cancelado; 404 para evento inexistente e para evento de OUTRA vaga', async () => {
      const a = await novoWorker();
      const criado = await criar([a]);
      const eventId = criado.body.data.id as string;
      const pa = criado.body.data.participants[0].id as string;
      expect((await http('POST', `${base()}/${eventId}/cancel`)).status).toBe(200);
      const cancelado = await http('POST', `${base()}/${eventId}/participants/${pa}/remove`);
      expect([cancelado.status, cancelado.body]).toEqual([409, { success: false, error: 'Enquadre event is not open', code: 'ENQUADRE_EVENT_NOT_OPEN' }]);

      const inexistente = await http('POST', `${base()}/${UUID_INEXISTENTE}/participants/${pa}/remove`);
      expect(inexistente.status).toBe(404);
      expect(inexistente.body.success).toBe(false);
      const outraVaga = await http('POST', `${base(outraVagaId)}/${eventId}/participants/${pa}/remove`);
      expect(outraVaga.status).toBe(404);
      expect(outraVaga.body.success).toBe(false);
    });

    it('400 INVALID_PARAMS para ids que não são UUID; 401 sem token; 403 `missing_cell` sem a célula enquadre_event:update — nada liberado', async () => {
      const a = await novoWorker();
      const criado = await criar([a]);
      const eventId = criado.body.data.id as string;
      const pa = criado.body.data.participants[0].id as string;
      const ruim = await http('POST', `${base()}/${eventId}/participants/nao-e-uuid/remove`);
      expect([ruim.status, ruim.body]).toEqual([400, { success: false, error: 'Invalid params', code: 'INVALID_PARAMS' }]);
      const semToken = await http('POST', `${base()}/${eventId}/participants/${pa}/remove`, undefined, null);
      expect(semToken.status).toBe(401);
      const semCelula = await http('POST', `${base()}/${eventId}/participants/${pa}/remove`, undefined, UID_LEITURA);
      expect(semCelula.status).toBe(403);
      expect(semCelula.body).toMatchObject({ code: 'missing_cell' });
      expect((await participantes(eventId))[0].released_at).toBeNull();
    });
  });

  // ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe('#342 GET …/enquadre-events/hosts/:hostId/free-slots', () => {
    const rota = (host: string, query: string, vaga = vacancyId) => `${base(vaga)}/hosts/${host}/free-slots?${query}`;
    const dia = (predicado: (d: DateTime) => boolean): string => {
      let d = DateTime.now().setZone('America/Argentina/Buenos_Aires').plus({ days: 25 });
      while (!predicado(d)) d = d.plus({ days: 1 });
      return d.toFormat('yyyy-LL-dd');
    };
    const util = (d: DateTime): boolean => d.weekday >= 2 && d.weekday <= 4; // terça a quinta
    const domingo = (d: DateTime): boolean => d.weekday === 7;

    it('200 com os horários de INÍCIO livres do dia útil futuro (`HH:mm`, ordenados, sem repetição) para a entrevistadora livre; a mesma chamada repetida devolve o mesmo', async () => {
      // Avança até um dia útil que a própria rota reconheça (o feriado é config do país): tenta até 14 dias.
      let data = dia(util);
      let res = await http('GET', rota(hostOkId, `date=${data}&durationMinutes=60`));
      for (let i = 0; i < 14 && res.status === 200 && res.body.data.length === 0; i += 1) {
        data = DateTime.fromFormat(data, 'yyyy-LL-dd').plus({ days: 1 }).toFormat('yyyy-LL-dd');
        if (!util(DateTime.fromFormat(data, 'yyyy-LL-dd'))) continue;
        res = await http('GET', rota(hostOkId, `date=${data}&durationMinutes=60`));
      }
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(['data', 'success']);
      expect(res.body.success).toBe(true);
      const slots = res.body.data as string[];
      expect(slots.length).toBeGreaterThan(0);
      for (const s of slots) expect(s).toMatch(/^\d{2}:\d{2}$/);
      expect([...slots].sort()).toEqual(slots);
      expect(new Set(slots).size).toBe(slots.length);
      const de_novo = await http('GET', rota(hostOkId, `date=${data}&durationMinutes=60`));
      expect(de_novo.body).toEqual(res.body);
      // Uma duração maior nunca ganha horários (cabe menos): o conjunto é subconjunto.
      const longa = await http('GET', rota(hostOkId, `date=${data}&durationMinutes=120`));
      expect(longa.status).toBe(200);
      for (const s of longa.body.data as string[]) expect(slots).toContain(s);
    });

    it('200 lista VAZIA (LISTA, nunca erro) para: agenda ocupada o dia todo, dia passado e domingo', async () => {
      const futuroUtil = dia(util);
      const ocupado = await http('GET', rota(hostOcupadoId, `date=${futuroUtil}&durationMinutes=60`));
      expect([ocupado.status, ocupado.body]).toEqual([200, { success: true, data: [] }]);
      const passado = await http('GET', rota(hostOkId, `date=2020-01-07&durationMinutes=60`));
      expect([passado.status, passado.body]).toEqual([200, { success: true, data: [] }]);
      const dom = await http('GET', rota(hostOkId, `date=${dia(domingo)}&durationMinutes=60`));
      expect([dom.status, dom.body]).toEqual([200, { success: true, data: [] }]);
    });

    it('400 INVALID_PARAMS para `date` mal formado/ausente, duração fora de 15–480 ou não numérica, hostId/vacancyId que não são UUID', async () => {
      const esperado = { success: false, error: 'Invalid params', code: 'INVALID_PARAMS' };
      for (const q of ['date=amanha&durationMinutes=60', 'durationMinutes=60', 'date=2030-01-07', 'date=2030-01-07&durationMinutes=14', 'date=2030-01-07&durationMinutes=481', 'date=2030-01-07&durationMinutes=x']) {
        const res = await http('GET', rota(hostOkId, q));
        expect([q, res.status, res.body]).toEqual([q, 400, esperado]);
      }
      expect((await http('GET', rota('nao-e-uuid', 'date=2030-01-07&durationMinutes=60'))).status).toBe(400);
      expect((await http('GET', rota(hostOkId, 'date=2030-01-07&durationMinutes=60', 'nao-e-uuid'))).status).toBe(400);
    });

    it('422 HOST_NOT_IN_ROSTER para entrevistadora fora do roster do país; 404 para vaga inexistente', async () => {
      const fora = await http('GET', rota(UUID_INEXISTENTE, `date=${dia(util)}&durationMinutes=60`));
      expect([fora.status, fora.body.success, fora.body.code]).toEqual([422, false, 'HOST_NOT_IN_ROSTER']);
      const semVaga = await http('GET', rota(hostOkId, `date=${dia(util)}&durationMinutes=60`, UUID_INEXISTENTE));
      expect(semVaga.status).toBe(404);
      expect(semVaga.body.success).toBe(false);
    });

    it('401 sem token; 403 `missing_cell` com só enquadre_event:read (a célula é create)', async () => {
      const q = `date=${dia(util)}&durationMinutes=60`;
      expect((await http('GET', rota(hostOkId, q), undefined, null)).status).toBe(401);
      const semCelula = await http('GET', rota(hostOkId, q), undefined, UID_LEITURA);
      expect(semCelula.status).toBe(403);
      expect(semCelula.body).toMatchObject({ code: 'missing_cell' });
    });
  });

  describe('prova de 0 chamada real', () => {
    it('nenhuma tentativa de conexão das duas rotas saiu de loopback (o guard do setup bloqueia terceiro; o Google respondeu pelo dublê)', () => {
      expect(tentativasDeRede.length).toBeGreaterThan(0); // a espiã estava de pé (as chamadas HTTP do próprio teste a usam)
      const externas = tentativasDeRede.filter((h) => !['localhost', '127.0.0.1', '::1'].includes(h));
      expect(externas).toEqual([]);
      expect(calendar.attendeeUpdates.length + calendar.created.length).toBeGreaterThan(0); // o dublê recebeu as chamadas
    });
  });
});
