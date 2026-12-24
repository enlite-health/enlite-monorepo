/**
 * experienceTypes.test.ts — spec 131 / T105 (BO-05)
 *
 * Função PURA: valida a seleção de experiência que o admin tenta gravar.
 * Catálogo = os 11 valores de TRASTORNO_OPTIONS (front) + `sin_experiencia`.
 */

import { validateExperienceSelection } from '../experienceTypes';

describe('validateExperienceSelection', () => {
  it("(1) recusa 'sin_experiencia' misturado com outro valor", () => {
    expect(validateExperienceSelection(['sin_experiencia', 'adicciones'], [])).toEqual({
      ok: false,
      reason: 'mixed_with_none',
    });
  });

  it('(2) recusa valor fora do catálogo que não está no valor atual', () => {
    const expected = { ok: false, reason: 'outside_catalog' };
    expect(validateExperienceSelection(['sin_experiencia', 'valor_inventado'], [])).toEqual(expected);
    expect(validateExperienceSelection(['valor_inventado'], ['adicciones'])).toEqual(expected);
  });

  it("(3) aceita só ['sin_experiencia']", () => {
    expect(validateExperienceSelection(['sin_experiencia'], ['adicciones'])).toEqual({ ok: true });
  });

  it("(4) aceita valor do catálogo e lista vazia", () => {
    expect(validateExperienceSelection(['adicciones', 'psicosis'], [])).toEqual({ ok: true });
    expect(validateExperienceSelection([], ['adicciones'])).toEqual({ ok: true });
  });

  it('(5) aceita valor legado fora do catálogo só se já estava gravado', () => {
    expect(validateExperienceSelection(['ELDERLY_CARE'], ['ELDERLY_CARE'])).toEqual({ ok: true });
    expect(validateExperienceSelection(['ELDERLY_CARE', 'adicciones'], ['ELDERLY_CARE'])).toEqual({ ok: true });
    expect(validateExperienceSelection(['ELDERLY_CARE'], [])).toEqual({ ok: false, reason: 'outside_catalog' });
  });
});
