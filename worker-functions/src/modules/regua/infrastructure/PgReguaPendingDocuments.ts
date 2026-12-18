import type { Pool } from 'pg';
import { getRequiredColumns } from '../../worker/application/workerDocumentPolicy';

/**
 * Colunas de `worker_documents` que o worker ainda não preencheu, pela mesma política do convite (`getRequiredColumns`
 * da profissão). Dono único: o FactsReader (R03 "falta documento?") e o composer (R02 `{item_pendente}`) leem daqui.
 */
export async function missingRequiredColumns(pool: Pool, workerId: string): Promise<string[]> {
  const { rows: [r] } = await pool.query<{ profession: string | null; docs: Record<string, unknown> | null }>(
    `SELECT w.profession, to_jsonb(wd) AS docs FROM workers w LEFT JOIN worker_documents wd ON wd.worker_id = w.id WHERE w.id = $1 LIMIT 1`,
    [workerId],
  );
  if (!r) return [];
  return getRequiredColumns(r.profession ?? null).filter((col) => !r.docs?.[col]);
}
