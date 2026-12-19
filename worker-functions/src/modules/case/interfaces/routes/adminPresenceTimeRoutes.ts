import { Router, Request, Response } from 'express';
import { AuthMiddleware, type PermissionMiddleware } from '@modules/identity';
import { ADMIN_PATIENTS_FAMILY } from '@modules/identity/permissions';
import { PresenceTimeController } from '../controllers/PresenceTimeController';

/**
 * Ajuste de hora da coordenação (spec 126 F5), na família `admin.patients` (nenhuma família nova). Células LITERAIS no ARRAY da rota — nunca em closure,
 * senão o scanner do catálogo não as vê e elas nunca entram em `iam.permissions`: `presence_time:request` LANÇA o ajuste; `presence_time:decide` lê os
 * pendentes (levam o texto curto) e aprova/recusa. Cada rota pede UMA célula, sem alternativa: quem só lança não aprova e quem só decide não lança.
 * Acesso Master recebe as duas pelo sync do catálogo (D338); dar a outro grupo é ato da operação. `untilEnforced: 'admin'`: antes de enforçar, só o admin passa.
 */
export function createAdminPresenceTimeRoutes(
  controller: PresenceTimeController,
  authMiddleware: AuthMiddleware,
  permissions: PermissionMiddleware,
): Router {
  const router = Router();
  const staffOnly = authMiddleware.requireStaff();
  const perm = permissions.family(ADMIN_PATIENTS_FAMILY);

  router.get('/presence-time/pending', staffOnly, perm.require('presence_time', 'decide', { untilEnforced: 'admin' }), (req: Request, res: Response) => controller.pending(req, res));
  router.post('/presence-time/adjustments', staffOnly, perm.require('presence_time', 'request', { untilEnforced: 'admin' }), (req: Request, res: Response) => controller.request(req, res));
  router.post('/presence-time/adjustments/:id/decision', staffOnly, perm.require('presence_time', 'decide', { untilEnforced: 'admin' }), (req: Request, res: Response) => controller.decide(req, res));
  router.get('/presence-time/mirror/:occurrence', staffOnly, perm.require('presence_time', 'decide', { untilEnforced: 'admin' }), (req: Request, res: Response) => controller.mirror(req, res));
  router.get('/presence-time/shifts', staffOnly, perm.require('presence_time', 'request', { untilEnforced: 'admin' }), (req: Request, res: Response) => controller.shifts(req, res));

  return router;
}
