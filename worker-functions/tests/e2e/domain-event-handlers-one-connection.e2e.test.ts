/**
 * Spec 134: an event handler that reads through the pool and then opens a transaction must stay on the connection its declared context
 * already holds. Stage has ONE system connection, so asking for a second one waits for itself until the timeout.
 * Nothing leaves the process: Cloud Tasks and Pub/Sub are in-memory doubles, and the outbox row has no consumer here.
 */
import type { Pool } from 'pg';
import { DatabaseConnection } from '../../src/shared/database/DatabaseConnection';
import { withSystemDbContext } from '../../src/shared/database/requestDbSession';
import { DomainEventProcessor } from '../../src/shared/events/DomainEventProcessor';
import type { PubSubClient } from '../../src/shared/events/PubSubClient';
import { createReguaApplicationHandler } from '../../src/shared/events/handlers/ReguaApplicationHandler';
import { createStageMessageHandler } from '../../src/shared/events/handlers/StageMessageHandler';
import { TokenService } from '../../src/modules/notification/infrastructure/TokenService';
import { HandleReguaEventUseCase } from '../../src/modules/regua/application/HandleReguaEventUseCase';
import { OpenReguaUseCase } from '../../src/modules/regua/application/OpenReguaUseCase';
import { PgReguaFactsReader } from '../../src/modules/regua/infrastructure/PgReguaFactsReader';
import { PgReguaRepository } from '../../src/modules/regua/infrastructure/PgReguaRepository';
import { createPlainOwnerDb, type PlainOwnerDb } from './helpers/plainOwnerDb';
import { dropLoginRoles, ensureLoginRole, urlFor } from './helpers/loginRoles';

const DB_NAME = 'e2e_event_one_connection';
const SYSTEM_LOGIN = 'e2e_event_one_system';
const RUNTIME_LOGIN = 'e2e_event_one_runtime';
const TEMPLATE = 'qa134_stage_notice';

