/**
 * worker-merge-keeps-documents.e2e.test.ts @integration
 *
 * Joining two accounts keeps the documents of both, and the undo gives them back. Real routes over HTTP, real Postgres. Every case
 * runs in both roles that join in a deployed environment: the owner of the tables, NOT a superuser (production, `enlite_app`), and a
 * member of `app_runtime` (stage, `enlite_runtime`). The superuser only seeds and reads back. Synthetic data only.
 */
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { recalculateWorkerStatus } from '../../src/modules/worker/infrastructure/WorkerStatusRepository';
import { completeWorkerProfile } from './helpers/aptoWorkerFixture';
import { montarAppDeFamilia, tokenMock, type AppDeFamilia } from './helpers/permissionFamilyHarness';
import { createPlainOwnerDb, type PlainOwnerDb } from './helpers/plainOwnerDb';

jest.setTimeout(300_000);
const TAG = `wmkd${Date.now()}`;
const REVIEWER = '00000000-0000-4000-8000-00000000000a';
const OTHER_REVIEWER = '00000000-0000-4000-8000-00000000000b';

type Row = Record<string, any>;
const url = (id: string, slug: string): string => `workers/${id}/${slug}/file.pdf`;
const validation = (who: string): Row => ({ validated_by: `${who}@example.test`, validated_at: '2026-10-22T00:00:00Z' });

let db: PlainOwnerDb;
let app: AppDeFamilia;
type Role = 'owner' | 'runtime';
let role: Role = 'owner';
/** From the database, so a new document column that the join forgets fails here. */
let SLUGS: string[];
let seq = 0;

function usePoolOfRole(): void {
  const connection = DatabaseConnection.getInstance();
  jest.spyOn(connection, 'getPool').mockReturnValue(db[role] as never);
  jest.spyOn(connection, 'getSystemPool').mockReturnValue(db[role] as never);
}

