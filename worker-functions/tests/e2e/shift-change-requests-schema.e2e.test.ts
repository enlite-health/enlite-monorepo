/**
 * shift-change-requests-schema.e2e.test.ts @integration (spec 133, phase 7, W1)
 *
 * Migration 628 on the real Postgres: what `patient_itinerary_worker_request` stores, refuses and shows, and to whom.
 * The account merge has its own file (shift-change-requests-merge). Synthetic data only.
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool, PoolClient } from 'pg';
import { limparGuarda, semearGuarda, type Guarda } from './helpers/seedDailyReport092';
import { seedRequestForAssignment } from './helpers/seedSubstitutionRequest';

const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5433/enlite_e2e';
const TAG = `scrs${Date.now()}`;
const TABLE = 'patient_itinerary_worker_request';
const migration = (file: string) => readFileSync(join(__dirname, '..', '..', 'migrations', file), 'utf8');

let pool: Pool;
let g: Guarda;
let absenceId: string;

/** Runs `fn` in a transaction that is always rolled back: no case sees the rows of another. */
async function tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    return await fn(c);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

/** Outcome of one statement: 'ok <rows>' or '<SQLSTATE> <constraint or message>'. The transaction stays usable. */
async function attempt(c: PoolClient, sql: string, params: unknown[] = []): Promise<string> {
  await c.query('SAVEPOINT s');
  try {
    const r = await c.query(sql, params);
    return `ok ${r.rowCount}`;
  } catch (e) {
    await c.query('ROLLBACK TO SAVEPOINT s');
    const err = e as { code: string; constraint?: string; message: string };
    return `${err.code} ${err.constraint ?? err.message}`;
  }
}

/** Inserts a valid open request, with `over` on top. Returns the outcome and the id. */
async function ask(c: PoolClient, over: Record<string, unknown> = {}): Promise<{ id: string; outcome: string }> {
  const row: Record<string, unknown> = {
    id: randomUUID(), worker_id: g.workerId, slot_id: g.slotSegId, on_date: g.onDate, kind: 'CANCEL',
    device_submitted_at: '2027-01-01T10:00:00Z', app_version: '1.2.3', ...over,
  };
  const cols = Object.keys(row);
  const outcome = await attempt(c, `INSERT INTO ${TABLE} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
  return { id: row.id as string, outcome };
}
const decline = (c: PoolClient, id: string) =>
  attempt(c, `UPDATE ${TABLE} SET decision = 'DECLINED', decided_at = now(), decided_by = 'e2e' WHERE id = $1`, [id]);

beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  g = await semearGuarda(pool, TAG);
  const requestId = await seedRequestForAssignment(pool, g.segAllocations[0]);
  absenceId = (await pool.query<{ id: string }>(
    `INSERT INTO patient_itinerary_absence (assignment_id, on_date, created_by, updated_by, request_id) VALUES ($1, $2, 'e2e', 'e2e', $3) RETURNING id`,
    [g.segAllocations[0], g.onDate, requestId],
  )).rows[0].id;
  await pool.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'enlite_mcp_ro') THEN CREATE ROLE enlite_mcp_ro NOLOGIN; END IF;
  END $$`);
  await pool.query('SELECT iam.mcp_ro_reconcile_grants()');
});

afterAll(async () => {
  await limparGuarda(pool, TAG);
  await pool.end();
});

