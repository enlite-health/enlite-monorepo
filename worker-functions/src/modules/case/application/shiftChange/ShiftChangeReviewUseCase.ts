/**
 * Coordination's side of the shift change request (spec 133, B2): the queue, and the two answers. It runs only behind the cell of the
 * routes. The country is the actor's scope, never what the screen says. The answer and its effect on the shift are ONE transaction;
 * attendance is asked over HTTP, so it is asked before that transaction opens and the situation is derived again under the lock.
 */
import type { PoolClient } from 'pg';
import { operationDateOf } from '@shared/locale/operationDate';
import {
  requireReasonCode, type ItineraryAbsenceChangeLogPort, type ItineraryAbsenceReasonCatalogPort, type ItineraryAbsenceUseCase,
} from '../ItineraryAbsenceUseCase';
import type { inPatientTransaction } from '../patientTransaction';
import type { ActorCountries } from '../PresenceReviewUseCase';
import type { PresenceReader } from '../ports/PresenceReaderPort';
import { PresenceReviewScopeError } from '../ports/PresenceReviewPorts';
import type {
  CaregiverAccountsPort, CaregiverNamesPort, HeldShift, HeldShiftPort, ShiftChangeQueueFilter, ShiftChangeQueueRow, ShiftChangeRequestPort,
} from '../ports/ShiftChangeRequestPort';
import { assertNoCheckIn } from '../todayCheckIn';
import { ServiceExitReasonInvalidError } from '../../domain/serviceExitReason';
import {
  ShiftChangeAlreadyDecidedError, ShiftChangeLapsedError, ShiftChangeNotFoundError, ShiftChangeSubstituteIsRequesterError, statusOf,
  type ShiftChangeKind, type ShiftChangeState,
} from '../../domain/shiftChangeRequest';

export interface ShiftChangeQueueItem extends ShiftChangeState {
  id: string;
  workerId: string;
  workerName: string | null;
  caseNumber: number | null;
  patientId: string;
  serviceId: string;
  onDate: string;
  startTime: string;
  endTime: string;
  kind: ShiftChangeKind;
  receivedAt: string;
  decidedAt: string | null;
}

export interface ShiftChangeQueueResult {
  country: string;
  /** The actor's countries, for the filter of the screen. */
  countries: string[];
  /** May be short, or empty, with `nextCursor` filled: only a `null` cursor means the end. */
  items: ShiftChangeQueueItem[];
  nextCursor: string | null;
}

export interface ReleaseShiftInput {
  actorUid: string;
  requestId: string;
  /** `unknown` because its absence is a 422 of the catalog, not a 400 of the edge. */
  reasonCode?: unknown;
  substituteWorkerId: string | null;
}

export interface ReleaseShiftResult {
  id: string;
  status: 'RELEASED';
  /** Attendance could not say whether she had already checked in. */
  presenceUnverified?: true;
}

export interface ShiftChangeReviewDeps {
  requests: Pick<ShiftChangeRequestPort, 'lockById' | 'queue' | 'decide'>;
  accounts: CaregiverAccountsPort;
  shifts: HeldShiftPort;
  absences: Pick<ItineraryAbsenceUseCase, 'registerWith' | 'setSubstituteWith'>;
  reasonCatalog: ItineraryAbsenceReasonCatalogPort;
  changeLog: ItineraryAbsenceChangeLogPort;
  presence: PresenceReader;
  names: CaregiverNamesPort;
  countriesOf: ActorCountries;
  runInTransaction: typeof inPatientTransaction;
  clock?: () => Date;
}

const STATUS_OF_FILTER = { open: 'OPEN', lapsed: 'LAPSED' } as const;

export class ShiftChangeReviewUseCase {
  constructor(private readonly deps: ShiftChangeReviewDeps) {}

  async queue(input: { actorUid: string; country?: string; filter: ShiftChangeQueueFilter; cursor?: string }): Promise<ShiftChangeQueueResult> {
    const { filter, cursor } = input;
    const countries = await this.scopeOf(input.actorUid);
    const country = input.country ?? countries[0];
    if (!countries.includes(country)) throw new PresenceReviewScopeError();

    const { listed, nextCursor } = await this.deps.runInTransaction(async (client) => {
      const page = await this.deps.requests.queue(client, { country, filter, cursor });
      const states = await this.statesOf(client, page.rows, this.now());
      const listed = page.rows
        .map((row, i) => ({ row, state: states[i].state }))
        .filter(({ state }) => filter === 'decided' || state.status === STATUS_OF_FILTER[filter]);
      return { listed, nextCursor: page.nextCursor };
    });
    // After the transaction: it takes its own connection, and one inside another can exhaust the pool.
    const names = await this.deps.names.workerNames([...new Set(listed.map(({ row }) => row.workerId))]);
    const items = listed.map(({ row, state }): ShiftChangeQueueItem => ({
      id: row.id, workerId: row.workerId, workerName: names.get(row.workerId) ?? null, caseNumber: row.caseNumber,
      patientId: row.patientId, serviceId: row.serviceId, onDate: row.onDate, startTime: row.startTime, endTime: row.endTime,
      kind: row.kind, receivedAt: row.receivedAt.toISOString(), ...state, decidedAt: row.decidedAt?.toISOString() ?? null,
    }));
    return { country, countries, items, nextCursor };
  }

