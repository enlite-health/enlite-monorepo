/**
 * `POST /v1/workers/:workerId/device/replaced` — tells the BFF whether a phone that was replaced (another login or an
 * account join) may still hand over what it has pending, and with which key. Only reason 'substituido' is eligible;
 * anything that looks lost or already erased is not. HTTP through the real service guard; real Postgres.
 */
import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { createWorkerDeviceServiceRoutes } from '../../src/modules/identity/interfaces/workerDeviceRoutes';
import { WorkerDeviceController } from '../../src/modules/identity/interfaces/controllers/WorkerDeviceController';
import { requireWorkerDeviceService } from '../../src/modules/identity/interfaces/middleware/requireWorkerDeviceService';
import { PgWorkerDeviceRepository } from '../../src/modules/identity/infrastructure/PgWorkerDeviceRepository';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { ExecuteAdminMergeUseCase } from '../../src/application/dedup/ExecuteAdminMergeUseCase';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const BFF = 'mobile-bff@synthetic.iam.gserviceaccount.com';
const ids: string[] = [];
let pool: Pool;
let devices: PgWorkerDeviceRepository;
let http: ReturnType<typeof request>;
let allowlistBefore: string | undefined;

beforeAll(() => {
  allowlistBefore = process.env.WORKER_DEVICE_ALLOWED_SAS;
  process.env.WORKER_DEVICE_ALLOWED_SAS = BFF;
  jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation(async () => ({
    getPayload: () => ({ email: BFF, email_verified: true }),
  }) as never);
  pool = new Pool({ connectionString: DATABASE_URL });
  (DatabaseConnection.getInstance() as unknown as { pool: Pool }).pool = pool;
  devices = new PgWorkerDeviceRepository(pool);
  const app = express();
  app.use(express.json());
  app.use('/v1', createWorkerDeviceServiceRoutes(requireWorkerDeviceService, WorkerDeviceController.fromPool(pool, {} as never)));
  http = request(app);
});

afterAll(async () => {
  jest.restoreAllMocks();
  if (allowlistBefore === undefined) delete process.env.WORKER_DEVICE_ALLOWED_SAS;
  else process.env.WORKER_DEVICE_ALLOWED_SAS = allowlistBefore;
  await pool.query(`DELETE FROM worker_merge_snapshots WHERE absorbed_worker_id = ANY($1::uuid[])`, [ids]);
  await pool.query(`DELETE FROM worker_merge_audit WHERE survivor_id = ANY($1::uuid[]) OR absorbed_id = ANY($1::uuid[])`, [ids]);
  await pool.query(`DELETE FROM domain_events WHERE payload->>'workerId' = ANY($1)`, [ids]);
  await pool.query(`UPDATE workers SET merged_into_id = NULL WHERE id = ANY($1::uuid[])`, [ids]);
  await pool.query(`DELETE FROM workers WHERE id = ANY($1::uuid[])`, [ids]);
  await pool.end();
});

async function worker(): Promise<string> {
  const id = randomUUID();
  ids.push(id);
  await pool.query(
    `INSERT INTO workers (id, auth_uid, email, status, country, is_test) VALUES ($1, $2, $3, 'INCOMPLETE_REGISTER', 'AR', TRUE)`,
    [id, `Replaced_${id}`, `replaced_${id}@example.com`],
  );
  return id;
}

/** Login on a phone: registers it and replaces whatever was active. */
async function login(workerId: string, installationId: string = randomUUID(), publicKey = 'synthetic-key'): Promise<string> {
  await devices.registerReplacingActive({ workerId, installationId, publicKey, fcmTokenEnc: null });
  return installationId;
}

const ask = (workerId: string, installationId: string) =>
  http.post(`/v1/workers/${workerId}/device/replaced`).set('Authorization', 'Bearer service-token').send({ installationId });

async function eligible(workerId: string, installationId: string): Promise<unknown> {
  const res = await ask(workerId, installationId);
  expect(res.status).toBe(200);
  return res.body.data;
}

/** Account join; `survivorIsRequester` as in the app link, absent as in an operator merge. */
async function join(survivorId: string, absorbedId: string, survivorIsRequester?: boolean): Promise<void> {
  const result = await new ExecuteAdminMergeUseCase(pool).execute({
    survivorId, absorbedIds: [absorbedId], survivorIsRequester, audit: { executedBy: 'qa-operator', confirmedSamePerson: true },
  });
  expect(result.audit_ids).toHaveLength(1);
}

