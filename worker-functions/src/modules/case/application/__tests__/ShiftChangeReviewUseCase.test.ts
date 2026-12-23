/**
 * Coordination's side of the shift change request (spec 133, B2, W5): what HTTP cannot force on demand, attendance down above all.
 * The rest is proved by shift-change-requests-admin.e2e.test.ts and shift-change-requests-admin-atomicity.e2e.test.ts.
 */
import type { PoolClient } from 'pg';
import { CheckInAlreadyRegisteredError } from '../todayCheckIn';
import { PresenceUnavailableError, type PresenceStatus } from '../ports/PresenceReaderPort';
import { PresenceReviewScopeError } from '../ports/PresenceReviewPorts';
import type { HeldShift, ShiftChangeAnswer, ShiftChangeQueueRow } from '../ports/ShiftChangeRequestPort';
import { ShiftChangeReviewUseCase } from '../shiftChange/ShiftChangeReviewUseCase';
import { occurrenceIdOf } from '../../infrastructure/WorkerItineraryReader';
import { ServiceExitReasonInvalidError, ServiceExitReasonRequiredError } from '../../domain/serviceExitReason';
import {
  ShiftChangeAlreadyDecidedError, ShiftChangeLapsedError, ShiftChangeNotFoundError, ShiftChangeSubstituteIsRequesterError,
} from '../../domain/shiftChangeRequest';

const LIVE = '00000000-0000-4000-8000-000000000001';
const ABSORBED = '00000000-0000-4000-8000-000000000002';
const OTHER = '00000000-0000-4000-8000-000000000003';
const SLOT = '00000000-0000-4000-8000-0000000000aa';
const DAY = '2027-01-04';
const STARTS_AT = new Date('2027-01-04T11:00:00Z');
const SAME_DAY = new Date('2027-01-04T10:30:00Z');
const DAY_BEFORE = new Date('2027-01-03T12:00:00Z');

const row = (over: Partial<ShiftChangeQueueRow> = {}): ShiftChangeQueueRow => ({
  id: 'req', workerId: LIVE, slotId: SLOT, onDate: DAY, kind: 'CANCEL', deviceSubmittedAt: DAY_BEFORE, appVersion: '1.2.3',
  startsAt: STARTS_AT, receivedAt: DAY_BEFORE, decision: null, decidedAt: null, absenceId: null, replacedAt: null,
  patientId: 'patient', serviceId: 'service', caseNumber: 7, country: 'AR', startTime: '08:00', endTime: '12:00', ...over,
});
const TITULAR: HeldShift = { assignmentId: 'assignment', absenceId: null, isSubstitute: false };
const SUBSTITUTE: HeldShift = { assignmentId: 'assignment', absenceId: 'absence', isSubstitute: true };

interface Options {
  now?: Date[];
  /** One per read: the check before attendance, then the locked one. */
  rows?: Array<ShiftChangeQueueRow | null>;
  held?: HeldShift | null;
  presence?: (occurrenceId: string) => Promise<PresenceStatus>;
  countries?: string[];
  activeReason?: boolean;
  page?: ShiftChangeQueueRow[];
}

