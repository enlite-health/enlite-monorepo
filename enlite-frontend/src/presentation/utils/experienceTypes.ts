/** Stored value of the "no previous experience" option in experience_types. */
export const NO_EXPERIENCE_VALUE = 'sin_experiencia';

/**
 * "No experience" is exclusive: picking it clears the other types, and picking
 * another type while it is set drops it. Pure: the combobox hands us the whole
 * next array on every change.
 */
export function normalizeExperienceSelection(previous: string[], next: string[]): string[] {
  if (!next.includes(NO_EXPERIENCE_VALUE)) return next;
  if (!previous.includes(NO_EXPERIENCE_VALUE)) return [NO_EXPERIENCE_VALUE];
  return next.filter((v) => v !== NO_EXPERIENCE_VALUE);
}
