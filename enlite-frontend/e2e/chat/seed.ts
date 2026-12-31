/**
 * Spec 134 (F13-19): synthetic people, patients and case groups for one test run, in the real stack of `stack.sh`.
 * Accounts live on the Auth emulator; the provider talks through the chat-service's own reference client.
 */
import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CHAT = 'http://127.0.0.1:5170';
const EMULATOR = 'http://127.0.0.1:9199/identitytoolkit.googleapis.com/v1';
const CALLER = 'test-caller:caller@demo-project.iam.gserviceaccount.com';
const TENANT = '00000000-0000-0000-0000-000000000001';
const WORKER_FUNCTIONS = fileURLToPath(new URL('../../../worker-functions/', import.meta.url));

export interface Account {
  uid: string;
  email: string;
  password: string;
  personId: string;
  token: () => Promise<string>;
}

export interface Case {
  caseNumber: number;
  conversationId: string;
  patientId: string;
  /** Synthetic and unique per run: what a redacted account must never receive. */
  patientSurname: string;
}

/** A person on the engine who is not a browser: the provider, or a second device of a staff account. */
export interface Device {
  topic: string;
  send: (text: string) => Promise<void>;
  /** Messages of people in the topic (key rotation notices left out). */
  count: () => Promise<number>;
  close: () => void;
}

