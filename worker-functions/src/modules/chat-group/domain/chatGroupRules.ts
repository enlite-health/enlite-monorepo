/** Who belongs to a patient's chat group (spec 134, phase 12, §4.2). Pure rules. */
import type { PatientStatus } from '@modules/case/domain/enums/PatientStatus';

export type ChatGroupAction = 'NONE' | 'SYNC' | 'CLOSE';
export type ParticipantRole = 'member' | 'staff';

export interface Participant {
  personId: string;
  role: ParticipantRole;
}

export interface ItineraryAllocation {
  /** Login uid of the provider. */
  uid: string;
  status: string;
  /** Last day worked, `YYYY-MM-DD`, inclusive; `null` = no end. A start in the future does not matter. */
  validTo: string | null;
}

/** Strategy table: a new `PatientStatus` does not compile until it is classified here. */
const ACTION_BY_STATUS: Record<PatientStatus, ChatGroupAction> = {
  SOLICITANTE: 'NONE',
  ADMISSION: 'NONE',
  PENDING_ADMISSION: 'NONE',
  ACTIVE: 'SYNC',
  ON_HOLD: 'SYNC',
  SEARCHING: 'SYNC',
  REPLACEMENT: 'SYNC',
  SUSPENDED: 'SYNC',
  ALTA: 'CLOSE',
  DISCHARGED: 'CLOSE',
};

export const SYNC_STATUSES = Object.keys(ACTION_BY_STATUS).filter((status) => ACTION_BY_STATUS[status as PatientStatus] === 'SYNC');

export const CLOSE_STATUSES = Object.keys(ACTION_BY_STATUS).filter((status) => ACTION_BY_STATUS[status as PatientStatus] === 'CLOSE');

export function actionForStatus(status: string | null): ChatGroupAction {
  return status !== null && Object.prototype.hasOwnProperty.call(ACTION_BY_STATUS, status)
    ? ACTION_BY_STATUS[status as PatientStatus]
    : 'NONE';
}

/** `true` when the patient has been in a state that keeps a group: someone who went from the funnel to discharge never was. */
export function wasEverServed(statusHistory: readonly string[]): boolean {
  return statusHistory.some((status) => actionForStatus(status) === 'SYNC');
}

export function isInItinerary(allocation: Pick<ItineraryAllocation, 'status' | 'validTo'>, today: string): boolean {
  return allocation.status === 'ACTIVE' && (allocation.validTo === null || allocation.validTo >= today);
}

/** A person in both sets is `staff`. */
export function desiredParticipants(memberIds: readonly string[], staffIds: readonly string[]): Map<string, ParticipantRole> {
  return new Map<string, ParticipantRole>([
    ...memberIds.map((id) => [id, 'member'] as const),
    ...staffIds.map((id) => [id, 'staff'] as const),
  ]);
}

/** A changed role is a removal followed by an addition, so removals must be sent first. */
export function planParticipantOrders(
  desired: ReadonlyMap<string, ParticipantRole>,
  current: readonly Participant[],
): { remove: string[]; add: Participant[] } {
  const present = new Map(current.map((p) => [p.personId, p.role]));
  return {
    remove: current.filter((p) => desired.get(p.personId) !== p.role).map((p) => p.personId),
    add: [...desired].filter(([id, role]) => present.get(id) !== role).map(([personId, role]) => ({ personId, role })),
  };
}
