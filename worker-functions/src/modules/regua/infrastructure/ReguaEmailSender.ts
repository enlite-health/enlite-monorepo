import { randomUUID } from 'crypto';
import sgMail from '@sendgrid/mail';
import type { EmailSender } from '../application/ports';

// Mesmo remetente do EmailService (EmailService.ts:39-41). Este adapter NÃO loga: `to`, assunto e corpo são PII (DF-24).
const FROM = () => ({ email: process.env.EMAIL_FROM || 'enlite@enlite.health', name: 'Enlite' });

/** Sink de teste: não sai da máquina; devolve um id sintético. */
export class SinkReguaEmailSender implements EmailSender {
  async send(_input: { to: string; subject: string; html: string }): Promise<{ messageId: string }> {
    return { messageId: `test-sink-${randomUUID()}` };
  }
}

/**
 * SendGrid direto (EmailService.send é private e devolve void, não serve para o x-message-id).
 * Replica a guarda assertCanSend (EmailService.ts:215-225): em NODE_ENV=test nunca envia, sem chave não envia.
 */
export class SendGridReguaEmailSender implements EmailSender {
  constructor(private readonly apiKey: string) {}

  async send(input: { to: string; subject: string; html: string }): Promise<{ messageId: string }> {
    if (process.env.NODE_ENV === 'test') throw new Error('[regua-email] envio não realizado — ambiente de teste');
    if (!this.apiKey) throw new Error('[regua-email] envio não realizado — sem SENDGRID_API_KEY');
    sgMail.setApiKey(this.apiKey);
    let res: [{ headers: Record<string, unknown> }, unknown];
    try {
      res = (await sgMail.send({ to: input.to, from: FROM(), subject: input.subject, html: input.html })) as typeof res;
    } catch (err) {
      // O erro do SDK pode ecoar o corpo da request: só o código sai daqui, nunca a mensagem.
      const e = new Error('[regua-email] SendGrid recusou o envio');
      (e as Error & { code?: unknown }).code = (err as { code?: unknown })?.code;
      throw e;
    }
    const id = res[0]?.headers?.['x-message-id'];
    if (typeof id !== 'string' || !id) throw new Error('[regua-email] SendGrid aceitou sem x-message-id');
    return { messageId: id };
  }
}

export function buildReguaEmailSender(): EmailSender {
  return process.env.NODE_ENV === 'test' ? new SinkReguaEmailSender() : new SendGridReguaEmailSender(process.env.SENDGRID_API_KEY ?? '');
}
