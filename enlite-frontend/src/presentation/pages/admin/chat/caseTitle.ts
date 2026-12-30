import type { TFunction } from 'i18next';
import { formatCaseNumber } from '@domain/value-objects/caseNumberFormat';

/** "Caso {{number}}", or the text for a case without number. */
export function caseTitle(t: TFunction, caseNumber: number | null): string {
  const number = formatCaseNumber(caseNumber);
  return number ? t('admin.chat.caseLabel', { number }) : t('admin.chat.caseWithoutNumber');
}
