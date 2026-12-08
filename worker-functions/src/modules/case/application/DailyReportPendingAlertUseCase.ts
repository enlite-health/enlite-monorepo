/**
 * DailyReportPendingAlertUseCase — o alerta à coordenação do INFORME PENDENTE (change reporte-diario-pendente-om-cifra, D840/DC-3). Agendador PRÓPRIO.
 *
 * Candidato = saída fechada nas últimas `lookbackHours` (`ClosedPresenceReader`, dono: attendance) ∩ itinerário (`ShiftDirectory`). Descarta `isTest` ANTES
 * de qualquer outra coisa (worker OU paciente, D664: nenhuma chamada a existência, recipients, store ou canal). A situação vem de `reportStatusOf` (um
 * dono, T024): só `PENDING` alerta; `SUBMITTED`, `WITHIN_GRACE`, `EXPIRED` e `NOT_CLOSED` não. Idempotência no banco: `coordination_alert` UNIQUE
 * (`DAILY_REPORT_PENDING`, occurrence_id). Entrega e falhas como o alerta de presença: in-app NA transação que grava o alerta; e-mail DEPOIS do commit
 * com reivindicação `SENDING`; zero destinatários = `failures++` + `reportError` e NADA gravado; attendance fora = a exceção sobe (500, o Scheduler re-tenta).
 *
 * `dryRun`: calcula e devolve os contadores, SEM resolver destinatário, gravar alerta nem chamar canal (prova em prd sem tocar canal real).
 * Log SÓ códigos e contagens: nunca uid, e-mail, nome, ids de turno.
 */
import { reportError } from '@shared/logging';
import { operationDateOf } from '@shared/locale/operationDate';
import { reportStatusOf } from '../domain/DailyReport';
import type {
  AlertRecipient, AlertRecipientResolver, AlertToDeliver, ClosedPresenceReader, CoordinationAlertChannel, CoordinationAlertStore, DailyReportExistence,
  ShiftDirectory, ShiftFacts,
} from './ports/CoordinationAlertPorts';
import { dailyReportPendingAlertConfigFromEnv, type DailyReportPendingAlertConfig } from './dailyReportPendingAlertConfig';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** O país do Scheduler: a data civil da janela de busca (mesmo critério do alerta de presença). */
const SCHEDULER_COUNTRY = 'AR';
const KIND = 'DAILY_REPORT_PENDING' as const;

export interface DailyReportPendingAlertResult {
  dryRun: boolean;
  /** Saídas fechadas lidas do attendance na janela. */
  candidates: number;
  /** Sem ocorrência no itinerário: não geram alerta. */
  unresolved: number;
  skippedTest: number;
  submitted: number;
  withinGrace: number;
  expired: number;
  /** Situação PENDING (com `dryRun`, é só o tamanho do atraso; nada é gravado). */
  pending: number;
  alerted: number;
  alreadyAlerted: number;
  inAppDelivered: number;
  emailsSent: number;
  emailsSkipped: number;
  emailsFailed: number;
  failures: number;
}

const dateOf = (d: Date): string => operationDateOf(SCHEDULER_COUNTRY, d);
const guardKey = (g: { workerId: string; slotId: string; onDate: string }): string => `${g.workerId}|${g.slotId}|${g.onDate}`;

export class DailyReportPendingAlertUseCase {
  constructor(
    private readonly attendance: ClosedPresenceReader,
    private readonly directory: ShiftDirectory,
    private readonly existence: DailyReportExistence,
    private readonly recipients: AlertRecipientResolver,
    private readonly store: CoordinationAlertStore,
    private readonly inApp: CoordinationAlertChannel,
    private readonly email: CoordinationAlertChannel,
    private readonly config: DailyReportPendingAlertConfig = dailyReportPendingAlertConfigFromEnv(),
  ) {}

