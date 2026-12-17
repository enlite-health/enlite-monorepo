// T047 (spec 123, DF-5, SUP-6): raio do convite 5 km, ampliado para 10 km se há < 50 ATs que PODEM RECEBER a ≤ 5 km.
import { FAR_RADIUS_KM, MIN_NEAR_RECEIVERS, NEAR_RADIUS_KM, inviteRadiusKm, withinRadius } from '../inviteRadius';

const near = (n: number): number[] => Array.from({ length: n }, () => 3);

describe('inviteRadiusKm (DF-5, SUP-6)', () => {
  it('constantes da spec: 5 km, 10 km, mínimo 50', () => {
    expect([NEAR_RADIUS_KM, FAR_RADIUS_KM, MIN_NEAR_RECEIVERS]).toEqual([5, 10, 50]);
  });
  it('49 a ≤ 5 km → amplia para 10 km', () => {
    expect(inviteRadiusKm(near(49))).toBe(10);
  });
  it('50 a ≤ 5 km → fica em 5 km', () => {
    expect(inviteRadiusKm(near(50))).toBe(5);
  });
  it('os de 7 km e os sem distância não entram na contagem do raio curto', () => {
    expect(inviteRadiusKm([...near(49), 7, 7, null, null])).toBe(10);
  });
  it('exatamente 5,0 km conta como dentro do raio curto', () => {
    expect(inviteRadiusKm([...near(49), 5])).toBe(5);
  });
  it('nenhum candidato → 10 km', () => {
    expect(inviteRadiusKm([])).toBe(10);
  });
});

describe('withinRadius', () => {
  it('dentro, borda e fora', () => {
    expect(withinRadius(3, 5)).toBe(true);
    expect(withinRadius(5, 5)).toBe(true);
    expect(withinRadius(5.1, 5)).toBe(false);
  });
  it('sem distância (AT ou vaga sem coordenadas) não prova raio → fora', () => {
    expect(withinRadius(null, 10)).toBe(false);
  });
});
