// Marketing limit per person (spec 136 §6). Pure: the caller reads the facts.
import type { ReguaKind, StepCode } from './types';

// Measured 18-28/12/2026: Meta refuses 7% of the 1st marketing message of the day and 68% from the 4th to the 6th.
export const MAX_MARKETING_PER_DAY = 3;
export const MARKETING_WINDOW_MS = 24 * 3_600_000;
/** Never held nor counted: the interview sequence and the answers to something the person did. By step, because Meta can change the category. */
export const LIMIT_EXEMPT_REGUA: ReguaKind = 'R04_ENCUADRE';
export const LIMIT_EXEMPT_STEPS: StepCode[] = ['R', 'C_L2_YES'];

export type PersonLimitDenial = 'PERSON_LIMIT' | 'META_LIMIT';
export type PersonLimitInput = {
  regua: ReguaKind;
  stepCode: StepCode;
  category: string | null; // null = unknown, not held
  marketingLast24h: number;
  metaLimitedLast24h: boolean;
  channel: 'WHATSAPP' | 'PUSH';
};

export function personLimitDenial(i: PersonLimitInput): PersonLimitDenial | null {
  if (i.category?.toUpperCase() !== 'MARKETING') return null;
  if (i.regua === LIMIT_EXEMPT_REGUA || LIMIT_EXEMPT_STEPS.includes(i.stepCode)) return null;
  if (i.marketingLast24h >= MAX_MARKETING_PER_DAY) return 'PERSON_LIMIT';
  if (i.metaLimitedLast24h && i.channel === 'WHATSAPP') return 'META_LIMIT';
  return null;
}
