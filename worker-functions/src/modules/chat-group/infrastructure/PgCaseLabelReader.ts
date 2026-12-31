/** `CaseLabelReaderPort` in SQL, under the database context of the request. Ids, case numbers and names; the use case decides who sees a name. */
import type { Pool } from 'pg';
import { withActorContext } from '@shared/database/actorContext';
import type { CaseLabelReaderPort, PatientCaseNumber } from '../application/ports/ChatGroupPorts';

export class PgCaseLabelReader implements CaseLabelReaderPort {
  constructor(private readonly db: Pool) {}

  async listCaseNumbers(countries: readonly string[]): Promise<PatientCaseNumber[]> {
    const { rows } = await withActorContext(this.db, (client) =>
      client.query<Omit<PatientCaseNumber, 'caseNumber'> & { caseNumber: string | number | null }>(
        `SELECT p.id AS "patientId", p.first_name AS "firstName", p.last_name AS "lastName",
                COALESCE(p.case_number, (SELECT MAX(jp.case_number) FROM job_postings jp WHERE jp.patient_id = p.id AND jp.deleted_at IS NULL)) AS "caseNumber"
           FROM patients p
          WHERE p.deleted_at IS NULL AND p.country = ANY($1::text[])`,
        [countries],
      ),
    );
    return rows.map((r) => ({ ...r, caseNumber: r.caseNumber === null ? null : Number(r.caseNumber) }));
  }
}
