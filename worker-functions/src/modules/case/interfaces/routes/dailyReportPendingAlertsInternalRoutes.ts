import { Router, Request, Response, type Express } from 'express';
import { routeClass } from '@modules/identity/permissions';
import { internalAuthMiddleware } from '@modules/notification';
import { systemContextMiddleware } from '@shared/database/systemContextMiddleware';
import { DailyReportPendingAlertsInternalController } from '../controllers/DailyReportPendingAlertsInternalController';

/**
 * A rota em si. O guard de segredo NÃO é por rota: vem da montagem (`mountDailyReportPendingAlertsInternal`), molde de `presenceAlertsInternalRoutes.ts`.
 */
export function createDailyReportPendingAlertsInternalRoutes(controller: DailyReportPendingAlertsInternalController): Router {
  const router = Router();
  router.post('/daily-report/pending-alerts', routeClass('service'), (req: Request, res: Response) => controller.handle(req, res));
  return router;
}

/**
 * A MONTAGEM, num lugar só (o `index.ts` e o e2e a usam): em `/api/internal`, `systemContextMiddleware('job:daily-report-pending-alerts')` +
 * `internalAuthMiddleware` (`X-Internal-Secret`) ANTES da rota. Sem o guard esta rota ficaria aberta; o e2e monta por aqui e reprova se ele sumir.
 */
export function mountDailyReportPendingAlertsInternal(app: Pick<Express, 'use'>, controller: DailyReportPendingAlertsInternalController): void {
  app.use('/api/internal', systemContextMiddleware('job:daily-report-pending-alerts'), internalAuthMiddleware, createDailyReportPendingAlertsInternalRoutes(controller));
}
