import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { setupRealI18n, i18n } from './chatTestSetup';
import { ChatDaySeparator } from './ChatDaySeparator';

setupRealI18n();

describe('ChatDaySeparator', () => {
  it.each([['es', 'HOY'], ['pt-BR', 'HOJE']])('%s: mostra o rótulo recebido', async (lng, label) => {
    await i18n.changeLanguage(lng);
    const { container } = render(<I18nextProvider i18n={i18n}><ChatDaySeparator label={label} /></I18nextProvider>);
    expect(screen.getByText(label)).toBeTruthy();
    expect(container.textContent).not.toMatch(/prescreening\./);
  });
});
