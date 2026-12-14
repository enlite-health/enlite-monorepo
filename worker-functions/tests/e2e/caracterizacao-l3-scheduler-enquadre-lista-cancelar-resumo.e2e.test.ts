/**
 * Caracterização L3 (scheduler-service) — grupo ENQUADRE: LISTA, CANCELAR, CONVOCAR E RESUMO (4 rotas; card #72, T283).
 *
 *   GET  /api/admin/enquadre-events                                                         (lista GLOBAL de enquadres, cross-vaga)
 *   POST /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/cancel                    (cancelar o evento)
 *   POST /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/participants              (convocar mais prestadores)
 *   GET  /api/admin/vacancies/:vacancyId/enquadre-events/:eventId/summary/url               (URL assinada do PDF de resumo)
 *
 * Congela o que as rotas FAZEM HOJE no monólito, para o scheduler-service passar no mesmo teste: status, forma do corpo, efeito no banco.
 * HTTP real (listener numa porta efêmera, cadeia de verdade do `src/index.ts`: correlação → dbSession → auth mock → AuthMiddleware →
 * PermissionMiddleware com o engine LIGADO → rotas reais → controller real → serviços reais), Postgres real, nenhum mock de dado.
 *
 * Por que em processo e não no contêiner da API: o Google Calendar do contêiner de teste é o dublê `unavailable` (R-17), então o ramo de
 * sucesso de cancelar/convocar só existe com o dublê que responde. Mesmo desenho de `caracterizacao-l3b-scheduler-enquadre-agenda`.
 *
 * Efeito para fora (stub na porta): Google Calendar ([GCAL]) → porta `AdmissionCalendarPort` com `FakeAdmissionCalendar` (o MESMO objeto que
 * o serviço usa, para o teste ler `created[]`, `attendeeUpdates[]` e `deleted[]`); armazenamento do PDF → `storageFactory` que só monta a URL
 * (nada é lido do bucket). Prova de 0 chamada real: (1) o setup do jest bloqueia terceiro (`scripts/rede-bloqueada-em-teste.cjs`); (2) o
 * último `describe` espia `net.Socket.connect` durante as rotas e exige que NENHUM destino seja fora de loopback; (3) as asserções leem o
 * dublê, que só recebe se o código passou pela porta. Massa sintética: `@example.test`, paciente "Ficticia Sobrenomeunico", sem texto clínico.
 *
 * LISTA (comportamento gravado como está, sem conserto):
 *   - lista global: sem `from`/`to` a janela é a SEMANA ATUAL (`range.defaulted: true`); o evento de semanas à frente só aparece com a janela explícita. Sem
 *     `country` o escopo é `requested: ALL` e `countries` é a lista de países concedidos ao staff (aqui AR e BR) — não o país do token.
 *   - cancelar devolve 200 com o evento INTEIRO (o mesmo corpo do GET) e `convokedCount` e `participants` continuam cheios depois do cancelamento (a linha de
 *     cada convocado ganha `released_at` e `release_kind: cancelled`, mas o corpo não os esconde); cancelar de novo é 409, não 200 idempotente.
 *   - convocar prestador que JÁ está neste evento é 409 `ENQUADRE_WORKER_NOT_AVAILABLE` (a mesma resposta de quem está em outro evento), não 200 sem efeito.
 *   - resumo: evento sem resumo e evento de OUTRA vaga dão o MESMO 404 `ENQUADRE_SUMMARY_NOT_FOUND`. A URL do teste vem do `storageFactory` dublê: o que se grava
 *     é a forma (`url` + `expiresInSeconds: 300`) e que o caminho decifrado do banco entra nela, não a assinatura do GCS.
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
const CAL_AR = 'cal-enquadre-ar-crl3ee@example.test';
const HOST_OK = `ana.crl3ee.${RUN}@example.test`;
const HOST_OCUPADO = `ocupado.crl3ee.${RUN}@example.test`;
const UID = 'crl3-ee-chefe';
const UID_LEITURA = 'crl3-ee-leitura';
const GRUPO = `CRL3 EE Chefe ${RUN}`;
const GRUPO_LEITURA = `CRL3 EE Leitura ${RUN}`;
const CASE_NUMBER = 870000 + Math.floor(Math.random() * 9000);
const UUID_INEXISTENTE = '00000000-0000-4000-8000-00000000dead';

describe('L3 · scheduler · enquadre — lista, cancelar, convocar, resumo — 4 rotas (caracterização pela borda, Google Calendar dublê)', () => {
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
      [`crl3-ee-${RUN}-${seq}`, `worker${seq}.crl3ee.${RUN}@example.test`],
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

    await admin.query(`INSERT INTO users (firebase_uid, email, role, status, is_active, tenant_id) VALUES ($1,'crl3-ee-chefe@e2e.local','admin','ACTIVE',true,$2)`, [UID, TENANT_E2E]);
    await admin.query(`INSERT INTO users (firebase_uid, email, role, status, is_active, tenant_id) VALUES ($1,'crl3-ee-leitura@e2e.local','admin','ACTIVE',true,$2)`, [UID_LEITURA, TENANT_E2E]);
    await grupoComCelulas(admin, { nome: GRUPO_LEITURA, uid: UID_LEITURA, celulas: [['enquadre_event', 'read']] });
    await grupoComCelulas(admin, {
      nome: GRUPO,
      uid: UID,
      celulas: [['enquadre_event', 'read'], ['enquadre_event', 'create'], ['enquadre_event', 'update'], ['enquadre_result', 'update'], ['vacancy', 'read'], ['enquadre_summary', 'read']],
    });

    patientId = (await admin.query(`INSERT INTO patients (clickup_task_id, first_name, last_name, country, is_test) VALUES ($1, 'Ficticia', 'Sobrenomeunico', 'AR', true) RETURNING id`, [`crl3-ee-${RUN}`])).rows[0].id;
    vacancyId = (await admin.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number) VALUES ($1, $2, 'SEARCHING', false, 'AR', true, $3) RETURNING id`,
      [`CRL3 EE ${RUN}`, patientId, CASE_NUMBER],
    )).rows[0].id;
    outraVagaId = (await admin.query(
      `INSERT INTO job_postings (title, patient_id, status, is_draft, country, is_test, case_number) VALUES ($1, $2, 'SEARCHING', false, 'AR', true, $3) RETURNING id`,
      [`CRL3 EE outra ${RUN}`, patientId, CASE_NUMBER + 1],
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
        const { EnquadreEventGlobalList } = await import('../../src/modules/matching/application/EnquadreEventGlobalList');
        const { EnquadreEventListController } = await import('../../src/modules/matching/interfaces/controllers/EnquadreEventListController');
        const { createAdminEnquadreEventListRoutes } = await import('../../src/modules/matching/interfaces/routes/adminEnquadreEventListRoutes');
        express.use('/api/admin', createAdminEnquadreEventListRoutes(auth, permissions, new EnquadreEventListController(pool, new EnquadreEventGlobalList({ db: pool }))));
      },
    });
  }, 60000);

  afterAll(async () => {
    (net.Socket.prototype as any).connect = connectOriginal;
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    for (const id of [vacancyId, outraVagaId].filter(Boolean)) {
      await admin.query(`DELETE FROM enquadre_event_documents WHERE event_id IN (SELECT id FROM enquadre_events WHERE job_posting_id = $1)`, [id]);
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

  const ITEM_KEYS = ['caseNumber', 'caseOrdinal', 'convokedCount', 'country', 'endsAt', 'eventCode', 'hostName', 'id', 'importBlocked', 'jobPostingId', 'phase', 'quickResponseCount', 'rejectedCount', 'selectedCount', 'startsAt', 'status'];
  const diaDe = (iso: string): string => iso.slice(0, 10);
  const EVENTO_KEYS = ['convokedCount', 'country', 'endsAt', 'hostName', 'id', 'markedCount', 'meetLink', 'outcome', 'participants', 'phase', 'pipeline', 'startsAt', 'unmarkedCount'];
  const semToken = (m: string, path: string, body?: unknown) => http(m, path, body, null);
  const soLeitura = (m: string, path: string, body?: unknown) => http(m, path, body, UID_LEITURA);
  const ativos = async (eventId: string): Promise<string[]> =>
    (await participantes(eventId)).filter((p) => p.released_at === null).map((p) => p.worker_id);

  // ── GET /api/admin/enquadre-events ────────────────────────────────────────────────────────────────────────────────

  describe('GET /api/admin/enquadre-events', () => {
    it('200 `{ success, data: { items, total, convokedTotal, hosts, range, scope } }`: o evento da vaga aparece na janela pedida, com a forma gravada do item', async () => {
      const w = await novoWorker();
      const criado = await criar([w]);
      expect(criado.status).toBe(201);
      const dia = diaDe(criado.body.data.startsAt);

      const res = await http('GET', `/api/admin/enquadre-events?from=${dia}&to=${dia}&status=open&country=AR&limit=100`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Object.keys(res.body.data).sort()).toEqual(['convokedTotal', 'hosts', 'items', 'range', 'scope', 'total']);
      expect(res.body.data.range).toEqual({ from: dia, to: dia, defaulted: false });
      expect(res.body.data.scope).toEqual({ countries: ['AR'], requested: 'AR' });
      const item = (res.body.data.items as Array<Record<string, any>>).find((i) => i.id === criado.body.data.id);
      expect(item).toBeDefined();
      expect(Object.keys(item!).sort()).toEqual(ITEM_KEYS);
      expect(item).toMatchObject({ jobPostingId: vacancyId, caseNumber: CASE_NUMBER, status: 'open', phase: 'scheduled', convokedCount: 1, country: 'AR', hostName: 'Entrevistadora Uno' });
      expect(JSON.stringify(res.body)).not.toMatch(/Ficticia|@example\.test/); // a lista não devolve nome do paciente, do convocado nem e-mail
      expect(res.body.data.total).toBeGreaterThanOrEqual(1);
      expect(res.body.data.convokedTotal).toBeGreaterThanOrEqual(1);
      expect(res.body.data.hosts).toContain('Entrevistadora Uno');
    });

    it('filtra por status: o evento aberto aparece em `open` e some em `cancelled`; depois de cancelado, o inverso', async () => {
      const criado = await criar([await novoWorker()]);
      const eventId = criado.body.data.id as string;
      const dia = diaDe(criado.body.data.startsAt);
      const ids = async (status: string) =>
        ((await http('GET', `/api/admin/enquadre-events?from=${dia}&to=${dia}&status=${status}&limit=100`)).body.data.items as Array<{ id: string }>).map((i) => i.id);

      expect(await ids('open')).toContain(eventId);
      expect(await ids('cancelled')).not.toContain(eventId);
      expect((await http('POST', `${base()}/${eventId}/cancel`)).status).toBe(200);
      expect(await ids('open')).not.toContain(eventId);
      expect(await ids('cancelled')).toContain(eventId);
    });

    it('LISTA: sem `from`/`to` a janela é a SEMANA ATUAL (`range.defaulted: true`) — um evento daqui a semanas não aparece, e o `scope` sem `country` é ALL', async () => {
      const criado = await criar([await novoWorker()]);
      const res = await http('GET', '/api/admin/enquadre-events?limit=100');

      expect(res.status).toBe(200);
      expect(res.body.data.range.defaulted).toBe(true);
      expect(res.body.data.scope.requested).toBe('ALL');
      expect((res.body.data.items as Array<{ id: string }>).map((i) => i.id)).not.toContain(criado.body.data.id);
    });

    it('400 INVALID_PARAMS para parâmetro desconhecido, status fora de open|closed|cancelled, limit 101 e dia que não existe; 400 ENQUADRE_LIST_RANGE_INVERTED para to < from', async () => {
      for (const q of ['foo=1', 'status=aberto', 'limit=101', 'from=2031-02-30', 'country=AR,BR']) {
        const res = await http('GET', `/api/admin/enquadre-events?${q}`);
        expect({ q, status: res.status, body: res.body }).toEqual({ q, status: 400, body: { success: false, error: 'Invalid params', code: 'INVALID_PARAMS' } });
      }
      const invertido = await http('GET', '/api/admin/enquadre-events?from=2031-02-01&to=2031-01-01');
      expect(invertido.status).toBe(400);
      expect(invertido.body).toEqual({ success: false, error: 'Invalid range', code: 'ENQUADRE_LIST_RANGE_INVERTED' });
    });

    it('401 sem token; 403 `missing_cell` para quem só lê o evento (a lista exige TAMBÉM vacancy:read)', async () => {
      expect((await semToken('GET', '/api/admin/enquadre-events')).status).toBe(401);
      const res = await soLeitura('GET', '/api/admin/enquadre-events');
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ success: false, code: 'missing_cell' });
    });
  });

  // ── POST …/enquadre-events/:eventId/cancel ────────────────────────────────────────────────────────────────────────

  describe('POST …/enquadre-events/:eventId/cancel', () => {
    it('200 devolve o evento inteiro com `phase: cancelled`, grava status/cancelled_at/cancelled_by_uid, solta TODOS os convocados (release_kind `cancelled`), apaga o evento no Google e devolve os prestadores a disponíveis', async () => {
      const [a, b] = [await novoWorker(), await novoWorker()];
      const criado = await criar([a, b]);
      const eventId = criado.body.data.id as string;
      const apagadosAntes = calendar.deleted.length;

      const res = await http('POST', `${base()}/${eventId}/cancel`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Object.keys(res.body.data).sort()).toEqual(EVENTO_KEYS);
      expect(res.body.data).toMatchObject({ id: eventId, phase: 'cancelled' });
      expect(res.body.data.convokedCount).toBe(2); // LISTA: o corpo do evento cancelado ainda conta os 2 convocados e ainda os lista
      expect(res.body.data.participants).toHaveLength(2);

      const ev = (await admin.query(`SELECT status, cancelled_at, cancelled_by_uid FROM enquadre_events WHERE id = $1`, [eventId])).rows[0];
      expect(ev.status).toBe('cancelled');
      expect(ev.cancelled_at).not.toBeNull();
      expect(ev.cancelled_by_uid).toBe(UID);
      const linhas = await participantes(eventId);
      expect(linhas).toHaveLength(2);
      expect(linhas.every((l) => l.released_at !== null && l.release_kind === 'cancelled')).toBe(true);
      expect(calendar.deleted).toHaveLength(apagadosAntes + 1);
      const livres = await disponiveis();
      expect(livres).toEqual(expect.arrayContaining([a, b]));
    });

    it('409 ENQUADRE_EVENT_NOT_OPEN ao cancelar de novo (nada muda no banco nem no Google); 404 ENQUADRE_EVENT_NOT_FOUND para evento inexistente e para evento de OUTRA vaga', async () => {
      const criado = await criar([await novoWorker()]);
      const eventId = criado.body.data.id as string;
      expect((await http('POST', `${base()}/${eventId}/cancel`)).status).toBe(200);
      const apagados = calendar.deleted.length;
      const antes = (await admin.query(`SELECT cancelled_at FROM enquadre_events WHERE id = $1`, [eventId])).rows[0].cancelled_at;

      const de_novo = await http('POST', `${base()}/${eventId}/cancel`);
      expect(de_novo.status).toBe(409);
      expect(de_novo.body).toEqual({ success: false, error: 'Enquadre event is not open', code: 'ENQUADRE_EVENT_NOT_OPEN' });
      expect(calendar.deleted).toHaveLength(apagados);
      expect((await admin.query(`SELECT cancelled_at FROM enquadre_events WHERE id = $1`, [eventId])).rows[0].cancelled_at).toEqual(antes);

      const inexistente = await http('POST', `${base()}/${UUID_INEXISTENTE}/cancel`);
      expect(inexistente.status).toBe(404);
      expect(inexistente.body).toEqual({ success: false, error: 'Enquadre event not found', code: 'ENQUADRE_EVENT_NOT_FOUND' });
      const outra = await criar([await novoWorker()]);
      const deOutraVaga = await http('POST', `${base(outraVagaId)}/${outra.body.data.id}/cancel`);
      expect(deOutraVaga.status).toBe(404);
      expect(deOutraVaga.body.code).toBe('ENQUADRE_EVENT_NOT_FOUND');
      expect((await admin.query(`SELECT status FROM enquadre_events WHERE id = $1`, [outra.body.data.id])).rows[0].status).toBe('open');
    });

    it('400 INVALID_PARAMS para ids que não são UUID; 401 sem token; 403 `missing_cell` com só enquadre_event:read (a célula é update) — nada cancelado', async () => {
      const criado = await criar([await novoWorker()]);
      const eventId = criado.body.data.id as string;
      const ruim = await http('POST', `${base()}/nao-e-uuid/cancel`);
      expect(ruim.status).toBe(400);
      expect(ruim.body).toEqual({ success: false, error: 'Invalid params', code: 'INVALID_PARAMS' });
      expect((await semToken('POST', `${base()}/${eventId}/cancel`)).status).toBe(401);
      const leitura = await soLeitura('POST', `${base()}/${eventId}/cancel`);
      expect(leitura.status).toBe(403);
      expect(leitura.body).toMatchObject({ success: false, code: 'missing_cell' });
      expect((await admin.query(`SELECT status FROM enquadre_events WHERE id = $1`, [eventId])).rows[0].status).toBe('open');
    });
  });

  // ── POST …/enquadre-events/:eventId/participants ──────────────────────────────────────────────────────────────────

  describe('POST …/enquadre-events/:eventId/participants', () => {
    it('200 devolve o evento inteiro com os novos convocados, grava as linhas (sem released_at), reenvia a lista de convidados ao Google com os e-mails novos e tira os prestadores da lista de disponíveis', async () => {
      const [a, b, c] = [await novoWorker(), await novoWorker(), await novoWorker()];
      const criado = await criar([a]);
      const eventId = criado.body.data.id as string;
      const atualizacoesAntes = calendar.attendeeUpdates.length;

      const res = await http('POST', `${base()}/${eventId}/participants`, { workerIds: [b, c] });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Object.keys(res.body.data).sort()).toEqual(EVENTO_KEYS);
      expect(res.body.data).toMatchObject({ id: eventId, phase: 'scheduled', convokedCount: 3 });
      expect((res.body.data.participants as Array<{ workerId: string }>).map((p) => p.workerId).sort()).toEqual([a, b, c].sort());
      expect((await ativos(eventId)).sort()).toEqual([a, b, c].sort());
      expect(calendar.attendeeUpdates).toHaveLength(atualizacoesAntes + 1);
      const enviada = calendar.attendeeUpdates[atualizacoesAntes].attendeeEmails;
      expect(enviada).toEqual(expect.arrayContaining([await emailDe(a), await emailDe(b), await emailDe(c)]));
      const livres = await disponiveis();
      expect(livres).not.toContain(b);
      expect(livres).not.toContain(c);
    });

    it('409 ENQUADRE_WORKER_NOT_AVAILABLE para prestador que já está convocado neste evento — nada é gravado e o Google não é chamado', async () => {
      const a = await novoWorker();
      const criado = await criar([a]);
      const eventId = criado.body.data.id as string;
      const atualizacoes = calendar.attendeeUpdates.length;

      const res = await http('POST', `${base()}/${eventId}/participants`, { workerIds: [a] });

      expect(res.status).toBe(409);
      expect(res.body).toEqual({ success: false, error: 'A chosen worker is not available for a new enquadre event', code: 'ENQUADRE_WORKER_NOT_AVAILABLE' });
      expect(await participantes(eventId)).toHaveLength(1);
      expect(calendar.attendeeUpdates).toHaveLength(atualizacoes);
    });

    it('409 ENQUADRE_EVENT_NOT_OPEN para evento cancelado; 404 ENQUADRE_EVENT_NOT_FOUND para evento inexistente e de OUTRA vaga — ninguém é convocado', async () => {
      const [a, b] = [await novoWorker(), await novoWorker()];
      const criado = await criar([a]);
      const eventId = criado.body.data.id as string;
      await http('POST', `${base()}/${eventId}/cancel`);

      const cancelado = await http('POST', `${base()}/${eventId}/participants`, { workerIds: [b] });
      expect(cancelado.status).toBe(409);
      expect(cancelado.body).toEqual({ success: false, error: 'Enquadre event is not open', code: 'ENQUADRE_EVENT_NOT_OPEN' });

      const inexistente = await http('POST', `${base()}/${UUID_INEXISTENTE}/participants`, { workerIds: [b] });
      expect(inexistente.status).toBe(404);
      expect(inexistente.body.code).toBe('ENQUADRE_EVENT_NOT_FOUND');
      const aberto = await criar([await novoWorker()]);
      const deOutraVaga = await http('POST', `${base(outraVagaId)}/${aberto.body.data.id}/participants`, { workerIds: [b] });
      expect(deOutraVaga.status).toBe(404);
      expect(deOutraVaga.body.code).toBe('ENQUADRE_EVENT_NOT_FOUND');
      expect(await ativos(aberto.body.data.id)).toHaveLength(1);
      expect(await disponiveis()).toContain(b);
    });

    it('400 INVALID_PARAMS (sem escrita): lista vazia, 51 ids, id que não é UUID, campo desconhecido (`.strict()`); 401 sem token; 403 `missing_cell` com só leitura', async () => {
      const criado = await criar([await novoWorker()]);
      const eventId = criado.body.data.id as string;
      const extra = await novoWorker();
      const corpos = [{ workerIds: [] }, { workerIds: Array.from({ length: 51 }, () => UUID_INEXISTENTE) }, { workerIds: ['nao-e-uuid'] }, { workerIds: [extra], extra: 1 }, {}];
      for (const corpo of corpos) {
        const res = await http('POST', `${base()}/${eventId}/participants`, corpo);
        expect({ status: res.status, body: res.body }).toEqual({ status: 400, body: { success: false, error: 'Invalid params', code: 'INVALID_PARAMS' } });
      }
      expect((await semToken('POST', `${base()}/${eventId}/participants`, { workerIds: [extra] })).status).toBe(401);
      const leitura = await soLeitura('POST', `${base()}/${eventId}/participants`, { workerIds: [extra] });
      expect(leitura.status).toBe(403);
      expect(leitura.body).toMatchObject({ success: false, code: 'missing_cell' });
      expect(await ativos(eventId)).toHaveLength(1);
    });
  });

  // ── GET …/enquadre-events/:eventId/summary/url ────────────────────────────────────────────────────────────────────

  describe('GET …/enquadre-events/:eventId/summary/url', () => {
    const semearResumo = async (eventId: string, caminho: string): Promise<void> => {
      await admin.query(
        `INSERT INTO enquadre_event_documents (event_id, label_encrypted, file_path_encrypted, original_name_encrypted, content_type, size_bytes, sha256, prompt_version, created_by_uid)
         VALUES ($1, 'x', $2, $3, 'application/pdf', 10, decode(repeat('ab', 32), 'hex'), 'v-e2e', 'system:enquadre-import')`,
        [eventId, Buffer.from(caminho).toString('base64'), Buffer.from('resumen-encuadre.pdf').toString('base64')],
      );
    };

    it('200 `{ success, data: { url, expiresInSeconds: 300 } }`: a URL assinada é montada SÓ no servidor (o caminho do objeto sai decifrado do banco e entra na URL), nada é gravado', async () => {
      const criado = await criar([await novoWorker()]);
      const eventId = criado.body.data.id as string;
      await semearResumo(eventId, `enquadre/${RUN}/resumo.pdf`);
      const docsAntes = (await admin.query(`SELECT count(*)::int AS n FROM enquadre_event_documents WHERE event_id = $1`, [eventId])).rows[0].n;

      const res = await http('GET', `${base()}/${eventId}/summary/url`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { url: `https://storage.example.test/signed/enquadre/${RUN}/resumo.pdf`, expiresInSeconds: 300 } });
      expect((await admin.query(`SELECT count(*)::int AS n FROM enquadre_event_documents WHERE event_id = $1`, [eventId])).rows[0].n).toBe(docsAntes);
    });

    it('404 ENQUADRE_SUMMARY_NOT_FOUND para evento sem resumo e para evento de OUTRA vaga (mesma resposta, não distingue a causa)', async () => {
      const semResumo = await criar([await novoWorker()]);
      const sem = await http('GET', `${base()}/${semResumo.body.data.id}/summary/url`);
      expect(sem.status).toBe(404);
      expect(sem.body).toEqual({ success: false, error: 'Summary not found', code: 'ENQUADRE_SUMMARY_NOT_FOUND' });

      const comResumo = await criar([await novoWorker()]);
      await semearResumo(comResumo.body.data.id, `enquadre/${RUN}/outro.pdf`);
      const deOutraVaga = await http('GET', `${base(outraVagaId)}/${comResumo.body.data.id}/summary/url`);
      expect(deOutraVaga.status).toBe(404);
      expect(deOutraVaga.body).toEqual(sem.body);
    });

    it('400 INVALID_PARAMS para ids que não são UUID; 401 sem token; 403 `missing_cell` sem a célula enquadre_summary:read (ler o evento não basta)', async () => {
      const criado = await criar([await novoWorker()]);
      const eventId = criado.body.data.id as string;
      await semearResumo(eventId, `enquadre/${RUN}/so-quem-pode.pdf`);
      const ruim = await http('GET', `${base()}/nao-e-uuid/summary/url`);
      expect(ruim.status).toBe(400);
      expect(ruim.body).toEqual({ success: false, error: 'Invalid params', code: 'INVALID_PARAMS' });
      expect((await semToken('GET', `${base()}/${eventId}/summary/url`)).status).toBe(401);
      const leitura = await soLeitura('GET', `${base()}/${eventId}/summary/url`);
      expect(leitura.status).toBe(403);
      expect(leitura.body).toMatchObject({ success: false, code: 'missing_cell' });
      expect(JSON.stringify(leitura.body)).not.toContain('storage.example.test');
    });
  });

  describe('prova de 0 chamada real', () => {
    it('nenhuma tentativa de conexão das quatro rotas saiu de loopback (o guard do setup bloqueia terceiro; o Google respondeu pelo dublê)', () => {
      expect(tentativasDeRede.length).toBeGreaterThan(0); // a espiã estava de pé (as chamadas HTTP do próprio teste a usam)
      const externas = tentativasDeRede.filter((h) => !['localhost', '127.0.0.1', '::1'].includes(h));
      expect(externas).toEqual([]);
      expect(calendar.created.length + calendar.attendeeUpdates.length + calendar.deleted.length).toBeGreaterThan(0); // o dublê recebeu as chamadas
    });
  });
});
