/**
 * T615 — aviso com aceite no chat: hook mockado, i18n REAL (es e pt-BR). Sem aceite nenhuma pergunta aparece;
 * versão sem texto no bundle mostra "atualize", sem botão de aceite. Dados inventados.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import { expectNoRawEnumLeaks } from '../../../test/rawEnumLeakGuard';
import { neutralView } from '../../../test/prescreeningFixtures';
import PrescreeningPage from './PrescreeningPage';
import type { PrescreeningView } from '@presentation/hooks/usePrescreeningSession';

vi.mock('@presentation/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: true, isLoading: false, user: { name: 'Ana Inventada' } }) }));
vi.mock('@infrastructure/http/PublicApiService', () => ({ PublicApiService: { getVacancy: () => Promise.resolve({}) } }));

const start = vi.fn();
const submit = vi.fn();
const acceptNotice = vi.fn();
let hook: { view: PrescreeningView; submitting: boolean; sendError: 'UPSTREAM_UNAVAILABLE' | 'GENERIC' | null };
vi.mock('@presentation/hooks/usePrescreeningSession', () => ({
  usePrescreeningSession: () => ({ ...hook, start, submit, acceptNotice }),
}));

const gated = neutralView({ noticeRequired: true, noticeVersion: 'aviso-1' });
const noticeView = (): PrescreeningView => ({ kind: 'notice', session: gated, version: 'aviso-1' });

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/vacantes/vac-1/prescreening']}>
      <Routes><Route path="/vacantes/:id/prescreening" element={<PrescreeningPage />} /></Routes>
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
  hook = { view: noticeView(), submitting: false, sendError: null };
  start.mockReset(); submit.mockReset(); acceptNotice.mockReset();
});

describe('PrescreeningPage — aviso com aceite', () => {
  it('es: mostra o aviso com os 4 marcadores e o botão; nenhuma pergunta, composer nem tela de entrada', () => {
    const { container } = renderPage();
    const box = screen.getByTestId('prescreening-notice');
    expect(box.textContent).toContain('Antes de empezar');
    expect(box.querySelectorAll('li')).toHaveLength(4);
    expect(box.textContent).toContain('WhatsApp');
    expect(screen.getByTestId('prescreening-notice-accept').textContent).toBe('Entendí y acepto');
    for (const id of ['chat-bubble', 'chat-composer', 'chat-entry', 'chat-progress']) expect(screen.queryByTestId(id)).toBeNull();
    expectNoRawEnumLeaks(container);
  });

  it('pt-BR: mesmo conteúdo em português, 4 marcadores', async () => {
    await i18n.changeLanguage('pt-BR');
    renderPage();
    const box = screen.getByTestId('prescreening-notice');
    expect(box.textContent).toContain('Antes de começar');
    expect(box.querySelectorAll('li')).toHaveLength(4);
    expect(screen.getByTestId('prescreening-notice-accept').textContent).toBe('Entendi e aceito');
  });

  it('o clique no botão chama acceptNotice uma vez', () => {
    renderPage();
    fireEvent.click(screen.getByTestId('prescreening-notice-accept'));
    expect(acceptNotice).toHaveBeenCalledTimes(1);
  });

  it('enviando o aceite: o botão fica desabilitado', () => {
    hook.submitting = true;
    renderPage();
    expect((screen.getByTestId('prescreening-notice-accept') as HTMLButtonElement).disabled).toBe(true);
  });

  it('falha no aceite: mostra a mensagem e mantém o botão para tentar de novo', () => {
    hook.sendError = 'UPSTREAM_UNAVAILABLE';
    renderPage();
    expect(screen.getByTestId('prescreening-notice-error')).toBeTruthy();
    expect(screen.getByTestId('prescreening-notice-accept')).toBeTruthy();
  });

  it('versão desconhecida (view update): pede para atualizar, sem botão de aceite e sem chat', () => {
    hook.view = { kind: 'update' };
    renderPage();
    expect(screen.getByTestId('prescreening-update').textContent).toContain('Actualizá');
    expect(screen.queryByTestId('prescreening-notice-accept')).toBeNull();
    expect(screen.queryByTestId('chat-composer')).toBeNull();
    expect(screen.queryByTestId('prescreening-error')).toBeNull();
  });
});
