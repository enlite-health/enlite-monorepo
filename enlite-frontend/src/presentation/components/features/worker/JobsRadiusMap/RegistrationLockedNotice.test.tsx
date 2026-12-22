import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import i18n from 'i18next';
import es from '@infrastructure/i18n/locales/es.json';
import ptBR from '@infrastructure/i18n/locales/pt-BR.json';
import { RegistrationLockedNotice } from './RegistrationLockedNotice';
import { KNOWN_TOKENS } from '@presentation/utils/incompleteFieldDestinations';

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
  return inst;
}

describe('RegistrationLockedNotice — o que falta (spec 130)', () => {
  it.each([['es', '¿Con qué tipos de pacientes tiene experiencia?'], ['pt-BR', 'Com que tipos de pacientes você tem experiência?']] as const)(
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

/** Spec 131 (T010, F04/F06): o aviso do cadeado é só cadeado + frase; quem lista o que falta é o PendingTasksCard. */
describe('RegistrationLockedNotice — spec 131 (F04, F06)', () => {
  const TOKENS_21 = KNOWN_TOKENS.filter(
    (token) => token !== 'worker_documents' && token !== 'phone_unverified' && !token.startsWith('unvalidated_'),
  );

  it('(3) F04: o botão "Completar registro" leva ao 1º campo que falta, com focus', () => {
    mockNavigate.mockClear();
    renderIn('es', ['knowledge_level', 'doc_criminal_record']);
    fireEvent.click(screen.getByTestId('complete-profile-cta'));
    expect(mockNavigate).toHaveBeenCalledWith('/worker/profile?tab=general&focus=knowledgeLevel');
  });

  it('(4) F06: com 21 tokens o aviso não lista campo nenhum', () => {
    const inst = renderIn('es', TOKENS_21);
    const listed = TOKENS_21.filter(
      (token) => screen.queryAllByText(inst.t(`publicVacancy.incompleteModal.fields.${token}`)).length > 0,
    );
    expect(listed).toEqual([]);
    expect(screen.queryByTestId('locked-missing-fields')).not.toBeInTheDocument();
    expect(screen.queryByTestId('incomplete-modal-pending-list')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^missing-field-/)).toHaveLength(0);
  });

  it('controle: o aviso continua com título, frase e botão', () => {
    renderIn('es', TOKENS_21);
    expect(screen.getByTestId('complete-profile-notice')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2 })).toBeInTheDocument();
    expect(screen.getByTestId('complete-profile-cta')).toBeInTheDocument();
  });
});
