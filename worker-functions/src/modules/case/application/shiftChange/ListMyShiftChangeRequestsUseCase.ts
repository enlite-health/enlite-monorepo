/** GET /api/workers/me/shift-change-requests (spec 133, B2): her own requests in the itinerary window, with the derived status. */
import { AccountInactiveError } from '../GetWorkerItineraryUseCase';
import { inPatientTransaction } from '../patientTransaction';
import type { CaregiverItineraryPort, ShiftChangeRequestPort } from '../ports/ShiftChangeRequestPort';
import { statusOf, type ShiftChangeKind, type ShiftChangeState } from '../../domain/shiftChangeRequest';

/** Who answered is left out on purpose. */
export interface MyShiftChangeRequest extends ShiftChangeState {
  id: string;
  occurrenceId: string;
  kind: ShiftChangeKind;
  decidedAt: string | null;
}

export class ListMyShiftChangeRequestsUseCase {
  constructor(
    private readonly requests: Pick<ShiftChangeRequestPort, 'listByWorkers'>,
    private readonly itinerary: CaregiverItineraryPort,
    private readonly runInTransaction: typeof inPatientTransaction = inPatientTransaction,
  ) {}

  execute({ uid, now, today }: { uid: string; now: Date; today: string }): Promise<MyShiftChangeRequest[]> {
    return this.runInTransaction(async (client) => {
      const accountIds = await this.itinerary.accountIdsOf(client, uid);
      if (!accountIds) throw new AccountInactiveError();
      const { from, to, shifts } = await this.itinerary.windowOf(client, accountIds[0], today);
      const hers = new Set(shifts.map((s) => `${s.slotId}|${s.onDate}`));
      const stored = await this.requests.listByWorkers(client, accountIds, from, to);
      return stored.map((r) => ({
        id: r.id,
        // The id the app reads in the itinerary today, also for a request made before a merge.
        occurrenceId: this.itinerary.occurrenceIdOf(r.slotId, r.onDate, accountIds[0]),
        kind: r.kind,
        ...statusOf({ decision: r.decision, replacedAt: r.replacedAt, startsAt: r.startsAt, stillHers: hers.has(`${r.slotId}|${r.onDate}`), now }),
        decidedAt: r.decidedAt?.toISOString() ?? null,
      }));
    });
  }
}
