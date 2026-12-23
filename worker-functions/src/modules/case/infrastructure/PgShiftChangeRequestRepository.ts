/**
 * PgShiftChangeRequestRepository — Postgres adapter of the shift change requests (spec 133, B2, table of migration 628) and of the
 * caregiver's itinerary they are checked against. Never opens a connection: every method runs on the caller's transaction.
 * A `pg` constraint error carries the ROW in `detail`: only the two named races leave here with a meaning, the rest goes up as it is
 * and the controller reduces it with `toSafeError`.
 */
import type { PoolClient } from 'pg';
import { findAbsorbedWorkerIds } from '@shared/database/findAbsorbedWorkerIds';
import { resolveWorkerByAuthUid } from '@shared/database/resolveWorkerByAuthUid';
import { slotEndTimeSql } from '@shared/sql/serviceScheduleSql';
import {
  ConcurrentShiftChangeError, DuplicateShiftChangeIdError,
  type CaregiverAccountsPort, type CaregiverItineraryPort, type CaregiverShift, type NewShiftChangeRequest, type ShiftChangeAnswer, type ShiftChangeQueueFilter,
  type ShiftChangeQueuePage, type ShiftChangeQueueRow, type ShiftChangeRequestPort, type StoredShiftChangeRequest,
} from '../application/ports/ShiftChangeRequestPort';
import { addDaysToDateString } from '../domain/itineraryEvents';
import { occurrenceWindowOf } from '../domain/occurrenceWindow';
import { ShiftChangeAlreadyDecidedError, type ShiftChangeDecision, type ShiftChangeKind } from '../domain/shiftChangeRequest';
import { occurrenceIdOf, readWorkerWindow, WINDOW_DAYS_AFTER, windowStart } from './WorkerItineraryReader';

export const QUEUE_PAGE_SIZE = 50;

interface RequestDbRow {
  id: string; worker_id: string; slot_id: string; on_date: string; kind: ShiftChangeKind; device_submitted_at: Date; app_version: string; received_at: Date;
  decision: ShiftChangeDecision | null; decided_at: Date | null; absence_id: string | null; replaced_at: Date | null;
  start_time: string; end_time: string; service_id: string; patient_id: string; country: string; case_number: number | null;
}

const SELECT = `
  SELECT r.id, r.worker_id, r.slot_id, to_char(r.on_date, 'YYYY-MM-DD') AS on_date, r.kind, r.device_submitted_at, r.app_version, r.received_at,
         r.decision, r.decided_at, r.absence_id, r.replaced_at,
         to_char(s.start_time, 'HH24:MI') AS start_time, ${slotEndTimeSql('s')} AS end_time,
         pcs.id AS service_id, p.id AS patient_id, p.country, p.case_number
    FROM patient_itinerary_worker_request r
    JOIN patient_itinerary_slot s ON s.id = r.slot_id
    JOIN patient_contracted_services pcs ON pcs.id = s.contracted_service_id
    JOIN patients p ON p.id = pcs.patient_id`;

const UNANSWERED = 'r.decision IS NULL AND r.replaced_at IS NULL';
/** `open` drops what started in any time zone; what is left is derived by the caller. */
const QUEUE: Record<ShiftChangeQueueFilter, { where: string; order: 'ASC' | 'DESC'; after: '>' | '<' }> = {
  open: { where: `${UNANSWERED} AND r.on_date >= (now() AT TIME ZONE 'UTC')::date - 1`, order: 'ASC', after: '>' },
  lapsed: { where: UNANSWERED, order: 'DESC', after: '<' },
  decided: { where: 'r.decision IS NOT NULL', order: 'DESC', after: '<' },
};

const storedOf = (r: RequestDbRow): StoredShiftChangeRequest => ({
  id: r.id, workerId: r.worker_id, slotId: r.slot_id, onDate: r.on_date, kind: r.kind, deviceSubmittedAt: r.device_submitted_at, appVersion: r.app_version,
  startsAt: new Date(occurrenceWindowOf({ date: r.on_date, startTime: r.start_time, endTime: r.end_time, country: r.country }).startsAt),
  receivedAt: r.received_at, decision: r.decision, decidedAt: r.decided_at, absenceId: r.absence_id, replacedAt: r.replaced_at,
});

const queueRowOf = (r: RequestDbRow): ShiftChangeQueueRow => ({
  ...storedOf(r), patientId: r.patient_id, serviceId: r.service_id, country: r.country, startTime: r.start_time, endTime: r.end_time,
  caseNumber: r.case_number === null ? null : Number(r.case_number),
});

