import { Router, Request, Response } from 'express';
import { routeClass } from '@modules/identity/permissions';
import { reportError } from '@shared/logging';
import type { FireResult } from '../application/FireStepUseCase';

// Spec 123 T041 (DF-24): alvo da Cloud Task `regua-<stepId>`. O corpo da task leva só o stepId; o guard
// (`internalAuthMiddleware`, OIDC ou X-Internal-Secret) é montado no index.ts, como nas demais rotas internas.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createReguaInternalRoutes(fire: { execute(stepId: string): Promise<FireResult> }): Router {
  const router = Router();
  router.post('/regua/steps/:id/fire', routeClass('service'), async (req: Request, res: Response) => {
    const { id } = req.params;
    if (!UUID.test(id)) {
      res.status(400).json({ error: 'invalid step id' });
      return;
    }
    try {
      await fire.execute(id); // todo desfecho de negócio (enviado, pulado, cancelado...) é 204: a task não re-tenta
      res.status(204).end();
    } catch (err) {
      // Falha transitória (ex.: SendGrid 5xx): 500 faz o Cloud Tasks re-tentar. Só nome do erro: a mensagem pode ecoar dado pessoal.
      const failure = new Error('ReguaFireFailed');
      failure.name = err instanceof Error ? err.name : 'Error';
      reportError(failure, { source: 'reguaInternalRoutes:fire', stepId: id });
      res.status(500).json({ error: 'fire failed' });
    }
  });
  return router;
}
