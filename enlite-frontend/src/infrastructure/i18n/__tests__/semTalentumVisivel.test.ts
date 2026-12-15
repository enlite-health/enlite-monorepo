import { describe, it, expect } from 'vitest';
import es from '../locales/es.json';
import ptBR from '../locales/pt-BR.json';

// Spec 120 L21: o fornecedor saiu; o texto visível diz "Preselección"/"Pré-seleção".
// Exceção: avisos de pausa manual, ainda mostrados pela UI (talentum_pause_state continua no dado).
const EXCECOES = new Set([
  'admin.vacancies.baja.talentumManualToggle',
  'admin.vacancies.baja.talentumManualBadge',
  'admin.vacancies.baja.talentumManualResumeBadge',
  'admin.vacancies.baja.talentumPendingBadge',
  'admin.vacancyDetail.baja.talentumManual',
  'admin.vacancyDetail.baja.talentumManualResume',
  'admin.vacancyDetail.baja.talentumPending',
]);

function comTalentum(o: unknown, path: string[] = []): string[] {
  if (typeof o === 'string') return /talentum/i.test(o) ? [path.join('.')] : [];
  if (o && typeof o === 'object') return Object.entries(o).flatMap(([k, v]) => comTalentum(v, [...path, k]));
  return [];
}

describe('locales sem "Talentum" visível (spec 120 L21)', () => {
  for (const [nome, loc] of [['es', es], ['pt-BR', ptBR]] as const) {
    it(`${nome}: só as exceções de pausa manual citam Talentum nos valores`, () => {
      expect(comTalentum(loc).filter((k) => !EXCECOES.has(k))).toEqual([]);
    });
  }
});