export interface Seeded {
  a: Account;
  b: Account;
  empty: Account;
  /** Staff with `patient_chat:join` only: in the first conversation, without any name cell. */
  bare: Account;
  cases: [Case, Case];
  provider: Account;
  /** Surname of both providers of the first conversation; `Segundo` never signs into the chat. */
  providerSurname: string;
  device: (account: Account, conversationId: string) => Promise<Device>;
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see e2e/chat/stack.sh)`);
  return value;
}

/**
 * psql in the stack's own container; values are generated here, never typed by a person. Not `execFileSync`: a blocked
 * event loop does not see the services close idle connections, and the next `fetch` reuses a dead one (ECONNRESET).
 */
function sql(query: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      ['exec', '-i', 'wf134panel-pg', 'psql', '-U', 'enlite_admin', '-d', 'enlite_e2e', '-v', 'ON_ERROR_STOP=1', '-qtA'],
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
    );
    child.stdin!.end(query);
  });
}

async function call(url: string, method: string, authorization: string, body?: unknown): Promise<any> {
  const res = await fetch(url, {
    method,
    headers: { authorization, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  // Path and status only: a body may carry a token or a key.
  if (!res.ok) throw new Error(`${method} ${new URL(url).pathname} status ${res.status}`);
  return text ? JSON.parse(text) : null;
}

/** An account on the emulator the services trust, with the person root `worker-functions` answers for it. */
async function account(name: string, run: string, claims?: Record<string, string>): Promise<Account> {
  const project = execFileSync('sed', ['-n', 's/^FIREBASE_PROJECT_ID=//p', path.join(env('E2E_CHAT_STACK_DIR'), 'chat134-f1', 'env')])
    .toString()
    .trim();
  const uid = `${name}.${run}`;
  const email = `${uid}@example.test`;
  const password = 'qa134-synthetic';
  const accounts = `${EMULATOR}/projects/${project}/accounts`;
  await call(`${accounts}?key=local`, 'POST', 'Bearer owner', { localId: uid, email, password });
  if (claims) {
    await call(`${accounts}:update?key=local`, 'POST', 'Bearer owner', { localId: uid, customAttributes: JSON.stringify(claims) });
  }
  const personId = await sql(`INSERT INTO iam.person DEFAULT VALUES RETURNING id;`);
  await sql(`INSERT INTO iam.person_login (provider, uid, person_id) VALUES ('firebase', '${uid}', '${personId}');`);
  const token = async (): Promise<string> =>
    (await call(`${EMULATOR}/accounts:signInWithPassword?key=local`, 'POST', '', { email, password, returnSecureToken: true })).idToken;
  return { uid, email, password, personId, token };
}

/** The reference client of the chat-service (`test/engine`), pointed at this stack by TMPDIR. */
async function engineClient(): Promise<{ engine: any; cipher: any }> {
  const root = path.join(env('CHAT_SERVICE_ROOT'), 'test', 'engine');
  const load = (file: string): Promise<any> => import(pathToFileURL(path.join(root, file)).href);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = env('E2E_CHAT_STACK_DIR'); // read once, when the modules load
  try {
    return { engine: await load('engine-client.mjs'), cipher: await load('client-cipher.mjs') };
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
}

async function device(who: Account, conversationId: string): Promise<Device> {
  const { engine, cipher } = await engineClient();
  const mine = await call(`${CHAT}/v1/me/conversations`, 'GET', `Bearer ${await who.token()}`);
  const topic: string = mine.conversations.find((c: { id: string }) => c.id === conversationId).topicId;
  const conn = await engine.connect({ token: who.token });
  await conn.req('sub', { topic: 'me' });
  const joined = await conn.join(topic);
  if (joined.code !== 200) throw new Error(`could not attach code=${joined.code}`);
  const client = new cipher.ClientCipher({ conn, topic, conversationId, token: who.token, base: CHAT });
  return {
    topic,
    send: async (text) => {
      const sent = await client.send(text, { 'x-client-id': crypto.randomUUID() });
      if (!sent.sent) throw new Error(`publish refused status=${sent.status}`);
    },
    count: async () => (await conn.history(topic)).filter((m: any) => typeof m.content?.enc === 'string').length,
    close: () => conn.close(),
  };
}

const b64 = (value: string): string => Buffer.from(value, 'utf8').toString('base64'); // the KMS double of test mode

const FULL_CELLS = ['patient_chat:join', 'patient_identity:read', 'patient:read', 'patient_services:read', 'worker_contact:read'];

/** A permission group of Argentina holding exactly `cells`, with these staff accounts in it. */
async function group(name: string, cells: string[], staff: [Account, string][]): Promise<void> {
  const groupId = await sql(`INSERT INTO iam.permission_groups (tenant_id, name) VALUES ('${TENANT}', '${name}') RETURNING id;`);
  await sql(`INSERT INTO iam.group_country_scopes (group_id, country, granted_by) VALUES ('${groupId}', 'AR', 'qa134');`);
  const wanted = cells.map((cell) => `'${cell}'`).join(',');
  const granted = await sql(`WITH granted AS (INSERT INTO iam.group_permissions (group_id, permission_id)
    SELECT '${groupId}', id FROM iam.permissions WHERE resource || ':' || action IN (${wanted}) RETURNING 1)
    SELECT count(*) FROM granted;`);
  if (granted !== String(cells.length)) throw new Error(`group ${name}: ${granted} of ${cells.length} cells granted`);
  for (const [who, displayName] of staff) {
    await sql(`INSERT INTO users (firebase_uid, email, display_name, role, status)
      VALUES ('${who.uid}', '${who.email}', '${displayName}', 'recruiter', 'ACTIVE');
      INSERT INTO iam.user_groups (user_id, group_id, tenant_id, assigned_by) VALUES ('${who.uid}', '${groupId}', '${TENANT}', '${who.uid}');`);
  }
}

/** A worker with a login and an encrypted name. It signs into the chat only if a test makes it. */
async function worker(name: string, run: string, firstName: string, surname: string): Promise<{ login: Account; id: string }> {
  const login = await account(name, run);
  const id = await sql(`INSERT INTO workers (auth_uid, email, country, first_name_encrypted, last_name_encrypted)
    VALUES ('${login.uid}', '${login.email}', 'AR', '${b64(firstName)}', '${b64(surname)}') RETURNING id;`);
  return { login, id };
}

/** One shift of the itinerary: Monday and Wednesday, 08:00 to 16:00. */
async function shift(patientId: string, workerId: string, caseNumber: number): Promise<void> {
  const serviceId = await sql(`INSERT INTO patient_contracted_services (patient_id, service_code, created_by, updated_by)
    VALUES ('${patientId}', 'AT', 'qa134', 'qa134') RETURNING id;`);
  const vacancyId = await sql(`INSERT INTO job_postings (patient_id, contracted_service_id, case_number, title, country)
    VALUES ('${patientId}', '${serviceId}', ${caseNumber}, 'qa134panel-${caseNumber}', 'AR') RETURNING id;`);
  const applicationId = await sql(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source)
    VALUES ('${workerId}', '${vacancyId}', 'SELECTED', 'import') RETURNING id;`);
  for (const weekday of [1, 3]) {
    const slotId = await sql(`INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
      VALUES ('${serviceId}', ${weekday}, '08:00', 480, '[2026-01-01,)'::daterange, 'qa134', 'qa134') RETURNING id;`);
    await sql(`INSERT INTO patient_itinerary_assignment (slot_id, worker_id, application_id, valid_from, created_by, updated_by)
      VALUES ('${slotId}', '${workerId}', '${applicationId}', CURRENT_DATE, 'qa134', 'qa134');`);
  }
}

