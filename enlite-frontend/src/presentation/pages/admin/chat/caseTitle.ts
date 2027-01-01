import type { TFunction } from 'i18next';
import { formatCaseNumber } from '@domain/value-objects/caseNumberFormat';

/** "Equipo · {{patient}}"; without a name that may be shown, by the case number. */
export function caseTitle(t: TFunction, caseNumber: number | null, patientName?: string): string {
  if (patientName) return t('admin.chat.teamTitlePatient', { patient: patientName });
  const number = formatCaseNumber(caseNumber);
  return number ? t('admin.chat.teamTitle', { number }) : t('admin.chat.teamTitleWithoutNumber');
}
