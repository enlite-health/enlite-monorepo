/**
 * Experience catalog (spec 131 / BO-05). Mirrors TRASTORNO_OPTIONS in the admin front
 * (GeneralInfoFormFields.tsx) + the exclusive "no experience" value.
 */
export const NO_EXPERIENCE = 'sin_experiencia';

export const EXPERIENCE_TYPES: readonly string[] = [
  'adicciones',
  'psicosis',
  'trastorno_alimentar',
  'trastorno_bipolaridad',
  'trastorno_ansiedad',
  'trastorno_discapacidad_intelectual',
  'trastorno_depresivo',
  'trastorno_neurologico',
  'trastorno_opositor_desafiante',
  'trastorno_psicologico',
  'trastorno_psiquiatrico',
  NO_EXPERIENCE,
];

export type ExperienceSelectionResult =
  | { ok: true }
  | { ok: false; reason: 'outside_catalog' | 'mixed_with_none' };

/**
 * Pure. Refuses a value outside the catalog unless it is already stored (`current`: legacy
 * values in prd must survive a re-save) and refuses NO_EXPERIENCE mixed with any other value.
 */
export function validateExperienceSelection(
  next: readonly string[],
  current: readonly string[],
): ExperienceSelectionResult {
  if (next.some((v) => !EXPERIENCE_TYPES.includes(v) && !current.includes(v))) {
    return { ok: false, reason: 'outside_catalog' };
  }
  if (next.includes(NO_EXPERIENCE) && next.length > 1) {
    return { ok: false, reason: 'mixed_with_none' };
  }
  return { ok: true };
}
