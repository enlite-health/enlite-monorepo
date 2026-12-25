/**
 * chat-push-route.e2e.test.ts — `POST /v1/persons/:personId/chat-push` over real HTTP and a real database (spec 134).
 *
 * Same mould as `person-tree-route.e2e.test.ts`. Synthetic fixtures, no PII. `iam.*` is append-only, so nothing there is deleted.
 * Only two substitutions: Google's OIDC verification (`OAuth2Client.verifyIdToken`) and FCM `messaging` — nothing leaves the process.
 */
// Counts every call to the real `admin.messaging()`. Patched on the namespace itself: a spread would drop its getters.
jest.mock('firebase-admin', () =>
  Object.defineProperty(jest.requireActual('firebase-admin'), 'messaging', { value: jest.fn(), enumerable: true }),
);

import { randomBytes, randomUUID } from 'crypto';
import * as admin from 'firebase-admin';
import { OAuth2Client } from 'google-auth-library';
import { Pool } from 'pg';
import { tokenMock, montarAppDeFamilia, type AppDeFamilia } from './helpers/permissionFamilyHarness';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = randomBytes(4).toString('hex');
const OIDC_OK = 'valid-service-oidc';
const SA_OK = 'chat-service@e2e.iam.gserviceaccount.com';
const SA_OTHER = 'other-sa@e2e.iam.gserviceaccount.com';
const CANARY = 'CANARIO-134';
/** KMS is base64 passthrough under NODE_ENV=test. */
const seal = (plain: string) => Buffer.from(plain, 'utf8').toString('base64');

