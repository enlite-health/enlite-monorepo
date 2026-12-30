/**
 * `ChatGroupReaderPort` in SQL. Reads run in `withActorContext`, under the database context the caller declared
 * (the internal routes declare a system one). Only ids, statuses and dates.
 */
import type { Pool, QueryResultRow } from 'pg';
import { resolveAlertRecipients } from '@modules/case/infrastructure/PresenceAlertRecipients';
import { withActorContext } from '@shared/database/actorContext';
import type { ChatGroupPatient, ChatGroupReaderPort, SyncCandidatesPort } from '../application/ports/ChatGroupPorts';
import { CLOSE_STATUSES, SYNC_STATUSES, type ItineraryAllocation } from '../domain/chatGroupRules';

// shortcut: discharged patients are retried only for 7 days after the discharge or the last allocation end; replace the window
// when chat-service has a route that lists the groups with an active member.
const DISCHARGE_RETRY_DAYS = 7;

export class PgChatGroupReader implements ChatGroupReaderPort, SyncCandidatesPort {
  constructor(private readonly db: Pool) {}

  private async rows<T extends QueryResultRow>(sql: string, values: unknown[]): Promise<T[]> {
    return withActorContext(this.db, async (client) => (await client.query<T>(sql, values)).rows);
  }

  async findPatient(patientId: string): Promise<ChatGroupPatient | null> {
    const [row] = await this.rows<ChatGroupPatient>(`SELECT status, country FROM patients WHERE id = $1 AND deleted_at IS NULL`, [patientId]);
    return row ?? null;
  }

  async readStatusHistory(patientId: string): Promise<string[]> {
    const rows = await this.rows<{ status: string }>(
      `SELECT new_value AS status FROM patient_status_history WHERE patient_id = $1
       UNION
       SELECT old_value FROM patient_status_history WHERE patient_id = $1 AND old_value IS NOT NULL`,
      [patientId],
    );
    return rows.map((r) => r.status);
  }

  /** `pcs.active` is the scope of the itinerary readers (`WORKER_SCOPE_SQL`); status and dates are judged by the domain. */
  async readAllocations(patientId: string): Promise<ItineraryAllocation[]> {
    return this.rows<ItineraryAllocation & QueryResultRow>(
      `SELECT w.auth_uid AS uid, a.status, to_char(a.valid_to, 'YYYY-MM-DD') AS "validTo"
         FROM patient_itinerary_assignment a
         JOIN patient_itinerary_slot s ON s.id = a.slot_id
         JOIN patient_contracted_services pcs ON pcs.id = s.contracted_service_id
         JOIN workers w ON w.id = a.worker_id
        WHERE pcs.patient_id = $1 AND pcs.active`,
      [patientId],
    );
  }

  /** Only who holds the cell: being Master does not put anyone in a patient's group (decision of 29/12/2026). */
  async readStaffUids(country: string): Promise<string[]> {
    const staff = await resolveAlertRecipients(this.db, (cells) => cells.includes('patient_chat:join'), { includeMaster: false });
    return staff.filter((person) => (person.countries as string[]).includes(country)).map((person) => person.uid);
  }

  async findPersonId(uid: string): Promise<string | null> {
    const [row] = await this.rows<{ id: string | null }>(`SELECT iam.person_root(iam.resolve_person('firebase', $1)) AS id`, [uid]);
    return row?.id ?? null;
  }

  async listSyncCandidates(country: string): Promise<string[]> {
    const rows = await this.rows<{ id: string }>(
      `SELECT id FROM patients WHERE country = $1 AND deleted_at IS NULL AND status = ANY($2::text[])
       UNION
       SELECT p.id FROM patients p
         JOIN patient_contracted_services pcs ON pcs.patient_id = p.id
         JOIN patient_itinerary_slot s ON s.contracted_service_id = pcs.id
         JOIN patient_itinerary_assignment a ON a.slot_id = s.id
        WHERE p.country = $1 AND p.deleted_at IS NULL AND p.status = ANY($3::text[])
        GROUP BY p.id
       HAVING max(a.valid_to) BETWEEN CURRENT_DATE - $4::int AND CURRENT_DATE
           OR EXISTS (SELECT 1 FROM patient_status_history h WHERE h.patient_id = p.id
                        AND h.new_value = ANY($3::text[]) AND h.created_at >= now() - make_interval(days => $4::int))
       UNION
       SELECT p.id FROM domain_events e JOIN patients p ON p.id::text = e.payload->>'patientId'
        WHERE e.event = 'patient_chat.sync_requested' AND e.status = 'failed' AND e.processed_at >= now() - interval '7 days'
          AND p.country = $1 AND p.deleted_at IS NULL
       ORDER BY id`,
      [country, SYNC_STATUSES, CLOSE_STATUSES, DISCHARGE_RETRY_DAYS],
    );
    return rows.map((r) => r.id);
  }
}
