/**
 * Join of two accounts when devices exist (`uq_worker_devices_ativo_por_worker`, migration 593).
 * Rule: only the device in use stays active (the one of the account making the request; otherwise the most
 * recently registered), the other is revoked and kept. Real Postgres; synthetic data; OTP in bypass (no channel).
 */
import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { WorkerPhoneMergeService } from '../../src/infrastructure/services/WorkerPhoneMergeService';
import { ExecuteAdminMergeUseCase } from '../../src/application/dedup/ExecuteAdminMergeUseCase';
import { AccountLinkController } from '../../src/modules/account-link/AccountLinkController';
import { createAccountLinkRoutes } from '../../src/modules/account-link/accountLinkRoutes';
import { PgWorkerDeviceRepository } from '../../src/modules/identity/infrastructure/PgWorkerDeviceRepository';
import { mockAuthMiddleware } from '../../src/modules/identity/infrastructure/MockAuthMiddleware';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const ENV: Record<string, string> = {
  ACCOUNT_LINK_ENABLED: 'true',
  ACCOUNT_LINK_TOKEN_SECRET: 'e2e-link-secret-'.padEnd(40, 'x'),
  E2E_OTP_BYPASS: 'true',
  E2E_OTP_CODE: '123456',
  USE_MOCK_AUTH: 'true',
};
const envBefore: Record<string, string | undefined> = {};
const ids: string[] = [];
let pool: Pool;

beforeAll(() => {
  for (const [k, v] of Object.entries(ENV)) { envBefore[k] = process.env[k]; process.env[k] = v; }
  pool = new Pool({ connectionString: DATABASE_URL });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool;
});

afterAll(async () => {
  for (const [k, v] of Object.entries(envBefore)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await pool.query(`DELETE FROM account_link_events WHERE worker_id = ANY($1::uuid[]) OR other_worker_id = ANY($1::uuid[])`, [ids]);
  await pool.query(`DELETE FROM worker_merge_snapshots WHERE absorbed_worker_id = ANY($1::uuid[])`, [ids]);
  await pool.query(`DELETE FROM worker_merge_audit WHERE survivor_id = ANY($1::uuid[]) OR absorbed_id = ANY($1::uuid[])`, [ids]);
  await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1)`, [ids]);
  await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = ANY($1::uuid[])`, [ids]);
  await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [ids]);
  await pool.end();
});

interface Account { id: string; uid: string; phone: string | null }

async function account(phone: string | null = null): Promise<Account> {
  const id = randomUUID();
  const uid = `DevMerge_${id}`;
  ids.push(id);
  await pool.query(
    `INSERT INTO workers (id, auth_uid, email, phone, status, country, is_test)
     VALUES ($1, $2, $3, $4, 'INCOMPLETE_REGISTER', 'AR', TRUE)`,
    [id, uid, `${uid}@example.com`, phone],
  );
  return { id, uid, phone };
}

const syntheticPhone = (): string => `549782${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;

/** Active device registered `daysAgo` days ago. */
async function device(owner: Account, daysAgo: number, installationId: string = randomUUID(), publicKey = 'synthetic-key'): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO worker_devices (worker_id, installation_id, public_key, registered_at)
     VALUES ($1, $2, $4, NOW() - make_interval(days => $3)) RETURNING id`,
    [owner.id, installationId, daysAgo, publicKey],
  );
  return rows[0].id;
}

async function devices(...owners: Account[]) {
  const { rows } = await pool.query<{ id: string; worker_id: string; status: string; revoked_reason: string | null }>(
    `SELECT id, worker_id, status, revoked_reason FROM worker_devices WHERE worker_id = ANY($1::uuid[])`,
    [owners.map((o) => o.id)],
  );
  return Object.fromEntries(rows.map((r) => [r.id, { owner: r.worker_id, status: r.status, reason: r.revoked_reason }]));
}

const active = (owner: Account) => ({ owner: owner.id, status: 'ativo', reason: null });
const replaced = (owner: Account) => ({ owner: owner.id, status: 'revogado', reason: 'substituido' });

