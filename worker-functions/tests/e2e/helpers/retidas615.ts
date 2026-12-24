import { readFileSync } from 'fs';
import { join } from 'path';

// Fonte única das listas do patient-service: os testes 607 e 615 importam daqui (nada de cópia local).

// As 59 tabelas do dono `patient`, lidas de `architecture/ownership.json` (oráculo FORA da migration).
const ownership = JSON.parse(
  readFileSync(join(__dirname, '..', '..', '..', '..', 'architecture', 'ownership.json'), 'utf8'),
) as { tables: Record<string, { owner: string | null }> };
// Tables of the owner `patient` created after 607: the literal list of that migration cannot have them, and patient-service has no
// grant on them until a migration of its own gives it.
export const BORN_AFTER_607 = ['patient_itinerary_worker_request'];
export const TABELAS_PATIENT = Object.entries(ownership.tables)
  .filter(([, v]) => v.owner === 'patient')
  .map(([k]) => k.replace(/^public\./, ''))
  .filter((t) => !BORN_AFTER_607.includes(t))
  .sort();

// Retidas pela 607 (607_patient_service_roles.sql:20-27) — patients + 9 clínicas, até o corte da PHI (PR-E, #41).
// Literal de propósito: se alguém mexer na migration, o teste acusa.
// D868 / conformidade PR-5: `patients` ainda tem colunas clínicas vivas — só ganha GRANT depois do corte da PHI.
export const RETIDAS_607 = [
  'daily_reports', // narrative: texto clínico livre (mig 590)
  'patient_documents', // dado sensível-saúde (mig 497)
  'patient_field_overrides_audit', // old/new_value TEXT recebe o diagnóstico (mig 151)
  'patient_professionals', // specialty: dado de saúde (mig 427)
  'patient_reconciliation_decisions', // chosen_value: valor clínico até a purga (mig 440)
  'patient_reconciliation_items', // value_*: valor clínico até a purga (mig 440)
  'patient_source_label_rejections', // rótulo literal de campo clínico (mig 329)
  'patient_source_labels', // rótulo literal de campo clínico (mig 304)
  'patient_source_snapshots', // canonical carrega diagnosis/additionalComments (mig 438)
  'patients', // colunas clínicas vivas
];

// Retidas pelo card D910 e que a 607 tinha concedido — REVOKE da 615.
export const RETIDAS_615 = [
  'admission_events',
  'conversation_messages',
  'patient_addresses',
  'patient_contracted_services',
  'service_team_contact_log',
];
