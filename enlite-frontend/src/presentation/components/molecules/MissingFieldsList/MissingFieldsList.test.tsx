import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import es from '@infrastructure/i18n/locales/es.json';
import ptBR from '@infrastructure/i18n/locales/pt-BR.json';
import { MissingFieldsList } from './MissingFieldsList';

const TOKENS = ['experience_types', 'first_name', 'doc_criminal_record'];

function renderIn(lng: 'es' | 'pt-BR', tokens: string[], onSelect = vi.fn()) {
  const inst = i18n.createInstance();
  inst.use(initReactI18next).init({
    lng,
    fallbackLng: false,
    resources: { es: { translation: es }, 'pt-BR': { translation: ptBR } },
    interpolation: { escapeValue: false },
  });
  render(
    <I18nextProvider i18n={inst}>
      <MissingFieldsList tokens={tokens} onSelect={onSelect} />
    </I18nextProvider>,
  );
  return { inst, onSelect };
}

describe('MissingFieldsList', () => {
  it.each(['es', 'pt-BR'] as const)('renders one button per token with the %s label', (lng) => {
    const { inst } = renderIn(lng, TOKENS);
    expect(screen.getAllByRole('button')).toHaveLength(3);
    for (const tk of TOKENS) {
      const label = inst.t(`publicVacancy.incompleteModal.fields.${tk}`);
      expect(label).not.toBe(`publicVacancy.incompleteModal.fields.${tk}`);
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it('calls onSelect with the clicked token', () => {
    const { onSelect } = renderIn('es', TOKENS);
    fireEvent.click(screen.getAllByRole('button')[0]);
    expect(onSelect).toHaveBeenCalledWith('experience_types');
  });

  it('gives each button a stable data-testid per token (e2e hook)', () => {
    renderIn('es', TOKENS);
    for (const tk of TOKENS) expect(screen.getByTestId(`missing-field-${tk}`).tagName).toBe('BUTTON');
  });

  it('renders no list when tokens is empty', () => {
    renderIn('es', []);
    expect(screen.queryByTestId('incomplete-modal-pending-list')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('masks the container for Clarity', () => {
    renderIn('es', TOKENS);
    expect(screen.getByTestId('incomplete-modal-pending-list').getAttribute('data-clarity-mask')).toBe('True');
  });
});
