/**
 * DailyReportPendingAlertUseCase (D840/DC-3..DC-6) — portas com dublês, nenhum canal real. O store fake modela a UNIQUE (kind, occurrence_id) do banco
 * (a prova contra Postgres real: `tests/repo/CoordinationAlertStore.repo.test.ts` e o e2e HTTP). Texto de teste: só ids sintéticos.
 */
const mockReportError = jest.fn();
jest.mock('@shared/logging', () => ({ logger: { info: jest.fn(), warn: jest.fn() }, reportError: (...a: unknown[]) => mockReportError(...a) }));

import { DailyReportPendingAlertUseCase } from '../DailyReportPendingAlertUseCase';
import { PENDING_AFTER_CLOSE_HOURS, ReportDue } from '../../domain/DailyReport';
import type {
  AlertRecipient, AlertToDeliver, AlertTransaction, ClosedPresenceReader, ClosedPresenceRecord, CoordinationAlertChannel, CoordinationAlertKind,
  CoordinationAlertStore, DeliveryChannelCode, DeliveryOutcome, DeliveryStatus, ShiftFacts,
} from '../ports/CoordinationAlertPorts';

const OCC = '11111111-1111-4111-8111-111111111111';
const SLOT = '22222222-2222-4222-8222-222222222222';
const WORKER = '33333333-3333-4333-8333-333333333333';
const SERVICE = '44444444-4444-4444-8444-444444444444';
const PATIENT = '55555555-5555-4555-8555-555555555555';
const HOUR = 3_600_000;
const ENDS_AT = '2026-11-25T19:00:00Z';
const CLOSED_AT = new Date(Date.parse(ENDS_AT) + 10 * 60_000); // saída 10 min depois do fim da guarda
const PENDING_AT = new Date(CLOSED_AT.getTime() + PENDING_AFTER_CLOSE_HOURS * HOUR);
const ACCEPT_UNTIL = ReportDue.of(new Date(ENDS_AT)).acceptUntil;
const CFG = { lookbackHours: 48 };

const shift = (over: Partial<ShiftFacts> = {}): ShiftFacts => ({
  occurrenceId: OCC, slotId: SLOT, onDate: '2026-11-25', workerId: WORKER, serviceId: SERVICE, patientId: PATIENT, country: 'AR',
  startsAt: '2026-11-25T11:00:00Z', endsAt: ENDS_AT, startTime: '08:00', endTime: '16:00', isTest: false, ...over,
});
const closed = (over: Partial<ClosedPresenceRecord> = {}): ClosedPresenceRecord => ({
  occurrenceId: OCC, workerId: WORKER, slotId: SLOT, onDate: '2026-11-25', closedAt: CLOSED_AT.toISOString(), exitSource: 'APP', ...over,
});
const key = `${WORKER}|${SLOT}|2026-11-25`;

class FakeStore implements CoordinationAlertStore {
  alerts = new Map<string, { id: string; kind: CoordinationAlertKind; occurrenceId: string }>();
  deliveries: Array<{ alertId: string; recipientUid: string; channel: DeliveryChannelCode; status: DeliveryStatus }> = [];
  txCalls = 0;
  async inTransaction<T>(work: (tx: AlertTransaction) => Promise<T>): Promise<T> {
    this.txCalls++;
    return work({
      handle: { fakeClient: true },
      insertAlertIfAbsent: async (kind, occurrenceId) => {
        const k = `${kind}|${occurrenceId}`;
        if (this.alerts.has(k)) return null;
        const id = `alert-${this.alerts.size + 1}`;
        this.alerts.set(k, { id, kind, occurrenceId });
        return id;
      },
      recordDelivery: async (row) => { this.deliveries.push({ alertId: row.alertId, recipientUid: row.recipientUid, channel: row.channel, status: row.status }); },
    });
  }
  async claimDelivery(alertId: string, uid: string, channel: DeliveryChannelCode): Promise<boolean> {
    const d = this.deliveries.find((x) => x.alertId === alertId && x.recipientUid === uid && x.channel === channel);
    if (!d || d.status !== 'PENDING') return false;
    d.status = 'SENDING';
    return true;
  }
  async markDelivery(alertId: string, uid: string, channel: DeliveryChannelCode, o: DeliveryOutcome): Promise<void> {
    const d = this.deliveries.find((x) => x.alertId === alertId && x.recipientUid === uid && x.channel === channel)!;
    d.status = o.status;
  }
}

