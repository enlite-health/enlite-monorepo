/**
 * recover-merged-worker-fields.ts
 *
 * One-off: gives back to the survivor of a PAST join the required fields the old rule dropped (#1140 fixed new joins only). The value
 * comes from the absorbed account, which still holds it, through the rule of WorkerMergeFieldFill. Same mold as
 * data-fix-liberar-telefone-cascos.ts. DO NOT RUN IN PRODUCTION without a named approval from Gabriel.
 *
 *   (no flag) / --dry-run    reads only, inside a READ ONLY transaction. Prints ids, column NAMES, statuses and counts, never a value.
 *   --apply --ids <list>     fills. <list> is what the dry-run printed after --ids-item=, comma separated: <id>:<column>+<column>
 *   --release-status --ids   recalculates the status through its owner. SEPARATE because REGISTERED queues two events that the
 *                            events-sweep-safe job (every 10 min) turns into a write in Ana Care and messages to the person.
 *   --undo --ids <list>      empties again what this script filled, unless it changed since, and recalculates the status.
 *
 * One transaction per worker, rows locked, everything re-checked under the lock. Trail and before-state: worker_profile_changes_audit,
 * source 'merge_recovery', old_value_redacted = the kind of empty that was there (NULL, '' or '{}'), new_value_redacted = '***'.
 *
 * Never filled: phone (unique, decides who receives messages), names (undo would need KMS to rebuild the index), and what completeness
 * does not require (photo, consent, race, religion...). worker_documents is out: it is not a column of workers.
 *
 *   DATABASE_URL=... npx ts-node -r tsconfig-paths/register scripts/recover-merged-worker-fields.ts [flags]
 */

import { Pool, PoolClient } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import { systemActor } from '@shared/audit/actorSource';
import { optedOutExistsSql } from '@shared/database/messagingOptOutFilter';
import { fillEmptyWorkerFields, MERGE_FILL_COLUMNS, readFillableWorkerFields } from '@modules/worker/infrastructure/WorkerMergeFieldFill';
import { ProfileChangeAuditRepository } from '@modules/worker/infrastructure/ProfileChangeAuditRepository';
import { recalculateInTransaction } from '@modules/worker/infrastructure/WorkerStatusTransitions';
import { PgReguaRepository } from '@modules/regua/infrastructure/PgReguaRepository';

const ACTOR = systemActor('recover-merged-worker-fields');
const TRAIL = 'merge_recovery';
const UNDO_TRAIL = 'merge_recovery_undo';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type Db = Pick<PoolClient, 'query'>;

/** Column → name in fn_worker_missing_fields → name in the trails. */
const tokenOf = (column: string): string => column.replace(/_encrypted$/, '');
const trailNameOf = (column: string): string => tokenOf(column).replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
const NAMES = ['first_name_encrypted', 'last_name_encrypted'];
const DOCUMENT = ['document_number_encrypted', 'document_type'];

interface Source { absorbedId: string; auditId: string }
interface Skip { column: string; reason: string }
export interface WorkerPlan {
  id: string;
  statusToday: string;
  statusWouldBe: string;
  isTest: boolean;
  optedOut: boolean;
  fill: Array<{ column: string; from: Source }>;
  skipped: Skip[];
  phone: { recoverable: boolean; heldByOther: boolean };
  ifReleased: { anaCare: string; blockedToPromote: number; questionnaireReminders: number };
}
export interface Outcome {
  id: string;
  result: 'filled' | 'released' | 'undone' | 'skipped' | 'error';
  filled: string[];
  skipped: Skip[];
  status?: string;
  statusHeld?: boolean;
  error?: string;
}

/** `<id>:<column>+<column>,...` as printed by the dry-run. A bare id keeps an empty list. */
export function parseIds(list: string): Map<string, string[]> {
  const ids = new Map<string, string[]>();
  for (const item of list.split(',').map((i) => i.trim()).filter(Boolean)) {
    const [id, columns = ''] = item.split(':');
    if (!UUID.test(id)) throw new Error('refused: --ids has something that is not a worker id');
    ids.set(id, columns.split('+').filter(Boolean));
  }
  return ids;
}

/**
 * Joins still in force that lead to a live survivor, in the order they give: `path` is the audit ids from the survivor down, so the
 * oldest join comes first and an account joined in a chain comes right after the one that absorbed it.
 */
