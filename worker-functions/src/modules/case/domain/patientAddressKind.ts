/**
 * Categoria do endereço que o prestador pode ver (D1040, spec 133 B1-T9). O banco guarda o PARENTESCO (casa da mãe, do
 * avô…), que é da equipe: aqui ele vira só "casa". Mapa FECHADO — valor novo não ganha categoria por acaso.
 */
export const PATIENT_ADDRESS_KINDS = ['HOME', 'SCHOOL', 'WORK', 'OTHER'] as const;
export type PatientAddressKind = (typeof PATIENT_ADDRESS_KINDS)[number];

const KIND_BY_VALUE: ReadonlyMap<string, PatientAddressKind> = new Map([
  ['domicilio_propio', 'HOME'],
  ['casa_madre', 'HOME'],
  ['casa_padre', 'HOME'],
  ['casa_abuela', 'HOME'],
  ['casa_abuelo', 'HOME'],
  ['escuela', 'SCHOOL'],
  ['trabajo', 'WORK'],
  ['otro', 'OTHER'],
]);

export function patientAddressKindOf(raw: string | null): PatientAddressKind | null {
  return KIND_BY_VALUE.get(raw ?? '') ?? null;
}
