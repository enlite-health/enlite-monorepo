/**
 * NoticeShiftReader — what the itinerary says TODAY about the shifts the caregiver was given notice of (spec 133, B3). A notice stores only
 * its subject; the times, the first name of the patient and the answer of coordination are read here, from their owners.
 * It does not require her to be linked to the service: who was swapped or removed is exactly who has to know. No time = no shift.
 */
import type { PoolClient } from 'pg';
import { slotEndTimeSql } from '@shared/sql/serviceScheduleSql';
import { expandServiceOccurrences } from '../domain/serviceOccurrences';
import { readOccurrenceInputsByPatient } from './occurrenceInputs';
import { patientFirstNameOf } from './WorkerItineraryReader';

export interface ShiftTime { startsAt: string; endsAt: string; validFrom: string; validTo: string | null }
export interface AnsweredShiftRequest { serviceId: string; onDate: string; startsAt: string; endsAt: string; decision: 'RELEASED' | 'DECLINED' }

export class NoticeShiftReader {
  /** By contracted service. Same fallback as the itinerary for a patient with no name. */
  async patientFirstNames(client: PoolClient, serviceIds: readonly string[]): Promise<Map<string, string>> {
    if (serviceIds.length === 0) return new Map();
    const { rows } = await client.query<{ id: string; first_name: string | null }>(
      `SELECT pcs.id, p.first_name FROM patient_contracted_services pcs JOIN patients p ON p.id = pcs.patient_id WHERE pcs.id = ANY($1::uuid[])`, [serviceIds]);
    return new Map(rows.map((r) => [r.id, patientFirstNameOf(r.first_name)]));
  }

  /** Her allocations still in force, by `serviceId|weekday`. */
  async weeklyTimes(client: PoolClient, workerId: string, serviceIds: readonly string[], today: string): Promise<Map<string, ShiftTime[]>> {
    if (serviceIds.length === 0) return new Map();
    const { rows } = await client.query<{ service_id: string; weekday: number } & ShiftTime>(
      `SELECT s.contracted_service_id AS service_id, s.weekday, to_char(s.start_time, 'HH24:MI') AS "startsAt", ${slotEndTimeSql('s')} AS "endsAt",
              to_char(a.valid_from, 'YYYY-MM-DD') AS "validFrom", to_char(a.valid_to, 'YYYY-MM-DD') AS "validTo"
         FROM patient_itinerary_assignment a
         JOIN patient_itinerary_slot s ON s.id = a.slot_id
         JOIN patient_contracted_services pcs ON pcs.id = s.contracted_service_id AND pcs.active
        WHERE a.worker_id = $1 AND a.status = 'ACTIVE' AND (a.valid_to IS NULL OR a.valid_to >= $3::date) AND s.contracted_service_id = ANY($2::uuid[])
        ORDER BY a.valid_from, s.start_time`,
      [workerId, serviceIds, today],
    );
    return groupTimes(rows.map(({ service_id, weekday, ...time }) => [`${service_id}|${weekday}`, time]));
  }

  /** The shifts she does on each date, as titular or as substitute, by `serviceId|date`. */
  async timesOnDates(client: PoolClient, workerId: string, days: ReadonlyArray<{ serviceId: string; onDate: string }>): Promise<Map<string, ShiftTime[]>> {
    if (days.length === 0) return new Map();
    const dates = [...new Set(days.map((d) => d.onDate))].sort();
    const byPatient = await readOccurrenceInputsByPatient(client, {
      scopeSql: 'pcs.active AND pcs.id = ANY($1::uuid[])', fromSql: '$2::date', toSql: '$3::date',
      params: [[...new Set(days.map((d) => d.serviceId))], dates[0], dates[dates.length - 1]],
    });
    const hers = [...byPatient.values()].flatMap((i) => dates.flatMap((date) =>
      expandServiceOccurrences(i.slots, i.assignments, i.absences, date, date, { workerId }).filter((o) => o.workerId === workerId)));
    return groupTimes(hers.map((o) => [`${o.serviceId}|${o.date}`, { startsAt: o.startTime, endsAt: o.endTime, validFrom: o.date, validTo: o.date }]));
  }

  async answeredRequests(client: PoolClient, requestIds: readonly string[]): Promise<Map<string, AnsweredShiftRequest>> {
    if (requestIds.length === 0) return new Map();
    const { rows } = await client.query<{ id: string } & AnsweredShiftRequest>(
      `SELECT r.id, s.contracted_service_id AS "serviceId", to_char(r.on_date, 'YYYY-MM-DD') AS "onDate", to_char(s.start_time, 'HH24:MI') AS "startsAt",
              ${slotEndTimeSql('s')} AS "endsAt", r.decision
         FROM patient_itinerary_worker_request r JOIN patient_itinerary_slot s ON s.id = r.slot_id
        WHERE r.id = ANY($1::uuid[]) AND r.decision IS NOT NULL`, [requestIds]);
    return new Map(rows.map(({ id, ...request }) => [id, request]));
  }
}

function groupTimes(entries: ReadonlyArray<[string, ShiftTime]>): Map<string, ShiftTime[]> {
  const out = new Map<string, ShiftTime[]>();
  for (const [key, time] of entries) out.set(key, [...(out.get(key) ?? []), time]);
  return out;
}
