import { Router, Request, Response } from 'express';
import { AuthMiddleware, type PermissionMiddleware } from '@modules/identity';
import { ADMIN_PATIENTS_FAMILY } from '@modules/identity/permissions';
import { PayrollPeriodController } from '../controllers/PayrollPeriodController';

/**
 * Fechar e reabrir o período da folha (spec 126 F8/T805), na família `admin.patients` sob `/presence-time/` (nenhuma família nova). Células LITERAIS no ARRAY da
 * rota — nunca em closure, senão o scanner do catálogo não as vê: `payroll_period:close` FECHA; `payroll_period:reopen` PEDE e APROVA a reabertura (o attendance exige
 * OUTRO uid na aprovação). Cada rota pede UMA célula: quem só fecha não reabre e quem só reabre não fecha. `untilEnforced: 'admin'`: antes de enforçar, só o admin passa.
 */
export function createAdminPayrollPeriodRoutes(
  controller: PayrollPeriodController,
  authMiddleware: AuthMiddleware,
  permissions: PermissionMiddleware,
): Router {
  const router = Router();
  const staffOnly = authMiddleware.requireStaff();
  const perm = permissions.family(ADMIN_PATIENTS_FAMILY);

  router.post('/presence-time/period/close', staffOnly, perm.require('payroll_period', 'close', { untilEnforced: 'admin' }), (req: Request, res: Response) => controller.close(req, res));
  router.post('/presence-time/period/reopen/request', staffOnly, perm.require('payroll_period', 'reopen', { untilEnforced: 'admin' }), (req: Request, res: Response) => controller.requestReopen(req, res));
  router.post('/presence-time/period/reopen/approve', staffOnly, perm.require('payroll_period', 'reopen', { untilEnforced: 'admin' }), (req: Request, res: Response) => controller.approveReopen(req, res));
  // Estado do período (spec 126 F10): não há célula de leitura de período no catálogo; lê quem fecha (a tela só pede com `payroll_period:close`).
  router.get('/presence-time/period/state', staffOnly, perm.require('payroll_period', 'close', { untilEnforced: 'admin' }), (req: Request, res: Response) => controller.state(req, res));

  return router;
}
