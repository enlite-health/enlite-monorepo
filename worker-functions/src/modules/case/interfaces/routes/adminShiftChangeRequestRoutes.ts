import { Router, Request, Response } from 'express';
import { AuthMiddleware, type PermissionMiddleware } from '@modules/identity';
import { ADMIN_PATIENTS_FAMILY } from '@modules/identity/permissions';
import { ShiftChangeReviewController } from '../controllers/ShiftChangeReviewController';

/**
 * Shift change requests of the caregivers (spec 133, B2), mounted on `/api/admin`. The cell is LITERAL in the array: inside a function the
 * catalog scanner would not see it. The read uses `update` on purpose: the queue only serves who answers it.
 */
export function createAdminShiftChangeRequestRoutes(
  controller: ShiftChangeReviewController,
  authMiddleware: AuthMiddleware,
  permissions: PermissionMiddleware,
): Router {
  const router = Router();
  const staffOnly = authMiddleware.requireStaff();
  const perm = permissions.family(ADMIN_PATIENTS_FAMILY);

  router.get('/shift-change-requests', staffOnly, perm.require('patient_itinerary', 'update'), (req: Request, res: Response) => controller.queue(req, res));
  router.post('/shift-change-requests/:requestId/decline', staffOnly, perm.require('patient_itinerary', 'update'), (req: Request, res: Response) => controller.decline(req, res));
  router.post('/shift-change-requests/:requestId/release', staffOnly, perm.require('patient_itinerary', 'update'), (req: Request, res: Response) => controller.release(req, res));

  return router;
}
