/**
 * WorkerNoticesMeController — the caregiver's notices (spec 133, B3).
 *   GET /api/workers/me/notices · PUT /api/workers/me/notices/:noticeId/read · PUT /api/workers/me/notices/read
 * Identity ONLY from `req.user.uid`: any other key, in the body or in the query, is a 400. Logs carry the notice id and counts.
 */
import type { Request, Response } from 'express';
import { z } from 'zod';
import { logger, reportError, toSafeError } from '@shared/logging';
import { operationDateOf } from '@shared/locale/operationDate';
import type { ListWorkerNoticesUseCase } from '../../application/ListWorkerNoticesUseCase';
import { NoticeNotFoundError, type MarkWorkerNoticesReadUseCase } from '../../application/MarkWorkerNoticesReadUseCase';
import { NoticeAccountInactiveError } from '../../application/WorkerNoticeAccount';

/** Same "today" as the caregiver's itinerary. */
const ITINERARY_COUNTRY = 'AR';

const nothing = z.object({}).strict();
const id = z.string().uuid().toLowerCase(); // iOS writes uuids in upper case
const occurredAt = z.string().datetime({ offset: true }).transform((v) => new Date(v));
const oneSchema = z.object({ query: nothing, noticeId: id, body: z.object({ occurred_at: occurredAt }).strict() });
const manySchema = z.object({ query: nothing, body: z.object({ items: z.array(z.object({ id, occurred_at: occurredAt }).strict()).min(1).max(200) }).strict() });

export class WorkerNoticesMeController {
  constructor(
    private readonly listNotices: Pick<ListWorkerNoticesUseCase<unknown>, 'execute'>,
    private readonly markRead: Pick<MarkWorkerNoticesReadUseCase<unknown>, 'one' | 'many'>,
  ) {}

  list(req: Request, res: Response): Promise<void> {
    return this.answer(req, res, 'list', async (uid) => {
      if (!nothing.safeParse(req.query).success) return this.invalid(res);
      res.status(200).json({ items: await this.listNotices.execute({ uid, today: operationDateOf(ITINERARY_COUNTRY, new Date()) }) });
    });
  }

  readOne(req: Request, res: Response): Promise<void> {
    return this.answer(req, res, 'readOne', async (uid) => {
      const input = oneSchema.safeParse({ query: req.query, noticeId: req.params.noticeId, body: req.body });
      if (!input.success) return this.invalid(res);
      const { noticeId, body } = input.data;
      const marked = await this.markRead.one({ uid, notice: { id: noticeId, occurredAt: body.occurred_at } });
      logger.info({ msg: 'worker_notice_read', noticeId, marked });
      res.status(204).end();
    });
  }

  readMany(req: Request, res: Response): Promise<void> {
    return this.answer(req, res, 'readMany', async (uid) => {
      const input = manySchema.safeParse({ query: req.query, body: req.body });
      if (!input.success) return this.invalid(res);
      const { items } = input.data.body;
      const marked = await this.markRead.many({ uid, notices: items.map((i) => ({ id: i.id, occurredAt: i.occurred_at })) });
      logger.info({ msg: 'worker_notices_read', sent: items.length, marked });
      res.status(204).end();
    });
  }

  /** What was refused never comes back in the answer. */
  private invalid(res: Response): void {
    res.status(400).json({ success: false, error: 'Invalid request', code: 'INVALID_REQUEST' });
  }

  private async answer(req: Request, res: Response, op: string, fn: (uid: string) => Promise<void>): Promise<void> {
    const uid = req.user?.uid;
    if (!uid) return void res.status(401).json({ success: false, error: 'Unauthorized' });
    try {
      await fn(uid);
    } catch (err) {
      if (err instanceof NoticeAccountInactiveError) return void res.status(403).json({ code: 'ACCOUNT_INACTIVE' });
      if (err instanceof NoticeNotFoundError) return void res.status(404).json({ code: 'NOTICE_NOT_FOUND' });
      reportError(toSafeError(err), { source: `WorkerNoticesMeController:${op}` });
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  }
}
