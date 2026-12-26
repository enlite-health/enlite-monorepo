/**
 * recover-merged-worker-fields.e2e.test.ts @integration
 *
 * The one-off recovery of what past joins dropped (scripts/recover-merged-worker-fields.ts). Real Postgres, real migrations, tables owned
 * by `enlite_app` (not a superuser) and the script connected as it, as in production. The joins are made by the real merge service; the
 * loss of the old rule is reproduced by emptying the survivor afterwards. Synthetic data only.
 */
import { spawnSync } from 'child_process';
import * as path from 'path';
import type { Pool } from 'pg';
import { apply, plan, releaseStatus, report, undo, parseIds, type Outcome } from '../../scripts/recover-merged-worker-fields';
import { WorkerPhoneMergeService } from '../../src/infrastructure/services/WorkerPhoneMergeService';
import { fillEmptyWorkerFields } from '../../src/modules/worker/infrastructure/WorkerMergeFieldFill';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { completeWorkerProfile } from './helpers/aptoWorkerFixture';
import { createPlainOwnerDb, type PlainOwnerDb } from './helpers/plainOwnerDb';

jest.setTimeout(300_000);
type Row = Record<string, unknown>;
const TAG = `rmwf${Date.now()}`;
const LOST = { title_certificate: '', preferred_types: [], experience_types: [], knowledge_level: null };
const SECRET = { title: 'SECRET-TITLE-7731', type: 'SECRET-TYPE-7732', level: 'SECRET-LEVEL-7733' };

let db: PlainOwnerDb;
let pool: Pool;
let service: WorkerPhoneMergeService;
let seq = 0;

beforeAll(async () => {
  db = await createPlainOwnerDb(`e2e_recover_merged_${Date.now()}`);
  pool = db.owner;
  jest.spyOn(DatabaseConnection.getInstance(), 'getPool').mockReturnValue(pool as never);
  service = new WorkerPhoneMergeService();
});
afterAll(async () => {
  jest.restoreAllMocks();
  await db?.drop();
});

const q = async <T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.admin.query<T>(sql, params)).rows;
const read = async (id: string): Promise<Row> => (await q('SELECT * FROM workers WHERE id = $1', [id]))[0];
async function set(id: string, fields: Row): Promise<void> {
  const cols = Object.keys(fields);
  await q(`UPDATE workers SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...Object.values(fields)]);
}
async function account(fields: Row = {}): Promise<string> {
  const uid = `${TAG}-${(seq += 1)}`;
  const row: Row = { auth_uid: uid, email: `${uid}@e2e.local`, country: 'AR', status: 'INCOMPLETE_REGISTER', ...fields };
  const cols = Object.keys(row);
  return (await q<{ id: string }>(`INSERT INTO workers (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(row)))[0].id;
}
async function join(survivorId: string, absorbedId: string): Promise<number> {
  const done = await service.executeSingleMerge({
    survivorId, absorbedId, phoneNormalized: '', category: 'most_complete', legalFieldExceptions: [], flow: 'ADMIN_MERGE',
  });
  return Number((done as { auditId: bigint | number }).auditId);
}
const events = async (id: string): Promise<string[]> =>
  (await q<{ event: string }>(`SELECT event FROM domain_events WHERE payload->>'workerId' = $1 ORDER BY event`, [id])).map((r) => r.event);
const outbox = async (id: string): Promise<number> => (await q('SELECT 1 FROM messaging_outbox WHERE worker_id = $1', [id])).length;
const trail = async (id: string): Promise<Row[]> =>
  q(`SELECT field_name, old_value_redacted, new_value_redacted, source FROM worker_profile_changes_audit WHERE worker_id = $1 ORDER BY field_name, created_at`, [id]);
const planOf = async (id: string) => (await plan(pool)).workers.find((w) => w.id === id);
const outcomeOf = (outcomes: Outcome[], id: string): Outcome => outcomes.find((o) => o.id === id)!;

