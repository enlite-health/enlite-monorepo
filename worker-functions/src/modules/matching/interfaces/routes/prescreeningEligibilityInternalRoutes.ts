/**
 * Rota interna de elegibilidade do pré-screening (spec 114): o prescreening-service pergunta pela prestadora (uid Firebase) e pela
 * vaga, com o OIDC da PRÓPRIA SA — serve aos dois BFFs sem repassar o JWT de ninguém.
 *
 *  - `POST /prescreening/eligibility` (montada em `/api/internal`), corpo `{ uid, jobPostingId }` (uid no corpo, nunca na URL: a URL
 *    cai no log de acesso). Resposta = a da rota pública `GET /api/worker-applications/prescreening-eligibility`, pela MESMA função
 *    do controller (`WorkerApplicationsController.answerEligibility`): 200 `{ worker, vacancy }` · 404 · 400 · 503 · 500.
 *
 * Guarda: mesmo mecanismo das rotas internas (`internalAuthMiddleware`: OIDC do Google com audience `CLOUD_RUN_SERVICE_URL`), MAIS
 * `email_verified` e e-mail na allowlist `PRESCREENING_ALLOWED_SAS` (vírgula), sem `X-Internal-Secret` — guarda da fábrica `createServiceOidcGuard`. Allowlist vazia/ausente → 403 sempre (fail-closed).
 */
import { Router, type Request, type Response } from 'express';
import { routeClass } from '@modules/identity/permissions';
import { createServiceOidcGuard } from '@shared/http/serviceOidcGuard';

export const PRESCREENING_ALLOWLIST_ENV = 'PRESCREENING_ALLOWED_SAS';

export const requirePrescreeningService = createServiceOidcGuard({ envName: PRESCREENING_ALLOWLIST_ENV, label: 'prescreening-eligibility' });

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
