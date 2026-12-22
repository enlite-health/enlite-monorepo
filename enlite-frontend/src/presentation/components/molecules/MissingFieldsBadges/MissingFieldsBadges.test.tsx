import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import i18n from 'i18next';
import es from '@infrastructure/i18n/locales/es.json';
import ptBR from '@infrastructure/i18n/locales/pt-BR.json';
import { MissingFieldsBadges } from './MissingFieldsBadges';

function renderIn(lng: 'es' | 'pt-BR', fields: string[] | null | undefined) {
  const inst = i18n.createInstance();
  inst.use(initReactI18next).init({
    lng,
    fallbackLng: false,
    resources: { es: { translation: es }, 'pt-BR': { translation: ptBR } },
    interpolation: { escapeValue: false },
  });
  render(
    <I18nextProvider i18n={inst}>
      <MissingFieldsBadges fields={fields} />
    </I18nextProvider>,
  );
}

describe('MissingFieldsBadges (spec 131)', () => {
  it('one label per token, in the app language', () => {
    renderIn('es', ['profession', 'worker_service_area_unlocated']);
    expect(screen.getByText('Profesión')).toBeInTheDocument();
    expect(screen.getByText('Dirección sin ubicar')).toBeInTheDocument();
  });

  it('null and undefined → "unverified", never an empty cell', () => {
    renderIn('es', null);
    expect(screen.getByText('No se pudo verificar')).toBeInTheDocument();
  });

  it('undefined in pt-BR → translated unverified', () => {
    renderIn('pt-BR', undefined);
    expect(screen.getByText('Não foi possível verificar')).toBeInTheDocument();
  });

  it('empty list → dash, not "unverified"', () => {
    renderIn('es', []);
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.queryByText('No se pudo verificar')).toBeNull();
  });
});
