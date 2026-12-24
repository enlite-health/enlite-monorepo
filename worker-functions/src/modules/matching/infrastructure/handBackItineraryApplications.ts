import type { PoolClient } from 'pg';

/**
 * Undo of a worker merge: of the given applications, those the itinerary points at change owner back to the absorbed worker,
 * inside the caller's transaction. No row is deleted or inserted.
 */
export async function handBackItineraryApplications(
  client: PoolClient,
  { applicationIds, survivorId, absorbedId }: { applicationIds: unknown[]; survivorId: string; absorbedId: string },
): Promise<void> {
  await client.query(
    `UPDATE worker_job_applications t SET worker_id = $1::uuid WHERE t.id = ANY($2::uuid[]) AND t.worker_id = $3::uuid
       AND (EXISTS (SELECT 1 FROM patient_itinerary_assignment a WHERE a.application_id = t.id)
         OR EXISTS (SELECT 1 FROM patient_itinerary_absence b WHERE b.substitute_application_id = t.id))`,
    [absorbedId, applicationIds, survivorId],
  );
}
