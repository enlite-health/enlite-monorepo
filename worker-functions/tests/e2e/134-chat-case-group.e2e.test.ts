/**
 * Spec 134, F12-07: the case group from end to end. Real worker-functions server and Postgres, real chat-service, engine and its
 * Postgres. Faked, third parties only: Google ID tokens and KMS (chat-service's local stack), Firebase Auth (emulator), push (off).
 * The proxy below stands for Google's token verification: it swaps the fake ID token for the one each side accepts.
 *
 * Skipped unless E2E_CHAT_STACK=1 (needs a chat-service checkout). From worker-functions, after `npm run build`:
 *   export CHAT_SERVICE_ROOT=<chat-service, built> E2E_CHAT_STACK_DIR=<scratch dir> DATABASE_URL=<e2e database, migrated>
 *   sh tests/e2e/helpers/chatStack134.sh up
 *   PORT=8434 sh tests/e2e/helpers/chatStack134.sh api &
 *   E2E_CHAT_STACK=1 API_URL=http://localhost:8434 npx jest --config jest.config.e2e.js tests/e2e/134-chat-case-group
 */
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { createServer, request, type Server } from 'http';
import * as path from 'path';
import { Pool } from 'pg';
import { patientRefOf } from '../../src/modules/case/domain/patientRef';
import { seedPatientDiagnosis } from './helpers/seedPatientDiagnosis';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const API_URL = process.env.API_URL || 'http://localhost:8080';
const CHAT_URL = 'http://127.0.0.1:5170';
const EMULATOR = 'http://127.0.0.1:9199/identitytoolkit.googleapis.com/v1';
const SECRET = 'test-secret-for-e2e-only';
const CALLER = 'test-caller:caller@demo-project.iam.gserviceaccount.com';
const TENANT = '00000000-0000-0000-0000-000000000001';
const MASTER = 'a0000000-0000-0000-0000-000000000001';
const RUN = Date.now().toString(36);
const uid = (name: string): string => `qa134e2e-${name}-${RUN}`;

const suite = process.env.E2E_CHAT_STACK === '1' ? describe : describe.skip;

interface Answer { status: number; body: any }

