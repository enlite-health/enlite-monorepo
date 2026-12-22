import { describe, it, expect } from 'vitest';
import type { TFunction } from 'i18next';
import es from '@infrastructure/i18n/locales/es.json';
import ptBR from '@infrastructure/i18n/locales/pt-BR.json';
import { getSexLabel, getGenderLabel, getExperienceTypeLabel } from '../workerDetailLabels';

/**
 * Defeito 3 (21/09/2026, autorizado pelo Gabriel): `resolve()` fazia `map[raw]`
 * sem normalizar caixa — o mapa só tem chaves minúsculas e o backend grava
 * MAIÚSCULO (ex.: sex_encrypted = 'MALE'). `WorkerPersonalInfoCard` chama
 * `getSexLabel(t, sex)` direto, sem `.toLowerCase()` (diferente de
 * `MergeAdvancedFields.tsx`, que já normaliza antes de chamar). Resultado:
 * "Sexo biológico: MALE" cru na tela.
 */
const identityT = ((key: string) => key) as unknown as TFunction;

describe('workerDetailLabels — resolve() normaliza caixa (defeito 3)', () => {
  it('getSexLabel com valor MAIÚSCULO ("MALE") resolve para a mesma chave que "male"', () => {
    const upper = getSexLabel(identityT, 'MALE');
    const lower = getSexLabel(identityT, 'male');
    expect(upper).toBe(lower);
    expect(upper).toBe('workerRegistration.generalInfo.male');
  });

  it('getGenderLabel com valor MAIÚSCULO ("FEMALE") resolve, não devolve cru', () => {
    const result = getGenderLabel(identityT, 'FEMALE');
    expect(result).toBe('workerRegistration.generalInfo.female');
    expect(result).not.toBe('FEMALE');
  });

  it('getSexLabel com variante ES em caixa mista ("Masculino") resolve via alias', () => {
    expect(getSexLabel(identityT, 'Masculino')).toBe('workerRegistration.generalInfo.male');
  });

  it('valor desconhecido (não mapeado) continua devolvido cru, mesmo em caixa alta', () => {
    expect(getSexLabel(identityT, 'UNKNOWN_VALUE')).toBe('UNKNOWN_VALUE');
  });

  it('null continua null', () => {
    expect(getSexLabel(identityT, null)).toBeNull();
  });
});

describe('workerDetailLabels — no-experience value', () => {
  it('getExperienceTypeLabel("sin_experiencia") resolves to the i18n key, never the raw value', () => {
    const result = getExperienceTypeLabel(identityT, 'sin_experiencia');
    expect(result).toBe('workerRegistration.generalInfo.noPriorExperience');
    expect(result).not.toBe('sin_experiencia');
  });

  it.each([
    ['es', es, 'Sin experiencia previa'],
    ['pt-BR', ptBR, 'Sem experiência prévia'],
  ])('label of sin_experiencia in %s is the translated text, not the raw value', (_l, bundle, text) => {
    const t = ((key: string) =>
      key.split('.').reduce<any>((o, k) => o?.[k], bundle)) as unknown as TFunction;
    const result = getExperienceTypeLabel(t, 'sin_experiencia');
    expect(result).toBe(text);
    expect(result).not.toBe('sin_experiencia');
  });
});