describe('628: columns and constraints', () => {
  it('has exactly these columns: a new one, above all free text, must be decided on purpose', async () => {
    const r = await pool.query<{ c: string }>(
      `SELECT column_name || ' ' || data_type || CASE is_nullable WHEN 'YES' THEN ' null' ELSE '' END AS c
         FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [TABLE]);
    expect(r.rows.map((x) => x.c)).toEqual([
      'id uuid', 'worker_id uuid', 'slot_id uuid', 'on_date date', 'kind text', 'device_submitted_at timestamp with time zone',
      'received_at timestamp with time zone', 'app_version text', 'decision text null', 'decided_at timestamp with time zone null',
      'decided_by text null', 'absence_id uuid null', 'replaced_at timestamp with time zone null',
    ]);
  });

  it('every nullable column and the table say what they mean', async () => {
    const r = await pool.query<{ a: string; d: string | null }>(
      `SELECT attname AS a, col_description(attrelid, attnum) AS d FROM pg_attribute
        WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped AND NOT attnotnull ORDER BY attnum`, [TABLE]);
    expect(r.rows.map((x) => x.a)).toEqual(['decision', 'decided_at', 'decided_by', 'absence_id', 'replaced_at']);
    for (const x of r.rows) expect([x.a, x.d]).toEqual([x.a, expect.stringContaining('NULL = ')]);
    const t = await pool.query<{ d: string }>(`SELECT obj_description($1::regclass) AS d`, [TABLE]);
    expect(t.rows[0].d).toContain('no free text');
  });

  it.each(['TIME', 'CANCEL', 'OTHER'])('accepts kind %s', async (kind) => {
    await tx(async (c) => expect((await ask(c, { kind })).outcome).toBe('ok 1'));
  });

  const decided = { decision: 'DECLINED', decided_at: '2027-01-02T10:00:00Z', decided_by: 'e2e' };
  it.each<[string, Record<string, unknown>, string]>([
    ['kind out of the list', { kind: 'a sentence she typed' }, 'piwr_kind_check'],
    ['app_version with a letter', { app_version: '1.2.3a' }, 'piwr_app_version_check'],
    ['app_version with a space', { app_version: '1.2.3 ' }, 'piwr_app_version_check'],
    ['app_version with a second line', { app_version: '1.2.3\nnote' }, 'piwr_app_version_check'],
    ['app_version with two parts', { app_version: '1.2' }, 'piwr_app_version_check'],
    ['decision out of the list', { ...decided, decision: 'ACCEPTED' }, 'piwr_decision_check'],
    ['decision without who and when', { decision: 'DECLINED' }, 'piwr_decision_trio'],
    ['who without decision', { decided_by: 'e2e' }, 'piwr_decision_trio'],
    ['when without decision', { decided_at: '2027-01-02T10:00:00Z' }, 'piwr_decision_trio'],
    ['RELEASED without the absence', { ...decided, decision: 'RELEASED' }, 'piwr_release_effect'],
    ['DECLINED with an absence', { ...decided, absence_id: 'ABSENCE' }, 'piwr_release_effect'],
    ['absence without decision', { absence_id: 'ABSENCE' }, 'piwr_release_effect'],
    ['replaced and decided', { ...decided, replaced_at: '2027-01-02T10:00:00Z' }, 'piwr_replaced_undecided'],
  ])('refuses %s', async (_name, over, constraint) => {
    const row = over.absence_id === 'ABSENCE' ? { ...over, absence_id: absenceId } : over;
    await tx(async (c) => expect((await ask(c, row)).outcome).toBe(`23514 ${constraint}`));
  });

  it('accepts a RELEASED request that points to the absence', async () => {
    await tx(async (c) => expect((await ask(c, { ...decided, decision: 'RELEASED', absence_id: absenceId })).outcome).toBe('ok 1'));
  });

  it('the id comes from the app: no default, and a repeated one is refused', async () => {
    await tx(async (c) => {
      expect((await ask(c, { id: null })).outcome).toMatch(/^23502 /);
      const { id } = await ask(c);
      expect((await ask(c, { id, on_date: '2027-03-01' })).outcome).toBe(`23505 ${TABLE}_pkey`);
    });
  });
});

describe('628: one open request per caregiver, shift and day', () => {
  it('second open request is refused; another day is not', async () => {
    await tx(async (c) => {
      expect((await ask(c)).outcome).toBe('ok 1');
      expect((await ask(c, { kind: 'TIME' })).outcome).toBe('23505 uq_piwr_open');
      expect((await ask(c, { on_date: '2027-03-01' })).outcome).toBe('ok 1');
    });
  });

  it('new request after DECLINED is accepted', async () => {
    await tx(async (c) => {
      const { id } = await ask(c);
      expect(await decline(c, id)).toBe('ok 1');
      expect((await ask(c)).outcome).toBe('ok 1');
    });
  });

  it('new request after the previous one was replaced is accepted', async () => {
    await tx(async (c) => {
      const { id } = await ask(c);
      expect(await attempt(c, `UPDATE ${TABLE} SET replaced_at = now() WHERE id = $1`, [id])).toBe('ok 1');
      expect((await ask(c)).outcome).toBe('ok 1');
    });
  });
});

describe('628: what the guard trigger refuses', () => {
  it.each([
    ['id', `'00000000-0000-4000-8000-000000000001'`], ['slot_id', `'00000000-0000-4000-8000-000000000001'`], ['on_date', `on_date + 1`],
    ['kind', `'TIME'`], ['device_submitted_at', 'now()'], ['received_at', `received_at - interval '1 day'`], ['app_version', `'9.9.9'`],
  ])('%s never changes', async (column, value) => {
    await tx(async (c) => {
      const { id } = await ask(c);
      expect(await attempt(c, `UPDATE ${TABLE} SET ${column} = ${value} WHERE id = $1`, [id])).toBe('55000 piwr_immutable');
    });
  });

  it('the answer is written once: no swap, no erase, no other author or time', async () => {
    await tx(async (c) => {
      const { id } = await ask(c);
      expect(await decline(c, id)).toBe('ok 1');
      for (const set of [
        `decision = NULL, decided_at = NULL, decided_by = NULL`, `decision = 'RELEASED', absence_id = '${absenceId}'`,
        `decided_by = 'someone else'`, `decided_at = decided_at - interval '1 hour'`,
      ]) {
        expect([set, await attempt(c, `UPDATE ${TABLE} SET ${set} WHERE id = $1`, [id])]).toEqual([set, '55000 piwr_immutable']);
      }
    });
  });

  it('replaced_at does not go back to null, does not change, and a replaced request is not answered', async () => {
    await tx(async (c) => {
      const { id } = await ask(c);
      await c.query(`UPDATE ${TABLE} SET replaced_at = now() WHERE id = $1`, [id]);
      expect(await attempt(c, `UPDATE ${TABLE} SET replaced_at = NULL WHERE id = $1`, [id])).toBe('55000 piwr_immutable');
      expect(await attempt(c, `UPDATE ${TABLE} SET replaced_at = now() + interval '1 hour' WHERE id = $1`, [id])).toBe('55000 piwr_immutable');
      expect(await decline(c, id)).toBe('23514 piwr_replaced_undecided');
    });
  });
});

describe('628: who can do what', () => {
  it('the guard runs as its owner, whatever the grants of who merges, and looks at temporary tables last', async () => {
    const r = await pool.query(`SELECT prosecdef, proconfig FROM pg_proc WHERE oid = 'fn_piwr_guard_update'::regproc`);
    expect(r.rows).toEqual([{ prosecdef: true, proconfig: ['search_path=pg_catalog, public, pg_temp'] }]);
  });

  it.each(['app_runtime', 'app_system'])('%s reads, inserts and updates, and never deletes', async (role) => {
    await tx(async (c) => {
      const { id } = await ask(c);
      const p = await c.query(
        `SELECT p, has_table_privilege($1, $2, p) AS has FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p`, [role, TABLE]);
      expect(Object.fromEntries(p.rows.map((r) => [r.p, r.has]))).toEqual({ SELECT: true, INSERT: true, UPDATE: true, DELETE: false, TRUNCATE: false });
      await c.query(`SET LOCAL ROLE ${role}`);
      expect(await attempt(c, `DELETE FROM ${TABLE} WHERE id = $1`, [id])).toMatch(/^42501 permission denied/);
    });
  });

  it('RLS follows the slot: same country sees the request, another country does not, nobody without identity', async () => {
    await tx(async (c) => {
      const { id } = await ask(c);
      const seen = () => attempt(c, `SELECT 1 FROM ${TABLE} WHERE id = $1`, [id]);
      await c.query('SET LOCAL ROLE app_runtime');
      expect(await seen()).toMatch(/^42501 rls_session_without_identity/);
      await c.query(`SET LOCAL app.user_country = 'AR'`);
      expect(await seen()).toBe('ok 1');
      expect(await decline(c, id)).toBe('ok 1');
      await c.query(`SET LOCAL app.user_country = 'BR'`);
      expect(await seen()).toBe('ok 0');
      expect((await ask(c)).outcome).toMatch(/^42501 new row violates row-level security/);
    });
  });

  it('the BI role reads every column except who answered', async () => {
    const r = await pool.query<{ a: string; can: boolean }>(
      `SELECT attname AS a, has_column_privilege('enlite_mcp_ro', attrelid, attnum, 'SELECT') AS can FROM pg_attribute
        WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped`, [TABLE]);
    expect(r.rows).toHaveLength(13);
    expect(r.rows.filter((x) => !x.can).map((x) => x.a)).toEqual(['decided_by']);
    await tx(async (c) => {
      await c.query('SET LOCAL ROLE enlite_mcp_ro');
      expect(await attempt(c, `SELECT decided_by FROM ${TABLE}`)).toMatch(/^42501 permission denied/);
    });
  });
});

describe('628: applying twice and rolling back', () => {
  it('runs again over itself, keeps the rows, and the rollback leaves nothing of 628 and all of 627', async () => {
    const up = migration('628_patient_itinerary_worker_request.sql');
    const down = migration('pending/ROLLBACK_628_patient_itinerary_worker_request.sql');
    const state = async (c: PoolClient) => (await c.query(
      `SELECT to_regclass($1) IS NOT NULL AS tbl, to_regproc('fn_piwr_guard_update') IS NOT NULL AS guard,
              to_regproc('fn_worker_merge_moves_owner') IS NOT NULL AS fn627,
              (SELECT count(*)::int FROM iam.mcp_ro_column_review WHERE table_name = $1) AS review`, [TABLE])).rows[0];
    await tx(async (c) => {
      const { id } = await ask(c);
      await c.query(up);
      expect((await c.query(`SELECT 1 FROM ${TABLE} WHERE id = $1`, [id])).rowCount).toBe(1);
      expect(await state(c)).toEqual({ tbl: true, guard: true, fn627: true, review: 4 });
      await c.query(migration('pending/ROLLBACK_629_worker_notices.sql')); // the notices reference the requests: last in, first out
      await c.query(down);
      expect(await state(c)).toEqual({ tbl: false, guard: false, fn627: true, review: 0 });
      await c.query(up);
      expect(await state(c)).toEqual({ tbl: true, guard: true, fn627: true, review: 4 });
    });
  });
});
