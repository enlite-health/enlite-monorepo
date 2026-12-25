/**
 * person-root-route.e2e.test.ts — `GET /v1/persons/root` over real HTTP and a real database (spec 134).
 *
 * Same mould as `person-tree-route.e2e.test.ts`. Synthetic fixtures, no PII. `iam.*` is append-only, so nothing is deleted.
 * Only substitution: Google's OIDC verification (`OAuth2Client.verifyIdToken`), which accepts `valid-service-oidc` only.
 */
import { randomBytes } from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { Pool } from 'pg';
import { tokenMock, montarAppDeFamilia, type AppDeFamilia } from './helpers/permissionFamilyHarness';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const RUN = randomBytes(4).toString('hex');
const OIDC_OK = 'valid-service-oidc';
const SA_OK = 'chat-service@e2e.iam.gserviceaccount.com';
const SA_OTHER = 'other-sa@e2e.iam.gserviceaccount.com';

describe('GET /v1/persons/root — real HTTP, real database (spec 134)', () => {
  let pool: Pool;
  let app: AppDeFamilia;
  const previousEnv: Record<string, string | undefined> = {};
  const oidc = { Authorization: `Bearer ${OIDC_OK}` };

  const call = async (query: string, headers: Record<string, string> = oidc) => {
    const res = await fetch(`${app.url}/v1/persons/root${query}`, { headers });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  /** A person is born unmerged (trigger); the merge is a later UPDATE by the owner. */
  const person = async (mergedInto?: string): Promise<string> => {
    const id: string = (await pool.query(`INSERT INTO iam.person DEFAULT VALUES RETURNING id`)).rows[0].id;
    if (mergedInto) await pool.query(`UPDATE iam.person SET merged_into_id = $1, merged_at = now() WHERE id = $2`, [mergedInto, id]);
    return id;
  };
  const login = async (personId: string, label: string): Promise<string> => {
    const uid = `CANARIO-134-${label}-${RUN}`;
    await pool.query(`INSERT INTO iam.person_login (provider, uid, person_id) VALUES ('firebase', $1, $2)`, [uid, personId]);
    return uid;
  };
  const countPeople = async (): Promise<number> =>
    (await pool.query(`SELECT count(*)::int AS n FROM iam.person`)).rows[0].n;

  beforeAll(async () => {
    for (const [k, v] of Object.entries({
      USE_MOCK_AUTH: 'true',
      DATABASE_URL,
      INTERNAL_TOKEN_SECRET: 'test-secret-for-e2e-only',
      CLOUD_RUN_SERVICE_URL: 'https://wf.e2e.local',
      PERSON_TREE_ALLOWED_SAS: SA_OK,
      E2E_TREE_SA_EMAIL: SA_OK,
    })) {
      previousEnv[k] = process.env[k];
      process.env[k] = v;
    }
    pool = new Pool({ connectionString: DATABASE_URL });
    jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation((async (opts: { idToken: string }) => {
      if (opts.idToken !== OIDC_OK) throw new Error('Invalid token');
      return { getPayload: () => ({ email: process.env.E2E_TREE_SA_EMAIL, email_verified: true }) };
    }) as never);
    app = await montarAppDeFamilia({
      montarRotas: ({ app: expressApp }) => {
        const { requirePersonTreeService } = require('@modules/identity/interfaces/middleware/requirePersonTreeService');
        const { createPersonTreeRouter } = require('@modules/identity/interfaces/personTreeRoute');
        const { DatabaseConnection } = require('@shared/database/DatabaseConnection');
        expressApp.use('/v1', createPersonTreeRouter(requirePersonTreeService, DatabaseConnection.getInstance().getPool()));
      },
    });
  }, 30000);

  afterAll(async () => {
    jest.restoreAllMocks();
    await app?.fechar();
    const { DatabaseConnection } = await import('@shared/database/DatabaseConnection');
    await DatabaseConnection.getInstance().close();
    await pool.end();
    for (const [k, v] of Object.entries(previousEnv)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  });

  it('live login → 200 with personId and no other field', async () => {
    const solo = await person();
    const uid = await login(solo, 'live');
    expect(await call(`?login=${uid}`)).toEqual({ status: 200, body: { personId: solo } });
  });

  it('existing personId → 200 with the root', async () => {
    const solo = await person();
    expect(await call(`?personId=${solo}`)).toEqual({ status: 200, body: { personId: solo } });
  });

  it('login of an absorbed person → the person that stayed', async () => {
    const root = await person();
    const absorbed = await person(await person(root));
    const uid = await login(absorbed, 'absorbed');
    expect(await call(`?login=${uid}`)).toEqual({ status: 200, body: { personId: root } });
  });

  it('absorbed personId → the person that stayed', async () => {
    const root = await person();
    const absorbed = await person(root);
    expect(await call(`?personId=${absorbed}`)).toEqual({ status: 200, body: { personId: root } });
  });

  it.each([
    ['neither parameter', ''],
    ['both parameters', '?login=CANARIO-134&personId=00000000-0000-4000-8000-0000000000ff'],
    ['empty login', '?login='],
    ['empty personId', '?personId='],
    ['repeated login', '?login=CANARIO-134&login=CANARIO-134'],
    ['repeated personId', '?personId=00000000-0000-4000-8000-0000000000ff&personId=00000000-0000-4000-8000-0000000000ff'],
    ['personId that is not a uuid', '?personId=not-a-uuid'],
  ])('400: %s', async (_case, query) => {
    expect((await call(query)).status).toBe(400);
  });

  it('unknown login → 404 and no person is created', async () => {
    const before = await countPeople();
    expect((await call(`?login=CANARIO-134-unknown-${RUN}`)).status).toBe(404);
    expect(before).toBeGreaterThan(0);
    expect(await countPeople()).toBe(before);
  });

  it('removed login → 404', async () => {
    const uid = await login(await person(), 'removed');
    await pool.query(
      `UPDATE iam.person_login SET removed_at = now(), removed_reason = 'account_deleted' WHERE provider = 'firebase' AND uid = $1`,
      [uid],
    );
    expect((await call(`?login=${uid}`)).status).toBe(404);
  });

  it('unknown personId → 404', async () => {
    expect((await call('?personId=00000000-0000-4000-8000-0000000000ff')).status).toBe(404);
  });

  it('no credential → 403, even for an existing person', async () => {
    expect((await call(`?personId=${await person()}`, {})).status).toBe(403);
  });

  it('invalid OIDC → 403', async () => {
    expect((await call(`?personId=${await person()}`, { Authorization: 'Bearer forged-oidc' })).status).toBe(403);
  });

  it('end user token → 403', async () => {
    const headers = { Authorization: tokenMock('e2e-root-user', 'worker') };
    expect((await call(`?personId=${await person()}`, headers)).status).toBe(403);
  });

  it('valid OIDC from an account outside the list → 403', async () => {
    process.env.E2E_TREE_SA_EMAIL = SA_OTHER;
    try {
      expect((await call(`?personId=${await person()}`)).status).toBe(403);
    } finally {
      process.env.E2E_TREE_SA_EMAIL = SA_OK;
    }
  });

  it('empty allow list → 403', async () => {
    process.env.PERSON_TREE_ALLOWED_SAS = '';
    try {
      expect((await call(`?personId=${await person()}`)).status).toBe(403);
    } finally {
      process.env.PERSON_TREE_ALLOWED_SAS = SA_OK;
    }
  });
});