/** A survivor that is complete except for what the old join dropped, and the account it absorbed. */
async function lossy(lost: Row = LOST, absorbedFields: Row = {}): Promise<{ survivor: string; absorbed: string; audit: number }> {
  const absorbed = await account({
    title_certificate: SECRET.title, preferred_types: [SECRET.type], experience_types: [SECRET.type], knowledge_level: SECRET.level, ...absorbedFields,
  });
  const survivor = await account();
  await completeWorkerProfile(db.admin, survivor);
  const audit = await join(survivor, absorbed);
  await set(survivor, lost);
  await db.admin.query(`BEGIN; SET LOCAL app.status_flow = 'TEST_FIXTURE'; UPDATE workers SET status = 'INCOMPLETE_REGISTER' WHERE id = '${survivor}'; COMMIT`);
  await q(`DELETE FROM domain_events WHERE payload->>'workerId' = $1`, [survivor]);
  return { survivor, absorbed, audit };
}
const ALL = ['experience_types', 'knowledge_level', 'preferred_types', 'title_certificate'];

it('dry-run writes nothing and says what would be filled and the status it would have', async () => {
  const { survivor } = await lossy();
  const before = await read(survivor);

  const found = await planOf(survivor);

  expect(found).toMatchObject({ statusToday: 'INCOMPLETE_REGISTER', statusWouldBe: 'REGISTERED' });
  expect([...found!.fill.map((f) => f.column)].sort()).toEqual(ALL);
  expect(await read(survivor)).toEqual(before);
  expect(await trail(survivor)).toEqual([]);
});

it('apply fills only the empty fields, holds the status and reaches nobody; the second run changes nothing', async () => {
  // photo, consent and talent_search are lost too: none is a required field, and the last one would queue a WhatsApp
  const { survivor } = await lossy({ ...LOST, profile_photo_url_encrypted: null, lgpd_consent_at: null, data_sources: [] }, {
    profile_photo_url_encrypted: 'cGhvdG8=', lgpd_consent_at: '2026-01-02T03:04:05.678Z', data_sources: ['talent_search'], years_experience: 'SECRET-YEARS',
  });
  await q('DELETE FROM messaging_outbox WHERE worker_id = $1', [survivor]);
  const before = await read(survivor);

  const first = outcomeOf(await apply(pool, new Map([[survivor, ALL]])), survivor);

  expect(first).toMatchObject({ result: 'filled', status: 'INCOMPLETE_REGISTER', statusHeld: true });
  const after = await read(survivor);
  expect(after).toEqual({
    ...before, title_certificate: SECRET.title, preferred_types: [SECRET.type], experience_types: [SECRET.type], knowledge_level: SECRET.level,
    updated_at: after.updated_at,
  });
  expect(await events(survivor)).toEqual([]);
  expect(await outbox(survivor)).toBe(0);
  expect(await trail(survivor)).toEqual([
    ['experienceTypes', '{}'], ['knowledgeLevel', null], ['preferredTypes', '{}'], ['titleCertificate', ''],
  ].map(([field_name, old_value_redacted]) => ({ field_name, old_value_redacted, new_value_redacted: '***', source: 'merge_recovery' })));

  const second = outcomeOf(await apply(pool, new Map([[survivor, ALL]])), survivor);
  expect(second).toMatchObject({ result: 'skipped', filled: [] });
  expect(await read(survivor)).toEqual(after);
  expect(await trail(survivor)).toHaveLength(4);
});

it('fills only the fields the dry-run showed for that worker', async () => {
  const { survivor } = await lossy();
  await apply(pool, new Map([[survivor, ['title_certificate']]]));
  expect(await read(survivor)).toMatchObject({ title_certificate: SECRET.title, preferred_types: [], experience_types: [], knowledge_level: null });
});

