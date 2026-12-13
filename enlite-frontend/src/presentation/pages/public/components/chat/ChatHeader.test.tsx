import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { setupRealI18n, i18n } from './chatTestSetup';
import { ChatHeader } from './ChatHeader';

setupRealI18n();

describe('ChatHeader', () => {
  it.each([['es', 'Volver', 'asistente automático'], ['pt-BR', 'Voltar', 'assistente automático']])('%s: textos traduzidos, sem chave crua', async (lng, back, role) => {
    await i18n.changeLanguage(lng);
    const { container } = render(<I18nextProvider i18n={i18n}><ChatHeader onBack={() => {}} /></I18nextProvider>);
    expect(screen.getByLabelText(back)).toBeTruthy();
    expect(screen.getByText('Luz')).toBeTruthy();
    expect(screen.getByText(role)).toBeTruthy();
    expect(container.textContent).not.toMatch(/prescreening\./);
    expect(container.textContent).not.toMatch(/en línea/i);
  });

  it('chama onBack no clique', () => {
    const onBack = vi.fn();
    render(<I18nextProvider i18n={i18n}><ChatHeader onBack={onBack} /></I18nextProvider>);
    fireEvent.click(screen.getByLabelText('Volver'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
