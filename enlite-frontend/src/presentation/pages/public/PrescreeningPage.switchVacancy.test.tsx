/**
 * Troca de vaga na MESMA rota (voltar/avançar do navegador, ou "abrir a outra" no aviso de sessão aberta):
 * a zona da vaga anterior não pode continuar na tela enquanto a nova carrega (reclamação do caso 428-86, 15/12).
 * Hook e useAuth mockados, PublicApiService mockado, i18n REAL. Dados inventados.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useNavigate } from 'react-router-dom';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import esJson from '@infrastructure/i18n/locales/es.json';
import ptBRJson from '@infrastructure/i18n/locales/pt-BR.json';
import { neutralView } from '../../../test/prescreeningFixtures';
import PrescreeningPage from './PrescreeningPage';
import type { PrescreeningView } from '@presentation/hooks/usePrescreeningSession';

vi.mock('@presentation/hooks/useAuth', () => ({ useAuth: () => ({ isAuthenticated: true, isLoading: false }) }));

// vac-B fica pendente: é a janela em que a zona antiga apareceria.
let resolveB: (v: unknown) => void = () => undefined;
const getVacancy = vi.fn((id: string) =>
  id === 'vac-A'
    ? Promise.resolve({ required_professions: [], patient_zone: 'Zona Inventada A', case_number: 1, vacancy_number: 1 })
    : new Promise((r) => { resolveB = r; }),
);
vi.mock('@infrastructure/http/PublicApiService', () => ({ PublicApiService: { getVacancy: (id: string) => getVacancy(id) } }));

const q1 = { id: 'q-1', position: 1, text: 'Pergunta inventada um' };
const view: PrescreeningView = { kind: 'question', session: neutralView({ sessionId: 's-1', jobPostingId: 'vac-A', nextQuestion: q1 }), question: q1, current: 1, total: 3 };
vi.mock('@presentation/hooks/usePrescreeningSession', () => ({
  usePrescreeningSession: () => ({ view, submitting: false, sendError: null, start: vi.fn(), submit: vi.fn() }),
}));

function GoToB() {
  const navigate = useNavigate();
  return <button onClick={() => navigate('/vacantes/vac-B/prescreening')}>ir-para-B</button>;
}

beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: 'es', fallbackLng: 'es',
    resources: { es: { translation: esJson }, 'pt-BR': { translation: ptBRJson } },
    interpolation: { escapeValue: false }, initImmediate: false,
  });
});

describe('PrescreeningPage — troca de vaga na mesma rota', () => {
  it('não mostra a zona da vaga anterior enquanto a nova carrega, e mostra a nova quando chega', async () => {
    render(
      <MemoryRouter initialEntries={['/vacantes/vac-A/prescreening']}>
        <GoToB />
        <Routes>
          <Route path="/vacantes/:id/prescreening" element={<PrescreeningPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText(/Zona Inventada A/);

    fireEvent.click(screen.getByText('ir-para-B'));
    await waitFor(() => expect(getVacancy).toHaveBeenCalledWith('vac-B'));
    expect(screen.queryByText(/Zona Inventada A/)).toBeNull();

    resolveB({ required_professions: [], patient_zone: 'Zona Inventada B', case_number: 2, vacancy_number: 2 });
    await screen.findByText(/Zona Inventada B/);
  });
});