function channel(code: DeliveryChannelCode) {
  const calls: Array<{ alert: AlertToDeliver }> = [];
  let seq = 0;
  const ch: CoordinationAlertChannel = {
    channel: code,
    deliver: async (alert) => { calls.push({ alert }); return code === 'IN_APP' ? { status: 'SENT', notificationEventId: `evt-${++seq}` } : { status: 'SENT' }; },
  };
  return { ch, calls };
}

function build(opts: { closed?: ClosedPresenceRecord[]; shifts?: ShiftFacts[]; submitted?: string[]; recipients?: AlertRecipient[] } = {}) {
  const store = new FakeStore();
  const attendance: ClosedPresenceReader = { closedSince: jest.fn(async () => opts.closed ?? [closed()]) };
  const directory = { resolve: jest.fn(async () => new Map((opts.shifts ?? [shift()]).map((s) => [s.occurrenceId, s]))) };
  const existence = { submittedKeys: jest.fn(async () => new Set(opts.submitted ?? [])) };
  const recipients = { resolve: jest.fn(async () => opts.recipients ?? [{ uid: 'coord-1', email: 'c1@example.test', countries: ['AR'] }]) };
  const inApp = channel('IN_APP');
  const email = channel('EMAIL');
  const uc = new DailyReportPendingAlertUseCase(attendance, directory, existence, recipients, store, inApp.ch, email.ch, CFG);
  return { uc, store, attendance, directory, existence, recipients, inApp, email };
}

