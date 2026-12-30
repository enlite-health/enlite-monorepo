/**
 * Spec 134, F12-06: the SQL reader and the event handler against a real database (migrations run by `enlite_app`), read with a login
 * of `app_system` under a declared system context, as the internal routes run. chat-service is a local fake that keeps the group.
 */
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { Pool } from 'pg';
import { withSystemDbContext } from '../../src/shared/database/requestDbSession';
import { DomainEventProcessor } from '../../src/shared/events/DomainEventProcessor';
import { operationDateOf } from '../../src/shared/locale/operationDate';
import { patientRefOf } from '../../src/modules/case/domain/patientRef';
import { buildChatGroupSync } from '../../src/modules/chat-group/infrastructure/buildChatGroupSync';
import { PgChatGroupReader } from '../../src/modules/chat-group/infrastructure/PgChatGroupReader';
import { createPlainOwnerDb, type PlainOwnerDb } from './helpers/plainOwnerDb';
import { dropLoginRoles, ensureLoginRole, urlFor } from './helpers/loginRoles';
import { openServerPool, SERVER_POOLS } from './helpers/serverPool';

const TENANT = '00000000-0000-0000-0000-000000000001';
const MASTER = 'a0000000-0000-0000-0000-000000000001';
const SYSTEM_LOGIN = 'e2e_chat_sync_system';
const RUNTIME_LOGIN = 'e2e_chat_sync_runtime';

