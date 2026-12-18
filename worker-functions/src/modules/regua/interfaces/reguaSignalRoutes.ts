import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { reportError } from '@shared/logging';
import type { AuthMiddleware } from '@modules/identity';
import type { PermissionFamily } from '@modules/identity/interfaces/middleware/PermissionMiddleware';
import { SIGNAL_RESOLUTIONS } from '../domain/signalResolution';
import type { ResolveReguaSignalUseCase } from '../application/ResolveReguaSignalUseCase';

// Spec 123 T061 (DF-14, DF-25): botão do recrutador no card do Kanban. Montada no router da família `admin.vacancies`
// (caminho real: POST /api/admin/vacancies/:id/regua-signals/:signalId/resolve), com a MESMA célula das demais escritas do Kanban.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bodySchema = z.object({ resolution: z.enum(SIGNAL_RESOLUTIONS) });

export type ReguaSignalRouteDeps = {
  auth: Pick<AuthMiddleware, 'requireStaff'>;
  perm: PermissionFamily;
  resolve: Pick<ResolveReguaSignalUseCase, 'execute'>;
};

export function registerReguaSignalRoutes(router: Router, { auth, perm, resolve }: ReguaSignalRouteDeps): void {
  router.post(
    '/vacancies/:id/regua-signals/:signalId/resolve',
    auth.requireStaff(),
    perm.require('funnel', 'update'),
    async (req: Request, res: Response) => {
      const { id, signalId } = req.params;
      const body = bodySchema.safeParse(req.body);
      if (!UUID.test(id) || !UUID.test(signalId) || !body.success) {
        res.status(400).json({ success: false, error: 'invalid_request' });
        return;
      }
      try {
        const { status } = await resolve.execute({ vacancyId: id, signalId, resolution: body.data.resolution });
        if (status === 'RESOLVED') res.json({ success: true });
        else if (status === 'NOT_FOUND') res.status(404).json({ success: false, error: 'signal_not_found' });
        else if (status === 'ALREADY_RESOLVED') res.status(409).json({ success: false, error: 'signal_already_resolved' });
        else res.status(422).json({ success: false, error: 'resolution_not_allowed_for_signal' });
      } catch (err) {
        // Só o nome do erro: a mensagem do provedor pode ecoar dado pessoal (DF-24).
        const failure = new Error('ReguaSignalResolveFailed');
        failure.name = err instanceof Error ? err.name : 'Error';
        reportError(failure, { source: 'reguaSignalRoutes:resolve', signalId });
        res.status(500).json({ success: false, error: 'resolve_failed' });
      }
    },
  );
}
