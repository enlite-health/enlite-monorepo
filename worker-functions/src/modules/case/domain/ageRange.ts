/** Age rules of the patient. The birth date never leaves the server: the caregiver app only receives the decade (spec 133 B4). */
import { isValidIsoBirthDate } from '@shared/utils/isValidIsoBirthDate';

/** Decade of age, both ends included. `max: null` = no upper limit. */
export interface AgeRange {
  min: number;
  max: number | null;
}

const DECADE = 10;
/** From 90 on there is a single open range: a narrower one would point to very few people. */
const OPEN_RANGE_FROM = 90;

/**
 * Full years of age at `now`. UTC on both sides on purpose: a date-only value is parsed as UTC midnight, and local getters would shift the
 * birthday by one day in any other zone (measured in America/Argentina/Buenos_Aires).
 */
export function fullYearsBetween(birth: Date, now: Date): number {
  const monthDiff = now.getUTCMonth() - birth.getUTCMonth();
  const beforeBirthday = monthDiff < 0 || (monthDiff === 0 && now.getUTCDate() < birth.getUTCDate());
  return now.getUTCFullYear() - birth.getUTCFullYear() - (beforeBirthday ? 1 : 0);
}

/** `birthDate` and `today` are `YYYY-MM-DD`. `null` = no date, or one that cannot be a birth date. */
export function ageRangeOf(birthDate: string | null, today: string): AgeRange | null {
  if (birthDate === null || !isValidIsoBirthDate(birthDate)) return null;
  const age = fullYearsBetween(new Date(birthDate), new Date(today));
  if (age < 0) return null;
  if (age >= OPEN_RANGE_FROM) return { min: OPEN_RANGE_FROM, max: null };
  const min = Math.floor(age / DECADE) * DECADE;
  return { min, max: min + DECADE - 1 };
}
