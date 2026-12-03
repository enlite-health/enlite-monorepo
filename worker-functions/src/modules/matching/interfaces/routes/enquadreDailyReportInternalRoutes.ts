import { Router, Request, Response, type Express } from 'express';
import { routeClass } from '@modules/identity/permissions';
import { internalAuthMiddleware } from '@modules/notification';
import { systemContextMiddleware } from '@shared/database/systemContextMiddleware';
import { EnquadreDailyReportInternalController } from '../controllers/EnquadreDailyReportInternalController';

/** A rota em si. O guard de segredo vem da montagem (`mountEnquadreDailyReportInternal`), molde de `dailyReportPendingAlertsInternalRoutes.ts`. */
export function createEnquadreDailyReportInternalRoutes(controller: EnquadreDailyReportInternalController): Router {
  const router = Router();
  router.post('/reports/enquadres-diario', routeClass('service'), (req: Request, res: Response) => controller.handle(req, res));
  return router;
}

/**
 * A MONTAGEM, num lugar só (o `index.ts` e o e2e a usam): em `/api/internal`, `systemContextMiddleware` + `internalAuthMiddleware`
 * (`X-Internal-Secret`) ANTES da rota. Sem o guard a rota ficaria aberta.
 */
export function mountEnquadreDailyReportInternal(app: Pick<Express, 'use'>, controller: EnquadreDailyReportInternalController): void {
  app.use('/api/internal', systemContextMiddleware('job:reports-enquadres-diario'), internalAuthMiddleware, createEnquadreDailyReportInternalRoutes(controller));
}
