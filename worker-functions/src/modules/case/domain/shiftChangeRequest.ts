/**
 * The caregiver's request about a shift that has not started (spec 133, B2). Its situation is derived, never stored. Pure, no I/O.
 */
export type ShiftChangeKind = 'TIME' | 'CANCEL' | 'OTHER';
export type ShiftChangeDecision = 'RELEASED' | 'DECLINED';
export type ShiftChangeStatus = 'OPEN' | 'LAPSED' | ShiftChangeDecision;
export type ShiftChangeLapsedCause = 'REPLACED' | 'SHIFT_STARTED' | 'SHIFT_NO_LONGER_HERS';

export interface ShiftChangeStateInput {
  decision: ShiftChangeDecision | null;
  replacedAt: Date | null;
  startsAt: Date;
  /** The occurrence is still in her itinerary. */
  stillHers: boolean;
  now: Date;
}

export interface ShiftChangeState {
  status: ShiftChangeStatus;
  lapsedCause: ShiftChangeLapsedCause | null;
}

const lapsed = (lapsedCause: ShiftChangeLapsedCause): ShiftChangeState => ({ status: 'LAPSED', lapsedCause });

/** The order is the rule: an answer is final, then replacement, then time, then ownership (the only one that can revert). */
export function statusOf({ decision, replacedAt, startsAt, stillHers, now }: ShiftChangeStateInput): ShiftChangeState {
  if (decision) return { status: decision, lapsedCause: null };
  if (replacedAt) return lapsed('REPLACED');
  if (now >= startsAt) return lapsed('SHIFT_STARTED');
  if (!stillHers) return lapsed('SHIFT_NO_LONGER_HERS');
  return { status: 'OPEN', lapsedCause: null };
}

/** Refused only if she asked after the start: a request queued offline before it is still kept. `min` caps a device clock that runs ahead. */
export function isWindowClosed(deviceSubmittedAt: Date, now: Date, startsAt: Date): boolean {
  return Math.min(deviceSubmittedAt.getTime(), now.getTime()) >= startsAt.getTime();
}

/** Same content = same shift and kind. The stored side has one occurrence id per account of hers, because a merge changes the id. */
export function sameRequest(
  incoming: { occurrenceId: string; kind: ShiftChangeKind },
  stored: { occurrenceIds: readonly string[]; kind: ShiftChangeKind },
): boolean {
  return incoming.kind === stored.kind && stored.occurrenceIds.includes(incoming.occurrenceId);
}

/** Refusals carry the request id only: nothing about the person or the shift reaches a log. */
abstract class ShiftChangeError extends Error {
  constructor(readonly requestId: string) {
    super(`${new.target.name}: ${requestId}`);
    this.name = new.target.name;
  }
}

/** 409 `shift_change_request_conflict`: same id with another content, or another person's id. */
export class ShiftChangeConflictError extends ShiftChangeError {}
/** 422 `occurrence_unknown`: the shift is not in her itinerary, or was already cancelled. */
export class ShiftChangeOccurrenceUnknownError extends ShiftChangeError {}
/** 422 `shift_change_window_closed`: the shift had already started when she asked. */
export class ShiftChangeWindowClosedError extends ShiftChangeError {}
/** 404: unknown, or outside the actor's country scope. */
export class ShiftChangeNotFoundError extends ShiftChangeError {}
/** 409 `shift_change_already_decided`. */
export class ShiftChangeAlreadyDecidedError extends ShiftChangeError {}
/** 409 `shift_change_request_lapsed`. */
export class ShiftChangeLapsedError extends ShiftChangeError {}
/** 422 `substitute_is_requester`: the caregiver being released cannot be the one who covers the shift. */
export class ShiftChangeSubstituteIsRequesterError extends ShiftChangeError {}