export class PgShiftChangeRequestRepository implements ShiftChangeRequestPort, CaregiverItineraryPort, CaregiverAccountsPort {
  async accountIdsOf(client: PoolClient, uid: string): Promise<string[] | null> {
    const worker = await resolveWorkerByAuthUid(client, uid);
    if (!worker || worker.status === 'DISABLED') return null;
    return this.accountIdsOfWorker(client, worker.id);
  }

  async accountIdsOfWorker(client: PoolClient, workerId: string): Promise<string[]> {
    return [workerId, ...(await findAbsorbedWorkerIds(client, workerId))];
  }

  async windowOf(client: PoolClient, workerId: string, today: string): Promise<{ from: string; to: string; shifts: CaregiverShift[] }> {
    const { items } = await readWorkerWindow(client, { workerId, today });
    return {
      from: windowStart(today),
      to: addDaysToDateString(today, WINDOW_DAYS_AFTER),
      shifts: items.map((i) => ({ slotId: i.slot_id, onDate: i.on_date, startsAt: new Date(i.starts_at) })),
    };
  }

  occurrenceIdOf(slotId: string, onDate: string, workerId: string): string {
    return occurrenceIdOf(slotId, onDate, workerId);
  }

  async findById(client: PoolClient, id: string): Promise<StoredShiftChangeRequest | null> {
    const { rows } = await client.query<RequestDbRow>(`${SELECT} WHERE r.id = $1`, [id]);
    return rows[0] ? storedOf(rows[0]) : null;
  }

  async lockById(client: PoolClient, id: string): Promise<ShiftChangeQueueRow | null> {
    const { rows } = await client.query<RequestDbRow>(`${SELECT} WHERE r.id = $1 FOR UPDATE OF r`, [id]);
    return rows[0] ? queueRowOf(rows[0]) : null;
  }

  async replaceAndInsert(client: PoolClient, request: NewShiftChangeRequest, herWorkerIds: readonly string[]): Promise<void> {
    await client.query(
      `UPDATE patient_itinerary_worker_request r SET replaced_at = now()
        WHERE r.worker_id = ANY($1::uuid[]) AND r.slot_id = $2 AND r.on_date = $3::date AND ${UNANSWERED}`,
      [[...herWorkerIds], request.slotId, request.onDate],
    );
    try {
      await client.query(
        `INSERT INTO patient_itinerary_worker_request (id, worker_id, slot_id, on_date, kind, device_submitted_at, app_version)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7)`,
        [request.id, request.workerId, request.slotId, request.onDate, request.kind, request.deviceSubmittedAt, request.appVersion],
      );
    } catch (err) {
      const { code, constraint } = err as { code?: string; constraint?: string };
      if (code === '23505' && constraint === 'patient_itinerary_worker_request_pkey') throw new DuplicateShiftChangeIdError(request.id);
      if (code === '23505' && constraint === 'uq_piwr_open') throw new ConcurrentShiftChangeError(request.id);
      throw err;
    }
  }

  async listByWorkers(client: PoolClient, workerIds: readonly string[], fromDate: string, toDate: string): Promise<StoredShiftChangeRequest[]> {
    const { rows } = await client.query<RequestDbRow>(
      `${SELECT} WHERE r.worker_id = ANY($1::uuid[]) AND r.on_date BETWEEN $2::date AND $3::date ORDER BY r.on_date, r.received_at, r.id`,
      [[...workerIds], fromDate, toDate],
    );
    return rows.map(storedOf);
  }

  async queue(client: PoolClient, query: { country: string; filter: ShiftChangeQueueFilter; cursor?: string }): Promise<ShiftChangeQueuePage> {
    const { where, order, after } = QUEUE[query.filter];
    const [onDate, id] = query.cursor?.split('_') ?? [null, null];
    const { rows } = await client.query<RequestDbRow>(
      `${SELECT}
        WHERE p.country = $1 AND p.deleted_at IS NULL AND ${where}
          AND ($2::date IS NULL OR (r.on_date, r.id) ${after} ($2::date, $3::uuid))
        ORDER BY r.on_date ${order}, r.id ${order} LIMIT ${QUEUE_PAGE_SIZE}`,
      [query.country, onDate, id],
    );
    const last = rows.length === QUEUE_PAGE_SIZE ? rows[rows.length - 1] : null;
    return { rows: rows.map(queueRowOf), nextCursor: last && `${last.on_date}_${last.id}` };
  }

  async decide(client: PoolClient, id: string, answer: ShiftChangeAnswer): Promise<void> {
    const { rowCount } = await client.query(
      `UPDATE patient_itinerary_worker_request SET decision = $2, decided_at = now(), decided_by = $3, absence_id = $4
        WHERE id = $1 AND decision IS NULL`,
      [id, answer.decision, answer.decidedBy, answer.absenceId],
    );
    if (rowCount !== 1) throw new ShiftChangeAlreadyDecidedError(id);
  }
}
