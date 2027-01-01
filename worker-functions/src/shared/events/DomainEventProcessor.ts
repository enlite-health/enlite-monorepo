import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import { loggingAls } from '@shared/logging';

/**
 * Metadados que o processador entrega ao handler JUNTO com o payload.
 * O `eventId` vem da LINHA de `domain_events` (nunca do payload): o emissor
 * não conhece o id antes do INSERT, e um handler que lesse `payload.eventId`
 * gravaria NULL em produção enquanto a fixture do unit o confirmava (D187).
 */
export interface DomainEventMeta {
  /** `domain_events.id` da linha sendo processada. */
  eventId: string;
}

export type DomainEventHandler = (payload: Record<string, unknown>, meta: DomainEventMeta) => Promise<void>;

/**
 * Processes domain events from the `domain_events` table.
 * Called by Pub/Sub push (immediate) or safety-net sweep (fallback).
 *
 * Idempotent: ignores already-processed events.
 */
export class DomainEventProcessor {
  private handlers = new Map<string, DomainEventHandler>();

  constructor(private readonly pool: Pool) {}

  registerHandler(eventName: string, handler: DomainEventHandler): void {
    this.handlers.set(eventName, handler);
  }

  /**
   * Process a single domain event by ID.
   * Called from Pub/Sub push → POST /api/internal/events/process
   */
  async processEvent(eventId: string): Promise<{ status: 'processed' | 'skipped' | 'failed'; event?: string }> {
    // Fetch event — skip if already processed
    const { rows } = await this.pool.query(
      `SELECT id, event, payload, status, trace_id FROM domain_events WHERE id = $1`,
      [eventId],
    );

    if (rows.length === 0) {
      console.warn(`[DomainEventProcessor] Event ${eventId} not found`);
      return { status: 'skipped' };
    }

    const row = rows[0] as {
      id: string;
      event: string;
      payload: Record<string, unknown>;
      status: string;
      trace_id: string | null;
    };
    if (row.status === 'processed') {
      console.log(`[DomainEventProcessor] Event ${eventId} already processed, skipping`);
      return { status: 'skipped', event: row.event };
    }

    const handler = this.handlers.get(row.event);
    if (!handler) {
      console.warn(`[DomainEventProcessor] No handler for event "${row.event}"`);
      await this.pool.query(
        `UPDATE domain_events SET status = 'failed', error = $2, processed_at = NOW() WHERE id = $1`,
        [eventId, `No handler registered for event "${row.event}"`],
      );
      return { status: 'failed', event: row.event };
    }

    // Execute handler inside ALS context so logs carry the trace ID. The caller's store goes along: it holds the database
    // identity (`dbSession`), and without it every query of the handler is refused under country RLS.
    try {
      await loggingAls.run(
        { ...loggingAls.getStore(), traceId: row.trace_id ?? uuidv4() },
        () => handler(row.payload, { eventId: row.id }),
      );
      await this.pool.query(
        `UPDATE domain_events SET status = 'processed', processed_at = NOW() WHERE id = $1`,
        [eventId],
      );
      console.log(`[DomainEventProcessor] Processed event ${eventId} (${row.event})`);
      return { status: 'processed', event: row.event };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await this.pool.query(
        `UPDATE domain_events SET status = 'failed', error = $2, processed_at = NOW() WHERE id = $1`,
        [eventId, errorMsg],
      );
      console.error(`[DomainEventProcessor] Handler failed for event ${eventId}:`, errorMsg);
      return { status: 'failed', event: row.event };
    }
  }

  /**
   * Safety net: reprocess orphan events that were never picked up by Pub/Sub.
   * Called periodically via Cloud Scheduler → /api/internal/events/sweep
   */
  async sweepPendingEvents(olderThanMinutes = 5, limit = 50): Promise<number> {
    const { rows } = await this.pool.query(
      `SELECT id FROM domain_events
       WHERE status = 'pending'
         AND created_at < NOW() - INTERVAL '1 minute' * $1
       ORDER BY created_at ASC
       LIMIT $2`,
      [olderThanMinutes, limit],
    );

    let processed = 0;
    for (const row of rows) {
      const result = await this.processEvent(row.id);
      if (result.status === 'processed') processed++;
    }

    if (rows.length > 0) {
      console.log(`[DomainEventProcessor] Sweep: ${processed}/${rows.length} events processed`);
    }
    return processed;
  }

