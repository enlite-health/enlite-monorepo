/** `RosterReaderPort` in SQL, under the database context of the request. Names leave encrypted when the column is. */
import type { QueryResultRow } from 'pg';
import { slotEndTimeSql, slotVigenteSql } from '@shared/sql/serviceScheduleSql';
import type { ProviderRecord, RosterReaderPort, ShiftAllocation, StaffName } from '../application/ports/ChatGroupPorts';
import { PgPersonReader } from './PgPersonReader';

/** Every login of the person, merged records included. */
const LOGINS_OF_REF = 'SELECT iam.person_login_uids(iam.person_root(ref.id))';

export class PgRosterReader extends PgPersonReader implements RosterReaderPort {
  async readStaffNames(personIds: readonly string[]): Promise<StaffName[]> {
    return this.rows<StaffName & QueryResultRow>(
      `SELECT DISTINCT ON (ref.id) ref.id AS "personId", u.display_name AS "displayName"
         FROM unnest($1::uuid[]) AS ref(id)
         JOIN users u ON u.firebase_uid IN (${LOGINS_OF_REF})
        ORDER BY ref.id, u.display_name NULLS LAST`,
      [personIds],
    );
  }

  async readProviders(personIds: readonly string[]): Promise<ProviderRecord[]> {
    return this.rows<ProviderRecord & QueryResultRow>(
      `SELECT ref.id AS "personId", w.id AS "workerId", w.auth_uid AS uid,
              w.first_name_encrypted AS "firstNameEncrypted", w.last_name_encrypted AS "lastNameEncrypted"
         FROM unnest($1::uuid[]) AS ref(id)
         JOIN workers w ON w.auth_uid IN (${LOGINS_OF_REF}) AND w.merged_into_id IS NULL
        ORDER BY ref.id, w.id`,
      [personIds],
    );
  }

  async readShiftAllocations(patientId: string): Promise<ShiftAllocation[]> {
    return this.rows<ShiftAllocation & QueryResultRow>(
      `SELECT w.auth_uid AS uid, a.status, to_char(a.valid_to, 'YYYY-MM-DD') AS "validTo", p.country, s.weekday,
              to_char(s.start_time, 'HH24:MI') AS start, ${slotEndTimeSql('s')} AS "end"
         FROM patient_itinerary_assignment a
         JOIN patient_itinerary_slot s ON s.id = a.slot_id
         JOIN patient_contracted_services pcs ON pcs.id = s.contracted_service_id
         JOIN patients p ON p.id = pcs.patient_id
         JOIN workers w ON w.id = a.worker_id
        WHERE pcs.patient_id = $1 AND pcs.active AND ${slotVigenteSql('s')}`,
      [patientId],
    );
  }
}
