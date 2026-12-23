/**
 * ShiftChangeReviewController — coordination reads and answers the caregivers' shift change requests (spec 133, B2).
 *   GET /api/admin/shift-change-requests · POST /api/admin/shift-change-requests/:requestId/{decline,release}
 * The cell `patient_itinerary:update` is on the ROUTE. Logs carry the request id, a code and counts: never a name, a case number or a uid.
 */
import type { Request, Response } from 'express';
import type { Pool } from 'pg';
import { AuthMiddleware } from '@modules/identity';
import { actorEffectiveCountries } from '@modules/identity/application/resolveCountryScope';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { logger, reportError, toSafeError } from '@shared/logging';
import { ItineraryAbsenceUseCase } from '../../application/ItineraryAbsenceUseCase';
import { inPatientTransaction } from '../../application/patientTransaction';
import { PresenceReviewScopeError } from '../../application/ports/PresenceReviewPorts';
import { ShiftChangeReviewUseCase } from '../../application/shiftChange/ShiftChangeReviewUseCase';
import {
  ShiftChangeAlreadyDecidedError, ShiftChangeLapsedError, ShiftChangeNotFoundError, ShiftChangeSubstituteIsRequesterError,
} from '../../domain/shiftChangeRequest';
import { HttpPresenceReader } from '../../infrastructure/HttpPresenceReader';
import { ItineraryChangeLogWriter } from '../../infrastructure/ItineraryChangeLogWriter';
import { ItineraryShiftDirectory } from '../../infrastructure/ItineraryShiftDirectory';
import { PgPresenceReviewEnricher } from '../../infrastructure/PgPresenceReviewEnricher';
import { PgShiftChangeRequestRepository } from '../../infrastructure/PgShiftChangeRequestRepository';
import { ServiceExitReasonReader } from '../../infrastructure/ServiceExitReasonReader';
import {
  declineShiftChangeSchema, releaseShiftChangeSchema, shiftChangeQueueQuerySchema, shiftChangeRequestIdParamSchema,
} from '../validators/shiftChangeRequestSchemas';
import { itineraryAbsenceErrorResponse } from './itineraryAbsenceErrorResponse';

const REFUSALS = [
  [PresenceReviewScopeError, 403, 'COUNTRY_SCOPE_REQUIRED'],
  [ShiftChangeNotFoundError, 404, 'NOT_FOUND'],
  [ShiftChangeAlreadyDecidedError, 409, 'shift_change_already_decided'],
  [ShiftChangeLapsedError, 409, 'shift_change_request_lapsed'],
  [ShiftChangeSubstituteIsRequesterError, 422, 'substitute_is_requester'],
] as const;

/** Composition root: the only place that ties the adapters to the use case. The pool opens on the first call. */
export function buildShiftChangeReviewUseCase(): ShiftChangeReviewUseCase {
  const pool = (): Pool => DatabaseConnection.getInstance().getPool();
  const repository = new PgShiftChangeRequestRepository();
  const shifts = new ItineraryShiftDirectory();
  return new ShiftChangeReviewUseCase({
    requests: repository,
    accounts: repository,
    shifts,
    absences: new ItineraryAbsenceUseCase(),
    reasonCatalog: new ServiceExitReasonReader(),
    changeLog: new ItineraryChangeLogWriter(),
    presence: new HttpPresenceReader(),
    names: new PgPresenceReviewEnricher(shifts),
    countriesOf: (uid) => actorEffectiveCountries(pool(), uid),
    runInTransaction: inPatientTransaction,
  });
}

export class ShiftChangeReviewController {
  private useCaseMemo?: ShiftChangeReviewUseCase;

  private get useCase(): ShiftChangeReviewUseCase {
    return (this.useCaseMemo ??= buildShiftChangeReviewUseCase());
  }

  async queue(req: Request, res: Response): Promise<void> {
    const query = shiftChangeQueueQuerySchema.safeParse(req.query);
    if (!query.success) return void res.status(400).json({ success: false, code: 'INVALID_QUERY' });
    await this.respond(req, res, 'queue', async (actorUid) => {
      const data = await this.useCase.queue({ actorUid, ...query.data });
      logger.info({ msg: 'shift_change_queue_read', filter: query.data.filter, count: data.items.length, hasNext: data.nextCursor !== null });
      return data;
    });
  }

  async decline(req: Request, res: Response): Promise<void> {
    const id = shiftChangeRequestIdParamSchema.safeParse(req.params.requestId);
    const body = declineShiftChangeSchema.safeParse(req.body ?? {});
    if (!id.success || !body.success) return void res.status(400).json({ success: false, code: 'INVALID_BODY' });
    await this.respond(req, res, 'decline', async (actorUid) => {
      const data = await this.useCase.decline({ actorUid, requestId: id.data });
      logger.info({ msg: 'shift_change_request_answered', requestId: id.data, status: data.status });
      return data;
    });
  }

  async release(req: Request, res: Response): Promise<void> {
    const id = shiftChangeRequestIdParamSchema.safeParse(req.params.requestId);
    const body = releaseShiftChangeSchema.safeParse(req.body);
    if (!id.success || !body.success) return void res.status(400).json({ success: false, code: 'INVALID_BODY' });
    await this.respond(req, res, 'release', async (actorUid) => {
      const data = await this.useCase.release({ actorUid, requestId: id.data, ...body.data });
      logger.info({ msg: 'shift_change_request_answered', requestId: id.data, status: data.status, presenceUnverified: data.presenceUnverified === true });
      return data;
    });
  }

  private async respond(req: Request, res: Response, op: string, run: (actorUid: string) => Promise<unknown>): Promise<void> {
    const actorUid = AuthMiddleware.getAuthContext(req)?.principal.id;
    if (!actorUid) return void res.status(401).json({ success: false, code: 'UNAUTHENTICATED' });
    try {
      res.status(200).json({ success: true, data: await run(actorUid) });
    } catch (err: unknown) {
      const refusal = REFUSALS.find(([type]) => err instanceof type);
      if (refusal) return void res.status(refusal[1]).json({ success: false, code: refusal[2] });
      const absence = itineraryAbsenceErrorResponse(err);
      if (absence) return void res.status(absence.status).json(absence.body);
      reportError(toSafeError(err), { source: `ShiftChangeReviewController:${op}` });
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
}
