import { describe, it, expect } from 'vitest';
import es from '../locales/es.json';
import ptBR from '../locales/pt-BR.json';

// Spec 120 L21: o fornecedor saiu; o texto visível diz "Preselección"/"Pré-seleção".

function comTalentum(o: unknown, path: string[] = []): string[] {
  if (typeof o === 'string') return /talentum/i.test(o) ? [path.join('.')] : [];
  if (o && typeof o === 'object') return Object.entries(o).flatMap(([k, v]) => comTalentum(v, [...path, k]));
  return [];
}

describe('locales sem "Talentum" visível (spec 120 L21)', () => {
  for (const [nome, loc] of [['es', es], ['pt-BR', ptBR]] as const) {
    it(`${nome}: nenhum valor cita Talentum`, () => {
      expect(comTalentum(loc)).toEqual([]);
    });
  }
});
