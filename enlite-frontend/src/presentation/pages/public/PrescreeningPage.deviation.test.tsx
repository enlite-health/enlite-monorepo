/**
 * Spec 114, Emenda 4 (T062): the page keeps, IN MEMORY, what the worker said and what the service answered in each deviation turn
 * (speech), and places the crisis balloon. The hook is mocked; i18n is real. Invented data.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import { neutralView } from '../../../test/prescreeningFixtures';
import PrescreeningPage from './PrescreeningPage';
import type { PrescreeningView } from '@presentation/hooks/usePrescreeningSession';
import type { PrescreeningHistoryTurn, PrescreeningSessionView } from '@domain/entities/PrescreeningSession';

vi.mock('@presentation/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { name: 'Ana Inventada' } }) }));
vi.mock('@infrastructure/http/PublicApiService', () => ({ PublicApiService: { getVacancy: () => Promise.resolve({}) } }));
const hookArgs = vi.fn();
const submit = vi.fn();
let hook: { view: PrescreeningView; submitting: boolean; sendError: null };
vi.mock('@presentation/hooks/usePrescreeningSession', () => ({
  usePrescreeningSession: (...a: unknown[]) => { hookArgs(...a); return { ...hook, start: vi.fn(), submit }; },
}));

const q1 = { id: 'q-1', position: 1, text: 'Pergunta inventada um' };
const q2 = { id: 'q-2', position: 2, text: 'Pergunta inventada dois' };
const at = '2026-12-10T15:00:00.000Z';
const answer1: PrescreeningHistoryTurn = { seq: 1, intent: 'ANSWER', question: q1, target: null, answerText: 'resposta inventada', at };
const session = (o: Partial<PrescreeningSessionView> = {}) => neutralView({ answered: 1, nextQuestion: q2, activeQuestion: q2, history: [answer1], ...o });
const asQuestion = (s: PrescreeningSessionView): PrescreeningView => ({ kind: 'question', session: s, question: q2, current: 2, total: 3 });
const offTopic = (speech: string | null) => session({
  intent: 'OFF_TOPIC', turnSeq: 2, speech, history: [answer1, { seq: 2, intent: 'OFF_TOPIC', question: q2, target: null, answerText: null, at }],
});
const crisis = () => session({ intent: 'CRISIS', turnSeq: null, speech: null });

const tree = () => (
  <MemoryRouter initialEntries={['/vacantes/vac-1/prescreening']}>
    <Routes><Route path="/vacantes/:id/prescreening" element={<PrescreeningPage />} /></Routes>
  </MemoryRouter>
);
const bubbles = () => screen.getAllByTestId('chat-bubble').map((b) => [b.getAttribute('data-kind'), b.firstElementChild?.textContent]);
/** The worker sends `text`; the service answers with `next` (the hook state changes after the click, as in the real flow). */
const sendThen = (r: ReturnType<typeof render>, text: string, next: PrescreeningSessionView) => {
  submit.mockResolvedValue(true);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  fireEvent.click(screen.getByTestId('chat-send'));
  hook.view = asQuestion(next);
  r.rerender(tree());
  act(() => { vi.advanceTimersByTime(5000); }); // the Luz bubble comes after "Escribiendo…"
};

beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'es', fallbackLng: 'es', resources: { es: { translation: esJson }, 'pt-BR': { translation: ptBRJson } },
    interpolation: { escapeValue: false }, initImmediate: false,
  });
});
afterEach(() => { vi.useRealTimers(); });
beforeEach(async () => {
  vi.useFakeTimers();
  await i18n.changeLanguage('es');
  hook = { view: asQuestion(session()), submitting: false, sendError: null };
  hookArgs.mockReset();
  submit.mockReset();
});

describe('PrescreeningPage: desvio, fala e crise (Emenda 4)', () => {
  it('desvio com speech: balão dela + balão da Luz com a fala do serviço, o conector e a pergunta exata', () => {
    const r = render(tree());
    sendThen(r, 'cuanto pagan?', offTopic('Fala inventada do serviço.'));
    expect(bubbles().slice(-2)).toEqual([['deviation', 'cuanto pagan?'], ['luz', 'Fala inventada do serviço. Retomando, pergunta inventada dois']]);
  });

  it('desvio com speech null: frase segura fixa no lugar da fala', () => {
    const r = render(tree());
    sendThen(r, 'cuanto pagan?', offTopic(null));
    expect(bubbles().slice(-1)[0]).toEqual(['luz', 'Sobre eso no tengo información. Podés consultarlo con el equipo de reclutamiento. Retomando, pergunta inventada dois']);
  });

  it('recarga: a mesma sessão remontada (sem memória local) não mostra desvio nem fala', () => {
    hook.view = asQuestion(offTopic(null));
    render(tree());
    expect(bubbles().map((b) => b[1])).toEqual([expect.stringContaining('Ana'), q1.text, 'resposta inventada', q2.text]);
  });

  it('crise: o texto dela e o acolhimento fixo, sem conector; a pergunta pendente segue na tela e o campo segue ativo', () => {
    const r = render(tree());
    sendThen(r, 'mensagem de crise inventada', crisis());
    expect(bubbles().slice(-2)).toEqual([['deviation', 'mensagem de crise inventada'], ['luz', esJson.prescreening.chat.crisis]]);
    expect(bubbles().filter((b) => b[1] === q2.text)).toHaveLength(1);
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('duas crises seguidas: cada uma ganha o seu acolhimento', () => {
    const r = render(tree());
    sendThen(r, 'primeira', crisis());
    sendThen(r, 'segunda', crisis());
    expect(bubbles().slice(-4).map((b) => b[1])).toEqual(['primeira', esJson.prescreening.chat.crisis, 'segunda', esJson.prescreening.chat.crisis]);
  });

  it('resposta normal não cria balão de desvio nem de crise', () => {
    const r = render(tree());
    const done = session({ intent: 'ANSWER', turnSeq: 2, answered: 2, history: [answer1, { ...answer1, seq: 2, question: q2, answerText: 'resposta dois' }] });
    sendThen(r, 'resposta dois', done);
    expect(bubbles().map((b) => b[0])).not.toContain('deviation');
    expect(bubbles().map((b) => b[1]).join('|')).not.toContain('Lamento');
  });

  it('o idioma da interface vai ao hook como locale (es e pt-BR)', async () => {
    render(tree());
    expect(hookArgs).toHaveBeenLastCalledWith('vac-1', 'es');
    await i18n.changeLanguage('pt-BR');
    render(tree());
    expect(hookArgs).toHaveBeenLastCalledWith('vac-1', 'pt-BR');
  });
});
