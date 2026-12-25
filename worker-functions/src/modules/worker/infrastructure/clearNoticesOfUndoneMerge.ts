/**
 * clearNoticesOfUndoneMerge — after the undo of an account merge, takes from the survivor the notices that were born during the merge and
 * are not about her (spec 133, B3). What proves that a notice is hers is only her own past, from before the merge: an older notice of the
 * same service, or an assignment. The hour of margin covers an allocation whose transaction started before the merge and wrote after it.
 * In doubt it deletes: a missing notice is better than one about somebody else's patient.
 * No try/catch on purpose: if this fails, the whole undo goes back. Runs after every foreign key returned to its account.
 */
import type { PoolClient } from 'pg';

export async function clearNoticesOfUndoneMerge(client: PoolClient, mergeAuditId: bigint | number): Promise<void> {
  await client.query(
    `DELETE FROM worker_notices n USING worker_merge_audit m
      WHERE m.id = $1 AND n.worker_id = m.survivor_id AND n.addressed_to = m.survivor_id AND n.kind = 'SHIFT_CHANGED'
        AND NOT EXISTS (SELECT 1 FROM worker_notices k
                         WHERE k.worker_id = m.survivor_id AND k.addressed_to = m.survivor_id
                           AND k.contracted_service_id = n.contracted_service_id AND k.created_at < m.created_at)
        AND NOT EXISTS (SELECT 1 FROM patient_itinerary_assignment a JOIN patient_itinerary_slot s ON s.id = a.slot_id
                         WHERE a.worker_id = m.survivor_id AND s.contracted_service_id = n.contracted_service_id
                           AND a.created_at < m.created_at - interval '1 hour')`,
    [mergeAuditId],
  );
  await client.query(
    `DELETE FROM worker_notices n USING worker_merge_audit m
      WHERE m.id = $1 AND n.worker_id = m.survivor_id AND n.addressed_to = m.survivor_id AND n.kind = 'SHIFT_REQUEST_ANSWERED'
        AND n.created_at >= m.created_at
        AND NOT EXISTS (SELECT 1 FROM patient_itinerary_worker_request r
                         WHERE r.id = n.shift_request_id AND r.worker_id = m.survivor_id AND r.received_at < m.created_at - interval '1 hour')`,
    [mergeAuditId],
  );
}
