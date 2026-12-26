/**
 * workerDocumentPolicy.ts
 *
 * Single source of truth for required-document rules per profession.
 *
 * Required fields by profession (migration 212 — verso OPCIONAL):
 *   AT      (profession = 'AT')           : DNI frente + Antecedentes + CV + Cert AT
 *   CUIDADOR (profession != 'AT', not null): DNI frente + Antecedentes
 *   UNKNOWN (profession = null or '')     : same as CUIDADOR (base set)
 *
 * OPTIONAL for everyone: identity_document_back (DNI verso), liability_insurance,
 *   professional_registration, monotributo_certificate.
 *
 * Three parallel representations are exported for each consumer:
 *   - SQL column names  → WorkerDocumentsRepository / recalculateStatus
 *   - JSONB slugs       → workerDocumentFilters / document_validations keys
 *   - camelCase fields  → TS DTOs / computeStatus
 */

import type { DocumentsStatus } from '../domain/WorkerDocuments';

export type ProfessionClass = 'AT' | 'CUIDADOR' | 'UNKNOWN';

/**
 * Classify a raw profession string into a canonical class.
 *
 * 'AT'                                     → AT
 * 'CAREGIVER' | 'NURSE' | 'KINESIOLOGIST'
 *   | 'PSYCHOLOGIST' (any non-empty, non-null, non-AT string) → CUIDADOR
 * null / ''                                → UNKNOWN
 */
export function classifyProfession(profession: string | null): ProfessionClass {
  if (profession === 'AT') return 'AT';
  if (profession !== null && profession !== '') return 'CUIDADOR';
  return 'UNKNOWN';
}

/** SQL column names shared by all professions. */
const BASE_COLUMNS: readonly string[] = [
  'identity_document_url',
  // identity_document_back_url: OPCIONAL desde migration 212 — removido do gate obrigatório
  'criminal_record_url',
] as const;

/** SQL column names required only for AT (appended to BASE_COLUMNS). */
const AT_EXTRA_COLUMNS: readonly string[] = [
  'resume_cv_url',
  'at_certificate_url',
] as const;

/** JSONB slug names shared by all professions. */
const BASE_SLUGS: readonly string[] = [
  'identity_document',
  // identity_document_back: OPCIONAL desde migration 212 — removido do gate obrigatório
  'criminal_record',
] as const;

/** JSONB slug names required only for AT (appended to BASE_SLUGS). */
const AT_EXTRA_SLUGS: readonly string[] = [
  'resume_cv',
  'at_certificate',
] as const;

/** camelCase field names shared by all professions. */
const BASE_CAMEL: readonly string[] = [
  'identityDocumentUrl',
  // identityDocumentBackUrl: OPCIONAL desde migration 212 — removido do gate obrigatório
  'criminalRecordUrl',
] as const;

/** camelCase field names required only for AT (appended to BASE_CAMEL). */
const AT_EXTRA_CAMEL: readonly string[] = [
  'resumeCvUrl',
  'atCertificateUrl',
] as const;

/**
 * Returns the list of required SQL column names for the given profession.
 * Used by WorkerDocumentsRepository.computeStatus and recalculateStatus.
 */
export function getRequiredColumns(profession: string | null): string[] {
  const cls = classifyProfession(profession);
  if (cls === 'AT') return [...BASE_COLUMNS, ...AT_EXTRA_COLUMNS];
  return [...BASE_COLUMNS];
}

/**
 * Returns the list of required JSONB slug names for the given profession.
 * Used by workerDocumentFilters and document_validations queries.
 */
export function getRequiredSlugs(profession: string | null): string[] {
  const cls = classifyProfession(profession);
  if (cls === 'AT') return [...BASE_SLUGS, ...AT_EXTRA_SLUGS];
  return [...BASE_SLUGS];
}

/**
 * Returns the list of required camelCase field names for the given profession.
 * Used by WorkerDocumentsRepository to feed computeDocumentsStatus.
 */
export function getRequiredCamelFields(profession: string | null): string[] {
  const cls = classifyProfession(profession);
  if (cls === 'AT') return [...BASE_CAMEL, ...AT_EXTRA_CAMEL];
  return [...BASE_CAMEL];
}

/**
 * Compute documents_status from the values of the required documents (getRequiredColumns / getRequiredCamelFields).
 * Owner of the rule: used by WorkerDocumentsRepository and by the merge (WorkerMergeDocumentFill).
 *
 * Status semantics:
 *   pending    → 0 required fields filled
 *   incomplete → at least 1 but not all required fields filled
 *   submitted  → all required fields present
 */
export function computeDocumentsStatus(requiredValues: readonly unknown[]): DocumentsStatus {
  const filled = requiredValues.filter((value) => !!value).length;

  if (filled === 0) return 'pending';
  if (filled < requiredValues.length) return 'incomplete';
  return 'submitted';
}
