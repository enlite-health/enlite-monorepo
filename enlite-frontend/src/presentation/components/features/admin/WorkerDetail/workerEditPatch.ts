import {
  WorkerDetail,
  WorkerProfileUpdatePayload,
  WORKER_PROFESSIONS,
  WORKER_DOCUMENT_TYPES,
} from '@domain/entities/Worker';
import type { WorkerEditFormValues } from './WorkerEditModal';

/** yyyy-MM-dd for <input type="date"> (worker.birthDate is an ISO string or null). */
export function toDateInput(iso: string | null): string {
  if (!iso) return '';
  return iso.slice(0, 10);
}

export function buildProfilePatch(values: WorkerEditFormValues, worker: WorkerDetail): WorkerProfileUpdatePayload {
  const patch: WorkerProfileUpdatePayload = {};
  if (values.firstName.trim() && values.firstName.trim() !== (worker.firstName ?? '')) patch.firstName = values.firstName.trim();
  if (values.lastName.trim() && values.lastName.trim() !== (worker.lastName ?? '')) patch.lastName = values.lastName.trim();
  if (values.email.trim() && values.email.trim() !== (worker.email ?? '')) patch.email = values.email.trim();
  if (values.documentNumber.trim() && values.documentNumber.trim() !== (worker.documentNumber ?? '')) patch.documentNumber = values.documentNumber.trim();
  if (values.documentType && values.documentType !== (worker.documentType ?? '') && (WORKER_DOCUMENT_TYPES as readonly string[]).includes(values.documentType)) {
    patch.documentType = values.documentType as WorkerProfileUpdatePayload['documentType'];
  }
  if (values.profession && values.profession !== (worker.profession ?? '') && (WORKER_PROFESSIONS as readonly string[]).includes(values.profession)) {
    patch.profession = values.profession as WorkerProfileUpdatePayload['profession'];
  }
  // professional scalars — send only when non-empty and changed
  if (values.occupation && values.occupation !== (worker.occupation ?? '')) patch.occupation = values.occupation;
  if (values.knowledgeLevel && values.knowledgeLevel !== (worker.knowledgeLevel ?? '')) patch.knowledgeLevel = values.knowledgeLevel;
  if (values.yearsExperience && values.yearsExperience !== (worker.yearsExperience ?? '')) patch.yearsExperience = values.yearsExperience;
  if (values.titleCertificate.trim() && values.titleCertificate.trim() !== (worker.titleCertificate ?? '')) patch.titleCertificate = values.titleCertificate.trim();
  if (values.linkedinUrl.trim() && values.linkedinUrl.trim() !== (worker.linkedinUrl ?? '')) patch.linkedinUrl = values.linkedinUrl.trim();
  // professional arrays — send (incl. empty to clear) when changed
  const arrChanged = (a: string[], b: string[]) => JSON.stringify(a) !== JSON.stringify(b);
  if (arrChanged(values.experienceTypes, worker.experienceTypes ?? [])) patch.experienceTypes = values.experienceTypes;
  if (arrChanged(values.preferredTypes, worker.preferredTypes ?? [])) patch.preferredTypes = values.preferredTypes;
  if (arrChanged(values.preferredAgeRange, worker.preferredAgeRange ?? [])) patch.preferredAgeRange = values.preferredAgeRange;
  if (arrChanged(values.languages, worker.languages ?? [])) patch.languages = values.languages;
  // Dossiê: só envia se PREENCHIDA e MUDOU — o schema do backend não aceita `null` para
  // limpar (achado fora de escopo desta spec; T6.3 só cobre gravar uma data válida).
  const birthDate = values.birthDate.trim();
  if (birthDate && birthDate !== toDateInput(worker.birthDate)) patch.birthDate = birthDate;
  return patch;
}
