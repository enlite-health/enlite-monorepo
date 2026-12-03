import { reportSubject, reportTotals, type EnquadreReportTotals } from '../domain/enquadreWeeklyReport';
import type { EnquadreReportReader, ReportMailer } from './ports/EnquadreReportPorts';
import { renderEnquadreReportHtml } from './renderEnquadreReportHtml';

export interface SendEnquadreDailyReportInput {
  to: string[];
  referenceDate: string;
  dryRun: boolean;
}

export interface SendEnquadreDailyReportResult {
  html: string;
  subject: string;
  totals: EnquadreReportTotals;
  sent: number;
}

/**
 * Relatório diário de enquadres por e-mail (spec 112). Lê a semana, monta o HTML e, fora do dry run, envia um e-mail por
 * destinatário. Um envio que falha interrompe e propaga: a rota devolve 500 e o Scheduler re-tenta (e-mail duplicado é o
 * pior caso aceito na spec).
 */
export class SendEnquadreDailyReportUseCase {
  constructor(
    private readonly reader: EnquadreReportReader,
    private readonly mailer: ReportMailer,
  ) {}

  async execute(input: SendEnquadreDailyReportInput): Promise<SendEnquadreDailyReportResult> {
    const report = await this.reader.read(input.referenceDate);
    const html = renderEnquadreReportHtml(report);
    const subject = reportSubject(report);
    let sent = 0;
    if (!input.dryRun) {
      for (const to of input.to) {
        await this.mailer.send(to, subject, html);
        sent += 1;
      }
    }
    return { html, subject, totals: reportTotals(report), sent };
  }
}
