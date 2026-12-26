/**
 * worker-merge-keeps-fields.e2e.test.ts @integration
 *
 * Joining two accounts keeps the data, and the cleanup of test fixtures can delete what a join produced. Real routes over HTTP, real
 * Postgres. The database belongs to `enlite_app`, a login that is NOT a superuser, as in production; the cleanup also runs as a member
 * of `app_runtime`, as in the stage. The superuser only seeds and reads back. Synthetic data only.
 */
import { randomUUID } from 'crypto';
import { deleteTestMergeTrail } from '../../src/modules/worker/infrastructure/testWorkerMergeTrail';
import { CleanupTestFixturesByIdsUseCase } from '../../src/application/testFixtures/CleanupTestFixturesByIdsUseCase';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { completeWorkerProfile } from './helpers/aptoWorkerFixture';
import { montarAppDeFamilia, tokenMock, type AppDeFamilia } from './helpers/permissionFamilyHarness';
import { createPlainOwnerDb, type PlainOwnerDb } from './helpers/plainOwnerDb';

jest.setTimeout(300_000);
const TAG = `wmkf${Date.now()}`;
const enc = (plain: string): string => Buffer.from(plain, 'utf8').toString('base64');
const bytes = (...hex: string[]): Buffer[] => hex.map((h) => Buffer.from(h, 'hex'));

/** Every profile column a join must carry, with one value per account. */
const TEXT_COLUMNS = [
  'first_name_encrypted', 'last_name_encrypted', 'sex_encrypted', 'gender_encrypted', 'birth_date_encrypted',
  'document_number_encrypted', 'document_type', 'languages_encrypted', 'profile_photo_url_encrypted', 'linkedin_url_encrypted',
  'sexual_orientation_encrypted', 'race_encrypted', 'religion_encrypted', 'weight_kg_encrypted', 'height_cm_encrypted',
  'knowledge_level', 'title_certificate', 'years_experience',
];
const LIST_COLUMNS = ['experience_types', 'preferred_types', 'preferred_age_range', 'hobbies', 'diagnostic_preferences'];
const BIDX_COLUMNS = ['name_trgm_bidx', 'sex_bidx', 'languages_bidx'];
const COLUMNS = [...TEXT_COLUMNS, ...LIST_COLUMNS, 'profession', 'occupation'];

type Row = Record<string, unknown>;
const profile = (who: string, profession: string): Row => ({
  ...Object.fromEntries(TEXT_COLUMNS.map((c, i) => [c, `${who.slice(0, 4)}-${i}`])),
  ...Object.fromEntries(LIST_COLUMNS.map((c) => [c, [`${who}:${c}`]])),
  profession, occupation: profession,
});
const emptyProfile = (text: string | null, list: string[] | null): Row => ({
  ...Object.fromEntries(TEXT_COLUMNS.map((c) => [c, text])),
  ...Object.fromEntries(LIST_COLUMNS.map((c) => [c, list])),
});

let db: PlainOwnerDb;
type Role = 'owner' | 'runtime';
const apps = {} as Record<Role, AppDeFamilia>;
/** Some use cases ask for the pool on each request, so the role is set again before every call. */
function connectAs(role: Role): void {
  const connection = DatabaseConnection.getInstance();
  jest.spyOn(connection, 'getPool').mockReturnValue(db[role] as never);
  jest.spyOn(connection, 'getSystemPool').mockReturnValue(db[role] as never);
}

