import { Router, type Express, type Request, type Response } from 'express';
import { z } from 'zod';
import { routeClass } from '@modules/identity/permissions';
import { internalAuthMiddleware } from '@modules/notification';
import { systemContextMiddleware } from '@shared/database/systemContextMiddleware';
import { reportError } from '@shared/logging';
import type { CheckRelinkStillBlockedUseCase } from '../../application/CheckRelinkStillBlockedUseCase';

const bodySchema = z.object({ workerId: z.string().uuid(), loginHash: z.string().regex(/^[0-9a-f]{12}$/) });

export function createRelinkCheckInternalRoutes(check: Pick<CheckRelinkStillBlockedUseCase, 'execute'>): Router {
  const router = Router();
  router.post('/workers/relink-check', routeClass('service'), async (req: Request, res: Response) => {
    const body = bodySchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ success: false, error: 'INVALID_BODY' });
      return;
    }
    try {
      res.json({ success: true, data: await check.execute(body.data) });
    } catch (err) {
      reportError(err as Error, { source: 'relinkCheckInternalRoutes' });
      res.status(500).json({ success: false, error: 'RELINK_CHECK_FAILED' }); // Cloud Tasks retries
    }
  });
  return router;
}

/** Called by Cloud Tasks (`X-Internal-Secret`), 24 h after the block. */
export function mountRelinkCheckInternal(app: Pick<Express, 'use'>, check: Pick<CheckRelinkStillBlockedUseCase, 'execute'>): void {
  app.use('/api/internal', systemContextMiddleware('job:worker-relink-check'), internalAuthMiddleware, createRelinkCheckInternalRoutes(check));
}
