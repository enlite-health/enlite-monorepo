/** Spec 134, phase 13, D1: wiring of the retry window. What the SQL selects is proven in `chat-group.sync.e2e.test.ts`. */
import type { Pool } from 'pg';
import { PgChatGroupReader } from '../PgChatGroupReader';

jest.mock('@shared/database/actorContext', () => ({
  withActorContext: (db: unknown, run: (client: unknown) => unknown) => run(db),
}));

it('the daily run limits the discharged patients to the last 7 days', async () => {
  const query = jest.fn().mockResolvedValue({ rows: [] });
  await new PgChatGroupReader({ query } as unknown as Pool).listSyncCandidates('AR');

  const [sql, values] = query.mock.calls[0];
  expect(sql).toContain('max(a.valid_to) BETWEEN CURRENT_DATE - $4::int AND CURRENT_DATE');
  expect(sql).toContain('h.created_at >= now() - make_interval(days => $4::int)');
  expect(values[3]).toBe(7);
});
