/**
 * WorkerShiftChangeRequestMeController — the caregiver asks to change or cancel a shift that has not started (spec 133, B2).
 *   PUT /api/workers/me/shift-change-requests/:requestId · GET /api/workers/me/shift-change-requests
 * Identity ONLY from `req.user.uid`. No free text is accepted, and what was refused never reaches a log or a response: logs carry the
 * request id and a code.
 */
import type { Request, Response } from 'express';
import { logger, reportError, toSafeError } from '@shared/logging';
import { operationDateOf } from '@shared/locale/operationDate';
import { AccountInactiveError } from '../../application/GetWorkerItineraryUseCase';
import type { ListMyShiftChangeRequestsUseCase } from '../../application/shiftChange/ListMyShiftChangeRequestsUseCase';
import type { SubmitShiftChangeRequestUseCase } from '../../application/shiftChange/SubmitShiftChangeRequestUseCase';
import { ShiftChangeConflictError, ShiftChangeOccurrenceUnknownError, ShiftChangeWindowClosedError } from '../../domain/shiftChangeRequest';
import { issuePaths } from '../validators/dailyReportSchemas';
import { shiftChangeRequestIdParamSchema, submitShiftChangeRequestSchema } from '../validators/shiftChangeRequestSchemas';

/** Same "today" as the caregiver's itinerary. */
const ITINERARY_COUNTRY = 'AR';

const REFUSALS = [
  [ShiftChangeConflictError, 409, 'shift_change_request_conflict'],
  [ShiftChangeOccurrenceUnknownError, 422, 'occurrence_unknown'],
  [ShiftChangeWindowClosedError, 422, 'shift_change_window_closed'],
] as const;

export class WorkerShiftChangeRequestMeController {
  constructor(
    private readonly submit: SubmitShiftChangeRequestUseCase,
    private readonly listMine: ListMyShiftChangeRequestsUseCase,
  ) {}

  async put(req: Request, res: Response): Promise<void> {
    const uid = req.user?.uid;
    if (!uid) return void res.status(401).json({ success: false, error: 'Unauthorized' });
    const id = shiftChangeRequestIdParamSchema.safeParse(req.params.requestId);
    const body = submitShiftChangeRequestSchema.safeParse(req.body);
    if (!id.success || !body.success) {
      const details = [...(id.success ? [] : ['id']), ...(body.success ? [] : issuePaths(body.error))];
      return void res.status(400).json({ success: false, error: 'invalid_body', code: 'invalid_body', details });
    }
    const now = new Date();
    try {
      const outcome = await this.submit.execute({
        uid, requestId: id.data, occurrenceId: body.data.occurrenceId, kind: body.data.kind,
        deviceSubmittedAt: new Date(body.data.deviceSubmittedAt), appVersion: body.data.appVersion,
        now, today: operationDateOf(ITINERARY_COUNTRY, now),
      });
      logger.info({ msg: 'shift_change_request_received', requestId: id.data, outcome });
      res.status(outcome === 'created' ? 201 : 200).json({ id: id.data });
    } catch (err) {
      this.fail(res, err, 'put', id.data);
    }
  }

  async list(req: Request, res: Response): Promise<void> {
    const uid = req.user?.uid;
    if (!uid) return void res.status(401).json({ success: false, error: 'Unauthorized' });
    const now = new Date();
    try {
      res.status(200).json({ items: await this.listMine.execute({ uid, now, today: operationDateOf(ITINERARY_COUNTRY, now) }) });
    } catch (err) {
      this.fail(res, err, 'list');
    }
  }

  private fail(res: Response, err: unknown, op: string, requestId?: string): void {
    if (err instanceof AccountInactiveError) return void res.status(403).json({ code: 'ACCOUNT_INACTIVE' });
    const refusal = REFUSALS.find(([type]) => err instanceof type);
    if (refusal) {
      const [, status, code] = refusal;
      logger.info({ msg: 'shift_change_request_refused', requestId, code });
      return void res.status(status).json({ success: false, error: code, code });
    }
    reportError(toSafeError(err), { source: `WorkerShiftChangeRequestMeController:${op}`, ...(requestId ? { requestId } : {}) });
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
}