async function readSources(db: Db, survivorId: string | null): Promise<Map<string, Source[]>> {
  const { rows } = await db.query<{ root: string; absorbed_id: string; audit_id: string }>(
    `WITH RECURSIVE live AS (
       SELECT m.id, m.survivor_id, m.absorbed_id FROM worker_merge_audit m
         JOIN workers a ON a.id = m.absorbed_id AND a.merged_into_id IS NOT NULL
        WHERE m.undone_at IS NULL
          AND EXISTS (SELECT 1 FROM worker_merge_snapshots s WHERE s.merge_audit_id = m.id AND s.undone_at IS NULL)
     ), tree AS (
       SELECT w.id AS root, l.absorbed_id, l.id AS audit_id, ARRAY[l.id] AS path
         FROM live l JOIN workers w ON w.id = l.survivor_id
        WHERE w.merged_into_id IS NULL AND w.deleted_at IS NULL AND w.status <> 'DISABLED' AND ($1::uuid IS NULL OR w.id = $1)
       UNION ALL
       SELECT t.root, l.absorbed_id, l.id, t.path || l.id
         FROM tree t JOIN live l ON l.survivor_id = t.absorbed_id
        WHERE l.id <> ALL(t.path)
     )
     SELECT root, absorbed_id, audit_id::text FROM tree ORDER BY root, path`,
    [survivorId],
  );
  const byRoot = new Map<string, Source[]>();
  for (const r of rows) byRoot.set(r.root, [...(byRoot.get(r.root) ?? []), { absorbedId: r.absorbed_id, auditId: r.audit_id }]);
  return byRoot;
}

/** Which of `columns` the absorbed account no longer holds as the join found it. Only names leave the database. */
async function changedSinceSnapshot(db: Db, source: Source, columns: string[]): Promise<string[]> {
  const { rows } = await db.query<{ c: string }>(
    `SELECT c FROM unnest($3::text[]) c, workers a, worker_merge_snapshots s
      WHERE a.id = $1 AND s.merge_audit_id = $2::bigint AND to_jsonb(a) -> c IS DISTINCT FROM s.payload -> 'worker_row' -> c`,
    [source.absorbedId, source.auditId, columns],
  );
  return rows.map((r) => r.c);
}

/** Trail names edited on the survivor after its first join: an empty field with such a row was emptied by a person. */
async function editedAfterJoin(db: Db, id: string, sources: Source[]): Promise<Set<string>> {
  const { rows } = await db.query<{ f: string }>(
    `WITH since AS (SELECT min(created_at) AS at FROM worker_merge_audit WHERE id = ANY($2::bigint[]))
     SELECT field_name AS f FROM worker_profile_changes_audit, since WHERE worker_id = $1 AND created_at > since.at
     UNION SELECT field_name FROM worker_admin_audit_log, since WHERE worker_id = $1 AND created_at > since.at AND field_name IS NOT NULL`,
    [id, sources.map((s) => s.auditId)],
  );
  const names = new Set(rows.map((r) => r.f));
  if (names.has('cpf') || names.has('rg')) names.add('documentNumber');
  return names;
}

async function planWorker(db: Db, id: string, sources: Source[]): Promise<WorkerPlan> {
  const { rows: [w] } = await db.query<{
    status: string; missing: string[]; is_test: boolean; opted_out: boolean; ana_care: string; blocked: number; phone_known: boolean; phone_held: boolean;
  }>(
    `WITH lost AS (SELECT DISTINCT payload->'worker_row'->>'phone' AS phone FROM worker_merge_snapshots
                    WHERE merge_audit_id = ANY($2::bigint[]) AND payload->'worker_row'->>'phone' <> '')
     SELECT w.status, fn_worker_missing_fields(w.id) AS missing, COALESCE(w.is_test, false) AS is_test,
            ${optedOutExistsSql('w.id')} AS opted_out,
            CASE WHEN w.is_test THEN 'none(test)' WHEN w.ana_care_id IS NULL THEN 'create' ELSE 'update' END AS ana_care,
            (SELECT count(*)::int FROM worker_blocked_applications b
              WHERE b.worker_id = w.id AND b.promoted_at IS NULL AND b.dismissed_at IS NULL) AS blocked,
            EXISTS (SELECT 1 FROM lost) AS phone_known,
            EXISTS (SELECT 1 FROM workers o JOIN lost ON lost.phone = o.phone WHERE o.id <> w.id) AS phone_held
       FROM workers w WHERE w.id = $1`,
    [id, sources.map((s) => s.auditId)],
  );
  const columns = MERGE_FILL_COLUMNS.filter((c) => w.missing.includes(tokenOf(c)));
  // The number and its type travel together (check_document_type_required).
  if (columns.includes(DOCUMENT[0])) columns.push(DOCUMENT[1]);

  const edited = await editedAfterJoin(db, id, sources);
  const fill: WorkerPlan['fill'] = [];
  const skipped = new Map<string, string>();
  for (const from of sources) {
    const fillable = await readFillableWorkerFields(db, id, from.absorbedId, columns);
    const changed = await changedSinceSnapshot(db, from, fillable);
    for (const column of fillable) {
      if (fill.some((f) => f.column === column)) continue;
      if (NAMES.includes(column)) skipped.set(column, 'name_not_handled');
      else if (edited.has(trailNameOf(column))) skipped.set(column, 'edited_after_join');
      else if (changed.includes(column)) skipped.set(column, 'source_changed_after_join');
      else { fill.push({ column, from }); skipped.delete(column); }
    }
  }
  const filled = fill.map((f) => tokenOf(f.column));
  return {
    id, fill, statusToday: w.status, isTest: w.is_test, optedOut: w.opted_out,
    statusWouldBe: w.missing.every((m) => filled.includes(m)) ? 'REGISTERED' : 'INCOMPLETE_REGISTER',
    skipped: [...skipped].map(([column, reason]) => ({ column, reason })),
    phone: { recoverable: w.missing.includes('phone') && w.phone_known, heldByOther: w.phone_held },
    ifReleased: {
      anaCare: w.ana_care, blockedToPromote: w.blocked,
      questionnaireReminders: (await new PgReguaRepository(db as unknown as Pool).listPendingPrescreeningVacancies(id)).length,
    },
  };
}