function build(o: Options = {}) {
  const log: string[] = [];
  const written: Array<Record<string, unknown>> = [];
  const answers: ShiftChangeAnswer[] = [];
  const rows = o.rows ?? [row()];
  const clock = o.now ?? [DAY_BEFORE];
  let reads = 0;
  let ticks = 0;
  const useCase = new ShiftChangeReviewUseCase({
    requests: {
      lockById: async () => { log.push('lock'); return rows[Math.min(reads++, rows.length - 1)]; },
      queue: async () => ({ rows: o.page ?? [], nextCursor: 'next' }),
      decide: async (_client, _id, answer) => { log.push('decide'); answers.push(answer); },
    },
    accounts: { accountIdsOfWorker: async (_client, id) => [id, ABSORBED], occurrenceIdOf },
    shifts: { resolveWith: async (_client, candidates) => new Map(o.held === null ? [] : candidates.map((c) => [c.occurrenceId, o.held ?? TITULAR])) },
    absences: {
      registerWith: async (_client, input) => {
        log.push('absence'); written.push({ ...input });
        return { absenceId: 'new-absence', allocationId: input.allocationId, date: input.date, substituteWorkerId: null, status: 'OPEN' };
      },
      setSubstituteWith: async (_client, input) => {
        log.push('substitute'); written.push({ ...input });
        return { absenceId: input.absenceId, allocationId: 'assignment', date: DAY, substituteWorkerId: input.substituteWorkerId, status: 'OPEN' };
      },
    },
    reasonCatalog: { findActiveByCode: async (_client, code) => (o.activeReason === false ? null : { code, labelEs: code, labelPt: code }) as never },
    changeLog: { insert: async (_client, input) => { log.push('change-log'); written.push({ ...input }); return { id: 'log' }; } },
    presence: { statusOf: async (id) => { log.push('presence'); return (o.presence ?? (async () => 'NONE' as const))(id); } },
    names: { workerNames: async () => new Map([[LIVE, 'Fulana Sintética']]) },
    countriesOf: async () => o.countries ?? ['AR'],
    runInTransaction: async (work) => { log.push('begin'); const out = await work({} as PoolClient); log.push('commit'); return out; },
    clock: () => clock[Math.min(ticks++, clock.length - 1)],
  });
  const release = (over: Record<string, unknown> = {}) =>
    useCase.release({ actorUid: 'coord', requestId: 'req', reasonCode: 'OTHER', substituteWorkerId: null, ...over });
  const decline = () => useCase.decline({ actorUid: 'coord', requestId: 'req' });
  return { useCase, log, written, answers, release, decline };
}

describe('release: effect and answer', () => {
  it('titular: the absence and the answer share one transaction, and a future shift does not ask attendance', async () => {
    const s = build();
    await expect(s.release()).resolves.toEqual({ id: 'req', status: 'RELEASED' });
    expect(s.log).toEqual(['begin', 'lock', 'commit', 'begin', 'lock', 'absence', 'decide', 'commit']);
    expect(s.written).toEqual([expect.objectContaining({ patientId: 'patient', serviceId: 'service', allocationId: 'assignment', date: DAY, reasonCategory: 'OTHER', substituteWorkerId: null, actorUid: 'coord' })]);
    expect(s.answers).toEqual([{ decision: 'RELEASED', absenceId: 'new-absence', decidedBy: 'coord' }]);
  });

  it('substitute: leaves the open absence, and the reason goes only to the change log', async () => {
    const s = build({ held: SUBSTITUTE });
    await s.release({ substituteWorkerId: OTHER });
    expect(s.log.slice(3)).toEqual(['begin', 'lock', 'substitute', 'change-log', 'decide', 'commit']);
    expect(s.written).toEqual([
      expect.objectContaining({ absenceId: 'absence', substituteWorkerId: OTHER }),
      { serviceId: 'service', kind: 'SUBSTITUTE_CANCELLED', outgoingWorkerId: LIVE, absenceId: 'absence', effectiveDate: DAY, reasonCode: 'OTHER', actorUid: 'coord' },
    ]);
    expect(s.answers).toEqual([{ decision: 'RELEASED', absenceId: 'absence', decidedBy: 'coord' }]);
  });

  it('substitute with a reason outside the catalog: refused before any write', async () => {
    const s = build({ held: SUBSTITUTE, activeReason: false });
    await expect(s.release()).rejects.toBeInstanceOf(ServiceExitReasonInvalidError);
    expect([s.written, s.answers]).toEqual([[], []]);
  });

  it('no reason: refused before any read', async () => {
    const s = build();
    await expect(s.release({ reasonCode: undefined })).rejects.toBeInstanceOf(ServiceExitReasonRequiredError);
    expect(s.log).toEqual([]);
  });

  it.each([['her own account', LIVE], ['an account she absorbed', ABSORBED]])('refuses %s as the substitute, titular or substitute', async (_name, substituteWorkerId) => {
    for (const held of [TITULAR, SUBSTITUTE]) {
      const s = build({ held });
      await expect(s.release({ substituteWorkerId })).rejects.toBeInstanceOf(ShiftChangeSubstituteIsRequesterError);
      expect([s.written, s.answers]).toEqual([[], []]);
    }
  });
});

