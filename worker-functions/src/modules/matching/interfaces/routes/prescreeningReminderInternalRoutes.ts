/**
 * `POST /prescreening/reminders` (montada em `/api/internal`), corpo `{ sessionId, workerId, jobPostingId, whatsapp_allowed? }` (uuids; `whatsapp_allowed` = aceite do aviso, ausente = false). Chamada pelo
 * prescreening-service (spec 120 §9.3) com o OIDC da própria SA: MESMA guarda da rota de elegibilidade (`PRESCREENING_ALLOWED_SAS`).
 * DESLIGADA (spec 123 DF-7 / T053): o lembrete agora é da régua. A rota fica de pé só para task já enfileirada pelo prescreening-service
 * antigo não falhar: guarda de serviço + corpo válido → 204 SEM efeito (o sender NÃO é chamado) · 400 corpo inválido. Sai quando o
 * deploy do prescreening-service sem `scheduleReminder` esgotar a fila.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { routeClass } from '@modules/identity/permissions';
import { requirePrescreeningService } from './prescreeningEligibilityInternalRoutes';

export interface IPrescreeningReminderSender {
  execute(input: { sessionId: string; workerId: string; jobPostingId: string; whatsappAllowed?: boolean }): Promise<{ skipped: boolean; reason?: string; status?: string; channel?: string }>;
}

const BodySchema = z.object({ sessionId: z.string().uuid(), workerId: z.string().uuid(), jobPostingId: z.string().uuid(), whatsapp_allowed: z.boolean().optional() });

// `_sender` só mantém a assinatura do composition root (index.ts monta com o use case); a rota não o usa mais.
export function createPrescreeningReminderInternalRoutes(_sender?: IPrescreeningReminderSender): Router {
  const router = Router();
  router.post('/prescreening/reminders', routeClass('service'), requirePrescreeningService, (req: Request, res: Response) => {
    const body = BodySchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ error: 'invalid_body' });
    return res.status(204).end();
  });
  return router;
}
