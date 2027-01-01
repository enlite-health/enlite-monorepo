import axios, { AxiosError } from 'axios';
import { Pool } from 'pg';

const API_URL = process.env.API_URL || 'http://localhost:8080';
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://enlite_admin:enlite_password@localhost:5432/enlite_e2e';
const INTERNAL_SECRET = process.env.INTERNAL_TOKEN_SECRET || 'test-secret-for-e2e-only';

const internalApi = axios.create({
  baseURL: `${API_URL}/api/internal`,
  headers: { 'X-Internal-Secret': INTERNAL_SECRET },
});

describe('Internal Endpoints (Pub/Sub + Cloud Tasks)', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
  });

  afterAll(async () => {
    await pool.end();
  });

  // ─── Auth ────────────────────────────────────────────────────────────

  it('returns 403 without auth', async () => {
    try {
      await axios.post(`${API_URL}/api/internal/events/process`, {});
      fail('Expected 403');
    } catch (err) {
      const e = err as AxiosError;
      expect(e.response?.status).toBe(403);
    }
  });

  it('allows request with valid X-Internal-Secret', async () => {
    // Sends empty Pub/Sub body — should return 400 (missing eventId), not 403
    const res = await internalApi.post('/events/process', {}).catch(e => e.response);
    expect(res.status).toBe(400);
    expect(res.data.error).toContain('Missing eventId');
  });

  // ─── Vertex AI smoke probe (post-deploy gate) ───────────────────────
  // Auth gate só (determinístico). O sucesso/falha do pingVertex é coberto no
  // unit test vertex-health.test.ts — não exercitamos a chamada real aqui pra
  // não depender de ADC/metadata server no container de CI.

  it('vertex-health returns 403 without auth', async () => {
    try {
      await axios.get(`${API_URL}/api/internal/vertex-health`);
      fail('Expected 403');
    } catch (err) {
      const e = err as AxiosError;
      expect(e.response?.status).toBe(403);
    }
  });

  // ─── Domain Events ──────────────────────────────────────────────────

  it('processes a domain event end-to-end', async () => {
    // Insert a test domain event
    const { rows } = await pool.query(
      `INSERT INTO domain_events (event, payload, status)
       VALUES ('test.event', $1, 'pending')
       RETURNING id`,
      [JSON.stringify({ testKey: 'testValue' })],
    );
    const eventId = rows[0].id;

    // Simulate Pub/Sub push message format
    const pubsubBody = {
      message: {
        data: Buffer.from(JSON.stringify({ eventId })).toString('base64'),
        messageId: 'test-msg-1',
      },
      subscription: 'projects/test/subscriptions/test',
    };

    const res = await internalApi.post('/events/process', pubsubBody);
    expect(res.status).toBe(200);
    // No handler registered for 'test.event' → status should be 'failed'
    expect(res.data.status).toBe('failed');

    // Verify the event was marked in DB
    const { rows: updated } = await pool.query(
      `SELECT status, error FROM domain_events WHERE id = $1`,
      [eventId],
    );
    expect(updated[0].status).toBe('failed');
    expect(updated[0].error).toContain('No handler');

    // Cleanup
    await pool.query('DELETE FROM domain_events WHERE id = $1', [eventId]);
  });

  // ─── Sweep & Bulk Dispatch ──────────────────────────────────────────
  // Os endpoints /outbox/sweep, /events/sweep e /bulk-dispatch/process
  // permanecem no código para uso manual em incidentes, mas não têm
  // trigger automático (Cloud Scheduler foi eliminado).
  //
  // Futuramente bulk-dispatch será reativado com Cloud Tasks (~1x/semana).

  // ─── Sweep Safe (allowlist safety net: mirror + registration_completed) ──

  describe('POST /events/sweep-chat', () => {
    const ids: Record<string, string> = {};
    // Ten years old: first in line whatever backlog of chat events the database already has.
    const OLD = '3650 days';

    const seed = async (key: string, event: string, status: string, age: string, error: string | null = null): Promise<void> => {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO domain_events (event, payload, status, error, created_at, processed_at)
         VALUES ($1, jsonb_build_object('patientId', gen_random_uuid(), 'workerId', gen_random_uuid()), $2::text, $3,
                 NOW() - $4::interval, CASE WHEN $2::text = 'failed' THEN NOW() - $4::interval END)
         RETURNING id`,
        [event, status, error, age],
      );
      ids[key] = rows[0].id;
    };
    const rowOf = async (key: string): Promise<{ status: string; error: string | null }> =>
      (await pool.query<{ status: string; error: string | null }>(`SELECT status, error FROM domain_events WHERE id = $1`, [ids[key]])).rows[0];

    afterAll(async () => {
      await pool.query(`DELETE FROM domain_events WHERE id = ANY($1::uuid[])`, [Object.values(ids)]);
    });

    it('returns 403 without auth', async () => {
      await expect(axios.post(`${API_URL}/api/internal/events/sweep-chat`, {})).rejects.toMatchObject({ response: { status: 403 } });
    });

    it('delivers only the chat events, retries a recent failed revocation and gives up once past 24h', async () => {
      await seed('invite', 'vacancy.created', 'pending', OLD);
      await seed('mirror', 'worker.mirror_requested', 'pending', OLD);
      await seed('group', 'patient_chat.sync_requested', 'pending', OLD);
      await seed('groupFresh', 'patient_chat.sync_requested', 'pending', '0 seconds');
      await seed('groupFailed', 'patient_chat.sync_requested', 'failed', '2 hours', 'seed');
      await seed('revokeRecent', 'chat_access.revoke_requested', 'failed', '2 hours', 'seed');
      await seed('revokeExpired', 'chat_access.revoke_requested', 'failed', '25 hours', 'seed');

      const first = await internalApi.post('/events/sweep-chat', {});

      expect(first.status).toBe(200);
      expect(Object.keys(first.data.byEvent)).toEqual(['patient_chat.sync_requested', 'chat_access.revoke_requested']);
      expect((await rowOf('group')).status).toBe('processed');
      expect((await rowOf('invite')).status).toBe('pending');
      expect((await rowOf('mirror')).status).toBe('pending');
      expect((await rowOf('groupFresh')).status).toBe('pending'); // younger than a minute
      expect(await rowOf('groupFailed')).toEqual({ status: 'failed', error: 'seed' }); // only the revocation retries
      // Tried again: whatever came of it, the row is no longer as seeded.
      expect(await rowOf('revokeRecent')).not.toEqual({ status: 'failed', error: 'seed' });
      expect(await rowOf('revokeExpired')).toEqual({ status: 'failed', error: 'retry window expired: seed' });
      expect(first.data.expired).toBeGreaterThanOrEqual(1);

      const second = await internalApi.post('/events/sweep-chat', {});

      expect(second.data.expired).toBe(0); // one error log per event, not one per run
    });
  });

  describe('POST /events/sweep-safe', () => {
    it('returns 403 without auth', async () => {
      try {
        await axios.post(`${API_URL}/api/internal/events/sweep-safe`, {});
        fail('Expected 403');
      } catch (err) {
        const e = err as AxiosError;
        expect(e.response?.status).toBe(403);
      }
    });

    it('returns 200 with {deleted, processed, total} scoped to worker.mirror_requested only (legacy shape check)', async () => {
      const otherEventName = `test.sweep-safe.other.${Date.now()}`;
      const { rows } = await pool.query(
        `INSERT INTO domain_events (event, payload, status, created_at)
         VALUES ($1, '{}'::jsonb, 'pending', NOW() - INTERVAL '10 minutes')
         RETURNING id`,
        [otherEventName],
      );
      const otherEventId = rows[0].id;

      try {
        const res = await internalApi.post('/events/sweep-safe', {});

        expect(res.status).toBe(200);
        expect(typeof res.data.deleted).toBe('number');
        expect(typeof res.data.processed).toBe('number');
        expect(typeof res.data.total).toBe('number');

        // A pending event of a type OUTSIDE the allowlist must stay untouched.
        const { rows: untouched } = await pool.query(
          `SELECT status FROM domain_events WHERE id = $1`,
          [otherEventId],
        );
        expect(untouched[0].status).toBe('pending');
      } finally {
        await pool.query('DELETE FROM domain_events WHERE id = $1', [otherEventId]);
      }
    });

    it('processes ALL allowlist events (mirror + registration_completed + vacancy.created) and leaves non-allowlist events untouched', async () => {
      const suffix = Date.now();
      const workerId = '00000000-0000-0000-0000-000000000099';

      const insertPending = async (event: string) => {
        const { rows } = await pool.query(
          `INSERT INTO domain_events (event, payload, status, created_at)
           VALUES ($1, $2, 'pending', NOW() - INTERVAL '10 minutes')
           RETURNING id`,
          [event, JSON.stringify({ workerId })],
        );
        return rows[0].id as string;
      };

      const mirrorEventId = await insertPending('worker.mirror_requested');
      const registrationEventId = await insertPending('worker.registration_completed');
      // Name that RESEMBLES an allowlist entry but isn't one — proves the
      // allowlist matches exactly (no prefix luck) and skips everything else.
      const vacancyEventId = await insertPending(`vacancy.created.e2e-guard.${suffix}`);

      // Real vacancy.created IS in the allowlist (go-live do auto-invite).
      // jobPostingId aleatório inexistente: o handler loga "not found" e
      // retorna limpo → 'processed', sem matchmaking nem outbox (zero side
      // effects neste sandbox).
      const { rows: realVacancyRows } = await pool.query(
        `INSERT INTO domain_events (event, payload, status, created_at)
         VALUES ('vacancy.created', $1::jsonb, 'pending', NOW() - INTERVAL '10 minutes')
         RETURNING id`,
        [JSON.stringify({ jobPostingId: '00000000-0000-4000-8000-0000000000e2' })],
      );
      const realVacancyEventId = realVacancyRows[0].id as string;

      try {
        const res = await internalApi.post('/events/sweep-safe', {});

        expect(res.status).toBe(200);
        expect(res.data.byEvent['worker.mirror_requested']).toBeDefined();
        expect(res.data.byEvent['worker.registration_completed']).toBeDefined();
        // Both allowlist entries must have been SELECTED for sweeping (in-scope).
        expect(res.data.byEvent['worker.mirror_requested'].total).toBeGreaterThanOrEqual(1);
        expect(res.data.byEvent['worker.registration_completed'].total).toBeGreaterThanOrEqual(1);
        // registration_completed has no external dependency — proves real success.
        expect(res.data.byEvent['worker.registration_completed'].processed).toBeGreaterThanOrEqual(1);
        // vacancy.created agora está no allowlist e o evento com posting
        // inexistente processa limpo (skip interno do handler).
        expect(res.data.byEvent['vacancy.created'].total).toBeGreaterThanOrEqual(1);
        expect(res.data.byEvent['vacancy.created'].processed).toBeGreaterThanOrEqual(1);

        const { rows: statuses } = await pool.query(
          `SELECT id, status FROM domain_events WHERE id = ANY($1::uuid[])`,
          [[mirrorEventId, registrationEventId, vacancyEventId, realVacancyEventId]],
        );
        const byId = new Map(statuses.map((r: { id: string; status: string }) => [r.id, r.status]));

        // Mirror event was ATTEMPTED (no longer pending) — outcome (processed/failed)
        // depends on AnaCare/ADC reachability in this sandbox, which is out of scope
        // for the sweep-safe logic itself (already proven in isolation with a real
        // DB + fake handler in domain-event-mirror-sweep.integration.test.ts).
        expect(byId.get(mirrorEventId)).not.toBe('pending');
        expect(byId.get(registrationEventId)).toBe('processed');
        // Outside the allowlist — untouched regardless of naming resemblance.
        expect(byId.get(vacancyEventId)).toBe('pending');
        // In the allowlist — swept and processed (posting inexistente = skip limpo).
        expect(byId.get(realVacancyEventId)).toBe('processed');
      } finally {
        await pool.query('DELETE FROM domain_events WHERE id = ANY($1::uuid[])', [
          [mirrorEventId, registrationEventId, vacancyEventId, realVacancyEventId],
        ]);
      }
    });

    it('returns 400 for an invalid query param', async () => {
      const res = await internalApi
        .post('/events/sweep-safe', {}, { params: { olderThanMinutes: 'not-a-number' } })
        .catch(e => e.response);
      expect(res.status).toBe(400);
    });
  });

  // ─── Events Health (backlog diagnostic) ─────────────────────────────

  describe('GET /events/health', () => {
    it('returns 403 without auth', async () => {
      try {
        await axios.get(`${API_URL}/api/internal/events/health`);
        fail('Expected 403');
      } catch (err) {
        const e = err as AxiosError;
        expect(e.response?.status).toBe(403);
      }
    });

    it('reports a stuck event group and returns 200 with summary/stuckCount', async () => {
      const eventName = `test.events-health.stuck.${Date.now()}`;
      const { rows } = await pool.query(
        `INSERT INTO domain_events (event, payload, status, created_at)
         VALUES ($1, '{}'::jsonb, 'pending', NOW() - INTERVAL '30 minutes')
         RETURNING id`,
        [eventName],
      );
      const eventId = rows[0].id;

      try {
        const res = await internalApi.get('/events/health', {
          params: { recentWindowHours: 6, stuckThresholdMinutes: 15 },
        });

        expect(res.status).toBe(200);
        expect(res.data.stuckCount).toBeGreaterThanOrEqual(1);

        const row = res.data.summary.find((r: { event: string }) => r.event === eventName);
        expect(row).toBeDefined();
        expect(row.stuck).toBe(true);
        expect(row.pendingRecent).toBe(1);
        expect(row.oldestRecentAgeMinutes).toBeGreaterThanOrEqual(29);
      } finally {
        await pool.query('DELETE FROM domain_events WHERE id = $1', [eventId]);
      }
    });

    it('returns 400 for an invalid query param', async () => {
      const res = await internalApi
        .get('/events/health', { params: { recentWindowHours: 'not-a-number' } })
        .catch(e => e.response);
      expect(res.status).toBe(400);
    });
  });
});