async function adminMerge(survivor: Account, absorbed: Account): Promise<number> {
  const result = await new ExecuteAdminMergeUseCase(pool).execute({
    survivorId: survivor.id,
    absorbedIds: [absorbed.id],
    audit: { executedBy: 'qa-operator', confirmedSamePerson: true },
  });
  expect(result.audit_ids).toHaveLength(1);
  return result.audit_ids[0];
}

const undo = (auditId: number) => new WorkerPhoneMergeService().undoMerge(auditId);

async function linkOverHttp(me: Account, other: Account) {
  const app = express();
  app.use(express.json());
  app.use('/api', createAccountLinkRoutes(new AccountLinkController(pool), {
    requireAuth: () => mockAuthMiddleware,
    requirePermission: () => (_q: express.Request, _s: express.Response, next: express.NextFunction) => next(),
  } as never));
  const http = request(app);
  const token = 'Bearer mock_' + Buffer.from(JSON.stringify({ uid: me.uid, email: `${me.uid}@example.com`, country: 'AR' })).toString('base64');
  const start = await http.post('/api/workers/me/account-link/start').set('Authorization', token).send({ phone: other.phone });
  expect(start.status).toBe(200);
  return http.post('/api/workers/me/account-link/confirm').set('Authorization', token)
    .send({ phone: other.phone, verificationSid: start.body.data.verificationSid, otp: '123456' });
}

describe('account link route (HTTP): the account making the request keeps its device', () => {
  it('both active: joins, keeps my device although the other was registered later, and undo restores both', async () => {
    const me = await account();
    const other = await account(syntheticPhone());
    const mine = await device(me, 10);
    const theirs = await device(other, 1);

    const res = await linkOverHttp(me, other);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('merged');
    expect(await devices(me, other)).toEqual({ [mine]: active(me), [theirs]: replaced(me) });

    const { rows } = await pool.query<{ id: string }>(`SELECT id FROM worker_merge_audit WHERE survivor_id = $1`, [me.id]);
    await undo(Number(rows[0].id));
    expect(await devices(me, other)).toEqual({ [mine]: active(me), [theirs]: active(other) });
  });

  it('login already merged into the account: the account device stays (auth_uid differs from the request)', async () => {
    const me = await account();
    const oldLogin = await account();
    await pool.query(`UPDATE workers SET merged_into_id = $1 WHERE id = $2`, [me.id, oldLogin.id]);
    const other = await account(syntheticPhone());
    const mine = await device(me, 10); // devices of a merged login are registered under the canonical worker
    const theirs = await device(other, 1);

    const res = await linkOverHttp(oldLogin, other);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('merged');
    expect(await devices(me, other)).toEqual({ [mine]: active(me), [theirs]: replaced(me) });
  });

  it('same phone (installation_id) in both accounts: the requester row stays active with its own key', async () => {
    const me = await account();
    const other = await account(syntheticPhone());
    const phoneInstall = randomUUID();
    const mine = await device(me, 10, phoneInstall, 'my-key');
    const theirs = await device(other, 1, phoneInstall, 'their-key');

    const res = await linkOverHttp(me, other);
    expect(res.status).toBe(200);
    expect(await devices(me, other)).toEqual({ [mine]: active(me), [theirs]: replaced(me) });
    expect(await new PgWorkerDeviceRepository(pool).findActive(me.id)).toMatchObject({ deviceId: mine, publicKey: 'my-key' });
  });
});

