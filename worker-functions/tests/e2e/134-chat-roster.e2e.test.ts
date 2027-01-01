/**
 * Spec 134, F14-1-36: names in the panel chat, through the HTTP edge. Real Postgres, chat-service and engine; mock auth,
 * KMS passthrough, push off. Cells and country are proved on the routes mounted here with the permission engine on (the
 * API of the stack does not enforce cells); the running API proves the wiring in `index.ts`.
 *
 * Skipped unless E2E_CHAT_STACK=1. From worker-functions, after `npm run build`:
 *   export CHAT_SERVICE_ROOT=<chat-service, built> E2E_CHAT_STACK_DIR=<scratch dir> DATABASE_URL=<e2e database, migrated>
 *   sh tests/e2e/helpers/chatStack134.sh up
 *   PORT=8434 sh tests/e2e/helpers/chatStack134.sh api &
 *   E2E_CHAT_STACK=1 API_URL=http://localhost:8434 npx jest --config jest.config.e2e.js tests/e2e/134-chat-roster
 */
import { randomUUID } from 'crypto';
import { type Server } from 'http';
import { Pool } from 'pg';
import { patientRefOf } from '../../src/modules/case/domain/patientRef';
import { call, createStackAccount, startProxy, type Answer } from './helpers/chatStackHttp';
import {
  garantirCelulas, limparIamFixtures, removerCelulasCriadas, tokenMock, type AppDeFamilia,
} from './helpers/permissionFamilyHarness';
import { insertPerson, insertSlot, insertStaffWithCells, mountAdminChat } from './helpers/adminChatFixtures';
import { alocar, hojeOp } from './helpers/itinerario058bDb';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const API_URL = process.env.API_URL || 'http://localhost:8080';
const STACK_DIR = process.env.E2E_CHAT_STACK_DIR ?? '';
const CHAT_URL = 'http://127.0.0.1:5170';
const PROXY = 'http://127.0.0.1:5180';
const CALLER = 'test-caller:caller@demo-project.iam.gserviceaccount.com';
const TAG = `qa134ros-${Date.now().toString(36)}`;

const suite = process.env.E2E_CHAT_STACK === '1' ? describe : describe.skip;

const ALL_CELLS = ['patient_chat:join', 'patient_identity:read', 'patient:read', 'patient_services:read', 'worker_contact:read'];
/** `full` and `bare` are in the conversation; `outsider` holds every cell and is not. */
const actors = {
  full: { uid: `${TAG}-full`, display: 'Canario Coordinadora', cells: ALL_CELLS },
  bare: { uid: `${TAG}-bare`, display: 'Canario Apoyo', cells: ['patient_chat:join'] },
  outsider: { uid: `${TAG}-outsider`, display: 'Canario Afuera', cells: ALL_CELLS },
};
type Actor = keyof typeof actors;

/** The accounts of the conversation as chat-service gives them to the panel: the key the screen joins the names by. */
async function accountsSeenBy(uid: string, conversationId: string): Promise<string[]> {
  const token = await createStackAccount(STACK_DIR, { localId: uid, email: `${uid}@example.test`, password: 'qa134-synthetic' });
  const mine = await call(`${CHAT_URL}/v1/me/conversations`, 'GET', { authorization: `Bearer ${await token()}` });
  expect(mine.status).toBe(200);
  return mine.body.conversations.find((c: { id: string }) => c.id === conversationId).participants.map((p: { account: string }) => p.account);
}