describe('release: attendance of a shift of today', () => {
  it('is asked outside the transactions, for every account she had', async () => {
    const asked: string[] = [];
    const s = build({ now: [SAME_DAY], presence: async (id) => { asked.push(id); return 'NONE'; } });
    await expect(s.release()).resolves.toEqual({ id: 'req', status: 'RELEASED' });
    expect(s.log).toEqual(['begin', 'lock', 'commit', 'presence', 'presence', 'begin', 'lock', 'absence', 'decide', 'commit']);
    expect(asked).toEqual([LIVE, ABSORBED].map((id) => occurrenceIdOf(SLOT, DAY, id)));
  });

  it.each(['OPEN', 'CLOSED', 'CLOSED_DECLARED'] as const)('%s in the absorbed account refuses and writes nothing', async (status) => {
    const s = build({ now: [SAME_DAY], presence: async (id) => (id === occurrenceIdOf(SLOT, DAY, ABSORBED) ? status : 'NONE') });
    await expect(s.release()).rejects.toBeInstanceOf(CheckInAlreadyRegisteredError);
    expect([s.written, s.answers]).toEqual([[], []]);
  });

  it.each(['timeout', 'resposta_invalida'])('attendance down or with an unknown status (%s): releases and says it was not verified', async (reason) => {
    for (const held of [TITULAR, SUBSTITUTE]) {
      const s = build({ now: [SAME_DAY], held, presence: async () => { throw new PresenceUnavailableError(reason); } });
      await expect(s.release()).resolves.toEqual({ id: 'req', status: 'RELEASED', presenceUnverified: true });
      expect(s.answers).toHaveLength(1);
    }
  });
});

describe('only an OPEN request is answered', () => {
  it.each([
    ['started', { now: [STARTS_AT] }, ShiftChangeLapsedError],
    ['replaced', { rows: [row({ replacedAt: DAY_BEFORE })] }, ShiftChangeLapsedError],
    ['no longer hers', { held: null }, ShiftChangeLapsedError],
    ['already answered', { rows: [row({ decision: 'DECLINED' as const })] }, ShiftChangeAlreadyDecidedError],
    ['unknown', { rows: [null] }, ShiftChangeNotFoundError],
    ['of another country', { rows: [row({ country: 'BR' })] }, ShiftChangeNotFoundError],
    ['no country in the scope', { countries: [] }, PresenceReviewScopeError],
  ])('%s: both answers are refused and nothing is written', async (_name, options, error) => {
    for (const answer of ['release', 'decline'] as const) {
      const s = build(options as Options);
      await expect(s[answer]()).rejects.toBeInstanceOf(error);
      expect([s.written, s.answers]).toEqual([[], []]);
    }
  });

  it('the shift starts, or someone answers, while attendance is asked: the locked read refuses', async () => {
    const started = build({ now: [SAME_DAY, STARTS_AT] });
    await expect(started.release()).rejects.toBeInstanceOf(ShiftChangeLapsedError);
    const answered = build({ rows: [row(), row({ decision: 'DECLINED' })] });
    await expect(answered.release()).rejects.toBeInstanceOf(ShiftChangeAlreadyDecidedError);
    expect([started.written, started.answers, answered.written, answered.answers]).toEqual([[], [], [], []]);
  });

  it('decline writes only the answer and never asks attendance', async () => {
    const s = build({ now: [SAME_DAY] });
    await expect(s.decline()).resolves.toEqual({ id: 'req', status: 'DECLINED' });
    expect(s.log).toEqual(['begin', 'lock', 'decide', 'commit']);
    expect(s.answers).toEqual([{ decision: 'DECLINED', absenceId: null, decidedBy: 'coord' }]);
  });
});

describe('queue', () => {
  it('keeps the cursor of what was read even when nothing is of the filter', async () => {
    const s = build({ page: [row()], held: null });
    await expect(s.useCase.queue({ actorUid: 'coord', filter: 'open' })).resolves.toEqual({ country: 'AR', countries: ['AR'], items: [], nextCursor: 'next' });
    const lapsed = await s.useCase.queue({ actorUid: 'coord', filter: 'lapsed' });
    expect(lapsed.items).toEqual([expect.objectContaining({ id: 'req', status: 'LAPSED', lapsedCause: 'SHIFT_NO_LONGER_HERS', workerName: 'Fulana Sintética' })]);
  });

  it('a country outside the scope is refused', async () => {
    await expect(build().useCase.queue({ actorUid: 'coord', filter: 'open', country: 'BR' })).rejects.toBeInstanceOf(PresenceReviewScopeError);
  });
});
