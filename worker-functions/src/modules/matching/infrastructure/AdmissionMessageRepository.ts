import type { Pool } from 'pg';
import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { patientWrite } from '@modules/case/infrastructure/PatientWritePg';
import type {
  AdmissionMessageKind,
  AdmissionMessageRecord,
  AdmissionMessageStatus,
  AdmissionMessageStore,
} from '../application/ports/AdmissionMessagingPorts';

interface MessageRow {
  id: string;
  appointment_id: string;
  kind: AdmissionMessageKind;
  attempt: number;
  status: AdmissionMessageStatus;
  twilio_sid: string | null;
}

function toRecord(r: MessageRow): AdmissionMessageRecord {
  return { id: r.id, appointmentId: r.appointment_id, kind: r.kind, attempt: r.attempt, status: r.status, twilioSid: r.twilio_sid };
}

/**
 * AdmissionMessageRepository — `admission_messages` (migration 504). O claim é UMA instrução atômica
 * (`INSERT … ON CONFLICT DO NOTHING RETURNING`): não abre transação nem `connect()` cru (T11). A tabela não tem DELETE.
 */
export class AdmissionMessageRepository implements AdmissionMessageStore {
  constructor(private readonly db: Pool = DatabaseConnection.getInstance().getPool()) {}

  async claim(input: {
    appointmentId: string;
    kind: AdmissionMessageKind;
    attempt: number;
    requestedByUid?: string | null;
  }): Promise<string | null> {
    return patientWrite.admissionMessages.claim({ ...input, requestedByUid: input.requestedByUid ?? null }, this.db);
  }

  async setStatus(id: string, status: AdmissionMessageStatus, twilioSid?: string | null): Promise<void> {
    await patientWrite.admissionMessages.setStatus(id, status, twilioSid ?? null, this.db);
  }

  async listAttempts(appointmentId: string, kind: AdmissionMessageKind): Promise<AdmissionMessageRecord[]> {
    const res = await this.db.query<MessageRow>(
      `SELECT id, appointment_id, kind, attempt, status, twilio_sid
         FROM admission_messages
        WHERE appointment_id = $1 AND kind = $2
        ORDER BY attempt ASC`,
      [appointmentId, kind],
    );
    return res.rows.map(toRecord);
  }

  async loadAppointmentWindow(appointmentId: string): Promise<{ slotStart: Date; status: string } | null> {
    const res = await this.db.query<{ slot_start: Date; status: string }>(
      `SELECT slot_start, status FROM admission_appointments WHERE id = $1`,
      [appointmentId],
    );
    const row = res.rows[0];
    return row ? { slotStart: new Date(row.slot_start), status: row.status } : null;
  }

  async applyDeliveryStatus(
    twilioSid: string,
    status: 'sent' | 'delivered' | 'read' | 'failed' | 'undelivered',
  ): Promise<AdmissionMessageRecord | null> {
    // Callbacks da Twilio chegam fora de ordem: entregue/lida nunca regride para enviada/falha.
    const row = await patientWrite.admissionMessages.applyDeliveryStatus(twilioSid, status, this.db);
    return row ? toRecord(row as MessageRow) : null;
  }
}