  /**
   * Safety net scoped to a single event name — same as `sweepPendingEvents` but
   * filtered by `event`, so it can never touch other event types (e.g.
   * `vacancy.created`, which fires WhatsApp invites as a side effect).
   *
   * Used by the allowlist-scoped backlog sweep, one call per allowed event
   * (POST /api/internal/events/sweep-safe → SWEEP_SAFE_EVENTS) and by the chat sweep (POST /api/internal/events/sweep-chat).
   *
   * `retryFailedWithinHours` also takes failed events created within that window (0 = none): pending first, then the failed one
   * tried longest ago, so a stuck event does not hold the batch.
   */
  async sweepPendingByEvent(
    eventName: string,
    olderThanMinutes = 5,
    limit = 100,
    retryFailedWithinHours = 0,
  ): Promise<{ processed: number; total: number }> {
    const { rows } = await this.pool.query(
      `SELECT id FROM domain_events
       WHERE event = $1
         AND ((status = 'pending' AND created_at < NOW() - INTERVAL '1 minute' * $2)
           OR (status = 'failed' AND created_at > NOW() - INTERVAL '1 hour' * $4))
       ORDER BY CASE WHEN status = 'failed' THEN processed_at END ASC NULLS FIRST, created_at ASC
       LIMIT $3`,
      [eventName, olderThanMinutes, limit, retryFailedWithinHours],
    );

    let processed = 0;
    for (const row of rows) {
      const result = await this.processEvent(row.id);
      if (result.status === 'processed') processed++;
    }

    if (rows.length > 0) {
      console.log(
        `[DomainEventProcessor] Sweep(${eventName}): ${processed}/${rows.length} events processed`,
      );
    }
    return { processed, total: rows.length };
  }

  /**
   * Gives up on the failed events of one name created more than `hours` ago and answers their ids, each one only once: the mark
   * left in `error` keeps it out of the next call.
   */
  async expireFailedByEvent(eventName: string, hours: number): Promise<string[]> {
    const { rows } = await this.pool.query(
      `UPDATE domain_events SET error = 'retry window expired: ' || COALESCE(error, '')
       WHERE event = $1 AND status = 'failed'
         AND created_at <= NOW() - INTERVAL '1 hour' * $2
         AND COALESCE(error, '') NOT LIKE 'retry window expired: %'
       RETURNING id`,
      [eventName, hours],
    );
    return rows.map((row: { id: string }) => row.id);
  }

  /**
   * Deletes redundant PENDING `worker.mirror_requested` events without ever
   * calling AnaCare. Scoped exclusively to this event name.
   *
   * A pending mirror event is provably redundant when, after a 30-minute
   * anti in-flight guard:
   *   (a) the worker it targets is already mirrored
   *       (`workers.ana_care_synced_at IS NOT NULL`) — reprocessing would just
   *       re-send a PATCH that changes nothing, or
   *   (b) a newer PENDING mirror event exists for the same worker — this one
   *       was superseded and dedup keeps only the most recent.
   *
   * Never deletes the only/most-recent pending event of a worker that hasn't
   * been synced yet.
   */
  async deleteRedundantMirrorEvents(): Promise<number> {
    const result = await this.pool.query(
      `DELETE FROM domain_events
       WHERE id IN (
         SELECT de.id
         FROM domain_events de
         WHERE de.event = 'worker.mirror_requested'
           AND de.status = 'pending'
           AND de.created_at < NOW() - INTERVAL '30 minutes'
           AND (
             EXISTS (
               SELECT 1 FROM workers w
               WHERE w.id = (de.payload->>'workerId')::uuid
                 AND w.ana_care_synced_at IS NOT NULL
             )
             OR EXISTS (
               SELECT 1 FROM domain_events de2
               WHERE de2.event = 'worker.mirror_requested'
                 AND de2.status = 'pending'
                 AND (de2.payload->>'workerId')::uuid = (de.payload->>'workerId')::uuid
                 AND de2.created_at > de.created_at
             )
           )
       )`,
    );

    const deleted = result.rowCount ?? 0;
    if (deleted > 0) {
      console.log(`[DomainEventProcessor] deleteRedundantMirrorEvents: deleted ${deleted} events`);
    }
    return deleted;
  }
}
