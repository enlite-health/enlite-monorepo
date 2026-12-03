import { EmailService } from '@modules/identity/infrastructure/EmailService';
import type { ReportMailer } from '../application/ports/EnquadreReportPorts';

/** `ReportMailer` sobre o `EmailService` (SendGrid, remetente `enlite@enlite.health`). Erro do canal propaga: a rota vira 500. */
export class EmailReportMailer implements ReportMailer {
  constructor(private readonly email: Pick<EmailService, 'sendHtmlReport'> = new EmailService()) {}

  send(to: string, subject: string, html: string): Promise<void> {
    return this.email.sendHtmlReport(to, subject, html);
  }
}