/** Everything the script could do, without writing: READ ONLY is enforced by the database. */
export async function plan(pool: Pool): Promise<{ survivors: number; workers: WorkerPlan[] }> {
  return withActorContext(pool, async (client) => {
    await client.query('SET TRANSACTION READ ONLY');
    const bySurvivor = await readSources(client, null);
    const workers: WorkerPlan[] = [];
    for (const [id, sources] of bySurvivor) {
      const found = await planWorker(client, id, sources);
      if (found.fill.length + found.skipped.length > 0 || found.phone.recoverable) workers.push(found);
    }
    return { survivors: bySurvivor.size, workers };
  }, ACTOR);
}

/** One transaction per worker. An error undoes only that worker and is reported by SQLSTATE: the message may echo the row. */
async function eachWorker(pool: Pool, ids: string[], work: (client: PoolClient, id: string) => Promise<Omit<Outcome, 'id'>>): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const id of ids) {
    try {
      outcomes.push({ id, ...(await withActorContext(pool, async (client) => {
        await client.query(`SET LOCAL lock_timeout = '5s'`);
        return work(client, id);
      }, ACTOR)) });
    } catch (err) {
      outcomes.push({ id, result: 'error', filled: [], skipped: [], error: (err as { code?: string }).code ?? 'unexpected' });
    }
  }
  return outcomes;
}

const refuse = (ids: string[]): void => { if (ids.length > 0) throw new Error(`refused: ${ids.join(', ')}. Nothing was written.`); };
const statusOf = async (db: Db, id: string): Promise<string> =>
  (await db.query<{ status: string }>('SELECT status FROM workers WHERE id = $1', [id])).rows[0].status;

