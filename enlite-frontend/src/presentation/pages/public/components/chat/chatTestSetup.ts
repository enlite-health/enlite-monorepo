import { beforeAll, beforeEach } from 'vitest';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import { neutralView } from '../../../../../test/prescreeningFixtures';
import type { PrescreeningHistoryTurn, PrescreeningSessionView } from '@domain/entities/PrescreeningSession';

export const q1 = { id: 'q-1', position: 1, text: 'Pergunta inventada um' };
export const q2 = { id: 'q-2', position: 2, text: 'Pergunta inventada dois' };
export const q3 = { id: 'q-3', position: 3, text: 'Pergunta inventada tres' };

export const turn = (over: Partial<PrescreeningHistoryTurn> & Pick<PrescreeningHistoryTurn, 'seq' | 'intent'>): PrescreeningHistoryTurn => ({
  question: q1, target: null, answerText: null, limit: false, at: '2026-12-10T15:00:00.000Z', ...over,
});

export const view = (over: Partial<PrescreeningSessionView> = {}) => neutralView({ nextQuestion: q1, ...over });

/** i18n real (es + pt-BR), idioma volta a es antes de cada teste. */
export function setupRealI18n() {
  beforeAll(async () => {
    await i18n.use(initReactI18next).init({
      lng: 'es', fallbackLng: 'es',
      resources: { es: { translation: esJson }, 'pt-BR': { translation: ptBRJson } },
      interpolation: { escapeValue: false }, initImmediate: false,
    });
  });
  beforeEach(async () => { await i18n.changeLanguage('es'); });
}
export { i18n, esJson, ptBRJson };
