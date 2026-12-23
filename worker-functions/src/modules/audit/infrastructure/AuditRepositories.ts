import { DatabaseConnection } from '@shared/database/DatabaseConnection';
import { Pool } from 'pg';
import { WorkerDocExpiry, UpdateDocExpiryDTO } from '@modules/worker';

/** `undefined` quando a linha não vem da view (`findByWorkerId` lê `worker_documents`): a flag some do JSON. */
function statusIs(status: unknown, expected: 'EXPIRED' | 'EXPIRING_SOON'): boolean | undefined {
  return status === undefined ? undefined : status === expected;
}

// =====================================================
// DocExpiryRepository
// Gerencia vencimentos de documentos (migration 015)
// =====================================================
export class DocExpiryRepository {
  private pool: Pool;
  constructor() { this.pool = DatabaseConnection.getInstance().getPool(); }

  async update(dto: UpdateDocExpiryDTO): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [dto.workerId];
    let idx = 2;

    if (dto.criminalRecordExpiry !== undefined) {
      sets.push(`criminal_record_expiry = $${idx++}`);
      values.push(dto.criminalRecordExpiry);
    }
    if (dto.insuranceExpiry !== undefined) {
      sets.push(`insurance_expiry = $${idx++}`);
      values.push(dto.insuranceExpiry);
    }
    if (dto.professionalRegExpiry !== undefined) {
      sets.push(`professional_reg_expiry = $${idx++}`);
      values.push(dto.professionalRegExpiry);
    }

    if (sets.length === 0) return;

    await this.pool.query(
      `INSERT INTO worker_documents (worker_id, documents_status)
       VALUES ($1, 'pending')
       ON CONFLICT (worker_id) DO NOTHING`,
      [dto.workerId]
    );

    await this.pool.query(
      `UPDATE worker_documents SET ${sets.join(', ')}, updated_at = NOW() WHERE worker_id = $1`,
      values
    );
  }

  async findByWorkerId(workerId: string): Promise<WorkerDocExpiry | null> {
    const result = await this.pool.query(
      `SELECT worker_id, criminal_record_expiry, insurance_expiry, professional_reg_expiry
       FROM worker_documents WHERE worker_id = $1`,
      [workerId]
    );
    if (!result.rows[0]) return null;
    return this.mapRow(result.rows[0]);
  }

  // `_daysAhead` é ignorado: a janela de 30 dias é fixa na view.
  async findExpiringSoon(_daysAhead = 30): Promise<WorkerDocExpiry[]> {
    // A view (096) expõe o estado por documento: EXPIRED | EXPIRING_SOON | VALID (sem data também é VALID).
    const result = await this.pool.query(
      `SELECT * FROM workers_docs_expiry_alert
       WHERE criminal_record_status <> 'VALID'
          OR insurance_status <> 'VALID'
          OR professional_reg_status <> 'VALID'`,
    );
    return result.rows.map(this.mapRow);
  }

  private mapRow(row: Record<string, unknown>): WorkerDocExpiry {
    return {
      workerId: row.worker_id as string,
      criminalRecordExpiry: row.criminal_record_expiry ? new Date(row.criminal_record_expiry as string) : null,
      insuranceExpiry: row.insurance_expiry ? new Date(row.insurance_expiry as string) : null,
      professionalRegExpiry: row.professional_reg_expiry ? new Date(row.professional_reg_expiry as string) : null,
      criminalExpiringSoon: statusIs(row.criminal_record_status, 'EXPIRING_SOON'),
      insuranceExpiringSoon: statusIs(row.insurance_status, 'EXPIRING_SOON'),
      profregExpiringSoon: statusIs(row.professional_reg_status, 'EXPIRING_SOON'),
      criminalExpired: statusIs(row.criminal_record_status, 'EXPIRED'),
      insuranceExpired: statusIs(row.insurance_status, 'EXPIRED'),
      profregExpired: statusIs(row.professional_reg_status, 'EXPIRED'),
    };
  }
}
