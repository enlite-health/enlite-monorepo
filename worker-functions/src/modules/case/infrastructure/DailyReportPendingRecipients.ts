import type { Pool } from 'pg';
import type { AlertRecipient, AlertRecipientResolver } from '../application/ports/CoordinationAlertPorts';
import { resolveAlertRecipients } from './PresenceAlertRecipients';

/**
 * Quem recebe o alerta do informe pendente (change reporte-diario-pendente-om-cifra, DC-4): staff ATIVO com a célula `daily_report_pending:receive`
 * OU membro vivo do Acesso Master (precedente do alerta de presença) — enquanto os Master não concedem a célula nunca há zero destinatários.
 * Mesma consulta do alerta de presença (`resolveAlertRecipients`); só o literal da célula muda. Nenhum grupo é criado, ativado nem movido,
 * e a célula não é concedida a ninguém aqui: é ato da operação (D840).
 */
export class DailyReportPendingRecipients implements AlertRecipientResolver {
  constructor(private readonly db: Pool) {}

  resolve(): Promise<AlertRecipient[]> {
    return resolveAlertRecipients(this.db, (cells) => cells.includes('daily_report_pending:receive')); // `cells.includes('x:y')` literal: o scanner do catálogo reconhece este formato
  }
}