describe('event handlers under the pool of the server — real database', () => {
  const saved = { ...process.env };
  let db: PlainOwnerDb;

  const one = async (sql: string, values: unknown[] = []): Promise<string> => (await db.admin.query<{ id: string }>(sql, values)).rows[0].id;

  beforeAll(async () => {
    db = await createPlainOwnerDb(DB_NAME);
    await ensureLoginRole(db.admin, SYSTEM_LOGIN, 'e2e-synthetic', 'app_system');
    await ensureLoginRole(db.admin, RUNTIME_LOGIN, 'e2e-synthetic', 'app_runtime');
    await db.admin.query(
      `INSERT INTO message_templates (slug, name, body, category, is_active)
       VALUES ($1, 'QA134', 'Hola {{worker_name}}, novedades del caso {{case_number}}.', 'UTILITY', true)`,
      [TEMPLATE],
    );
    await db.admin.query(`UPDATE funnel_stage_messages SET template_slug = $1, enabled = true WHERE country = 'AR' AND stage = 'COMPLETED'`, [TEMPLATE]);
  }, 600_000);

  afterAll(async () => {
    if (db) await dropLoginRoles(db.admin, [SYSTEM_LOGIN, RUNTIME_LOGIN]).catch(() => undefined);
    await db?.drop();
  });

  describe.each([
    { name: 'stage: country RLS on, one system connection', tag: 'stage', rls: 'true', login: RUNTIME_LOGIN, poolMax: '3', systemPoolMax: '1' },
    { name: 'production: country RLS off, connects as the owner', tag: 'prod', rls: 'false', login: 'enlite_app', poolMax: '5', systemPoolMax: '2' },
  ])('$name', ({ tag, rls, login, poolMax, systemPoolMax }) => {
    let connection: DatabaseConnection;
    let pool: Pool;
    let workerId: string;
    let vacancyId: string;

    beforeAll(async () => {
      const url = new URL(saved.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e');
      url.pathname = `/${DB_NAME}`;
      Object.assign(process.env, {
        DATABASE_URL: urlFor(url.toString(), login, 'e2e-synthetic'),
        DATABASE_SYSTEM_URL: urlFor(url.toString(), SYSTEM_LOGIN, 'e2e-synthetic'),
        COUNTRY_RLS_ENABLED: rls,
        DB_POOL_MAX: poolMax,
        DB_SYSTEM_POOL_MAX: systemPoolMax,
      });
      connection = DatabaseConnection.getInstance();
      pool = connection.getPool();
      workerId = await one(
        `INSERT INTO workers (auth_uid, email, status, country) VALUES ($1::varchar, $1::varchar || '@e2e.local', 'REGISTERED', 'AR') RETURNING id`,
        [`qa134-one-${tag}`],
      );
      vacancyId = await one(`INSERT INTO job_postings (title, status, country) VALUES ('QA134', 'SEARCHING', 'AR') RETURNING id`);
    });

    afterAll(async () => {
      await connection?.close();
      (DatabaseConnection as unknown as { instance?: DatabaseConnection }).instance = undefined; // the next environment builds its own
      process.env = { ...saved };
    });

    /** As the internal route does: declared system context, then the processor. */
    const deliver = async (event: string, payload: object, handler: Parameters<DomainEventProcessor['registerHandler']>[1]) => {
      const id = await one(`INSERT INTO domain_events (event, payload) VALUES ($1, $2) RETURNING id`, [event, payload]);
      const processor = new DomainEventProcessor(pool);
      processor.registerHandler(event, handler);
      const { status } = await withSystemDbContext('job:internal', () => processor.processEvent(id));
      const { rows } = await db.admin.query<{ error: string | null }>(`SELECT error FROM domain_events WHERE id = $1`, [id]);
      return { status, error: rows[0].error };
    };

    it('application.created opens the sequence and stores its steps', async () => {
      const tasks: string[] = [];
      const deps = {
        repo: new PgReguaRepository(pool),
        scheduler: { schedule: async (stepId: string) => { tasks.push(stepId); }, cancel: async () => undefined },
        clock: { now: () => new Date() },
        facts: new PgReguaFactsReader(pool),
      };
      const handler = createReguaApplicationHandler({
        open: new OpenReguaUseCase(deps), handle: new HandleReguaEventUseCase(deps), registrationComplete: async () => false,
      });

      const result = await deliver('application.created', { applicationId: vacancyId, workerId, vacancyId, source: 'portal' }, handler);

      expect(result).toEqual({ status: 'processed', error: null });
      const { rows } = await db.admin.query<{ id: string }>(
        `SELECT s.id FROM regua_steps s JOIN regua_instances i ON i.id = s.instance_id
          WHERE i.worker_id = $1 AND i.regua = 'R02_PENDING_PROFILE' AND s.status = 'SCHEDULED'`,
        [workerId],
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(tasks.sort()).toEqual(rows.map((r) => r.id).sort());
    });

    it('a funnel stage message is queued in the outbox with its log', async () => {
      const published: Array<{ topic: string; data: unknown }> = [];
      const pubsub = { publish: async (topic: string, data: unknown) => { published.push({ topic, data }); } } as unknown as PubSubClient;
      const handler = createStageMessageHandler(pool, pubsub, new TokenService(pool), 'COMPLETED');

      const result = await deliver('funnel_stage.completed', { workerId, jobPostingId: vacancyId, source: 'kanban' }, handler);

      expect(result).toEqual({ status: 'processed', error: null });
      const { rows } = await db.admin.query(
        `SELECT l.status, o.id, o.status AS outbox_status FROM funnel_stage_message_log l JOIN messaging_outbox o ON o.id = l.outbox_id WHERE l.worker_id = $1`,
        [workerId],
      );
      expect(rows).toEqual([{ status: 'queued', id: expect.any(String), outbox_status: 'pending' }]);
      expect(published).toEqual([{ topic: 'outbox-enqueued', data: { outboxId: rows[0].id } }]);
    });
  });
});