describe('chat group sync — real database', () => {
  let db: PlainOwnerDb;
  let system: Pool;
  let reader: PgChatGroupReader;
  let server: Server;
  let chatUrl: string;
  let chatDown = false;
  let refused: string | null = null;
  const posts: string[] = [];
  const group = new Map<string, string>();
  let patientId: string;
  const persons: Record<string, string> = {};

  const one = async (sql: string, values: unknown[] = []): Promise<string> => (await db.admin.query<{ id: string }>(sql, values)).rows[0].id;
  const day = (offset: number): string => {
    const date = new Date(`${operationDateOf('AR', new Date())}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  /** A login identity in the person tree, so the uid resolves to a root. */
  const person = async (uid: string): Promise<void> => {
    persons[uid] = await one(`INSERT INTO iam.person DEFAULT VALUES RETURNING id`);
    await db.admin.query(`INSERT INTO iam.person_login (provider, uid, person_id) VALUES ('firebase', $1, $2)`, [uid, persons[uid]]);
  };
  const staff = async (uid: string, groupId: string): Promise<void> => {
    await db.admin.query(
      `INSERT INTO users (firebase_uid, email, display_name, role, status) VALUES ($1::varchar, $1::varchar || '@e2e.local', 'QA', 'recruiter', 'ACTIVE')`,
      [uid],
    );
    await db.admin.query(`INSERT INTO iam.user_groups (user_id, group_id, tenant_id, assigned_by) VALUES ($1, $2, $3, $1)`, [uid, groupId, TENANT]);
    await person(uid);
  };
  const staffGroup = async (name: string, country: string, joins: boolean): Promise<string> => {
    const id = await one(`INSERT INTO iam.permission_groups (tenant_id, name) VALUES ($1, $2) RETURNING id`, [TENANT, name]);
    await db.admin.query(`INSERT INTO iam.group_country_scopes (group_id, country, granted_by) VALUES ($1, $2, 'qa134')`, [id, country]);
    if (joins) {
      await db.admin.query(
        `INSERT INTO iam.group_permissions (group_id, permission_id)
         SELECT $1, id FROM iam.permissions WHERE resource = 'patient_chat' AND action = 'join'`,
        [id],
      );
    }
    return id;
  };

  beforeAll(async () => {
    db = await createPlainOwnerDb('e2e_chat_group_sync');
    await ensureLoginRole(db.admin, SYSTEM_LOGIN, 'e2e-synthetic', 'app_system');
    const url = new URL(process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e');
    url.pathname = '/e2e_chat_group_sync';
    system = new Pool({ connectionString: urlFor(url.toString(), SYSTEM_LOGIN, 'e2e-synthetic'), max: 4, options: '-c app.system_context=job:e2e-134' });
    reader = new PgChatGroupReader(system);

    patientId = await one(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status) VALUES ('QA134', 'QA', 'Patient QA', 'AR', 'ACTIVE') RETURNING id`,
    );
    const service = (active: boolean) => one(
      `INSERT INTO patient_contracted_services (patient_id, service_code, country, providers_needed, active, ended_at, created_by, updated_by)
       VALUES ($1, 'CAREGIVER', 'AR', 2, $2::boolean, CASE WHEN $2::boolean THEN NULL ELSE now() END, 'qa134', 'qa134') RETURNING id`,
      [patientId, active],
    );
    const activeService = await service(true);
    const inactiveService = await service(false);
    const jobOf = (serviceId: string) => one(
      `INSERT INTO job_postings (title, contracted_service_id, patient_id, country) VALUES ('QA134', $1, $2, 'AR') RETURNING id`,
      [serviceId, patientId],
    );
    const jobs: Record<string, string> = { [activeService]: await jobOf(activeService), [inactiveService]: await jobOf(inactiveService) };
    const allocate = async (uid: string, serviceId: string, weekday: number, validTo: string | null, login = true): Promise<void> => {
      const slot = await one(
        `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
         VALUES ($1, $2, '08:00', 240, '[2026-01-01,)'::daterange, 'qa134', 'qa134') RETURNING id`,
        [serviceId, weekday],
      );
      const worker = await one(`INSERT INTO workers (auth_uid, email, country) VALUES ($1::varchar, $1::varchar || '@e2e.local', 'AR') RETURNING id`, [uid]);
      const application = await one(
        `INSERT INTO worker_job_applications (worker_id, job_posting_id, application_funnel_stage, source) VALUES ($1, $2, 'INVITED', 'import') RETURNING id`,
        [worker, jobs[serviceId]],
      );
      await db.owner.query(
        `INSERT INTO patient_itinerary_assignment (slot_id, worker_id, application_id, valid_from, valid_to, status, created_by, updated_by)
         VALUES ($1, $2, $3, '2026-01-05', $4, 'ACTIVE', 'qa134', 'qa134')`,
        [slot, worker, application, validTo],
      );
      if (login) await person(uid);
    };
    await allocate('qa134-today', activeService, 1, day(0));
    await allocate('qa134-yesterday', activeService, 2, day(-1));
    await allocate('qa134-nologin', activeService, 3, null, false);
    await allocate('qa134-inactive-service', inactiveService, 4, null);

    await staff('qa134-holder', await staffGroup('QA134 chat AR', 'AR', true));
    await staff('qa134-holder-br', await staffGroup('QA134 chat BR', 'BR', true));
    await staff('qa134-master', MASTER);
    await db.admin.query(`INSERT INTO iam.group_country_scopes (group_id, country, granted_by) VALUES ($1, 'AR', 'qa134') ON CONFLICT DO NOTHING`, [MASTER]);

    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const send = (status: number, payload: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
        if (chatDown) return send(503, {});
        const ref = req.url!.split('/participants/')[1];
        if (req.method === 'POST') {
          posts.push(req.url!);
          return send(201, { conversationId: 'c1' });
        }
        if (req.method === 'PUT' && ref === refused) return send(409, { code: 'PERSON_SUSPENDED' });
        if (req.method === 'GET') return send(200, [...group].map(([participantRef, role]) => ({ participantRef, role })));
        if (req.method === 'PUT') group.set(ref, JSON.parse(body).role);
        else group.delete(ref);
        return send(200, {});
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    chatUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 600_000);

  afterAll(async () => {
    server?.closeAllConnections();
    server?.close();
    await system?.end();
    if (db) await dropLoginRoles(db.admin, [SYSTEM_LOGIN, RUNTIME_LOGIN]).catch(() => undefined);
    await db?.drop();
  });

  const sync = () => buildChatGroupSync(system, { env: { CHAT_SERVICE_URL: chatUrl }, idToken: async () => ({}) });
  const processor = () => {
    const p = new DomainEventProcessor(system);
    p.registerHandler('patient_chat.sync_requested', sync().handler);
    return p;
  };
  const newEvent = () => one(
    `INSERT INTO domain_events (event, payload) VALUES ('patient_chat.sync_requested', jsonb_build_object('patientId', $1::text)) RETURNING id`,
    [patientId],
  );

  it('reads the patient, the status history and only the allocations of active contracted services', async () => {
    expect(await reader.findPatient(patientId)).toEqual({ status: 'ACTIVE', country: 'AR' });
    await db.admin.query(`UPDATE patients SET status = 'SUSPENDED' WHERE id = $1`, [patientId]);
    expect(await reader.readStatusHistory(patientId)).toEqual(expect.arrayContaining(['ACTIVE', 'SUSPENDED']));
    const uids = (await reader.readAllocations(patientId)).map((a) => a.uid).sort();
    expect(uids).toEqual(['qa134-nologin', 'qa134-today', 'qa134-yesterday']);
    expect(await reader.listSyncCandidates('AR')).toEqual([patientId]);
    expect(await reader.listSyncCandidates('BR')).toEqual([]);
  });

  it('the team is who holds the cell for the country: not a Master member without it', async () => {
    const master = await db.admin.query(`SELECT iam.is_master_member('qa134-master') AS m`);
    expect(master.rows[0].m).toBe(true); // the probe is a real Master member, with AR
    expect(await reader.readStaffUids('AR')).toEqual(['qa134-holder']);
  });

  it('a person without login has a null root', async () => {
    expect(await reader.findPersonId('qa134-nologin')).toBeNull();
    expect(await reader.findPersonId('qa134-today')).toBe(persons['qa134-today']);
  });

  it('with chat-service down the event fails and the allocation write stays', async () => {
    chatDown = true;
    const id = await newEvent();
    expect(await processor().processEvent(id)).toMatchObject({ status: 'failed' });
    const { rows } = await db.admin.query(`SELECT status, error FROM domain_events WHERE id = $1`, [id]);
    expect(rows[0]).toEqual({ status: 'failed', error: 'chat-service POST conversations: http_503' });
    const written = await db.owner.query(`UPDATE patient_itinerary_assignment SET valid_to = valid_to WHERE created_by = 'qa134'`);
    expect(written.rowCount).toBe(4);
    expect(await sync().syncCountry('AR')).toBe(1); // counted, not thrown
    chatDown = false;
  });

  it('the event puts in the group today’s provider and the holder of the cell, and nobody else', async () => {
    expect(await processor().processEvent(await newEvent())).toMatchObject({ status: 'processed' });
    expect(Object.fromEntries(group)).toEqual({ [persons['qa134-today']]: 'member', [persons['qa134-holder']]: 'staff' });
    expect(patientRefOf(patientId)).not.toBe(patientId);
  });

  it('a refused participant does not stop the others, and the event fails so the daily run retries', async () => {
    group.clear();
    refused = persons['qa134-today'];
    const id = await newEvent();
    expect(await processor().processEvent(id)).toMatchObject({ status: 'failed' });
    expect(Object.fromEntries(group)).toEqual({ [persons['qa134-holder']]: 'staff' });
    const { rows } = await db.admin.query(`SELECT error FROM domain_events WHERE id = $1`, [id]);
    expect(rows[0].error).toBe('chat group sync: 1 participant order(s) refused (chat-service PUT participant: http_409 PERSON_SUSPENDED)');
    expect(await sync().syncCountry('AR')).toBe(1);
    refused = null;
  });

  it('the daily run takes a patient with a failed event of the last 7 days, whatever the status', async () => {
    const gone = await one(
      `INSERT INTO patients (clickup_task_id, first_name, last_name, country, status) VALUES ('QA134-D', 'QA', 'Discharged QA', 'AR', 'ACTIVE') RETURNING id`,
    );
    await db.admin.query(`UPDATE patients SET status = 'DISCHARGED' WHERE id = $1`, [gone]);
    const dailyCloses = async (): Promise<number> => {
      posts.length = 0;
      expect(await sync().syncCountry('AR')).toBe(0);
      return posts.filter((url) => url.endsWith('/close')).length;
    };
    const event = await one(
      `INSERT INTO domain_events (event, payload, status, processed_at)
       VALUES ('patient_chat.sync_requested', jsonb_build_object('patientId', $1::text), 'failed', now() - interval '8 days') RETURNING id`,
      [gone],
    );
    expect(await dailyCloses()).toBe(0); // too old
    await db.admin.query(`UPDATE domain_events SET processed_at = now(), status = 'processed' WHERE id = $1`, [event]);
    expect(await dailyCloses()).toBe(0); // not failed
    await db.admin.query(`UPDATE domain_events SET status = 'failed' WHERE id = $1`, [event]);
    expect(await dailyCloses()).toBe(1);
    expect(await reader.listSyncCandidates('AR')).toEqual(expect.arrayContaining([patientId, gone]));
    expect(await reader.listSyncCandidates('BR')).toEqual([]);
  });

  it('the daily run takes a discharged patient who had an allocation, with no failed event', async () => {
    await db.admin.query(`UPDATE patients SET status = 'DISCHARGED' WHERE id = $1`, [patientId]);
    await db.admin.query(`DELETE FROM domain_events WHERE payload->>'patientId' = $1`, [patientId]);
    expect(await reader.listSyncCandidates('AR')).toContain(patientId);
    await db.admin.query(`UPDATE patients SET status = 'ACTIVE' WHERE id = $1`, [patientId]);
  });

  it('the daily run takes a patient discharged 3 days ago, and drops one discharged 30 days ago', async () => {
    const { rows: before } = await db.owner.query<{ id: string; valid_to: string | null }>(
      `SELECT id, valid_to::text FROM patient_itinerary_assignment WHERE created_by = 'qa134'`,
    );
    await db.admin.query(`UPDATE patients SET status = 'DISCHARGED' WHERE id = $1`, [patientId]);
    await db.admin.query(`DELETE FROM domain_events WHERE payload->>'patientId' = $1`, [patientId]);
    const dischargedDaysAgo = async (days: number): Promise<string[]> => {
      await db.owner.query(`UPDATE patient_itinerary_assignment SET valid_to = $1 WHERE created_by = 'qa134'`, [day(-days)]);
      await db.admin.query(
        `UPDATE patient_status_history SET created_at = now() - make_interval(days => $2) WHERE patient_id = $1 AND new_value = 'DISCHARGED'`,
        [patientId, days],
      );
      return reader.listSyncCandidates('AR');
    };

    expect(await dischargedDaysAgo(3)).toContain(patientId);
    expect(await dischargedDaysAgo(30)).not.toContain(patientId);

    for (const { id, valid_to } of before) await db.owner.query(`UPDATE patient_itinerary_assignment SET valid_to = $2 WHERE id = $1`, [id, valid_to]);
    await db.admin.query(`UPDATE patients SET status = 'ACTIVE' WHERE id = $1`, [patientId]);
  });

  /** The raw `system` pool above declares the context on the connection itself and cannot see a lost one; the pool of the server can. */
  describe.each(SERVER_POOLS)('as the server processes the event — $name', (config) => {
    let server_db: Awaited<ReturnType<typeof openServerPool>>;

    beforeAll(async () => {
      server_db = await openServerPool(config, { admin: db.admin, database: 'e2e_chat_group_sync', runtimeLogin: RUNTIME_LOGIN, systemLogin: SYSTEM_LOGIN });
    });

    afterAll(() => server_db?.close());

    const deliver = (p: DomainEventProcessor, id: string) => withSystemDbContext('job:internal', () => p.processEvent(id));

    if (config.rls) {
      it('the runtime login is subject to row security: the same read without context is refused', async () => {
        await expect(server_db.pool.query('SELECT status FROM patients WHERE id = $1', [patientId])).rejects.toThrow(
          'rls_session_without_identity',
        );
      });

      // Not a claim on the row: the second delivery waits for the only system connection and then reads `processed`.
      it('two deliveries of one event at the same time run the handler once, in this process', async () => {
        const id = await one(`INSERT INTO domain_events (event) VALUES ('qa134.concurrent') RETURNING id`);
        const p = new DomainEventProcessor(server_db.pool);
        let runs = 0;
        p.registerHandler('qa134.concurrent', async () => {
          runs++;
          await new Promise((resolve) => setTimeout(resolve, 300));
        });

        const results = await Promise.all([deliver(p, id), deliver(p, id)]);

        expect(results.map((r) => r.status).sort()).toEqual(['processed', 'skipped']);
        expect(runs).toBe(1);
      });
    }

    it('the event is processed from an internal route, through the processor', async () => {
      group.clear();
      const id = await newEvent();
      const processorOfServer = new DomainEventProcessor(server_db.pool);
      processorOfServer.registerHandler(
        'patient_chat.sync_requested',
        buildChatGroupSync(server_db.pool, { env: { CHAT_SERVICE_URL: chatUrl }, idToken: async () => ({}) }).handler,
      );

      const result = await deliver(processorOfServer, id);

      const { rows } = await db.admin.query(`SELECT error FROM domain_events WHERE id = $1`, [id]);
      expect({ status: result.status, error: rows[0].error }).toEqual({ status: 'processed', error: null });
      expect(Object.fromEntries(group)).toEqual({ [persons['qa134-today']]: 'member', [persons['qa134-holder']]: 'staff' });
    });
  });
});
