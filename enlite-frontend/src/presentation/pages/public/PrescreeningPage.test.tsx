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
import { neutralView } from '../../../test/prescreeningFixtures';
import PrescreeningPage from './PrescreeningPage';
import type { PrescreeningView } from '@presentation/hooks/usePrescreeningSession';

let auth: { isAuthenticated: boolean; isLoading: boolean; user?: { name: string } } = { isAuthenticated: true, isLoading: false, user: { name: 'Ana Inventada Silva' } };
vi.mock('@presentation/hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('@infrastructure/http/PublicApiService', () => ({
  PublicApiService: { getVacancy: () => Promise.resolve({ required_professions: ['CAREGIVER'], patient_zone: 'Zona Inventada', case_number: 1411, vacancy_number: 7030, talentum_description: 'Descricao inventada da vaga.' }) },
}));

const start = vi.fn();
const submit = vi.fn();
let hook: { view: PrescreeningView; submitting: boolean; sendError: 'UPSTREAM_UNAVAILABLE' | 'GENERIC' | null };
vi.mock('@presentation/hooks/usePrescreeningSession', () => ({
  usePrescreeningSession: () => ({ ...hook, start, submit }),
}));

const q2 = { id: 'q-2', position: 2, text: 'Pergunta inventada dois' };
const session = neutralView({ sessionId: 's-1', jobPostingId: 'vac-1', answered: 1, nextQuestion: q2 });
const question = (): PrescreeningView => ({ kind: 'question', session, question: q2, current: 2, total: 3 });
const fresh = (): PrescreeningView => ({
  kind: 'question', session: neutralView({ sessionId: 's-1', jobPostingId: 'vac-1', nextQuestion: { ...q2, id: 'q-1', position: 1 } }),
  question: { ...q2, id: 'q-1', position: 1 }, current: 1, total: 3,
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
  auth = { isAuthenticated: true, isLoading: false, user: { name: 'Ana Inventada Silva' } };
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
    expect(screen.queryByTestId('chat-bubble')).toBeNull();
    expect(screen.queryByTestId('chat-composer')).toBeNull();
  });

  it('cadastro incompleto: clicar numa pendência leva ao perfil e NÃO volta para a home (onClose do modal não navega)', () => {
    hook.view = { kind: 'incomplete', missingFields: ['first_name'] };
    renderPage();
    fireEvent.click(screen.getByTestId('incomplete-modal-pending-list').querySelector('button') as HTMLButtonElement);
    expect(screen.getByTestId('where').textContent).toMatch(/^\/worker\/profile\?tab=/);
  });

  it('cadastro incompleto: fechar o modal sem completar (clique no fundo) volta para a home', () => {
    hook.view = { kind: 'incomplete', missingFields: ['first_name'] };
    const { container } = renderPage();
    fireEvent.click(container.querySelector('.fixed.inset-0') as HTMLElement);
    expect(screen.getByTestId('where').textContent).toBe('/');
  });

  it('a página não tem campo de nome, telefone, e-mail nem CUIL', () => {
    const { container } = renderPage();
    expect(container.querySelectorAll('input').length).toBe(0);
    expect(container.querySelectorAll('textarea').length).toBe(1);
  });

  it("mostra uma pergunta ativa e o contador 'Pregunta 2 de 3' no chat", () => {
    renderPage();
    expect(screen.getByTestId('chat-progress').textContent).toBe('Pregunta 2 de 3');
    expect(screen.getAllByTestId('chat-bubble')[0].firstElementChild?.textContent).toContain('Ana');
    expect(screen.getAllByTestId('chat-bubble').slice(-1)[0].firstElementChild?.textContent).toBe('Pergunta inventada dois');
  });

  it('sem nenhuma resposta nem histórico: tela de entrada; Comenzar abre o chat', () => {
    hook.view = fresh();
    renderPage();
    expect(screen.getByTestId('chat-entry')).toBeTruthy();
    expect(screen.queryByTestId('chat-composer')).toBeNull();
    fireEvent.click(screen.getByTestId('chat-entry-start'));
    expect(screen.queryByTestId('chat-entry')).toBeNull();
    expect(screen.getByTestId('chat-composer')).toBeTruthy();
  });

  it('na entrada: carrega a vaga (caso e descrição) e header/footer só de md para cima', async () => {
    hook.view = fresh();
    renderPage();
    await waitFor(() => expect(screen.getByTestId('chat-entry-invite').textContent).toContain('CASO EN1411-7030'));
    expect(screen.getByTestId('chat-entry-description').textContent).toBe('Descricao inventada da vaga.');
    const page = screen.getByTestId('prescreening-page');
    expect(page.querySelector('header')?.className).toContain('hidden md:flex');
    expect(page.querySelector('footer')?.className).toContain('hidden md:flex');
  });

  it('a faixa da vaga mostra a profissão traduzida, o caso e a zona', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId('chat-job-strip').textContent).toBe('Cuidador/a · CASO EN1411-7030 · Zona Inventada'));
  });

  it('enviar chama submit só com o texto digitado e limpa o campo quando aceito', async () => {
    submit.mockResolvedValue(true);
    renderPage();
    const ta = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: 'texto inventado' } });
    fireEvent.click(screen.getByTestId('chat-send'));
    expect(submit).toHaveBeenCalledWith('texto inventado');
    await waitFor(() => expect(ta.value).toBe(''));
  });

  it('saudação com o primeiro nome do login', () => {
    renderPage();
    expect(screen.getAllByTestId('chat-bubble')[0].firstElementChild?.textContent).toBe('¡Hola, Ana! Soy Luz. Te voy a hacer unas preguntas sobre el puesto.');
  });

  it('displayName vazio: saudação sem nome', () => {
    auth = { ...auth, user: { name: '' } };
    renderPage();
    const first = screen.getAllByTestId('chat-bubble')[0].firstElementChild?.textContent ?? '';
    expect(first).toBe('¡Hola! Soy Luz. Te voy a hacer unas preguntas sobre el puesto.');
    expect(first).not.toMatch(/undefined|null/);
  });

  it('o nome não é enviado ao serviço (submit recebe só o texto: o corpo do POST só tem questionId, text, inputMode)', async () => {
    submit.mockResolvedValue(true);
    renderPage();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'texto inventado' } });
    fireEvent.click(screen.getByTestId('chat-send'));
    expect(submit.mock.calls).toEqual([['texto inventado']]);
    expect(JSON.stringify(submit.mock.calls)).not.toContain('Ana');
  });

  it('enviar fica desabilitado com texto vazio ou só espaços', () => {
    renderPage();
    const btn = screen.getByTestId('chat-send') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } });
    expect(btn.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a' } });
    expect(btn.disabled).toBe(false);
  });

  const completedView = (): PrescreeningView => ({
    kind: 'completed',
    session: neutralView({
      state: 'COMPLETED', answered: 3, nextQuestion: null,
      history: [{ seq: 1, intent: 'ANSWER', answerText: 'resposta inventada um', question: { id: 'q-1', position: 1, text: 'Pergunta inventada um' }, target: null, at: '2026-12-01T10:00:00Z' }],
    }),
  });

  it('concluída (DF-41): o chat continua na tela com o histórico e o balão de fecho, sem campo de digitar e sem o aviso antigo', () => {
    hook.view = completedView();
    const { container } = renderPage();
    expectNoRawEnumLeaks(container);
    const texts = screen.getAllByTestId('chat-bubble').map((b) => b.firstElementChild?.textContent ?? '');
    expect(texts).toContain('Pergunta inventada um');
    expect(texts).toContain('resposta inventada um');
    expect(texts.slice(-1)[0]).toBe('¡Recibimos tus respuestas! Gracias por responder. Si tu perfil avanza, el equipo de Enlite se va a comunicar con vos.');
    expect(screen.queryByTestId('prescreening-completed')).toBeNull();
    expect(screen.queryByTestId('chat-composer')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(container.textContent).not.toMatch(/nota|aprob|veredicto|puntaje|en l[ií]nea/i);
  });

  it('concluída em pt-BR: o balão de fecho sai em português', async () => {
    await i18n.changeLanguage('pt-BR');
    hook.view = completedView();
    renderPage();
    expect(screen.getAllByTestId('chat-bubble').slice(-1)[0].firstElementChild?.textContent).toContain('Recebemos suas respostas!');
  });

  it("vaga indisponível: 'Esta vacante no está disponible' e nenhuma pergunta", () => {
    hook.view = { kind: 'unavailable' };
    renderPage();
    expect(screen.getByTestId('prescreening-unavailable').textContent).toContain('Esta vacante no está disponible');
    expect(screen.queryByTestId('chat-bubble')).toBeNull();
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
    const ta = screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: 'texto inventado' } });
    fireEvent.click(screen.getByTestId('chat-send'));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    expect(ta.value).toBe('texto inventado');
    expect(screen.getByTestId('chat-send-error').textContent).toContain('probá de nuevo');
  });

  it("em pt-BR o aviso de vaga pausada sai 'Esta vaga foi pausada'", async () => {
    await i18n.changeLanguage('pt-BR');
    hook.view = { kind: 'paused' };
    renderPage();
    expect(screen.getByTestId('prescreening-paused').textContent).toContain('Esta vaga foi pausada');
  });

  it('nenhuma tela mostra enum cru (expectNoRawEnumLeaks) em es e em pt-BR', async () => {
    const views: PrescreeningView[] = [
      question(), completedView(), { kind: 'unavailable' }, { kind: 'paused' },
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

  it('a conversa e o campo ficam dentro de data-clarity-mask="True"', () => {
    renderPage();
    const mask = screen.getAllByTestId('chat-bubble')[0].closest('[data-clarity-mask="True"]');
    expect(mask).not.toBeNull();
    expect(mask!.contains(screen.getByRole('textbox'))).toBe(true);
  });
});
