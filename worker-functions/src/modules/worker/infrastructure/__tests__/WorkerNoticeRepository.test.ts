import type { PoolClient } from 'pg';
import { WorkerNoticeRepository } from '../WorkerNoticeRepository';

/**
 * The policy of the database would hide a forgotten filter (that is what it is for), so the e2e stays green without it.
 * This is the only test that dies when a query stops filtering by the worker.
 */
it('every query over the notices declares the owner first and ALSO filters by worker', async () => {
  const query = jest.fn().mockResolvedValue({ rows: [], rowCount: 0 });
  const client = { query } as unknown as PoolClient;
  const repository = new WorkerNoticeRepository();
  await repository.list(client, 'w1');
  await repository.exists(client, 'w1', 'n1');
  await repository.markRead(client, 'w1', [{ id: 'n1', occurredAt: new Date(0) }]);

  const calls = query.mock.calls as Array<[string, unknown[]]>;
  expect(calls).toHaveLength(6);
  for (let i = 0; i < calls.length; i += 2) {
    expect(calls[i]).toEqual([`SELECT set_config('app.notice_worker_id', $1, true)`, ['w1']]);
    expect(calls[i + 1][0]).toMatch(/WHERE (n\.)?worker_id = \$1/);
    expect(calls[i + 1][1][0]).toBe('w1');
  }
});
