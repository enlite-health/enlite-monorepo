import { Router, Request, Response } from 'express';
import { routeClass } from '@modules/identity/permissions';
import { PartnerAuthMiddleware } from '../middleware/PartnerAuthMiddleware';
import { TwilioWebhookController } from '@modules/notification/interfaces/controllers/TwilioWebhookController';
import { InboundWhatsAppController } from '@modules/notification/interfaces/controllers/InboundWhatsAppController';
import { PeriskopeWebhookController } from '@modules/notification/interfaces/controllers/PeriskopeWebhookController';

/**
 * Cria o router unificado de webhooks.
 * Reutilizado tanto para /api/webhooks/ (produção) quanto /api/webhooks-test/ (teste).
 * O PartnerAuthMiddleware determina isTest com base no prefixo da URL.
 */
export function createWebhookRoutes(
  partnerAuth: PartnerAuthMiddleware,
  inboundWhatsAppController?: InboundWhatsAppController,
  periskopeWebhookController?: PeriskopeWebhookController,
): Router {
  const router = Router();
  const twilioController = new TwilioWebhookController();

  // ── Talentum — desligada (spec 120). 410 ANTES do partnerAuth: nenhuma chave, válida ou não,
  // chega a autenticar. A inbox/processador/redrive ficam (dado histórico).
  router.post('/talentum/prescreening', routeClass('service'), (_req: Request, res: Response) => {
    res.status(410).json({ success: false, error: 'TALENTUM_DISABLED' });
  });

  // ── Twilio Status — auth próprio via X-Twilio-Signature (sem partner key) ──
  router.post(
    '/twilio/status',
    routeClass('service'),
    (req: Request, res: Response) => twilioController.handleStatusCallback(req, res),
  );

  // ── Twilio Inbound — respostas do worker via WhatsApp (Step 7) ──
  if (inboundWhatsAppController) {
    router.post(
      '/twilio/inbound',
      routeClass('service'),
      (req: Request, res: Response) => inboundWhatsAppController.handleInbound(req, res),
    );
  }

  // ── Periskope Inbound — webhook message.created, auth via x-periskope-signature ──
  if (periskopeWebhookController) {
    router.post(
      '/periskope/inbound',
      routeClass('service'),
      (req: Request, res: Response) => periskopeWebhookController.handleWebhook(req, res),
    );
  }

  return router;
}