suite('134 chat roster, through the edge', () => {
  const pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  const previousEnv = { ...process.env };
  const persons: Record<string, string> = {};
  const workers: Record<string, string> = {};
  let createdCells: string[] = [];
  let proxy: Server;
  let app: AppDeFamilia;
  let patientId: string;
  let ref: string;
  let otherRef: string;
  let conversationId: string;
  let otherConversationId: string;

  const one = async (sql: string, values: unknown[] = []): Promise<string> => (await pool.query<{ id: string }>(sql, values)).rows[0].id;

  const post = (actor: Actor, route: string, body: unknown, base = app.url): Promise<Answer> =>
    call(`${base}/api/admin/chat/${route}`, 'POST', { authorization: tokenMock(actors[actor].uid) }, body);
  const roster = (actor: Actor, base?: string): Promise<Answer> => post(actor, 'participants', { conversationId, ref }, base);
  const byPerson = (answer: Answer): any[] => [...answer.body.data.participants].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const trail = async (actor: Actor): Promise<string[]> =>
    (await pool.query<{ worker_ids: string[] }>(`SELECT worker_ids FROM iam.contact_access_log WHERE operator_uid = $1`, [actors[actor].uid])).rows
      .flatMap((r) => r.worker_ids);

  beforeAll(async () => {
    // Set before the first import of `src/` that reads them.
    Object.assign(process.env, {
      USE_MOCK_AUTH: 'true', PERMISSION_ENGINE_ENABLED: 'true', PERMISSION_ENFORCED_ROUTES: 'admin.patients', PERMISSION_CACHE_TTL_MS: '0',
      DATABASE_URL, USE_KMS_ENCRYPTION: 'false', CHAT_SERVICE_URL: PROXY,
    });
    // Google's library cannot fetch inside jest, and the proxy swaps the token anyway. The running API fetches a real one from the double.
    const google = await import('../../src/modules/case/infrastructure/HttpPresenceReader');
    jest.spyOn(google, 'googleIdTokenHeaders').mockReturnValue(async () => ({ Authorization: 'Bearer in-process' }));
    proxy = await startProxy({ apiUrl: API_URL, chatUrl: CHAT_URL, internalSecret: 'test-secret-for-e2e-only', caller: CALLER });
    createdCells = await garantirCelulas(pool, ALL_CELLS, 'Pacientes');

    for (const [name, actor] of Object.entries(actors)) {
      await insertStaffWithCells(pool, { uid: actor.uid, display: actor.display, cells: actor.cells.map((c) => c.split(':') as [string, string]), countries: ['AR'] });
      persons[name] = await insertPerson(pool, actor.uid);
    }

    const { KMSEncryptionService } = await import('../../src/shared/security/KMSEncryptionService');
    const kms = new KMSEncryptionService();
    for (const [name, lastName] of [['first', 'Uno'], ['second', 'Dos']]) {
      workers[name] = await one(
        `INSERT INTO workers (auth_uid, email, country, first_name_encrypted, last_name_encrypted) VALUES ($1::varchar, $1::varchar || '@e2e.local', 'AR', $2, $3) RETURNING id`,
        [`${TAG}-${name}`, await kms.encrypt('Prestador Canario'), await kms.encrypt(lastName)],
      );
      persons[name] = await insertPerson(pool, `${TAG}-${name}`);
    }

    const patient = (task: string, lastName: string): Promise<string> => one(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country) VALUES ($1, 'Paciente', $2, 'AR') RETURNING id`,
      [task, lastName],
    );
    patientId = await patient(TAG, 'Canario');
    ref = patientRefOf(patientId);
    const serviceId = await one(
      `INSERT INTO patient_contracted_services (patient_id, service_code, created_by, updated_by) VALUES ($1, 'AT', 'qa134', 'qa134') RETURNING id`,
      [patientId],
    );
    const vacancyId = await one(
      `INSERT INTO job_postings (patient_id, contracted_service_id, case_number, title, country) VALUES ($1, $2, $3, $4, 'AR') RETURNING id`,
      [patientId, serviceId, 800_000 + (Date.now() % 100_000), TAG],
    );
    const applicationId = await one(
      `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'SELECTED', 'import') RETURNING id`,
      [workers.first, vacancyId],
    );
    // Only `first` has a shift: two weekdays on the same time range.
    for (const weekday of [3, 1]) {
      const slotId = await insertSlot(pool, serviceId, weekday, '08:00', 480);
      await alocar(pool, slotId, { workerId: workers.first, applicationId }, await hojeOp(pool));
    }

    const caseGroup = async (externalRef: string): Promise<string> => {
      const created = await call(`${CHAT_URL}/v1/conversations`, 'POST', { authorization: `Bearer ${CALLER}` }, { kind: 'case_providers', externalRef });
      expect(created.status).toBe(201);
      return created.body.conversationId;
    };
    conversationId = await caseGroup(ref);
    otherRef = patientRefOf(await patient(`${TAG}-other`, 'Ajeno'));
    otherConversationId = await caseGroup(otherRef);
    const join = async (conversation: string, name: string, role: string): Promise<void> => {
      const added = await call(`${CHAT_URL}/v1/conversations/${conversation}/participants/${persons[name]}`, 'PUT', { authorization: `Bearer ${CALLER}` }, { role });
      expect(added.status).toBeLessThan(300);
    };
    for (const [name, role] of [['full', 'staff'], ['bare', 'staff'], ['first', 'member'], ['second', 'member']]) await join(conversationId, name, role);
    // `full` is in the other one too: what refuses the call is the link, not the membership.
    await join(otherConversationId, 'full', 'staff');
    await join(otherConversationId, 'second', 'member');

    app = await mountAdminChat();
  }, 120_000);

  afterAll(async () => {
    await app?.fechar();
    proxy?.closeAllConnections();
    proxy?.close();
    const uids = Object.values(actors).map((a) => a.uid);
    await limparIamFixtures(pool, { uids, grupos: uids });
    await removerCelulasCriadas(pool, createdCells);
    await pool.end();
    process.env = previousEnv;
  });

  it('with the cells: patient name, provider names, shifts, patient id, and the accounts the panel already holds', async () => {
    const labels = await post('full', 'case-labels', { refs: [ref] });
    expect(labels.body.data.labels).toEqual([expect.objectContaining({ ref, patientName: 'Paciente Canario', patientNameRedacted: false })]);

    const answer = await roster('full');
    expect(answer.status).toBe(200);
    expect(answer.body.data.patientId).toBe(patientId);
    const who = { account: expect.any(String), redacted: false, shifts: [] };
    expect(byPerson(answer)).toEqual([
      { ...who, role: 'staff', name: 'Canario Apoyo' },
      { ...who, role: 'staff', name: 'Canario Coordinadora' },
      { ...who, role: 'member', name: 'Prestador Canario Dos' },
      { ...who, role: 'member', name: 'Prestador Canario Uno', shifts: [{ weekdays: [1, 3], start: '08:00', end: '16:00' }] },
    ]);
    const seen = await accountsSeenBy(actors.full.uid, conversationId);
    expect(byPerson(answer).map((p) => p.account).sort()).toEqual(seen.sort());
  });

  it('with only patient_chat:join: no patient or provider name, no shift, no patient id (colleagues keep theirs)', async () => {
    const labels = await post('bare', 'case-labels', { refs: [ref] });
    expect(labels.body.data.labels).toEqual([expect.objectContaining({ ref, patientName: null, patientNameRedacted: true })]);

    const answer = await roster('bare');
    expect(answer.status).toBe(200);
    expect(answer.body.data.patientId).toBeNull();
    const members = answer.body.data.participants.filter((p: { role: string }) => p.role === 'member');
    expect(members).toHaveLength(2);
    for (const member of members) expect(member).toMatchObject({ name: null, redacted: true, shifts: [] });
    expect(JSON.stringify([labels.body, answer.body])).not.toMatch(/Paciente|Prestador Canario/);
  });

  it('case labels: own case present and foreign absent in one call; a closed group keeps its number; chat down: 503', async () => {
    const refs = [ref, otherRef];
    const refsOf = async (actor: Actor): Promise<string[]> => {
      const answer = await post(actor, 'case-labels', { refs });
      expect(answer.status).toBe(200);
      return answer.body.data.labels.map((l: { ref: string }) => l.ref).sort();
    };
    expect(await refsOf('full')).toEqual([...refs].sort()); // control: both cases answer to who is in both
    expect(await refsOf('bare')).toEqual([ref]);
    expect(await refsOf('outsider')).toEqual([]);
    // The running API: composition of `index.ts`, its own ID token, the real chat-service.
    const live = await post('bare', 'case-labels', { refs }, API_URL);
    expect(live.body.data.labels.map((l: { ref: string }) => l.ref)).toEqual([ref]);

    const order = (verb: string) => call(`${CHAT_URL}/v1/conversations/${conversationId}/${verb}`, 'POST', { authorization: `Bearer ${CALLER}` });
    expect((await order('close')).status).toBeLessThan(300);
    try {
      expect(await refsOf('bare')).toEqual([ref]);
    } finally {
      expect((await order('reopen')).status).toBeLessThan(300);
    }

    process.env.CHAT_SERVICE_URL = 'http://127.0.0.1:1';
    const downApp = await mountAdminChat();
    try {
      expect(await post('bare', 'case-labels', { refs }, downApp.url)).toEqual({ status: 503, body: { success: false, code: 'CHAT_UNAVAILABLE' } });
    } finally {
      await downApp.fechar();
      process.env.CHAT_SERVICE_URL = PROXY;
    }
  });

  it('outside the conversation: 403 NOT_PARTICIPANT and nothing else, even with every cell', async () => {
    expect(await roster('outsider')).toEqual({ status: 403, body: { success: false, code: 'NOT_PARTICIPANT' } });
  });

  it('a ref of one patient with the conversation of another: 403 and no roster; an unknown conversation: 404', async () => {
    for (const base of [app.url, API_URL]) {
      const crossed = await post('full', 'participants', { conversationId: otherConversationId, ref }, base);
      expect(crossed).toEqual({ status: 403, body: { success: false, code: 'REF_MISMATCH' } });
    }
    const unknown = await post('full', 'participants', { conversationId: randomUUID(), ref });
    expect(unknown).toEqual({ status: 404, body: { success: false, code: 'CONVERSATION_NOT_FOUND' } });
  });

  it('the contact trail holds the providers whose name left, and nothing for who got none', async () => {
    const named = [workers.first, workers.second].sort();
    for (let i = 0; i < 50 && (await trail('full')).length === 0; i++) await new Promise((r) => setTimeout(r, 100)); // written after the answer
    expect([...new Set(await trail('full'))].sort()).toEqual(named);
    expect(await trail('bare')).toEqual([]);
    expect(await trail('outsider')).toEqual([]);
  });

  it('the running API serves the route (wiring of index.ts)', async () => {
    const answer = await roster('full', API_URL);
    expect(answer.status).toBe(200);
    expect(byPerson(answer).map((p) => p.name)).toContain('Prestador Canario Uno');
  });

  it('without chat-service: 503 CHAT_UNAVAILABLE; a body outside the contract: 400', async () => {
    expect(await post('full', 'participants', { conversationId, ref, extra: 1 })).toEqual({ status: 400, body: { success: false, code: 'INVALID_BODY' } });
    const { ChatRosterController } = await import('../../src/modules/chat-group/interfaces/ChatRosterController');
    delete process.env.CHAT_SERVICE_URL;
    const bareApp = await mountAdminChat(new ChatRosterController());
    try {
      expect(await roster('full', bareApp.url)).toEqual({ status: 503, body: { success: false, code: 'CHAT_UNAVAILABLE' } });
    } finally {
      await bareApp.fechar();
      process.env.CHAT_SERVICE_URL = PROXY;
    }
  });

  /** The stack connects as superuser; production reads as `app_runtime`, under the row policies and only with its grants. */
  it('the SQL of both readers runs as the application role', async () => {
    const asApp = new Pool({ connectionString: DATABASE_URL, max: 1, options: `-c role=app_runtime -c app.user_uid=${actors.full.uid} -c app.user_country=AR` });
    try {
      const { PgRosterReader } = await import('../../src/modules/chat-group/infrastructure/PgRosterReader');
      const { PgCaseLabelReader } = await import('../../src/modules/chat-group/infrastructure/PgCaseLabelReader');
      const reader = new PgRosterReader(asApp);
      expect((await asApp.query('SELECT current_user AS u')).rows[0].u).toBe('app_runtime');
      expect(await reader.findPersonId(actors.full.uid)).toBe(persons.full);
      expect(await reader.readStaffNames([persons.bare])).toEqual([{ personId: persons.bare, displayName: 'Canario Apoyo' }]);
      expect(await reader.readProviders([persons.first])).toEqual([expect.objectContaining({ workerId: workers.first })]);
      expect(await reader.readShiftAllocations(patientId)).toHaveLength(2);
      expect((await new PgCaseLabelReader(asApp).listCaseNumbers(['AR'])).map((p) => p.patientId)).toContain(patientId);
    } finally {
      await asApp.end();
    }
  });
});
