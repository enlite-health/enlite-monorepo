import type { EnquadreWeeklyReport } from '../../domain/enquadreWeeklyReport';

/** Lê os agregados da semana (domingo a sábado em BA) que contém `referenceDate` (`YYYY-MM-DD`). Só leitura, só contagens. */
export interface EnquadreReportReader {
  read(referenceDate: string): Promise<EnquadreWeeklyReport>;
}

/** Envia um relatório HTML a UM destinatário. Lança se o canal falhar (a rota devolve 500 e o Scheduler re-tenta). */
export interface ReportMailer {
  send(to: string, subject: string, html: string): Promise<void>;
}
