import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import i18n from 'i18next';
import es from '@infrastructure/i18n/locales/es.json';
import ptBR from '@infrastructure/i18n/locales/pt-BR.json';
import { RegistrationLockedNotice } from './RegistrationLockedNotice';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));

function renderIn(lng: 'es' | 'pt-BR', missingFields?: string[]) {
  const inst = i18n.createInstance();
  inst.use(initReactI18next).init({
    lng,
    fallbackLng: false,
    resources: { es: { translation: es }, 'pt-BR': { translation: ptBR } },
    interpolation: { escapeValue: false },
  });
  render(
    <I18nextProvider i18n={inst}>
      <RegistrationLockedNotice missingFields={missingFields} />
    </I18nextProvider>,
  );
}

describe('RegistrationLockedNotice — o que falta (spec 130)', () => {
  it.each([['es', 'Tipos de experiencia'], ['pt-BR', 'Tipos de experiência']] as const)(
    '[experience_types] em %s -> 1 botão "%s" que leva ao campo',
    (lng, label) => {
      mockNavigate.mockClear();
      renderIn(lng, ['experience_types']);
      const btn = screen.getByText(label).closest('button') as HTMLElement;
      fireEvent.click(btn);
      expect(mockNavigate).toHaveBeenCalledWith('/worker/profile?tab=general&focus=experienceTypes');
      expect(screen.getByTestId('complete-profile-cta')).toBeInTheDocument();
    },
  );

  it('[] -> só o botão genérico, sem lista', () => {
    renderIn('es', []);
    expect(screen.getByTestId('complete-profile-cta')).toBeInTheDocument();
    expect(screen.queryByTestId('locked-missing-fields')).not.toBeInTheDocument();
    expect(screen.queryByTestId('incomplete-modal-pending-list')).not.toBeInTheDocument();
  });

  it('lista da prestadora mascarada no Clarity', () => {
    renderIn('es', ['experience_types']);
    expect(screen.getByTestId('locked-missing-fields')).toHaveAttribute('data-clarity-mask', 'True');
  });
});