it('a field filled meanwhile is kept', async () => {
  const { survivor } = await lossy();
  expect((await planOf(survivor))!.fill).toHaveLength(4);
  await set(survivor, { title_certificate: 'TYPED-BY-THE-PERSON' });

  const outcome = outcomeOf(await apply(pool, new Map([[survivor, ALL]])), survivor);

  expect(outcome.filled.sort()).toEqual(['experience_types', 'knowledge_level', 'preferred_types']);
  expect(outcome.skipped).toEqual([{ column: 'title_certificate', reason: 'not_fillable_anymore' }]);
  expect((await read(survivor)).title_certificate).toBe('TYPED-BY-THE-PERSON');
});

it('waits for a save in progress and re-checks under the lock', async () => {
  const { survivor } = await lossy();
  const other = await db.admin.connect();
  await other.query('BEGIN');
  await other.query(`UPDATE workers SET title_certificate = 'SAVED-DURING-APPLY' WHERE id = $1`, [survivor]);
  const running = apply(pool, new Map([[survivor, ALL]]));
  await new Promise((r) => setTimeout(r, 500));
  await other.query('COMMIT');
  other.release();
  await running;
  expect(await read(survivor)).toMatchObject({ title_certificate: 'SAVED-DURING-APPLY', knowledge_level: SECRET.level });
});

it('a join that was undone gives nothing', async () => {
  const { survivor, audit } = await lossy();
  await service.undoMerge(audit);
  expect(await planOf(survivor)).toBeUndefined();
  await expect(apply(pool, new Map([[survivor, ALL]]))).rejects.toThrow(/refused/);
  expect((await read(survivor)).title_certificate).toBe('');
});

it.each(['worker_profile_changes_audit', 'worker_admin_audit_log'])('a field edited by hand after the join does not come back (%s)', async (table) => {
  const { survivor } = await lossy();
  await q(table === 'worker_admin_audit_log'
    ? `INSERT INTO worker_admin_audit_log (worker_id, event_type, field_name, changes) VALUES ($1, 'UPDATED', 'titleCertificate', '{}')`
    : `INSERT INTO worker_profile_changes_audit (worker_id, field_name, changed_by, source) VALUES ($1, 'titleCertificate', 'admin_panel', 'admin')`, [survivor]);

  const found = (await planOf(survivor))!;

  expect(found.skipped).toContainEqual({ column: 'title_certificate', reason: 'edited_after_join' });
  expect(found.statusWouldBe).toBe('INCOMPLETE_REGISTER');
  await apply(pool, new Map([[survivor, ALL]]));
  expect((await read(survivor)).title_certificate).toBe('');
});

it('a value the absorbed account got only after the join is not used', async () => {
  const { survivor, absorbed } = await lossy();
  await set(absorbed, { title_certificate: 'WRITTEN-AFTER-THE-JOIN' });
  expect((await planOf(survivor))!.skipped).toContainEqual({ column: 'title_certificate', reason: 'source_changed_after_join' });
});

it('the phone is reported and never filled', async () => {
  const phone = `+54911${String(Date.now()).slice(-8)}`;
  const { survivor } = await lossy(LOST, { phone });
  await set(survivor, { phone: null });
  await q(`INSERT INTO messaging_opt_out (worker_id, phone) VALUES ($1, 'x')`, [survivor]);
  const holder = await account({ phone });

  const found = (await planOf(survivor))!;
  expect(found.phone).toEqual({ recoverable: true, heldByOther: true });
  expect(found).toMatchObject({ statusWouldBe: 'INCOMPLETE_REGISTER', optedOut: true });

  expect(outcomeOf(await apply(pool, new Map([[survivor, [...ALL, 'phone']]])), survivor).skipped).toEqual([{ column: 'phone', reason: 'not_fillable_anymore' }]);
  expect((await read(survivor)).phone).toBeNull();
  expect((await read(holder)).phone).toBe(phone);
});

