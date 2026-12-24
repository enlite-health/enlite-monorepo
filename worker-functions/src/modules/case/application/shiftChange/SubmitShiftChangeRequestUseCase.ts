/**
 * PUT /api/workers/me/shift-change-requests/:requestId (spec 133, B2). The identity comes only from the token's uid.
 * Order is the rule: account, resend, shift, deadline, write. A resend never becomes a refusal because time passed or the shift left.
 */
import type { PoolClient } from 'pg';
import { AccountInactiveError } from '../GetWorkerItineraryUseCase';
import { inPatientTransaction } from '../patientTransaction';
import {
  ConcurrentShiftChangeError, DuplicateShiftChangeIdError,
  type CaregiverItineraryPort, type ShiftChangeRequestPort,
} from '../ports/ShiftChangeRequestPort';
import {
  isWindowClosed, sameRequest, ShiftChangeConflictError, ShiftChangeOccurrenceUnknownError, ShiftChangeWindowClosedError,
  type ShiftChangeKind,
} from '../../domain/shiftChangeRequest';

export interface SubmitShiftChangeInput {
  uid: string;
  requestId: string;
  occurrenceId: string;
  kind: ShiftChangeKind;
  deviceSubmittedAt: Date;
  appVersion: string;
  now: Date;
  /** Civil date of the operation, the one the itinerary window is built from. */
  today: string;
}

export type SubmitShiftChangeOutcome = 'created' | 'replayed';

export class SubmitShiftChangeRequestUseCase {
  constructor(
    private readonly requests: Pick<ShiftChangeRequestPort, 'findById' | 'replaceAndInsert'>,
    private readonly itinerary: CaregiverItineraryPort,
    private readonly runInTransaction: typeof inPatientTransaction = inPatientTransaction,
  ) {}

  /** Each race gets one new transaction, because the one that hit the constraint is aborted. */
  async execute(input: SubmitShiftChangeInput): Promise<SubmitShiftChangeOutcome> {
    let duplicated = false;
    let raced = false;
    for (;;) {
      try {
        return await this.runInTransaction((client) => this.submit(client, input));
      } catch (err) {
        if (err instanceof DuplicateShiftChangeIdError) {
          // Taken twice and still not visible to her: the id belongs to someone out of her reach.
          if (duplicated) throw new ShiftChangeConflictError(input.requestId);
          duplicated = true;
        } else if (err instanceof ConcurrentShiftChangeError && !raced) {
          raced = true;
        } else {
          throw err;
        }
      }
    }
  }

  private async submit(client: PoolClient, input: SubmitShiftChangeInput): Promise<SubmitShiftChangeOutcome> {
    const { requestId, occurrenceId, kind, deviceSubmittedAt, appVersion, now } = input;
    const accountIds = await this.itinerary.accountIdsOf(client, input.uid);
    if (!accountIds) throw new AccountInactiveError();
    // The occurrence id depends on the account id, so a merge changes it: the app may still hold the old one.
    const occurrenceIdsOf = (shift: { slotId: string; onDate: string }): string[] =>
      accountIds.map((id) => this.itinerary.occurrenceIdOf(shift.slotId, shift.onDate, id));

    const stored = await this.requests.findById(client, requestId);
    if (stored) {
      const hers = accountIds.includes(stored.workerId);
      if (!hers || !sameRequest({ occurrenceId, kind }, { occurrenceIds: occurrenceIdsOf(stored), kind: stored.kind })) {
        throw new ShiftChangeConflictError(requestId);
      }
      return 'replayed';
    }

    const { shifts } = await this.itinerary.windowOf(client, accountIds[0], input.today);
    const shift = shifts.find((s) => occurrenceIdsOf(s).includes(occurrenceId));
    if (!shift) throw new ShiftChangeOccurrenceUnknownError(requestId);
    if (isWindowClosed(deviceSubmittedAt, now, shift.startsAt)) throw new ShiftChangeWindowClosedError(requestId);

    await this.requests.replaceAndInsert(
      client,
      { id: requestId, workerId: accountIds[0], slotId: shift.slotId, onDate: shift.onDate, kind, deviceSubmittedAt, appVersion },
      accountIds,
    );
    return 'created';
  }
}
