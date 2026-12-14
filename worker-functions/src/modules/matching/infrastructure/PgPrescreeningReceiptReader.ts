import type { Pool } from 'pg';
import type { PrescreeningReceiptReader } from '../application/ports/PrescreeningGradesPorts';

// Recibo do motor mais recente entre os workers dados.
const LATEST_ENGINE_RECEIPT = `
  SELECT session_id FROM prescreening_event_receipt
   WHERE job_posting_id = $1 AND event_type = 'ANALYZED' AND source = 'engine' AND worker_id = ANY($2::uuid[])
   ORDER BY occurred_at DESC, received_at DESC LIMIT 1`;

const ENGINE_RECEIPT_WORKERS = `
  SELECT DISTINCT worker_id FROM prescreening_event_receipt
   WHERE job_posting_id = $1 AND event_type = 'ANALYZED' AND source = 'engine'`;

/** Leitura pura de `prescreening_event_receipt`. O pool é lazy: o router monta sem tocar no banco. */
export class PgPrescreeningReceiptReader implements PrescreeningReceiptReader {
  constructor(private readonly pool: () => Pool) {}

  async latestEngineSession(jobPostingId: string, workerIds: string[]): Promise<string | null> {
    const res = await this.pool().query<{ session_id: string }>(LATEST_ENGINE_RECEIPT, [jobPostingId, workerIds]);
    return res.rows[0]?.session_id ?? null;
  }

  async engineReceiptWorkerIds(jobPostingId: string): Promise<string[]> {
    const res = await this.pool().query<{ worker_id: string }>(ENGINE_RECEIPT_WORKERS, [jobPostingId]);
    return res.rows.map((r) => r.worker_id);
  }
}
