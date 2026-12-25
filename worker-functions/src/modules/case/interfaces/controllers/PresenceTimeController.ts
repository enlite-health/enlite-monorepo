import { Request, Response } from 'express';
import type { Pool } from 'pg';
import { AuthMiddleware } from '@modules/identity';
import { actorEffectiveCountries } from '@modules/identity/application/resolveCountryScope';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { logger, reportError, toSafeError } from '@shared/logging';
import { PresenceTimeUseCase } from '../../application/PresenceTimeUseCase';
import { ListWorkerShiftsUseCase } from '../../application/ListWorkerShiftsUseCase';
import { PresenceUnavailableError } from '../../application/ports/PresenceReaderPort';
import { PresenceTimeScopeError, PresenceTimeUpstreamError } from '../../application/ports/PresenceTimePorts';
import { HttpAttendancePresenceTimeGateway } from '../../infrastructure/HttpAttendancePresenceTimeGateway';
import { ItineraryShiftDirectory } from '../../infrastructure/ItineraryShiftDirectory';
import { PgPresenceReviewEnricher } from '../../infrastructure/PgPresenceReviewEnricher';
import { presenceTimeDecisionBodySchema, presenceTimeDecisionParamsSchema, presenceTimeMirrorParamsSchema, presenceTimePendingQuerySchema, presenceTimeRequestBodySchema, presenceTimeShiftsQuerySchema } from '../validators/presenceTimeSchemas';

/** Composição real (adapters de produção). O pool só abre na 1ª chamada. */
export function buildPresenceTimeUseCase(pool?: Pool): PresenceTimeUseCase {
  const lazyPool = (): Pool => pool ?? DatabaseConnection.getInstance().getPool();
  return new PresenceTimeUseCase(
    new HttpAttendancePresenceTimeGateway(),
    (uid) => actorEffectiveCountries(lazyPool(), uid),
    new PgPresenceReviewEnricher(new ItineraryShiftDirectory(pool), pool),
  );
}

export function buildListWorkerShiftsUseCase(pool?: Pool): ListWorkerShiftsUseCase {
  const lazyPool = (): Pool => pool ?? DatabaseConnection.getInstance().getPool();
  return new ListWorkerShiftsUseCase(new ItineraryShiftDirectory(pool), new PgPresenceReviewEnricher(new ItineraryShiftDirectory(pool), pool), (uid) => actorEffectiveCountries(lazyPool(), uid));
}

/**
 * Ajuste de hora da coordenação (spec 126 F5) — o controller só valida forma, despacha e mapeia erro → HTTP. A guarda das células
 * `presence_time:request` / `presence_time:decide` é da ROTA (literais no array). O uid vem SEMPRE do token. Log SÓ de códigos e contagens:
 * `note`, uid, ids e nome do prestador nunca entram em log.
 */
export class PresenceTimeController {
  private useCaseMemo?: PresenceTimeUseCase;
  private shiftsMemo?: ListWorkerShiftsUseCase;

  /** Sem `useCase` a composição real é montada na 1ª chamada (nunca no import do `index.ts`). */
  constructor(useCase?: PresenceTimeUseCase, shifts?: ListWorkerShiftsUseCase) {
    this.useCaseMemo = useCase;
    this.shiftsMemo = shifts;
  }

  private get shiftsUseCase(): ListWorkerShiftsUseCase {
    return (this.shiftsMemo ??= buildListWorkerShiftsUseCase());
  }

  private get useCase(): PresenceTimeUseCase {
    return (this.useCaseMemo ??= buildPresenceTimeUseCase());
  }

  /** GET /api/admin/presence-time/pending?country= */
  async pending(req: Request, res: Response): Promise<void> {
    const query = presenceTimePendingQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ success: false, code: 'INVALID_QUERY' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    try {
      const result = await this.useCase.pending({ actorUid, ...query.data });
      logger.info({ msg: '[presence/time] pending', count: result.items.length });
      res.status(200).json({ success: true, data: result });
    } catch (err: unknown) {
      this.handleError(err, res, 'pending');
    }
  }

