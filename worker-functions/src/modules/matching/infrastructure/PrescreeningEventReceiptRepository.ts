import type { PoolClient } from 'pg';
import type { PrescreeningEventOutcome, PrescreeningServiceEvent } from '../domain/prescreeningEventContract';

type Db = Pick<PoolClient, 'query'>;

export interface ReceiptHistoryRow { type: string; verdict: string | null; occurredAt: string }

/** Recibo dos eventos do serviço de pré-screening (migration 608). Recebe sempre a conexão da transação, nunca o pool. */
export class PrescreeningEventReceiptRepository {
  /** Fila por sessão: eventos da mesma sessão (e entregas repetidas) esperam um ao outro. */
  async lockSession(client: Db, sessionId: string): Promise<void> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`prescreening-event|${sessionId}`]);
  }

  async exists(client: Db, eventId: string): Promise<boolean> {
    const r = await client.query(`SELECT 1 FROM prescreening_event_receipt WHERE event_id = $1`, [eventId]);
    return (r.rows?.length ?? 0) > 0;
  }

  async history(client: Db, sessionId: string): Promise<ReceiptHistoryRow[]> {
    const r = await client.query(
      `SELECT event_type, verdict, occurred_at FROM prescreening_event_receipt WHERE session_id = $1 ORDER BY occurred_at, event_id`,
      [sessionId],
    );
    return (r.rows as Array<{ event_type: string; verdict: string | null; occurred_at: Date | string }>).map((row) => ({
      type: row.event_type,
      verdict: row.verdict,
      occurredAt: new Date(row.occurred_at).toISOString(),
    }));
  }

  /** Precedência vem da função do banco (uma fonte só): nunca copiada para TypeScript. */
  async ranks(client: Db, statuses: string[]): Promise<Map<string, number>> {
    const r = await client.query(
      `SELECT s AS status, talentum_status_precedence(s) AS rank FROM unnest($1::text[]) AS s`,
      [statuses],
    );
    return new Map((r.rows as Array<{ status: string; rank: number | string }>).map((row) => [row.status, Number(row.rank)]));
  }

  /** `false` = outro processo gravou o mesmo `event_id` antes. */
  async insert(client: Db, event: PrescreeningServiceEvent, outcome: PrescreeningEventOutcome): Promise<boolean> {
    const r = await client.query(
      `INSERT INTO prescreening_event_receipt
         (event_id, session_id, worker_id, job_posting_id, event_type, verdict, score, source, occurred_at, card_outcome)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (event_id) DO NOTHING`,
      [event.eventId, event.sessionId, event.workerId, event.jobPostingId, event.type, event.verdict, event.score, event.source, event.occurredAt, outcome],
    );
    return (r.rowCount ?? 0) > 0;
  }
}
