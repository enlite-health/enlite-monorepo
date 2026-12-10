/**
 * Rota interna de elegibilidade do pré-screening (spec 114): o prescreening-service pergunta pela prestadora (uid Firebase) e pela
 * vaga, com o OIDC da PRÓPRIA SA — serve aos dois BFFs sem repassar o JWT de ninguém.
 *
 *  - `POST /prescreening/eligibility` (montada em `/api/internal`), corpo `{ uid, jobPostingId }` (uid no corpo, nunca na URL: a URL
 *    cai no log de acesso). Resposta = a da rota pública `GET /api/worker-applications/prescreening-eligibility`, pela MESMA função
 *    do controller (`WorkerApplicationsController.answerEligibility`): 200 `{ worker, vacancy }` · 404 · 400 · 503 · 500.
 *
 * Guarda: mesmo mecanismo das rotas internas (`internalAuthMiddleware`: OIDC do Google com audience `CLOUD_RUN_SERVICE_URL`), MAIS
 * `email_verified` e e-mail na allowlist `PRESCREENING_ALLOWED_SAS` (vírgula), sem `X-Internal-Secret` — molde de
 * `requireWorkerDeviceService`. Allowlist vazia/ausente → 403 sempre (fail-closed).
 */
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { routeClass } from '@modules/identity/permissions';
import { logger } from '@shared/logging';

export const PRESCREENING_ALLOWLIST_ENV = 'PRESCREENING_ALLOWED_SAS';

const client = new OAuth2Client();

function allowlist(): string[] {
  return (process.env[PRESCREENING_ALLOWLIST_ENV] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const requirePrescreeningService: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
  const header = req.headers.authorization;
  const allowed = allowlist();
  if (header?.startsWith('Bearer ') && header.length > 7 && allowed.length > 0) {
    try {
      const ticket = await client.verifyIdToken({ idToken: header.slice(7), audience: process.env.CLOUD_RUN_SERVICE_URL });
      const payload = ticket.getPayload();
      if (payload?.email_verified === true && payload.email && allowed.includes(payload.email)) return next();
    } catch (err) {
      // só o nome do erro: a mensagem do verificador pode ecoar o token
      logger.warn({ error: err instanceof Error ? err.name : 'error' }, '[prescreening-eligibility] verificação OIDC falhou');
    }
  }
  res.status(403).json({ error: 'Forbidden' });
};

/** Port mínimo: o método do controller que a rota pública também usa (via `answerEligibility`). */
export interface IPrescreeningEligibilityForService {
  prescreeningEligibilityForService(req: Request, res: Response): Promise<void>;
}

export function createPrescreeningEligibilityInternalRoutes(controller: IPrescreeningEligibilityForService): Router {
  const router = Router();
  router.post('/prescreening/eligibility', routeClass('service'), requirePrescreeningService, (req: Request, res: Response) =>
    controller.prescreeningEligibilityForService(req, res),
  );
  return router;
}
