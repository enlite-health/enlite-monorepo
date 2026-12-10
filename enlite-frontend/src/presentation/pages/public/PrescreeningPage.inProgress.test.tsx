/**
 * T047 — aviso "já está respondendo outra vaga": hook e useAuth mockados, PublicApiService mockado, i18n REAL.
 * Dados inventados.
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

vi.mock('@presentation/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: true, isLoading: false }) }));

const getVacancy = vi.fn();
vi.mock('@infrastructure/http/PublicApiService', () => ({ PublicApiService: { getVacancy: (id: string) => getVacancy(id) } }));

const start = vi.fn();
const submit = vi.fn();
let hook: { view: PrescreeningView; submitting: boolean; sendError: null };
vi.mock('@presentation/hooks/usePrescreeningSession', () => ({
  usePrescreeningSession: () => ({ ...hook, start, submit }),
}));

const otherOpen = (): PrescreeningView => ({
  kind: 'otherOpen', open: { sessionId: 's-A', jobPostingId: 'vac-A', answered: 1, total: 3 },
});

function Where() {
  const l = useLocation();
  return <div data-testid="where">{l.pathname}</div>;
}
// função: elemento novo a cada chamada, para o rerender realmente reexecutar a página
const tree = () => (
  <MemoryRouter initialEntries={['/vacantes/vac-B/prescreening']}>
    <Where />
    <Routes>
      <Route path="/vacantes/:id/prescreening" element={<PrescreeningPage />} />
    </Routes>
  </MemoryRouter>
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
  hook = { view: otherOpen(), submitting: false, sendError: null };
  start.mockReset();
  submit.mockReset();
  getVacancy.mockReset();
  getVacancy.mockResolvedValue({ title: 'Vaga Inventada A' });
});

describe('PrescreeningPage — outra vaga em andamento', () => {
  it("aviso mostra o nome da vaga A e '1 de 3 preguntas respondidas'", async () => {
    render(tree());
    await waitFor(() => expect(screen.getByTestId('prescreening-in-progress').textContent).toContain('Vaga Inventada A'));
    expect(getVacancy).toHaveBeenCalledWith('vac-A');
    expect(screen.getByTestId('prescreening-in-progress-progress').textContent).toBe('1 de 3 preguntas respondidas');
  });

  it("consulta do nome falha: aviso genérico com o progresso, sem 'undefined' nem 'null' na tela", async () => {
    getVacancy.mockRejectedValue(new Error('boom'));
    render(tree());
    await waitFor(() => expect(getVacancy).toHaveBeenCalled());
    const text = screen.getByTestId('prescreening-in-progress').textContent ?? '';
    expect(text).toContain('otra vacante');
    expect(text).toContain('1 de 3 preguntas respondidas');
    expect(text).not.toMatch(/undefined|null/);
  });

  it('Continuar navega para /vacantes/<A>/prescreening e não chama start', async () => {
    render(tree());
    fireEvent.click(screen.getByTestId('prescreening-continue'));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/vacantes/vac-A/prescreening'));
    expect(start).not.toHaveBeenCalled();
  });

  it('Desistir chama start com { withdrawSessionId: id da A }', () => {
    start.mockResolvedValue(undefined);
    render(tree());
    fireEvent.click(screen.getByTestId('prescreening-withdraw'));
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith({ withdrawSessionId: 's-A' });
  });

  it('Desistir: botão desabilitado enquanto envia; dois cliques seguidos = 1 chamada a start', () => {
    start.mockReturnValue(new Promise(() => {}));
    render(tree());
    const btn = screen.getByTestId('prescreening-withdraw');
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(start).toHaveBeenCalledTimes(1);
    expect((screen.getByTestId('prescreening-withdraw') as HTMLButtonElement).disabled).toBe(true);
  });

  it("Desistir com a B indisponível: a tela passa a 'no está disponible' e start não é chamado de novo", async () => {
    start.mockResolvedValue(undefined);
    const { rerender } = render(tree());
    fireEvent.click(screen.getByTestId('prescreening-withdraw'));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    hook.view = { kind: 'unavailable' };
    rerender(tree());
    expect(screen.getByTestId('prescreening-unavailable').textContent).toContain('Esta vacante no está disponible');
    expect(screen.queryByTestId('prescreening-in-progress')).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('o aviso sai em es e em pt-BR e nenhum enum cru aparece (expectNoRawEnumLeaks)', async () => {
    const es = render(tree());
    await waitFor(() => expect(screen.getByTestId('prescreening-in-progress').textContent).toContain('Vaga Inventada A'));
    expect(screen.getByTestId('prescreening-in-progress').textContent).toContain('Ya estás respondiendo otra vacante');
    expectNoRawEnumLeaks(es.container);
    es.unmount();
    await i18n.changeLanguage('pt-BR');
    const pt = render(tree());
    await waitFor(() => expect(screen.getByTestId('prescreening-in-progress').textContent).toContain('Vaga Inventada A'));
    expect(screen.getByTestId('prescreening-in-progress').textContent).toContain('Você já está respondendo outra vaga');
    expect(screen.getByTestId('prescreening-in-progress-progress').textContent).toBe('1 de 3 perguntas respondidas');
    expectNoRawEnumLeaks(pt.container);
  });
});
