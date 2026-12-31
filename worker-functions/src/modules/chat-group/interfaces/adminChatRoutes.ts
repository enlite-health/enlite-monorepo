import { Router, Request, Response } from 'express';
import { AuthMiddleware, type PermissionMiddleware } from '@modules/identity';
import { ADMIN_PATIENTS_FAMILY } from '@modules/identity/permissions';
import type { ChatCaseLabelsController } from './ChatCaseLabelsController';
import { ChatRosterController } from './ChatRosterController';

/** Panel chat (spec 134), mounted on `/api/admin`. The cell is LITERAL in the array: inside a function the catalog scanner would not see it. */
export function createAdminChatRoutes(
  controller: ChatCaseLabelsController,
  authMiddleware: AuthMiddleware,
  permissions: PermissionMiddleware,
  rosterController = new ChatRosterController(),
): Router {
  const router = Router();
  const staffOnly = authMiddleware.requireStaff();
  const perm = permissions.family(ADMIN_PATIENTS_FAMILY);

  router.post('/chat/case-labels', staffOnly, perm.require('patient_chat', 'join'), (req: Request, res: Response) => controller.read(req, res));
  router.post('/chat/participants', staffOnly, perm.require('patient_chat', 'join'), (req: Request, res: Response) => rosterController.read(req, res));

  return router;
}