describe('DailyReportPendingAlertUseCase', () => {
  beforeEach(() => jest.clearAllMocks());

  it('PENDING (saída + 4 h exata, sem informe) → 1 alerta DAILY_REPORT_PENDING, in-app na tx do alerta e e-mail depois', async () => {
    const t = build();
    const r = await t.uc.execute({ now: PENDING_AT });
    expect([r.candidates, r.pending, r.alerted, r.inAppDelivered, r.emailsSent, r.failures]).toEqual([1, 1, 1, 1, 1, 0]);
    expect([...t.store.alerts.values()].map((a) => a.kind)).toEqual(['DAILY_REPORT_PENDING']);
    expect(t.inApp.calls[0].alert.kind).toBe('DAILY_REPORT_PENDING');
    expect(t.store.deliveries.map((d) => [d.channel, d.status])).toEqual([['IN_APP', 'SENT'], ['EMAIL', 'SENT']]);
    expect(t.attendance.closedSince).toHaveBeenCalledWith(new Date(PENDING_AT.getTime() - 48 * HOUR));
  });

  it.each([
    ['WITHIN_GRACE (saída + 4 h − 1 ms)', { now: new Date(PENDING_AT.getTime() - 1) }, 'withinGrace'],
    ['SUBMITTED (o informe já existe)', { now: PENDING_AT, submitted: [key] }, 'submitted'],
    ['EXPIRED (depois de acceptUntil)', { now: new Date(ACCEPT_UNTIL.getTime() + 1) }, 'expired'],
  ] as const)('%s → 0 alertas, contado na faixa certa', async (_n, c, campo) => {
    const t = build({ submitted: 'submitted' in c ? [...c.submitted] : [] });
    const r = await t.uc.execute({ now: c.now });
    expect([r.alerted, r.pending, r[campo], t.store.alerts.size, t.inApp.calls.length, t.recipients.resolve.mock.calls.length]).toEqual([0, 0, 1, 0, 0, 0]);
  });

  it('exatamente acceptUntil → ainda PENDING (alerta)', async () => {
    const r = await build().uc.execute({ now: ACCEPT_UNTIL });
    expect([r.pending, r.expired, r.alerted]).toEqual([1, 0, 1]);
  });

  it('NOT_CLOSED (saída sem instante, fora do contrato) → não alerta e não conta em nenhuma faixa', async () => {
    const t = build({ closed: [closed({ closedAt: null as never })] });
    const r = await t.uc.execute({ now: PENDING_AT });
    expect([r.alerted, r.pending, r.submitted, r.withinGrace, r.expired, t.store.alerts.size]).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('is_test (worker OU paciente) → descartado ANTES de tudo: nenhuma chamada a existência, recipients, store ou canal', async () => {
    const t = build({ shifts: [shift({ isTest: true })] });
    const r = await t.uc.execute({ now: PENDING_AT });
    expect([r.alerted, r.skippedTest]).toEqual([0, 1]);
    expect(t.existence.submittedKeys).not.toHaveBeenCalled();
    expect(t.recipients.resolve).not.toHaveBeenCalled();
    expect(t.store.txCalls).toBe(0);
    expect([t.inApp.calls.length, t.email.calls.length]).toEqual([0, 0]);
  });

  it('2ª execução → alreadyAlerted: continua 1 alerta e nenhuma 2ª entrega', async () => {
    const t = build();
    await t.uc.execute({ now: PENDING_AT });
    const again = await t.uc.execute({ now: new Date(PENDING_AT.getTime() + 15 * 60_000) });
    expect([again.alerted, again.alreadyAlerted]).toEqual([0, 1]);
    expect(t.store.alerts.size).toBe(1);
    expect([t.inApp.calls.length, t.email.calls.length]).toEqual([1, 1]);
  });

  it('dryRun → conta o pendente, mas 0 chamadas a recipients, store e canais', async () => {
    const t = build();
    const r = await t.uc.execute({ now: PENDING_AT, dryRun: true });
    expect([r.dryRun, r.pending, r.alerted]).toEqual([true, 1, 0]);
    expect(t.recipients.resolve).not.toHaveBeenCalled();
    expect(t.store.txCalls).toBe(0);
    expect([t.inApp.calls.length, t.email.calls.length]).toEqual([0, 0]);
  });

  it('attendance fora do ar → a exceção sobe (500, o Scheduler re-tenta)', async () => {
    const t = build();
    (t.attendance.closedSince as jest.Mock).mockRejectedValueOnce(new Error('presence_unavailable:timeout'));
    await expect(t.uc.execute({ now: PENDING_AT })).rejects.toThrow('presence_unavailable');
  });

  it('zero destinatários no país → failures++ + reportError e NADA gravado (a próxima execução tenta de novo)', async () => {
    const t = build({ recipients: [{ uid: 'br-1', email: null, countries: ['BR'] }] });
    const r = await t.uc.execute({ now: PENDING_AT });
    expect([r.alerted, r.failures, t.store.alerts.size, t.inApp.calls.length]).toEqual([0, 1, 0, 0]);
    expect(mockReportError).toHaveBeenCalledTimes(1);
  });

  it('ocorrência fora do itinerário → unresolved, sem alerta', async () => {
    const r = await build({ shifts: [] }).uc.execute({ now: PENDING_AT });
    expect([r.unresolved, r.alerted]).toEqual([1, 0]);
  });

  it('o resultado carrega só contagens (nenhum id, uid ou e-mail)', async () => {
    const t = build();
    const r = await t.uc.execute({ now: PENDING_AT });
    const wire = JSON.stringify(r);
    for (const proibido of [OCC, WORKER, PATIENT, 'coord-1', 'c1@example.test']) expect(wire).not.toContain(proibido);
    expect(Object.values(r).every((v) => typeof v === 'number' || typeof v === 'boolean')).toBe(true);
  });
});