export async function apply(pool: Pool, approved: Map<string, string[]>): Promise<Outcome[]> {
  const known = await readSources(pool, null);
  refuse([...approved].filter(([id, columns]) => !known.has(id) || columns.length === 0).map(([id]) => id));

  return eachWorker(pool, [...approved.keys()], async (client, id) => {
    // The survivor and every account it reads from: a join, an undo or a save in progress has to finish first. Then plan again.
    const involved = [id, ...(await readSources(client, id)).get(id)?.map((s) => s.absorbedId) ?? []];
    await client.query('SELECT 1 FROM workers WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [involved]);
    const sources = (await readSources(client, id)).get(id) ?? [];
    if (sources.length === 0) return { result: 'skipped', filled: [], skipped: [{ column: '*', reason: 'join_undone_or_account_inactive' }] };

    const now = await planWorker(client, id, sources);
    const wanted = approved.get(id)!;
    const fill = now.fill.filter((f) => wanted.includes(f.column));
    const skipped = wanted.filter((c) => !fill.some((f) => f.column === c))
      .map((column) => ({ column, reason: now.skipped.find((s) => s.column === column)?.reason ?? 'not_fillable_anymore' }));
    if (fill.length === 0) return { result: 'skipped', filled: [], skipped, status: now.statusToday };

    const { rows: [before] } = await client.query<{ empties: Record<string, string | null> }>(
      `SELECT jsonb_object_agg(c, CASE to_jsonb(w) -> c WHEN '[]'::jsonb THEN '{}' WHEN '""'::jsonb THEN '' END) AS empties
         FROM workers w, unnest($2::text[]) c WHERE w.id = $1`, [id, fill.map((f) => f.column)]);
    for (const { absorbedId } of sources) {
      const columns = fill.filter((f) => f.from.absorbedId === absorbedId).map((f) => f.column);
      const { fieldsFilled } = await fillEmptyWorkerFields(client, id, absorbedId, columns);
      if (fieldsFilled.length !== columns.length) throw new Error('filled something else than planned');
    }
    await new ProfileChangeAuditRepository(client).recordBatch(fill.map(({ column, from }) => ({
      workerId: id, pendingChangeId: null, fieldName: trailNameOf(column), oldValueRedacted: before.empties[column], newValueRedacted: '***',
      changedBy: 'sync_import', source: TRAIL, conversationRef: `merge_audit:${from.auditId}`,
    })));
    const { rows: [{ complete }] } = await client.query<{ complete: boolean }>(`SELECT fn_worker_missing_fields($1) = '[]'::jsonb AS complete`, [id]);
    const status = await statusOf(client, id);
    return { result: 'filled', filled: fill.map((f) => f.column), skipped, status, statusHeld: complete && status !== 'REGISTERED' };
  });
}

async function recoveredIds(pool: Pool, ids: string[]): Promise<Set<string>> {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT DISTINCT worker_id AS id FROM worker_profile_changes_audit WHERE source = $1 AND worker_id = ANY($2::uuid[])', [TRAIL, ids]);
  return new Set(rows.map((r) => r.id));
}

export async function releaseStatus(pool: Pool, ids: string[]): Promise<Outcome[]> {
  const recovered = await recoveredIds(pool, ids);
  refuse(ids.filter((id) => !recovered.has(id)));
  return eachWorker(pool, ids, async (client, id) => {
    await client.query('SELECT 1 FROM workers WHERE id = $1 FOR UPDATE', [id]);
    const { newStatus } = await recalculateInTransaction(client, id, { flow: 'MANUAL_SCRIPT', actor: ACTOR });
    return { result: newStatus ? 'released' : 'skipped', filled: [], skipped: [], status: await statusOf(client, id) };
  });
}

export async function undo(pool: Pool, ids: string[]): Promise<Outcome[]> {
  const recovered = await recoveredIds(pool, ids);
  refuse(ids.filter((id) => !recovered.has(id)));
  return eachWorker(pool, ids, async (client, id) => {
    await client.query('SELECT 1 FROM workers WHERE id = $1 FOR UPDATE', [id]);
    // The last thing this script did to each field; a field already undone is not undone again.
    const { rows } = await client.query<{ field_name: string; empty: string | null; ref: string; source: string }>(
      `SELECT DISTINCT ON (field_name) field_name, old_value_redacted AS empty, conversation_ref AS ref, source
         FROM worker_profile_changes_audit WHERE worker_id = $1 AND source = ANY($2) ORDER BY field_name, created_at DESC`, [id, [TRAIL, UNDO_TRAIL]]);
    const back: Array<{ column: string; empty: string | null; ref: string }> = [];
    const skipped: Skip[] = [];
    for (const row of rows.filter((r) => r.source === TRAIL)) {
      const column = MERGE_FILL_COLUMNS.find((c) => trailNameOf(c) === row.field_name)!;
      const { rows: same } = await client.query(
        `SELECT 1 FROM workers s, worker_merge_audit m JOIN workers a ON a.id = m.absorbed_id
          WHERE s.id = $1 AND m.id = $2::bigint AND s.${column} = a.${column}`, [id, row.ref.split(':')[1]]);
      if (same.length > 0) back.push({ column, empty: row.empty, ref: row.ref });
      else skipped.push({ column, reason: 'changed_since' });
    }
    if (back.length === 0) return { result: 'skipped', filled: [], skipped, status: await statusOf(client, id) };
    const indexes = [['sex_encrypted', 'sex_bidx'], ['languages_encrypted', 'languages_bidx']].filter(([c]) => back.some((b) => b.column === c));
    await client.query(
      `UPDATE workers SET ${[...back.map((b, i) => `${b.column} = $${i + 2}`), ...indexes.map(([, i]) => `${i} = NULL`)].join(', ')}, updated_at = NOW()
        WHERE id = $1`, [id, ...back.map((b) => b.empty)]);
    await new ProfileChangeAuditRepository(client).recordBatch(back.map((b) => ({
      workerId: id, pendingChangeId: null, fieldName: trailNameOf(b.column), oldValueRedacted: '***', newValueRedacted: b.empty,
      changedBy: 'sync_import', source: UNDO_TRAIL, conversationRef: b.ref,
    })));
    await recalculateInTransaction(client, id, { flow: 'MANUAL_SCRIPT', actor: ACTOR });
    return { result: 'undone', filled: back.map((b) => b.column), skipped, status: await statusOf(client, id) };
  });
}

const skips = (list: Skip[]): string => (list.length > 0 ? ` skipped=${list.map((s) => `${s.column}(${s.reason})`).join('+')}` : '');

export function report(outcomes: Outcome[]): string[] {
  return outcomes.map((o) => `[${o.result}] ${o.id} fields=${o.filled.join('+') || 'none'}${skips(o.skipped)}`
    + `${o.status ? ` status=${o.status}` : ''}${o.statusHeld ? ' (complete; status held until --release-status)' : ''}${o.error ? ` error=${o.error}` : ''}`);
}

function reportPlan({ survivors, workers }: { survivors: number; workers: WorkerPlan[] }): string[] {
  const fillable = workers.filter((w) => w.fill.length > 0);
  const count = new Map<string, number>();
  for (const { column } of fillable.flatMap((w) => w.fill)) count.set(column, (count.get(column) ?? 0) + 1);
  const lines = fillable.map((w) => `${w.id} status=${w.statusToday} would_be=${w.statusWouldBe} test=${w.isTest} opted_out=${w.optedOut}`
    + ` if_released[ana_care=${w.ifReleased.anaCare} blocked_to_promote<=${w.ifReleased.blockedToPromote} questionnaire_reminders<=${w.ifReleased.questionnaireReminders}]`
    + `${skips(w.skipped)} --ids-item=${w.id}:${w.fill.map((f) => f.column).join('+')}`);
  return [
    ...lines,
    ...workers.filter((w) => w.fill.length === 0 && w.skipped.length > 0).map((w) => `[not fillable] ${w.id} status=${w.statusToday}${skips(w.skipped)}`),
    ...workers.filter((w) => w.phone.recoverable).map((w) => `[phone, never filled] ${w.id} in_use_by_another_account=${w.phone.heldByOther} opted_out=${w.optedOut}`),
    `survivors_of_a_join_in_force=${survivors} fillable=${fillable.length} would_become_registered=${
      fillable.filter((w) => w.statusToday !== 'REGISTERED' && w.statusWouldBe === 'REGISTERED').length} fields=${
      [...count].map(([c, n]) => `${c}:${n}`).join(' ') || 'none'}`,
    'cleared by hand: a field with an edit in worker_profile_changes_audit or worker_admin_audit_log after the join is skipped (edited_after_join).',
    '  The database CANNOT tell when the edit left no trail: direct SQL, an edit before the trails existed, a trail write that failed.',
    'Nothing was written.',
  ];
}

async function main(argv: string[]): Promise<number> {
  const modes = ['--dry-run', '--apply', '--release-status', '--undo'].filter((m) => argv.includes(m));
  if (modes.length > 1) throw new Error('refused: one mode at a time');
  const mode = modes[0] ?? '--dry-run';
  const at = argv.indexOf('--ids');
  const ids = parseIds(at >= 0 ? argv[at + 1] ?? '' : '');
  if (mode !== '--dry-run' && ids.size === 0) throw new Error(`refused: ${mode} needs --ids <list printed by the dry-run>`);
  if (!process.env.DATABASE_URL) throw new Error('refused: DATABASE_URL is not set');

  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  try {
    if (mode === '--dry-run') {
      const found = await plan(pool);
      if (found.survivors === 0) throw new Error('zero joins visible: this measured nothing (wrong database or role?)');
      console.log(reportPlan(found).join('\n'));
      return 0;
    }
    const outcomes = mode === '--apply' ? await apply(pool, ids)
      : mode === '--undo' ? await undo(pool, [...ids.keys()]) : await releaseStatus(pool, [...ids.keys()]);
    console.log(report(outcomes).join('\n'));
    if (mode === '--apply') console.log(`to undo: --undo --ids ${outcomes.filter((o) => o.result === 'filled').map((o) => o.id).join(',') || '(nothing)'}`);
    return outcomes.some((o) => o.result === 'error') ? 1 : 0;
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((err: unknown) => {
    // A message from Postgres may echo the row: only its code. Ours carry ids and column names.
    const e = err as { code?: string; message?: string };
    console.error(`[recover-merged-worker-fields] ${e.code ? `error ${e.code}` : e.message ?? 'unexpected'}`);
    process.exitCode = 1;
  });
}