  async decline({ actorUid, requestId }: { actorUid: string; requestId: string }): Promise<{ id: string; status: 'DECLINED' }> {
    const countries = await this.scopeOf(actorUid);
    await this.deps.runInTransaction(async (client) => {
      await this.lockOpen(client, requestId, countries, this.now());
      await this.deps.requests.decide(client, requestId, { decision: 'DECLINED', absenceId: null, decidedBy: actorUid });
    });
    return { id: requestId, status: 'DECLINED' };
  }

  async release(input: ReleaseShiftInput): Promise<ReleaseShiftResult> {
    const { actorUid, requestId, substituteWorkerId } = input;
    const reasonCode = requireReasonCode(input.reasonCode);
    const countries = await this.scopeOf(actorUid);
    const asked = this.now();
    const { row, accountIds } = await this.deps.runInTransaction(async (client) => {
      const { row } = await this.lockOpen(client, requestId, countries, asked);
      return { row, accountIds: await this.deps.accounts.accountIdsOfWorker(client, row.workerId) };
    });
    if (substituteWorkerId !== null && accountIds.includes(substituteWorkerId)) throw new ShiftChangeSubstituteIsRequesterError(requestId);

    const isToday = operationDateOf(row.country, asked) === row.onDate;
    const { unverified } = await assertNoCheckIn(
      this.deps.presence,
      isToday ? accountIds.map((workerId) => ({ slotId: row.slotId, date: row.onDate, workerId })) : [],
    );

    await this.deps.runInTransaction(async (client) => {
      const now = this.now();
      const { row, held } = await this.lockOpen(client, requestId, countries, now);
      const absenceId = await this.freeShift(client, row, held, { actorUid, reasonCode, substituteWorkerId, now });
      await this.deps.requests.decide(client, requestId, { decision: 'RELEASED', absenceId, decidedBy: actorUid });
    });
    return { id: requestId, status: 'RELEASED', ...(unverified && { presenceUnverified: true as const }) };
  }

  /** Takes her off the shift and returns the absence that did it. */
  private async freeShift(
    client: PoolClient,
    row: ShiftChangeQueueRow,
    held: HeldShift,
    { actorUid, reasonCode, substituteWorkerId, now }: { actorUid: string; reasonCode: string; substituteWorkerId: string | null; now: Date },
  ): Promise<string> {
    const { patientId, serviceId, onDate } = row;
    if (!held.isSubstitute || held.absenceId === null) {
      const { absenceId } = await this.deps.absences.registerWith(client, {
        patientId, serviceId, allocationId: held.assignmentId, date: onDate, substituteWorkerId, reasonCategory: reasonCode, actorUid, now,
      });
      return absenceId;
    }
    if ((await this.deps.reasonCatalog.findActiveByCode(client, reasonCode)) === null) throw new ServiceExitReasonInvalidError();
    await this.deps.absences.setSubstituteWith(client, { patientId, serviceId, absenceId: held.absenceId, substituteWorkerId, actorUid, now });
    // The absence keeps the titular's reason: the one of the substitute lives only here.
    await this.deps.changeLog.insert(client, {
      serviceId, kind: 'SUBSTITUTE_CANCELLED', outgoingWorkerId: row.workerId, absenceId: held.absenceId, effectiveDate: onDate, reasonCode, actorUid,
    });
    return held.absenceId;
  }

  /** Locks the request and refuses anything but `OPEN`. Another country answers exactly as an unknown id. */
  private async lockOpen(client: PoolClient, requestId: string, countries: readonly string[], now: Date): Promise<{ row: ShiftChangeQueueRow; held: HeldShift }> {
    const row = await this.deps.requests.lockById(client, requestId);
    if (!row || !countries.includes(row.country)) throw new ShiftChangeNotFoundError(requestId);
    const [{ state, held }] = await this.statesOf(client, [row], now);
    if (state.status === 'RELEASED' || state.status === 'DECLINED') throw new ShiftChangeAlreadyDecidedError(requestId);
    if (state.status !== 'OPEN' || !held) throw new ShiftChangeLapsedError(requestId);
    return { row, held };
  }

  /** One state per row. The itinerary is read only for the rows it can change: unanswered and not started. */
  private async statesOf(client: PoolClient, rows: readonly ShiftChangeQueueRow[], now: Date): Promise<Array<{ state: ShiftChangeState; held?: HeldShift }>> {
    const occurrenceOf = (r: ShiftChangeQueueRow): string => this.deps.accounts.occurrenceIdOf(r.slotId, r.onDate, r.workerId);
    const pending = rows.filter((r) => r.decision === null && r.startsAt > now);
    const days = pending.map((r) => r.onDate).sort();
    const heldById = pending.length === 0
      ? new Map<string, HeldShift>()
      : await this.deps.shifts.resolveWith(
          client,
          pending.map((r) => ({ occurrenceId: occurrenceOf(r), workerId: r.workerId })),
          { from: days[0], to: days[days.length - 1] },
        );
    return rows.map((r) => {
      const held = heldById.get(occurrenceOf(r));
      return { held, state: statusOf({ decision: r.decision, replacedAt: r.replacedAt, startsAt: r.startsAt, stillHers: held !== undefined, now }) };
    });
  }

  private async scopeOf(actorUid: string): Promise<string[]> {
    const countries = [...(await this.deps.countriesOf(actorUid))].sort();
    if (countries.length === 0) throw new PresenceReviewScopeError();
    return countries;
  }

  private now(): Date {
    return this.deps.clock?.() ?? new Date();
  }
}