async function call(url: string, method: string, headers: Record<string, string>, body?: unknown): Promise<Answer> {
  const res = await fetch(url, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** chat-service → worker-functions (`/v1/persons/*`) and worker-functions → chat-service (the rest). */
function startProxy(): Promise<Server> {
  const server = createServer((req, res) => {
    const toWorkerFunctions = req.url!.startsWith('/v1/persons/');
    const target = new URL(toWorkerFunctions ? API_URL : CHAT_URL);
    const { authorization: _fake, host: _host, ...headers } = req.headers;
    const forward = request(
      {
        hostname: target.hostname,
        port: target.port,
        path: req.url,
        method: req.method,
        headers: { ...headers, ...(toWorkerFunctions ? { 'x-internal-secret': SECRET } : { authorization: `Bearer ${CALLER}` }) },
      },
      (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      },
    );
    forward.on('error', () => res.destroy()); // the other side is down
    req.pipe(forward);
  });
  return new Promise((resolve) => server.listen(5180, '127.0.0.1', () => resolve(server)));
}

suite('134 case group, end to end', () => {
  const pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  // The panel user is the Master member: allowed to do all of this, and still not part of the patient's group.
  const admin = {
    Authorization: 'Bearer mock_' + Buffer.from(JSON.stringify({ uid: uid('master'), email: `${uid('master')}@e2e.local`, role: 'admin', country: 'AR' })).toString('base64'),
  };
  const persons: Record<string, string> = {};
  const workers: Record<string, string> = {};
  const logins: Record<string, Record<string, string>> = {};
  let proxy: Server;
  let patientId: string;
  let serviceId: string;
  let slots: string[];
  let conversationId: string;

  const one = async (sql: string, values: unknown[] = []): Promise<string> => (await pool.query<{ id: string }>(sql, values)).rows[0].id;
  const chatStack = (command: string): void => {
    execFileSync('sh', [path.join(__dirname, 'helpers', 'chatStack134.sh'), command], { env: process.env, stdio: 'pipe' });
  };

  const person = async (name: string): Promise<void> => {
    persons[name] = await one(`INSERT INTO iam.person DEFAULT VALUES RETURNING id`);
    await pool.query(`INSERT INTO iam.person_login (provider, uid, person_id) VALUES ('firebase', $1, $2)`, [uid(name), persons[name]]);
  };

  /** An account on the Auth emulator chat-service trusts, with the same uid as the login in worker-functions. */
  const signIn = async (name: string): Promise<void> => {
    const project = /FIREBASE_PROJECT_ID=(.+)/.exec(readFileSync(path.join(process.env.E2E_CHAT_STACK_DIR!, 'chat134-f1', 'env'), 'utf8'))![1];
    const account = { email: `${uid(name)}@example.test`, password: 'qa134-synthetic' };
    const created = await call(`${EMULATOR}/projects/${project}/accounts?key=local`, 'POST', { authorization: 'Bearer owner' }, { localId: uid(name), ...account });
    expect(created.status).toBe(200);
    const signedIn = await call(`${EMULATOR}/accounts:signInWithPassword?key=local`, 'POST', {}, { ...account, returnSecureToken: true });
    logins[name] = { authorization: `Bearer ${signedIn.body.idToken}` };
  };

  const staff = async (name: string, groupId: string): Promise<void> => {
    await pool.query(
      `INSERT INTO users (firebase_uid, email, display_name, role, status) VALUES ($1::varchar, $1::varchar || '@e2e.local', 'Team QA', 'recruiter', 'ACTIVE')`,
      [uid(name)],
    );
    await pool.query(`INSERT INTO iam.user_groups (user_id, group_id, tenant_id, assigned_by) VALUES ($1, $2, $3, $1)`, [uid(name), groupId, TENANT]);
    await person(name);
  };

  const provider = async (name: string): Promise<void> => {
    workers[name] = await one(`INSERT INTO workers (auth_uid, email, country) VALUES ($1::varchar, $1::varchar || '@e2e.local', 'AR') RETURNING id`, [uid(name)]);
    await person(name);
    await signIn(name);
  };

  const panel = (method: string, route: string, body?: unknown): Promise<Answer> =>
    call(`${API_URL}/api/admin/patients/${patientId}${route}`, method, admin, body);
  const itinerary = (route: string, body: unknown): Promise<Answer> =>
    panel('POST', `/contracted-services/${serviceId}/itinerary${route}`, body);
  const internal = (route: string): Promise<Answer> => call(`${API_URL}/api/internal${route}`, 'POST', { 'x-internal-secret': SECRET });

  /** The real sweep route. It only takes events older than a minute, so the pending ones are aged first. */
  const sweep = async (): Promise<{ status: string; error: string | null }[]> => {
    const { rows } = await pool.query<{ id: string }>(
      `UPDATE domain_events SET created_at = now() - interval '2 minutes'
        WHERE event = 'patient_chat.sync_requested' AND status = 'pending' AND payload->>'patientId' = $1 RETURNING id`,
      [patientId],
    );
    expect(rows.length).toBeGreaterThan(0); // the write asked for a sync
    expect((await internal('/events/sweep-safe?olderThanMinutes=1&limit=1000')).status).toBe(200);
    const after = await pool.query<{ status: string; error: string | null }>(
      `SELECT status, error FROM domain_events WHERE id = ANY($1::uuid[])`,
      [rows.map((r) => r.id)],
    );
    return after.rows;
  };
  const swept = async (): Promise<void> => {
    for (const event of await sweep()) expect(event).toEqual({ status: 'processed', error: null });
  };

  /** Roles by person, as chat-service lists them on its service route. */
  const participants = async (): Promise<Record<string, string>> => {
    const answer = await call(`${CHAT_URL}/v1/conversations/${conversationId}/participants`, 'GET', { authorization: `Bearer ${CALLER}` });
    expect(answer.status).toBe(200);
    return Object.fromEntries(answer.body.map((p: { participantRef: string; role: string }) => [p.participantRef, p.role]));
  };
  const myGroup = async (name: string): Promise<{ state: string; canWrite: boolean } | undefined> => {
    const answer = await call(`${CHAT_URL}/v1/me/conversations`, 'GET', logins[name]);
    expect(answer.status).toBe(200);
    return answer.body.conversations.find((c: { id: string }) => c.id === conversationId);
  };
  const keyStatus = async (name: string): Promise<number> =>
    (await call(`${CHAT_URL}/v1/me/conversations/${conversationId}/key`, 'GET', logins[name])).status;

  const allocate = async (slot: string, name: string): Promise<string> => {
    const answer = await itinerary(`/slots/${slot}/allocations`, { workerId: workers[name] });
    expect({ status: answer.status, code: answer.body?.code }).toEqual({ status: 201, code: undefined });
    return one(`SELECT id FROM patient_itinerary_assignment WHERE slot_id = $1 AND worker_id = $2 AND status = 'ACTIVE'`, [slot, workers[name]]);
  };
  const endAllocation = async (allocationId: string): Promise<void> => {
    const answer = await itinerary(`/allocations/${allocationId}/end`, { reasonCategory: 'OTHER', destination: 'RESERVE' });
    expect({ status: answer.status, code: answer.body?.code }).toEqual({ status: 200, code: undefined });
  };

  beforeAll(async () => {
    proxy = await startProxy();

    patientId = await one(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status) VALUES ($1, 'Paciente', 'Grupo QA', 'AR', 'PENDING_ADMISSION') RETURNING id`,
      [uid('patient')],
    );
    const groupId = await one(`INSERT INTO iam.permission_groups (tenant_id, name) VALUES ($1, $2) RETURNING id`, [TENANT, uid('group')]);
    await pool.query(`INSERT INTO iam.group_country_scopes (group_id, country, granted_by) VALUES ($1, 'AR', 'qa134')`, [groupId]);
    await pool.query(
      `INSERT INTO iam.group_permissions (group_id, permission_id) SELECT $1, id FROM iam.permissions WHERE resource = 'patient_chat' AND action = 'join'`,
      [groupId],
    );
    await staff('team', groupId);
    await staff('master', MASTER);
    await pool.query(`INSERT INTO iam.group_country_scopes (group_id, country, granted_by) VALUES ($1, 'AR', 'qa134') ON CONFLICT DO NOTHING`, [MASTER]);
    await signIn('team');
    await provider('first');
    await provider('second');

    // What admission asks for, through the same routes of the panel.
    const address = await panel('POST', '/addresses', { address_formatted: 'Calle QA 134', address_type: 'primary' });
    expect(address.status).toBe(201);
    const service = await panel('POST', '/contracted-services', {
      serviceCode: 'AT',
      addressId: address.body.data.id,
      providersNeeded: 2,
      schedule: [{ dayOfWeek: 1, startTime: '08:00', durationMinutes: 240 }],
      requiredProfessions: ['AT'],
      requiredSex: 'F',
      requiredExperience: 'QA',
      workSchedule: 'part-time',
      paymentDay: 'QA',
    });
    expect({ status: service.status, error: service.body?.error }).toEqual({ status: 201, error: undefined });
    serviceId = service.body.data.id;
    await seedPatientDiagnosis(pool, patientId);
    await pool.query(`UPDATE patients SET insurance_informed = 'Particular' WHERE id = $1`, [patientId]);
  }, 120_000);

  afterAll(async () => {
    proxy?.closeAllConnections();
    proxy?.close();
    await pool.query(`DELETE FROM iam.user_groups WHERE user_id LIKE $1`, [`qa134e2e-%-${RUN}`]);
    await pool.end();
  });

  let firstAllocation: string;
  let secondAllocation: string;

  it('admitting the patient creates the group, with the team member who holds the cell and not the Master without it', async () => {
    const admitted = await panel('POST', `/contracted-services/${serviceId}/activate-recruitment`, {});
    expect({ status: admitted.status, patient: admitted.body?.data?.patientStatus, error: admitted.body?.error }).toEqual({ status: 201, patient: 'SEARCHING', error: undefined });
    await swept();
    // The vacancy is born at admission: the providers are selected on it, and the itinerary gets two weekly slots.
    for (const name of ['first', 'second']) {
      await pool.query(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'SELECTED', 'import')`,
        [workers[name], admitted.body.data.vacancyId],
      );
    }
    slots = [];
    for (const weekday of [1, 2]) {
      slots.push(await one(
        `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
         VALUES ($1, $2, '10:00', 240, '[2026-01-01,)'::daterange, 'qa134', 'qa134') ON CONFLICT DO NOTHING RETURNING id`,
        [serviceId, weekday + 1],
      ));
    }

    const probe = await call(`${CHAT_URL}/v1/conversations`, 'POST', { authorization: `Bearer ${CALLER}` }, { kind: 'case_providers', externalRef: patientRefOf(patientId) });
    expect(probe).toMatchObject({ status: 409, body: { code: 'CONVERSATION_EXISTS' } }); // it was already there
    conversationId = probe.body.conversationId;

    expect((await pool.query(`SELECT iam.is_master_member($1) AS m`, [uid('master')])).rows[0].m).toBe(true);
    const inGroup = await participants();
    expect(inGroup[persons.team]).toBe('staff');
    expect(inGroup[persons.master]).toBeUndefined();
    expect(await myGroup('first')).toBeUndefined();
  });

  it('allocating a provider puts them in as member, and they see the group', async () => {
    firstAllocation = await allocate(slots[0], 'first');
    await swept();

    expect((await participants())[persons.first]).toBe('member');
    expect(await myGroup('first')).toMatchObject({ state: 'open', canWrite: true });
    expect(await keyStatus('first')).toBe(200);
  });

  it('ending the allocation takes the provider out and refuses them the key', async () => {
    await endAllocation(firstAllocation);
    await swept();

    const inGroup = await participants();
    expect(inGroup[persons.first]).toBeUndefined();
    expect(inGroup[persons.team]).toBe('staff');
    expect(await keyStatus('first')).toBe(403);
  });

  it('with chat-service down the allocation still succeeds; the daily routine puts the provider in afterwards', async () => {
    chatStack('stop-service');
    try {
      secondAllocation = await allocate(slots[1], 'second');
      const events = await sweep();
      expect(events.map((e) => e.status)).toEqual(events.map(() => 'failed'));
      expect(events[0].error).toMatch(/^chat-service POST conversations: /);
    } finally {
      chatStack('start-service');
    }
    expect((await participants())[persons.second]).toBeUndefined(); // the sweep does not retry a failed event
    expect((await internal('/events/sweep-safe?olderThanMinutes=1&limit=1000')).status).toBe(200);
    expect((await participants())[persons.second]).toBeUndefined();

    expect((await internal('/itinerary/daily')).status).toBe(200);
    expect((await participants())[persons.second]).toBe('member');
    // Not the key: the restarted stack's fake KMS draws a new master key and cannot open what it wrapped before.
    expect(await myGroup('second')).toMatchObject({ state: 'open', canWrite: true });
  }, 120_000);

  it('discharging the patient closes the group', async () => {
    await endAllocation(secondAllocation);
    await swept();
    expect(await myGroup('team')).toMatchObject({ state: 'open', canWrite: true });

    const discharged = await panel('POST', '/status-actions', { action: 'dar_alta' });
    expect({ status: discharged.status, code: discharged.body?.code }).toEqual({ status: 200, code: undefined });
    await swept();

    expect(await myGroup('team')).toMatchObject({ state: 'closed', canWrite: false });
  });
});