it('several joins: the oldest wins, and an account joined in a chain comes right after the one that absorbed it', async () => {
  const [survivor, first, second, grandchild] = [await account(), await account({ knowledge_level: 'FROM-FIRST' }),
    await account({ knowledge_level: 'FROM-SECOND', title_certificate: 'FROM-SECOND', years_experience: 'FROM-SECOND' }),
    await account({ title_certificate: 'FROM-GRANDCHILD', years_experience: 'FROM-GRANDCHILD', profession: 'AT' })];
  await completeWorkerProfile(db.admin, survivor);
  await join(first, grandchild); // oldest audit id, but it reached the survivor through `first`
  await set(first, { title_certificate: null, years_experience: '', profession: null });
  await join(survivor, first);
  await join(survivor, second);
  await set(survivor, { knowledge_level: null, title_certificate: null, years_experience: null });

  await apply(pool, new Map([[survivor, ['knowledge_level', 'title_certificate', 'years_experience']]]));

  expect(await read(survivor)).toMatchObject({ knowledge_level: 'FROM-FIRST', title_certificate: 'FROM-GRANDCHILD', years_experience: 'FROM-GRANDCHILD' });
});

it('an encrypted field carries its blind index and leaves without it', async () => {
  const { survivor } = await lossy({ sex_encrypted: null, sex_bidx: null }, { sex_encrypted: 'U0VYTw==', sex_bidx: Buffer.from('b1', 'hex') });
  await apply(pool, new Map([[survivor, ['sex_encrypted']]]));
  expect(await read(survivor)).toMatchObject({ sex_encrypted: 'U0VYTw==', sex_bidx: Buffer.from('b1', 'hex') });
  await undo(pool, [survivor]);
  expect(await read(survivor)).toMatchObject({ sex_encrypted: null, sex_bidx: null });
});

it('an id that is not the survivor of a join refuses the whole run before any write', async () => {
  const { survivor } = await lossy();
  const stranger = await account();
  await expect(apply(pool, new Map([[survivor, ALL], [stranger, ALL]]))).rejects.toThrow(`refused: ${stranger}`);
  expect((await read(survivor)).title_certificate).toBe('');
});

it('a lost name is reported, not filled, and only when the absorbed account has one', async () => {
  const lost = { ...LOST, first_name_encrypted: null, last_name_encrypted: null };
  const { survivor } = await lossy(lost, { last_name_encrypted: 'TmFtZQ==' });
  const found = (await planOf(survivor))!;
  expect(found.skipped).toEqual([{ column: 'last_name_encrypted', reason: 'name_not_handled' }]);
  expect(found.statusWouldBe).toBe('INCOMPLETE_REGISTER');
});

it('a disabled account is left alone', async () => {
  const { survivor } = await lossy();
  await db.admin.query(`BEGIN; SET LOCAL app.status_flow = 'TEST_FIXTURE'; UPDATE workers SET status = 'DISABLED' WHERE id = '${survivor}'; COMMIT`);
  expect(await planOf(survivor)).toBeUndefined();
});

it('releasing the status is a separate step: the owner decides it and queues the two events that reach outside', async () => {
  const { survivor } = await lossy();
  await expect(releaseStatus(pool, [survivor])).rejects.toThrow(/refused/); // nothing was recovered for it yet
  await apply(pool, new Map([[survivor, ALL]]));

  expect(outcomeOf(await releaseStatus(pool, [survivor]), survivor)).toMatchObject({ result: 'released', status: 'REGISTERED' });

  expect(await events(survivor)).toEqual(['worker.mirror_requested', 'worker.registration_completed']);
  expect((await q('SELECT flow, changed_by FROM worker_status_history WHERE worker_id = $1 ORDER BY created_at DESC LIMIT 1', [survivor]))[0])
    .toEqual({ flow: 'MANUAL_SCRIPT', changed_by: 'system:recover-merged-worker-fields' });
});

