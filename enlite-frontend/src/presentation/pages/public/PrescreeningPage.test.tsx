/**
 * T029 — PrescreeningPage: hook e useAuth mockados, i18n REAL (es e pt-BR), MemoryRouter. Dados inventados.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import { expectNoRawEnumLeaks } from '../../../test/rawEnumLeakGuard';
import PrescreeningPage from './PrescreeningPage';
import type { PrescreeningView } from '@presentation/hooks/usePrescreeningSession';

let auth = { isAuthenticated: true, isLoading: false };
vi.mock('@presentation/hooks/useAuth', () => ({ useAuth: () => auth }));

const start = vi.fn();
const submit = vi.fn();
let hook: { view: PrescreeningView; submitting: boolean; sendError: 'UPSTREAM_UNAVAILABLE' | 'GENERIC' | null };
vi.mock('@presentation/hooks/usePrescreeningSession', () => ({
  usePrescreeningSession: () => ({ ...hook, start, submit }),
}));

const session = {
  sessionId: 's-1', jobPostingId: 'vac-1', state: 'IN_PROGRESS' as const, cancelReason: null,
  expiresAt: '2026-12-31T00:00:00Z', answered: 1, total: 3, nextQuestion: null,
};
const question = (): PrescreeningView => ({
  kind: 'question', session, question: { id: 'q-2', position: 2, text: 'Pergunta inventada dois' }, current: 2, total: 3,
});

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname + l.search}</div>;
}
const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/vacantes/vac-1/prescreening']}>
      <Routes>
        <Route path="/vacantes/:id/prescreening" element={<PrescreeningPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );

beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'es', fallbackLng: 'es',
    resources: { es: { translation: esJson }, 'pt-BR': { translation: ptBRJson } },
    interpolation: { escapeValue: false }, initImmediate: false,
  });
});
beforeEach(async () => {
  await i18n.changeLanguage('es');
  auth = { isAuthenticated: true, isLoading: false };
  hook = { view: question(), submitting: false, sendError: null };
  start.mockReset();
  submit.mockReset();
});

describe('PrescreeningPage', () => {
  it('sem login: redireciona para /login?next=%2Fvacantes%2Fvac-1%2Fprescreening', () => {
    auth = { isAuthenticated: false, isLoading: false };
    renderPage();
    expect(screen.getByTestId('where').textContent).toBe('/login?next=%2Fvacantes%2Fvac-1%2Fprescreening');
  });

  it('cadastro incompleto: mostra o modal com o que falta e nenhuma pergunta', () => {
    hook.view = { kind: 'incomplete', missingFields: ['first_name'] };
    renderPage();
    expect(screen.getByTestId('incomplete-modal-pending-list')).toBeTruthy();
    expect(screen.queryByTestId('prescreening-question')).toBeNull();
    expect(screen.queryByTestId('prescreening-answer')).toBeNull();
  });

  it('a página não tem campo de nome, telefone, e-mail nem CUIL', () => {
    const { container } = renderPage();
    expect(container.querySelectorAll('input').length).toBe(0);
    expect(container.querySelectorAll('textarea').length).toBe(1);
  });

  it("mostra uma pergunta por vez e o contador 'Pregunta 2 de 3'", () => {
    renderPage();
    expect(screen.getByTestId('prescreening-progress').textContent).toBe('Pregunta 2 de 3');
    expect(screen.getByTestId('prescreening-question').textContent).toBe('Pergunta inventada dois');
    expect(screen.getAllByTestId('prescreening-question').length).toBe(1);
  });

  it('enviar chama submit com o texto digitado e limpa o campo quando aceito', async () => {
    submit.mockResolvedValue(true);
    renderPage();
    const ta = screen.getByTestId('prescreening-answer') as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: 'texto inventado' } });
    fireEvent.click(screen.getByTestId('prescreening-submit'));
    expect(submit).toHaveBeenCalledWith('texto inventado');
    await waitFor(() => expect(ta.value).toBe(''));
  });

  it('enviar fica desabilitado com texto vazio ou só espaços', () => {
    renderPage();
    const btn = screen.getByTestId('prescreening-submit') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('prescreening-answer'), { target: { value: '   ' } });
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByTestId('prescreening-answer'), { target: { value: 'a' } });
    expect(btn.disabled).toBe(false);
  });

  it('concluída: mostra a confirmação, sem nota, sem veredito e sem dígito de pontuação', () => {
    hook.view = { kind: 'completed' };
    const { container } = renderPage();
    const el = screen.getByTestId('prescreening-completed');
    expectNoRawEnumLeaks(container);
    expect(el.textContent).toContain('¡Recibimos tus respuestas!');
    expect(el.textContent).not.toMatch(/\d/);
    expect(el.textContent).not.toMatch(/nota|aprob|veredicto|puntaje/i);
  });

  it("vaga indisponível: 'Esta vacante no está disponible' e nenhuma pergunta", () => {
    hook.view = { kind: 'unavailable' };
    renderPage();
    expect(screen.getByTestId('prescreening-unavailable').textContent).toContain('Esta vacante no está disponible');
    expect(screen.queryByTestId('prescreening-question')).toBeNull();
  });

  it("vaga pausada no meio: aviso 'Esta vacante fue pausada' e o botão para outras vacantes", () => {
    hook.view = { kind: 'paused' };
    renderPage();
    expect(screen.getByTestId('prescreening-paused').textContent).toContain('Esta vacante fue pausada');
    fireEvent.click(screen.getByTestId('prescreening-other-cta'));
    expect(screen.getByTestId('where').textContent).toBe('/');
  });

  it('503 ao enviar: o texto digitado continua no campo e o aviso de tentar de novo aparece', async () => {
    submit.mockResolvedValue(false);
    hook.sendError = 'UPSTREAM_UNAVAILABLE';
    renderPage();
    const ta = screen.getByTestId('prescreening-answer') as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: 'texto inventado' } });
    fireEvent.click(screen.getByTestId('prescreening-submit'));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(ta.value).toBe('texto inventado');
    expect(screen.getByTestId('prescreening-send-error').textContent).toContain('probá de nuevo');
  });

  it("em pt-BR o aviso de vaga pausada sai 'Esta vaga foi pausada'", async () => {
    await i18n.changeLanguage('pt-BR');
    hook.view = { kind: 'paused' };
    renderPage();
    expect(screen.getByTestId('prescreening-paused').textContent).toContain('Esta vaga foi pausada');
  });

  it('nenhuma tela mostra enum cru (expectNoRawEnumLeaks) em es e em pt-BR', async () => {
    const views: PrescreeningView[] = [
      question(), { kind: 'completed' }, { kind: 'unavailable' }, { kind: 'paused' },
      { kind: 'ended', reason: 'EXPIRED' }, { kind: 'error' }, { kind: 'loading' },
    ];
    for (const lng of ['es', 'pt-BR']) {
      await i18n.changeLanguage(lng);
      for (const v of views) {
        hook.view = v;
        const { container, unmount } = renderPage();
        expectNoRawEnumLeaks(container);
        unmount();
      }
    }
  });

  it("terminou ou expirou: o botão 'Empezar de nuevo' chama start", () => {
    hook.view = { kind: 'ended', reason: 'EXPIRED' };
    renderPage();
    const b = screen.getByTestId('prescreening-restart');
    expect(b.textContent).toBe('Empezar de nuevo');
    fireEvent.click(b);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("erro de carga: o botão 'Reintentar' chama start", () => {
    hook.view = { kind: 'error' };
    renderPage();
    const b = screen.getByTestId('prescreening-retry');
    expect(b.textContent).toBe('Reintentar');
    fireEvent.click(b);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('a pergunta e o campo ficam dentro de data-clarity-mask="True"', () => {
    renderPage();
    const mask = screen.getByTestId('prescreening-question').closest('[data-clarity-mask="True"]');
    expect(mask).not.toBeNull();
    expect(mask!.contains(screen.getByTestId('prescreening-answer'))).toBe(true);
  });
});
