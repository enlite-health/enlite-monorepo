import { Request, Response, RequestHandler } from 'express';
import { z } from 'zod';
import { reportError } from '@shared/logging';
import { consumeReguaReply } from '../application/consumeReguaReply';
import type { ReguaReplyInput, ReguaReplyOutcome } from '../application/replyPorts';

// O número da régua entrega o inbound ao Chatwoot → Luz (triage-service); o webhook da Twilio não vê a resposta. A Luz pergunta
// aqui antes de responder. O Chatwoot só dá texto: sem payload nem SID da mensagem respondida (o caso de uso acha pelo telefone).
const Body = z.object({
  phone: z.string().trim().min(1),
  text: z.string(),
  messageId: z.string().optional(), // só rastreio: reentrega já é idempotente na régua (passo único, recusa/motivo/horário sem efeito 2x)
});

export function createReguaInboundReplyHandler(reply: { execute(input: ReguaReplyInput): Promise<ReguaReplyOutcome> }): RequestHandler {
  return async (req: Request, res: Response) => {
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid body' });
      return;
    }
    const { phone, text } = parsed.data;
    // Falha da régua = consumed:false com 200 (fail open): a Luz responde como sempre.
    const consumed = await consumeReguaReply(reply, { phone, body: text.trim(), buttonPayload: '', originalSid: '' }, reportError, 'reguaInboundReplyRoute');
    res.status(200).json({ consumed });
  };
}