async function appAs(role: Role): Promise<AppDeFamilia> {
  connectAs(role);
  const { AdminDedupController } = await import('../../src/interfaces/controllers/dedup/AdminDedupController');
  const { createDedupRoutes } = await import('../../src/interfaces/routes/dedupRoutes');
  const { AdminTestFixturesController } = await import('../../src/interfaces/controllers/testFixtures/AdminTestFixturesController');
  const { createTestFixturesRoutes } = await import('../../src/interfaces/routes/testFixturesRoutes');
  return montarAppDeFamilia({
    enforcedRoutes: '',
    montarRotas: ({ app, auth, permissions }) => {
      app.use('/api/admin/dedup', createDedupRoutes(new AdminDedupController(), auth, permissions));
      app.use('/api/admin/test-fixtures', createTestFixturesRoutes(new AdminTestFixturesController(), auth, permissions));
    },
  });
}
async function post(role: Role, path: string, body: unknown): Promise<{ status: number; body: any }> {
  connectAs(role);
  const res = await fetch(`${apps[role].url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: tokenMock(`${TAG}-staff`, 'admin', 'AR') },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

let seq = 0;
async function account(fields: Row = {}, isTest = true): Promise<string> {
  const uid = `${TAG}-${(seq += 1)}`;
  const row: Row = { auth_uid: uid, email: `${uid}@e2e.local`, country: 'AR', status: 'INCOMPLETE_REGISTER', is_test: isTest, ...fields };
  const cols = Object.keys(row);
  const { rows } = await db.admin.query<{ id: string }>(
    `INSERT INTO workers (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(row));
  return rows[0].id;
}
const read = async (id: string): Promise<Row> => (await db.admin.query('SELECT * FROM workers WHERE id = $1', [id])).rows[0];
const pick = (row: Row, cols: string[]): Row => Object.fromEntries(cols.map((c) => [c, row[c]]));
async function join(survivorId: string, absorbedId: string): Promise<string[]> {
  const res = await post('owner', '/api/admin/dedup/merge', { survivorId, absorbedIds: [absorbedId] });
  expect(res).toMatchObject({ status: 200, body: { success: true } });
  const { rows } = await db.admin.query('SELECT fields_filled FROM worker_merge_audit WHERE absorbed_id = $1', [absorbedId]);
  expect(rows).toHaveLength(1);
  return rows[0].fields_filled;
}

const mockAuthBefore = process.env.USE_MOCK_AUTH;
beforeAll(async () => {
  process.env.USE_MOCK_AUTH = 'true'; // the app runs in this process, and CI only sets it in the API container
  db = await createPlainOwnerDb(`e2e_merge_keeps_${Date.now()}`);
  apps.owner = await appAs('owner');
  apps.runtime = await appAs('runtime');
});
afterAll(async () => {
  await apps.owner?.fechar();
  await apps.runtime?.fechar();
  jest.restoreAllMocks();
  await db?.drop();
  if (mockAuthBefore === undefined) delete process.env.USE_MOCK_AUTH;
  else process.env.USE_MOCK_AUTH = mockAuthBefore;
});

describe('joining accounts keeps the data', () => {
  it('a complete account joined into a new login leaves the survivor REGISTERED, with nothing missing', async () => {
    const absorbed = await account();
    await completeWorkerProfile(db.admin, absorbed);
    const survivor = await account({ ...emptyProfile('', []), document_type: null, document_number_encrypted: null });

    await join(survivor, absorbed);

    const missing = await db.admin.query('SELECT fn_worker_missing_fields($1) AS missing', [survivor]);
    expect(missing.rows[0].missing).toEqual([]);
    expect(await read(survivor)).toMatchObject({
      status: 'REGISTERED', title_certificate: 'DEGREE', experience_types: ['TEA'], preferred_types: ['TEA'], preferred_age_range: ['CHILD'],
    });
  });

  it.each([['NULL', null, null], ['empty string and empty list', '', []]] as Array<[string, string | null, string[] | null]>)(
    'fills every empty column (%s), carries the blind indexes and reports what it filled', async (_name, text, list) => {
      const theirs = { ...profile('absorbed', 'AT'), name_trgm_bidx: bytes('a1', 'a2'), sex_bidx: bytes('b1')[0], languages_bidx: bytes('c1') };
      const absorbed = await account(theirs);
      const survivor = await account(emptyProfile(text, list));

      const filled = await join(survivor, absorbed);

      expect(pick(await read(survivor), Object.keys(theirs))).toEqual(theirs);
      expect([...filled].sort()).toEqual([...COLUMNS].sort());
    });

  it('never overwrites a real value of the survivor, nor lends it an index of another value', async () => {
    const mine = profile('survivor', 'CAREGIVER');
    const absorbed = await account({ ...profile('absorbed', 'AT'), name_trgm_bidx: bytes('a1'), sex_bidx: bytes('b1')[0], languages_bidx: bytes('c1') });
    const survivor = await account(mine);

    const filled = await join(survivor, absorbed);

    const after = await read(survivor);
    expect(pick(after, COLUMNS)).toEqual(mine);
    expect(pick(after, BIDX_COLUMNS)).toEqual({ name_trgm_bidx: null, sex_bidx: null, languages_bidx: null });
    expect(filled).toEqual([]);
  });

  it('a name made of both accounts is searchable by both halves', async () => {
    const absorbed = await account({ last_name_encrypted: enc('Last'), name_trgm_bidx: bytes('a1', 'a2') });
    const survivor = await account({ first_name_encrypted: enc('First'), name_trgm_bidx: bytes('a2', 'a3') });

    expect(await join(survivor, absorbed)).toEqual(['last_name_encrypted']);

    const after = await read(survivor);
    expect(after).toMatchObject({ first_name_encrypted: enc('First'), last_name_encrypted: enc('Last') });
    expect((after.name_trgm_bidx as Buffer[]).map((b) => b.toString('hex')).sort()).toEqual(['a1', 'a2', 'a3']);
  });

  it('a survivor whose phone is an empty string receives the phone', async () => {
    const phone = `+54911${String(Date.now()).slice(-8)}`;
    const absorbed = await account({ phone, whatsapp_phone_encrypted: enc(phone) });
    const survivor = await account({ phone: '', whatsapp_phone_encrypted: '' });
    await join(survivor, absorbed);
    expect(await read(survivor)).toMatchObject({ phone, whatsapp_phone_encrypted: enc(phone) });
    expect((await read(absorbed)).phone).toBeNull();
  });
});

describe.each(['owner', 'runtime'] as const)('cleanup by ids after a join, connected as the %s role', (role) => {
  const cleanup = async (...workers: string[]) => {
    const res = await post(role, '/api/admin/test-fixtures/cleanup', { ids: { workers } });
    expect(res).toMatchObject({ status: 200, body: { success: true } });
    return res.body.data as { deleted: Record<string, number>; remaining: { workers: string[] } };
  };
  /** Every row the cleanup may touch, for these accounts. */
  const state = async (...ids: string[]) => {
    const audits = (await db.admin.query('SELECT * FROM worker_merge_audit WHERE survivor_id = ANY($1) OR absorbed_id = ANY($1) ORDER BY id', [ids])).rows;
    const snapshots = (await db.admin.query('SELECT * FROM worker_merge_snapshots WHERE absorbed_worker_id = ANY($1) ORDER BY id', [ids])).rows;
    const workers = (await db.admin.query('SELECT * FROM workers WHERE id = ANY($1) ORDER BY id', [ids])).rows;
    return { audits, snapshots, workers };
  };
  const pair = async (survivorIsTest: boolean, absorbedIsTest: boolean) => {
    const [survivor, absorbed] = [await account({}, survivorIsTest), await account({}, absorbedIsTest)];
    await join(survivor, absorbed);
    return { survivor, absorbed, before: await state(survivor, absorbed) };
  };

  it('is not a superuser', async () => {
    const { rows } = await db[role].query('SELECT rolsuper OR rolbypassrls AS strong FROM pg_roles WHERE rolname = current_user');
    expect(rows).toEqual([{ strong: false }]);
  });

  it('deletes both test accounts with their audit and snapshot, and nothing of another pair', async () => {
    const other = await pair(false, false);
    const { survivor, absorbed, before } = await pair(true, true);
    expect(before).toMatchObject({ audits: [{}], snapshots: [{}], workers: [{}, {}] });

    const res = await cleanup(survivor, absorbed);

    expect(res.remaining.workers).toEqual([]);
    expect(res.deleted).toMatchObject({ workers: 2, worker_merge_audit: 1, worker_merge_snapshots: 1 });
    expect(await state(survivor, absorbed)).toEqual({ audits: [], snapshots: [], workers: [] });
    expect(await state(other.survivor, other.absorbed)).toEqual(other.before);
  });

  it.each([['real survivor', false, true], ['real absorbed', true, false], ['two real accounts', false, false]] as Array<[string, boolean, boolean]>)(
    'refuses a pair with a real account (%s): audit, snapshot and both accounts stay', async (_name, survivorIsTest, absorbedIsTest) => {
      const { survivor, absorbed, before } = await pair(survivorIsTest, absorbedIsTest);
      for (const ids of [[survivor, absorbed], [survivor], [absorbed]]) {
        const res = await cleanup(...ids);
        expect([...res.remaining.workers].sort()).toEqual([...ids].sort());
        expect(res.deleted).toMatchObject({ workers: 0, worker_merge_audit: 0, worker_merge_snapshots: 0 });
        expect(await state(survivor, absorbed)).toEqual(before);
      }
    });

  it('the DELETE of the trail refuses a pair with a real account by itself, whatever the caller asks', async () => {
    const { survivor, absorbed, before } = await pair(true, false);
    const client = await db[role].connect();
    try {
      expect(await deleteTestMergeTrail(client, [survivor, absorbed])).toEqual({ worker_merge_audit: 0, worker_merge_snapshots: 0 });
    } finally {
      client.release();
    }
    expect(await state(survivor, absorbed)).toEqual(before);
  });

  it.each([['real absorbed', true], ['real survivor', false]] as Array<[string, boolean]>)(
    'a merge committed between the check and the transaction never costs the real account anything (%s)', async (_name, testSurvives) => {
      const [test, real] = [await account(), await account({}, false)];
      let before: Awaited<ReturnType<typeof state>> | undefined;
      const racing = {
        connect: async () => {
          const client = await db[role].connect();
          return {
            release: () => client.release(),
            query: async (sql: string, params?: unknown[]) => {
              if (sql === 'BEGIN') {
                await (testSurvives ? join(test, real) : join(real, test));
                before = await state(real);
              }
              return client.query(sql, params);
            },
          };
        },
      };
      const run = new CleanupTestFixturesByIdsUseCase(racing as never, { deleteAllObjects: async () => 0 }, { unpublish: async () => undefined })
        .execute({ workers: [test, real] });

      if (testSurvives) await expect(run).rejects.toMatchObject({ code: '23503' });
      else expect((await run).remaining.workers).toEqual([real]);
      expect(before).toMatchObject({ audits: [{}], workers: [{}] });
      expect(await state(real)).toEqual(before);
    });

  it('a chain that reaches a real account is refused whole', async () => {
    const [last, middle, real] = [await account(), await account(), await account({}, false)];
    await join(middle, real);
    await join(last, middle);
    const before = await state(last, middle, real);
    const res = await cleanup(last, middle, real);
    expect(res.remaining.workers).toHaveLength(3);
    expect(await state(last, middle, real)).toEqual(before);
  });

  it('a survivor asked for without its absorbed account comes back in remaining, not as an error', async () => {
    const { survivor, absorbed, before } = await pair(true, true);
    expect((await cleanup(survivor)).remaining.workers).toEqual([survivor]);
    expect(await state(survivor, absorbed)).toEqual(before);
  });

  it('a survivor whose absorbed account is already gone: the snapshot says whether it was a test account', async () => {
    const gone = async (wasTest: boolean) => {
      const { survivor, absorbed } = await pair(true, wasTest);
      await db.admin.query('DELETE FROM workers WHERE id = $1', [absorbed]);
      return survivor;
    };
    const [test, real] = [await gone(true), await gone(false)];
    expect((await cleanup(test, real, randomUUID())).remaining.workers).toEqual([real]);
    expect((await state(real)).audits).toHaveLength(1);
    expect((await state(test)).audits).toHaveLength(0);
  });
});