describe('POST /v1/persons/:personId/chat-push — real HTTP, real database (spec 134)', () => {
  let pool: Pool;
  let app: AppDeFamilia;
  const previousEnv: Record<string, string | undefined> = {};
  const workers: string[] = [];
  const pushes: Array<Record<string, unknown>> = [];
  let pushesInTotal = 0;
  let fcmError: string | null = null;
  const messagingDouble = {
    send: async (message: Record<string, unknown>) => {
      pushes.push(message);
      pushesInTotal += 1;
      if (fcmError) throw Object.assign(new Error('refused'), { code: fcmError });
      return 'projects/e2e/messages/1';
    },
  };
  const oidc = { Authorization: `Bearer ${OIDC_OK}` };

  const call = async (personId: string, body: unknown, headers: Record<string, string> = oidc) => {
    const res = await fetch(`${app.url}/v1/persons/${personId}/chat-push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const person = async (): Promise<string> => (await pool.query(`INSERT INTO iam.person DEFAULT VALUES RETURNING id`)).rows[0].id;
  const absorb = (absorbed: string, survivor: string) =>
    pool.query(`UPDATE iam.person SET merged_into_id = $1, merged_at = now() WHERE id = $2`, [survivor, absorbed]);
  /** A worker file whose login belongs to `personId`; `token` = `undefined` means no device at all. */
  const worker = async (personId: string, token?: string | null, name = 'synthetic', status = 'REGISTERED'): Promise<string> => {
    const id = randomUUID();
    const uid = `chatpush-${id}-${RUN}`;
    workers.push(id);
    await pool.query(`INSERT INTO iam.person_login (provider, uid, person_id) VALUES ('firebase', $1, $2)`, [uid, personId]);
    await pool.query(
      `INSERT INTO workers (id, auth_uid, email, phone, status, is_test, first_name_encrypted) VALUES ($1,$2,$3,$4,$6,true,$5)`,
      [id, uid, `${id}@exemplo.invalid`, `+00${BigInt('0x' + randomBytes(5).toString('hex'))}`, seal(name), status],
    );
    if (token !== undefined) {
      await pool.query(
        `INSERT INTO worker_devices (worker_id, installation_id, public_key, fcm_token_enc) VALUES ($1,$2,'pk-synthetic',$3)`,
        [id, randomUUID(), token === null ? null : seal(token)],
      );
    }
    return id;
  };

  beforeAll(async () => {
    for (const [k, v] of Object.entries({
      USE_MOCK_AUTH: 'true',
      DATABASE_URL,
      INTERNAL_TOKEN_SECRET: 'test-secret-for-e2e-only',
      CLOUD_RUN_SERVICE_URL: 'https://wf.e2e.local',
      CHAT_PUSH_ALLOWED_SAS: ` ${SA_OK} , another-listed@e2e.iam.gserviceaccount.com`,
      E2E_CHAT_PUSH_SA_EMAIL: SA_OK,
    })) {
      previousEnv[k] = process.env[k];
      process.env[k] = v;
    }
    pool = new Pool({ connectionString: DATABASE_URL });
    jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation((async (opts: { idToken: string }) => {
      if (opts.idToken !== OIDC_OK) throw new Error('Invalid token');
      return { getPayload: () => ({ email: process.env.E2E_CHAT_PUSH_SA_EMAIL, email_verified: true }) };
    }) as never);
    app = await montarAppDeFamilia({
      montarRotas: ({ app: expressApp }) => {
        const identity = require('@modules/identity');
        const { DatabaseConnection } = require('@shared/database/DatabaseConnection');
        const db = DatabaseConnection.getInstance().getPool();
        const sender = new identity.FcmReminderPushSender(db, new identity.KmsTokenCipher(), () => messagingDouble, 'chat-push');
        expressApp.use('/v1', identity.createChatPushRoutes(identity.requireChatPushService, identity.ChatPushController.fromPool(db, sender)));
      },
    });
  }, 30000);

  beforeEach(() => {
    pushes.length = 0;
    fcmError = null;
  });

  afterAll(async () => {
    const realCalls = (admin.messaging as jest.Mock).mock.calls.length;
    jest.restoreAllMocks();
    await pool.query(`DELETE FROM worker_devices WHERE worker_id = ANY($1::uuid[])`, [workers]);
    await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [workers]);
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    await pool.end();
    for (const [k, v] of Object.entries(previousEnv)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    // Asserted after the teardown: a failure above it would leave the server open and hang jest.
    // eslint-disable-next-line no-console
    console.log(`FCM CALLS: real=${realCalls} double=${pushesInTotal}`);
    expect(realCalls).toBe(0);
    expect(pushesInTotal).toBeGreaterThan(0);
  });

  it('person with an active device and token → 200 sent, one push', async () => {
    const p = await person();
    await worker(p, 'tok-synthetic-sent');
    expect(await call(p, { conversationId: randomUUID() })).toEqual({ status: 200, body: { status: 'sent' } });
    expect(pushes).toHaveLength(1);
    expect(pushes[0].token).toBe('tok-synthetic-sent');
  });

  it('no worker, no device or no token → 200 no_device, zero pushes', async () => {
    const family = await person();
    const noDevice = await person();
    await worker(noDevice);
    const noToken = await person();
    await worker(noToken, null);
    for (const p of [family, noDevice, noToken]) {
      expect(await call(p, { conversationId: randomUUID() })).toEqual({ status: 200, body: { status: 'no_device' } });
    }
    expect(pushes).toHaveLength(0);
  });

  it('FCM refuses the token for good → 200 failed', async () => {
    const p = await person();
    await worker(p, 'tok-synthetic-dead');
    fcmError = 'messaging/registration-token-not-registered';
    expect(await call(p, { conversationId: randomUUID() })).toEqual({ status: 200, body: { status: 'failed' } });
    expect(pushes).toHaveLength(1);
  });

  it('FCM unavailable → 503 PUSH_TRANSIENT', async () => {
    const p = await person();
    await worker(p, 'tok-synthetic-retry');
    fcmError = 'messaging/server-unavailable';
    expect(await call(p, { conversationId: randomUUID() })).toEqual({ status: 503, body: { code: 'PUSH_TRANSIENT' } });
    expect(pushes).toHaveLength(1);
  });

  it('unknown person → 404 PERSON_NOT_FOUND', async () => {
    expect(await call(randomUUID(), { conversationId: randomUUID() })).toEqual({ status: 404, body: { code: 'PERSON_NOT_FOUND' } });
    expect(pushes).toHaveLength(0);
  });

  it('malformed input → 400, without touching the database or FCM', async () => {
    const p = await person();
    await worker(p, 'tok-synthetic-400');
    // The first thing the use case does with the database.
    const { PgWorkerDeviceRepository } = await import('@modules/identity/infrastructure/PgWorkerDeviceRepository');
    const lookup = jest.spyOn(PgWorkerDeviceRepository.prototype, 'findWorkersWithPushOf');
    const forms: Array<[string, unknown]> = [
      ['not-a-uuid', { conversationId: randomUUID() }],
      [p, { conversationId: 'not-a-uuid' }],
      [p, {}],
      [p, undefined],
    ];
    for (const [personId, body] of forms) expect((await call(personId, body)).status).toBe(400);
    expect(lookup).not.toHaveBeenCalled();
    expect(pushes).toHaveLength(0);
    // positive control: the same spy does see a valid request
    expect((await call(p, { conversationId: randomUUID() })).status).toBe(200);
    expect(lookup).toHaveBeenCalledTimes(1);
    lookup.mockRestore();
  });

  it('any extra field → 400, zero pushes', async () => {
    const p = await person();
    await worker(p, 'tok-synthetic-extra');
    const res = await call(p, { conversationId: randomUUID(), text: `${CANARY} synthetic` });
    expect(res.status).toBe(400);
    expect(pushes).toHaveLength(0);
  });

  it('no credential, bad OIDC, unlisted account, empty list or user token → 403', async () => {
    const p = await person();
    await worker(p, 'tok-synthetic-403');
    const body = { conversationId: randomUUID() };
    expect((await call(p, body, {})).status).toBe(403);
    expect((await call(p, body, { Authorization: 'Bearer forged-oidc' })).status).toBe(403);
    expect((await call(p, body, { Authorization: `Bearer ${tokenMock(`user-${RUN}`, `user-${RUN}@exemplo.invalid`)}` })).status).toBe(403);
    expect((await call(p, body, { 'X-Internal-Secret': 'test-secret-for-e2e-only' })).status).toBe(403);
    process.env.E2E_CHAT_PUSH_SA_EMAIL = SA_OTHER;
    expect((await call(p, body)).status).toBe(403);
    process.env.E2E_CHAT_PUSH_SA_EMAIL = SA_OK;
    const list = process.env.CHAT_PUSH_ALLOWED_SAS;
    process.env.CHAT_PUSH_ALLOWED_SAS = '';
    expect((await call(p, body)).status).toBe(403);
    process.env.CHAT_PUSH_ALLOWED_SAS = list;
    expect(pushes).toHaveLength(0);
    // positive control: the same person and body pass with the listed account
    expect((await call(p, body)).status).toBe(200);
  });

  it('a person absorbed by another still gets it', async () => {
    const survivor = await person();
    const absorbed = await person();
    await worker(survivor, 'tok-synthetic-survivor');
    await absorb(absorbed, survivor);
    expect(await call(absorbed, { conversationId: randomUUID() })).toEqual({ status: 200, body: { status: 'sent' } });
    expect(pushes.map((m) => m.token)).toEqual(['tok-synthetic-survivor']);
  });

  it('a disabled account gets no push; the active control does', async () => {
    const gone = await person();
    await worker(gone, 'tok-synthetic-disabled', 'synthetic', 'DISABLED');
    expect(await call(gone, { conversationId: randomUUID() })).toEqual({ status: 200, body: { status: 'no_device' } });
    expect(pushes).toHaveLength(0);

    const active = await person();
    await worker(active, 'tok-synthetic-active');
    expect(await call(active, { conversationId: randomUUID() })).toEqual({ status: 200, body: { status: 'sent' } });
    expect(pushes.map((m) => m.token)).toEqual(['tok-synthetic-active']);
  });

  it('captured body has identifiers only', async () => {
    const p = await person();
    const id = await worker(p, 'tok-synthetic-body', CANARY);
    const conversationId = randomUUID();
    expect((await call(p, { conversationId })).body).toEqual({ status: 'sent' });
    const row = (await pool.query(`SELECT first_name_encrypted FROM workers WHERE id = $1`, [id])).rows[0];
    const count = (haystack: string) => haystack.split(CANARY).length - 1;
    const inPush = count(JSON.stringify(pushes));
    const control = count(Buffer.from(row.first_name_encrypted, 'base64').toString('utf8'));
    // eslint-disable-next-line no-console
    console.log(`PUSH BODY: canary=${inPush} control=${control}`);
    expect(inPush).toBe(0);
    expect(control).toBe(1);
    expect(pushes).toEqual([
      {
        token: 'tok-synthetic-body',
        notification: { title: 'Enlite', body: 'Tenés un mensaje nuevo.' },
        data: { type: 'chat_message', conversationId },
        android: { priority: 'high', notification: { tag: conversationId } },
      },
    ]);
  });
});
