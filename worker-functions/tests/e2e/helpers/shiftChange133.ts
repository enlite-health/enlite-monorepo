/** Scenes of the shift change requests (spec 133, B2): on top of `semearGuarda`, synthetic data only. */
import { randomUUID } from 'crypto';
import type { Pool } from 'pg';
import { WorkerPhoneMergeService } from '../../../src/infrastructure/services/WorkerPhoneMergeService';
import { discoverWorkerFkTables } from '../../../src/infrastructure/services/WorkerPhoneMergeFkDiscovery';
import { semearGuarda, type Guarda } from './seedDailyReport092';
import { novoSelecionado, proximoDia } from './seedItinerarioB2';
import { seedRequestForAssignment } from './seedSubstitutionRequest';

export const SHIFT_CHANGE_TABLE = 'patient_itinerary_worker_request';

/** One shift of one caregiver: `titular` by the assignment, `substitute` by the open absence of somebody else. */
export interface ShiftScene extends Guarda {
  as: 'titular' | 'substitute';
  date: string;
  slotId: string;
  assignmentId: string;
  /** Who asks. */
  herId: string;
  herUid: string;
  /** The open absence she covers; `null` for the titular. */
  absenceId: string | null;
}

/** Next Monday 08:00, or today at 23:59, which has not started yet and is still "today" for attendance. */
export async function shiftScene(pool: Pool, tag: string, as: ShiftScene['as'], when: 'future' | 'today' = 'future'): Promise<ShiftScene> {
  const g = await semearGuarda(pool, tag);
  let [slotId, assignmentId, date] = [g.slotSegId, g.segAllocations[0], await proximoDia(pool, g.hoje, 1)];
  if (when === 'today') {
    date = g.hoje;
    slotId = (await pool.query<{ id: string }>(
      `INSERT INTO patient_itinerary_slot (contracted_service_id, weekday, start_time, duration_minutes, valid, created_by, updated_by)
       VALUES ($1, extract(dow FROM $2::date)::int, '23:59', 60, '[2026-01-01,)', $3, $3) RETURNING id`, [g.serviceId, date, tag])).rows[0].id;
    assignmentId = (await pool.query<{ id: string }>(
      `INSERT INTO patient_itinerary_assignment (slot_id, worker_id, application_id, valid_from, status, created_by, updated_by)
       SELECT $1, worker_id, application_id, valid_from, status, created_by, updated_by FROM patient_itinerary_assignment WHERE id = $2 RETURNING id`,
      [slotId, assignmentId])).rows[0].id;
  }
  const scene = { ...g, as, date, slotId, assignmentId };
  if (as === 'titular') return { ...scene, herId: g.workerId, herUid: g.authUid, absenceId: null };
  const herUid = `${tag}-cover`;
  const herId = await novoSelecionado(pool, g, herUid);
  return { ...scene, herId, herUid, absenceId: await openAbsence(pool, scene, herId) };
}

export async function openAbsence(pool: Pool, s: { assignmentId: string; date: string }, substituteId: string | null = null): Promise<string> {
  const requestId = await seedRequestForAssignment(pool, s.assignmentId);
  return (await pool.query<{ id: string }>(
    `INSERT INTO patient_itinerary_absence (assignment_id, on_date, created_by, updated_by, request_id, substitute_worker_id, substitute_application_id)
     VALUES ($1, $2, 'e2e', 'e2e', $3, $4, (SELECT id FROM worker_job_applications WHERE worker_id = $4)) RETURNING id`,
    [s.assignmentId, s.date, requestId, substituteId])).rows[0].id;
}

export async function storeRequest(pool: Pool, r: { slotId: string; date: string; herId: string }): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO ${SHIFT_CHANGE_TABLE} (id, worker_id, slot_id, on_date, kind, device_submitted_at, app_version) VALUES ($1, $2, $3, $4, 'CANCEL', now(), '1.2.3')`,
    [id, r.herId, r.slotId, r.date]);
  return id;
}

/** Everything `release` can write about this service. Equal before and after = nothing was written. */
export async function written(pool: Pool, s: ShiftScene): Promise<{ absences: unknown[]; log: unknown[]; answers: unknown[] }> {
  const rows = async (sql: string, id: string) => (await pool.query(sql, [id])).rows;
  return {
    absences: await rows(
      `SELECT a.id, a.substitute_worker_id, a.cancelled_at IS NOT NULL AS cancelled, r.reason_code
         FROM patient_itinerary_absence a JOIN patient_itinerary_substitution_request r ON r.id = a.request_id
        WHERE a.assignment_id = $1 ORDER BY a.id`, s.assignmentId),
    log: await rows(
      `SELECT kind, outgoing_worker_id, incoming_worker_id, absence_id, to_char(effective_date, 'YYYY-MM-DD') AS effective_date, reason_code, created_by
         FROM patient_itinerary_change_log WHERE contracted_service_id = $1 ORDER BY created_at, id`, s.serviceId),
    answers: await rows(`SELECT id, decision, decided_by, absence_id FROM ${SHIFT_CHANGE_TABLE} WHERE slot_id = $1 ORDER BY id`, s.slotId),
  };
}

/** The real merge: `absorbedId` goes into a new account, which is returned. `DatabaseConnection` must already use the test pool. */
export async function absorbIntoNewAccount(pool: Pool, absorbedId: string, uid: string): Promise<string> {
  const survivorId = (await pool.query<{ id: string }>(
    `INSERT INTO workers (auth_uid, email, country, status, occupation) VALUES ($1, $2, 'AR', 'REGISTERED', 'AT') RETURNING id`, [uid, `${uid}@e2e.local`])).rows[0].id;
  await new WorkerPhoneMergeService().executeSingleMerge({
    survivorId, absorbedId, phoneNormalized: 'synthetic', category: 'firebase', legalFieldExceptions: [],
    discoveredFks: await discoverWorkerFkTables(pool), audit: { source: 'manual' }, flow: 'PHONE_MERGE',
  });
  return survivorId;
}
