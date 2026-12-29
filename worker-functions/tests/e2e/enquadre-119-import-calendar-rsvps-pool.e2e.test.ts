/**
 * Spec 140 (DF-6, CA-7) — ImportCalendarRsvps holds NO database connection while it waits for Google. Real Postgres, fake Google
 * (never called for real). The system pool has 2 connections in production; here it has 1 and the fake Google queries that same
 * pool during `listEvents`. Sabotage that turns it red: move the Google call inside the transaction.
 */
import { Pool } from 'pg';
import { ImportCalendarRsvps } from '../../src/modules/matching/application/ImportCalendarRsvps';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';

describe('spec 140 — ImportCalendarRsvps does not hold a connection during the Google call @integration', () => {
  let small: Pool;

  beforeAll(() => { small = new Pool({ connectionString: DATABASE_URL, max: 1, connectionTimeoutMillis: 4000 }); });
  afterAll(() => small.end());

  it('CA-7: pool of 1 — the fake Google queries the same pool during the listing, 6 concurrent imports all finish', async () => {
    let queried = 0;
    const gateway = {
      listEvents: async () => {
        await small.query('SELECT 1');
        queried++;
        return { events: [] };
      },
    };
    const importer = new ImportCalendarRsvps(small, gateway);
    const out = await Promise.all(Array.from({ length: 6 }, () => importer.execute('cal-t140-pool')));
    expect(out).toEqual(Array.from({ length: 6 }, () => ({ applied: 0, seenOnly: 0 })));
    expect(queried).toBe(6);
  });
});
