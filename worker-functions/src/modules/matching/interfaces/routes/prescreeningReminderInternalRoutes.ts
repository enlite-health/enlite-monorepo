/**
 * `POST /prescreening/reminders` (montada em `/api/internal`), corpo `{ sessionId, workerId, jobPostingId, whatsapp_allowed? }` (uuids; `whatsapp_allowed` = aceite do aviso, ausente = false). Chamada pelo
 * prescreening-service (spec 120 §9.3) com o OIDC da própria SA: MESMA guarda da rota de elegibilidade (`PRESCREENING_ALLOWED_SAS`).
 * Responde DEPOIS do envio: 200 `{skipped:true,reason}` | 200 `{skipped:false,status}` · 400 corpo inválido.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { reportError } from '@shared/logging';
import { routeClass } from '@modules/identity/permissions';
import { requirePrescreeningService } from './prescreeningEligibilityInternalRoutes';

export interface IPrescreeningReminderSender {
  execute(input: { sessionId: string; workerId: string; jobPostingId: string; whatsappAllowed?: boolean }): Promise<{ skipped: boolean; reason?: string; status?: string; channel?: string }>;
}

const BodySchema = z.object({ sessionId: z.string().uuid(), workerId: z.string().uuid(), jobPostingId: z.string().uuid(), whatsapp_allowed: z.boolean().optional() });

export function createPrescreeningReminderInternalRoutes(sender: IPrescreeningReminderSender): Router {
  const router = Router();
  router.post('/prescreening/reminders', routeClass('service'), requirePrescreeningService, async (req: Request, res: Response) => {
    const body = BodySchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'invalid_body' });
    try {
      return res.status(200).json(await sender.execute({ sessionId: body.data.sessionId, workerId: body.data.workerId, jobPostingId: body.data.jobPostingId, whatsappAllowed: body.data.whatsapp_allowed === true }));
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      const { sessionId, workerId, jobPostingId } = body.data;
      reportError(e, { source: 'PrescreeningReminderRoute', sessionId, workerId, jobPostingId }); // só ids
      return res.status(500).json({ error: 'reminder_failed' });
    }
  });
  return router;
}