  /** GET /api/admin/presence-time/shifts?workerId=&date=&country= — os turnos do prestador no dia (célula `presence_time:request` da rota). */
  async shifts(req: Request, res: Response): Promise<void> {
    const query = presenceTimeShiftsQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json({ success: false, code: 'INVALID_QUERY' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    try {
      const data = await this.shiftsUseCase.execute({ actorUid, ...query.data });
      logger.info({ msg: '[presence/time] shifts', count: data.length });
      res.status(200).json({ success: true, data });
    } catch (err: unknown) {
      this.handleError(err, res, 'shifts');
    }
  }

  /** POST /api/admin/presence-time/adjustments */
  async request(req: Request, res: Response): Promise<void> {
    const body = presenceTimeRequestBodySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ success: false, code: 'INVALID_ADJUSTMENT' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    const b = body.data;
    try {
      const result = await this.useCase.request({
        actorUid, adjustmentId: b.adjustment_id, occurrenceId: b.occurrence_id, slotId: b.slot_id, onDate: b.on_date, workerId: b.worker_id, country: b.country,
        adjustedFrom: b.adjusted_from, adjustedTo: b.adjusted_to, reasonCode: b.reason_code, note: b.note ?? null,
      });
      logger.info({ msg: '[presence/time] requested', reasonCode: b.reason_code, state: result.state });
      res.status(200).json({ success: true, data: result });
    } catch (err: unknown) {
      this.handleError(err, res, 'request');
    }
  }

  /** POST /api/admin/presence-time/adjustments/:id/decision `{ state }` */
  async decide(req: Request, res: Response): Promise<void> {
    const params = presenceTimeDecisionParamsSchema.safeParse(req.params);
    const body = presenceTimeDecisionBodySchema.safeParse(req.body);
    if (!params.success || !body.success) {
      res.status(400).json({ success: false, code: 'INVALID_DECISION' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    try {
      const result = await this.useCase.decide({ actorUid, adjustmentId: params.data.id, state: body.data.state });
      logger.info({ msg: '[presence/time] decided', state: result.state });
      res.status(200).json({ success: true, data: result });
    } catch (err: unknown) {
      this.handleError(err, res, 'decide');
    }
  }

  /** GET /api/admin/presence-time/mirror/:occurrence — o espelho (sem `note`); a guarda é a célula `presence_time:decide` da rota. */
  async mirror(req: Request, res: Response): Promise<void> {
    const params = presenceTimeMirrorParamsSchema.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ success: false, code: 'INVALID_OCCURRENCE' });
      return;
    }
    const actorUid = this.requireActor(req, res);
    if (actorUid === null) return;
    try {
      const result = await this.useCase.mirror({ actorUid, occurrenceId: params.data.occurrence });
      logger.info({ msg: '[presence/time] mirror', lines: result.lines.length });
      res.status(200).json({ success: true, data: result });
    } catch (err: unknown) {
      this.handleError(err, res, 'mirror');
    }
  }

  private requireActor(req: Request, res: Response): string | null {
    const actorUid = AuthMiddleware.getAuthContext(req)?.principal.id;
    if (!actorUid) {
      res.status(401).json({ success: false, code: 'UNAUTHENTICATED' });
      return null;
    }
    return actorUid;
  }

  private handleError(err: unknown, res: Response, method: string): void {
    if (err instanceof PresenceTimeScopeError) {
      res.status(403).json({ success: false, code: 'COUNTRY_SCOPE_REQUIRED' });
      return;
    }
    if (err instanceof PresenceTimeUpstreamError) {
      // Aprovador = solicitante: o attendance recusa com 422; para a tela é conflito (409), como a 2ª decisão.
      res.status(err.code === 'ADJUSTMENT_SAME_ACTOR' ? 409 : err.status).json({ success: false, code: err.code });
      return;
    }
    if (err instanceof PresenceUnavailableError) {
      logger.warn({ msg: '[presence/time] attendance indisponivel', method, reason: err.reason });
      res.status(503).json({ success: false, code: 'UPSTREAM_UNAVAILABLE' });
      return;
    }
    reportError(toSafeError(err), { source: `PresenceTimeController:${method}` });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
}