  async execute(input: { now: Date; dryRun?: boolean }): Promise<DailyReportPendingAlertResult> {
    const { now } = input;
    const dryRun = input.dryRun === true;
    const result: DailyReportPendingAlertResult = {
      dryRun, candidates: 0, unresolved: 0, skippedTest: 0, submitted: 0, withinGrace: 0, expired: 0, pending: 0,
      alerted: 0, alreadyAlerted: 0, inAppDelivered: 0, emailsSent: 0, emailsSkipped: 0, emailsFailed: 0, failures: 0,
    };

    const since = new Date(now.getTime() - this.config.lookbackHours * HOUR_MS);
    const closed = await this.attendance.closedSince(since);
    result.candidates = closed.length;
    if (closed.length === 0) return result;

    const shifts = await this.directory.resolve(closed.map((c) => ({ occurrenceId: c.occurrenceId, workerId: c.workerId })), {
      from: dateOf(new Date(since.getTime() - DAY_MS)),
      to: dateOf(new Date(now.getTime() + DAY_MS)),
    });

    const real: Array<{ closedAt: Date | null; shift: ShiftFacts }> = [];
    for (const c of closed) {
      const shift = shifts.get(c.occurrenceId);
      if (!shift) { result.unresolved++; continue; }
      if (shift.isTest) { result.skippedTest++; continue; } // 1ª regra: nenhuma chamada além deste ponto para turno de teste
      real.push({ closedAt: c.closedAt ? new Date(c.closedAt) : null, shift });
    }
    if (real.length === 0) return result;

    const submitted = await this.existence.submittedKeys(real.map((r) => r.shift));
    const due: ShiftFacts[] = [];
    for (const r of real) {
      const status = reportStatusOf({ closedAt: r.closedAt, guardEndsAt: new Date(r.shift.endsAt), now, submitted: submitted.has(guardKey(r.shift)) });
      if (status === 'SUBMITTED') result.submitted++;
      else if (status === 'WITHIN_GRACE') result.withinGrace++;
      else if (status === 'EXPIRED') result.expired++;
      else if (status === 'PENDING') { result.pending++; due.push(r.shift); }
    }
    if (dryRun || due.length === 0) return result;

    const everyone = await this.recipients.resolve();
    for (const shift of due) await this.alertOne(shift, everyone, result);
    return result;
  }

  private async alertOne(shift: ShiftFacts, everyone: readonly AlertRecipient[], result: DailyReportPendingAlertResult): Promise<void> {
    const recipients = everyone.filter((r) => r.countries.includes(shift.country));
    if (recipients.length === 0) {
      result.failures++;
      reportError(new Error('daily_report_pending_alert: zero destinatarios'), { source: 'DailyReportPendingAlertUseCase:recipients', kind: KIND, country: shift.country });
      return;
    }

    let alertId: string | null;
    try {
      alertId = await this.store.inTransaction(async (tx) => {
        const id = await tx.insertAlertIfAbsent(KIND, shift.occurrenceId);
        if (id === null) return null;
        const alert: AlertToDeliver = { alertId: id, kind: KIND, shift };
        for (const recipient of recipients) {
          const delivered = await this.inApp.deliver(alert, recipient, tx.handle);
          await tx.recordDelivery({ alertId: id, recipientUid: recipient.uid, channel: 'IN_APP', status: delivered.status, notificationEventId: delivered.notificationEventId });
          await tx.recordDelivery({ alertId: id, recipientUid: recipient.uid, channel: 'EMAIL', status: 'PENDING' });
        }
        return id;
      });
    } catch (err) {
      result.failures++;
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'DailyReportPendingAlertUseCase:alert', kind: KIND });
      return;
    }
    if (alertId === null) {
      result.alreadyAlerted++;
      return;
    }
    result.alerted++;
    result.inAppDelivered += recipients.length;

    const alert: AlertToDeliver = { alertId, kind: KIND, shift };
    for (const recipient of recipients) await this.sendEmail(alert, recipient, result);
  }

  /** Depois do commit: reivindica a entrega (`SENDING`), envia e grava o resultado. Nada aqui desfaz a in-app. */
  private async sendEmail(alert: AlertToDeliver, recipient: AlertRecipient, result: DailyReportPendingAlertResult): Promise<void> {
    try {
      if (!(await this.store.claimDelivery(alert.alertId, recipient.uid, 'EMAIL'))) return; // outra execução reivindicou: ela envia
      const outcome = await this.email.deliver(alert, recipient);
      if (outcome.status === 'SENT') result.emailsSent++;
      else if (outcome.status === 'FAILED') result.emailsFailed++;
      else result.emailsSkipped++;
      await this.store.markDelivery(alert.alertId, recipient.uid, 'EMAIL', outcome);
    } catch (err) {
      result.failures++;
      reportError(err instanceof Error ? err : new Error(String(err)), { source: 'DailyReportPendingAlertUseCase:email', kind: alert.kind });
    }
  }
}
