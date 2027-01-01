/**
 * chat-case-labels.e2e.test.ts @integration (spec 134)
 *
 * `POST /api/admin/chat/case-labels` over HTTP, real database, synthetic data. Cell and country are proved on the route
 * mounted with the engine on (the API of the job does not enforce the cell); one case goes to the running API, which
 * proves the wiring in `index.ts`. chat-service is a fake HTTP server here (only the route the read asks); the real one
 * proves the same crossing in `134-chat-roster`.
 */
import axios, { type AxiosResponse } from 'axios';
import { randomUUID } from 'crypto';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { Pool } from 'pg';
import { patientRefOf } from '../../src/modules/case/domain/patientRef';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { garantirCelula, limparIamFixtures, tokenMock, type AppDeFamilia } from './helpers/permissionFamilyHarness';
import { insertPerson, insertStaffWithCells, mountAdminChat } from './helpers/adminChatFixtures';
import { staffAuth } from './helpers/staffAuth';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const TAG = `chatlbl${Date.now()}`;
const ROUTE = '/api/admin/chat/case-labels';

const actors = {
  with: { uid: `${TAG}-with`, cells: [['patient_chat', 'join']], countries: ['AR'] },
  without: { uid: `${TAG}-without`, cells: [['patient_services', 'read']], countries: ['AR'] },
  nowhere: { uid: `${TAG}-nowhere`, cells: [['patient_chat', 'join']], countries: [] },
} as const;
const all = Object.values(actors);

let pool: Pool;
let app: AppDeFamilia;
const createdCells: Array<readonly [string, string]> = [];
const patientIds: string[] = [];
let numbered: { id: string; caseNumber: number };
let fromVacancy: { id: string; caseNumber: number };
let numberless: string;
let abroad: string;
let deleted: string;
let foreign: string;
/** What the fake chat-service holds: the refs of the conversations of each person, and who asked. */
const conversationsOf = new Map<string, string[]>();
const askedPersons: string[] = [];
const persons: Record<string, string> = {};
let chat: Server;
let chatUrl: string;
const previousEnv = { ...process.env };

async function patient(country: 'AR' | 'BR', caseNumber: number | null = null): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO patients (clickup_task_id, first_name, last_name, country, case_number) VALUES ($1, 'QA134', 'Synthetic', $2, $3) RETURNING id`,
    [`${TAG}-${patientIds.length}`, country, caseNumber]);
  patientIds.push(rows[0].id);
  return rows[0].id;
}

const post = (actor: keyof typeof actors, body: unknown, base = app.url): Promise<AxiosResponse> =>
  axios.post(`${base}${ROUTE}`, body, { headers: { Authorization: tokenMock(actors[actor].uid) }, validateStatus: () => true });
const labelsOf = (r: AxiosResponse) => {
  expect(r.status).toBe(200);
  return (r.data.data.labels as Array<{ ref: string; caseNumber: number | null; patientName: string | null; patientNameRedacted: boolean }>).slice().sort((a, b) => a.ref.localeCompare(b.ref));
};
/** No `patient_identity:read` (the mounted actors): redacted. */
const HIDDEN = { patientName: null, patientNameRedacted: true };
const expected = (name: typeof HIDDEN, ...items: Array<[string, number | null]>) =>
  items.map(([id, caseNumber]) => ({ ref: patientRefOf(id), caseNumber, ...name })).sort((a, b) => a.ref.localeCompare(b.ref));

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool;
  Object.assign(process.env, { USE_MOCK_AUTH: 'true', PERMISSION_ENGINE_ENABLED: 'true', PERMISSION_ENFORCED_ROUTES: 'admin.patients', PERMISSION_CACHE_TTL_MS: '0', DATABASE_URL });
  for (const [resource, action] of [...actors.with.cells, ...actors.without.cells]) {
    if ((await garantirCelula(pool, { resource, action, category: 'Pacientes' })).criada) createdCells.push([resource, action]);
  }
  for (const a of all) {
    await insertStaffWithCells(pool, { uid: a.uid, display: 'QA', cells: a.cells.map(([r, x]) => [r, x]), countries: [...a.countries] });
  }
  const base = 700_000 + (Date.now() % 100_000);
  numbered = { id: await patient('AR', base), caseNumber: base };
  fromVacancy = { id: await patient('AR'), caseNumber: base + 1 };
  await pool.query(`INSERT INTO job_postings (patient_id, case_number, title, country) VALUES ($1, $2, $3, 'AR')`, [fromVacancy.id, base + 1, TAG]);
  numberless = await patient('AR');
  abroad = await patient('BR', base + 2);
  deleted = await patient('AR', base + 3);
  await pool.query(`UPDATE patients SET deleted_at = now() WHERE id = $1`, [deleted]);
  foreign = await patient('AR', base + 4);

  for (const a of all) persons[a.uid] = await insertPerson(pool, a.uid);
  // `with` takes part in every seeded case but `foreign`, so country and deletion are still what hides the others.
  conversationsOf.set(persons[actors.with.uid], [numbered.id, fromVacancy.id, numberless, abroad, deleted].map(patientRefOf));
  conversationsOf.set(persons[actors.nowhere.uid], [patientRefOf(numbered.id)]);
  chat = createServer((req, res) => {
    const person = /^\/v1\/people\/([^/]+)\/conversations$/.exec(req.url ?? '')?.[1] ?? '';
    askedPersons.push(person);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ conversations: (conversationsOf.get(person) ?? []).map((externalRef) => ({ conversationId: randomUUID(), kind: 'case_providers', externalRef, state: 'open' })) }));
  });
  await new Promise<void>((resolve) => chat.listen(0, '127.0.0.1', resolve));
  chatUrl = `http://127.0.0.1:${(chat.address() as AddressInfo).port}`;
  process.env.CHAT_SERVICE_URL = chatUrl;
  // Google's library cannot fetch inside jest; the fake checks no token.
  const google = await import('../../src/modules/case/infrastructure/HttpPresenceReader');
  jest.spyOn(google, 'googleIdTokenHeaders').mockReturnValue(async () => ({ Authorization: 'Bearer in-process' }));

  app = await mountAdminChat();
});

