/**
 * `POST /v1/persons/:personId/chat-push` (spec 134) — service to service: chat-service asks for the fixed "new message" push.
 *
 * Gate: OIDC Bearer with an SA in `CHAT_PUSH_ALLOWED_SAS`, fail-closed. Its own list on purpose: the device allowlist would
 * let the chat register devices, and the person tree gate also accepts a shared secret.
 */
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { createServiceOidcGuard } from '@shared/http/serviceOidcGuard';
import { routeClass } from '../permissions/infrastructure/catalog/routeClass';
import type { ChatPushController } from './controllers/ChatPushController';

export const requireChatPushService = createServiceOidcGuard({ envName: 'CHAT_PUSH_ALLOWED_SAS', label: 'chat-push' });

export function createChatPushRoutes(serviceGuard: RequestHandler, controller: ChatPushController): Router {
  const router = Router();
  const classeService = routeClass('service');
  router.post('/persons/:personId/chat-push', serviceGuard, classeService, (req: Request, res: Response) => controller.request(req, res));
  return router;
}
