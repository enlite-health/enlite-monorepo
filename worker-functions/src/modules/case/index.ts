/**
 * case module — barrel export.
 * External code MUST import only from this file.
 * Direct imports from case/domain/* or case/infrastructure/* are forbidden
 * (enforced by lint rule in .eslintrc.js).
 */

// Domain enums
export type { DependencyLevel } from './domain/enums/DependencyLevel';
export { DEPENDENCY_LEVELS, isDependencyLevel } from './domain/enums/DependencyLevel';
export type { Sex } from './domain/enums/Sex';
export { SEXES, isSex } from './domain/enums/Sex';
export type { DocumentType } from './domain/enums/DocumentType';
export { DOCUMENT_TYPES, isDocumentType } from './domain/enums/DocumentType';
export type { Relationship } from './domain/enums/Relationship';
export { RELATIONSHIPS, isRelationship } from './domain/enums/Relationship';
export type { ClinicalSpecialty } from './domain/enums/ClinicalSpecialty';
export { CLINICAL_SPECIALTIES, isClinicalSpecialty } from './domain/enums/ClinicalSpecialty';
export type { AcquisitionChannel } from './domain/enums/AcquisitionChannel';
export { ACQUISITION_CHANNELS, isAcquisitionChannel } from './domain/enums/AcquisitionChannel';
export type { AttentionReason } from './domain/enums/AttentionReason';
export { ATTENTION_REASONS, isAttentionReason } from './domain/enums/AttentionReason';
export type { PatientStatus } from './domain/enums/PatientStatus';
export { PATIENT_STATUSES, isPatientStatus } from './domain/enums/PatientStatus';

// Domain types
export type { PatientIdentity } from './domain/PatientIdentity';
export type { PatientClinical } from './domain/PatientClinical';
export type {
  PatientResponsible,
  PatientResponsibleInput,
  ContactChannelValidationInput,
} from './domain/PatientResponsible';
export { validateContactChannel } from './domain/PatientResponsible';

// Application
export { PatientService } from './application/PatientService';
export type {
  PatientServiceUpsertInput,
  UpsertFromClickUpOptions,
  MissingContactStrategy,
} from './application/PatientService';
export { GetPatientByIdUseCase } from './application/GetPatientByIdUseCase';
export type { GetPatientByIdOutput } from './application/GetPatientByIdUseCase';

// Infrastructure (exposed for explicit consumers like backfill scripts)
export { PatientIdentityRepository } from './infrastructure/PatientIdentityRepository';
export { PatientClinicalRepository } from './infrastructure/PatientClinicalRepository';
export { PatientResponsibleRepository } from './infrastructure/PatientResponsibleRepository';
export { PatientQueryRepository } from './infrastructure/PatientQueryRepository';
// Task 3.3 (`campos-admissao`): a Cobertura Verificada MÚLTIPLA. Migration 285.
export {
  PatientInsuranceVerifiedRepository,
  classifyInsuranceLabels,
} from './infrastructure/PatientInsuranceVerifiedRepository';
export type {
  PatientInsuranceVerifiedWriteInput,
  PatientInsuranceVerifiedResult,
  PatientInsuranceVerifiedRow,
  PatientInsuranceVerifiedOutcome,
} from './infrastructure/PatientInsuranceVerifiedRepository';
// Task 4.2 (`campos-admissao`): o Tipo de Dispositivo MÚLTIPLO. Migrations 287 e 290.
export { PatientDeviceTypeRepository } from './infrastructure/PatientDeviceTypeRepository';
export type {
  PatientDeviceTypeWriteInput,
  PatientDeviceTypeResult,
  PatientDeviceTypeOutcome,
} from './infrastructure/PatientDeviceTypeRepository';

// Task 2.2 (`campos-admissao`): o rótulo CRU da origem, ao lado do derivado. Migration 284.
export {
  PatientSourceLabelRepository,
  PatientSourceLabelCeilingError,
  PATIENT_SOURCE_LABEL_CEILING,
  sourceLabelsRead,
  sourceLabelsUnreadable,
} from './infrastructure/PatientSourceLabelRepository';
export type {
  PatientSourceLabelWriteInput,
  PatientSourceLabelWriteResult,
  PatientSourceLabelRejection,
  PatientSourceLabelRejectionReason,
  PatientSourceLabelRow,
  PatientSourceLabelRejectionRow,
  PatientSourceLabelsRead,
  PatientSourceLabelWriteOutcome,
} from './infrastructure/PatientSourceLabelRepository';
export type { PatientIdentityUpsertInput } from './infrastructure/PatientIdentityRepository';
export type { PatientClinicalUpsertInput } from './infrastructure/PatientClinicalRepository';
export type {
  PatientListRow,
  PatientStatsRow,
  PatientDetailRow,
  PatientResponsibleDetail,
  PatientAddressDetail,
  PatientProfessionalDetail,
} from './infrastructure/PatientQueryRepository';

// Interfaces
export { AdminPatientsController } from './interfaces/controllers/AdminPatientsController';
export { createAdminPatientsRoutes } from './interfaces/routes/adminPatientsRoutes';