afterAll(async () => {
  await app?.fechar();
  chat?.closeAllConnections();
  chat?.close();
  await pool.query(`DELETE FROM job_postings WHERE patient_id = ANY($1::uuid[])`, [patientIds]);
  await pool.query(`DELETE FROM patients WHERE id = ANY($1::uuid[])`, [patientIds]);
  await limparIamFixtures(pool, { uids: all.map((a) => a.uid), grupos: all.map((a) => a.uid) });
  for (const cell of createdCells) await pool.query(`DELETE FROM iam.permissions WHERE resource = $1 AND action = $2`, [...cell]);
  process.env = previousEnv;
  await pool.end();
});

describe('POST /api/admin/chat/case-labels', () => {
  it('two references of the country give their two numbers', async () => {
    const refs = [patientRefOf(numbered.id), patientRefOf(numberless)];
    const items: Array<[string, number | null]> = [[numbered.id, numbered.caseNumber], [numberless, null]];
    expect(labelsOf(await post('with', { refs }))).toEqual(expected(HIDDEN, ...items));
  });

  it('own case present and foreign case absent in one call, asked for the person of the session', async () => {
    askedPersons.length = 0;
    const refs = [patientRefOf(numbered.id), patientRefOf(foreign)];
    expect(labelsOf(await post('with', { refs }))).toEqual(expected(HIDDEN, [numbered.id, numbered.caseNumber]));
    expect(askedPersons).toEqual([persons[actors.with.uid]]);
  });

  it('chat-service down: 503 CHAT_UNAVAILABLE and nothing answered; without it in the environment, the same', async () => {
    const refs = [patientRefOf(numbered.id)];
    const unavailable = { success: false, code: 'CHAT_UNAVAILABLE' };
    try {
      for (const url of ['http://127.0.0.1:1', '']) {
        process.env.CHAT_SERVICE_URL = url;
        const down = await mountAdminChat();
        try {
          const r = await post('with', { refs }, down.url);
          expect([r.status, r.data]).toEqual([503, unavailable]);
        } finally {
          await down.fechar();
        }
      }
    } finally {
      process.env.CHAT_SERVICE_URL = chatUrl;
    }
  });

  it('the running API serves the route (wiring of index.ts)', async () => {
    const coord = await staffAuth(`${TAG}-coord`, 'admin');
    const r = await axios.post(`${API_URL}${ROUTE}`, { refs: [patientRefOf(numbered.id)] }, { ...coord, validateStatus: () => true });
    // CI's API has no chat-service; the one of the chat stack has, and this login is in no conversation.
    expect([r.status, r.data]).toEqual(process.env.E2E_CHAT_STACK === '1'
      ? [200, { success: true, data: { labels: [] } }]
      : [503, { success: false, code: 'CHAT_UNAVAILABLE' }]);
  });

  it('the number comes from the job posting when the patient has none', async () => {
    expect(labelsOf(await post('with', { refs: [patientRefOf(fromVacancy.id)] }))).toEqual(expected(HIDDEN, [fromVacancy.id, fromVacancy.caseNumber]));
  });

  it('a patient of another country, a deleted one and an unknown reference are absent', async () => {
    const refs = [patientRefOf(numbered.id), patientRefOf(abroad), patientRefOf(deleted), randomUUID()];
    expect(labelsOf(await post('with', { refs }))).toEqual(expected(HIDDEN, [numbered.id, numbered.caseNumber]));
  });

  it('403 without the cell, and 403 COUNTRY_SCOPE_REQUIRED without a country', async () => {
    const body = { refs: [patientRefOf(numbered.id)] };
    expect((await post('without', body)).status).toBe(403);
    const r = await post('nowhere', body);
    expect([r.status, r.data.code]).toEqual([403, 'COUNTRY_SCOPE_REQUIRED']);
  });

  it('400 INVALID_BODY for 0 and 101 references, and for a key outside the contract', async () => {
    const ref = patientRefOf(numbered.id);
    for (const body of [{ refs: [] }, { refs: Array.from({ length: 101 }, () => randomUUID()) }, { refs: [ref], extra: 1 }]) {
      const r = await post('with', body);
      expect([r.status, r.data]).toEqual([400, { success: false, code: 'INVALID_BODY' }]);
    }
    expect((await post('with', { refs: Array.from({ length: 100 }, () => ref) })).status).toBe(200); // control: 100 is in
  });

  it('the answer carries the reference and never the patient id', async () => {
    const r = await post('with', { refs: [patientRefOf(numbered.id)] });
    const text = JSON.stringify(r.data);
    expect(text).toContain(patientRefOf(numbered.id));
    expect(text).not.toContain(numbered.id);
  });
});
