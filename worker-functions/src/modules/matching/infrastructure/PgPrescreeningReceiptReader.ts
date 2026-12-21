import type { Pool } from 'pg';
import type { PrescreeningReceiptReader } from '../application/ports/PrescreeningAnswersPorts';

// Recibo mais recente entre os workers dados, de qualquer tipo (quem parou no meio só tem INITIATED/IN_PROGRESS).
const LATEST_RECEIPT = `
  SELECT session_id FROM prescreening_event_receipt
   WHERE job_posting_id = $1 AND worker_id = ANY($2::uuid[])
   ORDER BY occurred_at DESC, received_at DESC LIMIT 1`;

const RECEIPT_WORKERS = `
  SELECT DISTINCT worker_id FROM prescreening_event_receipt
   WHERE job_posting_id = $1`;

/** Leitura pura de `prescreening_event_receipt`. O pool é lazy: o router monta sem tocar no banco. */
export class PgPrescreeningReceiptReader implements PrescreeningReceiptReader {
  constructor(private readonly pool: () => Pool) {}

  async latestSession(jobPostingId: string, workerIds: string[]): Promise<string | null> {
    const res = await this.pool().query<{ session_id: string }>(LATEST_RECEIPT, [jobPostingId, workerIds]);
    return res.rows[0]?.session_id ?? null;
  }

  async receiptWorkerIds(jobPostingId: string): Promise<string[]> {
    const res = await this.pool().query<{ worker_id: string }>(RECEIPT_WORKERS, [jobPostingId]);
    return res.rows.map((r) => r.worker_id);
  }
}