describe('admin merge (no device session): the most recently registered active device stays', () => {
  it('in-use device in the absorbed account: it stays, the kept account one is revoked; undo restores both', async () => {
    const kept = await account();
    const absorbed = await account();
    const old = await device(kept, 10);
    const inUse = await device(absorbed, 1);

    const auditId = await adminMerge(kept, absorbed);
    expect(await devices(kept, absorbed)).toEqual({ [old]: replaced(kept), [inUse]: active(kept) });

    await undo(auditId);
    expect(await devices(kept, absorbed)).toEqual({ [old]: active(kept), [inUse]: active(absorbed) });
  });

  it('in-use device in the kept account: it stays, the absorbed one is revoked', async () => {
    const kept = await account();
    const absorbed = await account();
    const inUse = await device(kept, 1);
    const old = await device(absorbed, 10);

    await adminMerge(kept, absorbed);
    expect(await devices(kept, absorbed)).toEqual({ [inUse]: active(kept), [old]: replaced(kept) });
  });

  it('undo leaves a revoked device that already confirmed the wipe as revoked', async () => {
    const kept = await account();
    const absorbed = await account();
    const old = await device(kept, 10);
    await device(absorbed, 1);

    const auditId = await adminMerge(kept, absorbed);
    await pool.query(`UPDATE worker_devices SET wiped_at = NOW() WHERE id = $1`, [old]);
    await undo(auditId);
    expect((await devices(kept))[old]).toEqual(replaced(kept));
  });

  it.each([
    ['wiped', (_owner: Account, id: string) => pool.query(`UPDATE worker_devices SET wiped_at = NOW() WHERE id = $1`, [id])],
    ['revoked by an operator', (owner: Account) => new PgWorkerDeviceRepository(pool).revokeActive(owner.id, 'qa-operator')],
  ])('undo gives the absorbed device back without reactivating it when it was %s after the merge', async (kind, happens) => {
    const kept = await account();
    const absorbed = await account();
    await device(kept, 10);
    const inUse = await device(absorbed, 1);

    const auditId = await adminMerge(kept, absorbed);
    await happens(kept, inUse);
    const after = (await devices(kept))[inUse];
    await undo(auditId);

    expect((await devices(absorbed))[inUse]).toEqual({ ...after, owner: absorbed.id });
    const { rows } = await pool.query(`SELECT wiped_at, revoked_reason FROM worker_devices WHERE id = $1`, [inUse]);
    expect(kind === 'wiped' ? rows[0].wiped_at : rows[0].revoked_reason).toBeTruthy();
  });

  it('undo does not reactivate the absorbed device the merge revoked and that then wiped', async () => {
    const kept = await account();
    const absorbed = await account();
    await device(kept, 1);
    const old = await device(absorbed, 10);

    const auditId = await adminMerge(kept, absorbed);
    await pool.query(`UPDATE worker_devices SET wiped_at = NOW() WHERE id = $1`, [old]);
    await undo(auditId);
    expect((await devices(absorbed))[old]).toEqual(replaced(absorbed));
  });

  it.each([
    ['revoked by an operator', (owner: Account, _install: string) => new PgWorkerDeviceRepository(pool).revokeActive(owner.id, 'qa-operator')],
    ['wiped', (owner: Account, install: string) => new PgWorkerDeviceRepository(pool).confirmWipe(owner.id, install)],
  ])('undo does not reactivate the other row of the same phone once it was %s after the merge', async (_kind, happens) => {
    const kept = await account();
    const absorbed = await account();
    const phoneInstall = randomUUID();
    await device(kept, 1, phoneInstall);
    const old = await device(absorbed, 10, phoneInstall);

    const auditId = await adminMerge(kept, absorbed);
    await happens(kept, phoneInstall);
    await undo(auditId);
    expect((await devices(absorbed))[old]).toEqual(replaced(absorbed));
  });

  it('undo does not bring back a device row deleted after the merge', async () => {
    const kept = await account();
    const absorbed = await account();
    const gone = await device(absorbed, 1);

    const auditId = await adminMerge(kept, absorbed);
    await pool.query(`DELETE FROM worker_devices WHERE id = $1`, [gone]);
    await undo(auditId);
    expect(await devices(kept, absorbed)).toEqual({});
  });

  it.each(['kept', 'absorbed'])('one active device (%s account): it stays active', async (side) => {
    const kept = await account();
    const absorbed = await account();
    const only = await device(side === 'kept' ? kept : absorbed, 1);

    await adminMerge(kept, absorbed);
    expect(await devices(kept, absorbed)).toEqual({ [only]: active(kept) });
  });

  it('no device: joins', async () => {
    const kept = await account();
    const absorbed = await account();

    await adminMerge(kept, absorbed);
    expect(await devices(kept, absorbed)).toEqual({});
  });
});
