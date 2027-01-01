/**
 * Spec 148, T024 (DF-6, CA-7): a deleted account drops out of the chat, and the deletion does not depend on the chat. Real
 * HTTP on worker-functions, real Postgres, chat-service, engine and Auth emulator; the chat-service process is stopped and
 * started by the test. Synthetic accounts only.
 *
 * Skipped unless E2E_CHAT_STACK=1 and E2E_CHAT_API_MODE=api-login (the API started with `chatStack134.sh api-login`: account
 * deletion needs the Auth emulator). Identity Toolkit is not configured there, so `DELETE /users/by-email` takes the path
 * where Firebase fails and the account leaves the database only.
 */
import { execFile, execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { type Server } from 'http';
import * as path from 'path';
import { promisify } from 'util';
import { Pool } from 'pg';
import { call, createStackAccount, startProxy, type Answer } from './helpers/chatStackHttp';
import { insertPerson } from './helpers/adminChatFixtures';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const API_URL = process.env.API_URL || 'http://localhost:8080';
const STACK_DIR = process.env.E2E_CHAT_STACK_DIR ?? '';
const HELPER = path.join(__dirname, 'helpers', 'chatStack134.sh');
const CHAT_URL = 'http://127.0.0.1:5170';
const CALLER = 'test-caller:caller@demo-project.iam.gserviceaccount.com';
const SECRET = 'test-secret-for-e2e-only';
const TENANT = '00000000-0000-0000-0000-000000000001';
const EVENT = 'chat_access.revoke_requested';
const TAG = `qa148del-${Date.now().toString(36)}`;

const suite = process.env.E2E_CHAT_STACK === '1' && process.env.E2E_CHAT_API_MODE === 'api-login' ? describe : describe.skip;

interface Account { uid: string; email: string; person: string; token: () => Promise<string> }

suite('148 account deletion and the chat, through the edge', () => {
  const pool = new Pool({ connectionString: DATABASE_URL, max: 4 });
  const uids: string[] = [];
  let proxy: Server;
  let staff: Account;

  const usersRow = (uid: string, email: string, role: string): Promise<unknown> => pool.query(
    `INSERT INTO users (firebase_uid, email, display_name, role, status, is_active, tenant_id) VALUES ($1, $2, 'Canario QA', $3, 'ACTIVE', true, $4)`,
    [uid, email, role, TENANT],
  );

  async function account(name: string, role = 'recruiter'): Promise<Account> {
    const uid = `${TAG}-${name}`;
    const email = `${uid}@example.test`;
    const claims = role === 'admin' ? { role: 'admin', country: 'AR' } : undefined;
    const token = await createStackAccount(STACK_DIR, { localId: uid, email, password: 'qa148-synthetic' }, claims);
    await usersRow(uid, email, role);
    uids.push(uid);
    return { uid, email, token, person: await insertPerson(pool, uid) };
  }

  /** A second login of the same person, with its account row. */
  async function secondLogin(of: Account): Promise<void> {
    const uid = `${of.uid}-second`;
    await usersRow(uid, `${uid}@example.test`, 'recruiter');
    await pool.query(`INSERT INTO iam.person_login (provider, uid, person_id) VALUES ('firebase', $1, $2)`, [uid, of.person]);
    uids.push(uid);
  }

  const asStaff = async (route: string, body?: unknown): Promise<Answer> =>
    call(`${API_URL}/api/admin/${route}`, 'DELETE', { authorization: `Bearer ${await staff.token()}` }, body);
  const byId = (a: Account): Promise<Answer> => asStaff(`users/${a.uid}`);
  const byEmail = (a: Account): Promise<Answer> => asStaff('users/by-email', { email: a.email });

  let chatStopped = false;
  // Never the sync form here: the proxy lives in this process, and the stopping service drains its calls through it.
  const chat = async (verb: 'stop-service' | 'start-service'): Promise<void> => {
    await promisify(execFile)('sh', [HELPER, verb]);
    chatStopped = verb === 'stop-service';
  };
  const suspended = (person: string): boolean => execFileSync('docker', [
    'exec', 'wf134chat-pg', 'psql', '-U', 'postgres', '-d', 'chat_service', '-tAc',
    `SELECT count(*) FROM chat.person_chat_access WHERE person_id = '${person}' AND suspended_at IS NOT NULL`,
  ]).toString().trim() === '1';
  const inChat = async (a: Account): Promise<number> =>
    (await call(`${CHAT_URL}/v1/me/conversations`, 'GET', { authorization: `Bearer ${await a.token()}` })).status;

  const events = async (person: string): Promise<{ status: string; payload: Record<string, unknown> }[]> => (await pool.query(
    `SELECT status, payload FROM domain_events WHERE event = $1 AND payload->>'personRoot' = $2`, [EVENT, person],
  )).rows;
  /** The chat sweep takes events older than a minute: age this person's one instead of waiting. */
  async function sweep(person: string): Promise<void> {
    await pool.query(`UPDATE domain_events SET created_at = now() - interval '2 minutes' WHERE event = $1 AND payload->>'personRoot' = $2`, [EVENT, person]);
    const answer = await call(`${API_URL}/api/internal/events/sweep-chat`, 'POST', { 'x-internal-secret': SECRET });
    expect(answer.status).toBe(200);
  }
  const ensurePerson = async (uid: string): Promise<string | null> =>
    (await pool.query<{ id: string | null }>(`SELECT iam.ensure_person('firebase', $1) AS id`, [uid])).rows[0].id;

  beforeAll(async () => {
    proxy = await startProxy({ apiUrl: API_URL, chatUrl: CHAT_URL, internalSecret: SECRET, caller: CALLER });
    staff = await account('staff', 'admin');
  }, 60_000);

  afterAll(async () => {
    proxy?.closeAllConnections();
    proxy?.close();
    await pool.query(`DELETE FROM domain_events WHERE event = $1`, [EVENT]);
    await pool.query(`DELETE FROM users WHERE firebase_uid = ANY($1)`, [uids]);
    await pool.end();
  });

  it('chat up: the deleted account is suspended at once, no event left', async () => {
    const target = await account('up');
    expect(suspended(target.person)).toBe(false);
    expect((await byId(target)).status).toBe(200);
    expect(suspended(target.person)).toBe(true);
    expect(await events(target.person)).toEqual([]);
  }, 60_000);

  describe('chat stopped (CA-7)', () => {
    // Only when a test died half way: a second start over a live service loses the pid of the first.
    afterEach(async () => {
      if (chatStopped) await chat('start-service');
    }, 120_000);

    it('the deletion answers 2xx and leaves 1 pending event with the person only; chat back: processed, suspended', async () => {
      const target = await account('down');
      await chat('stop-service');
      expect((await byId(target)).status).toBe(200);
      expect(await events(target.person)).toEqual([{ status: 'pending', payload: { personRoot: target.person } }]);
      await chat('start-service');
      expect(suspended(target.person)).toBe(false);
      await sweep(target.person);
      expect((await events(target.person)).map((e) => e.status)).toEqual(['processed']);
      expect(suspended(target.person)).toBe(true);
      // Registering again: the removed login does not come back, a new Firebase account is a new person.
      expect(await ensurePerson(target.uid)).toBeNull();
      const again = await ensurePerson(`${target.uid}-${randomUUID()}`);
      expect(again).not.toBeNull();
      expect(again).not.toBe(target.person);
      expect(suspended(again!)).toBe(false);
    }, 180_000);

    it('Firebase fails, database-only deletion: suspended by the late attempt although the login stays live in iam', async () => {
      const target = await account('mail');
      expect(await inChat(target)).toBe(200);
      await chat('stop-service');
      expect((await byEmail(target)).status).toBe(200);
      expect(await events(target.person)).toHaveLength(1);
      await chat('start-service');
      expect(await inChat(target)).toBe(200);
      await sweep(target.person);
      expect((await events(target.person)).map((e) => e.status)).toEqual(['processed']);
      expect(suspended(target.person)).toBe(true);
      expect(await inChat(target)).toBe(403);
      // Registering again here: the Firebase account survived, so it is the same person, still suspended.
      expect(await ensurePerson(target.uid)).toBe(target.person);
    }, 180_000);

    it('the person is active again before the late attempt: consumed, not suspended', async () => {
      const target = await account('back');
      await chat('stop-service');
      expect((await byId(target)).status).toBe(200);
      expect(await events(target.person)).toHaveLength(1);
      await secondLogin(target);
      await chat('start-service');
      await sweep(target.person);
      expect((await events(target.person)).map((e) => e.status)).toEqual(['processed']);
      expect(suspended(target.person)).toBe(false);
    }, 180_000);
  });

  it.each([['by id', byId], ['by e-mail', byEmail]])('two logins, deleting one %s does not suspend', async (_name, remove) => {
    const target = await account(`two-${_name.replace(/\W/g, '')}`);
    await secondLogin(target);
    expect((await remove(target)).status).toBe(200);
    expect(suspended(target.person)).toBe(false);
    expect(await events(target.person)).toEqual([]);
  }, 60_000);
});