it('undo puts back every form of empty, keeps what the person changed since, and lowers a released status', async () => {
  const { survivor } = await lossy();
  await apply(pool, new Map([[survivor, ALL]]));
  await releaseStatus(pool, [survivor]);
  await set(survivor, { knowledge_level: 'CHANGED-SINCE' });

  const outcome = outcomeOf(await undo(pool, [survivor]), survivor);

  expect(outcome).toMatchObject({ result: 'undone', status: 'INCOMPLETE_REGISTER', skipped: [{ column: 'knowledge_level', reason: 'changed_since' }] });
  expect(await read(survivor)).toMatchObject({ title_certificate: '', preferred_types: [], experience_types: [], knowledge_level: 'CHANGED-SINCE' });
  expect(outcomeOf(await undo(pool, [survivor]), survivor)).toMatchObject({ result: 'skipped' });
});

it('the printed output has no value of any account, and the printed ids go straight back into --apply', async () => {
  const phone = `+54911${String(Date.now()).slice(-8)}`;
  const { survivor, absorbed } = await lossy(LOST, { phone });
  const run = (...args: string[]) => {
    const { user, password, host, port, database } = pool.options as unknown as Record<string, string>;
    const url = (pool.options as { connectionString?: string }).connectionString ?? `postgresql://${user}:${password}@${host}:${port}/${database}`;
    const done = spawnSync('npx', ['ts-node', '-T', '-r', 'tsconfig-paths/register', 'scripts/recover-merged-worker-fields.ts', ...args],
      { cwd: path.join(__dirname, '..', '..'), env: { ...process.env, DATABASE_URL: url }, encoding: 'utf8' });
    return { code: done.status, out: done.stdout + done.stderr };
  };
  const dry = run();
  expect(dry.code).toBe(0);
  const ids = dry.out.split('\n').find((l) => l.includes(survivor) && l.includes('--ids-item='))!.split('--ids-item=')[1].trim();
  expect([...parseIds(ids).keys()]).toEqual([survivor]);
  const applied = run('--apply', '--ids', ids);
  expect(applied.code).toBe(0);
  expect((await read(survivor)).title_certificate).toBe(SECRET.title);
  const refused = run('--apply', '--ids', survivor); // no field names: not something the dry-run printed
  expect(refused.code).toBe(1);

  const printed = dry.out + applied.out + refused.out + run('--release-status', '--ids', ids).out + run('--undo', '--ids', ids).out;
  expect(printed).toContain(survivor);
  const values = [SECRET.title, SECRET.type, SECRET.level, phone, phone.slice(-8), TAG,
    ...[...Object.entries(await read(survivor)), ...Object.entries(await read(absorbed))]
    .filter(([c, v]) => /encrypted|email|auth_uid|phone/.test(c) && typeof v === 'string' && v.length > 3).map(([, v]) => v as string)];
  expect(values.length).toBeGreaterThan(14);
  expect(values.filter((v) => printed.includes(v))).toEqual([]);
});

it('a database error prints the code and never the row', async () => {
  const { survivor } = await lossy();
  await q(`ALTER TABLE workers ADD CONSTRAINT zz_no_secret CHECK (title_certificate IS DISTINCT FROM '${SECRET.title}') NOT VALID`);
  try {
    const outcomes = await apply(pool, new Map([[survivor, ALL]]));
    expect(outcomeOf(outcomes, survivor)).toMatchObject({ result: 'error', error: '23514', filled: [] });
    expect(report(outcomes).join('\n')).not.toContain('SECRET');
    expect(await read(survivor)).toMatchObject({ title_certificate: '', preferred_types: [] });
  } finally {
    await q('ALTER TABLE workers DROP CONSTRAINT zz_no_secret');
  }
});

it('the merge rule limited to some columns touches no other column, not even data_sources', async () => {
  const [survivor, absorbed] = [await account({ data_sources: ['a'] }), await account({ data_sources: ['b'], knowledge_level: 'K', years_experience: 'Y' })];
  const client = await pool.connect();
  const { fieldsFilled } = await fillEmptyWorkerFields(client, survivor, absorbed, ['knowledge_level']);
  client.release();
  expect(fieldsFilled).toEqual(['knowledge_level']);
  expect(await read(survivor)).toMatchObject({ knowledge_level: 'K', years_experience: null, data_sources: ['a'] });
});
