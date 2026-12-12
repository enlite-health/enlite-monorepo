import { formatCaseNumber } from '@domain/value-objects/caseNumberFormat';

/**
 * Data of the vacancy shown around the chat. The entry screen shows the case number and the public
 * description (DF-19, 2026-12-12); the context bar still shows only profession and zone.
 */
export interface ChatStrip {
  profession: string | null;
  zone: string | null;
  /** Same code as the public vacancy page: `EN1411-7030`, or just the vacancy number without a case. */
  caseCode?: string | null;
  description?: string | null;
}

export function caseCodeOf(caseNumber: number | null | undefined, vacancyNumber: number | null | undefined): string | null {
  if (vacancyNumber == null) return null;
  const c = formatCaseNumber(caseNumber ?? null);
  return c != null ? `${c}-${vacancyNumber}` : `${vacancyNumber}`;
}
