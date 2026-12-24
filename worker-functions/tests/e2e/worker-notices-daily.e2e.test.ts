/**
 * worker-notices-daily.e2e.test.ts @integration (spec 133, B3, W4)
 *
 * The daily step of the notices with the real adapter: who is told that a document is about to expire, and what the retention discards.
 * Runs as a member of `app_system` that declares only the job, as the cron of the stage, and as the plain owner, as production.
 */
import { Pool } from 'pg';
import { DailyWorkerNoticesUseCase } from '../../src/modules/worker/application/DailyWorkerNoticesUseCase';
import { DailyWorkerNoticeRepository } from '../../src/modules/worker/infrastructure/WorkerNoticeRepository';
import { withSystemDbContext } from '../../src/shared/database/requestDbSession';
import { operationDateOf } from '../../src/shared/locale/operationDate';
import { ensureLoginRole, dropLoginRoles, urlFor } from './helpers/loginRoles';
import { createPlainOwnerDb, type PlainOwnerDb } from './helpers/plainOwnerDb';
import { somaDias } from './helpers/seedItinerarioB2';
import { setWorkerStatusForTest } from './helpers/setWorkerStatusForTest';

jest.setTimeout(300_000);
const TAG = `wnd${Date.now()}`;
const LOGIN = 'e2e_wnd_system';
const NOW = new Date();
let db: PlainOwnerDb;
let system: Pool;
let seq = 0;

const inDays = (n: number) => somaDias(db.admin, operationDateOf('AR', NOW), n);
const VALIDATED = '{"criminal_record":{"validatedBy":"e2e","validatedAt":"2026-01-01T00:00:00Z"}}';
async function worker(expiresOn: string | null, validations = VALIDATED): Promise<string> {
  const uid = `${TAG}-${(seq += 1)}x`;
  const { rows } = await db.admin.query<{ id: string }>(
    `INSERT INTO workers (auth_uid, email, country, status) VALUES ($1, $2, 'AR', 'REGISTERED') RETURNING id`, [uid, `${uid}@e2e.local`]);
  await db.admin.query(`INSERT INTO worker_documents (worker_id, criminal_record_expiry, document_validations) VALUES ($1, $2, $3)`, [rows[0].id, expiresOn, validations]);
  return rows[0].id;
}
const cycles = async (id: string) => (await db.admin.query<{ d: string }>(
  `SELECT document_expires_on::text AS d FROM worker_notices WHERE worker_id = $1 AND kind = 'DOCUMENT_EXPIRING' ORDER BY 1`, [id])).rows.map((r) => r.d);
const run = (pool: Pool) => withSystemDbContext('job:e2e-daily', () => new DailyWorkerNoticesUseCase(new DailyWorkerNoticeRepository(() => pool)).execute({ now: NOW }));

beforeAll(async () => {
  db = await createPlainOwnerDb(`e2e133_daily_${Date.now()}`);
  await ensureLoginRole(db.admin, LOGIN, 'e2e-synthetic', 'app_system');
  const { connectionString } = (db.runtime as unknown as { options: { connectionString: string } }).options;
  system = new Pool({ connectionString: urlFor(connectionString, LOGIN, 'e2e-synthetic'), max: 2 });
});
beforeEach(() => db.admin.query('DELETE FROM worker_documents'));
afterAll(async () => {
  await system?.end();
  if (db) await dropLoginRoles(db.admin, [LOGIN]);
  await db?.drop();
});

describe.each(['system', 'owner'] as const)('%s', (login) => {
  const pool = () => (login === 'system' ? system : db.owner);

  it('tells of a validated document that expires in 29 days, and of nothing else', async () => {
    const [soon, limit] = [await inDays(29), await inDays(30)];
    const told = await worker(soon);
    const silent = [await worker(limit), await worker(await inDays(-1)), await worker(soon, '{}'), await worker(null), await worker(soon)];
    await setWorkerStatusForTest(db.admin, silent[4], 'DISABLED');
    expect(await run(pool())).toEqual({ documentNotices: 1, noticesDiscarded: 0, noticeFailures: 0 });
    expect(await cycles(told)).toEqual([soon]);
    for (const id of silent) expect(await cycles(id)).toEqual([]);
  });

  it('twice is one notice; another expiry date is another', async () => {
    const [first, second] = [await inDays(5), await inDays(20)];
    const id = await worker(first);
    expect((await run(pool())).documentNotices).toBe(1);
    expect((await run(pool())).documentNotices).toBe(0);
    expect(await cycles(id)).toEqual([first]);
    await db.admin.query('UPDATE worker_documents SET criminal_record_expiry = $2, document_validations = $3 WHERE worker_id = $1', [id, second, VALIDATED]);
    expect((await run(pool())).documentNotices).toBe(1);
    expect(await cycles(id)).toEqual([first, second]);
  });

  it('discards at 91 days, read or not, and keeps at 89', async () => {
    const aged = async (days: number, read: boolean) => {
      const id = await worker(null);
      await db.admin.query(
        `INSERT INTO worker_notices (worker_id, addressed_to, kind, document_type, document_expires_on, occurred_at, read_at)
         VALUES ($1, $1, 'DOCUMENT_EXPIRING', 'criminal_record', '2026-06-01', now() - make_interval(days => $2), CASE WHEN $3 THEN now() END)`, [id, days, read]);
      return id;
    };
    const [old, oldRead, recent] = [await aged(91, false), await aged(91, true), await aged(89, true)];
    expect(await run(pool())).toEqual({ documentNotices: 0, noticesDiscarded: 2, noticeFailures: 0 });
    expect([await cycles(old), await cycles(oldRead), await cycles(recent)]).toEqual([[], [], ['2026-06-01']]);
  });
});