describe('replaced device row', () => {
  it('the kept account phone replaced by a login AFTER a join is still eligible', async () => {
    const kept = await worker();
    const absorbed = await worker();
    const phone = await login(kept);
    await join(kept, absorbed, true);
    await login(kept);
    expect(await eligible(kept, phone)).not.toBeNull();
  });

  it('a phone replaced by another login: its own public key and the revocation instant, nothing else', async () => {
    const w = await worker();
    const old = await login(w, randomUUID(), 'old-key');
    await login(w, randomUUID(), 'new-key');
    const data = (await eligible(w, old)) as { publicKey: string; revokedAt: string };
    expect(Object.keys(data).sort()).toEqual(['publicKey', 'revokedAt']);
    expect(data.publicKey).toBe('old-key');
    expect(Math.abs(Date.now() - Date.parse(data.revokedAt))).toBeLessThan(60_000);
  });

  it('an operator revocation of an EARLIER phone does not block the later replacement', async () => {
    const w = await worker();
    await login(w);
    await devices.revokeActive(w, 'qa-operator');
    const old = await login(w);
    await login(w);
    expect(await eligible(w, old)).not.toBeNull();
  });

  const refused: Array<[string, () => Promise<[string, string]>]> = [
    ['the phone is the active one', async () => {
      const w = await worker();
      return [w, await login(w)];
    }],
    ['it was revoked by an operator', async () => {
      const w = await worker();
      const phone = await login(w);
      await devices.revokeActive(w, 'qa-operator');
      return [w, phone];
    }],
    ['an operator revoked the newer phone after the replacement', async () => {
      const w = await worker();
      const old = await login(w);
      await login(w);
      await devices.revokeActive(w, 'qa-operator');
      return [w, old];
    }],
    ['an operator blocked the same phone under another account afterwards', async () => {
      const w = await worker();
      const other = await worker();
      const old = await login(w);
      await login(w);
      await login(other, old);
      await devices.revokeActive(other, 'qa-operator');
      return [w, old];
    }],
    ['it already confirmed the wipe', async () => {
      const w = await worker();
      const old = await login(w);
      await login(w);
      await devices.confirmWipe(w, old);
      return [w, old];
    }],
    ['the same phone confirmed the wipe under another account afterwards', async () => {
      const w = await worker();
      const other = await worker();
      const old = await login(w);
      await login(w);
      await login(other, old);
      await devices.confirmWipe(other, old);
      return [w, old];
    }],
    ['the phone was registered again and is active', async () => {
      const w = await worker();
      const phone = await login(w);
      await login(w);
      await login(w, phone);
      return [w, phone];
    }],
    ['the installation is unknown', async () => {
      const w = await worker();
      await login(w);
      return [w, randomUUID()];
    }],
    ['the installation belongs to another worker', async () => {
      const w = await worker();
      const other = await worker();
      const theirs = await login(other);
      await login(other);
      return [w, theirs];
    }],
    ['the absorbed account phone was revoked by a join', async () => {
      const kept = await worker();
      const absorbed = await worker();
      await login(kept);
      const phone = await login(absorbed);
      await join(kept, absorbed, true);
      return [kept, phone];
    }],
    ['the kept account phone was revoked by an operator-run join', async () => {
      const kept = await worker();
      const absorbed = await worker();
      const phone = await login(kept);
      await pool.query(`UPDATE worker_devices SET registered_at = NOW() - INTERVAL '10 days' WHERE worker_id = $1`, [kept]);
      await login(absorbed);
      await join(kept, absorbed);
      return [kept, phone];
    }],
    ['the absorbed account phone had already been replaced by a login before the join', async () => {
      const kept = await worker();
      const absorbed = await worker();
      const phone = await login(absorbed);
      await login(absorbed);
      await join(kept, absorbed, true);
      return [kept, phone];
    }],
  ];

  it.each(refused)('not eligible when %s', async (_why, arrange) => {
    const [workerId, installationId] = await arrange();
    expect(await eligible(workerId, installationId)).toBeNull();
  });

  it('403 without the service token, 400 on a bad installation id', async () => {
    const w = await worker();
    const res = await http.post(`/v1/workers/${w}/device/replaced`).send({ installationId: randomUUID() });
    expect(res.status).toBe(403);
    expect((await ask(w, 'not-a-uuid')).status).toBe(400);
  });
});