async function post(path: string, body: unknown): Promise<{ status: number; body: any }> {
  usePoolOfRole();
  const res = await fetch(`${app.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: tokenMock(`${TAG}-staff`, 'admin', 'AR') },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function account(profession: string | null = 'CAREGIVER'): Promise<string> {
  const uid = `${TAG}-${(seq += 1)}`;
  const { rows } = await db.admin.query<{ id: string }>(
    `INSERT INTO workers (auth_uid, email, country, status, is_test, profession)
     VALUES ($1, $2, 'AR', 'INCOMPLETE_REGISTER', true, $3) RETURNING id`, [uid, `${uid}@e2e.local`, profession]);
  return rows[0].id;
}

async function documents(workerId: string, fields: Row = {}): Promise<void> {
  const row: Row = { worker_id: workerId, ...fields };
  const cols = Object.keys(row);
  await db.admin.query(
    `INSERT INTO worker_documents (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
}

/** Dates and timestamps come back as text: the exact stored value, with no time zone conversion. */
const read = async (workerId: string): Promise<Row | undefined> =>
  (await db.admin.query('SELECT to_jsonb(d) AS row FROM worker_documents d WHERE worker_id = $1', [workerId])).rows[0]?.row;

async function join(survivorId: string, absorbedId: string): Promise<{ auditId: string; filled: string[] }> {
  const res = await post('/api/admin/dedup/merge', { survivorId, absorbedIds: [absorbedId] });
  expect(res).toMatchObject({ status: 200, body: { success: true } });
  const { rows } = await db.admin.query('SELECT id, fields_filled FROM worker_merge_audit WHERE absorbed_id = $1', [absorbedId]);
  expect(rows).toHaveLength(1);
  return { auditId: rows[0].id, filled: rows[0].fields_filled.filter((f: string) => f.startsWith('worker_documents.')) };
}
async function undo(auditId: string): Promise<void> {
  expect(await post(`/api/admin/dedup/merges/${auditId}/undo`, {})).toMatchObject({ status: 200, body: { success: true } });
}
const statusOf = async (id: string): Promise<string> =>
  (await db.admin.query('SELECT status FROM workers WHERE id = $1', [id])).rows[0].status;

const mockAuthBefore = process.env.USE_MOCK_AUTH;
beforeAll(async () => {
  process.env.USE_MOCK_AUTH = 'true'; // the app runs in this process, and CI only sets it in the API container
  db = await createPlainOwnerDb(`e2e_merge_docs_${Date.now()}`);
  SLUGS = (await db.admin.query<{ slug: string }>(
    `SELECT left(column_name, -4) AS slug FROM information_schema.columns
      WHERE table_name = 'worker_documents' AND column_name LIKE '%\\_url'`)).rows.map((r) => r.slug);
  // Known gap, not covered here: other tables a join touches (daily_reports, patient_itinerary_*...) refuse app_runtime, so in the
  // stage no join finishes. They are opened only in this database, to reach the documents, whose tables app_runtime already writes.
  await db.admin.query('GRANT ALL ON ALL TABLES IN SCHEMA public TO app_runtime');
  usePoolOfRole();
  const { AdminDedupController } = await import('../../src/interfaces/controllers/dedup/AdminDedupController');
  const { createDedupRoutes } = await import('../../src/interfaces/routes/dedupRoutes');
  const { AdminWorkerDocumentsController } = await import('../../src/modules/worker/interfaces/controllers/AdminWorkerDocumentsController');
  const { createAdminWorkerDocumentsRoutes } = await import('../../src/modules/worker/interfaces/routes/adminWorkerDocumentsRoutes');
  app = await montarAppDeFamilia({
    enforcedRoutes: '',
    montarRotas: ({ app: server, auth, permissions }) => {
      server.use('/api/admin/dedup', createDedupRoutes(new AdminDedupController(), auth, permissions));
      server.use('/api/admin', createAdminWorkerDocumentsRoutes(new AdminWorkerDocumentsController(), auth, permissions));
    },
  });
});
afterAll(async () => {
  await app?.fechar();
  jest.restoreAllMocks();
  await db?.drop();
  if (mockAuthBefore === undefined) delete process.env.USE_MOCK_AUTH;
  else process.env.USE_MOCK_AUTH = mockAuthBefore;
});

const ROLES: Role[] = ['owner', 'runtime'];
describe.each(ROLES)('as %s: joining accounts keeps the documents', (asRole) => {
  beforeAll(() => { role = asRole; });

  it('a complete account joined into one with an empty documents row leaves it REGISTERED, with nothing missing', async () => {
    const absorbed = await account();
    await completeWorkerProfile(db.admin, absorbed);
    const theirs = (await read(absorbed))!;
    const survivor = await account(null);
    await documents(survivor);

    await join(survivor, absorbed);

    const { rows } = await db.admin.query('SELECT fn_worker_missing_fields($1) AS missing', [survivor]);
    expect(rows[0].missing).toEqual([]);
    expect(await statusOf(survivor)).toBe('REGISTERED');
    expect(await read(survivor)).toMatchObject({
      identity_document_url: theirs.identity_document_url, criminal_record_url: theirs.criminal_record_url,
      document_validations: theirs.document_validations, documents_status: 'submitted',
    });
    expect(await read(absorbed)).toBeUndefined();
  });

  it.each([['NULL', null], ['empty string', '']] as Array<[string, string | null]>)(
    'fills every document (%s) with expiry, validation, certificates, review and upload', async (_name, empty) => {
      const absorbed = await account();
      const survivor = await account();
      await documents(absorbed, {
        ...Object.fromEntries(SLUGS.map((s) => [`${s}_url`, url(absorbed, s)])),
        document_validations: JSON.stringify(Object.fromEntries(SLUGS.map((s) => [s, validation('theirs')]))),
        additional_certificates_urls: [url(absorbed, 'additional')],
        criminal_record_expiry: '2027-01-31', insurance_expiry: '2027-02-28', professional_reg_expiry: '2027-03-31',
        documents_status: 'approved', review_notes: 'ok', reviewed_by: REVIEWER, reviewed_at: '2026-10-01T10:00:00.123456Z',
        submitted_at: '2026-09-01T10:00:00Z', last_uploaded_by_admin_email: 'admin@example.test', last_uploaded_at: '2026-09-02T10:00:00Z',
      });
      const theirs = (await read(absorbed))!;
      await documents(survivor, Object.fromEntries(SLUGS.map((s) => [`${s}_url`, empty])));
      const mine = (await read(survivor))!;

      const { filled } = await join(survivor, absorbed);

      const { id, worker_id, created_at, updated_at, ...content } = theirs;
      expect(await read(survivor)).toMatchObject({ ...content, id: mine.id, worker_id: survivor });
      expect(filled).toEqual(expect.arrayContaining(SLUGS.map((s) => `worker_documents.${s}_url`)));
    });

  it('never replaces what the survivor has, and claims no review for a file that came from the other account', async () => {
    const absorbed = await account('AT');
    const survivor = await account('AT');
    await documents(absorbed, {
      ...Object.fromEntries(SLUGS.map((s) => [`${s}_url`, url(absorbed, s)])),
      document_validations: JSON.stringify({ criminal_record: validation('theirs'), identity_document: validation('theirs') }),
      additional_certificates_urls: [url(absorbed, 'additional')],
      criminal_record_expiry: '2027-01-31', insurance_expiry: '2027-02-28',
      documents_status: 'approved', reviewed_by: OTHER_REVIEWER, reviewed_at: '2026-10-01T10:00:00Z',
    });
    await documents(survivor, {
      identity_document_url: url(survivor, 'identity_document'), liability_insurance_url: url(survivor, 'liability_insurance'),
      additional_certificates_urls: [url(survivor, 'additional')],
      // A validation with no file: it was never given to the file that arrives.
      document_validations: JSON.stringify({ resume_cv: validation('stale') }),
      documents_status: 'approved', reviewed_by: REVIEWER, reviewed_at: '2026-05-01T10:00:00Z',
    });
    const before = (await read(survivor))!;

    await join(survivor, absorbed);

    const after = (await read(survivor))!;
    expect(after).toMatchObject({
      identity_document_url: before.identity_document_url, liability_insurance_url: before.liability_insurance_url,
      additional_certificates_urls: before.additional_certificates_urls,
      insurance_expiry: null, // theirs belongs to their file, not to the one kept
      criminal_record_url: url(absorbed, 'criminal_record'), criminal_record_expiry: '2027-01-31',
      documents_status: 'submitted', reviewed_by: REVIEWER, reviewed_at: before.reviewed_at,
    });
    expect(after.document_validations).toEqual({ criminal_record: validation('theirs') });
  });

  it('a file without a date never keeps the date the survivor had without a file, and the undo puts it back', async () => {
    const absorbed = await account();
    const survivor = await account();
    await documents(absorbed, { criminal_record_url: url(absorbed, 'criminal_record') });
    await documents(survivor, { criminal_record_expiry: '2025-01-31' });
    const { updated_at: _a, ...before } = (await read(survivor))!;

    const { auditId } = await join(survivor, absorbed);
    expect(await read(survivor)).toMatchObject({ criminal_record_url: url(absorbed, 'criminal_record'), criminal_record_expiry: null });

    await undo(auditId);
    expect(await read(survivor)).toMatchObject(before);
  });

  it('an approval is not inherited when documents the survivor needs are missing', async () => {
    const absorbed = await account('CAREGIVER');
    const survivor = await account('AT');
    await documents(absorbed, {
      identity_document_url: url(absorbed, 'identity_document'), criminal_record_url: url(absorbed, 'criminal_record'),
      documents_status: 'approved', reviewed_by: REVIEWER, reviewed_at: '2026-10-01T10:00:00Z',
    });
    await documents(survivor);
    await join(survivor, absorbed);
    expect(await read(survivor)).toMatchObject({ documents_status: 'incomplete', resume_cv_url: null, at_certificate_url: null });
  });

  it('a join that brings no document leaves the row of the survivor exactly as it was', async () => {
    const absorbed = await account();
    const survivor = await account();
    await documents(absorbed, { documents_status: 'pending' });
    await documents(survivor, {
      identity_document_url: url(survivor, 'identity_document'), documents_status: 'rejected', review_notes: 'blurred', reviewed_by: REVIEWER,
    });
    const before = await read(survivor);
    expect((await join(survivor, absorbed)).filled).toEqual([]);
    expect(await read(survivor)).toEqual(before);
  });

  it('a survivor without a documents row receives the row of the other account', async () => {
    const absorbed = await account();
    const survivor = await account();
    await documents(absorbed, { criminal_record_url: url(absorbed, 'criminal_record') });
    const theirs = (await read(absorbed))!;
    await join(survivor, absorbed);
    expect(await read(survivor)).toMatchObject({ id: theirs.id, criminal_record_url: theirs.criminal_record_url });
  });

  it('an inherited file can be opened by the survivor, and by nobody else', async () => {
    const absorbed = await account();
    const survivor = await account();
    const stranger = await account();
    const filePath = url(absorbed, 'criminal_record');
    await documents(absorbed, { criminal_record_url: filePath });
    await documents(survivor);
    const open = (id: string) => post(`/api/admin/workers/${id}/documents/view-url`, { filePath });
    expect((await open(survivor)).status).toBe(404);
    await join(survivor, absorbed);
    expect(await open(survivor)).toMatchObject({ status: 200, body: { success: true } });
    expect((await open(stranger)).status).toBe(404);
  });
});

describe.each(ROLES)('as %s: undoing the join gives the documents back', (asRole) => {
  beforeAll(() => { role = asRole; });

  it('both rows are again what they were, and the survivor is no longer REGISTERED', async () => {
    const absorbed = await account();
    await completeWorkerProfile(db.admin, absorbed);
    await db.admin.query(
      `UPDATE worker_documents SET criminal_record_expiry = '2027-01-31', documents_status = 'approved', reviewed_by = $2,
              reviewed_at = '2026-10-01T10:00:00.123456Z', review_notes = 'ok', last_uploaded_at = '2026-09-02T10:00:00.123456Z',
              additional_certificates_urls = ARRAY['x.pdf'] WHERE worker_id = $1`, [absorbed, REVIEWER]);
    const survivor = await account(null);
    await documents(survivor);
    const { updated_at: _a, ...mine } = (await read(survivor))!;
    const theirs = (await read(absorbed))!;
    const { auditId } = await join(survivor, absorbed);
    expect(await statusOf(survivor)).toBe('REGISTERED');

    await undo(auditId);

    expect(await read(survivor)).toMatchObject(mine);
    expect((await read(survivor))!.document_validations).toEqual({});
    expect(await statusOf(survivor)).toBe('INCOMPLETE_REGISTER');
    expect(await read(absorbed)).toMatchObject({
      id: theirs.id, identity_document_url: theirs.identity_document_url, criminal_record_url: theirs.criminal_record_url,
      criminal_record_expiry: '2027-01-31', document_validations: theirs.document_validations, documents_status: 'approved',
    });
  });

  const VERDICTS: Array<[string, Row]> = [
    ['approved', { documents_status: 'approved', reviewed_by: REVIEWER, reviewed_at: '2026-05-01T10:00:00.123456Z', review_notes: 'ok' }],
    ['rejected', { documents_status: 'rejected', reviewed_by: REVIEWER, reviewed_at: '2026-05-01T10:00:00.123456Z', review_notes: 'blurred' }],
  ];
  async function reviewedSurvivor(verdict: Row): Promise<{ survivor: string; absorbed: string }> {
    const absorbed = await account();
    const survivor = await account();
    await documents(absorbed, { liability_insurance_url: url(absorbed, 'liability_insurance'), insurance_expiry: '2027-02-28' });
    await documents(survivor, {
      identity_document_url: url(survivor, 'identity_document'), criminal_record_url: url(survivor, 'criminal_record'), ...verdict,
    });
    return { survivor, absorbed };
  }

  it.each(VERDICTS)('the survivor was %s and nothing was reviewed since: its verdict comes back', async (_name, verdict) => {
    const { survivor, absorbed } = await reviewedSurvivor(verdict);
    const { updated_at: _a, ...before } = (await read(survivor))!;
    const { auditId } = await join(survivor, absorbed);
    expect((await read(survivor))!.documents_status).toBe('submitted');
    await undo(auditId);
    expect(await read(survivor)).toMatchObject(before);
  });

  it('a review made after the join stays', async () => {
    const { survivor, absorbed } = await reviewedSurvivor(VERDICTS[0][1]);
    const { auditId } = await join(survivor, absorbed);
    const later = { documents_status: 'rejected', review_notes: 'expired', reviewed_by: OTHER_REVIEWER };
    await db.admin.query(
      `UPDATE worker_documents SET documents_status = $2, review_notes = $3, reviewed_by = $4, reviewed_at = NOW() WHERE worker_id = $1`,
      [survivor, ...Object.values(later)]);
    const { reviewed_at } = (await read(survivor))!;
    await undo(auditId);
    expect(await read(survivor)).toMatchObject({ ...later, reviewed_at, liability_insurance_url: null, insurance_expiry: null });
  });

  it('a file uploaded after the join was not reviewed: the old approval does not come back', async () => {
    const { survivor, absorbed } = await reviewedSurvivor(VERDICTS[0][1]);
    const { auditId } = await join(survivor, absorbed);
    await db.admin.query('UPDATE worker_documents SET criminal_record_url = $2 WHERE worker_id = $1', [survivor, 'new.pdf']);
    await undo(auditId);
    expect(await read(survivor)).toMatchObject({ documents_status: 'submitted', criminal_record_url: 'new.pdf', liability_insurance_url: null });
  });

  it('keeps a document the survivor uploaded after the join', async () => {
    const absorbed = await account();
    const survivor = await account();
    await documents(absorbed, {
      identity_document_url: url(absorbed, 'identity_document'), criminal_record_url: url(absorbed, 'criminal_record'),
    });
    await documents(survivor);
    const { auditId } = await join(survivor, absorbed);
    const uploaded = `workers/${survivor}/criminal_record/new.pdf`;
    await db.admin.query('UPDATE worker_documents SET criminal_record_url = $2 WHERE worker_id = $1', [survivor, uploaded]);

    await undo(auditId);

    expect(await read(survivor)).toMatchObject({ criminal_record_url: uploaded, identity_document_url: null, documents_status: 'incomplete' });
  });
});

describe.each(ROLES)('as %s: undoing the join of a whole account', (asRole) => {
  beforeAll(() => { role = asRole; });

  /** Every table with a foreign key to workers, except the trails that only grow (audit, history) and the devices of the login. */
  const TRAILS = /audit|history|snapshot|change_log|_log$|worker_devices/;
  /** Rows as text, timestamps in milliseconds (what the snapshot keeps). updated_at follows each write. */
  async function everything(workerId: string): Promise<Record<string, Row[]>> {
    const { rows: tables } = await db.admin.query<{ name: string; col: string }>(
      `SELECT c.conrelid::regclass::text AS name, a.attname AS col FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.confrelid = 'workers'::regclass AND c.conrelid <> 'workers'::regclass`);
    const all: Record<string, Row[]> = {};
    for (const { name, col } of [...tables, { name: 'workers', col: 'id' }].filter((t) => !TRAILS.test(t.name))) {
      const { rows } = await db.admin.query(`SELECT to_jsonb(t) - 'updated_at' AS row FROM ${name} t WHERE ${col} = $1 ORDER BY to_jsonb(t)::text`, [workerId]);
      if (rows.length > 0) all[`${name}.${col}`] = JSON.parse(JSON.stringify(rows.map((r) => r.row)),
        (_key, value) => (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? new Date(value).toISOString() : value));
    }
    return all;
  }
  async function wholeAccount(docs: 'validated' | 'none' = 'validated'): Promise<string> {
    const id = await account();
    await completeWorkerProfile(db.admin, id, docs);
    // A point is generated from the coordinates; a row without coordinates has none.
    await db.admin.query(`INSERT INTO worker_locations (worker_id, country, address, lat, lng) VALUES ($1, 'AR', 'Calle Test 1', -34.61, -58.38)`, [id]);
    await db.admin.query(`UPDATE workers SET sex_bidx = '\\xb1', name_trgm_bidx = ARRAY['\\xa1'::bytea] WHERE id = $1`, [id]);
    await recalculateWorkerStatus(db.admin, id, { flow: 'PHONE_MERGE' });
    return id;
  }
  async function apply(workerId: string): Promise<void> {
    const { rows } = await db.admin.query<{ id: string }>(`INSERT INTO job_postings (title, country) VALUES ($1, 'AR') RETURNING id`, [`${TAG}-job-${(seq += 1)}`]);
    const client = await db.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL app.bypass_registered_guard = 'on'`);
      await client.query(`INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'manual')`, [workerId, rows[0].id]);
      await client.query('COMMIT');
    } finally { client.release(); }
  }

  it('both accounts are equal to before, points included, and they can be joined again', async () => {
    const absorbed = await wholeAccount();
    const survivor = await wholeAccount('none');
    await documents(survivor);
    await apply(absorbed);
    await apply(survivor);
    const before = { absorbed: await everything(absorbed), survivor: await everything(survivor) };
    expect(before.absorbed['workers.id'][0].status).toBe('REGISTERED');
    expect(before.absorbed['worker_service_areas.worker_id'][0].location).not.toBeNull();
    expect(before.absorbed['worker_locations.worker_id'][0].location).not.toBeNull();
    expect(before.absorbed['worker_availability.worker_id']).toHaveLength(1);
    expect(before.absorbed['worker_job_applications.worker_id']).toHaveLength(1);

    const { auditId } = await join(survivor, absorbed);
    await undo(auditId);

    expect(await everything(absorbed)).toEqual(before.absorbed);
    expect(await everything(survivor)).toEqual(before.survivor);
    expect(await post('/api/admin/dedup/merge', { survivorId: survivor, absorbedIds: [absorbed] })).toMatchObject({ status: 200, body: { success: true } });
    expect(await read(survivor)).toMatchObject({ identity_document_url: before.absorbed['worker_documents.worker_id'][0].identity_document_url });
  });

  it('a snapshot written before this change can be undone', async () => {
    const absorbed = await wholeAccount();
    const survivor = await wholeAccount();
    const before = { absorbed: await everything(absorbed), survivor: await everything(survivor) };
    const { auditId } = await join(survivor, absorbed);
    const old = await db.admin.query(
      `UPDATE worker_merge_snapshots SET payload = payload - 'survivor_documents_row' WHERE merge_audit_id = $1
       RETURNING payload #> '{fk_rows,worker_service_areas:worker_id,0,location}' AS location`, [auditId]);
    expect(old.rows[0].location).not.toBeNull(); // the old snapshot carries the generated value

    await undo(auditId);

    expect(await everything(absorbed)).toEqual(before.absorbed);
    expect(await everything(survivor)).toEqual(before.survivor);
  });
});
