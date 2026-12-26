/**
 * The merge trail (worker_merge_audit + worker_merge_snapshots) of test workers, for the cleanup by ids.
 *
 * worker_merge_audit.survivor_id references workers without ON DELETE: a test worker that survived a merge is only deletable together
 * with its trail. The trail of a real worker is never deletable, so a merge with a real worker on either side holds the test one too.
 */
import type { PoolClient } from 'pg';

/**
 * Both sides of audit `m` are test workers. absorbed_id has no foreign key: when that worker is already gone, the snapshot of its row
 * answers; without a snapshot the answer is no.
 */
const ONLY_TEST_WORKERS = `
  EXISTS (SELECT 1 FROM workers s WHERE s.id = m.survivor_id AND s.is_test = true)
  AND CASE WHEN EXISTS (SELECT 1 FROM workers a WHERE a.id = m.absorbed_id)
        THEN EXISTS (SELECT 1 FROM workers a WHERE a.id = m.absorbed_id AND a.is_test = true)
        ELSE EXISTS (SELECT 1 FROM worker_merge_snapshots x
                      WHERE x.merge_audit_id = m.id AND x.payload->'worker_row'->>'is_test' = 'true') END`;

/**
 * Of the workers about to be deleted, the ones a merge does not hold: no audit shared with a real worker, and nobody outside the list
 * merged into them (workers.merged_into_id). Holding one can hold the next of a chain, hence the repetition until nothing changes.
 */
export async function withoutMergeHold(client: PoolClient, workerIds: string[]): Promise<string[]> {
  let free = workerIds;
  for (;;) {
    if (free.length === 0) return free;
    const { rows } = await client.query<{ id: string }>(
      `SELECT w.id FROM workers w
        WHERE w.id = ANY($1::uuid[])
          AND NOT EXISTS (SELECT 1 FROM worker_merge_audit m
                           WHERE (m.survivor_id = w.id OR m.absorbed_id = w.id) AND NOT (${ONLY_TEST_WORKERS}))
          AND NOT EXISTS (SELECT 1 FROM workers o WHERE o.merged_into_id = w.id AND o.id <> ALL($1::uuid[]))`,
      [free],
    );
    const kept = free.filter((id) => rows.some((r) => r.id === id));
    if (kept.length === free.length) return free;
    free = kept;
  }
}

/** Deletes the trail these workers take part in. The guard is in the statement itself: an audit with a real worker never matches. */
export async function deleteTestMergeTrail(
  client: PoolClient,
  workerIds: string[],
): Promise<{ worker_merge_audit: number; worker_merge_snapshots: number }> {
  if (workerIds.length === 0) return { worker_merge_audit: 0, worker_merge_snapshots: 0 };
  const { rows } = await client.query<{ audits: number; snapshots: number }>(
    `WITH trail AS (
       SELECT m.id FROM worker_merge_audit m
        WHERE (m.survivor_id = ANY($1::uuid[]) OR m.absorbed_id = ANY($1::uuid[])) AND ${ONLY_TEST_WORKERS}
     ), snapshots AS (
       DELETE FROM worker_merge_snapshots WHERE merge_audit_id IN (SELECT id FROM trail) RETURNING 1
     ), audits AS (
       DELETE FROM worker_merge_audit WHERE id IN (SELECT id FROM trail) RETURNING 1
     )
     SELECT (SELECT count(*)::int FROM audits) AS audits, (SELECT count(*)::int FROM snapshots) AS snapshots`,
    [workerIds],
  );
  return { worker_merge_audit: rows[0]?.audits ?? 0, worker_merge_snapshots: rows[0]?.snapshots ?? 0 };
}
