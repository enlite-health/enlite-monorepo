import { Request, Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { logger, reportError } from '@shared/logging';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { DailyReportPendingAlertUseCase, type DailyReportPendingAlertResult } from '../../application/DailyReportPendingAlertUseCase';
import { HttpAttendancePresenceAlertReader } from '../../infrastructure/HttpAttendancePresenceAlertReader';
import { ItineraryShiftDirectory } from '../../infrastructure/ItineraryShiftDirectory';
import { PgDailyReportExistence } from '../../infrastructure/PgDailyReportExistence';
import { DailyReportPendingRecipients } from '../../infrastructure/DailyReportPendingRecipients';
import { PgCoordinationAlertStore } from '../../infrastructure/PgCoordinationAlertStore';
import { InAppCoordinationAlertChannel } from '../../infrastructure/InAppCoordinationAlertChannel';
import { EmailCoordinationAlertChannel } from '../../infrastructure/EmailCoordinationAlertChannel';

/** Composição real (adapters de produção). Só aqui os adapters encontram o caso de uso. */
export function buildDailyReportPendingAlertUseCase(pool: Pool = DatabaseConnection.getInstance().getPool()): DailyReportPendingAlertUseCase {
  return new DailyReportPendingAlertUseCase(
    new HttpAttendancePresenceAlertReader(),
    new ItineraryShiftDirectory(pool),
    new PgDailyReportExistence(pool),
    new DailyReportPendingRecipients(pool),
    new PgCoordinationAlertStore(pool),
    new InAppCoordinationAlertChannel(),
    new EmailCoordinationAlertChannel(),
  );
}

/** Corpo opcional: só `dryRun` (calcula e devolve contadores, sem recipients, sem gravar, sem canal). Qualquer outra chave é 400. */
const bodySchema = z.object({ dryRun: z.boolean().optional() }).strict();

/** O corpo da resposta: SÓ contagens e o flag `dryRun` (sem id de turno, uid, e-mail ou nome). */
export function summarizeDailyReportPending(r: DailyReportPendingAlertResult): Record<string, number | boolean> {
  return { ...r };
}

/**
 * POST /api/internal/daily-report/pending-alerts (change reporte-diario-pendente-om-cifra, D840/DC-6) — agendador PRÓPRIO atrás de `internalAuthMiddleware`
 * (`X-Internal-Secret`) e `systemContextMiddleware('job:daily-report-pending-alerts')` no `app.use`. O instante é capturado UMA vez aqui. Idempotente
 * (UNIQUE por turno). Erro isolado de um alerta é contado em `failures`; attendance fora do ar ou erro fora disso = 500 (o Scheduler re-tenta).
 */
export class DailyReportPendingAlertsInternalController {
  private alertsMemo?: Pick<DailyReportPendingAlertUseCase, 'execute'>;

  /** Sem `alerts` a composição real é montada na 1ª chamada (nunca no import do `index.ts`: não toca pool nem credencial no boot). */
  constructor(
    alerts?: Pick<DailyReportPendingAlertUseCase, 'execute'>,
    private readonly clock: () => Date = () => new Date(),
  ) {
    this.alertsMemo = alerts;
  }

  async handle(req: Request, res: Response): Promise<void> {
    const body = bodySchema.safeParse(req.body ?? {});
    if (!body.success) {
      res.status(400).json({ error: 'invalid_body' }); // nunca ecoa o que veio
      return;
    }
    try {
      const out = summarizeDailyReportPending(
        await (this.alertsMemo ??= buildDailyReportPendingAlertUseCase()).execute({ now: this.clock(), dryRun: body.data.dryRun === true }),
      );
      logger.info({ msg: '[daily-report/pending-alerts] done', ...out });
      res.status(200).json(out);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      reportError(error, { source: 'DailyReportPendingAlertsInternalController:handle' });
      res.status(500).json({ error: 'Internal server error' });
    }
  }
}