export async function seed(): Promise<Seeded> {
  const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  const claims = { role: 'admin', country: 'AR' };
  const a = await account('qa.chat.a', run, claims);
  const b = await account('qa.chat.b', run, claims);
  const empty = await account('qa.chat.vazia', run, claims);
  const bare = await account('qa.chat.join', run, claims);

  await group(`qa134panel-${run}`, FULL_CELLS, [[a, 'Canario Coordinadora'], [b, 'Canario Apoyo'], [empty, 'Canario Vacia']]);
  await group(`qa134panel-join-${run}`, ['patient_chat:join'], [[bare, 'Canario Soporte']]);

  // Two providers of the first group; only the first one talks, and only it has a shift.
  const providerSurname = `Apellidoprest${run}`;
  const talker = await worker('qa.chat.prov', run, 'Canaria', providerSurname);
  const silent = await worker('qa.chat.mudo', run, 'Segundo', providerSurname);

  const refOf = (patientId: string): string =>
    execFileSync('node', ['-p', `require('./dist/modules/case/domain/patientRef').patientRefOf(${JSON.stringify(patientId)})`], {
      cwd: WORKER_FUNCTIONS,
    })
      .toString()
      .trim();
  const service = async (caseNumber: number, members: [Account, string][]): Promise<Case> => {
    const patientSurname = `Apellidopac${caseNumber}`;
    const patientId = await sql(`INSERT INTO patients (clickup_task_id, first_name, last_name, country, case_number, status)
      VALUES ('qa134panel-${caseNumber}', 'Paciente', '${patientSurname}', 'AR', ${caseNumber}, 'PENDING_ADMISSION') RETURNING id;`);
    const order = { kind: 'case_providers', externalRef: refOf(patientId) };
    const { conversationId } = await call(`${CHAT}/v1/conversations`, 'POST', `Bearer ${CALLER}`, order);
    for (const [who, role] of members) {
      await call(`${CHAT}/v1/conversations/${conversationId}/participants/${who.personId}`, 'PUT', `Bearer ${CALLER}`, { role });
    }
    return { caseNumber, conversationId, patientId, patientSurname };
  };
  // A random base: a seed per test must not collide on the case number.
  const base = 100_000 + Math.floor(Math.random() * 800_000);
  const staff: [Account, string][] = [[a, 'staff'], [b, 'staff']];
  const first = await service(base, [...staff, [bare, 'staff'], [talker.login, 'member'], [silent.login, 'member']]);
  const second = await service(base + 1, staff);
  await shift(first.patientId, talker.id, first.caseNumber);

  return { a, b, empty, bare, provider: talker.login, providerSurname, cases: [first, second], device };
}
