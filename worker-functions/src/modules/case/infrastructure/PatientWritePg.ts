import type { PatientWritePort } from '../application/ports/PatientWritePort';
import {
  admissionAppointmentWrites,
  admissionChromeReportWrites,
  admissionEventWrites,
  admissionMessageWrites,
} from './PatientWriteAdmissionPg';
import { tactiqWrites } from './PatientWriteTactiqPg';

/**
 * Adaptador Postgres do `PatientWritePort` (T301): sem estado e sem pool próprio — cada operação roda no executor que o
 * chamador passa (pool, ou o client da transação dele: DF-9). O SQL é o que já existia nos escritores de fora do módulo.
 */
export const patientWrite: PatientWritePort = {
  admissionAppointments: admissionAppointmentWrites,
  admissionMessages: admissionMessageWrites,
  admissionEvents: admissionEventWrites,
  admissionChromeReports: admissionChromeReportWrites,
  tactiq: tactiqWrites,

  async insertPatientAddressClickupSync({ patientId, addressFormatted, addressRaw, lat, lng }, ex) {
    // Spec 019 (B4): `address_type` nasce NULL ("sin especificar"); a lista fechada por parentesco só entra via PATCH
    // (AdminPatientAddressesController, único escritor de valor autorizado).
    const inserted = await ex.query(
      `INSERT INTO patient_addresses
         (patient_id, address_formatted, address_raw, display_order, source, lat, lng)
       VALUES ($1, $2, $3,
         (SELECT COALESCE(MAX(display_order), 0) + 1 FROM patient_addresses WHERE patient_id = $1 AND archived_at IS NULL),
         'clickup_sync', $4, $5)
       RETURNING id`,
      [patientId, addressFormatted, addressRaw ?? null, lat, lng],
    );
    return inserted.rows[0].id;
  },

  async insertPatientAddressAdminReview({ patientId, addressFormatted, addressRaw, lat, lng }, ex) {
    const insertResult = await ex.query(
      `INSERT INTO patient_addresses
         (patient_id, address_formatted, address_raw, source, lat, lng)
       VALUES ($1, $2, $3, 'admin_review', $4, $5)
       RETURNING id`,
      [patientId, addressFormatted, addressRaw ?? null, lat, lng],
    );
    return insertResult.rows[0].id;
  },

  async findOrCreateCoordinatorId(name, ex) {
    const result = await ex.query(
      `INSERT INTO coordinators (name)
     VALUES ($1)
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
      [name.trim()],
    );
    return result.rows[0].id;
  },

  async applyVacancyCreatePatientOverrides(pat, updatePatient, ex) {
    const setClauses: string[] = [];
    const auditEntries: Array<{ field: string; old: string | null; new: string }> = [];
    const updateParams: unknown[] = [pat.id];

    if (updatePatient.pathology_types !== undefined) {
      updateParams.push(String(updatePatient.pathology_types));
      setClauses.push(`diagnosis = $${updateParams.length}`);
      auditEntries.push({ field: 'diagnosis', old: pat.diagnosis, new: String(updatePatient.pathology_types) });
    }
    if (updatePatient.dependency_level !== undefined) {
      updateParams.push(String(updatePatient.dependency_level));
      setClauses.push(`dependency_level = $${updateParams.length}`);
      auditEntries.push({ field: 'dependency_level', old: pat.dependency_level, new: String(updatePatient.dependency_level) });
    }

    if (setClauses.length > 0) {
      await ex.query(
        `UPDATE patients SET ${setClauses.join(', ')}, updated_at = NOW() WHERE id = $1`,
        updateParams,
      );
      for (const e of auditEntries) {
        await ex.query(
          `INSERT INTO patient_field_overrides_audit
             (patient_id, field_name, old_value, new_value, source)
           VALUES ($1, $2, $3, $4, 'vacancy_create_pdf')`,
          [pat.id, e.field, e.old, e.new],
        );
      }
    }
  },

  async recordSourceLabelRejection({ patientId, fieldName, rawLabel, reason, source }, ex) {
    // `unmapped` grava o rótulo (dado acionável); `unreadable` NÃO grava valor (raw_label NULO) e o ON CONFLICT mira o
    // índice PARCIAL da migration 329 — o de 4 colunas não deduplica NULO (ver ClickUpDiagnosisRejectionRepository).
    if (reason === 'unmapped') {
      await ex.query(
        `INSERT INTO patient_source_label_rejections
         (patient_id, field_name, raw_label, reason, source)
       VALUES ($1, $2, $3, 'unmapped', $4)
       ON CONFLICT (patient_id, field_name, raw_label, reason) DO UPDATE
         SET occurrences  = patient_source_label_rejections.occurrences + 1,
             rejected_at  = NOW()`,
        [patientId, fieldName, rawLabel, source],
      );
      return;
    }
    await ex.query(
      `INSERT INTO patient_source_label_rejections
         (patient_id, field_name, raw_label, reason, source)
       VALUES ($1, $2, NULL, 'unreadable', $3)
       ON CONFLICT (patient_id, field_name, reason) WHERE raw_label IS NULL DO UPDATE
         SET occurrences  = patient_source_label_rejections.occurrences + 1,
             rejected_at  = NOW()`,
      [patientId, fieldName, source],
    );
  },

  async insertAnaCarePatientDocument(params, ex) {
    const res = await ex.query(
      `INSERT INTO ana_care_patient_document
         (ana_care_patient_id, document_number, document_type, registered_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, ana_care_patient_id, document_number, document_type, registered_by, created_at, updated_at`,
      [params.anaCarePatientId, params.documentNumber, params.documentType, params.registeredBy],
    );
    return res.rows[0];
  },
};
