/**
 * Migrations 630 and 631 (spec 134, F12-04). 631 creates `patient_chat:join`, held by no group until the operation grants it.
 * 630: every write that can change who belongs to a patient's chat group leaves one
 * `patient_chat.sync_requested` domain event. Measured on a database owned by `enlite_app` (not a superuser), with the real
 * migrations run by it — the shape of production.
 */
import { createPlainOwnerDb, type PlainOwnerDb } from './helpers/plainOwnerDb';

describe('migrations 630/631 — patient chat group', () => {
  let db: PlainOwnerDb;
  let patientId: string;
  const slots: string[] = [];
  const workers: { workerId: string; applicationId: string }[] = [];

  const insert = async (sql: string, values: unknown[]): Promise<string> => (await db.admin.query<{ id: string }>(sql, values)).rows[0].id;

  const events = async (): Promise<number> => {
    const { rows } = await db.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM domain_events
        WHERE event = 'patient_chat.sync_requested' AND status = 'pending' AND payload = jsonb_build_object('patientId', $1::text)`,
      [patientId],
    );
    return rows[0].n;
  };
  const emittedBy = async (write: () => Promise<unknown>): Promise<number> => {
    const before = await events();
    await write();
    return (await events()) - before;
  };
  /** Returns the number of rows the write reached: without it "0 events" would also pass on an UPDATE of nothing. */
  const update = async (sql: string, key: string): Promise<number | null> => (await db.owner.query(sql, [key])).rowCount;
  const allocate = async (index: number): Promise<string> =>
    (await db.owner.query<{ id: string }>(
      `INSERT INTO patient_itinerary_assignment (slot_id, worker_id, application_id, valid_from, status, created_by, updated_by)
       VALUES ($1, $2, $3, '2026-01-05', 'ACTIVE', 'qa630', 'qa630') RETURNING id`,
      [slots[index], workers[index].workerId, workers[index].applicationId],
    )).rows[0].id;

  beforeAll(async () => {
    db = await createPlainOwnerDb('e2e_chat_group_630');
    patientId = await insert(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status) VALUES ('QA630', 'QA630', 'Patient QA', 'AR', 'ACTIVE') RETURNING id`,
      [],
    );
    const serviceId = await insert(
      `INSERT INTO patient_contracted_services (patient_id, service_code, country, providers_needed, created_by, updated_by)
       VALUES ($1, 'CAREGIVER', 'AR', 2, 'qa630', 'qa630') RETURNING id`,
      [patientId],
    );
    const jobId = await insert(
      `INSERT INTO job_postings (title, contracted_service_id, patient_id, country) VALUES ('QA630', $1, $2, 'AR') RETURNING id`,
      [serviceId, patientId],
    );
    for (const index of [0, 1]) {
      slots.push(await insert(
        `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
         VALUES ($1, $2, '08:00', 240, '[2026-01-01,)'::daterange, 'qa630', 'qa630') RETURNING id`,
        [serviceId, index + 1],
      ));
      const workerId = await insert(
        `INSERT INTO workers (auth_uid, email, country) VALUES ($1, $2, 'AR') RETURNING id`,
        [`qa630-${index}`, `qa630-${index}@e2e.local`],
      );
      const applicationId = await insert(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'import') RETURNING id`,
        [workerId, jobId],
      );
      workers.push({ workerId, applicationId });
    }
  }, 600_000);

  afterAll(async () => {
    await db?.drop();
  });

  it('the insert of the patient already asked once (positive control of the counter)', async () => {
    expect(await events()).toBe(1);
  });

  it('allocating, scheduling the end, ending and cancelling emit exactly 1 event each, written by enlite_app', async () => {
    let id = '';
    expect(await emittedBy(async () => { id = await allocate(0); })).toBe(1);
    for (const change of [`valid_to = '2027-01-01'`, `status = 'ENDED'`, `status = 'CANCELLED'`]) {
      expect(await emittedBy(() => update(`UPDATE patient_itinerary_assignment SET ${change} WHERE id = $1`, id))).toBe(1);
    }
  });

  it('changing the patient status emits exactly 1 event', async () => {
    expect(await emittedBy(() => update(`UPDATE patients SET status = 'SUSPENDED' WHERE id = $1`, patientId))).toBe(1);
  });

  it('an unrelated column, or the same value written again, emits nothing', async () => {
    const id = await allocate(1);
    expect(await emittedBy(async () => {
      expect(await update(`UPDATE patients SET first_name = 'QA630b' WHERE id = $1`, patientId)).toBe(1);
      expect(await update(`UPDATE patients SET status = status WHERE id = $1`, patientId)).toBe(1);
      expect(await update(`UPDATE patient_itinerary_assignment SET updated_by = 'qa630b' WHERE id = $1`, id)).toBe(1);
      expect(await update(`UPDATE patient_itinerary_assignment SET status = status, valid_to = valid_to WHERE id = $1`, id)).toBe(1);
    })).toBe(0);
  });

  it('a patient-service role, which cannot insert into domain_events, still leaves the event (SECURITY DEFINER)', async () => {
    // In a freshly migrated database 607 leaves the role without SELECT on the tables that the RLS chain of the itinerary reads;
    // stage lets it write allocations. The grant is local to this disposable database.
    await db.admin.query('GRANT SELECT ON patients, patient_contracted_services, patient_itinerary_slot TO patient_runtime');
    const client = await db.admin.connect();
    try {
      await client.query(`SET ROLE patient_runtime`);
      await client.query(`SELECT set_config('app.user_country', 'AR', false)`);
      await expect(client.query(`INSERT INTO domain_events (event) VALUES ('probe')`)).rejects.toMatchObject({ code: '42501' });
      expect(await emittedBy(async () => {
        // the allocation the role may write: the second slot's, left ACTIVE by the previous test
        const r = await client.query(`UPDATE patient_itinerary_assignment SET valid_to = '2027-06-30' WHERE slot_id = $1`, [slots[1]]);
        expect(r.rowCount).toBe(1);
      })).toBe(1);
    } finally {
      await client.query('RESET ROLE');
      client.release(true);
    }
  });

  it('patient_chat:join (631) reaches no group, not even the Master through the boot grant of the catalog sync', async () => {
    const master = 'a0000000-0000-0000-0000-000000000001';
    const groupsWith = async (cell: string): Promise<string[]> =>
      (await db.admin.query<{ group_id: string }>(
        `SELECT gp.group_id FROM iam.group_permissions gp JOIN iam.permissions p ON p.id = gp.permission_id
          WHERE p.resource || ':' || p.action = $1`,
        [cell],
      )).rows.map((r) => r.group_id);
    const active = await db.admin.query(
      `SELECT 1 FROM iam.permissions WHERE resource || ':' || action IN ('patient_chat:join', 'pedidos_ia:decidir') AND deprecated_at IS NULL`,
    );
    expect(active.rowCount).toBe(2); // both cells exist and are active, so their absence from the Master is the exception at work
    expect(await groupsWith('patient_chat:join')).toEqual([]);
    await db.admin.query(
      `INSERT INTO iam.permissions (resource, action, description, category, owner_service)
       VALUES ('qa631', 'read', 'probe', 'Pacientes', 'worker-functions')`,
    );
    const client = await db.owner.connect();
    try {
      await client.query(`SELECT set_config('app.system_context', 'e2e-631', false)`);
      await client.query('SELECT iam.grant_active_permissions_to_master()');
    } finally {
      client.release(true);
    }
    expect(await groupsWith('qa631:read')).toEqual([master]); // positive control: the grant did run
    expect(await groupsWith('patient_chat:join')).toEqual([]);
    expect(await groupsWith('pedidos_ia:decidir')).toEqual([]);
  });
});
