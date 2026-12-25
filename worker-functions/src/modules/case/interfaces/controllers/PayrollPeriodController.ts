import { Request, Response } from 'express';
import { AuthMiddleware } from '@modules/identity';
import { actorEffectiveCountries } from '@modules/identity/application/resolveCountryScope';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { logger, reportError, toSafeError } from '@shared/logging';
import { PayrollPeriodUseCase } from '../../application/PayrollPeriodUseCase';
import { PresenceUnavailableError } from '../../application/ports/PresenceReaderPort';
import { PayrollPendingError, PresenceTimeScopeError, PresenceTimeUpstreamError, type PeriodReceipt } from '../../application/ports/PresenceTimePorts';
import { HttpAttendancePresenceTimeGateway } from '../../infrastructure/HttpAttendancePresenceTimeGateway';
import { ItineraryShiftDirectory } from '../../infrastructure/ItineraryShiftDirectory';
import { PgPresenceReviewEnricher } from '../../infrastructure/PgPresenceReviewEnricher';
import { payrollPeriodBodySchema } from '../validators/presenceTimeSchemas';

/** Composição real (adapters de produção). O pool só abre na 1ª chamada. */
export function buildPayrollPeriodUseCase(): PayrollPeriodUseCase {
  return new PayrollPeriodUseCase(
    new HttpAttendancePresenceTimeGateway(),
    (uid) => actorEffectiveCountries(DatabaseConnection.getInstance().getPool(), uid),
    new PgPresenceReviewEnricher(new ItineraryShiftDirectory()),
  );
}

type Step = 'close' | 'requestReopen' | 'approveReopen' | 'state';

/**
 * Fechar e reabrir o período da folha (spec 126 F8/T805) — o controller só valida forma, despacha e mapeia erro → HTTP. A guarda das células
 * `payroll_period:close` / `payroll_period:reopen` é da ROTA (literais no array). O uid vem SEMPRE do token. Log SÓ de código e contagem: uid, ids e período nunca.
 */
export class PayrollPeriodController {
  private useCaseMemo?: PayrollPeriodUseCase;

  /** Sem `useCase` a composição real é montada na 1ª chamada (nunca no import do `index.ts`). */
  constructor(useCase?: PayrollPeriodUseCase) {
    this.useCaseMemo = useCase;
  }

  private get useCase(): PayrollPeriodUseCase {
    return (this.useCaseMemo ??= buildPayrollPeriodUseCase());
  }

  /** POST /api/admin/presence-time/period/close `{ country, period }` */
  close(req: Request, res: Response): Promise<void> {
    return this.run(req, res, 'close');
  }

  /** POST /api/admin/presence-time/period/reopen/request — 1ª etapa */
  requestReopen(req: Request, res: Response): Promise<void> {
    return this.run(req, res, 'requestReopen');
  }

  /** POST /api/admin/presence-time/period/reopen/approve — 2ª etapa; o attendance exige OUTRO uid. */
  approveReopen(req: Request, res: Response): Promise<void> {
    return this.run(req, res, 'approveReopen');
  }

  /** GET /api/admin/presence-time/period/state?country=&period= — o estado vem do attendance; uid de quem pediu a reabertura nunca sai. */
  async state(req: Request, res: Response): Promise<void> {
    const query = payrollPeriodBodySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ success: false, code: 'INVALID_PERIOD' });
      return;
    }
    const actorUid = AuthMiddleware.getAuthContext(req)?.principal.id;
    if (!actorUid) {
      res.status(401).json({ success: false, code: 'UNAUTHENTICATED' });
      return;
    }
    try {
      const data = await this.useCase.state({ ...query.data, actorUid });
      res.status(200).json({ success: true, data });
    } catch (err: unknown) {
      this.handleError(err, res, 'state');
    }
  }

  private async run(req: Request, res: Response, step: Exclude<Step, 'state'>): Promise<void> {
    const body = payrollPeriodBodySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ success: false, code: 'INVALID_PERIOD' });
      return;
    }
    const actorUid = AuthMiddleware.getAuthContext(req)?.principal.id;
    if (!actorUid) {
      res.status(401).json({ success: false, code: 'UNAUTHENTICATED' });
      return;
    }
    try {
      const result: PeriodReceipt = await this.useCase[step]({ ...body.data, actorUid });
      logger.info({ msg: '[presence/period] ok', step, state: result.state });
      res.status(200).json({ success: true, data: result });
    } catch (err: unknown) {
      this.handleError(err, res, step);
    }
  }

  private handleError(err: unknown, res: Response, step: Step): void {
    if (err instanceof PresenceTimeScopeError) {
      res.status(403).json({ success: false, code: 'COUNTRY_SCOPE_REQUIRED' });
      return;
    }
    if (err instanceof PayrollPendingError) {
      logger.info({ msg: '[presence/period] pendencias', step, total: Object.values(err.counts).reduce((a, n) => a + (n ?? 0), 0) });
      res.status(409).json({ success: false, code: err.code, counts: err.counts, ids: err.ids });
      return;
    }
    if (err instanceof PresenceTimeUpstreamError) {
      res.status(err.status).json({ success: false, code: err.code });
      return;
    }
    if (err instanceof PresenceUnavailableError) {
      logger.warn({ msg: '[presence/period] attendance indisponivel', step, reason: err.reason });
      res.status(503).json({ success: false, code: 'UPSTREAM_UNAVAILABLE' });
      return;
    }
    reportError(toSafeError(err), { source: `PayrollPeriodController:${step}` });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
}
