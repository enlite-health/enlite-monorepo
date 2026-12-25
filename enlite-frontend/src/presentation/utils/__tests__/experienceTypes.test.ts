import { describe, it, expect } from 'vitest';
import { NO_EXPERIENCE_VALUE, normalizeExperienceSelection } from '../experienceTypes';

describe('normalizeExperienceSelection', () => {
  it('exposes the stored enum value', () => {
    expect(NO_EXPERIENCE_VALUE).toBe('sin_experiencia');
  });

  it('picking "no experience" first yields only it', () => {
    expect(normalizeExperienceSelection([], ['sin_experiencia'])).toEqual(['sin_experiencia']);
  });

  it('picking "no experience" over other types clears the others', () => {
    expect(
      normalizeExperienceSelection(['adicciones'], ['adicciones', 'sin_experiencia']),
    ).toEqual(['sin_experiencia']);
  });

  it('picking a type while "no experience" is set drops "no experience"', () => {
    expect(
      normalizeExperienceSelection(['sin_experiencia'], ['sin_experiencia', 'psicosis']),
    ).toEqual(['psicosis']);
  });

  it('leaves a selection without "no experience" unchanged', () => {
    expect(
      normalizeExperienceSelection(['adicciones'], ['adicciones', 'psicosis']),
    ).toEqual(['adicciones', 'psicosis']);
  });
});
