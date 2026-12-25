import { patientAddressKindOf } from '../patientAddressKind';

// D1040 (spec 133, B1-T9): o prestador vê só a categoria; o parentesco gravado no banco vira "casa".
describe('patientAddressKindOf', () => {
  it.each([
    ['domicilio_propio', 'HOME'],
    ['casa_madre', 'HOME'],
    ['casa_padre', 'HOME'],
    ['casa_abuela', 'HOME'],
    ['casa_abuelo', 'HOME'],
    ['escuela', 'SCHOOL'],
    ['trabajo', 'WORK'],
    ['otro', 'OTHER'],
  ])('%s → %s', (raw, kind) => {
    expect(patientAddressKindOf(raw)).toBe(kind);
  });

  it.each([null, '', 'primary', 'secondary', 'service', 'casa_tio', 'CASA_MADRE', 'constructor'])(
    'mapa fechado: %p → null (valor novo ou antigo não ganha categoria)',
    (raw) => {
      expect(patientAddressKindOf(raw)).toBeNull();
    },
  );
});
